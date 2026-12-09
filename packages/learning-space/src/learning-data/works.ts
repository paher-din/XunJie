import { createHash } from 'node:crypto';
import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import type { OwnedStorage, Migration } from '@xunjie/storage';
import { workFileSchema, workSyncSchema, workViewSchema } from '@xunjie/contracts/learning-data';
import type { WorkFile, WorkView, WorkSync } from '@xunjie/contracts/learning-data';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { activitySchema } from '@xunjie/contracts/learning-data';
import { ALU_REFLECTION_MEDIA_TYPE } from '@xunjie/contracts/alu-learning';
import { validateComponentFiles } from './component-state.js';
import { validateAluReflectionFiles, validateAluReflectionRegistration, validateRetainedAluReflections } from './alu-reflections.js';
import { appendLearningEvents, appendWorkVersions } from './learning-events.js';

export const workMigration: Migration = { version: 2, name: 'reliable-activity-works', sql: `
  CREATE TABLE work_heads(activity_id uuid PRIMARY KEY REFERENCES activities(id),revision integer NOT NULL,files jsonb NOT NULL);
  CREATE TABLE work_contents(content_id uuid PRIMARY KEY,activity_id uuid NOT NULL REFERENCES activities(id),object_id uuid NOT NULL,
    encoding text NOT NULL,media_type text NOT NULL);
  CREATE TABLE work_objects(object_id uuid PRIMARY KEY,activity_id uuid NOT NULL REFERENCES activities(id),kind text NOT NULL,deleted boolean NOT NULL DEFAULT false);
  CREATE TABLE work_receipts(request_id uuid PRIMARY KEY,activity_id uuid NOT NULL REFERENCES activities(id));
  CREATE TABLE work_versions(activity_id uuid NOT NULL REFERENCES activities(id),revision integer NOT NULL,files jsonb NOT NULL,
    PRIMARY KEY(activity_id,revision));
` };
type ManifestFile = Omit<WorkFile, 'value'>;
const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
function bytes(file: WorkFile) {
  const result = Buffer.from(file.value, file.encoding === 'base64' ? 'base64' : 'utf8');
  if (result.toString(file.encoding === 'base64' ? 'base64' : 'utf8') !== file.value) throw new StorageError('invalid');
  if (file.encoding === 'json') { try { JSON.parse(file.value); } catch { throw new StorageError('invalid'); } }
  return result;
}
async function materialize(storage: OwnedStorage, revision: number, manifest: ManifestFile[]): Promise<WorkView> {
  const files = await Promise.all(manifest.map(async f => ({ ...f,
    value: Buffer.from(await storage.readResource(f.contentId)).toString(f.encoding === 'base64' ? 'base64' : 'utf8') })));
  return workViewSchema.parse({ revision, files });
}
export async function validateWorks(storage: OwnedStorage) {
  const { rows } = await storage.read('SELECT activity_id,revision,files FROM work_versions');
  for (const row of rows) {
    const view = await materialize(storage, Number(row.revision), row.files as ManifestFile[]);
    const { rows: [activity] } = await storage.read('SELECT body FROM activities WHERE id=$1', [row.activity_id]);
    await validateComponentFiles(activitySchema.parse(activity?.body), view.files, storage, 'revision');
    try { await validateAluReflectionFiles(storage, activitySchema.parse(activity?.body), view.files); }
    catch { throw new StorageError('corrupt'); }
    for (const f of view.files) {
      const { rows: [content] } = await storage.read('SELECT activity_id,object_id,encoding,media_type FROM work_contents WHERE content_id=$1', [f.contentId]);
      if (!content || content.activity_id !== row.activity_id || content.object_id !== f.objectId
        || content.encoding !== f.encoding || content.media_type !== f.mediaType) throw new StorageError('corrupt');
    }
  }
  const { rows: heads } = await storage.read('SELECT h.activity_id,h.revision,h.files,v.files AS version_files FROM work_heads h LEFT JOIN work_versions v USING(activity_id,revision)');
  for (const h of heads) {
    const { rows: [activity] } = await storage.read('SELECT body FROM activities WHERE id=$1', [h.activity_id]);
    const current = await materialize(storage, Number(h.revision), h.files as ManifestFile[]);
    await validateComponentFiles(activitySchema.parse(activity?.body), current.files, storage, 'head');
    if (JSON.stringify(h.files) !== JSON.stringify(h.version_files)) throw new StorageError('corrupt');
    for (const f of h.files as ManifestFile[]) {
      const { rows: [object] } = await storage.read('SELECT activity_id,kind,deleted FROM work_objects WHERE object_id=$1', [f.objectId]);
      if (!object || object.activity_id !== h.activity_id || object.kind !== f.kind || object.deleted) throw new StorageError('corrupt');
    }
  }
  const { rows: receipts } = await storage.read('SELECT request_id,activity_id FROM work_receipts');
  for (const receipt of receipts) {
    const saved = await storage.receipt(String(receipt.request_id));
    const result = saved?.result as { revision?: number; files?: ManifestFile[] } | undefined;
    const { rows: [version] } = await storage.read('SELECT files FROM work_versions WHERE activity_id=$1 AND revision=$2', [receipt.activity_id, result?.revision ?? -1]);
    if (!version || JSON.stringify(version.files) !== JSON.stringify(result?.files)) throw new StorageError('corrupt');
  }
  try { await validateRetainedAluReflections(storage); }
  catch { throw new StorageError('corrupt'); }
}
/** Whole-workspace optimistic revision; all files and their immutable resource references commit together. */
export function createWorks(storage: OwnedStorage, authorize: (identity: SpaceIdentity, activityId: string) => Promise<unknown>, captureLearningEvents = false) {
  async function read(identity: SpaceIdentity, activityId: string) {
    z.uuid().parse(activityId); await authorize(identity, activityId);
    const { rows: [row] } = await storage.read('SELECT revision,files FROM work_heads WHERE activity_id=$1', [activityId]);
    return row ? materialize(storage, Number(row.revision), row.files as ManifestFile[]) : { revision: 0, files: [] };
  }
  async function receipt(identity: SpaceIdentity, activityId: string, requestId: string): Promise<WorkView | null> {
    await authorize(identity, activityId); z.uuid().parse(requestId);
    const { rows } = await storage.read('SELECT request_id FROM work_receipts WHERE activity_id=$1 AND request_id=$2', [activityId, requestId]);
    if (!rows.length) return null;
    const found = await storage.receipt(requestId);
    if (!found) throw new StorageError('corrupt');
    const result = found.result as { revision: number; files: ManifestFile[] };
    return materialize(storage, result.revision, result.files);
  }
  async function sync(identity: SpaceIdentity, activityId: string, value: WorkSync): Promise<WorkView> {
    let activity = await authorize(identity, activityId);
    const input = workSyncSchema.parse(value);
    await validateComponentFiles(activitySchema.parse(activity), input.files, storage);
    // An explanation can arrive before the independent executor has published the observation it cites.
    // Keep the same save pending, outside a transaction, while that original becomes readable.
    const deadline = Date.now() + 15000;
    for (let delay = 200; ; delay = Math.min(delay * 2, 1000)) {
      try {
        await validateAluReflectionFiles(storage, activitySchema.parse(activity), input.files);
        break;
      } catch (error) {
        if (!(error instanceof StorageError) || error.code !== 'unavailable' || Date.now() + delay > deadline
          || !input.files.some(file => file.mediaType === ALU_REFLECTION_MEDIA_TYPE)) throw error;
        await new Promise(resolve => setTimeout(resolve, delay));
        activity = await authorize(identity, activityId);
      }
    }
    const fingerprint = digest({ identity, activityId, input });
    const previous = await storage.receipt(input.requestId, fingerprint);
    if (previous) {
      const own = await receipt(identity, activityId, input.requestId);
      if (!own) throw new StorageError('identity-conflict');
      return own;
    }
    // Every upload uses its immutable content identity. Unknown uploads reconcile through the same stageResource call.
    for (const file of input.files) await storage.stageResource({ uploadId: file.contentId, scope: `works/${activityId}/${file.objectId}`,
      bytes: bytes(file), mediaType: file.mediaType, contentVersion: 1 });
    const files = input.files.map(({ value: _value, ...file }) => file);
    const result = await storage.request({ requestId: input.requestId, fingerprint }, async tx => {
      await tx.query('INSERT INTO work_heads VALUES ($1,0,$2) ON CONFLICT DO NOTHING', [activityId, '[]']);
      const { rows: [head] } = await tx.query('SELECT revision,files FROM work_heads WHERE activity_id=$1 FOR UPDATE', [activityId]);
      if (head!.revision !== input.baseRevision) throw new StorageError('conflict');
      await validateComponentFiles(activitySchema.parse(activity), input.files, { read: tx.query.bind(tx) });
      for (const f of files) {
        await tx.query('INSERT INTO work_objects(object_id,activity_id,kind) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [f.objectId, activityId, f.kind]);
        const { rows: [object] } = await tx.query('SELECT activity_id,kind,deleted FROM work_objects WHERE object_id=$1', [f.objectId]);
        if (object!.deleted || object!.activity_id !== activityId || object!.kind !== f.kind) throw new StorageError('identity-conflict');
        await validateAluReflectionRegistration(tx, activityId, f);
        await tx.query('INSERT INTO work_contents VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [f.contentId, activityId, f.objectId, f.encoding, f.mediaType]);
        const { rows: [stored] } = await tx.query('SELECT activity_id,object_id,encoding,media_type FROM work_contents WHERE content_id=$1', [f.contentId]);
        if (stored!.activity_id !== activityId || stored!.object_id !== f.objectId || stored!.encoding !== f.encoding
          || stored!.media_type !== f.mediaType) throw new StorageError('identity-conflict');
        // All published versions retain their original content even after rename/delete.
        await tx.reference('work-content/' + f.contentId, f.contentId);
      }
      const revision = input.baseRevision + 1;
      // Leaving the head is scoped to the manifest this commit replaces: only an object carried by
      // the previous manifest is removed from it. A fixed basis registered for a pending action has
      // never entered a head, so an older list that omits it must not tombstone it.
      const previousFiles = head!.files as ManifestFile[];
      const previousObjectIds = previousFiles.map(f => f.objectId);
      await tx.query('UPDATE work_objects SET deleted=true WHERE activity_id=$1 AND NOT(object_id=ANY($2::uuid[])) AND object_id=ANY($3::uuid[])',
        [activityId, files.map(f => f.objectId), previousObjectIds]);
      await tx.query('UPDATE work_heads SET revision=$2,files=$3 WHERE activity_id=$1', [activityId, revision, JSON.stringify(files)]);
      await tx.query('INSERT INTO work_versions VALUES ($1,$2,$3)', [activityId, revision, JSON.stringify(files)]);
      await tx.query('INSERT INTO work_receipts VALUES ($1,$2)', [input.requestId, activityId]);
      if (captureLearningEvents) {
        const currentActivity = activitySchema.parse(activity), at = new Date().toISOString();
        const changes = input.files.flatMap(file => {
          const previous = previousFiles.find(item => item.objectId === file.objectId);
          if (previous?.name === file.name) return [];
          return [{ action: previous ? 'rename' : 'create', from: previous?.name ?? null, file: file.name, version: file.contentId }];
        });
        for (const file of previousFiles) if (!files.some(item => item.objectId === file.objectId))
          changes.push({ action: 'delete', from: file.name, file: file.name, version: file.contentId });
        await appendLearningEvents(tx, currentActivity, changes.length ? [{ key: `sync-files:${revision}`, at, kind: '文件操作',
          fields: { revision, changes }, sources: changes.map(change => `work/${change.version}`) }] : []);
        await appendWorkVersions(tx, currentActivity, input.files, at);
      }
      return { revision, files };
    });
    const saved = result.result as { revision: number; files: ManifestFile[] };
    return materialize(storage, saved.revision, saved.files);
  }
  async function content(identity: SpaceIdentity, activityId: string, contentId: string) {
    await authorize(identity, activityId); z.uuid().parse(contentId);
    const { rows: [row] } = await storage.read(`SELECT c.object_id,c.encoding,c.media_type,o.kind
      FROM work_contents c JOIN work_objects o ON o.object_id=c.object_id
      WHERE c.activity_id=$1 AND c.content_id=$2`, [activityId, contentId]);
    if (!row) throw new StorageError('missing');
    return { contentId, objectId: row.object_id as string, kind: row.kind as WorkFile['kind'],
      encoding: row.encoding as WorkFile['encoding'], mediaType: row.media_type as string,
      value: Buffer.from(await storage.readResource(contentId)).toString(row.encoding === 'base64' ? 'base64' : 'utf8') };
  }
  /**
   * Fixed basis registration does not advance the current head. A selection may refer to content
   * that was never published, or was replaced by later edits; its bytes are retained independently.
   */
  async function registerBasis(identity: SpaceIdentity, activityId: string, value: unknown) {
    const activity = await authorize(identity, activityId); z.uuid().parse(activityId);
    const file: WorkFile = workFileSchema.parse(value);
    if (file.mediaType === ALU_REFLECTION_MEDIA_TYPE) await validateAluReflectionFiles(storage, activitySchema.parse(activity), [file]);
    const uploaded = bytes(file);
    await storage.stageResource({ uploadId: file.contentId, scope: `works/${activityId}/${file.objectId}`,
      bytes: uploaded, mediaType: file.mediaType, contentVersion: 1 });
    const requestId = `work-basis:${file.contentId}`;
    // Earlier receipts included the display name. Verify the immutable resource and
    // owned content before accepting their replay, without treating a rename as new bytes.
    const previous = await storage.receipt(requestId);
    if (previous) {
      const stored = await content(identity, activityId, file.contentId);
      if (stored.objectId !== file.objectId || stored.kind !== file.kind || stored.encoding !== file.encoding
        || stored.mediaType !== file.mediaType) throw new StorageError('identity-conflict');
      return { objectId: file.objectId, contentId: file.contentId };
    }
    const { name: _name, ...immutableBasis } = file;
    const receipt = await storage.request({ requestId,
      fingerprint: digest({ identity, activityId, file: immutableBasis }) }, async tx => {
      await tx.query('INSERT INTO work_objects(object_id,activity_id,kind) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [file.objectId, activityId, file.kind]);
      const { rows: [object] } = await tx.query('SELECT activity_id,kind,deleted FROM work_objects WHERE object_id=$1 FOR UPDATE', [file.objectId]);
      if (!object || object.activity_id !== activityId || object.kind !== file.kind) throw new StorageError('identity-conflict');
      await validateAluReflectionRegistration(tx, activityId, file);
      const { rows: [known] } = await tx.query('SELECT activity_id,object_id,encoding,media_type FROM work_contents WHERE content_id=$1', [file.contentId]);
      if (!known) {
        // A retained selection can arrive after the current object was deleted.
        // Register historical bytes without clearing its tombstone or moving the head.
        // A concurrent work sync may register the same immutable content first.
        await tx.query('INSERT INTO work_contents VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
          [file.contentId, activityId, file.objectId, file.encoding, file.mediaType]);
      }
      const { rows: [stored] } = await tx.query('SELECT activity_id,object_id,encoding,media_type FROM work_contents WHERE content_id=$1', [file.contentId]);
      if (!stored || stored.activity_id !== activityId || stored.object_id !== file.objectId
        || stored.encoding !== file.encoding || stored.media_type !== file.mediaType) throw new StorageError('identity-conflict');
      await tx.reference('work-content/' + file.contentId, file.contentId);
      return { objectId: file.objectId, contentId: file.contentId };
    });
    return receipt.result as { objectId: string; contentId: string };
  }
  /** Metadata for one approved immutable version. No workspace-head bytes leave this owner. */
  async function inspectVersion(identity: SpaceIdentity, activityId: string, value: { objectId: string; contentId: string }) {
    await authorize(identity, activityId);
    const input = z.object({ objectId: z.uuid(), contentId: z.uuid() }).strict().parse(value);
    const { rows: [row] } = await storage.read(`SELECT
      EXISTS(SELECT 1 FROM work_contents c WHERE c.activity_id=$1 AND c.object_id=$2 AND c.content_id=$3) AS retained,
      COALESCE((SELECT h.revision FROM work_heads h WHERE h.activity_id=$1),0) AS current_revision,
      EXISTS(SELECT 1 FROM work_heads h WHERE h.activity_id=$1 AND h.files @> $4::jsonb) AS is_current,
      EXISTS(SELECT 1 FROM work_versions v WHERE v.activity_id=$1 AND v.files @> $4::jsonb) AS ever_published`,
      [activityId, input.objectId, input.contentId, JSON.stringify([input])]);
    return { retained: Boolean(row!.retained), currentRevision: Number(row!.current_revision),
      isCurrent: Boolean(row!.is_current), everPublished: Boolean(row!.ever_published) };
  }
  return { read, sync, receipt, content, registerBasis, inspectVersion };
}
