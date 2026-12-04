import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktopConfiguration, validateDesktopProduct } from './package-desktop.mjs';
import { sha256 } from './package-product.mjs';

test('desktop payload validation catches browser entry, missing hashes and changed application bytes', async t => {
  const product = await mkdtemp(join(tmpdir(), 'xunjie-desktop-payload-'));
  t.after(() => rm(product, { recursive: true, force: true }));
  for (const name of ['app', 'dist-home', 'web', 'resources/node', 'resources/postgres/bin']) await mkdir(join(product, name), { recursive: true });
  await writeFile(join(product, 'resources/node/node.exe'), 'node');
  const files = { 'app/cli.js': 'cli', 'dist-home/personal-home.cjs': 'module.exports = {}',
    'web/index.html': '<html></html>', 'package.json': '{}',
    'resources.json': JSON.stringify({ nodePath: 'resources/node/node.exe', postgresBin: 'resources/postgres/bin' }) };
  const entryHashes = {};
  for (const [name, bytes] of Object.entries(files)) {
    await writeFile(join(product, name), bytes);
    entryHashes[name] = { sha256: await sha256(join(product, name)) };
  }
  const manifest = { platform: 'win32-x64', profile: 'full', entry: 'desktop', entryHashes };
  const save = () => writeFile(join(product, 'distribution.json'), JSON.stringify(manifest));
  await save();
  await validateDesktopProduct(product, 'win32-x64');
  await assert.rejects(validateDesktopProduct(product, 'darwin-arm64'), /selected platform/);
  await writeFile(join(product, 'xunjie.cmd'), 'launcher');
  await assert.rejects(validateDesktopProduct(product, 'win32-x64'), /browser launcher/);
  await rm(join(product, 'xunjie.cmd'));
  manifest.entry = 'browser';
  await save();
  await assert.rejects(validateDesktopProduct(product, 'win32-x64'), /selected platform/);
  manifest.entry = 'desktop';
  const originalHash = entryHashes['web/index.html'];
  delete entryHashes['web/index.html'];
  await save();
  await assert.rejects(validateDesktopProduct(product, 'win32-x64'), /Missing payload hash/);
  entryHashes['web/index.html'] = originalHash;
  await save();
  await writeFile(join(product, 'app/cli.js'), 'modified');
  await assert.rejects(validateDesktopProduct(product, 'win32-x64'), /hash mismatch/);
});

test('installer configuration keeps the runtime outside ASAR and preserves user data', () => {
  const config = desktopConfiguration({ app: '/host', product: '/product', output: '/output', electronVersion: '45.5.0' });
  assert.deepEqual(config.extraResources, [{ from: '/product', to: 'xunjie', filter: ['**/*'] }]);
  assert.equal(config.nsis.perMachine, false);
  assert.equal(config.nsis.allowElevation, false);
  assert.equal(config.nsis.deleteAppDataOnUninstall, false);
  assert.equal(config.mac.minimumSystemVersion, '15.0');
  assert.deepEqual(config.mac.target, [{ target: 'dmg', arch: ['arm64'] }]);
  assert.deepEqual(config.win.target, [{ target: 'nsis', arch: ['x64'] }]);
});
