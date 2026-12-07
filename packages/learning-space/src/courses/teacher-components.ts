import { StorageError, type OwnedStorage } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { componentAnyManifestSchema, type ComponentImport } from '@xunjie/contracts/components';
import { teacherActivityPackageSchema, type TeacherActivityTool } from '@xunjie/contracts/teacher-agent';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { CourseRelease } from '@xunjie/contracts/courses';
import { contentResourceId, contentSha256 } from '../content-address.js';

function receiptId(who: SpaceIdentity, courseId: string, id: string, version: number) {
  return operationId(JSON.stringify(['teacher-activity-tool', who.environmentId, who.spaceId, who.principalId, courseId, id, version]));
}

export function fixedTeacherComponent(release: CourseRelease, tool: TeacherActivityTool) {
  const binding = release.components?.find(item => item.key === tool.key && item.configuration.placement
    && item.definition.manifest.componentId === tool.componentId && item.definition.manifest.version === tool.version
    && item.definition.manifest.entry.sha256 === tool.sha256);
  if (!binding) throw new StorageError('missing');
  return binding;
}

/** Draft revisions hold references. The bytes are pinned once per content and retrievable only in the teacher's course. */
export async function storeTeacherComponent(storage: OwnedStorage, who: SpaceIdentity, courseId: string, value: ComponentImport) {
  const { manifest, contentBase64 } = teacherActivityPackageSchema.parse(value);
  const bytes = Buffer.from(contentBase64, 'base64');
  const { sha256, byteLength } = manifest.entry;
  if (bytes.toString('base64') !== contentBase64 || bytes.length !== byteLength || contentSha256(bytes) !== sha256
      || !Buffer.from(bytes.toString('utf8')).equals(bytes)) throw new StorageError('invalid');
  const id = receiptId(who, courseId, manifest.componentId, manifest.version);
  const fingerprint = canonicalDigest(manifest);
  if (!await storage.receipt(id, fingerprint)) {
    const resource = await storage.stageResource({ uploadId: contentResourceId(sha256, byteLength), bytes,
      scope: 'teacher-activity-tool', mediaType: 'application/octet-stream', contentVersion: 1 });
    await storage.request({ requestId: id, fingerprint }, async tx => {
      await tx.reference('teacher-activity-tool:' + id, resource.resourceId);
      return manifest;
    });
  }
  return { componentId: manifest.componentId, version: manifest.version, sha256 };
}

export async function readTeacherComponent(storage: OwnedStorage, who: SpaceIdentity, courseId: string, tool: TeacherActivityTool): Promise<ComponentImport> {
  const receipt = await storage.receipt(receiptId(who, courseId, tool.componentId, tool.version));
  if (!receipt) throw new StorageError('missing');
  const manifest = componentAnyManifestSchema.parse(receipt.result);
  if (manifest.entry.sha256 !== tool.sha256) throw new StorageError('conflict');
  const bytes = await storage.readResource(contentResourceId(tool.sha256, manifest.entry.byteLength));
  if (contentSha256(bytes) !== tool.sha256 || bytes.byteLength !== manifest.entry.byteLength) throw new StorageError('corrupt');
  return { requestId: operationId('teacher-activity-import:' + canonicalDigest(manifest)), manifest, contentBase64: Buffer.from(bytes).toString('base64') };
}
