import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { StorageError, type Migration, type OwnedStorage, type OwnedTransaction } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import type { SourceRow, SourceSpec } from '@xunjie/storage/source-closure';
import {
  componentAnyManifestSchema,
  componentImportSchema,
  componentValidationReportSchema,
  manifestAlgorithm,
  manifestCapabilityLevel,
  manifestDependencies,
  manifestResources,
  runtimeAdapter,
  type ComponentAnyManifest,
  type ComponentImport,
  type ComponentPreparationReport,
  type ComponentValidationReport,
} from '@xunjie/contracts/components';
import type { CourseDeployment } from '@xunjie/contracts/courses';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import {
  approvedComponentDependencySchema,
  componentAgentDryRunTraceSchema,
  componentTaskSyncResultSchema,
  componentTaskUsageSchema,
  teacherComponentAuthoredSourceSchema,
  teacherComponentDetailSchema,
  teacherComponentDraftMetadataSchema,
  teacherComponentDraftSchema,
  teacherComponentItemSchema,
  teacherComponentLibraryCommandSchema,
  teacherComponentLibraryListSchema,
  teacherComponentVersionSummarySchema,
  type ComponentAgentDryRunInput,
  type ComponentAgentDryRunTrace,
  type ComponentTaskUsage,
  type TeacherComponentAuthoredSource,
  type TeacherComponentDetail,
  type TeacherComponentDraft,
  type TeacherComponentDraftMetadata,
  type TeacherComponentItem,
  type TeacherComponentLibraryList,
  type TeacherComponentVersionSummary,
} from '@xunjie/contracts/teacher-component-library';
import { teacherDraftSchema, useLibraryActivityVersion } from '@xunjie/contracts/teacher-agent';
import { contentResourceId, contentSha256 } from '../content-address.js';
import { validateForPublication } from '../courses/component-presentation.js';
import { validateComponentPackage } from '../courses/component-validator.js';
import {
  aggregateComponentPreparationReports,
  manifestExecutionKind,
} from '../courses/component-preparation-diagnostics.js';
import {
  extractComponentFromTeachingArtifact,
  listExtractableArtifacts,
  readExtractableArtifactPayload,
} from './artifact-to-component.js';

const MARK_JS_RESOURCE_ID = '0445d39b-51ce-4481-9a60-798b92d3a2e6';
const MARK_JS_RELATIVE_PATH = 'components/material-annotation/vendor/mark.min.js';

async function resolveApprovedDependencyBytes(relativePath: string): Promise<Buffer> {
  const candidates = [dirname(fileURLToPath(import.meta.url)), process.cwd()];
  for (const start of candidates) {
    let cursor = start;
    for (let depth = 0; depth < 8; depth++) {
      const target = join(cursor, relativePath);
      if (existsSync(target)) return readFile(target);
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  }
  return fail('missing');
}

export async function listApprovedDependencies() {
  const bytes = await resolveApprovedDependencyBytes(MARK_JS_RELATIVE_PATH);
  const sha256 = contentSha256(bytes);
  return [
    approvedComponentDependencySchema.parse({
      dependencyId: 'mark-js',
      package: 'mark.js',
      version: '8.11.1',
      role: 'script',
      mediaType: 'text/javascript',
      capability: 'material.highlight',
      globalName: 'Mark',
      description: '在受限沙箱内对课堂阅读材料与笔记进行高亮标记',
      license: 'MIT',
      resourceId: MARK_JS_RESOURCE_ID,
      sha256,
      byteLength: bytes.byteLength,
      contentBase64: bytes.toString('base64'),
      selfTestSteps: [{
        kind: 'dependency-loads',
        checkId: 'loads-highlight-library',
        dependencyIds: ['mark-js'],
        expect: { globalName: 'Mark' },
      }],
    }),
  ];
}

export const teacherComponentLibraryMigration: Migration = {
  version: 49,
  formerVersion: 45,
  name: 'local-teacher-component-library',
  sql: `
    CREATE TABLE teacher_component_items(
      component_id uuid PRIMARY KEY,
      environment_id text NOT NULL,
      space_id text NOT NULL,
      principal_id text NOT NULL,
      status text NOT NULL CHECK(status IN ('draft','active','archived')),
      origin text NOT NULL CHECK(origin IN ('authored','imported','forked','artifact-extracted')),
      forked_from_component_id uuid,
      forked_from_version integer,
      title text NOT NULL,
      summary text NOT NULL DEFAULT '',
      tags jsonb NOT NULL DEFAULT '[]',
      capability_level text NOT NULL CHECK(capability_level IN ('C1','C2','C3','C4')),
      format_version integer NOT NULL,
      latest_version integer,
      active_draft_id uuid,
      validation_valid boolean NOT NULL DEFAULT false,
      error_count integer NOT NULL DEFAULT 0,
      warning_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX teacher_component_items_scope
      ON teacher_component_items(environment_id,space_id,principal_id,status);
    CREATE TABLE teacher_component_drafts(
      draft_id uuid PRIMARY KEY,
      component_id uuid NOT NULL REFERENCES teacher_component_items(component_id) ON DELETE CASCADE,
      base_version integer,
      title text NOT NULL,
      summary text NOT NULL DEFAULT '',
      tags jsonb NOT NULL DEFAULT '[]',
      manifest jsonb NOT NULL,
      authored_source jsonb,
      metadata jsonb,
      resource_pins jsonb NOT NULL DEFAULT '[]',
      validation jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE TABLE teacher_component_versions(
      component_id uuid NOT NULL REFERENCES teacher_component_items(component_id) ON DELETE CASCADE,
      version integer NOT NULL,
      format_version integer NOT NULL,
      title text NOT NULL,
      summary text NOT NULL DEFAULT '',
      tags jsonb NOT NULL DEFAULT '[]',
      capability_level text NOT NULL CHECK(capability_level IN ('C1','C2','C3','C4')),
      definition_digest text NOT NULL,
      manifest jsonb NOT NULL,
      resource_pins jsonb NOT NULL DEFAULT '[]',
      license text,
      published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(component_id,version)
    );
  `,
};

export const componentPresentationMigration: Migration = {
  version: 50,
  formerVersion: 46,
  name: 'teacher-component-presentation-receipt',
  sql: 'ALTER TABLE teacher_component_versions ADD COLUMN presentation jsonb',
};

export const componentDeletionMigration: Migration = {
  version: 51,
  name: 'teacher-component-deletion',
  sql: 'ALTER TABLE teacher_component_items ADD COLUMN deleted_at timestamptz',
};

const resourcePinSchema = z.object({
  slot: z.string().min(1).max(240),
  kind: z.enum(['entry', 'dependency', 'algorithm', 'runtime']),
  resourceId: z.uuid(),
  storageResourceId: z.uuid(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  byteLength: z.number().int().positive(),
  mediaType: z.string().min(1).max(200),
}).strict();
type ResourcePin = z.infer<typeof resourcePinSchema>;

const manifestDigest = (manifest: unknown) => createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
const fail = (code: 'forbidden' | 'missing' | 'invalid' | 'conflict' | 'identity-conflict' | 'corrupt'): never => {
  throw new StorageError(code);
};
const requestKey = (requestId: string) => operationId('teacher-component-library:' + requestId);
const draftPinRef = (draftId: string, slot: string) => `teacher-component-draft:${draftId}:${slot}`;
const versionPinRef = (componentId: string, version: number, slot: string) => `teacher-component-version:${componentId}:${version}:${slot}`;

function extractPinsFromRows(rows: readonly SourceRow[]): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    const pins = z.array(resourcePinSchema).safeParse(row.resource_pins);
    if (!pins.success) continue;
    for (const pin of pins.data) seen.add(pin.storageResourceId);
  }
  return [...seen];
}

