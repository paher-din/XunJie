import { link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import { pluginIdSchema, pluginManifestSchema, pluginPackageLimit, pluginPackageSchema, pluginReferenceSchema, pluginReferencesSchema, pluginVersionSchema, type PluginCatalogEntry,
  type PluginPackage, type PluginReference } from '@xunjie/contracts/agent-plugins';
import { teachingSkillPathSchema } from '@xunjie/contracts/agent-skills';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { supportsComponentDesignAudit, supportsCourseComponentPlanning } from '@xunjie/contracts/course-component-design';
import type { AgentTool, ScenarioInput } from '@xunjie/agent-runtime';
import { parseTeachingSkillPackage } from '@xunjie/learning-space/skill-packages';
import { createPluginObservationQueue } from './plugin-observations.js';

// Business keys are resolved only from tools granted by the concrete scene.
const pluginInfoTool = 'read_plugin_info';
const contributionKeys = new Set([
  'read_course_task', 'read_design_material', 'create_design_proposal', 'preview_course_release', 'save_task_design',
  'read_course_release_result', 'design_course_component', 'build_course_component', 'build_connection_component', 'list_materials', 'read_personal_material', 'read_pdf_text', pluginInfoTool,
]);
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const installedSchema = z.object({ manifest: pluginManifestSchema, digest: digestSchema, enabled: z.boolean(), package: pluginPackageSchema });
type Installed = z.infer<typeof installedSchema>;
export type InstalledPlugin = Installed;
const activePointerSchema = z.strictObject({ version: pluginVersionSchema, digest: digestSchema, enabled: z.boolean() });
const directoryVersionSchema = z.strictObject({ format: z.literal('directory'), digest: digestSchema });
const packageIndexSchema = z.array(z.strictObject({ path: teachingSkillPathSchema, object: digestSchema.optional() })).min(1).max(96);
type PackageIndex = z.infer<typeof packageIndexSchema>;
const activeRecordSchema = z.union([activePointerSchema, installedSchema]);
const versionRecordSchema = z.union([directoryVersionSchema, installedSchema]);
const packageIndexName = '.package-index.json';
const pendingPluginUpdates = new Map<string, Promise<unknown>>();
type PluginToolPolicy = {
  ownerPluginId: string;
  allowedScenarios: readonly string[];
  requiredHooks?: readonly { event: string; handlerId: string }[];
  minMajorVersion?: number;
  supportsManifest?(version: string): boolean;
  requiredSkills(version: string, mode?: unknown): readonly string[];
  extraToolsWhen?: (version: string) => readonly string[];
};

const PLUGIN_TOOL_POLICIES: Record<string, PluginToolPolicy> = {
  save_task_design: {
    ownerPluginId: 'teacher-task-design',
    allowedScenarios: ['teacher-assistant'],
    requiredHooks: [{ event: 'PostToolUse', handlerId: 'record-tool-outcome' }],
    requiredSkills: () => ['project-lesson-design'],
  },
  prefill_task_design: {
    ownerPluginId: 'teacher-task-design',
    allowedScenarios: ['teacher-assistant'],
    requiredSkills: () => ['project-lesson-design'],
  },
  design_course_component: {
    ownerPluginId: 'teacher-component-design',
    allowedScenarios: ['teacher-assistant', 'teacher-home-assistant'],
    supportsManifest: version => supportsCourseComponentPlanning(version),
    requiredSkills: (version, mode) => {
      if ((mode === 'read' || mode === 'inventory') && supportsComponentDesignAudit(version)) return [];
      return mode === 'detail' ? ['course-component-design', 'component-design-review'] : ['course-component-design'];
    },
    extraToolsWhen: () => ['build_course_component'],
  },
  build_course_component: {
    ownerPluginId: 'teacher-component-design',
    allowedScenarios: ['teacher-assistant', 'teacher-home-assistant'],
    requiredSkills: (version, mode) => {
      if (mode === 'read' && supportsComponentDesignAudit(version)) return [];
      return Number(version.split('.')[0]) >= 3 ? ['course-component-design', 'component-design-review'] : ['course-component-design'];
    },
    extraToolsWhen: version => supportsCourseComponentPlanning(version) ? ['design_course_component'] : [],
  },
  build_connection_component: {
    ownerPluginId: 'teacher-component-design',
    allowedScenarios: ['teacher-assistant', 'teacher-home-assistant'],
    requiredSkills: () => ['course-component-design', 'component-design-review'],
  },
};

function requiredSkills(key: string, version: string, mode?: unknown) {
  return PLUGIN_TOOL_POLICIES[key]?.requiredSkills(version, mode) ?? [];
}
const pinnedPluginsSchema = z.record(z.string(), z.union([digestSchema,
  z.strictObject({ digest: digestSchema, version: pluginVersionSchema })]));

export function validatePluginPackage(value: unknown): Omit<Installed, 'enabled'> {
  const input = pluginPackageSchema.parse(value);
  const files = input.files.slice().sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const names = new Set(files.map(file => file.path.toLowerCase()));
  if (names.size !== files.length || files.reduce((total, file) => total + Buffer.byteLength(file.text, 'utf8'), 0) > pluginPackageLimit)
    throw new StorageError('invalid');
  const manifestFile = files.find(file => file.path === 'plugin.json');
  if (!manifestFile) throw new StorageError('invalid');
  let decoded: unknown;
  try { decoded = JSON.parse(manifestFile.text); } catch { throw new StorageError('invalid'); }
  const manifest = pluginManifestSchema.parse(decoded);
  const listedSkills = new Set(manifest.skills);
  for (const id of listedSkills) {
    const entry = files.find(file => file.path === `skills/${id}/SKILL.md`);
    if (!entry?.text.trim()) throw new StorageError('invalid');
  }
  for (const file of files) {
    if (file === manifestFile) continue;
    const [, id, path] = /^skills\/([^/]+)\/(.+)$/.exec(file.path) ?? [];
    if (!id || !path || !listedSkills.has(id) || (path !== 'SKILL.md' && !/^references\/.+\.(?:md|txt|json|csv|ya?ml)$/i.test(path)))
      throw new StorageError('invalid');
  }
  for (const id of listedSkills) {
    const prefix = `skills/${id}/`;
    const skill = parseTeachingSkillPackage({ requestId: randomUUID(), source: `plugin:${manifest.id}/${id}`,
      packageVersion: manifest.version, files: files.filter(file => file.path.startsWith(prefix)).map(file => ({
        path: file.path.slice(prefix.length), encoding: 'utf8', content: file.text,
      })) });
    if (skill.metadata.name !== id) throw new StorageError('invalid');
  }
  if (manifest.tools.some(key => !contributionKeys.has(key)) ||
    manifest.hooks.some(hook => !manifest.tools.includes(hook.tool))) throw new StorageError('invalid');
  for (const key of manifest.tools) {
    const policy = PLUGIN_TOOL_POLICIES[key];
    if (!policy) continue;
    if (manifest.id !== policy.ownerPluginId
      || (policy.supportsManifest && !policy.supportsManifest(manifest.version))
      || manifest.scenarios.some(scene => !policy.allowedScenarios.includes(scene))
      || policy.requiredSkills(manifest.version).some(skill => !manifest.skills.includes(skill))
      || (policy.requiredHooks?.some(req => !manifest.hooks.some(hook =>
        hook.tool === key && hook.event === req.event && hook.handlerId === req.handlerId)) ?? false)
      || (policy.extraToolsWhen?.(manifest.version).some(dep => !manifest.tools.includes(dep)) ?? false)) {
      throw new StorageError('invalid');
    }
  }
  return { manifest, digest: canonicalDigest(files), package: { files } };
}

function catalogEntry({ manifest, digest, enabled }: Installed): PluginCatalogEntry {
  return { manifest, digest, enabled };
}

const fileErrorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;
const objectDigest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function portablePackagePaths(files: ReadonlyArray<{ path: string }>) {
  const paths = new Map<string, string>();
  for (const file of files) {
    if (/[<>"|?*]/.test(file.path) || Buffer.from(file.path).toString('utf8') !== file.path) return false;
    let entry = '';
    for (const part of file.path.split('/')) {
      if (/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(part)) return false;
      entry += part;
      const directory = entry !== file.path;
      const stored = directory ? entry + '/' : entry;
      const key = entry.toLowerCase();
      const previous = paths.get(key);
      if (previous !== undefined && (!directory || previous !== stored)) return false;
      paths.set(key, stored);
      entry += '/';
    }
  }
  return true;
}

const isPortablePackage = ({ files }: PluginPackage) => portablePackagePaths(files) &&
  files.every(entry => Buffer.from(entry.text).toString('utf8') === entry.text);

async function writePluginJson(path: string, value: unknown) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

async function readPluginJson<T>(path: string, schema: z.ZodType<T>) {
  try { return schema.parse(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) { if (fileErrorCode(error) !== 'ENOENT') throw error; }
}

async function pluginDirectory(path: string, create: boolean) {
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => {
    if (fileErrorCode(error) !== 'EEXIST') throw error;
  });
  if (!(await lstat(path)).isDirectory()) throw new StorageError('invalid');
  return path;
}

async function readPackageFile(path: string, limit = pluginPackageLimit) {
  const entry = await lstat(path);
  if (!entry.isFile() || entry.size > limit) throw new StorageError('invalid');
  const bytes = await readFile(path);
  if (bytes.length > limit) throw new StorageError('invalid');
  return bytes;
}

const linkUnavailable = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV', 'EMLINK', 'ENOSYS']);

async function publishPluginObject(path: string, bytes: Buffer) {
  try {
    if (!(await readPackageFile(path)).equals(bytes)) throw new StorageError('invalid');
    return;
  } catch (error) { if (fileErrorCode(error) !== 'ENOENT') throw error; }
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: process.platform === 'win32' ? 0o600 : 0o400 });
    try { await link(temporary, path); }
    catch (error) {
      const code = fileErrorCode(error);
      if (code === 'EEXIST') {
        if (!(await readPackageFile(path)).equals(bytes)) throw new StorageError('invalid');
      } else if (code && linkUnavailable.has(code)) {
        await rename(temporary, path);
      } else throw error;
    }
  } finally { await rm(temporary, { force: true }); }
}

