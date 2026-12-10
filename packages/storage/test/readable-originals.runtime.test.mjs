import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { createFileBackend, openStorage, provisionStorage } from '@xunjie/storage';
import { contentResourceId } from '@xunjie/storage/identity';
import { createHash } from 'node:crypto';
import { nativeFixture } from './native-fixture.mjs';

test('explicit exposure shares original bytes within one owner and preserves references, backup and collection', async t => {
  const fixture = await nativeFixture();
  t.after(() => fixture.close());
  const migrations = [];
  const root = join(fixture.root, 'objects');
  const readableRoot = join(fixture.root, 'XunJie');
  const id = 'files';
  const owner = { environmentId: randomUUID(), serviceId: randomUUID() };
  const provision = owner => provisionStorage({ admin: fixture.admin, owner, password: randomUUID(), migrations });
  const binding = await provision(owner);
  const open = (binding, backend) => openStorage({ binding, migrations, backend });
  const bytes = Buffer.from('%PDF-1.4\noriginal bytes');
  const stage = (storage, label) => storage.stageResource({
    uploadId: randomUUID(), scope: label, bytes, mediaType: 'application/pdf', contentVersion: 1,
  });
  const privateStorage = await open(binding, createFileBackend({ id, root }));
  let first, second, privateReference, firstObject, secondObject;
  try {
    first = await stage(privateStorage, 'course');
    second = await stage(privateStorage, 'library');
    privateReference = await stage(privateStorage, 'private');
    firstObject = await privateStorage.readResourceObject(first.resourceId);
    secondObject = await privateStorage.readResourceObject(second.resourceId);
    await assert.rejects(privateStorage.exposeResource(first.resourceId, '课件.pdf'), { code: 'incompatible' });
  } finally { await privateStorage.close(); }

  const backend = createFileBackend({ id, root, readableRoot });
  const storage = await open(binding, backend);
  const peer = await open(binding, createFileBackend({ id, root, readableRoot }));
  const other = await open(await provision({ ...owner, serviceId: randomUUID() }), backend);
  const restoredBackend = createFileBackend({ id, root: join(fixture.root, 'restored') });
  const restored = await open(binding, restoredBackend);
  try {
    await assert.rejects(storage.exposeResource(randomUUID(), 'missing.pdf'), { code: 'missing' });
    await assert.rejects(lstat(readableRoot), { code: 'ENOENT' });
    const [firstPath, secondPath] = await Promise.all([
      storage.exposeResource(first.resourceId, '../课件.pdf'),
      peer.exposeResource(second.resourceId, '..\\CON.pdf'),
    ]);
    assert.ok(isAbsolute(firstPath));
    assert.equal(firstPath, secondPath);
    assert.ok(['课件.pdf', '_CON.pdf'].includes(basename(firstPath)));
    assert.deepEqual(relative(readableRoot, firstPath).split(sep).slice(0, 2), [
      'originals', `${first.sha256}-${first.byteLength}`,
    ]);
    assert.equal(await peer.exposeResource(first.resourceId, 'new name.pdf'), firstPath);
    assert.ok(isAbsolute(storage.resourceLocation.readableRoot));
    assert.deepEqual(await readFile(firstPath), bytes);
    await assert.rejects(lstat(join(root, first.locator.key)), { code: 'ENOENT' });
    await assert.rejects(lstat(join(root, second.locator.key)), { code: 'ENOENT' });
    assert.ok(await lstat(join(root, privateReference.locator.key)));
    assert.deepEqual(await storage.readResourceObject(first.resourceId), firstObject);
    assert.deepEqual(await backend.get(second.locator.key), secondObject);
    assert.deepEqual(await storage.resource(first.resourceId), first);
    await backend.put(first.locator.key, firstObject);
    await assert.rejects(lstat(join(root, first.locator.key)), { code: 'ENOENT' });

    const foreign = await stage(other, 'separate owner');
    const foreignPath = await other.exposeResource(foreign.resourceId, 'foreign.pdf');
    assert.notEqual(foreignPath, firstPath);

    const olderThan = new Date(Date.now() + 60_000);
    const collect = (storage, ...resourceIds) => storage.collect({ olderThan, resourceIds });
    await storage.request({ requestId: 'publish', fingerprint: 'v1' }, tx => tx.reference('library', second.resourceId));
    const maintenance = storage.participant();
    await maintenance.closeWrites();
    await maintenance.closeDispatch();
    await storage.snapshot('originals', async ({ manifest }) => {
      assert.deepEqual(new Set(manifest.resources), new Set([first, second, privateReference]));
      await storage.validateManifest(manifest);
      for (const reference of manifest.resources) {
        await restoredBackend.put(reference.locator.key, await storage.readResourceObject(reference.resourceId));
      }
      await restored.validateManifest(manifest);
      assert.deepEqual(await restored.readResourceObject(second.resourceId), secondObject);
    });
    await maintenance.resume();
    await storage.request({ requestId: 'unpublish', fingerprint: 'v1' }, async tx => {
      await tx.unreference('library');
      return {};
    });
    assert.deepEqual(await collect(storage, first.resourceId, second.resourceId), []);
    await storage.releaseBackup('originals');
    assert.deepEqual(await collect(storage, first.resourceId), [first.resourceId]);
    assert.deepEqual(await readFile(firstPath), bytes);
    assert.deepEqual(await collect(storage, second.resourceId), [second.resourceId]);
    await assert.rejects(lstat(firstPath), { code: 'ENOENT' });
    assert.deepEqual(await readFile(foreignPath), bytes);
    assert.deepEqual(await collect(other, foreign.resourceId), [foreign.resourceId]);
    assert.deepEqual(await readdir(join(readableRoot, 'originals')), []);
  } finally {
    await Promise.all([storage.close(), peer.close(), other.close(), restored.close()]);
  }
});

test('a missing desktop content upload can resume with the original write identity', async t => {
  const fixture = await nativeFixture();
  t.after(() => fixture.close());
  const owner = { environmentId: randomUUID(), serviceId: randomUUID() };
  const binding = await provisionStorage({ admin: fixture.admin, owner, password: randomUUID(), migrations: [] });
  const backend = createFileBackend({ id: 'files', root: join(fixture.root, 'objects'), readableRoot: join(fixture.root, 'visible') });
  const bytes = Buffer.from('interrupted skill migration');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const uploadId = contentResourceId(sha256, bytes.length);
  const input = { uploadId, scope: 'content', bytes, mediaType: 'application/octet-stream', contentVersion: 1 };
  const original = await openStorage({ binding, migrations: [], backend: {
    ...backend, async put() { throw Object.assign(new Error('interrupted'), { code: 'unavailable' }); },
  } });
  let pending;
  try {
    await assert.rejects(original.stageResource(input), { code: 'unavailable' });
    const { rows } = await original.read('SELECT reference,state FROM _storage_resources WHERE resource_id=$1', [uploadId]);
    assert.equal(rows[0].state, 'uploading');
    pending = rows[0].reference;
  } finally { await original.close(); }
  const storage = await openStorage({ binding, migrations: [], backend });
  try {
    assert.deepEqual(await storage.stageResource(input), pending);
    const receipt = await storage.request({ requestId: 'read-file', fingerprint: 'same' }, async tx =>
      Buffer.from(await tx.readResource(uploadId)).toString('utf8'));
    assert.equal(receipt.result, bytes.toString());
    const maintenance = storage.participant();
    await maintenance.closeWrites();
    await maintenance.closeDispatch();
    await maintenance.drain();
  } finally { await storage.close(); }
});
