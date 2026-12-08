import { StorageError, type OwnedStorage } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import {
  componentAnyManifestSchema,
  componentImportSchema,
  manifestAlgorithm,
  manifestDependencies,
  runtimeAdapter,
  type ComponentImport,
} from '@xunjie/contracts/components';
import { teacherComponentPackageSchema, type TeacherActivityTool } from '@xunjie/contracts/teacher-agent';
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

function decodeResource(base64: string, expected: { sha256: string; byteLength: number }, utf8 = false) {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.toString('base64') !== base64 || bytes.length !== expected.byteLength || contentSha256(bytes) !== expected.sha256
    || (utf8 && !Buffer.from(bytes.toString('utf8')).equals(bytes))) {
    throw new StorageError('invalid');
  }
  return bytes;
}

/** Draft revisions hold references. Bytes are pinned once per content and retrievable only in the teacher's course. */
export async function storeTeacherComponent(storage: OwnedStorage, who: SpaceIdentity, courseId: string, value: ComponentImport) {
  const parsed = teacherComponentPackageSchema.parse(value);
  const { manifest, contentBase64 } = parsed;
  const entryBytes = decodeResource(contentBase64, manifest.entry, true);
  const extraUploads: { slot: string; bytes: Buffer; sha256: string; byteLength: number }[] = [];

  const algo = manifestAlgorithm(manifest);
  if (algo) {
    if (parsed.algorithmBase64 === undefined) throw new StorageError('invalid');
    extraUploads.push({
      slot: 'algorithm',
      bytes: decodeResource(parsed.algorithmBase64, algo.resource, false),
      sha256: algo.resource.sha256,
      byteLength: algo.resource.byteLength,
    });
  }
  const submittedDeps = new Map((parsed.dependencies ?? []).map(item => [item.resourceId, item.contentBase64]));
  for (const dep of manifestDependencies(manifest)) {
    const base64 = submittedDeps.get(dep.resourceId);
    if (base64 === undefined) throw new StorageError('invalid');
    extraUploads.push({
      slot: `dependency:${dep.dependencyId}`,
      bytes: decodeResource(base64, dep, true),
      sha256: dep.sha256,
      byteLength: dep.byteLength,
    });
  }
  const submittedRuntime = new Map((parsed.runtimeResources ?? []).map(item => [item.resourceId, item.contentBase64]));
  const runtime = runtimeAdapter(manifest);
  if (runtime) {
    for (const res of runtime.resources) {
      const base64 = submittedRuntime.get(res.resourceId);
      if (base64 === undefined) throw new StorageError('invalid');
      extraUploads.push({
        slot: `runtime:${res.path}`,
        bytes: decodeResource(base64, res, res.mediaType === 'text/javascript' || res.mediaType === 'application/json' || res.mediaType === 'text/plain'),
        sha256: res.sha256,
        byteLength: res.byteLength,
      });
    }
  }

  const id = receiptId(who, courseId, manifest.componentId, manifest.version);
  const fingerprint = canonicalDigest(manifest);
  if (!await storage.receipt(id, fingerprint)) {
    const resource = await storage.stageResource({ uploadId: contentResourceId(manifest.entry.sha256, manifest.entry.byteLength), bytes: entryBytes,
      scope: 'teacher-activity-tool', mediaType: 'application/octet-stream', contentVersion: 1 });
    const extraStaged = await Promise.all(extraUploads.map(async item => ({
      slot: item.slot,
      staged: await storage.stageResource({ uploadId: contentResourceId(item.sha256, item.byteLength), bytes: item.bytes,
        scope: 'teacher-activity-tool', mediaType: 'application/octet-stream', contentVersion: 1 }),
    })));
    await storage.request({ requestId: id, fingerprint }, async tx => {
      await tx.reference('teacher-activity-tool:' + id, resource.resourceId);
      for (const item of extraStaged) {
        await tx.reference(`teacher-activity-tool:${id}:${item.slot}`, item.staged.resourceId);
      }
      return manifest;
    });
  }
  return { componentId: manifest.componentId, version: manifest.version, sha256: manifest.entry.sha256 };
}

async function readCheckedResource(storage: OwnedStorage, sha256: string, byteLength: number): Promise<string> {
  const bytes = await storage.readResource(contentResourceId(sha256, byteLength));
  if (contentSha256(bytes) !== sha256 || bytes.byteLength !== byteLength) throw new StorageError('corrupt');
  return Buffer.from(bytes).toString('base64');
}

export async function readTeacherComponent(storage: OwnedStorage, who: SpaceIdentity, courseId: string, tool: TeacherActivityTool): Promise<ComponentImport> {
  const receipt = await storage.receipt(receiptId(who, courseId, tool.componentId, tool.version));
  if (!receipt) throw new StorageError('missing');
  const manifest = componentAnyManifestSchema.parse(receipt.result);
  if (manifest.entry.sha256 !== tool.sha256) throw new StorageError('conflict');
  const contentBase64 = await readCheckedResource(storage, tool.sha256, manifest.entry.byteLength);
  const algo = manifestAlgorithm(manifest);
  const algorithmBase64 = algo ? await readCheckedResource(storage, algo.resource.sha256, algo.resource.byteLength) : undefined;
  const deps = manifestDependencies(manifest);
  const dependencies = deps.length ? await Promise.all(deps.map(async dep => ({
    resourceId: dep.resourceId,
    contentBase64: await readCheckedResource(storage, dep.sha256, dep.byteLength),
  }))) : undefined;
  const runtime = runtimeAdapter(manifest);
  const runtimeResources = runtime ? await Promise.all(runtime.resources.map(async res => ({
    resourceId: res.resourceId,
    contentBase64: await readCheckedResource(storage, res.sha256, res.byteLength),
  }))) : undefined;
  return componentImportSchema.parse({
    requestId: operationId('teacher-activity-import:' + canonicalDigest(manifest)),
    manifest,
    contentBase64,
    ...(algorithmBase64 !== undefined ? { algorithmBase64 } : {}),
    ...(dependencies ? { dependencies } : {}),
    ...(runtimeResources ? { runtimeResources } : {}),
  });
}
