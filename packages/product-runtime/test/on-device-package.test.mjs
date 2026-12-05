import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { discardModelDownload, readModelPacks, receivedModelBytes, receiveModelPack, unpackModel } from '../dist/on-device-package.js';
import { openOnDeviceInstall } from '../dist/on-device-install.js';
import { createModelStorage, inspectModelFolder, ownedModelDirectory, verifyModelStorage } from '../dist/on-device-location.js';
import { modelDownloadBytes, probeOnDeviceModel, unsupportedOnDevicePlatform } from '../dist/on-device-model.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'xj-model-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const payload = Buffer.from('model package transfer fixture');
  const pack = { backend: 'gguf', bytes: payload.length, unpackedBytes: 120,
    sha256: createHash('sha256').update(payload).digest('hex') };
  const install = join(root, 'install'), catalog = join(root, 'catalog.json');
  await mkdir(install);
  await writeFile(catalog, JSON.stringify({ version: 1, profiles: [pack] }));
  return { payload, pack, install, catalog, media: join(root, pack.sha256 + '.zip'),
    partial: join(install, pack.sha256 + '.part'), signal: new AbortController().signal };
}

test('resumes an offline package at the persisted byte offset', async t => {
  const { pack, payload, catalog, install, partial, media, signal } = await fixture(t);
  assert.deepEqual(await readModelPacks(catalog), [pack]);
  await writeFile(media, payload);
  await writeFile(partial, payload.subarray(0, 4));
  await receiveModelPack(pack, catalog, install, signal);
  assert.deepEqual(await readFile(partial), payload);
});

test('discards a damaged package before extracting executable files', async t => {
  const { pack, payload, catalog, install, partial, media, signal } = await fixture(t);
  await writeFile(media, Buffer.alloc(payload.length));
  await receiveModelPack(pack, catalog, install, signal);
  await assert.rejects(unpackModel(pack, install, signal), /校验失败/);
  await assert.rejects(stat(partial), { code: 'ENOENT' });
  await assert.rejects(stat(join(install, pack.sha256)), { code: 'ENOENT' });
});

test('resumes the selected online weight across an HTTPS redirect and keeps the bundled runtime', async t => {
  const { pack, catalog, install, media, payload, signal } = await fixture(t);
  await writeFile(media, payload);
  const weight = Buffer.from('pinned model weights');
  const sha256 = createHash('sha256').update(weight).digest('hex');
  const recipe = { ...pack, sha256: '3'.repeat(64), bytes: payload.length + weight.length, parts: [
    { kind: 'runtime', sha256: pack.sha256, bytes: payload.length },
    { kind: 'weight', name: 'language-Q4_K_M.gguf', url: 'https://models.example/revision/weight', sha256, bytes: weight.length },
  ] };
  const partial = join(install, recipe.sha256 + '.part');
  await mkdir(partial);
  await writeFile(join(partial, sha256), weight.subarray(0, 3));
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requested.push(String(url));
    assert.equal(options.headers.Range, 'bytes=3-');
    if (requested.length === 1) return new Response(null, { status: 302, headers: { location: 'https://cdn.example/weights' } });
    return new Response(weight.subarray(3), { status: 206, headers: { 'content-range': `bytes 3-${weight.length - 1}/${weight.length}` } });
  });
  await receiveModelPack(recipe, catalog, install, signal);
  assert.equal(await receivedModelBytes(recipe, install), recipe.bytes);
  assert.deepEqual(await readFile(join(partial, sha256)), weight);
  assert.deepEqual(await readFile(join(partial, pack.sha256)), payload);
  assert.deepEqual(requested, [recipe.parts[1].url, 'https://cdn.example/weights']);
  await discardModelDownload(recipe, install);
  assert.equal(await receivedModelBytes(recipe, install), 0);
});