export const teacherComponentLibrarySourceSpecs: readonly SourceSpec[] = [
  { table: 'teacher_component_items', kind: 'teacher_component_items', id: ['component_id'], version: ['updated_at'] },
  {
    table: 'teacher_component_drafts',
    kind: 'teacher_component_drafts',
    id: ['draft_id'],
    version: ['updated_at'],
    resources: async (row, read) => Promise.all(extractPinsFromRows([row]).map(id => read(id))),
  },
  {
    table: 'teacher_component_versions',
    kind: 'teacher_component_versions',
    id: ['component_id', 'version'],
    version: ['version', 'definition_digest'],
    resources: async (row, read) => Promise.all(extractPinsFromRows([row]).map(id => read(id))),
  },
];

async function stageBundleResources(storage: OwnedStorage, bundle: ComponentImport): Promise<ResourcePin[]> {
  const { manifest } = bundle;
  const items: { slot: string; kind: ResourcePin['kind']; resourceId: string; sha256: string; byteLength: number; mediaType: string; base64: string }[] = [{
    slot: 'entry',
    kind: 'entry',
    resourceId: manifest.entry.resourceId,
    sha256: manifest.entry.sha256,
    byteLength: manifest.entry.byteLength,
    mediaType: manifest.entry.mediaType,
    base64: bundle.contentBase64,
  }];
  const algo = manifestAlgorithm(manifest);
  if (algo && bundle.algorithmBase64 !== undefined) {
    items.push({
      slot: 'algorithm',
      kind: 'algorithm',
      resourceId: algo.resource.resourceId,
      sha256: algo.resource.sha256,
      byteLength: algo.resource.byteLength,
      mediaType: algo.resource.mediaType,
      base64: bundle.algorithmBase64,
    });
  }
  const depsById = new Map((bundle.dependencies ?? []).map(item => [item.resourceId, item.contentBase64]));
  for (const dep of manifestDependencies(manifest)) {
    const base64 = depsById.get(dep.resourceId);
    if (base64 === undefined) fail('invalid');
    items.push({
      slot: `dependency:${dep.dependencyId}`,
      kind: 'dependency',
      resourceId: dep.resourceId,
      sha256: dep.sha256,
      byteLength: dep.byteLength,
      mediaType: dep.mediaType,
      base64: base64!,
    });
  }
  const runtimeById = new Map((bundle.runtimeResources ?? []).map(item => [item.resourceId, item.contentBase64]));
  const runtime = runtimeAdapter(manifest);
  if (runtime) {
    for (const res of runtime.resources) {
      const base64 = runtimeById.get(res.resourceId);
      if (base64 === undefined) fail('invalid');
      items.push({
        slot: `runtime:${res.path}`,
        kind: 'runtime',
        resourceId: res.resourceId,
        sha256: res.sha256,
        byteLength: res.byteLength,
        mediaType: res.mediaType,
        base64: base64!,
      });
    }
  }
  const pins: ResourcePin[] = [];
  for (const item of items) {
    const bytes = Buffer.from(item.base64, 'base64');
    if (bytes.toString('base64') !== item.base64 || bytes.byteLength !== item.byteLength || contentSha256(bytes) !== item.sha256) {
      fail('invalid');
    }
    const uploadId = contentResourceId(item.sha256, item.byteLength);
    const staged = await storage.stageResource({
      uploadId,
      scope: 'teacher-component-library',
      bytes,
      mediaType: 'application/octet-stream',
      contentVersion: 1,
    });
    if (staged.sha256 !== item.sha256 || staged.byteLength !== item.byteLength) fail('corrupt');
    pins.push(resourcePinSchema.parse({
      slot: item.slot,
      kind: item.kind,
      resourceId: item.resourceId,
      storageResourceId: staged.resourceId,
      sha256: item.sha256,
      byteLength: item.byteLength,
      mediaType: item.mediaType,
    }));
  }
  return pins;
}

async function readBundleFromPins(
  storage: OwnedStorage,
  manifest: ComponentAnyManifest,
  pins: readonly ResourcePin[],
  requestId: string,
): Promise<ComponentImport> {
  const bySlot = new Map(pins.map(pin => [pin.slot, pin]));
  const readPinBase64 = async (pin: ResourcePin) => {
    const bytes = Buffer.from(await storage.readResource(pin.storageResourceId));
    if (bytes.byteLength !== pin.byteLength || contentSha256(bytes) !== pin.sha256) fail('corrupt');
    return bytes.toString('base64');
  };
  const entryPin = bySlot.get('entry') ?? fail('corrupt');
  const contentBase64 = await readPinBase64(entryPin);
  const algo = manifestAlgorithm(manifest);
  const algorithmBase64 = algo ? await readPinBase64(bySlot.get('algorithm') ?? fail('corrupt')) : undefined;
  const deps = manifestDependencies(manifest);
  const dependencies = deps.length ? await Promise.all(deps.map(async dep => ({
    resourceId: dep.resourceId,
    contentBase64: await readPinBase64(bySlot.get(`dependency:${dep.dependencyId}`) ?? fail('corrupt')),
  }))) : undefined;
  const runtime = runtimeAdapter(manifest);
  const runtimeResources = runtime ? await Promise.all(runtime.resources.map(async res => ({
    resourceId: res.resourceId,
    contentBase64: await readPinBase64(bySlot.get(`runtime:${res.path}`) ?? fail('corrupt')),
  }))) : undefined;
  return componentImportSchema.parse({
    requestId,
    manifest,
    contentBase64,
    ...(algorithmBase64 !== undefined ? { algorithmBase64 } : {}),
    ...(dependencies ? { dependencies } : {}),
    ...(runtimeResources ? { runtimeResources } : {}),
  });
}

function withIdentityAndMetadata(
  manifest: ComponentAnyManifest,
  componentId: string,
  version: number,
  title: string,
  summary: string,
  tags: readonly string[],
): ComponentAnyManifest {
  const nextTitle = title.trim() || manifest.title;
  if (manifest.formatVersion === 4) {
    return componentAnyManifestSchema.parse({
      ...manifest,
      componentId,
      version,
      title: nextTitle,
      meta: {
        ...(manifest.meta ?? {}),
        ...(summary.trim() ? { summary: summary.trim() } : {}),
        ...(tags.length ? { tags: [...tags] } : {}),
      },
    });
  }
  return componentAnyManifestSchema.parse({
    ...manifest,
    componentId,
    version,
    title: nextTitle,
  });
}

export async function validateTeacherComponentLibrary(storage: OwnedStorage): Promise<void> {
  const { rows: items } = await storage.read('SELECT * FROM teacher_component_items');
  for (const item of items) {
    const componentId = z.uuid().parse(item.component_id);
    const { rows: drafts } = await storage.read('SELECT * FROM teacher_component_drafts WHERE component_id=$1', [componentId]);
    if (item.active_draft_id && !drafts.some(row => String(row.draft_id) === String(item.active_draft_id))) {
      fail('corrupt');
    }
    for (const draft of drafts) {
      const draftId = z.uuid().parse(draft.draft_id);
      componentAnyManifestSchema.parse(draft.manifest);
      const pins = z.array(resourcePinSchema).parse(draft.resource_pins);
      for (const pin of pins) {
        const bytes = Buffer.from(await storage.readResource(pin.storageResourceId));
        if (bytes.byteLength !== pin.byteLength || contentSha256(bytes) !== pin.sha256) fail('corrupt');
        const { rows: refs } = await storage.read('SELECT resource_id FROM _storage_references WHERE reference_id=$1', [draftPinRef(draftId, pin.slot)]);
        if (refs.length !== 1 || refs[0]!.resource_id !== pin.storageResourceId) fail('corrupt');
      }
    }
    const { rows: versions } = await storage.read('SELECT * FROM teacher_component_versions WHERE component_id=$1 ORDER BY version', [componentId]);
    if (item.latest_version !== null) {
      const latest = Number(item.latest_version);
      if (!versions.some(row => Number(row.version) === latest)) fail('corrupt');
    }
    for (const ver of versions) {
      const manifest = componentAnyManifestSchema.parse(ver.manifest);
      const version = Number(ver.version);
      if (manifest.componentId !== componentId || manifest.version !== version || manifestDigest(manifest) !== String(ver.definition_digest)) {
        fail('corrupt');
      }
      const pins = z.array(resourcePinSchema).parse(ver.resource_pins);
      for (const pin of pins) {
        const bytes = Buffer.from(await storage.readResource(pin.storageResourceId));
        if (bytes.byteLength !== pin.byteLength || contentSha256(bytes) !== pin.sha256) fail('corrupt');
        const { rows: refs } = await storage.read('SELECT resource_id FROM _storage_references WHERE reference_id=$1', [versionPinRef(componentId, version, pin.slot)]);
        if (refs.length !== 1 || refs[0]!.resource_id !== pin.storageResourceId) fail('corrupt');
      }
    }
  }
}

