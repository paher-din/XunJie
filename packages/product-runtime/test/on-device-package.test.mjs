import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { discardModelDownload, readModelPacks, receivedModelBytes, receiveModelPack, unpackModel } from '../dist/on-device-package.js';
import { openOnDeviceInstall } from '../dist/on-device-install.js';
import { createModelStorage, inspectModelFolder, ownedModelDirectory, verifyModelStorage } from '../dist/on-device-location.js';
import { probeOnDeviceModel, unsupportedOnDevicePlatform } from '../dist/on-device-model.js';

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
