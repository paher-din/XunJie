import { createHash } from 'node:crypto';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import { sameAgentSubject } from '@xunjie/contracts/agent-service';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { LearningActivity } from '@xunjie/contracts/learning-data';
import type { CourseMaterialContent } from '@xunjie/contracts/courses';
import type { MaterialSourceRef } from '@xunjie/contracts/personal-materials';
import type { PdfMaterials } from './pdf-materials.js';
import type { PersonalMaterials } from './personal-materials.js';
import { materialFormat } from './material-extraction.js';

export interface WorkspaceIndexOwner {
  open(identity: SpaceIdentity, id: string): Promise<LearningActivity>;
  materials: Pick<PersonalMaterials<string>, 'list' | 'original'>;
  pdf: Pick<PdfMaterials<string>, 'list' | 'original'>;
  readMaterial(who: SpaceIdentity, releaseId: string, materialId: string): Promise<CourseMaterialContent>;
}
export interface IndexSource {
  key: string;
  ref: MaterialSourceRef;
  format: ReturnType<typeof materialFormat>;
  bytes: number;
  read(): Promise<string | Uint8Array>;
}
export async function workspaceIndexSources(owner: WorkspaceIndexOwner, who: SpaceIdentity, id: string) {
  const activity = await owner.open(who, id);
  if (!sameAgentSubject(activity.identity, who) || activity.activityId !== id || activity.status !== 'open' || activity.purpose === 'preview')
    throw new StorageError('forbidden');
  const [notes, pdfs] = await Promise.all([owner.materials.list(who, id), owner.pdf.list(who, id)]);
  const result: IndexSource[] = [];
  function add(ref: MaterialSourceRef, type: string, bytes: number, read: IndexSource['read']) {
    result.push({ key: canonicalDigest(ref), ref, bytes, format: materialFormat(ref.label!, type), read });
  }
  const releaseId = activity.course?.releaseId;
  if (releaseId) for (const material of activity.course!.materials) {
    const { materialId, sha256, byteLength, title, mediaType } = material;
    add({ kind: 'course-material', id: materialId, label: title, version: sha256, sha256, materialId, releaseId }, mediaType, byteLength, async () => {
      const fixed = await owner.readMaterial(who, releaseId, materialId);
      if (fixed.materialId !== materialId || fixed.sha256 !== sha256 || fixed.byteLength !== byteLength) throw new StorageError('identity-conflict');
      const bytes = Buffer.from(fixed.contentBase64, 'base64');
      if (bytes.length !== byteLength || createHash('sha256').update(bytes).digest('hex') !== sha256) throw new StorageError('corrupt');
      return bytes;
    });
  }
  for (const note of notes) {
    if (note.removedAt || note.activityId !== id) continue;
    const version = note.versions.find(v => v.version === note.currentVersion);
    if (!version) throw new StorageError('corrupt');
    const { name, sha256, byteLength, mediaType, materialId } = version;
    add({ kind: 'personal-material', id: materialId, materialId, version: String(version.version), sha256, label: name }, mediaType, byteLength, async () => {
      const fixed = await owner.materials.original(who, id, materialId, version.version);
      if (fixed.material.removedAt || fixed.material.currentVersion !== version.version || fixed.version.sha256 !== sha256)
        throw new StorageError('forbidden');
      return fixed.text;
    });
  }
  for (const pdf of pdfs) {
    // Course PDFs already have an authorized release identity. A retained copy cannot grant additional access.
    if (pdf.removedAt || pdf.courseSource || pdf.activityId !== id) continue;
    add({ kind: 'pdf', id: pdf.documentId, documentId: pdf.documentId, label: pdf.name, version: pdf.sha256, sha256: pdf.sha256 },
      'application/pdf', pdf.byteLength, async () => {
        const fixed = await owner.pdf.original(who, id, pdf.documentId);
        if (fixed.document.removedAt || fixed.document.sha256 !== pdf.sha256) throw new StorageError('forbidden');
        return fixed.bytes;
      });
  }
  return result;
}
