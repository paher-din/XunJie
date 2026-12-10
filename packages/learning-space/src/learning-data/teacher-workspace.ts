import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { componentImportSchema } from '@xunjie/contracts/components';
import { StorageError, type Migration, type OwnedStorage, type OwnedTransaction } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import {
  teacherDesignCommandSchema,
  teacherDesignProposalSchema,
  teacherDraftSchema,
  teacherDraftPublicationStateSchema,
  teacherReleaseDesignResultSchema,
  teacherReleasePreviewSchema,
  teacherCourseFileSchema,
  teacherDesignFieldsSignature,
  legacyTeacherDraftListSchema,
  teacherDraftMaterialPartSchema,
  teacherDraftSaveReceiptSchema,
  type TeacherSessionMaterialSave,
  type TeacherAttachment,
  type TeacherDesignCommand,
  type TeacherDraftFields,
  type LegacyTeacherDraft,
} from '@xunjie/contracts/teacher-agent';
import {
  teacherLibraryCommandSchema,
  teacherLibraryContentSchema,
  teacherLibraryItemSchema,
  teacherLibraryListSchema,
  teacherLibraryMutationSchema,
  teacherLibrarySelectionSchema,
  teacherLibraryUploadReplySchema,
  teacherMaterialChunkBytes,
  teacherMaterialFileLimit,
  type TeacherLibraryCommand,
  type TeacherLibraryItem,
  type TeacherLibraryList,
  type TeacherLibrarySelection,
} from '@xunjie/contracts/teacher-library';
import { teacherDraftFileSchema, type TeacherDraftFile } from '@xunjie/contracts/teacher-agent';
import { courseCatalogSchema, courseRegistrationResultSchema, courseReleaseSchema } from '@xunjie/contracts/courses';
import type {
  Course,
  CourseMaterialContent,
  CourseRelease,
  CourseRegistrationResult,
} from '@xunjie/contracts/courses';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { contentResourceId, contentSha256 } from '../content-address.js';
import { mergeTeacherDraftSave } from '../teacher-draft-merge.js';
import { releasedActivityTools, type TeacherActivityTool } from '@xunjie/contracts/teacher-agent';
import { fixedTeacherComponent, readTeacherComponent, storeTeacherComponent } from '../courses/teacher-components.js';
import { validateComponentPackage } from '../courses/component-validator.js';
import type { TeacherComponentLibrary } from './teacher-component-library.js';

const uuid = z.uuid();
const rowId = (value: unknown) => String(value);
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
const digest = (value: unknown) => canonicalDigest(value);
const fail = (code: 'forbidden' | 'missing' | 'invalid' | 'conflict' | 'identity-conflict' | 'corrupt'): never => {
  throw new StorageError(code);
};
const sameIdentity = (a: SpaceIdentity, b: SpaceIdentity) => a.environmentId === b.environmentId
  && a.spaceId === b.spaceId && a.principalId === b.principalId && a.kind === b.kind;
const requestKey = (requestId: string) => operationId('teacher-workspace:' + requestId);
// A library selection is transferred as a pinned, course-owned resource. Its device
// library lookup and cached format hint do not identify a library on the school.
function schoolActivityTool(tool: TeacherActivityTool): TeacherActivityTool {
  const { sourceKind: _origin, formatVersion: _format, materialIds, ...binding } = tool;
  return { ...binding, ...(materialIds?.length ? { materialIds } : {}) };
}
const publicationResultSchema = courseRegistrationResultSchema;
const releaseSettingsSchema = z.strictObject({
  scope: z.enum(['course', 'selected']),
  studentIds: z.array(uuid),
  deadlineAt: z.iso.datetime({ offset: true }).optional(),
});

export const teacherWorkspaceMigration: Migration = { version: 36, name: 'local-teacher-workspace', sql: `
  CREATE TABLE teacher_workspace_drafts(
    draft_id uuid PRIMARY KEY,
    course_id uuid NOT NULL,
    author_id uuid NOT NULL,
    revision integer NOT NULL,
    task_id uuid,
    base_release_id uuid,
    published_release_id uuid,
    discarded_at timestamptz
  );
  CREATE INDEX teacher_workspace_drafts_scope
    ON teacher_workspace_drafts(course_id,author_id,task_id,published_release_id,discarded_at);
  CREATE TABLE teacher_workspace_draft_revisions(
    draft_id uuid NOT NULL REFERENCES teacher_workspace_drafts(draft_id) ON DELETE CASCADE,
    revision integer NOT NULL,
    snapshot jsonb NOT NULL,
    PRIMARY KEY(draft_id,revision)
  );
  CREATE TABLE teacher_workspace_uploads(
    asset_id uuid PRIMARY KEY,
    draft_id uuid NOT NULL REFERENCES teacher_workspace_drafts(draft_id) ON DELETE CASCADE,
    author_id uuid NOT NULL,
    title text NOT NULL,
    media_type text NOT NULL,
    byte_length bigint NOT NULL DEFAULT 0,
    sha256 text,
    resource_id uuid
  );
  CREATE TABLE teacher_workspace_upload_parts(
    asset_id uuid NOT NULL REFERENCES teacher_workspace_uploads(asset_id) ON DELETE CASCADE,
    part_offset bigint NOT NULL,
    resource_id uuid NOT NULL,
    PRIMARY KEY(asset_id,part_offset)
  );
  CREATE TABLE teacher_workspace_proposals(
    proposal_id uuid PRIMARY KEY,
    draft_id uuid NOT NULL REFERENCES teacher_workspace_drafts(draft_id) ON DELETE CASCADE,
    content jsonb NOT NULL
  );
  CREATE TABLE teacher_workspace_conflicts(
    conflict_id uuid PRIMARY KEY,
    draft_id uuid NOT NULL REFERENCES teacher_workspace_drafts(draft_id) ON DELETE CASCADE,
    basis jsonb NOT NULL,
    decision text
  );
  CREATE TABLE teacher_workspace_previews(
    preview_id uuid PRIMARY KEY,
    request_id uuid UNIQUE NOT NULL,
    draft_id uuid NOT NULL REFERENCES teacher_workspace_drafts(draft_id) ON DELETE CASCADE,
    content jsonb NOT NULL
  );
  CREATE TABLE teacher_workspace_publications(
    request_id uuid PRIMARY KEY,
    course_id uuid NOT NULL,
    author_id uuid NOT NULL,
    draft_id uuid NOT NULL,
    preview_id uuid NOT NULL,
    school_draft_id uuid,
    school_revision integer,
    school_preview_request_id uuid,
    school_preview_id uuid,
    uploaded_materials jsonb NOT NULL DEFAULT '[]',
    checkpoint jsonb NOT NULL DEFAULT '{}',
    state text NOT NULL CHECK(state IN ('pending','school-draft','uploaded','previewed','published')),
    result jsonb,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE TABLE teacher_library_items(
    item_id uuid PRIMARY KEY,
    course_id uuid NOT NULL,
    author_id uuid NOT NULL,
    target_task_id uuid,
    current_version integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    removed_at timestamptz
  );
  CREATE INDEX teacher_library_items_scope ON teacher_library_items(course_id,author_id,removed_at);
  CREATE TABLE teacher_library_versions(
    item_id uuid NOT NULL REFERENCES teacher_library_items(item_id) ON DELETE CASCADE,
    version integer NOT NULL,
    title text NOT NULL,
    kind text NOT NULL CHECK(kind IN ('file','text','link')),
    media_type text NOT NULL,
    byte_length bigint NOT NULL,
    sha256 text,
    text_value text,
    url_value text,
    resource_id uuid,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(item_id,version)
  );
  CREATE TABLE teacher_library_uploads(
    upload_id uuid PRIMARY KEY,
    item_id uuid,
    course_id uuid NOT NULL,
    author_id uuid NOT NULL,
    target_task_id uuid,
    title text NOT NULL,
    media_type text NOT NULL,
    byte_length bigint NOT NULL DEFAULT 0,
    complete boolean NOT NULL DEFAULT false
  );
  CREATE TABLE teacher_library_upload_parts(
    upload_id uuid NOT NULL REFERENCES teacher_library_uploads(upload_id) ON DELETE CASCADE,
    part_offset bigint NOT NULL,
    resource_id uuid NOT NULL,
    PRIMARY KEY(upload_id,part_offset)
  );
  CREATE TABLE teacher_workspace_selections(
    item_id uuid NOT NULL,
    version integer NOT NULL,
    course_id uuid NOT NULL,
    author_id uuid NOT NULL,
    resource_id uuid NOT NULL,
    sha256 text NOT NULL,
    byte_length bigint NOT NULL,
    selected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(item_id,version,course_id,author_id)
  );
  CREATE TABLE teacher_workspace_catalog_cache(
    environment_id text NOT NULL,
    space_id text NOT NULL,
    principal_id text NOT NULL,
    course_id uuid NOT NULL,
    body jsonb NOT NULL,
    revoked boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(environment_id,space_id,principal_id,course_id)
  );
  CREATE TABLE teacher_workspace_release_cache(
    environment_id text NOT NULL,
    space_id text NOT NULL,
    principal_id text NOT NULL,
    course_id uuid NOT NULL,
    release_id uuid NOT NULL,
    body jsonb NOT NULL,
    revoked boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(environment_id,space_id,principal_id,course_id,release_id)
  );
  CREATE TABLE teacher_workspace_material_cache(
    environment_id text NOT NULL,
    space_id text NOT NULL,
    principal_id text NOT NULL,
    course_id uuid NOT NULL,
    release_id uuid NOT NULL,
    material_id uuid NOT NULL,
    resource_id uuid NOT NULL,
    sha256 text NOT NULL,
    byte_length bigint NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(environment_id,space_id,principal_id,course_id,release_id,material_id)
  );
` };

export const teacherWorkspaceSettingsMigration: Migration = { version: 38, name: 'local-teacher-release-settings', sql: `
  CREATE TABLE teacher_workspace_release_settings(
    environment_id text NOT NULL,
    space_id text NOT NULL,
    principal_id text NOT NULL,
    course_id uuid NOT NULL,
    release_id uuid NOT NULL,
    body jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(environment_id,space_id,principal_id,course_id,release_id)
  );
` };

export const teacherWorkspaceRecoveryMigration: Migration = { version: 39, name: 'local-teacher-publication-recovery', sql: `
  ALTER TABLE teacher_workspace_previews
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
  CREATE INDEX teacher_workspace_previews_draft
    ON teacher_workspace_previews(draft_id,created_at DESC);
  ALTER TABLE teacher_library_uploads
    ADD COLUMN updated_at timestamptz NOT NULL DEFAULT clock_timestamp();
  CREATE INDEX teacher_library_uploads_stale
    ON teacher_library_uploads(course_id,author_id,complete,updated_at);
` };

export type TeacherWorkspaceDependencies = {
  authorize(identity: SpaceIdentity, courseId: string): Promise<void>;
  catalog(identity: SpaceIdentity): Promise<{ courses: Course[] }>;
  readRelease(identity: SpaceIdentity, courseId: string, releaseId: string): Promise<CourseRelease>;
  readReleaseMaterial(identity: SpaceIdentity, courseId: string, releaseId: string, materialId: string): Promise<CourseMaterialContent>;
  readReleaseMaterialPart(identity: SpaceIdentity, courseId: string, releaseId: string,
    materialId: string, offset: number): Promise<{ offset: number; contentBase64: string }>;
  roster(identity: SpaceIdentity, courseId: string): Promise<{ principalId: string; name: string }[]>;
  delegate(identity: SpaceIdentity, courseId: string, command: TeacherDesignCommand): Promise<unknown>;
  verifyEvidence?(identity: SpaceIdentity, courseId: string, evidence: z.infer<typeof teacherDesignProposalSchema>['proposal']['evidence']): Promise<void>;
  componentLibrary?: TeacherComponentLibrary;
};

type VersionRow = {
  item_id: string;
  version: number;
  title: string;
  kind: 'file' | 'text' | 'link';
  media_type: string;
  byte_length: number | string;
  sha256: string | null;
  text_value: string | null;
  url_value: string | null;
  resource_id: string | null;
  created_at: Date | string;
};

type ManualRow = VersionRow & {
  course_id: string;
  author_id: string;
  target_task_id: string | null;
  current_version: number;
  updated_at: Date | string;
  version_created_at: Date | string;
};

function tableCell(bytes: Uint8Array, offset: number): string {
  return Buffer.from(bytes.subarray(offset, Math.min(offset + teacherMaterialChunkBytes, bytes.length))).toString('base64');
}

function materialText(item: { text?: string; url?: string }) {
  return item.text ?? item.url ?? '';
}

function isFileMaterial(value: TeacherDraftFields['publicMaterials'][number]): value is Extract<
  TeacherDraftFields['publicMaterials'][number], { assetId: string }> {
  return 'assetId' in value;
}

function itemFromFile(value: {
  itemId: string;
  courseId: string;
  taskId: string | null;
  taskTitle?: string;
  taskIds?: string[];
  taskTitles?: string[];
  version: number;
  title: string;
  mediaType: string;
  byteLength: number;
  sha256?: string;
  source: 'manual' | 'draft' | 'release';
  editable: boolean;
  groupKey: string;
  sourceTaskId?: string;
  sourceReleaseId?: string;
  sourceMaterialId?: string;
  createdAt: string;
  updatedAt: string;
  kind: 'file' | 'text' | 'link';
  text?: string;
  url?: string;
}): TeacherLibraryItem {
  return teacherLibraryItemSchema.parse(value);
}

function automaticTitle(title: string, existing: readonly string[]) {
  const occupied = new Set(existing.map(value => value.normalize('NFKC')));
  if (!occupied.has(title.normalize('NFKC'))) return title;
  const match = /^(.*)（([1-9][0-9]*)）(\.[^.]+)?$/.exec(title);
  const stem = match?.[1] ?? title.replace(/(\.[^.]+)?$/, '');
  const extension = match?.[3] ?? /\.[^.]+$/.exec(title)?.[0] ?? '';
  for (let number = 1; number < 10000; number += 1) {
    const candidate = `${stem}（${number}）${extension}`;
    if (!occupied.has(candidate.normalize('NFKC'))) return candidate;
  }
  return fail('conflict');
}

function manualGroupKey(value: { itemId: string; version: number }) {
  return `library-source:${value.itemId}:${value.version}`;
}

function sourceGroupKey(material: TeacherDraftFields['publicMaterials'][number]) {
  if (material.sourceLibraryItemId && material.sourceLibraryVersion) {
    return `library-source:${material.sourceLibraryItemId}:${material.sourceLibraryVersion}`;
  }
  if ('releaseId' in material) return `release-source:${material.releaseId}:${material.materialId}`;
  return undefined;
}

function consolidateProjected(items: TeacherLibraryItem[]) {
  const grouped = new Map<string, TeacherLibraryItem>();
  for (const item of items) {
    const taskIds = item.taskIds ?? (item.taskId ? [item.taskId] : []);
    const taskTitles = item.taskTitles ?? (item.taskId && item.taskTitle ? [item.taskTitle] : []);
    const current = grouped.get(item.groupKey);
    if (!current) {
      grouped.set(item.groupKey, { ...item, taskIds, taskTitles });
      continue;
    }
    grouped.set(item.groupKey, {
      ...current,
      taskIds: [...new Set([...(current.taskIds ?? []), ...taskIds])],
      taskTitles: [...new Set([...(current.taskTitles ?? []), ...taskTitles])],
    });
  }
  return [...grouped.values()];
}

function draftGroupKey(taskId: string, material: TeacherDraftFields['publicMaterials'][number], index: number) {
  const source = sourceGroupKey(material);
  if (source) return source;
  if (isFileMaterial(material)) return digest({ draftTask: taskId, assetId: material.assetId });
  if ('text' in material) return digest({ draftTask: taskId, text: material.text, title: material.title });
  if ('url' in material) return digest({ draftTask: taskId, url: material.url, title: material.title });
  return digest({ draftTask: taskId, releaseId: material.releaseId, materialId: material.materialId, index });
}

function draftItemId(draftId: string, taskId: string, material: TeacherDraftFields['publicMaterials'][number], index: number) {
  const source = sourceGroupKey(material);
  return source ? operationId(source) : operationId(`library:draft:${draftId}:${taskId}:${index}:${digest(material)}`);
}

