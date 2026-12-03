import { createHash } from 'node:crypto';
import { StorageError, type OwnedStorage } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { teacherCourseFileSchema, type TeacherDesignCommand } from '@xunjie/contracts/teacher-agent';
import { teacherMaterialFileLimit } from '@xunjie/contracts/teacher-library';
import { contentResourceId } from '../content-address.js';

type Upload = Extract<TeacherDesignCommand, { action: 'uploadChunk' }>;

export function createTeacherUploads(storage: OwnedStorage) {
  async function append(input: Upload) {
    const bytes = Buffer.from(input.contentBase64, 'base64');
    if (bytes.toString('base64') !== input.contentBase64 || bytes.length > 1024 * 1024
      || (!input.complete && !bytes.length) || !Number.isSafeInteger(input.offset + bytes.length)
      || input.offset + bytes.length > teacherMaterialFileLimit
      || (input.complete && !bytes.length)) throw new StorageError('invalid');
    const assetId = operationId('teacher-upload:' + input.draftId + ':' + input.uploadId);
    const partSha256 = createHash('sha256').update(bytes).digest('hex');
    const resourceId = contentResourceId(partSha256, bytes.byteLength);
    const requestId = operationId('teacher-upload-request:' + input.draftId + ':' + input.requestId);
    const fingerprint = canonicalDigest(input);
    const previous = await storage.receipt(requestId, fingerprint);
    if (previous) return previous.result;
    const scope = 'teacher-draft/' + input.draftId;
    if (bytes.length) await storage.stageResource({ uploadId: resourceId,
      scope, bytes, mediaType: 'application/octet-stream', contentVersion: 1 });
    if (input.complete) await storage.stageResource({ uploadId: assetId, scope, bytes: Buffer.from(assetId),
      mediaType: 'application/vnd.xunjie.chunked-material', contentVersion: 1 });
    return (await storage.request({ requestId, fingerprint }, async tx => {
      await tx.query(`INSERT INTO teacher_draft_uploads(asset_id,draft_id,title,media_type) VALUES($1,$2,$3,$4)
        ON CONFLICT DO NOTHING`, [assetId,input.draftId,input.title,input.mediaType]);
      const { rows: [file] } = await tx.query('SELECT * FROM teacher_draft_uploads WHERE asset_id=$1 FOR UPDATE', [assetId]);
      if (!file || file.title !== input.title || file.media_type !== input.mediaType || file.sha256
        || Number(file.byte_length) !== input.offset) throw new StorageError('conflict');
      const offset = input.offset + bytes.length;
      if (bytes.length) {
        await tx.query('INSERT INTO teacher_draft_upload_parts VALUES($1,$2,$3)', [assetId,input.offset,resourceId]);
        await tx.reference(`draft-material-part:${assetId}:${input.offset}`, resourceId);
      }
      if (!input.complete) {
        await tx.query('UPDATE teacher_draft_uploads SET byte_length=$2 WHERE asset_id=$1', [assetId,offset]);
        return { offset };
      }
      const { rows } = await tx.query('SELECT resource_id FROM teacher_draft_upload_parts WHERE asset_id=$1 ORDER BY part_offset', [assetId]);
      const hash = createHash('sha256');
      for (const row of rows) hash.update(await storage.readResource(String(row.resource_id)));
      const sha256 = hash.digest('hex');
      await tx.query('UPDATE teacher_draft_uploads SET byte_length=$2,sha256=$3 WHERE asset_id=$1', [assetId,offset,sha256]);
      await tx.reference('draft-material:' + assetId, assetId);
      return { offset, material: teacherCourseFileSchema.parse({ assetId, title: input.title, mediaType: input.mediaType,
        byteLength: offset, sha256 }) };
    })).result;
  }

  async function metadata(assetId: string) {
    const { rows: [file] } = await storage.read(`SELECT draft_id,title,media_type,byte_length,sha256
      FROM teacher_draft_uploads WHERE asset_id=$1 AND sha256 IS NOT NULL`, [assetId]);
    return file ? { draftId: String(file.draft_id), material: teacherCourseFileSchema.parse({ assetId, title: file.title,
      mediaType: file.media_type, byteLength: Number(file.byte_length), sha256: file.sha256 }) } : null;
  }

  async function part(assetId: string, offset: number) {
    if (await metadata(assetId)) {
      const { rows: [row] } = await storage.read(
        'SELECT resource_id FROM teacher_draft_upload_parts WHERE asset_id=$1 AND part_offset=$2', [assetId, offset]);
      if (!row) throw new StorageError('missing');
      return storage.readResource(String(row.resource_id));
    }
    const bytes = await storage.readResource(assetId);
    const part = bytes.subarray(offset, Math.min(offset + 1024 * 1024, bytes.byteLength));
    if (!part.byteLength) throw new StorageError('missing');
    return part;
  }

  async function read(assetId: string) {
    if (!await metadata(assetId)) return storage.readResource(assetId);
    const { rows } = await storage.read('SELECT resource_id FROM teacher_draft_upload_parts WHERE asset_id=$1 ORDER BY part_offset', [assetId]);
    const buffers = [];
    for (const row of rows) buffers.push(await storage.readResource(String(row.resource_id)));
    return Buffer.concat(buffers);
  }

  async function deduplicate(draftId: string, material: { assetId: string; sha256: string; byteLength: number }) {
    const bytes = await read(material.assetId);
    if (bytes.byteLength !== material.byteLength || createHash('sha256').update(bytes).digest('hex') !== material.sha256)
      throw new StorageError('corrupt');
    const resourceId = contentResourceId(material.sha256, material.byteLength);
    const resource = await storage.stageResource({ uploadId: resourceId,
      scope: 'course-content/' + draftId, bytes,
      mediaType: 'application/octet-stream', contentVersion: 1 });
    if (resource.resourceId !== resourceId || resource.byteLength !== material.byteLength
      || resource.sha256 !== material.sha256) throw new StorageError('corrupt');
    return resourceId;
  }

  return { append, metadata, part, read, deduplicate };
}
