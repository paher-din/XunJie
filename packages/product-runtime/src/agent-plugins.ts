import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import { pluginManifestSchema, pluginPackageLimit, pluginPackageSchema, pluginReferencesSchema, pluginVersionSchema, type PluginCatalogEntry,
  type PluginPackage, type PluginReference } from '@xunjie/contracts/agent-plugins';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { supportsComponentDesignAudit, supportsCourseComponentPlanning } from '@xunjie/contracts/course-component-design';
import type { AgentTool, ScenarioInput } from '@xunjie/agent-runtime';
import { parseTeachingSkillPackage } from '@xunjie/learning-space/skill-packages';
import { createPluginObservationQueue } from './plugin-observations.js';
import { builtinTaskDesignSkill, skillAutoUseSchema, skillAutoUseKeySchema } from '@xunjie/contracts/agent-skills';

// Business keys are resolved only from tools granted by the concrete scene.
const pluginInfoTool = 'read_plugin_info';
const contributionKeys = new Set([
  'read_course_task', 'read_design_material', 'create_design_proposal', 'preview_course_release', 'save_task_design',
  'read_course_release_result', 'design_course_component', 'build_course_component', 'build_connection_component', 'list_materials', 'read_personal_material', 'read_pdf_text', pluginInfoTool,
]);
const installedSchema = z.object({
  manifest: pluginManifestSchema, digest: z.string(), enabled: z.boolean(), package: pluginPackageSchema,
  autoUse: z.boolean().optional(),
});
type Installed = z.infer<typeof installedSchema>;
export type InstalledPlugin = Installed;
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
    allowedScenarios: ['teacher-assistant'],
    supportsManifest: version => supportsCourseComponentPlanning(version),
    requiredSkills: (version, mode) => {
      if ((mode === 'read' || mode === 'inventory') && supportsComponentDesignAudit(version)) return [];
      return mode === 'detail' ? ['course-component-design', 'component-design-review'] : ['course-component-design'];
    },
    extraToolsWhen: () => ['build_course_component'],
  },
  build_course_component: {
    ownerPluginId: 'teacher-component-design',
    allowedScenarios: ['teacher-assistant'],
    requiredSkills: (version, mode) => {
      if (mode === 'read' && supportsComponentDesignAudit(version)) return [];
      return Number(version.split('.')[0]) >= 3 ? ['course-component-design', 'component-design-review'] : ['course-component-design'];
    },
    extraToolsWhen: version => supportsCourseComponentPlanning(version) ? ['design_course_component'] : [],
  },
  build_connection_component: {
    ownerPluginId: 'teacher-component-design',
    allowedScenarios: ['teacher-assistant'],
    requiredSkills: () => ['course-component-design', 'component-design-review'],
  },
};

function requiredSkills(key: string, version: string, mode?: unknown) {
  return PLUGIN_TOOL_POLICIES[key]?.requiredSkills(version, mode) ?? [];
}
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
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

function catalogEntry({ manifest, digest, enabled, autoUse }: Installed): PluginCatalogEntry {
  return { manifest, digest, enabled, ...(autoUse !== undefined ? { autoUse } : {}) };
}