export async function validateTeacherWorkspace(storage: OwnedStorage) {
  const { rows: drafts } = await storage.read('SELECT * FROM teacher_workspace_drafts');
  for (const draft of drafts) {
    const { rows } = await storage.read('SELECT snapshot FROM teacher_workspace_draft_revisions WHERE draft_id=$1 ORDER BY revision',
      [draft.draft_id]);
    if (rows.length !== Number(draft.revision)) fail('corrupt');
    for (const row of rows) {
      const snapshot = teacherDraftSchema.parse(row.snapshot);
      if (snapshot.draftId !== draft.draft_id || snapshot.courseId !== draft.course_id) fail('corrupt');
    }
  }
  const { rows: items } = await storage.read('SELECT * FROM teacher_library_items');
  for (const item of items) {
    const { rows } = await storage.read('SELECT * FROM teacher_library_versions WHERE item_id=$1 ORDER BY version', [item.item_id]);
    if (!rows.length || Number(item.current_version) !== Number(rows.at(-1)!.version)) fail('corrupt');
    for (const version of rows) {
      if (version.resource_id) {
        const resource = await storage.readResource(rowId(version.resource_id));
        if (contentSha256(resource) !== version.sha256 || resource.byteLength !== Number(version.byte_length)) fail('corrupt');
      }
    }
  }
  const { rows: cachedCatalog } = await storage.read('SELECT course_id,body FROM teacher_workspace_catalog_cache');
  for (const row of cachedCatalog) {
    const course = courseCatalogSchema.parse({ courses: [row.body] }).courses[0];
    if (!course || course.courseId !== row.course_id) fail('corrupt');
  }
  const { rows: cachedReleases } = await storage.read('SELECT course_id,release_id,body FROM teacher_workspace_release_cache');
  for (const row of cachedReleases) {
    const release = courseReleaseSchema.parse(row.body);
    if (release.courseId !== row.course_id || release.releaseId !== row.release_id) fail('corrupt');
  }
  const { rows: cachedSettings } = await storage.read('SELECT course_id,release_id,body FROM teacher_workspace_release_settings');
  for (const row of cachedSettings) {
    const settings = releaseSettingsSchema.parse(row.body);
    if (!row.course_id || !row.release_id || !settings.scope) fail('corrupt');
  }
  const { rows: cachedMaterials } = await storage.read(`SELECT resource_id,sha256,byte_length
    FROM teacher_workspace_material_cache`);
  for (const row of cachedMaterials) {
    const resource = await storage.readResource(rowId(row.resource_id));
    if (resource.byteLength !== Number(row.byte_length) || contentSha256(resource) !== row.sha256) fail('corrupt');
  }
  const { rows: selections } = await storage.read(`SELECT resource_id,sha256,byte_length
    FROM teacher_workspace_selections`);
  for (const row of selections) {
    const resource = await storage.readResource(rowId(row.resource_id));
    if (resource.byteLength !== Number(row.byte_length) || contentSha256(resource) !== row.sha256) fail('corrupt');
  }
}