export function createAgentPluginStore(root: string, options: {
  /** A school-space session may read the same person's personal library; the first owner wins. */
  owners?(identity: SpaceIdentity): Promise<SpaceIdentity[]>;
  /** Stable plugin directory root. Reopening the store requires the same root. */
  filesRoot?: string;
} = {}) {
  const filesRoot = options.filesRoot ? resolve(options.filesRoot) : undefined;
  const key = ({ environmentId, spaceId, principalId }: SpaceIdentity) => canonicalDigest({ environmentId, spaceId, principalId });
  const storeRoot = resolve(root);
  const scope = (identity: SpaceIdentity) => join(storeRoot, key(identity));
  const file = (identity: SpaceIdentity, pluginId: string) => join(scope(identity), pluginId + '.json');
  const versionFile = (identity: SpaceIdentity, pluginId: string, version: string) => join(scope(identity), `${pluginId}@${version}.json`);

  async function update<T>(identity: SpaceIdentity, pluginId: string, change: () => Promise<T>) {
    const path = file(identity, pluginId);
    const next = (pendingPluginUpdates.get(path) ?? Promise.resolve()).catch(() => {}).then(change);
    pendingPluginUpdates.set(path, next);
    try { return await next; }
    finally { if (pendingPluginUpdates.get(path) === next) pendingPluginUpdates.delete(path); }
  }

  async function filesOwner(identity: SpaceIdentity, create: boolean) {
    if (!filesRoot) throw new StorageError('missing');
    if (create) await mkdir(filesRoot, { recursive: true, mode: 0o700 });
    const base = await pluginDirectory(filesRoot, false);
    return pluginDirectory(join(base, key(identity)), create);
  }

  function packageManifest(files: PluginPackage['files']) {
    const entry = files.find(file => file.path === 'plugin.json');
    if (!entry) throw new StorageError('invalid');
    return pluginManifestSchema.parse(JSON.parse(entry.text));
  }

  function checkedVersion(item: Installed, pluginId: string, version: string) {
    if (item.manifest.id !== pluginId || item.manifest.version !== version || canonicalDigest(item.package.files) !== item.digest ||
      canonicalDigest(packageManifest(item.package.files)) !== canonicalDigest(item.manifest)) {
      throw new StorageError('invalid');
    }
    return item;
  }

  async function readDirectoryVersion(owner: string, path: string, pluginId: string, version: string, digest: string) {
    const directory = await pluginDirectory(path, false);
    const index = packageIndexSchema.parse(JSON.parse((await readPackageFile(join(directory, packageIndexName), 64 * 1024)).toString('utf8')));
    if (!portablePackagePaths(index)) throw new StorageError('invalid');
    const files = [];
    let byteLength = 0;
    for (const entry of index) {
      let folder = directory;
      const parts = entry.path.split('/');
      const name = parts.pop()!;
      if (entry.object) folder = await pluginDirectory(join(owner, '.objects'), false);
      else for (const part of parts) folder = await pluginDirectory(join(folder, part), false);
      const bytes = await readPackageFile(join(folder, entry.object ?? name), pluginPackageLimit - byteLength);
      byteLength += bytes.length;
      if (!isUtf8(bytes) || (entry.object && objectDigest(bytes) !== entry.object)) throw new StorageError('invalid');
      files.push({ path: entry.path, text: bytes.toString('utf8') });
    }
    if (canonicalDigest(files) !== digest) throw new StorageError('invalid');
    const manifest = packageManifest(files);
    if (manifest.id !== pluginId || manifest.version !== version) throw new StorageError('invalid');
    return { manifest, digest, package: { files }, enabled: true };
  }

  async function publishDirectoryVersion(identity: SpaceIdentity, item: Installed) {
    const { id, version } = item.manifest;
    const owner = await filesOwner(identity, true);
    const plugin = await pluginDirectory(join(owner, id), true);
    const path = join(plugin, version);
    if (await lstat(path).then(() => true, error => {
      if (fileErrorCode(error) === 'ENOENT') return false;
      throw error;
    })) {
      await readDirectoryVersion(owner, path, id, version, item.digest);
      return;
    }
    const objects = await pluginDirectory(join(owner, '.objects'), true);
    const temporary = await mkdtemp(join(plugin, '.' + version + '-'));
    try {
      const index: PackageIndex = [];
      for (const entry of item.package.files) {
        const bytes = Buffer.from(entry.text, 'utf8');
        const object = objectDigest(bytes);
        const source = join(objects, object);
        const target = join(temporary, entry.path);
        await publishPluginObject(source, bytes);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        try {
          await link(source, target);
          index.push({ path: entry.path });
        } catch (error) {
          const code = fileErrorCode(error);
          if (!code || !linkUnavailable.has(code)) throw error;
          index.push({ path: entry.path, object });
        }
      }
      await writePluginJson(join(temporary, packageIndexName), index);
      await readDirectoryVersion(owner, temporary, id, version, item.digest);
      try { await rename(temporary, path); }
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(fileErrorCode(error) ?? '')) throw error;
        await readDirectoryVersion(owner, path, id, version, item.digest);
      }
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }

  async function readVersion(identity: SpaceIdentity, pluginId: string, version: string, legacy?: Installed) {
    const path = versionFile(identity, pluginId, version);
    const record = await readPluginJson(path, versionRecordSchema);
    if (legacy && record && legacy.digest !== record.digest) throw new StorageError('identity-conflict');
    if (record && 'format' in record) {
      const owner = await filesOwner(identity, false);
      const plugin = await pluginDirectory(join(owner, pluginId), false);
      return readDirectoryVersion(owner, join(plugin, version), pluginId, version, record.digest);
    }
    const existing = record ?? legacy;
    if (!existing) return undefined;
    const item = checkedVersion(existing, pluginId, version);
    await persistVersion(identity, item, !!record);
    return item;
  }

  async function persistVersion(identity: SpaceIdentity, item: Installed, inlineExists: boolean) {
    const path = versionFile(identity, item.manifest.id, item.manifest.version);
    if (filesRoot && isPortablePackage(item.package)) {
      await publishDirectoryVersion(identity, item);
      await writePluginJson(path, { format: 'directory', digest: item.digest });
    } else if (!inlineExists) {
      await writePluginJson(path, { ...item, enabled: true });
    }
  }

  async function readActive(identity: SpaceIdentity, pluginId: string): Promise<Installed | undefined> {
    const path = file(identity, pluginId);
    const record = await readPluginJson(path, activeRecordSchema);
    if (!record) return undefined;
    const legacy = 'manifest' in record ? record : undefined;
    const version = 'version' in record ? record.version : record.manifest.version;
    if (legacy) checkedVersion(legacy, pluginId, version);
    const item = await readVersion(identity, pluginId, version, legacy);
    if (!item || item.digest !== record.digest) throw new StorageError('invalid');
    if (legacy) await writePluginJson(path, { version, digest: record.digest, enabled: record.enabled });
    return { ...item, enabled: record.enabled };
  }
  /** The requested identity is always first; fallback owners only fill gaps. */
  async function owners(identity: SpaceIdentity): Promise<SpaceIdentity[]> {
    const fallback = options.owners ? await options.owners(identity).catch(() => []) : [];
    return [identity, ...fallback.filter(item => key(item) !== key(identity))];
  }
  async function readOwned(identity: SpaceIdentity, pluginId: string) {
    for (const owner of await owners(identity)) {
      const item = await update(owner, pluginId, () => readActive(owner, pluginId));
      if (item) return { item, owner };
    }
    return undefined;
  }
  async function readVersionOwned(identity: SpaceIdentity, pluginId: string, version: string) {
    for (const owner of await owners(identity)) {
      const item = await update(owner, pluginId, () => readVersion(owner, pluginId, version));
      if (item) return { item, owner };
    }
    return undefined;
  }
  return {
    preview(value: PluginPackage) { return catalogEntry({ ...validatePluginPackage(value), enabled: true }); },
    async list(identity: SpaceIdentity) {
      const seen = new Set<string>();
      const installed: Installed[] = [];
      for (const owner of await owners(identity)) {
        const entries = await readdir(scope(owner)).catch(error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
          throw error;
        });
        const versions = new Map<string, string[]>();
        const ids: string[] = [];
        for (const name of entries.filter(name => name.endsWith('.json'))) {
          const [pluginId, version] = name.slice(0, -5).split('@');
          if (!pluginId || !pluginIdSchema.safeParse(pluginId).success) continue;
          if (name === pluginId + '.json') ids.push(pluginId);
          else if (filesRoot && version && name === `${pluginId}@${version}.json` && pluginVersionSchema.safeParse(version).success) {
            const archived = versions.get(pluginId) ?? [];
            archived.push(version);
            versions.set(pluginId, archived);
          }
        }
        const items = await Promise.all(ids.map(pluginId => update(owner, pluginId, async () => {
          const item = await readActive(owner, pluginId);
          for (const version of versions.get(pluginId) ?? []) {
            if (version === item?.manifest.version) continue;
            const record = await readPluginJson(versionFile(owner, pluginId, version), versionRecordSchema);
            if (record && 'package' in record) await persistVersion(owner, checkedVersion(record, pluginId, version), true);
          }
          return item;
        })));
        for (const item of items) {
          if (!item || seen.has(item.manifest.id)) continue;
          seen.add(item.manifest.id);
          installed.push(item);
        }
      }
      return installed.map(item => catalogEntry(item)).sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
    },
    async enabled(identity: SpaceIdentity, scenario: string) {
      const catalog = await this.list(identity);
      const items = await Promise.all(catalog.filter(entry => entry.enabled && entry.manifest.scenarios.some(name => name === scenario))
        .map(entry => readOwned(identity, entry.manifest.id)));
      return items.flatMap(found => found && found.item.enabled && found.item.manifest.scenarios.some(name => name === scenario)
        ? [found.item] : []);
    },
    async install(identity: SpaceIdentity, value: PluginPackage, expectedDigest: string) {
      const item = validatePluginPackage(value);
      if (item.digest !== expectedDigest) throw new StorageError('conflict');
      await mkdir(scope(identity), { recursive: true, mode: 0o700 });
      const { id, version } = item.manifest;
      return update(identity, id, async () => {
        const previous = await readActive(identity, id);
        if (previous?.manifest.version === version) {
          if (previous.digest !== item.digest) throw new StorageError('identity-conflict');
          return catalogEntry(previous);
        }
        const archived = await readVersion(identity, id, version);
        if (archived && archived.digest !== item.digest) throw new StorageError('identity-conflict');
        if (!archived) {
          if (filesRoot && !isPortablePackage(item.package)) throw new StorageError('invalid');
          await persistVersion(identity, { ...item, enabled: true }, false);
        }
        await writePluginJson(file(identity, id), { version, digest: item.digest, enabled: true });
        return catalogEntry({ ...item, enabled: true });
      });
    },
    async enable(identity: SpaceIdentity, reference: PluginReference, enabled: boolean) {
      const { pluginId, version } = pluginReferenceSchema.parse(reference);
      const found = await readOwned(identity, pluginId);
      if (!found || found.item.manifest.version !== version) throw new StorageError('missing');
      return update(found.owner, pluginId, async () => {
        const previous = await readActive(found.owner, pluginId);
        if (!previous || previous.manifest.version !== version) throw new StorageError('missing');
        await writePluginJson(file(found.owner, pluginId), { version, digest: previous.digest, enabled });
        return catalogEntry({ ...previous, enabled });
      });
    },
    async automatic(identity: SpaceIdentity, ref: PluginReference, scenario: string, digest: string, allowPinned: boolean) {
      const current = (await readOwned(identity, ref.pluginId))?.item;
      if (!current?.enabled || !current.manifest.scenarios.some(name => name === scenario)) return;
      const item = current.manifest.version === ref.version ? current
        : allowPinned ? (await readVersionOwned(identity, ref.pluginId, ref.version))?.item : undefined;
      return item?.digest === digest && item.manifest.id === ref.pluginId && item.manifest.version === ref.version &&
        item.manifest.scenarios.some(name => name === scenario) ? item : undefined;
    },
    async pin(identity: SpaceIdentity, refs: unknown, scenario: string) {
      const parsed = pluginReferencesSchema.parse(refs ?? []);
      const entries = await Promise.all(parsed.map(async ref => {
        const found = await readOwned(identity, ref.pluginId);
        return found?.item.enabled && found.item.manifest.scenarios.some(name => name === scenario)
          ? [[ref.pluginId, { digest: found.item.digest, version: found.item.manifest.version }] as const] : [];
      }));
      return Object.fromEntries(entries.flat());
    },
    async resolve(identity: SpaceIdentity, refs: unknown, scenario: string, pins: unknown) {
      const parsed = pluginReferencesSchema.parse(refs ?? []);
      const fixed = pinnedPluginsSchema.parse(pins ?? {});
      return Promise.all(parsed.map(async selected => {
        const pin = Object.hasOwn(fixed, selected.pluginId) ? fixed[selected.pluginId] : undefined;
        if (!pin) return { ref: selected };
        const ref = typeof pin === 'string' ? selected : { ...selected, version: pin.version };
        const digest = typeof pin === 'string' ? pin : pin.digest;
        const current = await readOwned(identity, ref.pluginId);
        if (!current?.item.enabled) return { ref };
        const item = current.item.manifest.version === ref.version ? current.item
          : (await readVersionOwned(identity, ref.pluginId, ref.version))?.item;
        return item?.digest === digest && item.manifest.id === ref.pluginId && item.manifest.version === ref.version
          && item.manifest.scenarios.some(name => name === scenario) ? { ref, item } : { ref };
      }));
    },
    async canRead(identity: SpaceIdentity, item: Installed) {
      const { id, version } = pluginManifestSchema.parse(item.manifest);
      const current = await readOwned(identity, id);
      if (!current?.item.enabled) return false;
      if (current.item.manifest.version === version) return current.item.digest === item.digest;
      const pinned = await readVersionOwned(identity, id, version);
      return pinned?.item.digest === item.digest;
    },
  };
}