export function createAgentPluginStore(root: string) {
  const scope = ({ environmentId, spaceId, principalId }: SpaceIdentity) =>
    join(root, canonicalDigest({ environmentId, spaceId, principalId }));
  const file = (identity: SpaceIdentity, pluginId: string) => join(scope(identity), pluginId + '.json');
  const pending = new Map<string, Promise<unknown>>();
  async function read(path: string): Promise<Installed | undefined> {
    try { return installedSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  async function update(path: string, change: (previous: Installed | undefined) => Installed | Promise<Installed>) {
    const next = (pending.get(path) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const previous = await read(path);
      const item = await change(previous);
      if (item === previous) return catalogEntry(item);
      const temporary = path + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, JSON.stringify(item), { flag: 'wx', mode: 0o600 });
        await rename(temporary, path);
      } finally { await rm(temporary, { force: true }).catch(() => {}); }
      return catalogEntry(item);
    });
    pending.set(path, next);
    try { return await next; }
    finally { if (pending.get(path) === next) pending.delete(path); }
  }
  return {
    async skillAutomation(identity: SpaceIdentity): Promise<Record<string, boolean>> {
      const folder = join(scope(identity), 'skill-automation');
      const names = await readdir(folder).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      });
      const pairs = await Promise.all(names.flatMap(name => {
        const key = skillAutoUseKeySchema.safeParse(name).data;
        if (!key) return [];
        return [readFile(join(folder, key), 'utf8').then(value => [key, value === 'true'] as const)];
      }));
      return { [builtinTaskDesignSkill]: true, ...Object.fromEntries(pairs) };
    },
    async setSkillAutomation(identity: SpaceIdentity, value: unknown) {
      const { skillId, autoUse } = skillAutoUseSchema.parse(value);
      const folder = join(scope(identity), 'skill-automation');
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const temp = join(folder, randomUUID() + '.tmp');
      try {
        await writeFile(temp, String(autoUse), { flag: 'wx', mode: 0o600 });
        await rename(temp, join(folder, skillId));
      } finally { await rm(temp, { force: true }).catch(() => {}); }
      return { skillId, autoUse };
    },
    preview(value: PluginPackage) { return catalogEntry({ ...validatePluginPackage(value), enabled: true }); },
    async list(identity: SpaceIdentity) {
      const entries = await readdir(scope(identity)).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      });
      const installed = await Promise.all(entries.filter(name => /^[a-z][a-z0-9-]*\.json$/.test(name))
        .map(name => read(join(scope(identity), name))));
      return installed.flatMap(item => item ? [catalogEntry(item)] : []).sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
    },
    async install(identity: SpaceIdentity, value: PluginPackage, expectedDigest: string) {
      const item = validatePluginPackage(value);
      if (item.digest !== expectedDigest) throw new StorageError('conflict');
      await mkdir(scope(identity), { recursive: true, mode: 0o700 });
      return update(file(identity, item.manifest.id), async previous => {
        if (previous?.manifest.version === item.manifest.version) {
          if (previous.digest !== item.digest) throw new StorageError('identity-conflict');
          return previous;
        }
        const versionPath = join(scope(identity), `${item.manifest.id}@${item.manifest.version}.json`);
        const archived = await read(versionPath);
        if (archived && archived.digest !== item.digest) throw new StorageError('identity-conflict');
        if (!archived) {
          const temporary = versionPath + '.' + randomUUID() + '.tmp';
          try {
            await writeFile(temporary, JSON.stringify({ ...item, enabled: true }), { flag: 'wx', mode: 0o600 });
            await rename(temporary, versionPath);
          } finally { await rm(temporary, { force: true }).catch(() => {}); }
        }
        return { ...item, enabled: previous?.enabled ?? true, autoUse: previous?.autoUse ?? false };
      });
    },
    async enable(identity: SpaceIdentity, reference: PluginReference, enabled: boolean) {
      return update(file(identity, reference.pluginId), previous => {
        if (!previous || previous.manifest.version !== reference.version) throw new StorageError('missing');
        return { ...previous, enabled };
      });
    },
    async setAutoUse(identity: SpaceIdentity, reference: PluginReference, autoUse: boolean) {
      return update(file(identity, reference.pluginId), previous => {
        if (!previous || previous.manifest.version !== reference.version) throw new StorageError('missing');
        return { ...previous, autoUse };
      });
    },
    async automatic(identity: SpaceIdentity, ref: PluginReference, scenario: string, digest: string, allowPinned: boolean) {
      const current = await read(file(identity, ref.pluginId));
      if (!current?.enabled || !current.autoUse || !current.manifest.scenarios.some(name => name === scenario)) return;
      const item = current.manifest.version === ref.version ? current
        : allowPinned ? await read(join(scope(identity), `${ref.pluginId}@${ref.version}.json`)) : undefined;
      return item?.digest === digest && item.manifest.id === ref.pluginId && item.manifest.version === ref.version &&
        item.manifest.scenarios.some(name => name === scenario) ? item : undefined;
    },
    async pin(identity: SpaceIdentity, refs: unknown, scenario: string) {
      const parsed = pluginReferencesSchema.parse(refs ?? []);
      const entries = await Promise.all(parsed.map(async ref => {
        const item = await read(file(identity, ref.pluginId));
        return item?.enabled && item.manifest.scenarios.some(name => name === scenario)
          ? [[ref.pluginId, { digest: item.digest, version: item.manifest.version }] as const] : [];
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
        const current = await read(file(identity, ref.pluginId));
        if (!current?.enabled) return { ref };
        const item = current.manifest.version === ref.version ? current
          : await read(join(scope(identity), `${ref.pluginId}@${ref.version}.json`));
        return item?.digest === digest && item.manifest.id === ref.pluginId && item.manifest.version === ref.version
          && item.manifest.scenarios.some(name => name === scenario) ? { ref, item } : { ref };
      }));
    },
    async canRead(identity: SpaceIdentity, item: Installed) {
      const current = await read(file(identity, item.manifest.id));
      if (!current?.enabled) return false;
      if (current.manifest.version === item.manifest.version) return current.digest === item.digest;
      const pinned = await read(join(scope(identity), `${item.manifest.id}@${item.manifest.version}.json`));
      return pinned?.digest === item.digest;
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
  const entrySchema = z.object({ turnId: z.literal(input.turnId), kind: z.literal('tool-result'),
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
  store: Pick<AgentPluginStore, 'canRead'>, candidates?: (keys: ReadonlySet<string>) => Promise<readonly AgentTool[]>) {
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
  const activeKeys = new Set(active.flatMap(item => item.manifest.tools));
  for (const key of activeKeys) {
    const tool = resolve.get(key);
    if (!tool || available.has(key)) continue;
    const owners = active.filter(item => item.manifest.tools.includes(key));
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
  if (activeKeys.has(pluginInfoTool) && !available.has(pluginInfoTool)) {
    available.set(pluginInfoTool, {
      definition: { name: pluginInfoTool, description: '查看本条消息选用的插件及其固定版本。',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      supportsBackground: false,
      async execute(call, context) {
        z.strictObject({}).parse(call.input);
        await context.assertActive();
        const current = await Promise.all(active.map(item => store.canRead(input.identity, item)));
        const data = { plugins: active.flatMap(({ manifest }, index) => current[index]
          ? [{ id: manifest.id, name: manifest.name, version: manifest.version }] : []) };
        return { kind: 'completed', outcome: 'success', summary: JSON.stringify(data), data };
      },
    });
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
  if (!active.some(item => item.manifest.skills.length)) return { tools: result, plugins: resolved };
  result.push({
    definition: { name: 'plugin_skill_read', description: '分段读取本条选中的插件 Skill 说明或包内参考资料。先读 SKILL.md。', inputSchema: z.toJSONSchema(reading, { io: 'input' }) },
    supportsBackground: false,
    async execute(call, context) {
      await context.assertActive();
      const args = reading.parse(call.input);
      const plugin = active.find(item => item.manifest.id === args.pluginId && item.manifest.skills.includes(args.skill));
      if (!plugin) throw new StorageError('forbidden');
      if (!await store.canRead(input.identity, plugin)) throw new StorageError('forbidden');
      const document = plugin.package.files.find(file => file.path === `skills/${args.skill}/${args.path}`);
      if (!document) throw new StorageError('missing');
      const buffer = Buffer.from(document.text);
      if (args.offset > buffer.length) throw new StorageError('invalid');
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