export function createTeacherComponentLibrary(
  storage: OwnedStorage,
  deps: {
    authorize(identity: SpaceIdentity): Promise<unknown>;
    simulateAgent?: (input: ComponentAgentDryRunInput) => ComponentAgentDryRunTrace;
    readPreparationReports?: (identity: SpaceIdentity, componentId: string, version: number) => Promise<ComponentPreparationReport[]>;
    listDeployments?: (identity: SpaceIdentity, definitionDigest: string) => Promise<CourseDeployment[]>;
  },
) {
  async function loadUsageCounts(identity: SpaceIdentity): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    const { rows } = await storage.read(`
      SELECT r.snapshot
      FROM teacher_workspace_drafts d
      JOIN teacher_workspace_draft_revisions r ON r.draft_id=d.draft_id AND r.revision=d.revision
      WHERE d.author_id=$1 AND d.published_release_id IS NULL AND d.discarded_at IS NULL
    `, [identity.principalId]);
    for (const row of rows) {
      const parsed = teacherDraftSchema.safeParse(row.snapshot);
      if (!parsed.success) continue;
      for (const tool of parsed.data.fields.activityTools ?? []) {
        counts.set(tool.componentId, (counts.get(tool.componentId) ?? 0) + 1);
      }
    }
    return counts;
  }

  async function buildItem(
    itemRow: Record<string, unknown>,
    usageCounts: ReadonlyMap<string, number>,
    tx?: OwnedTransaction,
  ): Promise<TeacherComponentItem> {
    const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
    const componentId = String(itemRow.component_id);
    const { rows: versionRows } = await query(`
      SELECT * FROM teacher_component_versions WHERE component_id=$1 ORDER BY version DESC
    `, [componentId]);
    const versions: TeacherComponentVersionSummary[] = versionRows.map(row => {
      const pins = z.array(resourcePinSchema).parse(row.resource_pins);
      const manifest = componentAnyManifestSchema.parse(row.manifest);
      return teacherComponentVersionSummarySchema.parse({
        componentId,
        version: Number(row.version),
        formatVersion: Number(row.format_version),
        title: String(row.title),
        summary: String(row.summary ?? ''),
        tags: z.array(z.string()).parse(row.tags ?? []),
        capabilityLevel: row.capability_level,
        definitionDigest: String(row.definition_digest),
        entrySha256: manifest.entry.sha256,
        resourceCount: pins.length,
        totalResourceBytes: pins.reduce((sum, pin) => sum + pin.byteLength, 0),
        ...(row.license ? { license: String(row.license) } : {}),
        ...(row.presentation ? { presentation: row.presentation } : {}),
        publishedAt: iso(row.published_at),
      });
    });
    return teacherComponentItemSchema.parse({
      componentId,
      status: itemRow.status,
      origin: itemRow.origin,
      ...(itemRow.forked_from_component_id && itemRow.forked_from_version ? {
        forkedFrom: {
          componentId: String(itemRow.forked_from_component_id),
          version: Number(itemRow.forked_from_version),
        },
      } : {}),
      title: String(itemRow.title),
      summary: String(itemRow.summary ?? ''),
      tags: z.array(z.string()).parse(itemRow.tags ?? []),
      capabilityLevel: itemRow.capability_level,
      formatVersion: Number(itemRow.format_version),
      latestVersion: itemRow.latest_version === null ? null : Number(itemRow.latest_version),
      activeDraftId: itemRow.active_draft_id ? String(itemRow.active_draft_id) : null,
      validationValid: Boolean(itemRow.validation_valid),
      errorCount: Number(itemRow.error_count ?? 0),
      warningCount: Number(itemRow.warning_count ?? 0),
      versions,
      usageCount: usageCounts.get(componentId) ?? 0,
      createdAt: iso(itemRow.created_at),
      updatedAt: iso(itemRow.updated_at),
    });
  }

  async function requireOwnedItem(identity: SpaceIdentity, componentId: string, tx?: OwnedTransaction) {
    const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
    const { rows: [row] } = await query(`
      SELECT * FROM teacher_component_items
      WHERE component_id=$1 AND environment_id=$2 AND space_id=$3 AND principal_id=$4 AND deleted_at IS NULL
      ${tx ? 'FOR UPDATE' : ''}
    `, [componentId, identity.environmentId, identity.spaceId, identity.principalId]);
    if (!row) return fail('missing');
    return row;
  }

  async function buildDetail(
    identity: SpaceIdentity,
    componentId: string,
    version?: number,
    tx?: OwnedTransaction,
  ): Promise<TeacherComponentDetail> {
    const itemRow = await requireOwnedItem(identity, componentId, tx);
    const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
    const usageCounts = await loadUsageCounts(identity);
    const item = await buildItem(itemRow, usageCounts, tx);

    let draft: TeacherComponentDraft | null = null;
    if (item.activeDraftId) {
      const { rows: [draftRow] } = await query('SELECT * FROM teacher_component_drafts WHERE draft_id=$1 AND component_id=$2',
        [item.activeDraftId, componentId]);
      if (draftRow) {
        const manifest = componentAnyManifestSchema.parse(draftRow.manifest);
        const pins = z.array(resourcePinSchema).parse(draftRow.resource_pins);
        const bundle = await readBundleFromPins(storage, manifest, pins, operationId(`draft-bundle:${draftRow.draft_id}`));
        const authoredSource = draftRow.authored_source ? teacherComponentAuthoredSourceSchema.parse(draftRow.authored_source) : undefined;
        const metadata = draftRow.metadata ? teacherComponentDraftMetadataSchema.parse(draftRow.metadata) : undefined;
        const validation = componentValidationReportSchema.parse(draftRow.validation);
        draft = teacherComponentDraftSchema.parse({
          draftId: String(draftRow.draft_id),
          componentId,
          baseVersion: draftRow.base_version === null ? null : Number(draftRow.base_version),
          title: String(draftRow.title),
          summary: String(draftRow.summary ?? ''),
          tags: z.array(z.string()).parse(draftRow.tags ?? []),
          ...(authoredSource ? { authoredSource } : {}),
          bundle,
          ...(metadata ? { metadata } : {}),
          validation,
          updatedAt: iso(draftRow.updated_at),
        });
      }
    }

    let latestBundle: ComponentImport | null = null;
    const targetVersion = version ?? item.latestVersion;
    if (targetVersion !== null) {
      const { rows } = await query('SELECT manifest,resource_pins FROM teacher_component_versions WHERE component_id=$1 AND version=$2',
        [componentId, targetVersion]);
      const verRow = rows[0] ?? fail('missing');
      const manifest = componentAnyManifestSchema.parse(verRow.manifest);
      const pins = z.array(resourcePinSchema).parse(verRow.resource_pins);
      latestBundle = await readBundleFromPins(storage, manifest, pins, operationId(`version-bundle:${componentId}:${targetVersion}`));
    }

    return teacherComponentDetailSchema.parse({ item, draft, latestBundle });
  }

  async function readVersionPins(identity: SpaceIdentity, componentId: string, version: number, forExposure = false) {
    await deps.authorize(identity);
    // Task drafts resolve immutable pins even after their library entry has been removed.
    const { rows } = await storage.read(`
      SELECT v.manifest,v.resource_pins,v.definition_digest FROM teacher_component_versions v
      JOIN teacher_component_items i USING(component_id)
      WHERE v.component_id=$1 AND v.version=$2 AND i.environment_id=$3 AND i.space_id=$4 AND i.principal_id=$5
        AND (NOT $6::boolean OR i.deleted_at IS NULL)
    `, [componentId, version, identity.environmentId, identity.spaceId, identity.principalId, forExposure]);
    const verRow = rows[0] ?? fail('missing');
    const manifest = componentAnyManifestSchema.parse(verRow.manifest);
    if (manifestDigest(manifest) !== String(verRow.definition_digest)) fail('corrupt');
    const pins = z.array(resourcePinSchema).parse(verRow.resource_pins);
    return { manifest, pins };
  }

  async function readVersionBundle(identity: SpaceIdentity, componentId: string, version: number): Promise<ComponentImport> {
    const { manifest, pins } = await readVersionPins(identity, componentId, version);
    return readBundleFromPins(storage, manifest, pins, operationId(`library-version:${componentId}:${version}`));
  }

  async function exposeVersion(identity: SpaceIdentity, componentId: string, version: number) {
    if (!storage.exposeResource) throw new StorageError('unavailable');
    const { manifest, pins } = await readVersionPins(identity, z.uuid().parse(componentId), z.number().int().positive().parse(version), true);
    const algorithm = manifestAlgorithm(manifest);
    const originalFiles = [
      { slot: 'entry', filename: 'entry.html', resource: manifest.entry },
      ...(algorithm ? [{ slot: 'algorithm', filename: 'algorithm.wasm', resource: algorithm.resource }] : []),
      ...manifestDependencies(manifest).map(resource => ({
        slot: `dependency:${resource.dependencyId}`, filename: `${resource.dependencyId}.js`, resource,
      })),
      ...(runtimeAdapter(manifest)?.resources ?? []).map(resource => ({
        slot: `runtime:${resource.path}`, filename: resource.path, resource,
      })),
    ];
    const bySlot = new Map(pins.map(pin => [pin.slot, pin]));
    const originals = await Promise.all(originalFiles.map(async ({ slot, filename, resource }) => {
      const pin = bySlot.get(slot) ?? fail('corrupt');
      const fixed = await storage.resource(pin.storageResourceId);
      if (pin.resourceId !== resource.resourceId || pin.sha256 !== resource.sha256 || pin.byteLength !== resource.byteLength
        || fixed.sha256 !== resource.sha256 || fixed.byteLength !== resource.byteLength) return fail('corrupt');
      return { filename, resourceId: pin.storageResourceId };
    }));
    const files = [];
    for (const { filename, resourceId } of originals) {
      files.push({ filename, path: await storage.exposeResource(resourceId, posix.basename(filename)) });
    }
    return { manifest, files };
  }

  async function list(
    identity: SpaceIdentity,
    filter: { status?: 'all' | 'draft' | 'active' | 'archived'; query?: string; capabilityLevel?: 'C1' | 'C2' | 'C3' | 'C4' } = {},
  ): Promise<TeacherComponentLibraryList> {
    await deps.authorize(identity);
    const { rows } = await storage.read(`
      SELECT * FROM teacher_component_items
      WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND deleted_at IS NULL
      ORDER BY updated_at DESC, created_at DESC
    `, [identity.environmentId, identity.spaceId, identity.principalId]);
    const usageCounts = await loadUsageCounts(identity);
    const items: TeacherComponentItem[] = [];
    const q = filter.query?.trim().toLocaleLowerCase() ?? '';
    for (const row of rows) {
      const item = await buildItem(row, usageCounts);
      if (filter.status && filter.status !== 'all' && item.status !== filter.status) continue;
      if (filter.capabilityLevel && item.capabilityLevel !== filter.capabilityLevel) continue;
      if (q) {
        const hay = `${item.title} ${item.summary} ${item.tags.join(' ')}`.toLocaleLowerCase();
        if (!hay.includes(q)) continue;
      }
      items.push(item);
    }
    return teacherComponentLibraryListSchema.parse({ items });
  }

  async function upsertDraftTx(
    tx: OwnedTransaction,
    identity: SpaceIdentity,
    params: {
      componentId: string;
      draftId: string;
      origin: 'authored' | 'imported' | 'forked' | 'artifact-extracted';
      forkedFrom?: { componentId: string; version: number };
      baseVersion: number | null;
      title: string;
      summary: string;
      tags: readonly string[];
      authoredSource?: TeacherComponentAuthoredSource;
      metadata?: TeacherComponentDraftMetadata;
      manifest: ComponentAnyManifest;
      pins: readonly ResourcePin[];
      validation: ComponentValidationReport;
      isCreate: boolean;
      expectedDraft?: { updatedAt: string; sourceToolCallId: string };
    },
  ) {
    const level = params.validation.capabilityLevel;
    const errorCount = params.validation.errors.length;
    const warningCount = params.validation.warnings.length;
    if (params.isCreate) {
      await tx.query(`
        INSERT INTO teacher_component_items(
          component_id,environment_id,space_id,principal_id,status,origin,
          forked_from_component_id,forked_from_version,title,summary,tags,
          capability_level,format_version,latest_version,active_draft_id,
          validation_valid,error_count,warning_count
        ) VALUES($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,$10,$11,$12,NULL,$13,$14,$15,$16)
      `, [
        params.componentId,
        identity.environmentId,
        identity.spaceId,
        identity.principalId,
        params.origin,
        params.forkedFrom?.componentId ?? null,
        params.forkedFrom?.version ?? null,
        params.title,
        params.summary,
        JSON.stringify(params.tags),
        level,
        params.manifest.formatVersion,
        params.draftId,
        params.validation.valid,
        errorCount,
        warningCount,
      ]);
      await tx.query(`
        INSERT INTO teacher_component_drafts(
          draft_id,component_id,base_version,title,summary,tags,manifest,authored_source,metadata,resource_pins,validation
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      `, [
        params.draftId,
        params.componentId,
        params.baseVersion,
        params.title,
        params.summary,
        JSON.stringify(params.tags),
        JSON.stringify(params.manifest),
        params.authoredSource ? JSON.stringify(params.authoredSource) : null,
        params.metadata ? JSON.stringify(params.metadata) : null,
        JSON.stringify(params.pins),
        JSON.stringify(params.validation),
      ]);
    } else {
      const item = await requireOwnedItem(identity, params.componentId, tx);
      const { rows: [existingDraft] } = await tx.query(`SELECT resource_pins, updated_at, metadata->>'sourceToolCallId' AS source
        FROM teacher_component_drafts WHERE draft_id=$1 AND component_id=$2 FOR UPDATE`,
        [params.draftId, params.componentId]);
      const expected = params.expectedDraft;
      if (expected && (!existingDraft || item.status !== 'draft' || item.active_draft_id !== params.draftId ||
        item.latest_version !== null || existingDraft.source !== expected.sourceToolCallId ||
        iso(existingDraft.updated_at) !== expected.updatedAt)) fail('conflict');
      if (existingDraft) {
        for (const oldPin of z.array(resourcePinSchema).parse(existingDraft.resource_pins)) {
          await tx.unreference(draftPinRef(params.draftId, oldPin.slot));
        }
        await tx.query(`
          UPDATE teacher_component_drafts
          SET title=$3,summary=$4,tags=$5,manifest=$6,authored_source=$7,metadata=$8,resource_pins=$9,validation=$10,updated_at=clock_timestamp()
          WHERE draft_id=$1 AND component_id=$2
        `, [
          params.draftId,
          params.componentId,
          params.title,
          params.summary,
          JSON.stringify(params.tags),
          JSON.stringify(params.manifest),
          params.authoredSource ? JSON.stringify(params.authoredSource) : null,
          params.metadata ? JSON.stringify(params.metadata) : null,
          JSON.stringify(params.pins),
          JSON.stringify(params.validation),
        ]);
      } else {
        await tx.query(`
          INSERT INTO teacher_component_drafts(
            draft_id,component_id,base_version,title,summary,tags,manifest,authored_source,metadata,resource_pins,validation
          ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        `, [
          params.draftId,
          params.componentId,
          params.baseVersion,
          params.title,
          params.summary,
          JSON.stringify(params.tags),
          JSON.stringify(params.manifest),
          params.authoredSource ? JSON.stringify(params.authoredSource) : null,
          params.metadata ? JSON.stringify(params.metadata) : null,
          JSON.stringify(params.pins),
          JSON.stringify(params.validation),
        ]);
      }
      await tx.query(`
        UPDATE teacher_component_items
        SET title=$2,summary=$3,tags=$4,capability_level=$5,format_version=$6,active_draft_id=$7,
            validation_valid=$8,error_count=$9,warning_count=$10,updated_at=clock_timestamp()
        WHERE component_id=$1
      `, [
        params.componentId,
        params.title,
        params.summary,
        JSON.stringify(params.tags),
        level,
        params.manifest.formatVersion,
        params.draftId,
        params.validation.valid,
        errorCount,
        warningCount,
      ]);
    }
    for (const pin of params.pins) {
      await tx.reference(draftPinRef(params.draftId, pin.slot), pin.storageResourceId);
    }
  }

  async function publishFromBundleTx(
    tx: OwnedTransaction,
    identity: SpaceIdentity,
    componentId: string,
    version: number,
    title: string,
    summary: string,
    tags: readonly string[],
    manifest: ComponentAnyManifest,
    pins: readonly ResourcePin[],
    validation: ComponentValidationReport,
    draftIdToClear?: string,
  ) {
    if (!validation.valid || validation.presentation?.entrySha256 !== manifest.entry.sha256) fail('invalid');
    const finalManifest = withIdentityAndMetadata(manifest, componentId, version, title, summary, tags);
    const definitionDigest = manifestDigest(finalManifest);
    const license = finalManifest.formatVersion === 4 ? finalManifest.meta?.license : undefined;
    const capabilityLevel = manifestCapabilityLevel(finalManifest);

    await tx.query(`
      INSERT INTO teacher_component_versions(
        component_id,version,format_version,title,summary,tags,capability_level,
        definition_digest,manifest,resource_pins,license,presentation
      ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT(component_id,version) DO NOTHING
    `, [
      componentId,
      version,
      finalManifest.formatVersion,
      title,
      summary,
      JSON.stringify(tags),
      capabilityLevel,
      definitionDigest,
      JSON.stringify(finalManifest),
      JSON.stringify(pins),
      license ?? null,
      JSON.stringify(validation.presentation),
    ]);
    const { rows } = await tx.query('SELECT definition_digest FROM teacher_component_versions WHERE component_id=$1 AND version=$2',
      [componentId, version]);
    const verRow = rows[0] ?? fail('identity-conflict');
    if (String(verRow.definition_digest) !== definitionDigest) return fail('identity-conflict');
    for (const pin of pins) {
      await tx.reference(versionPinRef(componentId, version, pin.slot), pin.storageResourceId);
    }
    if (draftIdToClear) {
      const { rows: [draftRow] } = await tx.query('SELECT resource_pins FROM teacher_component_drafts WHERE draft_id=$1 AND component_id=$2',
        [draftIdToClear, componentId]);
      if (draftRow) {
        for (const oldPin of z.array(resourcePinSchema).parse(draftRow.resource_pins)) {
          await tx.unreference(draftPinRef(draftIdToClear, oldPin.slot));
        }
        await tx.query('DELETE FROM teacher_component_drafts WHERE draft_id=$1 AND component_id=$2', [draftIdToClear, componentId]);
      }
    }
    await tx.query(`
      UPDATE teacher_component_items
      SET status='active',title=$2,summary=$3,tags=$4,capability_level=$5,format_version=$6,
          latest_version=$7,active_draft_id=NULL,validation_valid=$8,error_count=$9,warning_count=$10,
          updated_at=clock_timestamp()
      WHERE component_id=$1
    `, [
      componentId,
      title,
      summary,
      JSON.stringify(tags),
      capabilityLevel,
      finalManifest.formatVersion,
      version,
      validation.valid,
      validation.errors.length,
      validation.warnings.length,
    ]);
  }

  async function execute(identity: SpaceIdentity, rawCommand: unknown) {
    await deps.authorize(identity);
    const input = teacherComponentLibraryCommandSchema.parse(rawCommand);

    if (input.action === 'list') {
      return list(identity, {
        ...(input.status ? { status: input.status } : {}),
        ...(input.query !== undefined ? { query: input.query } : {}),
        ...(input.capabilityLevel ? { capabilityLevel: input.capabilityLevel } : {}),
      });
    }

    if (input.action === 'read') {
      return buildDetail(identity, input.componentId, input.version);
    }

    if (input.action === 'readVersionBundle') {
      return readVersionBundle(identity, input.componentId, input.version);
    }

    if (input.action === 'validate') {
      return validateForPublication(input.bundle, { simulateAgent: deps.simulateAgent, checks: input.checks,
        ...(input.authoredSource ? { authoredSource: input.authoredSource } : {}),
      });
    }

    if (input.action === 'exportVersion') {
      const detail = await buildDetail(identity, input.componentId, input.version);
      if (detail.latestBundle) return detail.latestBundle;
      if (detail.draft) return detail.draft.bundle;
      fail('missing');
    }

    if (input.action === 'createDraft') {
      const key = { requestId: requestKey(input.requestId), fingerprint: canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId, input]) };
      const existing = await storage.receipt(key.requestId, key.fingerprint);
      if (existing) return teacherComponentDetailSchema.parse(existing.result);
      const componentId = operationId(`teacher-component-item:${identity.environmentId}:${identity.spaceId}:${identity.principalId}:${input.requestId}`);
      const draftId = operationId(`teacher-component-draft:${input.requestId}`);
      const summary = input.summary ?? (input.bundle.manifest.formatVersion === 4 ? input.bundle.manifest.meta?.summary ?? '' : '');
      const tags = input.tags ?? (input.bundle.manifest.formatVersion === 4 ? input.bundle.manifest.meta?.tags ?? [] : []);
      const manifest = withIdentityAndMetadata(input.bundle.manifest, componentId, 1, input.title, summary, tags);
      const fixedBundle = componentImportSchema.parse({ ...input.bundle, manifest });
      const validation = validateComponentPackage(fixedBundle, { ...(input.authoredSource ? { authoredSource: input.authoredSource } : {}) });
      const pins = await stageBundleResources(storage, fixedBundle);
      const receipt = await storage.request(key, async tx => {
        await upsertDraftTx(tx, identity, {
          componentId,
          draftId,
          origin: input.origin,
          ...(input.forkedFrom ? { forkedFrom: input.forkedFrom } : {}),
          baseVersion: null,
          title: input.title,
          summary,
          tags,
          ...(input.authoredSource ? { authoredSource: input.authoredSource } : {}),
          ...(input.metadata ? { metadata: input.metadata } : {}),
          manifest,
          pins,
          validation,
          isCreate: true,
        });
        return buildDetail(identity, componentId, undefined, tx);
      });
      return teacherComponentDetailSchema.parse(receipt.result);
    }

    if (input.action === 'saveDraft') {
      const key = { requestId: requestKey(input.requestId), fingerprint: canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId, input]) };
      const existing = await storage.receipt(key.requestId, key.fingerprint);
      if (existing) return teacherComponentDetailSchema.parse(existing.result);
      const itemRow = await requireOwnedItem(identity, input.componentId);
      if (itemRow.active_draft_id && String(itemRow.active_draft_id) !== input.draftId) fail('conflict');
      const title = input.title ?? input.bundle.manifest.title ?? String(itemRow.title);
      const summary = input.summary ?? (input.bundle.manifest.formatVersion === 4 ? input.bundle.manifest.meta?.summary ?? String(itemRow.summary ?? '') : String(itemRow.summary ?? ''));
      const tags = input.tags ?? (input.bundle.manifest.formatVersion === 4 ? input.bundle.manifest.meta?.tags ?? [] : z.array(z.string()).parse(itemRow.tags ?? []));
      const nextVersion = (itemRow.latest_version === null ? 0 : Number(itemRow.latest_version)) + 1;
      const manifest = withIdentityAndMetadata(input.bundle.manifest, input.componentId, nextVersion, title, summary, tags);
      const fixedBundle = componentImportSchema.parse({ ...input.bundle, manifest });
      const validation = validateComponentPackage(fixedBundle, { ...(input.authoredSource ? { authoredSource: input.authoredSource } : {}) });
      const pins = await stageBundleResources(storage, fixedBundle);
      const receipt = await storage.request(key, async tx => {
        await upsertDraftTx(tx, identity, {
          componentId: input.componentId,
          draftId: input.draftId,
          origin: itemRow.origin as 'authored' | 'imported' | 'forked' | 'artifact-extracted',
          baseVersion: itemRow.latest_version === null ? null : Number(itemRow.latest_version),
          title,
          summary,
          tags,
          ...(input.authoredSource ? { authoredSource: input.authoredSource } : {}),
          ...(input.metadata ? { metadata: input.metadata } : {}),
          manifest,
          pins,
          validation,
          isCreate: false,
          ...(input.expectedDraft ? { expectedDraft: input.expectedDraft } : {}),
        });
        return buildDetail(identity, input.componentId, undefined, tx);
      });
      return teacherComponentDetailSchema.parse(receipt.result);
    }

    if (input.action === 'publishVersion') {
      const key = { requestId: requestKey(input.requestId), fingerprint: canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId, input]) };
      const existing = await storage.receipt(key.requestId, key.fingerprint);
      if (existing) return teacherComponentDetailSchema.parse(existing.result);
      const itemRow = await requireOwnedItem(identity, input.componentId);
      if (String(itemRow.active_draft_id) !== input.draftId) fail('conflict');
      const { rows } = await storage.read('SELECT *,updated_at::text AS revision FROM teacher_component_drafts WHERE draft_id=$1 AND component_id=$2',
        [input.draftId, input.componentId]);
      const draftRow = rows[0] ?? fail('missing');
      const nextVersion = (itemRow.latest_version === null ? 0 : Number(itemRow.latest_version)) + 1;
      const title = String(draftRow.title);
      const summary = String(draftRow.summary ?? '');
      const tags = z.array(z.string()).parse(draftRow.tags ?? []);
      const manifest = withIdentityAndMetadata(componentAnyManifestSchema.parse(draftRow.manifest), input.componentId, nextVersion, title, summary, tags);
      const pins = z.array(resourcePinSchema).parse(draftRow.resource_pins);
      const bundle = await readBundleFromPins(storage, manifest, pins, operationId(`publish-validate:${input.requestId}`));
      const authoredSource = draftRow.authored_source ? teacherComponentAuthoredSourceSchema.parse(draftRow.authored_source) : undefined;
      const checks = draftRow.metadata ? teacherComponentDraftMetadataSchema.parse(draftRow.metadata).checks : undefined;
      const validation = await validateForPublication(bundle, { simulateAgent: deps.simulateAgent, checks, ...(authoredSource ? { authoredSource } : {}) });
      if (!validation.valid) fail('invalid');
      const receipt = await storage.request(key, async tx => {
        // Browser review runs outside the transaction. A later edit must keep its draft.
        await requireOwnedItem(identity, input.componentId, tx);
        const current = await tx.query('SELECT draft_id FROM teacher_component_drafts WHERE draft_id=$1 AND component_id=$2 AND updated_at=$3::timestamptz FOR UPDATE',
          [input.draftId, input.componentId, draftRow.revision]);
        if (!current.rows.length) fail('conflict');
        await publishFromBundleTx(tx, identity, input.componentId, nextVersion, title, summary, tags, manifest, pins, validation, input.draftId);
        return buildDetail(identity, input.componentId, nextVersion, tx);
      });
      return teacherComponentDetailSchema.parse(receipt.result);
    }

    if (input.action === 'importPackage') {
      const key = { requestId: requestKey(input.requestId), fingerprint: canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId, input]) };
      const existing = await storage.receipt(key.requestId, key.fingerprint);
      if (existing) return teacherComponentDetailSchema.parse(existing.result);
      const { rows: existingItemRows } = await storage.read('SELECT component_id,environment_id,space_id,principal_id,latest_version FROM teacher_component_items WHERE component_id=$1',
        [input.bundle.manifest.componentId]);
      const collision = existingItemRows[0];
      const componentId = !collision
        ? input.bundle.manifest.componentId
        : operationId(`imported-component:${identity.principalId}:${input.requestId}`);
      const title = input.bundle.manifest.title;
      const summary = input.summary ?? (input.bundle.manifest.formatVersion === 4 ? input.bundle.manifest.meta?.summary ?? '' : '');
      const tags = input.tags ?? (input.bundle.manifest.formatVersion === 4 ? input.bundle.manifest.meta?.tags ?? [] : []);
      const manifest = withIdentityAndMetadata(input.bundle.manifest, componentId, 1, title, summary, tags);
      const fixedBundle = componentImportSchema.parse({ ...input.bundle, manifest });
      const validation = input.publishImmediately ? await validateForPublication(fixedBundle, { simulateAgent: deps.simulateAgent }) : validateComponentPackage(fixedBundle);
      if (input.publishImmediately && !validation.valid) fail('invalid');
      const pins = await stageBundleResources(storage, fixedBundle);
      const draftId = operationId(`imported-draft:${input.requestId}`);
      const receipt = await storage.request(key, async tx => {
        await upsertDraftTx(tx, identity, {
          componentId,
          draftId,
          origin: 'imported',
          baseVersion: null,
          title,
          summary,
          tags,
          manifest,
          pins,
          validation,
          isCreate: true,
        });
        if (input.publishImmediately) {
          await publishFromBundleTx(tx, identity, componentId, 1, title, summary, tags, manifest, pins, validation, draftId);
        }
        return buildDetail(identity, componentId, input.publishImmediately ? 1 : undefined, tx);
      });
      return teacherComponentDetailSchema.parse(receipt.result);
    }

    if (input.action === 'forkVersion') {
      const key = { requestId: requestKey(input.requestId), fingerprint: canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId, input]) };
      const existing = await storage.receipt(key.requestId, key.fingerprint);
      if (existing) return teacherComponentDetailSchema.parse(existing.result);
      const sourceRow = await requireOwnedItem(identity, input.sourceComponentId);
      const sourceBundle = await readVersionBundle(identity, input.sourceComponentId, input.sourceVersion);
      const isSelfNextDraft = !input.title && !sourceRow.active_draft_id && Number(sourceRow.latest_version ?? 0) === input.sourceVersion;
      if (isSelfNextDraft) {
        const draftId = operationId(`next-version-draft:${input.sourceComponentId}:${input.sourceVersion}:${input.requestId}`);
        const nextVersion = input.sourceVersion + 1;
        const title = String(sourceRow.title);
        const summary = String(sourceRow.summary ?? '');
        const tags = z.array(z.string()).parse(sourceRow.tags ?? []);
        const manifest = withIdentityAndMetadata(sourceBundle.manifest, input.sourceComponentId, nextVersion, title, summary, tags);
        const fixedBundle = componentImportSchema.parse({ ...sourceBundle, manifest });
        const validation = validateComponentPackage(fixedBundle);
        const pins = await stageBundleResources(storage, fixedBundle);
        const receipt = await storage.request(key, async tx => {
          await upsertDraftTx(tx, identity, {
            componentId: input.sourceComponentId,
            draftId,
            origin: sourceRow.origin as 'authored' | 'imported' | 'forked' | 'artifact-extracted',
            baseVersion: input.sourceVersion,
            title,
            summary,
            tags,
            manifest,
            pins,
            validation,
            isCreate: false,
          });
          return buildDetail(identity, input.sourceComponentId, input.sourceVersion, tx);
        });
        return teacherComponentDetailSchema.parse(receipt.result);
      }

      const componentId = operationId(`forked-component:${identity.principalId}:${input.requestId}`);
      const draftId = operationId(`forked-draft:${input.requestId}`);
      const title = input.title?.trim() || `${sourceBundle.manifest.title}（派生）`.slice(0, 100);
      const summary = String(sourceRow.summary ?? '');
      const tags = z.array(z.string()).parse(sourceRow.tags ?? []);
      const manifest = withIdentityAndMetadata(sourceBundle.manifest, componentId, 1, title, summary, tags);
      const fixedBundle = componentImportSchema.parse({ ...sourceBundle, manifest });
      const validation = validateComponentPackage(fixedBundle);
      const pins = await stageBundleResources(storage, fixedBundle);
      const receipt = await storage.request(key, async tx => {
        await upsertDraftTx(tx, identity, {
          componentId,
          draftId,
          origin: 'forked',
          forkedFrom: { componentId: input.sourceComponentId, version: input.sourceVersion },
          baseVersion: null,
          title,
          summary,
          tags,
          manifest,
          pins,
          validation,
          isCreate: true,
        });
        return buildDetail(identity, componentId, undefined, tx);
      });
      return teacherComponentDetailSchema.parse(receipt.result);
    }

    if (input.action === 'delete') {
      const key = { requestId: requestKey(input.requestId), fingerprint: canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId, input]) };
      const receipt = await storage.request(key, async tx => {
        const item = await requireOwnedItem(identity, input.componentId, tx);
        const { rows } = await tx.query('DELETE FROM teacher_component_drafts WHERE component_id=$1 RETURNING draft_id,resource_pins', [input.componentId]);
        for (const draft of rows) {
          for (const pin of z.array(resourcePinSchema).parse(draft.resource_pins))
            await tx.unreference(draftPinRef(String(draft.draft_id), pin.slot));
        }
        if (item.latest_version === null) {
          await tx.query('DELETE FROM teacher_component_items WHERE component_id=$1', [input.componentId]);
        } else {
          await tx.query('UPDATE teacher_component_items SET deleted_at=now(),updated_at=now(),active_draft_id=NULL WHERE component_id=$1', [input.componentId]);
        }
        return { componentId: input.componentId };
      });
      return receipt.result;
    }

    if (input.action === 'archive') {
      const key = { requestId: requestKey(input.requestId), fingerprint: canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId, input]) };
      const existing = await storage.receipt(key.requestId, key.fingerprint);
      if (existing) return teacherComponentDetailSchema.parse(existing.result);
      const row = await requireOwnedItem(identity, input.componentId);
      const nextStatus = input.archived ? 'archived' : (row.latest_version !== null ? 'active' : 'draft');
      const receipt = await storage.request(key, async tx => {
        await tx.query('UPDATE teacher_component_items SET status=$2,updated_at=clock_timestamp() WHERE component_id=$1',
          [input.componentId, nextStatus]);
        return buildDetail(identity, input.componentId, undefined, tx);
      });
      return teacherComponentDetailSchema.parse(receipt.result);
    }

    if (input.action === 'listApprovedDependencies') {
      return listApprovedDependencies();
    }

    if (input.action === 'listExtractableArtifacts') {
      return listExtractableArtifacts(storage, identity);
    }

    if (input.action === 'extractFromArtifact') {
      const key = { requestId: requestKey(input.requestId), fingerprint: canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId, input]) };
      const existing = await storage.receipt(key.requestId, key.fingerprint);
      if (existing) return teacherComponentDetailSchema.parse(existing.result);
      const payload = input.artifactId
        ? await readExtractableArtifactPayload(storage, identity, input.artifactId, input.revisionId)
        : (input.payload ?? fail('invalid'));
      const componentId = operationId(`extracted-component:${identity.environmentId}:${identity.spaceId}:${identity.principalId}:${input.requestId}`);
      const draftId = operationId(`extracted-draft:${input.requestId}`);
      const extracted = extractComponentFromTeachingArtifact({
        payload,
        componentId,
        ...(input.title ? { title: input.title } : {}),
        ...(input.summary ? { summary: input.summary } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
      });
      const validation = validateComponentPackage(extracted.bundle, { authoredSource: extracted.authoredSource });
      const pins = await stageBundleResources(storage, extracted.bundle);
      const receipt = await storage.request(key, async tx => {
        await upsertDraftTx(tx, identity, {
          componentId,
          draftId,
          origin: 'artifact-extracted',
          baseVersion: null,
          title: extracted.title,
          summary: extracted.summary,
          tags: extracted.tags,
          authoredSource: extracted.authoredSource,
          metadata: {
            extractedFromArtifact: {
              ...(input.artifactId ? { artifactId: input.artifactId } : {}),
              ...(input.revisionId ? { revisionId: input.revisionId } : {}),
              strippedCapabilities: extracted.strippedCapabilities,
            },
          },
          manifest: extracted.bundle.manifest,
          pins,
          validation,
          isCreate: true,
        });
        return buildDetail(identity, componentId, undefined, tx);
      });
      return teacherComponentDetailSchema.parse(receipt.result);
    }

    if (input.action === 'listTaskUsages') {
      const itemRow = await requireOwnedItem(identity, input.componentId);
      if (itemRow.latest_version === null) return [];
      const latestVersion = Number(itemRow.latest_version);
      const { rows: versionRows } = await storage.read(
        'SELECT version, manifest FROM teacher_component_versions WHERE component_id=$1 ORDER BY version',
        [input.componentId],
      );
      const versionStateMap = new Map<number, { stateVersion: number; entrySha256: string }>();
      for (const verRow of versionRows) {
        const manifest = componentAnyManifestSchema.parse(verRow.manifest);
        versionStateMap.set(Number(verRow.version), {
          stateVersion: manifest.stateVersion,
          entrySha256: manifest.entry.sha256,
        });
      }
      const latestInfo = versionStateMap.get(latestVersion);
      if (!latestInfo) return [];
      const { rows } = await storage.read(`
        SELECT d.course_id, d.draft_id, d.revision, d.task_id, d.published_release_id, r.snapshot
        FROM teacher_workspace_drafts d
        JOIN teacher_workspace_draft_revisions r ON r.draft_id=d.draft_id AND r.revision=d.revision
        WHERE d.author_id=$1 AND d.discarded_at IS NULL
          AND (d.published_release_id IS NULL OR d.published_release_id::text = COALESCE((
            SELECT p.result->>'releaseId' FROM teacher_workspace_publications p
            WHERE p.author_id=d.author_id AND p.course_id=d.course_id
              AND p.state='published' AND p.result->>'taskId'=d.task_id::text
            ORDER BY (p.result->>'publishedAt')::timestamptz DESC, p.updated_at DESC LIMIT 1
          ), d.published_release_id::text))
        ORDER BY r.snapshot->>'updatedAt' DESC, d.draft_id
      `, [identity.principalId]);
      const usages: ComponentTaskUsage[] = [];
      for (const row of rows) {
        const parsed = teacherDraftSchema.safeParse(row.snapshot);
        if (!parsed.success) continue;
        const draft = parsed.data;
        for (const tool of draft.fields.activityTools ?? []) {
          if (tool.componentId !== input.componentId) continue;
          const pinnedInfo = versionStateMap.get(tool.version);
          if (pinnedInfo?.entrySha256 !== tool.sha256) continue;
          const upToDate = tool.version === latestVersion && tool.sha256 === latestInfo.entrySha256;
          const compatibility: ComponentTaskUsage['compatibility'] = upToDate
            ? 'up-to-date'
            : (pinnedInfo && pinnedInfo.stateVersion !== latestInfo.stateVersion ? 'state-version-changed' : 'compatible');
          usages.push(componentTaskUsageSchema.parse({
            courseId: String(row.course_id),
            draftId: String(row.draft_id),
            revision: Number(row.revision),
            ...(row.task_id ? { taskId: String(row.task_id) } : draft.taskId ? { taskId: draft.taskId } : {}),
            taskTitle: draft.fields.title || '未命名任务',
            toolKey: tool.key,
            toolTitle: tool.title,
            pinnedVersion: tool.version,
            pinnedSha256: tool.sha256,
            latestVersion,
            compatibility,
            needsUpdate: !upToDate,
            published: row.published_release_id !== null,
          }));
        }
      }
      return usages;
    }

    if (input.action === 'syncTaskDrafts') {
      const key = { requestId: requestKey(input.requestId), fingerprint: canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId, input]) };
      const existing = await storage.receipt(key.requestId, key.fingerprint);
      if (existing) return componentTaskSyncResultSchema.parse(existing.result);
      const itemRow = await requireOwnedItem(identity, input.componentId);
      if (itemRow.status === 'archived') fail('conflict');
      const { rows: [verRow] } = await storage.read(
        'SELECT manifest FROM teacher_component_versions WHERE component_id=$1 AND version=$2',
        [input.componentId, input.targetVersion],
      );
      const targetManifest = componentAnyManifestSchema.parse((verRow ?? fail('missing')).manifest);
      const { rows: previousVersions } = await storage.read(
        "SELECT version, manifest->'entry'->>'sha256' AS sha FROM teacher_component_versions WHERE component_id=$1 AND version<$2",
        [input.componentId, input.targetVersion],
      );
      const previousHashes = new Map(previousVersions.map(row => [Number(row.version), row.sha]));
      const receipt = await storage.request(key, async tx => {
        const syncedDraftIds: string[] = [];
        await requireOwnedItem(identity, input.componentId, tx);
        const skippedDraftIds: string[] = [];
        for (const draftId of [...new Set(input.draftIds)]) {
          const { rows: [draftRow] } = await tx.query(`
            SELECT draft_id, revision, published_release_id, discarded_at
            FROM teacher_workspace_drafts
            WHERE draft_id=$1 AND author_id=$2
            FOR UPDATE
          `, [draftId, identity.principalId]);
          if (!draftRow || draftRow.published_release_id !== null || draftRow.discarded_at !== null) {
            skippedDraftIds.push(draftId);
            continue;
          }
          const currentRevision = Number(draftRow.revision);
          const { rows: [revRow] } = await tx.query(
            'SELECT snapshot FROM teacher_workspace_draft_revisions WHERE draft_id=$1 AND revision=$2',
            [draftId, currentRevision],
          );
          const parsed = revRow ? teacherDraftSchema.safeParse(revRow.snapshot) : null;
          if (!parsed || !parsed.success) {
            skippedDraftIds.push(draftId);
            continue;
          }
          let touched = false;
          const nextTools = (parsed.data.fields.activityTools ?? []).map(tool => {
            if (tool.componentId !== input.componentId || previousHashes.get(tool.version) !== tool.sha256) return tool;
            touched = true;
            return useLibraryActivityVersion(tool, input.targetVersion, targetManifest.entry.sha256, targetManifest.formatVersion);
          });
          if (!touched) {
            skippedDraftIds.push(draftId);
            continue;
          }
          const nextRevision = currentRevision + 1;
          const nextSnapshot = teacherDraftSchema.parse({
            ...parsed.data,
            revision: nextRevision,
            updatedAt: new Date().toISOString(),
            fields: {
              ...parsed.data.fields,
              activityTools: nextTools,
            },
          });
          await tx.query(
            'UPDATE teacher_workspace_drafts SET revision=$2 WHERE draft_id=$1',
            [draftId, nextRevision],
          );
          await tx.query(
            'INSERT INTO teacher_workspace_draft_revisions(draft_id,revision,snapshot) VALUES($1,$2,$3)',
            [draftId, nextRevision, JSON.stringify(nextSnapshot)],
          );
          syncedDraftIds.push(draftId);
        }
        return {
          componentId: input.componentId,
          targetVersion: input.targetVersion,
          syncedDraftIds,
          skippedDraftIds,
        };
      });
      return componentTaskSyncResultSchema.parse(receipt.result);
    }

    if (input.action === 'simulateAgent') {
      if (!deps.simulateAgent) throw new StorageError('unavailable');
      const { action: _action, ...dryRunInput } = input;
      return componentAgentDryRunTraceSchema.parse(deps.simulateAgent(dryRunInput));
    }

    if (input.action === 'readPreparationDiagnostics') {
      const itemRow = await requireOwnedItem(identity, input.componentId);
      const rawVersion = input.version ?? (itemRow.latest_version === null ? null : Number(itemRow.latest_version));
      const targetVersion = rawVersion === null ? fail('missing') : rawVersion;
      const { rows } = await storage.read(
        'SELECT version, definition_digest, capability_level, manifest FROM teacher_component_versions WHERE component_id=$1 AND version=$2',
        [input.componentId, targetVersion],
      );
      const verRow = rows[0] ?? fail('missing');
      const manifest = componentAnyManifestSchema.parse(verRow.manifest);
      const definitionDigest = String(verRow.definition_digest);
      const [reports, deployments] = await Promise.all([
        deps.readPreparationReports
          ? deps.readPreparationReports(identity, input.componentId, targetVersion)
          : Promise.resolve([]),
        deps.listDeployments
          ? deps.listDeployments(identity, definitionDigest)
          : Promise.resolve([]),
      ]);
      return aggregateComponentPreparationReports({
        componentId: input.componentId,
        version: targetVersion,
        definitionDigest,
        capabilityLevel: manifestCapabilityLevel(manifest),
        executionKind: manifestExecutionKind(manifest),
        reports,
        deployments,
      });
    }

    return fail('invalid');
  }

  return {
    execute,
    list,
    readVersionBundle,
    exposeVersion,
    listApprovedDependencies,
    validate: () => validateTeacherComponentLibrary(storage),
  };
}

export type TeacherComponentLibrary = ReturnType<typeof createTeacherComponentLibrary>;