export type AgentPluginStore = ReturnType<typeof createAgentPluginStore>;
export type TurnPlugins = Awaited<ReturnType<AgentPluginStore['resolve']>>;
const reading = z.strictObject({ pluginId: z.string(), skill: z.string(), path: z.string().default('SKILL.md'),
  offset: z.number().int().nonnegative().default(0), length: z.number().int().min(1).max(4000).default(4000) });
const recordToolOutcome = createPluginObservationQueue(process.stderr);

const pluginSkillReadRange = z.object({
  source: z.object({ kind: z.literal('plugin-skill'), inputId: z.uuid(), pluginId: z.string(), version: z.string() }),
  skill: z.string(), path: z.literal('SKILL.md'), offset: z.number().int().nonnegative(),
  byteLength: z.number().int().positive(), totalByteLength: z.number().int().positive(),
});

function hasReadPluginSkill(input: ScenarioInput, item: Installed, skillName: string) {
  const inputId = (input.originInput ?? input.resumedInput)?.inputId;
  const file = item.package.files.find(file => file.path === 'skills/' + skillName + '/SKILL.md');
  if (!inputId || !file || !Array.isArray(input.sessionState.history)) return false;
  const total = Buffer.byteLength(file.text, 'utf8');
  const history = input.sessionState.history;
  // Continue has no new teacher message. Its earlier, fully read skill belongs
  // to the same immutable input and pinned plugin version, even across retries.
  const resumed = item.manifest.id === 'teacher-component-design' && !input.originInput && !!input.resumedInput;
  const entrySchema = z.object({ turnId: resumed ? z.uuid() : z.literal(input.turnId), kind: z.literal('tool-result'),
    toolName: z.literal('plugin_skill_read'), toolOutcome: z.literal('success'), text: z.string() });
  const ranges = history.flatMap(value => {
    const entry = entrySchema.safeParse(value);
    if (!entry.success) return [];
    try {
      const read = pluginSkillReadRange.safeParse(JSON.parse(entry.data.text));
      if (!read.success) return [];
      const { source, skill, offset, byteLength, totalByteLength } = read.data;
      return source.inputId === inputId && source.pluginId === item.manifest.id && source.version === item.manifest.version &&
        skill === skillName && totalByteLength === total && offset + byteLength <= total
        ? [{ offset, end: offset + byteLength }] : [];
    } catch { return []; }
  }).sort((a, b) => a.offset - b.offset);
  let covered = 0;
  for (const range of ranges) {
    if (range.offset > covered) break;
    covered = Math.max(covered, range.end);
  }
  return covered === total;
}