test('resumes an online-hosted runtime and weight across HTTPS redirects without local media', async t => {
  const { pack, catalog, install, payload, signal } = await fixture(t);
  const weight = Buffer.from('pinned model weights');
  const weightSha = createHash('sha256').update(weight).digest('hex');
  const recipe = { ...pack, sha256: '5'.repeat(64), bytes: payload.length + weight.length, parts: [
    { kind: 'runtime', url: 'https://models.example/revision/runtime.zip', sha256: pack.sha256, bytes: payload.length },
    { kind: 'weight', name: 'language-Q4_K_M.gguf', url: 'https://models.example/revision/weight', sha256: weightSha, bytes: weight.length },
  ] };
  const partial = join(install, recipe.sha256 + '.part');
  await mkdir(partial);
  await writeFile(join(partial, pack.sha256), payload.subarray(0, 5));
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requested.push([String(url), options.headers.Range ?? null]);
    if (String(url) === recipe.parts[0].url) {
      return new Response(null, { status: 302, headers: { location: 'https://cdn.example/runtime.zip' } });
    }
    if (String(url) === 'https://cdn.example/runtime.zip') {
      assert.equal(options.headers.Range, 'bytes=5-');
      return new Response(payload.subarray(5), { status: 206, headers: { 'content-range': `bytes 5-${payload.length - 1}/${payload.length}` } });
    }
    if (String(url) === recipe.parts[1].url) {
      return new Response(null, { status: 302, headers: { location: 'https://cdn.example/weights' } });
    }
    assert.equal(String(url), 'https://cdn.example/weights');
    return new Response(weight, { status: 200 });
  });
  await receiveModelPack(recipe, catalog, install, signal);
  assert.equal(await receivedModelBytes(recipe, install), recipe.bytes);
  assert.deepEqual(await readFile(join(partial, pack.sha256)), payload);
  assert.deepEqual(await readFile(join(partial, weightSha)), weight);
  assert.deepEqual(requested, [
    [recipe.parts[0].url, 'bytes=5-'],
    ['https://cdn.example/runtime.zip', 'bytes=5-'],
    [recipe.parts[1].url, null],
    ['https://cdn.example/weights', null],
  ]);
  await discardModelDownload(recipe, install);
  assert.equal(await receivedModelBytes(recipe, install), 0);
});

test('calculates modelDownloadBytes based on whether runtime is hosted online', () => {
  const runtime = { kind: 'runtime', sha256: 'a'.repeat(64), bytes: 100 };
  const weight = { kind: 'weight', name: 'language-Q4_K_M.gguf', url: 'https://models.example/w', sha256: 'b'.repeat(64), bytes: 250 };
  const pytorch = { kind: 'pytorch', url: 'https://models.example/torch.whl', sha256: 'c'.repeat(64), bytes: 400 };
  assert.equal(modelDownloadBytes({ backend: 'gguf', sha256: 'd'.repeat(64), bytes: 350, unpackedBytes: 500, parts: [runtime, weight] }), 250);
  assert.equal(modelDownloadBytes({
    backend: 'cuda', sha256: 'e'.repeat(64), bytes: 750, unpackedBytes: 900,
    parts: [{ ...runtime, url: 'https://models.example/runtime.zip' }, weight, pytorch],
  }), 750);
  assert.equal(modelDownloadBytes({ backend: 'gguf', sha256: 'f'.repeat(64), bytes: 123, unpackedBytes: 456 }), 123);
});

test('retains a partial when the media is missing or an HTTPS range is invalid', async t => {
  const { pack, payload, catalog, install, partial, signal } = await fixture(t);
  const prefix = payload.subarray(0, 4);
  await writeFile(partial, prefix);
  await assert.rejects(receiveModelPack(pack, catalog, install, signal), /安装介质/);
  const remote = { ...pack, url: 'https://models.example/model.zip' };
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.headers.Range, 'bytes=4-');
    return new Response(payload, { status: 206 });
  });
  await assert.rejects(receiveModelPack(remote, catalog, install, signal), /下载暂时不可用/);
  assert.deepEqual(await readFile(partial), prefix);
  fetch.mock.mockImplementation(async () => new Response(payload, { status: 200 }));
  await receiveModelPack(remote, catalog, install, signal);
  assert.deepEqual(await readFile(partial), payload);
});

test('refuses insufficient disk space before creating a download', async t => {
  const { pack, catalog, install, partial, signal } = await fixture(t);
  await assert.rejects(receiveModelPack({ ...pack, unpackedBytes: Number.MAX_SAFE_INTEGER }, catalog, install, signal), /空间不足/);
  await assert.rejects(stat(partial), { code: 'ENOENT' });
});

