import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { stageBundle } = require('../../../apps/desktop/runtime.cjs');

const sha256 = async path => createHash('sha256').update(await readFile(path)).digest('hex');

async function payload(directory) {
  for (const name of ['app', 'web', 'resources/node']) await mkdir(join(directory, name), { recursive: true });
  const files = { 'app/cli.js': '#!/usr/bin/env node\n', 'web/index.html': '<html></html>', 'resources/node/node': 'node' };
  const entryHashes = {};
  for (const [name, bytes] of Object.entries(files)) {
    await writeFile(join(directory, name), bytes);
    entryHashes[name] = { sha256: await sha256(join(directory, name)) };
  }
  await writeFile(join(directory, 'resources.json'), JSON.stringify({ nodePath: 'resources/node/node', nodeVersion: '24.21.0', webRoot: 'web' }));
  entryHashes['resources.json'] = { sha256: await sha256(join(directory, 'resources.json')) };
  const distribution = { formatVersion: 1, profile: 'full', platform: `${process.platform}-${process.arch}`, entryHashes, resources: [] };
  await writeFile(join(directory, 'distribution.json'), JSON.stringify(distribution));
  return { distribution, digest: await sha256(join(directory, 'distribution.json')) };
}

test('a fresh payload is copied once, verified once and published under its manifest digest', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xunjie-bundle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'product');
  await mkdir(source);
  const { digest } = await payload(source);
  const versions = join(dir, 'store');

  const bundle = await stageBundle(source, versions, undefined);
  assert.equal(bundle.verification, 'published');
  assert.equal(bundle.node, join(versions, digest, 'resources/node/node'));
  assert.equal(bundle.web, join(versions, digest, 'web'));
  assert.equal(JSON.parse(await readFile(join(versions, digest, 'verified.json'), 'utf8')).digest, digest);
  assert.deepEqual((await readdir(versions)).filter(name => name.startsWith('.staging-')), []);
});

test('reopening checks identity metadata, and any change falls back to full hashes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xunjie-bundle-reopen-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'product');
  await mkdir(source);
  const { digest } = await payload(source);
  const versions = join(dir, 'store');
  await stageBundle(source, versions, undefined);

  assert.equal((await stageBundle(source, versions, undefined)).verification, 'reused');

  // A changed modification time no longer proves the bytes are the published
  // ones. Entry files the window loads are hashed instead and need no record.
  const executable = join(versions, digest, 'resources/node/node');
  const later = new Date(Date.now() + 60_000);
  await utimes(executable, later, later);
  assert.equal((await stageBundle(source, versions, undefined)).verification, 'full');

  // Unchanged bytes with a fresh record stay on the cheap path.
  assert.equal((await stageBundle(source, versions, undefined)).verification, 'reused');

  // Modified bytes with their published change time restored are still caught,
  // because the window's own entry files are hashed on every reopen.
  const record = JSON.parse(await readFile(join(versions, digest, 'verified.json'), 'utf8'));
  const target = join(versions, digest, 'web/index.html');
  const original = await readFile(target, 'utf8');
  await writeFile(target, original.replace('html', 'HTML'));
  const [size, mtimeMs] = record.entries['web/index.html'];
  assert.equal(Buffer.byteLength(original.replace('html', 'HTML')), size);
  await utimes(target, new Date(mtimeMs), new Date(mtimeMs));
  await assert.rejects(stageBundle(source, versions, undefined), /校验失败/);
});

test('the installer payload is adopted without copying and published atomically', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xunjie-bundle-incoming-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const versions = join(dir, 'store');
  await mkdir(versions, { recursive: true });
  // The NSIS installer has already renamed the extracted payload here, and the
  // install directory no longer carries a payload at all.
  const incoming = join(versions, 'incoming');
  await mkdir(incoming, { recursive: true });
  const { digest } = await payload(incoming);
  const named = join(versions, `${digest}.incoming`);
  await rename(incoming, named);

  const bundle = await stageBundle(undefined, versions, { store: versions, digest });
  assert.equal(bundle.verification, 'published');
  assert.equal(bundle.manifestPath, join(versions, digest, 'resources.json'));
  assert.deepEqual((await readdir(versions)).filter(name => name.endsWith('.incoming')), []);
});

test('a tampered manifest is refused before publication', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xunjie-bundle-tampered-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'product');
  await mkdir(source);
  await payload(source);
  await writeFile(join(source, 'web/index.html'), '<html>changed</html>');
  await assert.rejects(stageBundle(source, join(dir, 'store'), undefined), /校验失败/);
  assert.deepEqual((await readdir(join(dir, 'store'))).filter(name => !name.startsWith('.staging-')), []);
});