export function createTeacherWorkspace(storage: OwnedStorage, deps: TeacherWorkspaceDependencies) {
  const readDraft = async (identity: SpaceIdentity, courseId: string, draftId: string,
    revision?: number, tx?: OwnedTransaction) => {
    const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
    const { rows: [row] } = await query(`SELECT r.snapshot
      FROM teacher_workspace_drafts d
      JOIN teacher_workspace_draft_revisions r ON r.draft_id=d.draft_id
        AND r.revision=COALESCE($4,d.revision)
      WHERE d.course_id=$1 AND d.author_id=$2 AND d.draft_id=$3
        AND d.published_release_id IS NULL AND d.discarded_at IS NULL`,
    [courseId, identity.principalId, draftId, revision ?? null]);
    if (!row) fail('missing');
    return teacherDraftSchema.parse(row!.snapshot);
  };
  const header = async (identity: SpaceIdentity, courseId: string, draftId: string, tx?: OwnedTransaction) => {
    const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
    const { rows: [row] } = await query(`SELECT draft_id,course_id,author_id,revision,task_id,base_release_id,
      published_release_id,discarded_at FROM teacher_workspace_drafts
      WHERE draft_id=$1 AND course_id=$2 AND author_id=$3`,
    [draftId, courseId, identity.principalId]);
    if (!row) return null;
    return {
      draftId: rowId(row.draft_id), courseId: rowId(row.course_id), authorId: rowId(row.author_id),
      revision: Number(row.revision), taskId: row.task_id ? rowId(row.task_id) : undefined,
      baseReleaseId: row.base_release_id ? rowId(row.base_release_id) : undefined,
      publishedReleaseId: row.published_release_id ? rowId(row.published_release_id) : undefined,
      discardedAt: row.discarded_at ? iso(row.discarded_at) : undefined,
    };
  };
  const lockedRevision = async (tx: OwnedTransaction, identity: SpaceIdentity, courseId: string,
    draftId: string) => {
    const { rows: [row] } = await tx.query(`SELECT revision FROM teacher_workspace_drafts
      WHERE draft_id=$1 AND course_id=$2 AND author_id=$3 AND published_release_id IS NULL
        AND discarded_at IS NULL FOR UPDATE`, [draftId, courseId, identity.principalId]);
    if (!row) fail('missing');
    return Number(row!.revision);
  };
  const assertRevision = async (tx: OwnedTransaction, identity: SpaceIdentity, courseId: string,
    draftId: string, revision: number) => {
    if (await lockedRevision(tx, identity, courseId, draftId) !== revision) fail('conflict');
  };
  const saveDraft = async (tx: OwnedTransaction, identity: SpaceIdentity, courseId: string,
    draftId: string, revision: number, fields: TeacherDraftFields,
    source?: { taskId?: string; baseReleaseId?: string }) => {
    const draft = teacherDraftSchema.parse({ draftId, revision, courseId, updatedAt: new Date().toISOString(), fields,
      ...(source?.taskId ? { taskId: source.taskId } : {}), ...(source?.baseReleaseId ? { baseReleaseId: source.baseReleaseId } : {}) });
    await tx.query(`INSERT INTO teacher_workspace_draft_revisions(draft_id,revision,snapshot) VALUES($1,$2,$3)`,
      [draftId, revision, JSON.stringify(draft)]);
    return draft;
  };
  const currentDraft = async (identity: SpaceIdentity, courseId: string, taskId: string) => {
    const { rows: [row] } = await storage.read(`SELECT r.snapshot
      FROM teacher_workspace_drafts d JOIN teacher_workspace_draft_revisions r
        ON r.draft_id=d.draft_id AND r.revision=d.revision
      WHERE d.course_id=$1 AND d.author_id=$2 AND (d.task_id=$3 OR d.draft_id=$3)
        AND d.published_release_id IS NULL AND d.discarded_at IS NULL
      ORDER BY d.revision DESC,d.draft_id LIMIT 1`, [courseId, identity.principalId, taskId]);
    return row ? teacherDraftSchema.parse(row.snapshot) : null;
  };
  const resourceMetadata = async (resourceId: string) => storage.resource(resourceId);
  const readLocalResource = async (resourceId: string) => {
    const resource = await resourceMetadata(uuid.parse(resourceId));
    return storage.readResource(resource.resourceId);
  };
  const stageContent = async (bytes: Uint8Array, scope: string) => {
    const sha256 = contentSha256(bytes);
    const resourceId = contentResourceId(sha256, bytes.byteLength);
    const resource = await storage.stageResource({ uploadId: resourceId, scope, bytes,
      mediaType: 'application/octet-stream', contentVersion: 1 });
    if (resource.resourceId !== resourceId || resource.sha256 !== sha256 || resource.byteLength !== bytes.byteLength) fail('corrupt');
    return { resourceId, sha256, byteLength: bytes.byteLength };
  };

  const cacheScope = (identity: SpaceIdentity) => [
    identity.environmentId,
    identity.spaceId,
    identity.principalId,
  ] as const;
  async function exposeTeacherOriginal(identity: SpaceIdentity, resourceId: string, name: string) {
    if (!storage.exposeResource) throw new StorageError('unavailable');
    const path = await storage.exposeResource(resourceId, name);
    const key = 'desktop-teacher-original:' + digest([...cacheScope(identity), resourceId]);
    await storage.request({ requestId: key, fingerprint: key }, async tx => {
      await tx.reference(key, resourceId);
      return null;
    });
    return path;
  }
  const releaseMaterialReference = (identity: SpaceIdentity, releaseId: string, materialId: string) =>
    operationId(`teacher-release-material:${cacheScope(identity).join(':')}:${releaseId}:${materialId}`);
  const definitiveAccessError = (error: unknown) => error instanceof StorageError
    && ['forbidden', 'missing', 'corrupt'].includes(error.code);
  async function cacheCatalog(identity: SpaceIdentity, catalog: { courses: Course[] }) {
    await storage.request({ requestId: `teacher-catalog-cache:${randomUUID()}`,
      fingerprint: digest(catalog) }, async tx => {
      for (const course of catalog.courses) {
        await tx.query(`INSERT INTO teacher_workspace_catalog_cache
          (environment_id,space_id,principal_id,course_id,body,revoked)
          VALUES($1,$2,$3,$4,$5,false)
          ON CONFLICT(environment_id,space_id,principal_id,course_id) DO UPDATE
          SET body=EXCLUDED.body,revoked=false,updated_at=clock_timestamp()`,
        [...cacheScope(identity), course.courseId, JSON.stringify(course)]);
      }
      if (catalog.courses.length) {
        await tx.query(`DELETE FROM teacher_workspace_catalog_cache
          WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND NOT(course_id=ANY($4::uuid[]))`,
        [...cacheScope(identity), catalog.courses.map(course => course.courseId)]);
      } else {
        await tx.query(`DELETE FROM teacher_workspace_catalog_cache
          WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3`, cacheScope(identity));
      }
      return { cached: catalog.courses.length };
    });
  }

  async function cacheReleaseSettings(identity: SpaceIdentity, courseId: string, releaseId: string, value: unknown) {
    const settings = releaseSettingsSchema.parse(value);
    await storage.request({ requestId: `teacher-release-settings-cache:${randomUUID()}`,
      fingerprint: digest({ scope: cacheScope(identity), courseId, releaseId, settings }) }, tx =>
      tx.query(`INSERT INTO teacher_workspace_release_settings
        (environment_id,space_id,principal_id,course_id,release_id,body)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(environment_id,space_id,principal_id,course_id,release_id)
        DO UPDATE SET body=EXCLUDED.body,updated_at=clock_timestamp()`,
      [...cacheScope(identity), courseId, releaseId, JSON.stringify(settings)])
        .then(() => settings));
    return settings;
  }

  async function cachedReleaseSettings(identity: SpaceIdentity, courseId: string, releaseId: string) {
    const { rows: [row] } = await storage.read(`SELECT body FROM teacher_workspace_release_settings
      WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND course_id=$4 AND release_id=$5`,
    [...cacheScope(identity), courseId, releaseId]);
    return row ? releaseSettingsSchema.parse(row.body) : null;
  }

  async function readReleaseSettings(identity: SpaceIdentity, courseId: string, releaseId: string) {
    try {
      return await cacheReleaseSettings(identity, courseId, releaseId,
        await deps.delegate(identity, courseId, { action: 'releaseSettings', releaseId }));
    } catch (reason) {
      if (definitiveAccessError(reason)) throw reason;
      const cached = await cachedReleaseSettings(identity, courseId, releaseId);
      if (cached) return cached;
      throw reason;
    }
  }

  async function cachedCourse(identity: SpaceIdentity, courseId: string) {
    const { rows: [row] } = await storage.read(`SELECT body FROM teacher_workspace_catalog_cache
      WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND course_id=$4 AND NOT revoked`,
    [...cacheScope(identity), courseId]);
    if (!row) return null;
    try {
      const course = courseCatalogSchema.parse({ courses: [row.body] }).courses[0];
      return course?.courseId === courseId ? course : null;
    } catch {
      return null;
    }
  }

  async function clearCourseCache(identity: SpaceIdentity, courseId: string) {
    await storage.request({ requestId: `teacher-cache-clear:${randomUUID()}`,
      fingerprint: digest({ scope: cacheScope(identity), courseId }) }, async tx => {
      const { rows: materials } = await tx.query(`SELECT release_id,material_id
        FROM teacher_workspace_material_cache
        WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND course_id=$4`,
      [...cacheScope(identity), courseId]);
      for (const material of materials) {
        await tx.unreference(releaseMaterialReference(identity, rowId(material.release_id), rowId(material.material_id)));
      }
      await tx.query(`DELETE FROM teacher_workspace_catalog_cache
        WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND course_id=$4`, [...cacheScope(identity), courseId]);
      await tx.query(`DELETE FROM teacher_workspace_release_cache
        WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND course_id=$4`, [...cacheScope(identity), courseId]);
      await tx.query(`DELETE FROM teacher_workspace_material_cache
        WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND course_id=$4`, [...cacheScope(identity), courseId]);
      return { cleared: true };
    });
  }

  async function authorizeCourse(identity: SpaceIdentity, courseId: string) {
    try {
      await deps.authorize(identity, courseId);
      return;
    } catch (reason) {
      if (definitiveAccessError(reason)) {
        await clearCourseCache(identity, courseId);
        throw reason;
      }
      if (await cachedCourse(identity, courseId)) return;
      throw reason;
    }
  }

  async function cacheRelease(identity: SpaceIdentity, courseId: string, release: CourseRelease) {
    await storage.request({ requestId: `teacher-release-cache:${randomUUID()}`,
      fingerprint: release.contentDigest }, tx =>
      tx.query(`INSERT INTO teacher_workspace_release_cache
        (environment_id,space_id,principal_id,course_id,release_id,body,revoked)
        VALUES($1,$2,$3,$4,$5,$6,false)
        ON CONFLICT(environment_id,space_id,principal_id,course_id,release_id) DO UPDATE
        SET body=EXCLUDED.body,revoked=false,updated_at=clock_timestamp()`,
      [...cacheScope(identity), courseId, release.releaseId, JSON.stringify(release)]).then(() => ({ cached: true })));
  }

  async function readCachedRelease(identity: SpaceIdentity, courseId: string, releaseId: string) {
    try {
      const release = await deps.readRelease(identity, courseId, releaseId);
      if (release.courseId !== courseId || release.releaseId !== releaseId) fail('identity-conflict');
      await cacheRelease(identity, courseId, release);
      return release;
    } catch (reason) {
      if (definitiveAccessError(reason)) {
        await clearCourseCache(identity, courseId);
        throw reason;
      }
      const { rows: [row] } = await storage.read(`SELECT body FROM teacher_workspace_release_cache
        WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND course_id=$4 AND release_id=$5 AND NOT revoked`,
      [...cacheScope(identity), courseId, releaseId]);
      if (!row) throw reason;
      const release = courseReleaseSchema.parse(row.body);
      if (release.courseId !== courseId || release.releaseId !== releaseId) fail('corrupt');
      return release;
    }
  }

  async function cacheReleaseMaterial(identity: SpaceIdentity, courseId: string, releaseId: string, materialId: string,
    bytes: Uint8Array, expected: { byteLength: number; sha256: string }) {
    if (bytes.byteLength !== expected.byteLength || contentSha256(bytes) !== expected.sha256) fail('corrupt');
    const staged = await stageContent(bytes, `teacher-release-cache/${courseId}/${releaseId}/${materialId}`);
    await storage.request({ requestId: `teacher-material-cache:${randomUUID()}`,
      fingerprint: digest({ releaseId, materialId, ...expected }) }, async tx => {
      const { rows: [prior] } = await tx.query(`SELECT resource_id FROM teacher_workspace_material_cache
        WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND course_id=$4
          AND release_id=$5 AND material_id=$6 FOR UPDATE`, [...cacheScope(identity), courseId, releaseId, materialId]);
      if (prior && rowId(prior.resource_id) !== staged.resourceId) {
        await tx.unreference(releaseMaterialReference(identity, releaseId, materialId));
      }
      await tx.query(`INSERT INTO teacher_workspace_material_cache
        (environment_id,space_id,principal_id,course_id,release_id,material_id,resource_id,sha256,byte_length)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(environment_id,space_id,principal_id,course_id,release_id,material_id) DO UPDATE
        SET resource_id=EXCLUDED.resource_id,sha256=EXCLUDED.sha256,byte_length=EXCLUDED.byte_length,updated_at=clock_timestamp()`,
      [...cacheScope(identity), courseId, releaseId, materialId, staged.resourceId, staged.sha256, staged.byteLength]);
      await tx.reference(releaseMaterialReference(identity, releaseId, materialId),
        staged.resourceId);
      return { cached: true };
    });
    return bytes;
  }

  async function cachedReleaseMaterial(identity: SpaceIdentity, courseId: string, releaseId: string,
    materialId: string, expected: { byteLength: number; sha256?: string | undefined }) {
    const { rows: [row] } = await storage.read(`SELECT resource_id,sha256,byte_length FROM teacher_workspace_material_cache
      WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND course_id=$4
        AND release_id=$5 AND material_id=$6`, [...cacheScope(identity), courseId, releaseId, materialId]);
    if (!row || row.sha256 !== expected.sha256 || Number(row.byte_length) !== expected.byteLength) return null;
    try {
      const bytes = await readLocalResource(rowId(row.resource_id));
      if (bytes.byteLength !== expected.byteLength || contentSha256(bytes) !== expected.sha256) fail('corrupt');
      return bytes;
    } catch (reason) {
      if (!(reason instanceof StorageError) || !['missing', 'resource-gone', 'corrupt'].includes(reason.code)) throw reason;
      await storage.request({ requestId: `teacher-material-cache-drop:${randomUUID()}`,
        fingerprint: digest({ releaseId, materialId, resourceId: row.resource_id }) }, async tx => {
        await tx.unreference(releaseMaterialReference(identity, releaseId, materialId));
        await tx.query(`DELETE FROM teacher_workspace_material_cache
          WHERE environment_id=$1 AND space_id=$2 AND principal_id=$3 AND course_id=$4
            AND release_id=$5 AND material_id=$6`, [...cacheScope(identity), courseId, releaseId, materialId]);
        return { dropped: true };
      });
      return null;
    }
  }

  async function reconcileSelections(identity: SpaceIdentity, courseId: string) {
    const { rows: inactiveUploads } = await storage.read(`SELECT u.asset_id
      FROM teacher_workspace_uploads u JOIN teacher_workspace_drafts d ON d.draft_id=u.draft_id
      WHERE d.course_id=$1 AND d.author_id=$2 AND (d.published_release_id IS NOT NULL OR d.discarded_at IS NOT NULL)`,
    [courseId, identity.principalId]);
    if (inactiveUploads.length) {
      await storage.request({ requestId: `teacher-upload-reconcile:${randomUUID()}`,
        fingerprint: digest({ courseId, authorId: identity.principalId, inactiveUploads }) }, async tx => {
        for (const upload of inactiveUploads) {
          const { rows: parts } = await tx.query(
            'SELECT part_offset FROM teacher_workspace_upload_parts WHERE asset_id=$1', [upload.asset_id]);
          for (const part of parts) await tx.unreference(`teacher-local-part:${upload.asset_id}:${part.part_offset}`);
          await tx.unreference(`teacher-local-material:${upload.asset_id}`);
          await tx.query('DELETE FROM teacher_workspace_upload_parts WHERE asset_id=$1', [upload.asset_id]);
          await tx.query('DELETE FROM teacher_workspace_uploads WHERE asset_id=$1', [upload.asset_id]);
        }
        return { reconciled: inactiveUploads.length };
      });
    }
    const { rows: drafts } = await storage.read(`SELECT r.snapshot FROM teacher_workspace_drafts d
      JOIN teacher_workspace_draft_revisions r ON r.draft_id=d.draft_id AND r.revision=d.revision
      WHERE d.course_id=$1 AND d.author_id=$2 AND d.published_release_id IS NULL AND d.discarded_at IS NULL`,
    [courseId, identity.principalId]);
    const active = new Set<string>();
    for (const row of drafts) {
      const draft = teacherDraftSchema.parse(row.snapshot);
      for (const material of draft.fields.publicMaterials) {
        if (material.sourceLibraryItemId && material.sourceLibraryVersion)
          active.add(`${material.sourceLibraryItemId}:${material.sourceLibraryVersion}`);
      }
    }
    const { rows: selections } = await storage.read(`SELECT item_id,version
      FROM teacher_workspace_selections WHERE course_id=$1 AND author_id=$2`, [courseId, identity.principalId]);
    const stale = selections.filter(row => !active.has(`${row.item_id}:${row.version}`));
    if (!stale.length) return;
    await storage.request({ requestId: `teacher-selection-reconcile:${randomUUID()}`,
      fingerprint: digest({ courseId, authorId: identity.principalId, stale }) }, async tx => {
      for (const row of stale) {
        await tx.unreference(`teacher-selected-material:${courseId}:${identity.principalId}:${row.item_id}:${row.version}`);
        await tx.query(`DELETE FROM teacher_workspace_selections
          WHERE item_id=$1 AND version=$2 AND course_id=$3 AND author_id=$4`,
        [row.item_id, row.version, courseId, identity.principalId]);
      }
      return { reconciled: stale.length };
    });
  }

  async function readLegacyMaterial(identity: SpaceIdentity, courseId: string, draftId: string,
    file: z.infer<typeof teacherCourseFileSchema>) {
    const chunks: Buffer[] = [];
    for (let offset = 0; offset < file.byteLength;) {
      const part = teacherDraftMaterialPartSchema.parse(await deps.delegate(identity, courseId, {
        action: 'readDraftMaterial', draftId, assetId: file.assetId, offset,
      }));
      const bytes = Buffer.from(part.contentBase64, 'base64');
      if (bytes.toString('base64') !== part.contentBase64 || part.offset !== offset || !bytes.byteLength
        || offset + bytes.byteLength > file.byteLength) fail('corrupt');
      chunks.push(bytes);
      offset += bytes.byteLength;
    }
    const content = Buffer.concat(chunks);
    if (content.byteLength !== file.byteLength || contentSha256(content) !== file.sha256) fail('corrupt');
    return content;
  }

  function rewriteLegacyDraft(draft: z.infer<typeof teacherDraftSchema>, assets: ReadonlyMap<string, string>) {
    return teacherDraftSchema.parse({
      ...draft,
      fields: {
        ...draft.fields,
        publicMaterials: draft.fields.publicMaterials.map(material => {
          if (!isFileMaterial(material)) return material;
          const assetId = assets.get(material.assetId);
          if (!assetId) fail('corrupt');
          return { ...material, assetId };
        }),
      },
    });
  }

  async function importLegacyDraft(identity: SpaceIdentity, courseId: string, legacy: LegacyTeacherDraft) {
    const assets = new Map<string, string>();
    for (const file of legacy.files) {
      const content = await readLegacyMaterial(identity, courseId, legacy.draft.draftId, file);
      const staged = await stageContent(content, `teacher-library/${courseId}/${identity.principalId}/legacy/${legacy.draft.draftId}`);
      if (staged.sha256 !== file.sha256 || staged.byteLength !== file.byteLength) fail('corrupt');
      assets.set(file.assetId, staged.resourceId);
    }
    const revisions = legacy.revisions.map(revision => rewriteLegacyDraft(revision, assets));
    const current = rewriteLegacyDraft(legacy.draft, assets);
    const proposals = legacy.proposals.map(proposal => teacherDesignProposalSchema.parse({
      ...proposal, before: rewriteLegacyDraft({ ...legacy.draft, fields: proposal.before }, assets).fields,
    }));
    const requestId = operationId(`legacy-teacher-import:${identity.principalId}:${courseId}:${legacy.draft.draftId}`);
    await storage.request({ requestId,
      fingerprint: digest({ identity: identity.principalId, courseId, legacy, assets: [...assets] }) }, async tx => {
      await tx.query(`INSERT INTO teacher_workspace_drafts
        (draft_id,course_id,author_id,revision,task_id,base_release_id)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [current.draftId, courseId, identity.principalId, current.revision,
        current.taskId ?? null, current.baseReleaseId ?? null]);
      const { rows: [header] } = await tx.query(
        'SELECT course_id,author_id,revision FROM teacher_workspace_drafts WHERE draft_id=$1', [current.draftId]);
      if (!header || header.course_id !== courseId || header.author_id !== identity.principalId
        || Number(header.revision) !== current.revision) fail('identity-conflict');
      for (const revision of revisions) {
        await tx.query(`INSERT INTO teacher_workspace_draft_revisions(draft_id,revision,snapshot)
          VALUES($1,$2,$3)`, [revision.draftId, revision.revision, JSON.stringify(revision)]);
      }
      for (const proposal of proposals) {
        await tx.query(`INSERT INTO teacher_workspace_proposals(proposal_id,draft_id,content)
          VALUES($1,$2,$3)`, [proposal.proposalId, proposal.draftId, JSON.stringify(proposal)]);
      }
      for (const conflict of legacy.conflicts) {
        await tx.query(`INSERT INTO teacher_workspace_conflicts(conflict_id,draft_id,basis,decision)
          VALUES($1,$2,$3,$4)`, [conflict.conflictId, current.draftId,
          JSON.stringify(conflict.basis), conflict.decision]);
      }
      for (const [oldAssetId, assetId] of assets) {
        await tx.reference(`legacy-teacher-material:${current.draftId}:${oldAssetId}`, assetId);
      }
      return { imported: true };
    });
  }

  async function discardLegacyDraft(identity: SpaceIdentity, courseId: string, draftId: string) {
    await deps.delegate(identity, courseId, { action: 'discardDraft',
      requestId: operationId(`legacy-teacher-discard:${identity.principalId}:${courseId}:${draftId}`), draftId });
  }

  async function cleanupLegacyDrafts(identity: SpaceIdentity, courseId: string) {
    let legacy;
    try {
      legacy = legacyTeacherDraftListSchema.parse(await deps.delegate(identity, courseId, { action: 'legacyDrafts' }));
    } catch (reason) {
      if (reason instanceof StorageError && reason.code === 'forbidden') throw reason;
      return;
    }
    for (const entry of legacy.drafts) {
      if (entry.unowned || entry.pending) continue;
      try {
        if (!entry.safeToDiscard) await importLegacyDraft(identity, courseId, entry);
        await discardLegacyDraft(identity, courseId, entry.draft.draftId);
      } catch (reason) {
        if (reason instanceof StorageError && reason.code === 'forbidden') throw reason;
      }
    }
  }

  async function catalogCourse(identity: SpaceIdentity, courseId: string) {
    let catalog: { courses: Course[] };
    try {
      catalog = courseCatalogSchema.parse(await deps.catalog(identity));
    } catch (reason) {
      if (definitiveAccessError(reason)) {
        await clearCourseCache(identity, courseId);
        throw reason;
      }
      const cached = await cachedCourse(identity, courseId);
      if (cached) return cached;
      throw reason;
    }
    await cacheCatalog(identity, catalog);
    const course = catalog.courses.find(item => item.courseId === courseId);
    if (!course) {
      await clearCourseCache(identity, courseId);
      fail('forbidden');
    }
    return course!;
  }

  async function assertTarget(identity: SpaceIdentity, courseId: string, taskId: string | null | undefined) {
    if (!taskId) return null;
    const course = await catalogCourse(identity, courseId);
    const task = course!.tasks.find(item => item.taskId === taskId);
    if (task) return task;
    const draft = await readDraft(identity, courseId, taskId);
    return { taskId: draft.draftId, title: draft.fields.title, summary: draft.fields.summary, releases: [] };
  }

  async function catalogWithDrafts(identity: SpaceIdentity, courseId: string, course: Course) {
    const { rows } = await storage.read(`SELECT r.snapshot FROM teacher_workspace_drafts d
      JOIN teacher_workspace_draft_revisions r ON r.draft_id=d.draft_id AND r.revision=d.revision
      WHERE d.course_id=$1 AND d.author_id=$2 AND d.published_release_id IS NULL AND d.discarded_at IS NULL
      ORDER BY r.snapshot->>'updatedAt',d.draft_id`, [courseId, identity.principalId]);
    const tasks = new Map(course.tasks.map(task => [task.taskId, task]));
    for (const row of rows) {
      const draft = teacherDraftSchema.parse(row.snapshot);
      const taskId = draft.taskId ?? draft.draftId;
      if (tasks.has(taskId)) continue;
      tasks.set(taskId, { taskId, title: draft.fields.title.trim() || '未命名任务', summary: draft.fields.summary, releases: [] });
    }
    return { ...course, tasks: [...tasks.values()] };
  }

  function fieldsFromRelease(release: CourseRelease, summary?: string): TeacherDraftFields {
    const checklist = release.checklist ?? release.objectives.map((text, index) => ({
      itemId: operationId(`local-legacy-checklist:${release.releaseId}:${index}`), text,
    }));
    return {
      title: release.taskTitle,
      ...(release.components?.some(item => item.configuration.placement)
        ? { activityTools: releasedActivityTools(release.releaseId, release.components) } : {}),
      summary: release.taskContent ?? summary ?? '',
      requirements: release.requirements.slice(0, 17000),
      objectives: checklist.map(item => item.text),
      checklist,
      publicMaterials: release.materials.map(material => ({
        title: material.title, releaseId: release.releaseId, materialId: material.materialId,
      })),
      assessment: '',
      helpPolicy: release.helpPolicy,
    };
  }

  async function publishedSourceGroups(identity: SpaceIdentity, courseId: string, taskId: string, releaseId: string) {
    const { rows } = await storage.read(`SELECT r.snapshot
      FROM teacher_workspace_drafts d
      JOIN teacher_workspace_draft_revisions r ON r.draft_id=d.draft_id AND r.revision=d.revision
      WHERE d.course_id=$1 AND d.author_id=$2 AND d.task_id=$3 AND d.published_release_id IS NOT NULL
      ORDER BY (d.published_release_id=$4) DESC,r.snapshot->>'updatedAt' DESC,d.draft_id`,
    [courseId, identity.principalId, taskId, releaseId]);
    if (!rows.length) return new Map<string, { itemId: string; version: number; groupKey: string }>();
    const candidates = new Map<string, { itemId: string; version: number; groupKey: string }[]>();
    const seen = new Set<string>();
    for (const row of rows) {
      for (const material of teacherDraftSchema.parse(row.snapshot).fields.publicMaterials) {
        if (!material.sourceLibraryItemId || !material.sourceLibraryVersion) continue;
        let sha256: string, byteLength: number, mediaType: string;
        if (isFileMaterial(material)) {
          sha256 = material.sha256;
          byteLength = material.byteLength;
          mediaType = material.mediaType;
        } else if ('text' in material) {
          const bytes = Buffer.from(material.text);
          sha256 = contentSha256(bytes);
          byteLength = bytes.byteLength;
          mediaType = 'text/plain';
        } else if ('url' in material) {
          const bytes = Buffer.from(material.url);
          sha256 = contentSha256(bytes);
          byteLength = bytes.byteLength;
          mediaType = 'text/uri-list';
        } else continue;
        const groupKey = sourceGroupKey(material)!;
        const sourceIdentity = `${groupKey}:${material.title}`;
        if (seen.has(sourceIdentity)) continue;
        seen.add(sourceIdentity);
        const signature = JSON.stringify([material.title, mediaType, byteLength, sha256]);
        const queue = candidates.get(signature) ?? [];
        queue.push({ itemId: operationId(groupKey), version: material.sourceLibraryVersion, groupKey });
        candidates.set(signature, queue);
      }
    }
    const groups = new Map<string, { itemId: string; version: number; groupKey: string }>();
    const release = await readCachedRelease(identity, courseId, releaseId);
    for (const material of release.materials) {
      const signature = JSON.stringify([material.title, material.mediaType, material.byteLength, material.sha256]);
      const candidate = candidates.get(signature)?.shift();
      if (candidate) groups.set(material.materialId, candidate);
    }
    return groups;
  }

  async function manualRows(identity: SpaceIdentity, courseId: string, tx?: OwnedTransaction) {
    const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
    const { rows } = await query(`SELECT i.*,v.title,v.kind,v.media_type,v.byte_length,v.sha256,
      v.text_value,v.url_value,v.resource_id,v.created_at AS version_created_at
      FROM teacher_library_items i JOIN teacher_library_versions v
        ON v.item_id=i.item_id AND v.version=i.current_version
      WHERE i.course_id=$1 AND i.author_id=$2 AND i.removed_at IS NULL
      ORDER BY i.updated_at DESC,i.item_id`, [courseId, identity.principalId]);
    return rows.map(row => ({ ...row, created_at: row.version_created_at })) as ManualRow[];
  }

  function manualItem(identity: SpaceIdentity, courseId: string, row: ManualRow,
    taskTitle?: string): TeacherLibraryItem {
    const base = {
      itemId: rowId(row.item_id), courseId, taskId: row.target_task_id ? rowId(row.target_task_id) : null,
      ...(taskTitle ? { taskTitle } : {}), title: String(row.title), version: Number(row.current_version),
      taskIds: row.target_task_id ? [rowId(row.target_task_id)] : [],
      ...(taskTitle ? { taskTitles: [taskTitle] } : { taskTitles: [] }),
      kind: row.kind, mediaType: String(row.media_type), byteLength: Number(row.byte_length),
      ...(row.sha256 ? { sha256: String(row.sha256) } : {}),
      ...(row.text_value ? { text: String(row.text_value) } : {}),
      ...(row.url_value ? { url: String(row.url_value) } : {}),
      source: 'manual' as const, editable: true,
      groupKey: manualGroupKey({ itemId: rowId(row.item_id), version: Number(row.current_version) }),
      createdAt: iso(row.version_created_at), updatedAt: iso(row.updated_at),
    };
    void identity;
    return itemFromFile(base);
  }

  async function projectTaskMaterials(identity: SpaceIdentity, courseId: string, course: Course) {
    const items: TeacherLibraryItem[] = [];
    const tasks: TeacherLibraryList['tasks'] = [];
    for (const task of course.tasks) {
      let pending = false;
      let error: TeacherLibraryList['tasks'][number]['error'];
      const draft = await currentDraft(identity, courseId, task.taskId);
      pending = !!draft;
      if (draft) {
        for (const [index, material] of draft.fields.publicMaterials.entries()) {
          const groupKey = draftGroupKey(task.taskId, material, index);
          const common = { itemId: draftItemId(draft.draftId, task.taskId, material, index),
            courseId, taskId: task.taskId, taskTitle: task.title,
            version: material.sourceLibraryVersion ?? (sourceGroupKey(material) ? 1 : draft.revision),
            title: material.title, source: 'draft' as const, editable: false,
            createdAt: draft.updatedAt, updatedAt: draft.updatedAt, sourceTaskId: task.taskId,
            taskIds: [task.taskId], taskTitles: [task.title], groupKey };
          if (isFileMaterial(material)) items.push(itemFromFile({ ...common, kind: 'file', mediaType: material.mediaType,
            byteLength: material.byteLength, sha256: material.sha256, sourceMaterialId: material.assetId }));
          else if ('text' in material) items.push(itemFromFile({ ...common, kind: 'text', mediaType: 'text/plain',
            byteLength: Buffer.byteLength(material.text), text: material.text }));
          else if ('url' in material) items.push(itemFromFile({ ...common, kind: 'link', mediaType: 'text/uri-list',
            byteLength: Buffer.byteLength(material.url), url: material.url }));
          else if ('releaseId' in material) {
            try {
              const fixed = await readCachedRelease(identity, courseId, material.releaseId);
              const source = fixed.materials.find(value => value.materialId === material.materialId);
              if (!source) throw new StorageError('missing');
              const sourceGroup = (await publishedSourceGroups(identity, courseId, task.taskId, fixed.releaseId))
                .get(source.materialId);
              const kind = source.mediaType === 'text/uri-list' ? 'link'
                : source.mediaType.startsWith('text/') ? 'text' : 'file';
              items.push(itemFromFile({ ...common,
                ...(sourceGroup ? { itemId: sourceGroup.itemId, version: sourceGroup.version,
                  groupKey: sourceGroup.groupKey } : {}),
                kind, mediaType: source.mediaType,
                byteLength: source.byteLength, sha256: source.sha256, sourceReleaseId: fixed.releaseId,
                sourceMaterialId: source.materialId }));
            } catch (reason) {
              error = reason instanceof StorageError
                && ['forbidden', 'missing', 'unavailable', 'corrupt'].includes(reason.code)
                ? reason.code as typeof error : 'unavailable';
            }
          }
        }
      } else {
        const release = task.releases[0];
        if (release) {
          try {
            const fixed = await readCachedRelease(identity, courseId, release.releaseId);
            const sourceGroups = await publishedSourceGroups(identity, courseId, task.taskId, fixed.releaseId);
            for (const material of fixed.materials) {
              const sourceGroup = sourceGroups.get(material.materialId);
              const kind = material.mediaType === 'text/uri-list' ? 'link'
                : material.mediaType.startsWith('text/') ? 'text' : 'file';
              items.push(itemFromFile({
                itemId: sourceGroup?.itemId ?? operationId(`library:release:${fixed.releaseId}:${material.materialId}`),
                courseId, taskId: task.taskId, taskTitle: task.title,
                version: sourceGroup?.version ?? 1, title: material.title,
                kind, mediaType: material.mediaType, byteLength: material.byteLength, sha256: material.sha256,
                source: 'release', editable: false,
                groupKey: sourceGroup?.groupKey ?? `release:${fixed.releaseId}:${material.materialId}`,
                taskIds: [task.taskId], taskTitles: [task.title],
                sourceTaskId: task.taskId, sourceReleaseId: fixed.releaseId, sourceMaterialId: material.materialId,
                createdAt: fixed.publishedAt, updatedAt: fixed.publishedAt,
              }));
            }
          } catch (reason) {
            error = reason instanceof StorageError
              && ['forbidden', 'missing', 'unavailable', 'corrupt'].includes(reason.code)
              ? reason.code as typeof error : 'unavailable';
          }
        }
      }
      tasks.push({ taskId: task.taskId, title: task.title, hasDraft: pending, pending, ...(error ? { error } : {}) });
    }
    return { items: consolidateProjected(items), tasks };
  }

  async function listLibrary(identity: SpaceIdentity, courseId: string): Promise<TeacherLibraryList> {
    const course = await catalogWithDrafts(identity, courseId, await catalogCourse(identity, courseId));
    const manual = await manualRows(identity, courseId);
    const titles = new Map(course!.tasks.map(task => [task.taskId, task.title]));
    const projected = await projectTaskMaterials(identity, courseId, course!);
    return teacherLibraryListSchema.parse({
      items: consolidateProjected([...manual.map(row => manualItem(identity, courseId, row,
        row.target_task_id ? titles.get(rowId(row.target_task_id)) : undefined)), ...projected.items]),
      tasks: projected.tasks,
    });
  }

  async function itemById(identity: SpaceIdentity, courseId: string, itemId: string, version?: number) {
    const list = await listLibrary(identity, courseId);
    return list.items.find(item => item.itemId === itemId && (version === undefined || item.version === version)) ?? null;
  }

  async function readReleaseBytes(identity: SpaceIdentity, courseId: string, releaseId: string, materialId: string,
    expected: { byteLength: number; sha256?: string | undefined }) {
    const cached = await cachedReleaseMaterial(identity, courseId, releaseId, materialId, expected);
    if (cached) return cached;
    let fixed: Uint8Array;
    if (expected.byteLength <= 16 * 1024 * 1024) {
      const content = await deps.readReleaseMaterial(identity, courseId, releaseId, materialId);
      const bytes = Buffer.from(content.contentBase64, 'base64');
      if (bytes.byteLength !== expected.byteLength || (expected.sha256 && contentSha256(bytes) !== expected.sha256)) fail('corrupt');
      fixed = bytes;
    } else {
      const chunks: Buffer[] = [];
      let offset = 0;
      while (offset < expected.byteLength) {
        const part = await deps.readReleaseMaterialPart(identity, courseId, releaseId, materialId, offset);
        if (part.offset !== offset) fail('corrupt');
        const bytes = Buffer.from(part.contentBase64, 'base64');
        if (!bytes.byteLength || bytes.byteLength > teacherMaterialChunkBytes) fail('corrupt');
        chunks.push(bytes);
        offset += bytes.byteLength;
      }
      fixed = Buffer.concat(chunks);
      if (fixed.byteLength !== expected.byteLength || (expected.sha256 && contentSha256(fixed) !== expected.sha256)) fail('corrupt');
    }
    const sha256 = expected.sha256 ?? contentSha256(fixed);
    return cacheReleaseMaterial(identity, courseId, releaseId, materialId, fixed, {
      byteLength: fixed.byteLength,
      sha256,
    });
  }

  async function libraryOriginal(identity: SpaceIdentity, courseId: string, itemId: string, version?: number) {
    const item = await itemById(identity, courseId, itemId, version);
    if (!item) fail('missing');
    const selectedItem = item!;
    let bytes: Uint8Array;
    let resourceId: string | undefined;
    if (selectedItem.source === 'manual') {
      if (selectedItem.kind === 'file') {
        const { rows: [row] } = await storage.read(`SELECT resource_id FROM teacher_library_versions
          WHERE item_id=$1 AND version=$2`, [selectedItem.itemId, selectedItem.version]);
        if (!row?.resource_id) fail('corrupt');
        resourceId = rowId(row!.resource_id);
        bytes = await readLocalResource(resourceId);
      } else bytes = Buffer.from(selectedItem.kind === 'text' ? selectedItem.text! : selectedItem.url!);
    } else if (selectedItem.source === 'release') {
      bytes = await readReleaseBytes(identity, courseId, selectedItem.sourceReleaseId!, selectedItem.sourceMaterialId!,
        selectedItem);
      resourceId = contentResourceId(selectedItem.sha256 ?? contentSha256(bytes), bytes.byteLength);
    } else {
      const draft = await currentDraft(identity, courseId, selectedItem.taskId!);
      if (!draft) fail('missing');
      const fixedDraft = draft!;
      let index = fixedDraft.fields.publicMaterials.findIndex((material, materialIndex) =>
        draftItemId(fixedDraft.draftId, selectedItem.taskId!, material, materialIndex) === selectedItem.itemId);
      if (index < 0) {
        const grouped = new Map<string, Awaited<ReturnType<typeof publishedSourceGroups>>>();
        for (const [materialIndex, material] of fixedDraft.fields.publicMaterials.entries()) {
          if (!('releaseId' in material)) continue;
          let groups = grouped.get(material.releaseId);
          if (!groups) {
            groups = await publishedSourceGroups(identity, courseId, selectedItem.taskId!, material.releaseId);
            grouped.set(material.releaseId, groups);
          }
          if (groups.get(material.materialId)?.itemId === selectedItem.itemId) {
            index = materialIndex;
            break;
          }
        }
      }
      const selected = fixedDraft.fields.publicMaterials[index];
      if (!selected) fail('missing');
      if (isFileMaterial(selected!)) {
        resourceId = selected!.assetId;
        bytes = await readLocalResource(resourceId);
        if (bytes.byteLength !== selected!.byteLength || contentSha256(bytes) !== selected!.sha256) fail('corrupt');
      }
      else if ('releaseId' in selected!) {
        bytes = await readReleaseBytes(identity, courseId, selected!.releaseId, selected!.materialId, selectedItem);
        resourceId = contentResourceId(selectedItem.sha256 ?? contentSha256(bytes), bytes.byteLength);
      } else bytes = Buffer.from(materialText(selected!));
      if (bytes.byteLength !== selectedItem.byteLength) fail('corrupt');
      if (selectedItem.sha256 && contentSha256(bytes) !== selectedItem.sha256) fail('corrupt');
    }
    return { selectedItem, bytes, resourceId };
  }

  async function readLibrary(identity: SpaceIdentity, courseId: string, read: Extract<TeacherLibraryCommand, { action: 'read' }>) {
    const { selectedItem, bytes } = await libraryOriginal(identity, courseId, read.itemId, read.version);
    const offset = read.offset ?? 0;
    if (offset > bytes.byteLength) fail('invalid');
    const content = bytes.subarray(offset, offset + teacherMaterialChunkBytes);
    return teacherLibraryContentSchema.parse({ itemId: selectedItem.itemId, version: selectedItem.version, title: selectedItem.title,
      mediaType: selectedItem.mediaType, offset, nextOffset: offset + content.byteLength < bytes.byteLength
        ? offset + content.byteLength : null, byteLength: bytes.byteLength,
      contentBase64: Buffer.from(content).toString('base64') });
  }

  async function exposeLibraryFile(identity: SpaceIdentity, courseId: string, itemId: string, version: number) {
    if (!storage.exposeResource) throw new StorageError('unavailable');
    await authorizeCourse(identity, courseId);
    const read = teacherLibraryCommandSchema.parse({ action: 'read', itemId, version });
    if (read.action !== 'read') return fail('invalid');
    const { selectedItem, bytes, resourceId } = await libraryOriginal(identity, courseId, read.itemId, read.version);
    if (!resourceId) return fail('invalid');
    if (bytes.byteLength !== selectedItem.byteLength || selectedItem.sha256 !== contentSha256(bytes)) return fail('corrupt');
    return exposeTeacherOriginal(identity, resourceId, selectedItem.title);
  }

  async function updateTaskTitleIfNeeded(identity: SpaceIdentity, courseId: string, taskId: string | null | undefined) {
    await assertTarget(identity, courseId, taskId);
  }

  async function duplicateFor(identity: SpaceIdentity, courseId: string, targetTaskId: string | null | undefined,
    value: { kind: 'file' | 'text' | 'link'; sha256?: string; text?: string; url?: string },
    exceptItemId?: string) {
    const rows = await manualRows(identity, courseId);
    const found = rows.find(row => rowId(row.item_id) !== exceptItemId
      && (row.target_task_id ?? null) === (targetTaskId ?? null) && row.kind === value.kind
      && (value.kind === 'file' ? row.sha256 === value.sha256 : (row.text_value ?? row.url_value) === (value.text ?? value.url)));
    return found ? manualItem(identity, courseId, found) : null;
  }

  async function allocateManualTitle(tx: OwnedTransaction, identity: SpaceIdentity, courseId: string,
    targetTaskId: string | null, title: string, exceptItemId?: string) {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',
      [`teacher-library-title:${courseId}:${identity.principalId}:${targetTaskId ?? 'general'}`]);
    const { rows } = await tx.query(`SELECT i.item_id,v.title FROM teacher_library_items i
      JOIN teacher_library_versions v ON v.item_id=i.item_id AND v.version=i.current_version
      WHERE i.course_id=$1 AND i.author_id=$2 AND i.removed_at IS NULL
        AND (i.target_task_id=$3 OR $3::uuid IS NULL)`,
    [courseId, identity.principalId, targetTaskId]);
    return automaticTitle(title, rows.filter(row => rowId(row.item_id) !== exceptItemId).map(row => String(row.title)));
  }

  async function insertVersion(identity: SpaceIdentity, courseId: string, itemId: string | null,
    version: number, targetTaskId: string | null, input: {
      title: string; kind: 'file' | 'text' | 'link'; mediaType: string; byteLength: number;
      sha256?: string; text?: string; url?: string; resourceId?: string;
      requestedTitle?: string; exceptTitleItemId?: string;
    }, tx: OwnedTransaction) {
    const title = input.requestedTitle === undefined ? input.title
      : await allocateManualTitle(tx, identity, courseId, targetTaskId, input.requestedTitle, input.exceptTitleItemId);
    const finalId = itemId ?? operationId(`teacher-library-item:${courseId}:${identity.principalId}:${version}:${title}:${input.sha256 ?? input.text ?? input.url}`);
    if (!itemId) await tx.query(`INSERT INTO teacher_library_items
      (item_id,course_id,author_id,target_task_id,current_version) VALUES($1,$2,$3,$4,$5)`,
    [finalId, courseId, identity.principalId, targetTaskId, version]);
    await tx.query(`INSERT INTO teacher_library_versions
      (item_id,version,title,kind,media_type,byte_length,sha256,text_value,url_value,resource_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [finalId, version, title, input.kind, input.mediaType, input.byteLength,
      input.sha256 ?? null, input.text ?? null, input.url ?? null, input.resourceId ?? null]);
    const { rows: priorVersions } = await tx.query(
      'SELECT version,resource_id FROM teacher_library_versions WHERE item_id=$1 AND version<$2 ORDER BY version',
      [finalId, version]);
    for (const prior of priorVersions) {
      await tx.unreference(`teacher-library-item:${finalId}:${prior.version}`);
      await tx.query('DELETE FROM teacher_library_versions WHERE item_id=$1 AND version=$2', [finalId, prior.version]);
    }
    await tx.query(`UPDATE teacher_library_items SET target_task_id=$2,current_version=$3,updated_at=clock_timestamp()
      WHERE item_id=$1`, [finalId, targetTaskId, version]);
    if (input.resourceId) await tx.reference(`teacher-library-item:${finalId}:${version}`, input.resourceId);
    const rows = await manualRows(identity, courseId, tx);
    const row = rows.find(value => rowId(value.item_id) === finalId);
    if (!row) fail('corrupt');
    return manualItem(identity, courseId, row!);
  }

  async function addNonFile(identity: SpaceIdentity, courseId: string, input: Extract<
    TeacherLibraryCommand, { action: 'addText' | 'addLink' }>) {
    const operation = { requestId: requestKey(input.requestId),
      fingerprint: digest({ identity: identity.principalId, courseId, input }) };
    const previous = await storage.receipt(operation.requestId, operation.fingerprint);
    if (previous) return teacherLibraryMutationSchema.parse({ item: previous.result, duplicate: null });
    const targetTaskId = input.targetTaskId ?? null;
    await updateTaskTitleIfNeeded(identity, courseId, targetTaskId);
    const kind = input.action === 'addText' ? 'text' : 'link';
    const text = input.action === 'addText' ? input.text : input.url;
    const duplicate = await duplicateFor(identity, courseId, targetTaskId, { kind, ...(kind === 'text' ? { text } : { url: text }) });
    if (duplicate && !input.confirmDuplicate) return teacherLibraryMutationSchema.parse({ item: null, duplicate: { item: duplicate } });
    const mediaType = kind === 'text' ? 'text/plain' : 'text/uri-list';
    const value = { title: input.title, requestedTitle: input.title, kind, mediaType, byteLength: Buffer.byteLength(text),
      ...(kind === 'text' ? { text } : { url: text }) };
    const receipt = await storage.request(operation, tx =>
      insertVersion(identity, courseId, null, 1, targetTaskId, value as never, tx));
    return teacherLibraryMutationSchema.parse({ item: receipt.result, duplicate: null });
  }

  async function libraryUpload(identity: SpaceIdentity, courseId: string, input: Extract<
    TeacherLibraryCommand, { action: 'uploadChunk' }>) {
    const targetTaskId = input.targetTaskId ?? null;
    const uploadId = operationId(`teacher-library-upload:${courseId}:${identity.principalId}:${input.uploadId}`);
    const requestId = operationId(`teacher-library-upload-request:${uploadId}:${input.requestId}`);
    const fingerprint = digest({ courseId, identity: identity.principalId, input });
    const previous = await storage.receipt(requestId, fingerprint);
    if (previous) return teacherLibraryUploadReplySchema.parse(previous.result);
    await updateTaskTitleIfNeeded(identity, courseId, targetTaskId);
    const bytes = Buffer.from(input.contentBase64, 'base64');
    if (bytes.toString('base64') !== input.contentBase64 || bytes.byteLength > teacherMaterialChunkBytes
      || !Number.isSafeInteger(input.offset + bytes.byteLength)
      || input.offset + bytes.byteLength > teacherMaterialFileLimit
      || (input.complete && input.offset === 0 && !bytes.length)) fail('invalid');
    await storage.request({ requestId: operationId(`teacher-library-upload-state:${uploadId}`),
      fingerprint: digest({ courseId, authorId: identity.principalId, uploadId, itemId: input.itemId ?? null,
        targetTaskId, title: input.title, mediaType: input.mediaType }) },
      tx => tx.query(`INSERT INTO teacher_library_uploads
        (upload_id,item_id,course_id,author_id,target_task_id,title,media_type)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [uploadId, input.itemId ?? null, courseId, identity.principalId, targetTaskId, input.title, input.mediaType])
        .then(() => ({ created: true })));
    const { rows: [state] } = await storage.read(`SELECT * FROM teacher_library_uploads
      WHERE upload_id=$1 AND course_id=$2 AND author_id=$3`, [uploadId, courseId, identity.principalId]);
    if (!state || state.title !== input.title || state.media_type !== input.mediaType
      || (state.target_task_id ? rowId(state.target_task_id) : null) !== targetTaskId
      || (state.item_id ? rowId(state.item_id) : undefined) !== input.itemId) fail('conflict');
    if (state!.complete) fail('conflict');
    if (Number(state!.byte_length) !== input.offset) fail('conflict');
    if (!bytes.length && !input.complete) fail('invalid');
    const scope = `teacher-library/${courseId}/${identity.principalId}`;
    if (bytes.length) {
      const part = await stageContent(bytes, scope + '/part');
      await storage.request({ requestId: operationId(`teacher-library-part:${uploadId}:${input.offset}:${input.requestId}`),
        fingerprint: digest([uploadId, input.offset, part.sha256]) }, async tx => {
        await tx.query(`INSERT INTO teacher_library_upload_parts(upload_id,part_offset,resource_id) VALUES($1,$2,$3)`,
          [uploadId, input.offset, part.resourceId]);
        await tx.reference(`teacher-library-part:${uploadId}:${input.offset}`, part.resourceId);
        return { offset: input.offset + bytes.byteLength };
      });
    }
    const offset = input.offset + bytes.byteLength;
    if (!input.complete) {
      await storage.request({ requestId: requestId, fingerprint }, tx => tx.query(
        'UPDATE teacher_library_uploads SET byte_length=$2,updated_at=clock_timestamp() WHERE upload_id=$1',
        [uploadId, offset]).then(() => ({ offset })));
      return teacherLibraryUploadReplySchema.parse({ offset });
    }
    if (!offset) fail('invalid');
    const { rows: parts } = await storage.read(`SELECT part_offset,resource_id FROM teacher_library_upload_parts
      WHERE upload_id=$1 ORDER BY part_offset`, [uploadId]);
    const chunks: Buffer[] = [];
    for (const part of parts) chunks.push(Buffer.from(await readLocalResource(rowId(part.resource_id))));
    const content = Buffer.concat(chunks);
    if (content.byteLength !== offset) fail('corrupt');
    const full = await stageContent(content, scope + '/content');
    const existingRows = await manualRows(identity, courseId);
    const existing = input.itemId ? existingRows.find(row => rowId(row.item_id) === input.itemId) : undefined;
    if (input.itemId && (!existing || existing.current_version !== input.version)) fail('conflict');
    const duplicate = await duplicateFor(identity, courseId, targetTaskId,
      { kind: 'file', sha256: full.sha256 }, input.itemId);
    if (duplicate && !input.confirmDuplicate) {
      const reply = { offset, duplicate: { item: duplicate } };
      const receipt = await storage.request({ requestId, fingerprint }, async tx => {
        const { rows: completedParts } = await tx.query(
          'SELECT part_offset FROM teacher_library_upload_parts WHERE upload_id=$1', [uploadId]);
        for (const part of completedParts) {
          await tx.unreference(`teacher-library-part:${uploadId}:${part.part_offset}`);
        }
        await tx.query('DELETE FROM teacher_library_upload_parts WHERE upload_id=$1', [uploadId]);
        await tx.query('DELETE FROM teacher_library_uploads WHERE upload_id=$1', [uploadId]);
        return reply;
      });
      return teacherLibraryUploadReplySchema.parse(receipt.result);
    }
    const version = input.itemId ? input.version! + 1 : 1;
    const result = await storage.request({ requestId, fingerprint }, async tx => {
      const item = await insertVersion(identity, courseId,
        input.itemId ?? null, version, targetTaskId, { title: input.title, requestedTitle: input.title,
          ...(input.itemId ? { exceptTitleItemId: input.itemId } : {}), kind: 'file', mediaType: input.mediaType,
          byteLength: offset, sha256: full.sha256, resourceId: full.resourceId }, tx);
      for (const part of parts) {
        await tx.unreference(`teacher-library-part:${uploadId}:${part.part_offset}`);
      }
      await tx.query(`UPDATE teacher_library_uploads
        SET byte_length=$2,complete=true,updated_at=clock_timestamp() WHERE upload_id=$1`, [uploadId, offset]);
      await tx.query('DELETE FROM teacher_library_upload_parts WHERE upload_id=$1', [uploadId]);
      return { offset, item, duplicate: null };
    });
    return teacherLibraryUploadReplySchema.parse(result.result);
  }

  async function updateLibraryItem(identity: SpaceIdentity, courseId: string, input: Extract<
    TeacherLibraryCommand, { action: 'update' | 'delete' }>) {
    const operation = { requestId: requestKey(input.requestId),
      fingerprint: digest({ identity: identity.principalId, courseId, input }) };
    const previous = await storage.receipt(operation.requestId, operation.fingerprint);
    if (previous) return teacherLibraryMutationSchema.parse(input.action === 'delete'
      ? previous.result : { item: previous.result, duplicate: null });
    const rows = await manualRows(identity, courseId);
    const row = rows.find(item => rowId(item.item_id) === input.itemId);
    if (!row || Number(row.current_version) !== input.version) fail('conflict');
    const fixed = row!;
    if (input.action === 'delete') {
      const receipt = await storage.request(operation, async tx => {
        const { rows: versions } = await tx.query(
          'SELECT version FROM teacher_library_versions WHERE item_id=$1 ORDER BY version', [input.itemId]);
        await tx.query('UPDATE teacher_library_items SET removed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE item_id=$1',
          [input.itemId]);
        for (const version of versions) {
          await tx.unreference(`teacher-library-item:${input.itemId}:${version.version}`);
        }
        return { item: null, duplicate: null };
      });
      return teacherLibraryMutationSchema.parse(receipt.result);
    }
    const targetTaskId = input.targetTaskId !== undefined ? input.targetTaskId
      : fixed.target_task_id ? rowId(fixed.target_task_id) : null;
    await updateTaskTitleIfNeeded(identity, courseId, targetTaskId);
    if (fixed.kind === 'text' && input.url !== undefined) fail('invalid');
    if (fixed.kind === 'link' && input.text !== undefined) fail('invalid');
    if (fixed.kind === 'file' && (input.text !== undefined || input.url !== undefined)) fail('invalid');
    const content = fixed.kind === 'text' ? input.text ?? String(fixed.text_value)
      : fixed.kind === 'link' ? input.url ?? String(fixed.url_value) : undefined;
    const replacement = {
      title: input.title ?? String(fixed.title), kind: fixed.kind, mediaType: String(fixed.media_type),
      requestedTitle: input.title ?? String(fixed.title), exceptTitleItemId: input.itemId,
      byteLength: content === undefined ? Number(fixed.byte_length) : Buffer.byteLength(content),
      ...(fixed.sha256 ? { sha256: String(fixed.sha256) } : {}),
      ...(fixed.kind === 'text' && content !== undefined ? { text: content } : {}),
      ...(fixed.kind === 'link' && content !== undefined ? { url: content } : {}),
      ...(fixed.resource_id ? { resourceId: String(fixed.resource_id) } : {}),
    };
    const receipt = await storage.request(operation, tx =>
      insertVersion(identity, courseId, input.itemId, input.version + 1, targetTaskId, replacement, tx));
    return teacherLibraryMutationSchema.parse({ item: receipt.result, duplicate: null });
  }

  async function selectLibraryItem(identity: SpaceIdentity, courseId: string, input: Extract<
    TeacherLibraryCommand, { action: 'select' | 'selectForNewDraft' }>): Promise<TeacherLibrarySelection> {
    const operation = { requestId: requestKey(input.requestId),
      fingerprint: digest({ identity: identity.principalId, courseId, input }) };
    const previous = await storage.receipt(operation.requestId, operation.fingerprint);
    if (previous) return teacherLibrarySelectionSchema.parse(previous.result);
    const targetTaskId = input.action === 'select' ? input.targetTaskId : undefined;
    if (targetTaskId) await assertTarget(identity, courseId, targetTaskId);
    const item = await itemById(identity, courseId, input.itemId, input.version);
    if (!item) fail('missing');
    const fixed = item!;
    const draft = targetTaskId ? await currentDraft(identity, courseId, targetTaskId) : null;
    if (draft?.fields.publicMaterials.some(material =>
      material.sourceLibraryItemId === fixed.itemId && material.sourceLibraryVersion === fixed.version))
      fail('conflict');
    const course = await catalogCourse(identity, courseId);
    const task = course!.tasks.find(item => item.taskId === targetTaskId);
    const currentReleaseId = task?.releases[0]?.releaseId;
    if (currentReleaseId && targetTaskId) {
      const selected = await publishedSourceGroups(identity, courseId, targetTaskId, currentReleaseId);
      if (!draft && [...selected.values()].some(source => source.groupKey === fixed.groupKey)) fail('conflict');
      if (draft) {
        for (const material of draft.fields.publicMaterials) {
          if ('releaseId' in material && material.releaseId === currentReleaseId
            && selected.get(material.materialId)?.groupKey === fixed.groupKey) fail('conflict');
        }
      }
    }
    if (fixed.kind === 'text') {
      const content = await readLibrary(identity, courseId, { action: 'read', itemId: fixed.itemId, version: fixed.version });
      return teacherLibrarySelectionSchema.parse({ itemId: fixed.itemId, version: fixed.version,
        material: { title: fixed.title, text: Buffer.from(content.contentBase64, 'base64').toString('utf8'),
          sourceLibraryItemId: fixed.itemId, sourceLibraryVersion: fixed.version } });
    }
    if (fixed.kind === 'link') {
      const content = await readLibrary(identity, courseId, { action: 'read', itemId: fixed.itemId, version: fixed.version });
      return teacherLibrarySelectionSchema.parse({ itemId: fixed.itemId, version: fixed.version,
        material: { title: fixed.title, url: Buffer.from(content.contentBase64, 'base64').toString('utf8'),
          sourceLibraryItemId: fixed.itemId, sourceLibraryVersion: fixed.version } });
    }
    let content!: Uint8Array;
    let sha256 = fixed.sha256!;
    let byteLength = fixed.byteLength;
    if (fixed.source === 'release') {
      content = await readReleaseBytes(identity, courseId, fixed.sourceReleaseId!, fixed.sourceMaterialId!, fixed);
    } else if (fixed.source === 'manual') {
      const { rows: [version] } = await storage.read(`SELECT resource_id FROM teacher_library_versions
        WHERE item_id=$1 AND version=$2`, [fixed.itemId, fixed.version]);
      if (!version?.resource_id) fail('corrupt');
      content = await readLocalResource(rowId(version!.resource_id));
    } else {
      const sourceDraft = await currentDraft(identity, courseId, fixed.taskId!);
      if (!sourceDraft) fail('missing');
      const found = sourceDraft!.fields.publicMaterials.find(material => isFileMaterial(material)
        && material.assetId === fixed.sourceMaterialId);
      if (!found || !isFileMaterial(found)) fail('corrupt');
      else content = await readLocalResource(found.assetId);
    }
    if (content.byteLength !== byteLength || contentSha256(content) !== sha256) fail('corrupt');
    const staged = await stageContent(content, `teacher-library/${courseId}/${identity.principalId}/selected/${fixed.itemId}`);
    sha256 = staged.sha256;
    byteLength = staged.byteLength;
    const receipt = await storage.request(operation, async tx => {
      await tx.query(`INSERT INTO teacher_workspace_selections
        (item_id,version,course_id,author_id,resource_id,sha256,byte_length) VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(item_id,version,course_id,author_id) DO UPDATE SET resource_id=EXCLUDED.resource_id,
          sha256=EXCLUDED.sha256,byte_length=EXCLUDED.byte_length,selected_at=clock_timestamp()`,
      [fixed.itemId, fixed.version, courseId, identity.principalId, staged.resourceId, staged.sha256, staged.byteLength]);
      await tx.reference(`teacher-selected-material:${courseId}:${identity.principalId}:${fixed.itemId}:${fixed.version}`,
        staged.resourceId);
      return teacherLibrarySelectionSchema.parse({ itemId: fixed.itemId, version: fixed.version,
        material: teacherDraftFileSchema.parse({ title: fixed.title, assetId: staged.resourceId,
          mediaType: fixed.mediaType, byteLength: staged.byteLength, sha256: staged.sha256,
          sourceLibraryItemId: fixed.itemId, sourceLibraryVersion: fixed.version }) });
    });
    return teacherLibrarySelectionSchema.parse(receipt.result);
  }

  async function cleanupAbandonedLibraryUploads(identity: SpaceIdentity, courseId: string) {
    const { rows } = await storage.read(`SELECT upload_id FROM teacher_library_uploads
      WHERE course_id=$1 AND author_id=$2 AND complete=false
        AND updated_at<clock_timestamp()-interval '7 days'`,
    [courseId, identity.principalId]);
    if (!rows.length) return;
    await storage.request({ requestId: `teacher-library-upload-cleanup:${randomUUID()}`,
      fingerprint: digest({ courseId, authorId: identity.principalId,
        uploads: rows.map(row => rowId(row.upload_id)) }) }, async tx => {
      for (const row of rows) {
        const uploadId = rowId(row.upload_id);
        const current = await tx.query(`SELECT 1 FROM teacher_library_uploads
          WHERE upload_id=$1 AND complete=false AND updated_at<clock_timestamp()-interval '7 days'
          FOR UPDATE`, [uploadId]);
        if (!current.rowCount) continue;
        const { rows: parts } = await tx.query(
          'SELECT part_offset FROM teacher_library_upload_parts WHERE upload_id=$1', [uploadId]);
        for (const part of parts) await tx.unreference(`teacher-library-part:${uploadId}:${part.part_offset}`);
        await tx.query('DELETE FROM teacher_library_upload_parts WHERE upload_id=$1', [uploadId]);
        await tx.query('DELETE FROM teacher_library_uploads WHERE upload_id=$1 AND complete=false', [uploadId]);
      }
      return { cleaned: rows.length };
    });
  }

  async function library(identity: SpaceIdentity, courseId: string, value: unknown) {
    await authorizeCourse(identity, courseId);
    const input = teacherLibraryCommandSchema.parse(value);
    if (input.action === 'list') {
      await cleanupLegacyDrafts(identity, courseId);
      await cleanupAbandonedLibraryUploads(identity, courseId);
      return listLibrary(identity, courseId);
    }
    if (input.action === 'read') return readLibrary(identity, courseId, input);
    if (input.action === 'addText' || input.action === 'addLink') return addNonFile(identity, courseId, input);
    if (input.action === 'uploadChunk') return libraryUpload(identity, courseId, input);
    if (input.action === 'update' || input.action === 'delete') return updateLibraryItem(identity, courseId, input);
    return selectLibraryItem(identity, courseId, input);
  }

  async function localDraftUpload(identity: SpaceIdentity, courseId: string, input: Extract<
    TeacherDesignCommand, { action: 'uploadChunk' }>) {
    const assetId = operationId(`teacher-local-upload:${input.draftId}:${input.uploadId}`);
    const requestId = operationId(`teacher-local-upload-request:${assetId}:${input.requestId}`);
    const fingerprint = digest({ courseId, identity: identity.principalId, input });
    const previous = await storage.receipt(requestId, fingerprint);
    if (previous) return previous.result;
    const draft = await readDraft(identity, courseId, input.draftId);
    const bytes = Buffer.from(input.contentBase64, 'base64');
    if (bytes.toString('base64') !== input.contentBase64 || bytes.byteLength > teacherMaterialChunkBytes
      || (!input.complete && !bytes.byteLength) || !Number.isSafeInteger(input.offset + bytes.byteLength)
      || input.offset + bytes.byteLength > teacherMaterialFileLimit
      || (input.complete && input.offset === 0 && !bytes.length)) fail('invalid');
    await storage.request({ requestId: operationId(`teacher-local-upload-state:${assetId}`),
      fingerprint: digest({ courseId, authorId: identity.principalId, draftId: draft.draftId,
        assetId, title: input.title, mediaType: input.mediaType }) }, tx =>
      tx.query(`INSERT INTO teacher_workspace_uploads(asset_id,draft_id,author_id,title,media_type)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [assetId, draft.draftId, identity.principalId, input.title, input.mediaType]).then(() => ({ created: true })));
    const { rows: [state] } = await storage.read(`SELECT * FROM teacher_workspace_uploads
      WHERE asset_id=$1 AND draft_id=$2 AND author_id=$3`, [assetId, draft.draftId, identity.principalId]);
    if (!state || state.title !== input.title || state.media_type !== input.mediaType
      || state.sha256 || Number(state.byte_length) !== input.offset) fail('conflict');
    const scope = `teacher-draft-local/${courseId}/${identity.principalId}/${draft.draftId}`;
    if (bytes.byteLength) {
      const part = await stageContent(bytes, scope + '/part');
      await storage.request({ requestId: operationId(`teacher-local-part:${assetId}:${input.offset}:${input.requestId}`),
        fingerprint: digest([assetId, input.offset, part.sha256]) }, async tx => {
        await tx.query(`INSERT INTO teacher_workspace_upload_parts(asset_id,part_offset,resource_id) VALUES($1,$2,$3)`,
          [assetId, input.offset, part.resourceId]);
        await tx.reference(`teacher-local-part:${assetId}:${input.offset}`, part.resourceId);
        return { offset: input.offset + bytes.byteLength };
      });
    }
    if (!input.complete) {
      const offset = input.offset + bytes.byteLength;
      await storage.request({ requestId, fingerprint }, tx => tx.query(
        'UPDATE teacher_workspace_uploads SET byte_length=$2 WHERE asset_id=$1', [assetId, offset]).then(() => ({ offset })));
      return { offset };
    }
    const { rows: parts } = await storage.read(`SELECT resource_id FROM teacher_workspace_upload_parts
      WHERE asset_id=$1 ORDER BY part_offset`, [assetId]);
    const chunks: Buffer[] = [];
    for (const part of parts) chunks.push(Buffer.from(await readLocalResource(rowId(part.resource_id))));
    const content = Buffer.concat(chunks);
    if (!content.byteLength || content.byteLength > teacherMaterialFileLimit) fail('invalid');
    const full = await stageContent(content, scope + '/content');
    const material = teacherCourseFileSchema.parse({ title: input.title, assetId: full.resourceId,
      mediaType: input.mediaType, byteLength: full.byteLength, sha256: full.sha256 });
    return (await storage.request({ requestId, fingerprint }, async tx => {
      const { rows: completedParts } = await tx.query(
        'SELECT part_offset FROM teacher_workspace_upload_parts WHERE asset_id=$1', [assetId]);
      for (const part of completedParts) {
        await tx.unreference(`teacher-local-part:${assetId}:${part.part_offset}`);
      }
      await tx.query(`UPDATE teacher_workspace_uploads SET byte_length=$2,sha256=$3,resource_id=$4 WHERE asset_id=$1`,
        [assetId, full.byteLength, full.sha256, full.resourceId]);
      await tx.query('DELETE FROM teacher_workspace_upload_parts WHERE asset_id=$1', [assetId]);
      await tx.reference(`teacher-local-material:${assetId}`, full.resourceId);
      return { offset: full.byteLength, material };
    })).result;
  }

  async function assertLocalFile(identity: SpaceIdentity, courseId: string, draftId: string,
    material: TeacherDraftFile) {
    if (material.sourceLibraryItemId && material.sourceLibraryVersion) {
      const { rows: [selection] } = await storage.read(`SELECT resource_id,sha256,byte_length
        FROM teacher_workspace_selections WHERE item_id=$1 AND version=$2 AND course_id=$3 AND author_id=$4`,
      [material.sourceLibraryItemId, material.sourceLibraryVersion, courseId, identity.principalId]);
      if (selection && rowId(selection.resource_id) === material.assetId && selection.sha256 === material.sha256
        && Number(selection.byte_length) === material.byteLength) {
        await resourceMetadata(rowId(selection.resource_id));
        return;
      }
    }
    const { rows: [upload] } = await storage.read(`SELECT resource_id,sha256,byte_length FROM teacher_workspace_uploads
      WHERE resource_id=$1 AND draft_id=$2 AND author_id=$3
      ORDER BY byte_length DESC LIMIT 1`, [material.assetId, draftId, identity.principalId]);
    if (upload?.resource_id && upload.sha256 === material.sha256 && Number(upload.byte_length) === material.byteLength) {
      await resourceMetadata(rowId(upload.resource_id));
      return;
    }
    const { rows: [library] } = await storage.read(`SELECT v.resource_id,v.sha256,v.byte_length
      FROM teacher_library_items i JOIN teacher_library_versions v
        ON v.item_id=i.item_id AND v.version=i.current_version
      WHERE i.course_id=$1 AND i.author_id=$2 AND i.removed_at IS NULL AND v.resource_id=$3`,
    [courseId, identity.principalId, material.assetId]);
    if (!library || library.sha256 !== material.sha256 || Number(library.byte_length) !== material.byteLength) fail('forbidden');
    await resourceMetadata(rowId(library!.resource_id));
  }

  async function exposeDraftUpload(identity: SpaceIdentity, courseId: string, draftId: string, uploadId: string) {
    if (!storage.exposeResource) throw new StorageError('unavailable');
    await authorizeCourse(identity, courseId);
    await readDraft(identity, courseId, uuid.parse(draftId));
    const assetId = operationId(`teacher-local-upload:${draftId}:${uuid.parse(uploadId)}`);
    const { rows: [upload] } = await storage.read(`SELECT resource_id,title,sha256,byte_length FROM teacher_workspace_uploads
      WHERE asset_id=$1 AND draft_id=$2 AND author_id=$3 AND resource_id IS NOT NULL`, [assetId, draftId, identity.principalId]);
    if (!upload) return fail('missing');
    const resourceId = rowId(upload.resource_id);
    const resource = await resourceMetadata(resourceId);
    if (resource.sha256 !== upload.sha256 || resource.byteLength !== Number(upload.byte_length)) return fail('corrupt');
    return exposeTeacherOriginal(identity, resourceId, String(upload.title));
  }

  async function assertDraftFiles(identity: SpaceIdentity, courseId: string, draftId: string, fields: TeacherDraftFields) {
    for (const material of fields.publicMaterials) if (isFileMaterial(material))
      await assertLocalFile(identity, courseId, draftId, material);
  }

  type SessionFile = { title: string; mediaType: string; sha256: string; bytes: Uint8Array };
  type LoadSessionFile = (source: TeacherAttachment) => Promise<SessionFile>;

  async function stageSessionFile(identity: SpaceIdentity, courseId: string, draftId: string, source: TeacherAttachment, load: LoadSessionFile) {
    const file = await load(source);
    if (file.sha256 !== source.sha256) fail('conflict');
    if (!file.bytes.length || file.bytes.length > teacherMaterialFileLimit) fail('invalid');
    const staged = await stageContent(file.bytes, `teacher-draft-local/${courseId}/${identity.principalId}/${draftId}/content`);
    if (staged.sha256 !== source.sha256) fail('corrupt');
    const assetId = operationId('teacher-local-session-material:' + digest([draftId, source]));
    const material = teacherDraftFileSchema.parse({ title: file.title, mediaType: file.mediaType,
      assetId: staged.resourceId, sha256: staged.sha256, byteLength: staged.byteLength });
    return { assetId, material };
  }
  async function registerSessionFile(tx: OwnedTransaction, identity: SpaceIdentity, draftId: string,
    { assetId, material }: Awaited<ReturnType<typeof stageSessionFile>>) {
    await tx.query(`INSERT INTO teacher_workspace_uploads(asset_id,draft_id,author_id,title,media_type,byte_length,sha256,resource_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`, [assetId, draftId, identity.principalId,
      material.title, material.mediaType, material.byteLength, material.sha256, material.assetId]);
    await tx.reference('teacher-local-material:' + assetId, material.assetId);
  }
  async function importSessionMaterial(identity: SpaceIdentity, courseId: string,
    input: { requestId: string; draftId: string; revision: number; attachment: TeacherAttachment }, load: LoadSessionFile) {
    await authorizeCourse(identity, courseId);
    const operation = { requestId: requestKey(input.requestId), fingerprint: digest({ identity: cacheScope(identity), courseId, input }) };
    const previous = await storage.receipt(operation.requestId, operation.fingerprint);
    if (previous) return teacherDraftFileSchema.parse(previous.result);
    const draft = await readDraft(identity, courseId, input.draftId);
    if (draft.revision !== input.revision) fail('conflict');
    const staged = await stageSessionFile(identity, courseId, input.draftId, input.attachment, load);
    return (await storage.request(operation, async tx => {
      await assertRevision(tx, identity, courseId, input.draftId, input.revision);
      await registerSessionFile(tx, identity, input.draftId, staged);
      return staged.material;
    })).result;
  }
  async function blockedLocalFields(tx: OwnedTransaction, draftId: string) {
    const { rows } = await tx.query('SELECT basis FROM teacher_workspace_conflicts WHERE draft_id=$1 AND decision IS NULL', [draftId]);
    return rows.flatMap(row => {
      const basis = teacherDesignCommandSchema.parse(row.basis);
      return basis.action === 'recordConflict' ? basis.fields : [];
    });
  }
  async function saveWithSessionMaterials(identity: SpaceIdentity, courseId: string, input: TeacherSessionMaterialSave, load: LoadSessionFile) {
    await authorizeCourse(identity, courseId);
    const operation = { requestId: requestKey(input.requestId), fingerprint: digest({ identity: cacheScope(identity), courseId, input }) };
    const previous = await storage.receipt(operation.requestId, operation.fingerprint);
    if (previous) return teacherDraftSaveReceiptSchema.parse(previous.result);
    const draftId = input.action === 'createWithSessionMaterials'
      ? operationId(`local-teacher-draft:${courseId}:${identity.principalId}:${input.requestId}`) : input.draftId;
    if (input.action === 'saveWithSessionMaterials') await readDraft(identity, courseId, draftId);
    await assertDraftFiles(identity, courseId, draftId, input.fields);
    const staged: Awaited<ReturnType<typeof stageSessionFile>>[] = [];
    for (const { reference } of input.attachments) staged.push(await stageSessionFile(identity, courseId, draftId, reference, load));
    const materials = [...input.fields.publicMaterials];
    for (const { material } of staged) {
      if (!materials.some(item => 'assetId' in item && item.assetId === material.assetId)) materials.push(material);
    }
    const fields = { ...input.fields, publicMaterials: materials };
    const result = (await storage.request(operation, async tx => {
      const save = async (revision: number, next: TeacherDraftFields, current?: { taskId?: string; baseReleaseId?: string }) => {
        for (const file of staged) await registerSessionFile(tx, identity, draftId, file);
        return saveDraft(tx, identity, courseId, draftId, revision, next, current);
      };
      if (input.action === 'createWithSessionMaterials') {
        await tx.query(`INSERT INTO teacher_workspace_drafts(draft_id,course_id,author_id,revision) VALUES($1,$2,$3,1)`,
          [draftId, courseId, identity.principalId]);
        return save(1, fields);
      }
      const revision = await lockedRevision(tx, identity, courseId, draftId);
      const latest = await readDraft(identity, courseId, draftId, revision, tx);
      const blocked = await blockedLocalFields(tx, draftId);
      const write = async (next: TeacherDraftFields) => {
        await tx.query('UPDATE teacher_workspace_drafts SET revision=revision+1 WHERE draft_id=$1', [draftId]);
        return save(revision + 1, next, { ...(latest.taskId ? { taskId: latest.taskId } : {}),
          ...(latest.baseReleaseId ? { baseReleaseId: latest.baseReleaseId } : {}) });
      };
      if (input.merge) {
        const before = revision === input.revision ? latest : await readDraft(identity, courseId, draftId, input.revision, tx);
        return mergeTeacherDraftSave({ fields, merge: input.merge }, before, latest, blocked, false, write, input.attachments, input.fields);
      }
      if (revision !== input.revision || blocked.some(field => digest(fields[field] ?? null) !== digest(latest.fields[field] ?? null)))
        fail('conflict');
      return write(fields);
    })).result;
    await reconcileSelections(identity, courseId);
    return teacherDraftSaveReceiptSchema.parse(result);
  }

  async function saveLocalDraft(identity: SpaceIdentity, courseId: string, input: Extract<
    TeacherDesignCommand, { action: 'create' | 'save' | 'adopt' | 'resolveConflict' }>) {
    if (input.action === 'create') {
      const draftId = operationId(`local-teacher-draft:${courseId}:${identity.principalId}:${input.requestId}`);
      await assertDraftFiles(identity, courseId, draftId, input.fields);
      const receipt = await storage.request({ requestId: requestKey(input.requestId),
        fingerprint: digest({ identity: identity.principalId, courseId, input }) }, async tx => {
        await tx.query(`INSERT INTO teacher_workspace_drafts(draft_id,course_id,author_id,revision) VALUES($1,$2,$3,1)`,
          [draftId, courseId, identity.principalId]);
        return saveDraft(tx, identity, courseId, draftId, 1, input.fields);
      });
      return receipt.result;
    }
    if (input.action === 'save') {
      await assertDraftFiles(identity, courseId, input.draftId, input.fields);
      const receipt = await storage.request({ requestId: requestKey(input.requestId),
        fingerprint: digest({ identity: identity.principalId, courseId, input }) }, async tx => {
        if (input.merge) {
          const revision = await lockedRevision(tx, identity, courseId, input.draftId);
          const latest = await readDraft(identity, courseId, input.draftId, revision, tx);
          const before = revision === input.revision ? latest : await readDraft(identity, courseId, input.draftId, input.revision, tx);
          const blocked = await blockedLocalFields(tx, input.draftId);
          return mergeTeacherDraftSave(input, before, latest, blocked, false, async fields => {
            await tx.query('UPDATE teacher_workspace_drafts SET revision=revision+1 WHERE draft_id=$1', [input.draftId]);
            return saveDraft(tx, identity, courseId, input.draftId, revision + 1, fields, {
              ...(latest.taskId ? { taskId: latest.taskId } : {}),
              ...(latest.baseReleaseId ? { baseReleaseId: latest.baseReleaseId } : {}),
            });
          });
        }
        await assertRevision(tx, identity, courseId, input.draftId, input.revision);
        const current = await readDraft(identity, courseId, input.draftId, input.revision, tx);
        if ((await blockedLocalFields(tx, input.draftId)).some(field => digest(input.fields[field] ?? null) !== digest(current.fields[field] ?? null)))
          fail('conflict');
        await tx.query('UPDATE teacher_workspace_drafts SET revision=revision+1 WHERE draft_id=$1', [input.draftId]);
        return saveDraft(tx, identity, courseId, input.draftId, input.revision + 1, input.fields,
          { ...(current.taskId ? { taskId: current.taskId } : {}),
            ...(current.baseReleaseId ? { baseReleaseId: current.baseReleaseId } : {}) });
      });
      return receipt.result;
    }
    const receipt = await storage.request({ requestId: requestKey(input.requestId),
      fingerprint: digest({ identity: identity.principalId, courseId, input }) }, async tx => {
      await assertRevision(tx, identity, courseId, input.draftId, input.revision);
      const current = await readDraft(identity, courseId, input.draftId, input.revision, tx);
      if (input.action === 'resolveConflict') {
        const changed = await tx.query('UPDATE teacher_workspace_conflicts SET decision=$3 WHERE conflict_id=$1 AND draft_id=$2 AND decision IS NULL',
          [input.conflictId, input.draftId, input.decision]);
        if (!changed.rowCount) fail('conflict');
      } else {
        const found = await storage.read(`SELECT content FROM teacher_workspace_proposals WHERE proposal_id=$1 AND draft_id=$2`,
          [input.proposalId, input.draftId]);
        const foundRow = found.rows[0];
        if (!foundRow) fail('missing');
        const proposal = teacherDesignProposalSchema.parse(foundRow!.content);
        if (proposal.revision !== input.revision) fail('conflict');
        const next = { ...current.fields, ...Object.fromEntries(input.fields.map(field => [field,
          (proposal.proposal.patch as Record<string, unknown>)[field]])) } as TeacherDraftFields;
        await tx.query('UPDATE teacher_workspace_drafts SET revision=revision+1 WHERE draft_id=$1', [input.draftId]);
        return saveDraft(tx, identity, courseId, input.draftId, input.revision + 1, next,
          { ...(current.taskId ? { taskId: current.taskId } : {}),
            ...(current.baseReleaseId ? { baseReleaseId: current.baseReleaseId } : {}) });
      }
      await tx.query('UPDATE teacher_workspace_drafts SET revision=revision+1 WHERE draft_id=$1', [input.draftId]);
      return saveDraft(tx, identity, courseId, input.draftId, input.revision + 1, current.fields,
        { ...(current.taskId ? { taskId: current.taskId } : {}),
          ...(current.baseReleaseId ? { baseReleaseId: current.baseReleaseId } : {}) });
    });
    return receipt.result;
  }

  async function resolveActivityComponent(identity: SpaceIdentity, courseId: string, tool: TeacherActivityTool) {
    if (tool.sourceKind === 'library' && deps.componentLibrary) {
      const bundle = await deps.componentLibrary.readVersionBundle(identity, tool.componentId, tool.version);
      if (bundle.manifest.entry.sha256 !== tool.sha256) fail('conflict');
      return bundle;
    }
    try {
      return await readTeacherComponent(storage, identity, courseId, tool);
    } catch (reason) {
      if (deps.componentLibrary && reason instanceof StorageError && reason.code === 'missing') {
        const bundle = await deps.componentLibrary.readVersionBundle(identity, tool.componentId, tool.version);
        if (bundle.manifest.entry.sha256 !== tool.sha256) fail('conflict');
        return bundle;
      }
      throw reason;
    }
  }

  async function previewLocalDraft(identity: SpaceIdentity, courseId: string, input: Extract<
    TeacherDesignCommand, { action: 'preview' }>) {
    const draft = await readDraft(identity, courseId, input.draftId, input.revision);
    const blocking: string[] = [];
    if (!draft.fields.title.trim()) blocking.push('请填写任务标题。');
    if (!draft.fields.summary.trim()) blocking.push('请填写任务内容。');
    if (!draft.fields.requirements.trim()) blocking.push('请填写任务要求。');
    const settings = { scope: input.scope ?? 'course' as const,
      ...(input.studentIds?.length ? { studentIds: input.studentIds } : {}),
      ...(input.deadlineAt ? { deadlineAt: input.deadlineAt } : {}) };
    if (draft.baseReleaseId) {
      const baseRelease = await readCachedRelease(identity, courseId, draft.baseReleaseId);
      const baseFields = fieldsFromRelease(baseRelease);
      let baseSettings: z.infer<typeof releaseSettingsSchema> | null = null;
      try { baseSettings = await readReleaseSettings(identity, courseId, baseRelease.releaseId); }
      catch (reason) { if (definitiveAccessError(reason)) throw reason; }
      if (baseSettings) {
        const sameContent = teacherDesignFieldsSignature(draft.fields) === teacherDesignFieldsSignature(baseFields);
        const sameAudience = baseSettings.scope === settings.scope
          && JSON.stringify([...baseSettings.studentIds].sort())
            === JSON.stringify([...(settings.studentIds ?? [])].sort());
        const sameDeadline = (baseRelease.deadlineAt ?? '') === (settings.deadlineAt ?? '');
        if (sameContent && sameAudience && sameDeadline) blocking.push('任务内容与发布设置均未变化。');
      }
    }
    let roster: { principalId: string }[] = [];
    try { roster = await deps.roster(identity, courseId); }
    catch { blocking.push('学生名单暂时无法读取。'); }
    if (settings.scope === 'selected' && (!settings.studentIds?.length
      || settings.studentIds.some(id => !roster.some(student => student.principalId === id))))
      blocking.push('请从当前教学名单选择发布对象。');
    try { await assertDraftFiles(identity, courseId, draft.draftId, draft.fields); }
    catch { blocking.push('有学习材料的本机原件缺失或校验失败。'); }
    const componentPreparation: { detail: string; state: string }[] = [];
    for (const tool of draft.fields.activityTools ?? []) {
      try {
        if (tool.sourceReleaseId) {
          const fixed = fixedTeacherComponent(await readCachedRelease(identity, courseId, tool.sourceReleaseId), tool);
          componentPreparation.push({
            state: 'ready',
            detail: `组件「${tool.title}」（v${fixed.definition.manifest.version}）已关联课程发布版本。`,
          });
        } else {
          const bundle = await resolveActivityComponent(identity, courseId, tool);
          const report = validateComponentPackage(bundle);
          if (!report.valid) {
            blocking.push(`课堂活动「${tool.title}」静态校验未通过（${report.errors[0]?.message ?? '请检查组件包'}）。`);
            componentPreparation.push({
              state: 'blocked',
              detail: `组件「${tool.title}」校验失败：${report.errors[0]?.message ?? '存在阻断错误'}`,
            });
          } else {
            const schoolTool = schoolActivityTool(tool);
            let step = '接收';
            try {
              await deps.delegate(identity, courseId, { action: 'storeActivityComponent', bundle });
              step = '回读';
              const stored = componentImportSchema.parse(await deps.delegate(identity, courseId, {
                action: 'readActivityComponent', tool: schoolTool,
              }));
              if (digest(stored.manifest) !== digest(bundle.manifest) || !validateComponentPackage(stored).valid)
                throw new StorageError('conflict');
            } catch (error) {
              const reason = error instanceof StorageError ? error.code : 'invalid-response';
              const detail = `学校${step}课堂组件「${tool.title}」v${tool.version} 失败（${reason}）。请检查学校组件协议和该版本的资源。`;
              blocking.push(detail);
              componentPreparation.push({ state: 'blocked', detail });
              continue;
            }
            componentPreparation.push({
              state: 'ready',
              detail: `组件「${tool.title}」已通过 ${report.capabilityLevel} 静态校验，学校已回读 v${bundle.manifest.version} 并核对资源。`,
            });
          }
        }
      } catch {
        blocking.push('无法读取课堂活动「' + tool.title + '」的选定版本。');
        componentPreparation.push({ state: 'blocked', detail: `无法读取组件「${tool.title}」的选定版本。` });
      }
    }
    const requestId = operationId('teacher-local-preview:' + requestIdKey(input.requestId));
    const candidateReleaseId = operationId('teacher-local-release:' + requestIdKey(input.requestId));
    const preview = teacherReleasePreviewSchema.parse({ draftId: draft.draftId, revision: draft.revision,
      fields: draft.fields, blocking, ...settings, previewId: operationId('teacher-local-preview-id:' + input.requestId),
      requestId, candidateReleaseId, componentPreparation, visibleMaterialTitles: draft.fields.publicMaterials.map(item => item.title) });
    const receipt = await storage.request({ requestId: requestKey(input.requestId),
      fingerprint: digest({ identity: identity.principalId, courseId, input }) }, async tx => {
      await assertRevision(tx, identity, courseId, draft.draftId, draft.revision);
      await tx.query(`INSERT INTO teacher_workspace_previews(preview_id,request_id,draft_id,content)
        VALUES($1,$2,$3,$4)`, [preview.previewId, preview.requestId, draft.draftId, JSON.stringify(preview)]);
      return preview;
    });
    return receipt.result;
  }
  const requestIdKey = (value: string) => operationId('request:' + value);

  async function readLocalPreview(identity: SpaceIdentity, courseId: string, requestId: string) {
    const { rows: [row] } = await storage.read(`SELECT p.content FROM teacher_workspace_previews p
      JOIN teacher_workspace_drafts d ON d.draft_id=p.draft_id
      WHERE d.course_id=$1 AND d.author_id=$2 AND p.request_id=$3`,
    [courseId, identity.principalId, requestId]);
    if (!row) fail('missing');
    return teacherReleasePreviewSchema.parse(row!.content);
  }

  async function localDraftMaterialFile(identity: SpaceIdentity, courseId: string, draftId: string,
    material: TeacherDraftFile) {
    await assertLocalFile(identity, courseId, draftId, material);
    return { bytes: await readLocalResource(material.assetId), material };
  }

  async function publishLocal(identity: SpaceIdentity, courseId: string, preview: z.infer<typeof teacherReleasePreviewSchema>,
    draft: z.infer<typeof teacherDraftSchema>) {
    await storage.request({ requestId: operationId('publish-local-begin:' + preview.requestId),
      fingerprint: digest({ courseId, authorId: identity.principalId, previewId: preview.previewId, draftId: draft.draftId }) },
    async tx => {
      await assertRevision(tx, identity, courseId, draft.draftId, preview.revision);
      await tx.query(`INSERT INTO teacher_workspace_publications
        (request_id,course_id,author_id,draft_id,preview_id,state)
        VALUES($1,$2,$3,$4,$5,'pending') ON CONFLICT(request_id) DO NOTHING`,
      [preview.requestId, courseId, identity.principalId, draft.draftId, preview.previewId]);
      return { prepared: true };
    });
    const { rows: [prior] } = await storage.read(`SELECT * FROM teacher_workspace_publications
      WHERE request_id=$1 AND course_id=$2 AND author_id=$3`, [preview.requestId, courseId, identity.principalId]);
    if (!prior) fail('identity-conflict');
    const publicationRow = prior!;
    if (rowId(publicationRow.draft_id) !== draft.draftId || rowId(publicationRow.preview_id) !== preview.previewId) fail('identity-conflict');
    if (publicationRow.result) return publicationResultSchema.parse(publicationRow.result);
    for (const tool of preview.fields.activityTools ?? []) {
      if (!tool.sourceReleaseId) await deps.delegate(identity, courseId, { action: 'storeActivityComponent',
        bundle: await resolveActivityComponent(identity, courseId, tool) });
    }
    let schoolDraftId = publicationRow.school_draft_id ? rowId(publicationRow.school_draft_id) : undefined;
    let schoolRevision = publicationRow.school_revision ? Number(publicationRow.school_revision) : undefined;
    const uploadedMaterials = z.array(z.strictObject({
      index: z.number().int().nonnegative(),
      material: teacherCourseFileSchema,
    })).parse(publicationRow.uploaded_materials ?? []);
    const replace = (command: TeacherDesignCommand) => ({ ...command });
    const schoolFields = {
      ...preview.fields,
      ...(preview.fields.activityTools ? { activityTools: preview.fields.activityTools.map(schoolActivityTool) } : {}),
    };
    const baseFields = {
      ...schoolFields,
      publicMaterials: schoolFields.publicMaterials.filter(material => !isFileMaterial(material)),
    };
    if (!schoolDraftId) {
      const command = draft.baseReleaseId
        ? replace({ action: 'revise', requestId: operationId('publish-local-revise:' + preview.requestId), releaseId: draft.baseReleaseId })
        : replace({ action: 'create', requestId: operationId('publish-local-create:' + preview.requestId), fields: baseFields });
      const created = teacherDraftSchema.parse(await deps.delegate(identity, courseId, command));
      schoolDraftId = created.draftId;
      schoolRevision = created.revision;
      await storage.request({ requestId: operationId('publish-local-state:' + preview.requestId),
        fingerprint: digest({ requestId: preview.requestId, schoolDraftId, schoolRevision }) }, async tx => {
        await tx.query(`INSERT INTO teacher_workspace_publications
          (request_id,course_id,author_id,draft_id,preview_id,school_draft_id,school_revision,state)
          VALUES($1,$2,$3,$4,$5,$6,$7,'school-draft')
          ON CONFLICT(request_id) DO UPDATE SET school_draft_id=EXCLUDED.school_draft_id,
            school_revision=EXCLUDED.school_revision,state='school-draft',updated_at=clock_timestamp()`,
        [preview.requestId, courseId, identity.principalId, draft.draftId, preview.previewId, schoolDraftId, schoolRevision]);
        return { state: 'school-draft' };
      });
    }
    const publishedMaterials: TeacherDraftFields['publicMaterials'] = [];
    for (const [materialIndex, material] of preview.fields.publicMaterials.entries()) {
      if (!isFileMaterial(material)) {
        publishedMaterials.push(material);
        continue;
      }
      const checkpoint = uploadedMaterials.find(item => item.index === materialIndex)?.material;
      if (checkpoint) {
        publishedMaterials.push({ ...material, ...checkpoint });
        continue;
      }
      const local = await localDraftMaterialFile(identity, courseId, draft.draftId, material);
      const uploadId = operationId(`publish-local-upload:${preview.requestId}:${materialIndex}:${material.assetId}`);
      let uploaded: z.infer<typeof teacherCourseFileSchema> | undefined;
      for (let offset = 0; offset < local.bytes.byteLength; offset += teacherMaterialChunkBytes) {
        const bytes = local.bytes.subarray(offset, Math.min(offset + teacherMaterialChunkBytes, local.bytes.byteLength));
        const complete = offset + bytes.byteLength === local.bytes.byteLength;
        const result = await deps.delegate(identity, courseId, {
          action: 'uploadChunk',
          requestId: operationId(`publish-local-file:${preview.requestId}:${materialIndex}:${material.assetId}:${offset}`),
          draftId: schoolDraftId, uploadId, title: material.title, mediaType: material.mediaType,
          offset, contentBase64: Buffer.from(bytes).toString('base64'), complete,
        }) as { material?: z.infer<typeof teacherCourseFileSchema> };
        if (complete) uploaded = teacherCourseFileSchema.parse(result.material);
      }
      if (!uploaded) fail('corrupt');
      uploadedMaterials.push({ index: materialIndex, material: uploaded! });
      await storage.request({ requestId: operationId(`publish-local-material:${preview.requestId}:${materialIndex}`),
        fingerprint: digest({ requestId: preview.requestId, material: uploaded }) }, tx =>
        tx.query(`UPDATE teacher_workspace_publications SET uploaded_materials=$2,updated_at=clock_timestamp()
          WHERE request_id=$1`, [preview.requestId, JSON.stringify(uploadedMaterials)]).then(() => ({ material: uploaded })));
      publishedMaterials.push(uploaded!);
    }
    const desired = { ...schoolFields, publicMaterials: publishedMaterials };
    const current = teacherDraftSchema.parse(await deps.delegate(identity, courseId,
      { action: 'read', draftId: schoolDraftId }));
    let revision = current.revision;
    if (digest(current.fields) !== digest(desired)) {
      const saved = teacherDraftSchema.parse(await deps.delegate(identity, courseId, {
        action: 'save', requestId: operationId(`publish-local-save:${preview.requestId}:${revision}:${digest(desired)}`),
        draftId: schoolDraftId, revision, fields: desired,
      }));
      revision = saved.revision;
    }
    await storage.request({ requestId: operationId('publish-local-uploaded:' + preview.requestId),
      fingerprint: digest({ requestId: preview.requestId, revision }) }, tx =>
      tx.query(`UPDATE teacher_workspace_publications SET school_revision=$2,state='uploaded',updated_at=clock_timestamp()
        WHERE request_id=$1`, [preview.requestId, revision]).then(() => ({ state: 'uploaded' })));
    const schoolPreview = teacherReleasePreviewSchema.parse(await deps.delegate(identity, courseId, {
      action: 'preview', requestId: operationId('publish-local-preview:' + preview.requestId),
      draftId: schoolDraftId, revision, scope: preview.scope,
      ...(preview.studentIds?.length ? { studentIds: preview.studentIds } : {}),
      ...(preview.deadlineAt ? { deadlineAt: preview.deadlineAt } : {}),
    }));
    await storage.request({ requestId: operationId('publish-local-previewed:' + preview.requestId),
      fingerprint: digest({ previewRequestId: schoolPreview.requestId, previewId: schoolPreview.previewId,
        schoolRevision: schoolPreview.revision }) }, tx =>
      tx.query(`UPDATE teacher_workspace_publications SET school_revision=$2,school_preview_request_id=$3,
        school_preview_id=$4,state='previewed',updated_at=clock_timestamp() WHERE request_id=$1`,
      [preview.requestId, schoolPreview.revision, schoolPreview.requestId, schoolPreview.previewId])
        .then(() => ({ previewed: true })));
    if (schoolPreview.blocking.length) fail('conflict');
    let result: CourseRegistrationResult | null = null;
    try {
      result = await deps.delegate(identity, courseId,
        { action: 'confirm', requestId: schoolPreview.requestId, previewId: schoolPreview.previewId }) as CourseRegistrationResult;
    } catch (reason) {
      result = await deps.delegate(identity, courseId,
        { action: 'result', requestId: schoolPreview.requestId }).catch(() => null) as CourseRegistrationResult | null;
      if (!result) throw reason;
    }
    const publication = publicationResultSchema.parse(result);
    await storage.request({ requestId: operationId('publish-local-result:' + preview.requestId),
      fingerprint: digest({ requestId: preview.requestId, publication }) }, async tx => {
      await tx.query(`UPDATE teacher_workspace_publications SET state='published',result=$2,updated_at=clock_timestamp()
        WHERE request_id=$1`, [preview.requestId, JSON.stringify(publication)]);
      const { rows: [head] } = await tx.query(`SELECT revision,published_release_id,discarded_at
        FROM teacher_workspace_drafts WHERE draft_id=$1 FOR UPDATE`, [draft.draftId]);
      if (head && !head.published_release_id && !head.discarded_at && Number(head.revision) > preview.revision) {
        const newer = await readDraft(identity, courseId, draft.draftId, Number(head.revision), tx);
        const revision = newer.revision + 1;
        await tx.query(`UPDATE teacher_workspace_drafts SET revision=$2,task_id=$3,base_release_id=$4 WHERE draft_id=$1`,
          [draft.draftId, revision, publication.taskId, publication.releaseId]);
        await saveDraft(tx, identity, courseId, draft.draftId, revision, newer.fields,
          { taskId: publication.taskId, baseReleaseId: publication.releaseId });
      } else if (head && Number(head.revision) === preview.revision) {
        await tx.query(`UPDATE teacher_workspace_drafts SET published_release_id=$2,
          task_id=COALESCE(task_id,$3) WHERE draft_id=$1`, [draft.draftId, publication.releaseId, publication.taskId]);
      }
      await tx.query(`UPDATE teacher_library_items SET target_task_id=$2,updated_at=clock_timestamp()
        WHERE course_id=$3 AND author_id=$4 AND target_task_id=$1`,
      [draft.draftId, publication.taskId, courseId, identity.principalId]);
      return publication;
    });
    await cacheReleaseSettings(identity, courseId, publication.releaseId, {
      scope: preview.scope, studentIds: preview.studentIds ?? [],
      ...(preview.deadlineAt ? { deadlineAt: preview.deadlineAt } : {}),
    });
    await deps.delegate(identity, courseId, { action: 'discardDraft',
      requestId: operationId('publish-local-discard:' + preview.requestId), draftId: schoolDraftId }).catch(() => null);
    return publication;
  }

  async function confirmLocal(identity: SpaceIdentity, courseId: string, input: Extract<
    TeacherDesignCommand, { action: 'confirm' }>) {
    const preview = await readLocalPreview(identity, courseId, input.requestId);
    if (preview.previewId !== input.previewId) fail('invalid');
    const prior = await localResult(identity, courseId, input.requestId);
    if (prior) {
      const { rows: [publication] } = await storage.read(`SELECT school_draft_id FROM teacher_workspace_publications
        WHERE request_id=$1 AND course_id=$2 AND author_id=$3`, [input.requestId, courseId, identity.principalId]);
      if (publication?.school_draft_id) {
        await deps.delegate(identity, courseId, { action: 'discardDraft',
          requestId: operationId('publish-local-discard:' + input.requestId),
          draftId: rowId(publication.school_draft_id) }).catch(() => null);
      }
      return prior;
    }
    if (preview.blocking.length) fail('conflict');
    const draft = await readDraft(identity, courseId, preview.draftId, preview.revision);
    const publication = await publishLocal(identity, courseId, preview, draft);
    await reconcileSelections(identity, courseId);
    return publication;
  }

  async function localResult(identity: SpaceIdentity, courseId: string, requestId: string) {
    const { rows: [row] } = await storage.read(`SELECT result FROM teacher_workspace_publications
      WHERE request_id=$1 AND course_id=$2 AND author_id=$3`, [requestId, courseId, identity.principalId]);
    return row?.result ? publicationResultSchema.parse(row.result) : null;
  }

  async function execute(identity: SpaceIdentity, courseId: string, value: unknown) {
    await authorizeCourse(identity, courseId);
    const input: TeacherDesignCommand = teacherDesignCommandSchema.parse(value);
    if (input.action === 'storeActivityComponent') return storeTeacherComponent(storage, identity, courseId, input.bundle);
    if (input.action === 'tryActivities') throw new StorageError('unavailable');
    if (input.action === 'readActivityComponent') return input.tool.sourceReleaseId ? deps.delegate(identity, courseId, input)
      : resolveActivityComponent(identity, courseId, input.tool);
    if (input.action === 'roster' || input.action === 'submissionReceipts' || input.action === 'courseReview'
      || input.action === 'reviewSubmissions' || input.action === 'reviewAttachment' || input.action === 'sendFeedback')
      return deps.delegate(identity, courseId, input);
    if (input.action === 'release') {
      const release = await readCachedRelease(identity, courseId, input.releaseId);
      if (release.taskId !== input.taskId) fail('invalid');
      return release;
    }
    if (input.action === 'releaseSettings') {
      return readReleaseSettings(identity, courseId, input.releaseId);
    }
    if (input.action === 'releaseDesign') {
      const draft = await currentDraft(identity, courseId, input.taskId);
      try {
        const delegated = await deps.delegate(identity, courseId, input) as z.infer<typeof teacherReleaseDesignResultSchema>;
        const result = teacherReleaseDesignResultSchema.parse({ ...delegated, draft });
        await cacheReleaseSettings(identity, courseId, result.selected.releaseId, result.selected.settings);
        return result;
      } catch (reason) {
        if (definitiveAccessError(reason)) throw reason;
        const course = await catalogCourse(identity, courseId);
        const task = course!.tasks.find(item => item.taskId === input.taskId);
        if (!task || !task.releases.length) throw reason;
        const current = task.releases[0]!;
        const selected = input.releaseId
          ? task.releases.find(item => item.releaseId === input.releaseId)
          : current;
        if (!selected) throw new StorageError('missing');
        const release = await readCachedRelease(identity, courseId, selected!.releaseId);
        const settings = await readReleaseSettings(identity, courseId, release.releaseId).catch(reason => {
          if (definitiveAccessError(reason)) throw reason;
          return { scope: 'course' as const, studentIds: [],
            ...(release.deadlineAt ? { deadlineAt: release.deadlineAt } : {}) };
        });
        return teacherReleaseDesignResultSchema.parse({
          taskId: task.taskId,
          currentReleaseId: current.releaseId,
          versions: task.releases.map(item => ({ releaseId: item.releaseId, publishedAt: item.publishedAt,
            title: release.taskTitle, isCurrent: item.releaseId === current.releaseId })),
          selected: { taskId: task.taskId, releaseId: release.releaseId, publishedAt: release.publishedAt,
            isCurrent: release.releaseId === current.releaseId, fields: fieldsFromRelease(release, task.summary),
            settings },
          draft,
        });
      }
    }
    if (input.action === 'uploadChunk') return localDraftUpload(identity, courseId, input);
    if (input.action === 'create' || input.action === 'save' || input.action === 'adopt' || input.action === 'resolveConflict') {
      const result = await saveLocalDraft(identity, courseId, input);
      await reconcileSelections(identity, courseId);
      return result;
    }
    if (input.action === 'revise') {
      const release = await readCachedRelease(identity, courseId, input.releaseId);
      const course = await catalogCourse(identity, courseId);
      const task = course!.tasks.find(item => item.taskId === release.taskId);
      if (!task) fail('missing');
      const draftId = operationId(`local-teacher-revision:${identity.principalId}:${courseId}:${input.releaseId}`);
      const receipt = await storage.request({ requestId: requestKey(input.requestId),
        fingerprint: digest({ identity: identity.principalId, courseId, input }) }, async tx => {
        const inserted = await tx.query(`INSERT INTO teacher_workspace_drafts
          (draft_id,course_id,author_id,revision,task_id,base_release_id)
          VALUES($1,$2,$3,1,$4,$5) ON CONFLICT DO NOTHING`,
        [draftId, courseId, identity.principalId, release.taskId, release.releaseId]);
        if (!inserted.rowCount) return readDraft(identity, courseId, draftId, undefined, tx);
        return saveDraft(tx, identity, courseId, draftId, 1,
          fieldsFromRelease(release, task!.summary), { taskId: release.taskId, baseReleaseId: release.releaseId });
      });
      return receipt.result;
    }
    if (input.action === 'list') {
      await cleanupLegacyDrafts(identity, courseId);
      const { rows } = await storage.read(`SELECT r.snapshot,d.base_release_id FROM teacher_workspace_drafts d
        JOIN teacher_workspace_draft_revisions r ON r.draft_id=d.draft_id AND r.revision=d.revision
        WHERE d.course_id=$1 AND d.author_id=$2 AND d.published_release_id IS NULL AND d.discarded_at IS NULL
        ORDER BY r.snapshot->>'updatedAt' DESC,d.draft_id`, [courseId, identity.principalId]);
      const drafts: z.infer<typeof teacherDraftSchema>[] = [];
      for (const row of rows) {
        const draft = teacherDraftSchema.parse(row.snapshot);
        if (row.base_release_id) {
          const release = await readCachedRelease(identity, courseId, rowId(row.base_release_id));
          if (teacherDesignFieldsSignature(draft.fields) === teacherDesignFieldsSignature(fieldsFromRelease(release))) continue;
        }
        drafts.push(draft);
      }
      return drafts;
    }
    if (input.action === 'read') return readDraft(identity, courseId, input.draftId, input.revision);
    if (input.action === 'draftSaveResult') {
      const receipt = await storage.receipt(requestKey(input.requestId));
      const saved = teacherDraftSaveReceiptSchema.safeParse(receipt?.result).data;
      if (!saved) return null;
      const result = 'status' in saved && saved.status === 'merged' ? saved.draft : saved;
      const draftId = 'status' in result ? (result.target?.kind === 'draft' ? result.target.draftId : undefined) : result.draftId;
      if (!draftId || result.courseId !== courseId || !await header(identity, courseId, draftId)) return null;
      return saved;
    }
    if (input.action === 'proposal') {
      const { rows: [row] } = await storage.read(`SELECT content FROM teacher_workspace_proposals
        WHERE proposal_id=$1`, [input.proposalId]);
      if (!row) fail('missing');
      return teacherDesignProposalSchema.parse(row!.content);
    }
    if (input.action === 'conflicts') {
      const { rows } = await storage.read(`SELECT conflict_id,basis FROM teacher_workspace_conflicts
        WHERE draft_id=$1 AND decision IS NULL ORDER BY conflict_id`, [input.draftId]);
      return rows.flatMap(row => {
        const basis = teacherDesignCommandSchema.parse(row.basis);
        return basis.action === 'recordConflict' ? [{ conflictId: rowId(row.conflict_id), fields: basis.fields,
          note: basis.note, evidence: basis.evidence }] : [];
      });
    }
    if (input.action === 'propose' || input.action === 'recordConflict') {
      if (input.action === 'propose') {
        const draft = await readDraft(identity, courseId, input.draftId, input.revision);
        if (!Object.keys(input.proposal.patch).length) fail('invalid');
        if (deps.verifyEvidence) await deps.verifyEvidence(identity, courseId, input.proposal.evidence);
        const receipt = await storage.request({ requestId: requestKey(input.requestId),
          fingerprint: digest({ identity: identity.principalId, courseId, input }) }, async tx => {
          const proposal = teacherDesignProposalSchema.parse({ draftId: draft.draftId, revision: draft.revision,
            proposalId: operationId('local-teacher-proposal:' + input.requestId), before: draft.fields, proposal: input.proposal });
          await tx.query('INSERT INTO teacher_workspace_proposals(proposal_id,draft_id,content) VALUES($1,$2,$3)',
            [proposal.proposalId, draft.draftId, JSON.stringify(proposal)]);
          return proposal;
        });
        return receipt.result;
      }
      const draft = await readDraft(identity, courseId, input.draftId, input.revision);
      if (deps.verifyEvidence) await deps.verifyEvidence(identity, courseId, input.evidence);
      const receipt = await storage.request({ requestId: requestKey(input.requestId),
        fingerprint: digest({ identity: identity.principalId, courseId, input }) }, async tx => {
        await assertRevision(tx, identity, courseId, draft.draftId, input.revision);
        const conflictId = operationId('local-teacher-conflict:' + input.requestId);
        await tx.query('INSERT INTO teacher_workspace_conflicts(conflict_id,draft_id,basis) VALUES($1,$2,$3)',
          [conflictId, draft.draftId, JSON.stringify(input)]);
        return { conflictId };
      });
      return receipt.result;
    }
    if (input.action === 'preview') return previewLocalDraft(identity, courseId, input);
    if (input.action === 'confirm') return confirmLocal(identity, courseId, input);
    if (input.action === 'result') return localResult(identity, courseId, input.requestId);
    if (input.action === 'publicationForDraft') {
      const draft = await readDraft(identity, courseId, input.draftId);
      const { rows: [row] } = await storage.read(`SELECT p.content,pb.result
        FROM teacher_workspace_previews p
        LEFT JOIN teacher_workspace_publications pb ON pb.request_id=p.request_id
          AND pb.course_id=$1 AND pb.author_id=$2
        WHERE p.draft_id=$3
        ORDER BY p.created_at DESC LIMIT 1`,
      [courseId, identity.principalId, draft.draftId]);
      if (!row) return null;
      return teacherDraftPublicationStateSchema.parse({
        preview: teacherReleasePreviewSchema.parse(row.content),
        result: row.result ? publicationResultSchema.parse(row.result) : null,
      });
    }
    if (input.action === 'publication') {
      const preview = await readLocalPreview(identity, courseId, input.requestId);
      const result = await localResult(identity, courseId, input.requestId);
      return result ? { ...preview, result } : preview;
    }
    if (input.action === 'discardDraft') {
      const headerValue = await header(identity, courseId, input.draftId);
      if (!headerValue || headerValue.publishedReleaseId) fail('missing');
      await storage.request({ requestId: requestKey(input.requestId),
        fingerprint: digest({ identity: identity.principalId, courseId, input }) }, async tx => {
        const { rows: uploads } = await tx.query(
          'SELECT asset_id FROM teacher_workspace_uploads WHERE draft_id=$1', [input.draftId]);
        for (const upload of uploads) {
          const { rows: parts } = await tx.query(
            'SELECT part_offset FROM teacher_workspace_upload_parts WHERE asset_id=$1', [upload.asset_id]);
          for (const part of parts) await tx.unreference(`teacher-local-part:${upload.asset_id}:${part.part_offset}`);
          await tx.unreference(`teacher-local-material:${upload.asset_id}`);
        }
        await tx.query('DELETE FROM teacher_workspace_upload_parts WHERE asset_id IN (SELECT asset_id FROM teacher_workspace_uploads WHERE draft_id=$1)',
          [input.draftId]);
        await tx.query('DELETE FROM teacher_workspace_uploads WHERE draft_id=$1', [input.draftId]);
        await tx.query('UPDATE teacher_workspace_drafts SET discarded_at=clock_timestamp() WHERE draft_id=$1', [input.draftId]);
        return { discarded: true };
      });
      await reconcileSelections(identity, courseId);
      return { discarded: true };
    }
    return fail('invalid');
  }

  return { execute, library, importSessionMaterial, saveWithSessionMaterials, exposeLibraryFile, exposeDraftUpload, authorize: authorizeCourse, validate: () => validateTeacherWorkspace(storage) };
}