test('remembers the chosen new folder without creating it and refuses a stale start', { skip: process.platform !== 'win32' }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'xj-model-choice-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const destination = join(root, '课程 模型'), workspace = join(root, 'workspace');
  await mkdir(workspace);
  const id = { kind: 'personal', name: '测试', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const installation = await openOnDeviceInstall(workspace, undefined, {});
  const initial = await installation.snapshot(id);
  const parent = await installation.browse(id, { path: root });
  assert(parent.folders.includes('workspace'));
  const preview = await installation.browse(id, { path: destination });
  assert.equal(preview.exists, false);
  assert.equal(preview.parent, root);
  assert(preview.freeBytes > 0);
  await installation.command(id, { action: 'location', path: destination });
  assert.equal((await installation.snapshot(id)).phase, 'idle');
  await assert.rejects(stat(destination), { code: 'ENOENT' });
  await assert.rejects(installation.command(id, { action: 'start', path: initial.location.path }), { code: 'conflict' });
  await installation.close();
  const reopened = await openOnDeviceInstall(workspace, undefined, {});
  assert.equal((await reopened.snapshot(id)).location.path, destination);
  await reopened.close();
});

test('keeps user files separate and detects replacement of the model directory', { skip: process.platform !== 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'xj-model-owned-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const parent = join(root, '我的模型');
  const id = randomUUID(), directory = ownedModelDirectory(parent, id);
  const storage = await createModelStorage(parent, id);
  await writeFile(join(parent, '保留.txt'), 'keep');
  assert.equal(await verifyModelStorage(storage, id), directory);
  await assert.rejects(createModelStorage(parent, id), { code: 'EEXIST' });
  await rename(directory, join(parent, 'moved'));
  await mkdir(directory);
  await assert.rejects(verifyModelStorage(storage, id), /原下载位置/);
  assert.equal(await readFile(join(parent, '保留.txt'), 'utf8'), 'keep');
  await assert.rejects(inspectModelFolder('relative', true), { code: 'invalid' });
  await assert.rejects(inspectModelFolder(join(parent, '保留.txt'), false), { code: 'invalid' });
});

test('reports unsupported platform for macOS and other non-Windows-x64 hosts', async () => {
  assert.deepEqual(unsupportedOnDevicePlatform('darwin', 'arm64', 'arm64'), { status: 'unsupported', platform: 'darwin' });
  assert.deepEqual(unsupportedOnDevicePlatform('darwin', 'x64', 'x86_64'), { status: 'unsupported', platform: 'darwin' });
  assert.deepEqual(unsupportedOnDevicePlatform('linux', 'x64', 'x86_64'), { status: 'unsupported', platform: 'linux' });
  assert.deepEqual(unsupportedOnDevicePlatform('win32', 'arm64', 'arm64'), { status: 'unsupported', platform: 'win32' });
  assert.equal(unsupportedOnDevicePlatform('win32', 'x64', 'x86_64'), null);
  if (process.platform !== 'win32') {
    const expectedPlatform = process.platform === 'darwin' || process.platform === 'linux' ? process.platform : 'other';
    assert.deepEqual(await probeOnDeviceModel(tmpdir()), { status: 'unsupported', platform: expectedPlatform });
  }
});

test('recovers a committed uninstall before launching the model again', async t => {
  const { pack, install: root } = await fixture(t);
  const directory = join(root, 'on-device-model'), id = randomUUID();
  const identity = { kind: 'personal', name: '测试', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  await mkdir(directory);
  for (const suffix of ['', '.part', '.unpacking']) {
    const artifact = join(directory, pack.sha256 + suffix);
    await mkdir(artifact);
    await writeFile(join(artifact, 'payload'), 'installed bytes');
  }
  await writeFile(join(directory, 'location.json'), JSON.stringify(directory));
  await writeFile(join(directory, 'install.json'), JSON.stringify({ identity, connectionId: id, pack, port: 0, phase: 'ready', selectionVersion: null }));
  const models = { providers: { async installationRemoval(owner, providerId) {
    assert.deepEqual(owner, identity); assert.equal(providerId, id); return 'requested';
  } } };
  const installation = await openOnDeviceInstall(root, undefined, models);
  t.after(() => installation.close());
  assert.equal((await installation.snapshot(identity)).phase, 'idle');
  for (const name of [pack.sha256, pack.sha256 + '.part', pack.sha256 + '.unpacking', 'install.json'])
    await assert.rejects(stat(join(directory, name)), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(join(directory, 'location.json'), 'utf8')), directory);
});