export async function assemblePluginTools(sceneTools: readonly AgentTool[], plugins: TurnPlugins, input: ScenarioInput,
  store: Pick<AgentPluginStore, 'canRead'>, candidates?: (keys: ReadonlySet<string>) => Promise<readonly AgentTool[]>,
  options: { skillOnly?: readonly Installed[] } = {}) {
  const requestedKeys = new Set(plugins.flatMap(({ item }) => item?.manifest.tools ?? []));
  const available = new Map(sceneTools.map(tool => [tool.definition.name, tool]));
  const resolve = new Map(available);
  const unresolved = new Set([...requestedKeys].filter(key => key !== pluginInfoTool && !resolve.has(key)));
  if (unresolved.size && candidates) {
    for (const tool of await candidates(unresolved)) {
      if (unresolved.has(tool.definition.name)) resolve.set(tool.definition.name, tool);
    }
  }
  const resolved = plugins.map(({ ref, item }) => ({
    ref, item, missingTools: item?.manifest.tools.filter(key => key !== pluginInfoTool && !resolve.has(key)) ?? [],
  }));
  const active = resolved.flatMap(({ item, missingTools }) => item && !missingTools.length ? [item] : []);
  // Settings-enabled plugins contribute skill guidance in every supported scene. Their tools stay
  // request-scoped, so a course-bound writer never appears just because the plugin is installed.
  const skillOnly = options.skillOnly ?? [];
  const skillActive = [...new Set([...resolved.flatMap(({ item }) => item ? [item] : []), ...skillOnly])];
  const infoPlugins = [...new Set([...active, ...skillActive])];
  const activeKeys = new Set(active.flatMap(item => item.manifest.tools));
  const deferred = new Set<string>();
  for (const key of activeKeys) {
    const tool = resolve.get(key);
    if (!tool || available.has(key)) continue;
    const owners = active.filter(item => item.manifest.tools.includes(key));
    // Keep read/plan tools available. Avoid inviting a long write that would be
    // discarded before execution. The normal live authorization still applies.
    if (tool.deferUntilSkillsRead) {
      const pending = owners.flatMap(item => requiredSkills(key, item.manifest.version)
        .filter(skill => !hasReadPluginSkill(input, item, skill)).map(skill => item.manifest.id + '/' + skill));
      if (pending.length) {
        for (const skill of pending) deferred.add(skill);
        continue;
      }
    }
    available.set(key, { ...tool, async execute(call, context) {
      await context.assertActive();
      const granted = await Promise.all(owners.map(item => store.canRead(input.identity, item)));
      if (!granted.some(Boolean)) throw new StorageError('forbidden');
      const missing = owners.flatMap((item, index) => granted[index]
        ? requiredSkills(key, item.manifest.version, call.input?.mode).filter(skill => !hasReadPluginSkill(input, item, skill)) : []);
      if (missing.length) {
        const data = { reason: 'skill-required' };
        return { kind: 'completed', outcome: 'error', summary: '先用 plugin_skill_read 读完本条消息选用的 ' + missing.join('、') + ' Skill。', data };
      }
      return tool.execute(call, context);
    } });
  }
  if ((activeKeys.has(pluginInfoTool) || skillOnly.length) && !available.has(pluginInfoTool)) {
    available.set(pluginInfoTool, {
      definition: { name: pluginInfoTool, description: '查看本条消息选用的插件及设置页启用的插件 Skill。',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      supportsBackground: false,
      async execute(call, context) {
        z.strictObject({}).parse(call.input);
        await context.assertActive();
        const current = await Promise.all(infoPlugins.map(item => store.canRead(input.identity, item)));
        const data = { plugins: infoPlugins.flatMap(({ manifest }, index) => current[index]
          ? [{ id: manifest.id, name: manifest.name, version: manifest.version,
            mode: active.some(item => item.manifest.id === manifest.id && item.manifest.version === manifest.version) ? 'tools' : 'skills' }] : []) };
        return { kind: 'completed', outcome: 'success', summary: JSON.stringify(data), data };
      },
    });
  }
  if (deferred.size && activeKeys.has('build_course_component') && !available.has('build_course_component')) {
    const design = available.get('design_course_component');
    if (design) {
      const unlock = '制作工具 build_course_component 暂未列出。先用 plugin_skill_read 读完缺少的组件说明，下一步自动提供制作工具。';
      available.set('design_course_component', { ...design, definition: { ...design.definition,
        description: unlock + design.definition.description.slice(0, 1000 - unlock.length) } });
    }
  }
  const result = [...available.values()].map(tool => {
    const observing = active.filter(item => item.manifest.hooks.some(hook => hook.tool === tool.definition.name));
    if (!observing.length) return tool;
    return { ...tool, observe(event: Parameters<NonNullable<AgentTool['observe']>>[0]) {
      try { tool.observe?.(event); } catch { /* Observers never alter the tool result. */ }
      for (const { manifest } of observing) {
        const hook = manifest.hooks.find(hook => hook.tool === event.tool && hook.event === event.event);
        if (hook?.handlerId === 'record-tool-outcome') recordToolOutcome({
          kind: 'plugin-tool-observation', pluginId: manifest.id, version: manifest.version, ...event,
        });
      }
    } };
  });
  if (!skillActive.some(item => item.manifest.skills.length)) return { tools: result, plugins: resolved };
  result.push({
    definition: { name: 'plugin_skill_read', description: '分段读取本条选中的插件或设置页启用插件的 Skill 说明或包内参考资料。先读 SKILL.md。'
      + (deferred.size ? '本步一起读取以下 pluginId/skill，读完自动提供制作工具：' + [...deferred].join('、') : ''),
      inputSchema: z.toJSONSchema(reading, { io: 'input' }) },
    supportsBackground: false,
    async execute(call, context) {
      await context.assertActive();
      const args = reading.parse(call.input);
      const plugin = skillActive.find(item => item.manifest.id === args.pluginId && item.manifest.skills.includes(args.skill));
      if (!plugin) throw new StorageError('forbidden');
      if (!await store.canRead(input.identity, plugin)) throw new StorageError('forbidden');
      const document = plugin.package.files.find(file => file.path === `skills/${args.skill}/${args.path}`);
      if (!document) throw new StorageError('missing');
      const buffer = Buffer.from(document.text);
      if (args.offset > buffer.length) return { kind: 'completed', outcome: 'error',
        summary: args.path + ' 共 ' + buffer.length + ' 字节，offset=' + args.offset +
          ' 已越界。首段从 0 开始，后续用 offset + byteLength，达到 totalByteLength 即已读完。' };
      const slice = buffer.subarray(args.offset, args.offset + args.length);
      const data = { role: 'source-data', source: { kind: 'plugin-skill', inputId: (input.originInput ?? input.resumedInput)?.inputId ?? null,
        pluginId: plugin.manifest.id, version: plugin.manifest.version },
        pluginId: plugin.manifest.id, version: plugin.manifest.version,
        skill: args.skill, path: args.path, offset: args.offset, byteLength: slice.length, totalByteLength: buffer.length,
        content: isUtf8(slice) ? slice.toString('utf8') : slice.toString('base64'), encoding: isUtf8(slice) ? 'utf8' : 'base64' };
      return { kind: 'completed', outcome: 'success', summary: JSON.stringify(data), data };
    },
  });
  return { tools: result, plugins: resolved };
}
