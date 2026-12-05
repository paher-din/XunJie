import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktopConfiguration, installPayloadScript, validateDesktopProduct } from './package-desktop.mjs';
import { modelCatalogPath, modelMediaFiles, sha256 } from './package-product.mjs';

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
  await assert.rejects(validateDesktopProduct(product, 'win32-x64'), /model catalog/);
  const resources = { ...JSON.parse(files['resources.json']), localModelCatalog: modelCatalogPath };
  await writeFile(join(product, 'resources.json'), JSON.stringify(resources));
  entryHashes['resources.json'] = { sha256: await sha256(join(product, 'resources.json')) };
  await mkdir(join(product, 'resources/local-models'));
  const profiles = ['gguf', 'cuda'].map(backend => ({ backend, bytes: 1, unpackedBytes: 2,
    sha256: (backend === 'gguf' ? '1' : '2').repeat(64), url: 'https://models.example/' + backend }));
  async function saveCatalog(profiles) {
    await writeFile(join(product, modelCatalogPath), JSON.stringify({ version: 1, profiles }));
    entryHashes[modelCatalogPath] = { sha256: await sha256(join(product, modelCatalogPath)) };
    await save();
  }
  await saveCatalog(profiles.slice(1));
  await assert.rejects(validateDesktopProduct(product, 'win32-x64'), /GGUF and CUDA/);
  const { url, ...cpu } = profiles[0];
  const hostedCpu = { ...cpu, bytes: 2, parts: [
    { kind: 'runtime', url: 'https://models.example/gguf-runtime.zip', sha256: '3'.repeat(64), bytes: 1 },
    { kind: 'weight', name: 'language-Q4_K_M.gguf', sha256: '4'.repeat(64), bytes: 1, url },
  ] };
  // The runtime is hosted, so a desktop installer carries only the catalog and downloads it on demand.
  await saveCatalog([hostedCpu, profiles[1]]);
  await validateDesktopProduct(product, 'win32-x64');
  assert.deepEqual(modelMediaFiles(hostedCpu, true), []);
  assert.equal(modelMediaFiles(hostedCpu, false).length, 1);
  // A catalog that still asks for offline runtime media cannot be published as the online desktop installer.
  await saveCatalog([{ ...hostedCpu, parts: [{ kind: 'runtime', sha256: '3'.repeat(64), bytes: 1 }, hostedCpu.parts[1]] }, profiles[1]]);
  await assert.rejects(validateDesktopProduct(product, 'win32-x64'), /hosted model runtime/);
  await saveCatalog([hostedCpu, profiles[1]]);
  // Even a stray archive in the payload is a packaging bug, not a fallback.
  const runtimeZip = join(product, `resources/local-models/${'3'.repeat(64)}.zip`);
  await writeFile(runtimeZip, 'runtime');
  entryHashes[`resources/local-models/${'3'.repeat(64)}.zip`] = { sha256: await sha256(runtimeZip) };
  await save();
  await assert.rejects(validateDesktopProduct(product, 'win32-x64'), /must not bundle/);
  await rm(runtimeZip);
  delete entryHashes[`resources/local-models/${'3'.repeat(64)}.zip`];
  await save();
  await saveCatalog(profiles);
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

test('the Windows installer renames its payload into the digest-named release store', () => {
  const digest = 'a'.repeat(64);
  const script = installPayloadScript(digest);
  assert.match(script, new RegExp(`!define XJ_RELEASE_DIGEST "${digest}"`));
  assert.match(script, /!macro customInstall/);
  assert.match(script, /Rename "\$INSTDIR\\resources\\xunjie" "\$0\\\$\{XJ_RELEASE_DIGEST\}\.incoming"/);
  assert.match(script, /StrCpy \$0 "\$LOCALAPPDATA\\XunJie\\environments\\desktop-resources\\default"/);
  assert.doesNotMatch(script, /\\\$\{(?:If|FileExists|EndIf)\}/, 'LogicLib directives must not be escaped');
});