test('retries file cleanup on the original custom disk without touching a replacement folder', { skip: process.platform !== 'win32' }, async t => {
  const { pack, install: root } = await fixture(t);
  const directory = join(root, 'on-device-model'), parent = join(root, '模型'), id = randomUUID();
  const identity = { kind: 'personal', name: '测试', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const scope = [identity.environmentId, identity.spaceId, identity.principalId].join('.');
  const storage = await createModelStorage(parent, id), owned = ownedModelDirectory(parent, id), moved = join(parent, 'moved');
  await mkdir(directory);
  await writeFile(join(directory, 'install.json'), JSON.stringify({ identity, connectionId: id, pack, storage, port: 0, phase: 'paused', selectionVersion: null }));
  await mkdir(join(owned, pack.sha256));
  await writeFile(join(owned, pack.sha256, 'weights'), 'existing model');
  await writeFile(join(parent, '课件.txt'), 'keep');
  let committed = false;
  const models = { providers: { installationRemoval: async () => committed ? 'requested' : null } };
  let installation = await openOnDeviceInstall(root, undefined, models);
  t.after(() => installation.close());
  await installation.reconcileRemoval(scope, id);
  committed = true;
  await installation.reconcileRemoval('another-scope', id);
  await installation.reconcileRemoval(scope, randomUUID());
  assert.equal(await readFile(join(owned, pack.sha256, 'weights'), 'utf8'), 'existing model');
  await rename(owned, moved);
  await mkdir(join(owned, pack.sha256), { recursive: true });
  await writeFile(join(owned, pack.sha256, 'other-model'), 'keep');
  await assert.rejects(installation.reconcileRemoval(scope, id), { code: 'unavailable' });
  assert.equal((await installation.snapshot(identity)).phase, 'removing');
  await installation.close();
  installation = await openOnDeviceInstall(root, undefined, models);
  assert.match((await installation.snapshot(identity)).error, /原安装磁盘/);
  await assert.rejects(installation.command(identity, { action: 'start' }), { code: 'conflict' });
  assert.equal(await readFile(join(owned, pack.sha256, 'other-model'), 'utf8'), 'keep');
  await rename(owned, join(parent, 'other'));
  await rename(moved, owned);
  assert.equal((await installation.command(identity, { action: 'retry-removal' })).phase, 'idle');
  await assert.rejects(stat(owned), { code: 'ENOENT' });
  assert.equal(await readFile(join(parent, '课件.txt'), 'utf8'), 'keep');
  assert.equal(await readFile(join(parent, 'other', pack.sha256, 'other-model'), 'utf8'), 'keep');
});

test('previous configuration-only deletion leaves files available for an explicit, identity-bound cleanup', async t => {
  const { pack, install: root } = await fixture(t);
  const directory = join(root, 'on-device-model'), id = randomUUID();
  const identity = { kind: 'personal', name: '测试', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  await mkdir(join(directory, pack.sha256), { recursive: true });
  const weights = join(directory, pack.sha256, 'weights');
  await writeFile(weights, 'retained');
  await writeFile(join(directory, 'install.json'), JSON.stringify({ identity, connectionId: id, pack, port: 0, phase: 'ready', selectionVersion: null }));
  const installation = await openOnDeviceInstall(root, undefined, { providers: { installationRemoval: async () => 'retained' } });
  t.after(() => installation.close());
  const status = await installation.snapshot(identity);
  assert.equal(status.phase, 'retained'); assert.equal(status.retainedConnectionId, id);
  await assert.rejects(installation.command(identity, { action: 'retry-removal' }), { code: 'conflict' });
  await assert.rejects(installation.command(identity, { action: 'remove-retained-files', connectionId: randomUUID() }), { code: 'conflict' });
  await assert.rejects(installation.command({ ...identity, principalId: randomUUID() }, { action: 'remove-retained-files', connectionId: id }), { code: 'forbidden' });
  assert.equal(await readFile(weights, 'utf8'), 'retained');
  assert.equal((await installation.command(identity, { action: 'remove-retained-files', connectionId: id })).phase, 'idle');
  await assert.rejects(stat(weights), { code: 'ENOENT' });
});
