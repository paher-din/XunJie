import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as packaging from './package-product.mjs';
const { npmCommand } = packaging;

test('main product excludes OCR payloads from bundles and copied resources', () => {
  for (const file of ['resources/components/ocr/worker.py', 'web/assets/PP-OCRv6_rec_small.onnx',
    'app/onnxruntime.dll', 'resources/python313.zip', 'app/xunjie-ocr-win32-x64-0.1.0.zip'])
    assert.throws(() => packaging.assertOcrFreeFiles([file]), /OCR payload/);
  assert.doesNotThrow(() => packaging.assertOcrFreeFiles(['app/product-runtime.js', 'app/pdf-engine-worker.js']));
  const vendor = 'resources/postgres/bin/python.exe';
  assert.throws(() => packaging.assertOcrFreeFiles([vendor]), /OCR payload/);
  assert.doesNotThrow(() => packaging.assertOcrFreeFiles([vendor], new Set([vendor])));
  assert.throws(() => packaging.assertProductionGraph({ inputs: { 'node_modules/onnxruntime-web/index.js': {} }, outputs: {} }), /OCR payload/);
});

test('cross-built products only include the OCR installer and recipe for Windows x64', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xunjie-product-ocr-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const platform of ['darwin-arm64', 'win32-x64']) {
    const { metafile } = await packaging.bundleApplication(join(directory, platform), {
      platform, entryPoints: { runtime: 'packages/product-runtime/src/index.ts' },
    });
    for (const file of ['ocr-component/installer.ts', 'ocr-component/transfer.ts', 'ocr-component/assembly.ts',
      'ocr-component/win-x64-recipe.json', 'learning-http/ocr-http.ts']) {
      assert.equal(Object.hasOwn(metafile.inputs, 'packages/product-runtime/src/' + file), platform === 'win32-x64', platform + ': ' + file);
    }
  }
});

test('Windows packaging verifies the bytes students download before recording the OCR release', async t => {
  const body = Buffer.from('candidate from the release origin');
  const pin = { version: '0.1.0', protocolVersion: 1, archiveBytes: body.length, sha256: createHash('sha256').update(body).digest('hex') };
  let served = body;
  const get = t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname === '/component.zip') return new Response(null, { status: 302, headers: { location: '/asset' } });
    return new Response(served, { headers: { 'content-length': String(served.length) } });
  });
  assert.deepEqual(await packaging.verifyPublishedOcr('', pin), { ...pin, delivery: 'offline-import' });
  await assert.rejects(packaging.verifyPublishedOcr('http://cdn.example.test/component.zip', pin), /stable HTTPS/);
  assert.equal(get.mock.callCount(), 0);
  const url = 'https://cdn.example.test/component.zip';
  const download = { ...pin, delivery: 'verified-download', url };
  assert.deepEqual(await packaging.verifyPublishedOcr(url, pin), download);
  const override = process.env.XUNJIE_OCR_RELEASE_URL;
  delete process.env.XUNJIE_OCR_RELEASE_URL;
  try {
    assert.deepEqual(await packaging.verifyPublishedOcr(undefined, { ...pin, downloadUrl: url }), download);
  } finally {
    if (override !== undefined) process.env.XUNJIE_OCR_RELEASE_URL = override;
  }
  served = Buffer.alloc(body.length);
  await assert.rejects(packaging.verifyPublishedOcr(url, pin), /invalid-package/);
  served = body.subarray(1);
  await assert.rejects(packaging.verifyPublishedOcr(url, pin), /invalid-package/);
});

test('Windows packaging verifies the default assembled bytes and keeps an explicit offline-only build', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.equal(init.headers.Range, 'bytes=2-4');
    return new Response(Buffer.from('OCR'), { status: 206, headers: { 'content-range': 'bytes 2-4/8' } });
  });
  const sha = data => createHash('sha256').update(data).digest('hex');
  const pin = { version: '0.1.1', protocolVersion: 1, archiveBytes: 5, sha256: sha('[OCR]') };
  const layout = { literals: Buffer.from('[]').toString('base64'), chunks: [
    { source: 0, start: 2, bytes: 3, sha256: sha('OCR'), copies: [[1, 0, 3]] },
  ] };
  const assembly = { sources: [{ size: 8, urls: ['https://vendor.example.test/archive.whl'] }],
    layout: gzipSync(JSON.stringify(layout)).toString('base64') };
  const previous = process.env.XUNJIE_OCR_RELEASE_URL;
  delete process.env.XUNJIE_OCR_RELEASE_URL;
  try {
    assert.deepEqual(await packaging.verifyPublishedOcr(undefined, { ...pin, assembly }), { ...pin, delivery: 'verified-assembly' });
    assert.deepEqual(await packaging.verifyPublishedOcr('', { ...pin, assembly }), { ...pin, delivery: 'offline-import' });
    await assert.rejects(packaging.verifyPublishedOcr(undefined, { ...pin, assembly, sha256: sha('wrong') }), /invalid-package/);
  } finally {
    if (previous !== undefined) process.env.XUNJIE_OCR_RELEASE_URL = previous;
  }
});

test('product packaging invokes npm so passthrough arguments survive shell layers', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-package-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const args = ['run', 'build:runtime', '--workspace', '@xunjie/web', '--', '--outDir', join(root, 'web')];
  // Every platform prefers the CLI entry: each extra shell (cmd.exe, npm.cmd)
  // re-quotes arguments and turns --outDir into a quoted relative path.
  const cli = join(root, 'node_modules/npm/bin/npm-cli.js');
  assert.deepEqual(await npmCommand(args, { execPath: cli, platform: 'linux' }), [process.execPath, [cli, ...args]]);
  await mkdir(join(root, 'node_modules/npm/bin'), { recursive: true });
  await writeFile(cli, '// npm cli');
  assert.deepEqual(await npmCommand(args, { execPath: join(root, 'npm.cmd'), platform: 'win32' }), [process.execPath, [cli, ...args]]);
  // Without a CLI next to the wrapper, Windows still needs the shell; other
  // platforms spawn npm directly.
  assert.equal(await npmCommand(args, { execPath: join(root, 'elsewhere/npm.cmd'), platform: 'win32' }), undefined);
  // undefined keeps the real npm_execpath; null models a shell-only npm.
  assert.deepEqual(await npmCommand(args, { execPath: null, platform: 'linux' }), ['npm', args]);
  assert.equal(await npmCommand(args, { execPath: null, platform: 'win32' }), undefined);
});


test('product bundling executes fresh workspace source through declared root and feature exports', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-product-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (path, source) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), source); };
  const packages = {
    contracts: ['index', 'export const value = 1;'],
    storage: ['chunks/owner', 'export { value } from "@xunjie/contracts";'],
    'agent-runtime': ['index', 'import { value } from "@xunjie/storage/chunks"; export const runtime = value + 1;'],
    'model-gateway': ['protocols/client', 'export const model = 3;'],
    'learning-space': ['index', 'export const learning = 4;'],
    agents: ['scenarios/student', 'import { runtime } from "@xunjie/agent-runtime"; import { model } from "@xunjie/model-gateway/protocols/client"; import { learning } from "@xunjie/learning-space"; export const agent = runtime + model + learning;'],
    'product-runtime': ['index', 'export { agent } from "@xunjie/agents/student";'],
  };
  for (const [name, [file, source]] of Object.entries(packages)) {
    const key = name === 'storage' ? './chunks' : name === 'agents' ? './student' : name === 'model-gateway' ? './protocols/*' : '.';
    const target = name === 'model-gateway' ? './dist/protocols/*.js' : `./dist/${file}.js`;
    await put(`packages/${name}/package.json`, JSON.stringify({ type: 'module', exports: { [key]: { types: './dist/absent.d.ts', import: target } } }));
    await put(`packages/${name}/src/${file}.ts`, source);
    await put(`packages/${name}/dist/${file}.js`, 'throw new Error("stale dist must not be bundled");');
  }
  await put('apps/local-runtime/src/cli.ts', 'import { agent } from "@xunjie/product-runtime"; console.log(agent);');
  const out = join(root, 'app');
  await packaging.bundleApplication(out, { sourceRoot: root, entryPoints: { cli: 'apps/local-runtime/src/cli.ts' } });
  const result = spawnSync(process.execPath, [join(out, 'cli.js')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '9');
  await put('apps/local-runtime/src/cli.ts', 'import "@xunjie/storage/private";');
  await assert.rejects(packaging.bundleApplication(out, { sourceRoot: root, entryPoints: { cli: 'apps/local-runtime/src/cli.ts' } }), /export/i);
  await put('packages/agent-runtime/src/index.ts', 'import "./hidden.test.js"; export const runtime = 2;');
  await put('packages/agent-runtime/src/hidden.test.ts', 'console.log("test host");');
  await put('apps/local-runtime/src/cli.ts', 'import "@xunjie/agent-runtime";');
  await assert.rejects(packaging.bundleApplication(out, { sourceRoot: root, entryPoints: { cli: 'apps/local-runtime/src/cli.ts' } }), /Non-production dependency/);
});

test('product source bundling rejects a reachable retired Agent run driver', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-product-retired-agent-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (path, source) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), source); };
  await put('packages/agents/package.json', JSON.stringify({ type: 'module', exports: { './legacy': './dist/runtime/index.js' } }));
  await put('packages/agents/src/runtime/index.ts', 'export function createTeachingAgent() { return "retired driver"; }');
  await put('apps/local-runtime/src/cli.ts', 'import { createTeachingAgent } from "@xunjie/agents/legacy"; console.log(createTeachingAgent());');
  await assert.rejects(packaging.bundleApplication(join(root, 'app'), { sourceRoot: root, entryPoints: { cli: 'apps/local-runtime/src/cli.ts' } }), /Retired Agent dependency/);
  await put('packages/agents/package.json', JSON.stringify({ type: 'module', exports: { './legacy': './dist/transport/service.js' } }));
  await put('packages/agents/src/transport/service.ts', 'export function createTeachingAgent() { return "retired service"; }');
  await assert.rejects(packaging.bundleApplication(join(root, 'app'), { sourceRoot: root, entryPoints: { cli: 'apps/local-runtime/src/cli.ts' } }), /Retired Agent dependency/);
});


test('the current product source graph ships the v3 turn loop and chunk transport migrations without a legacy runner', async t => {
  const app = await mkdtemp(join(tmpdir(), 'xunjie-product-agent-migrations-'));
  t.after(() => rm(app, { recursive: true, force: true }));
  await packaging.bundleApplication(app, { entryPoints: {
    cli: 'apps/local-runtime/src/cli.ts', daemon: 'packages/product-runtime/src/daemon.ts',
    'product-runtime': 'packages/product-runtime/src/index.ts',
    migrations: 'packages/agents/src/transport/session-storage.ts',
  } });
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    'const {agentServiceMigrations}=await import(process.argv[1]); process.stdout.write(JSON.stringify(agentServiceMigrations));',
    pathToFileURL(join(app, 'migrations.js')).href], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const migrations = JSON.parse(result.stdout);
  assert.deepEqual(migrations.map(item => item.version), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.equal(migrations[7].name, 'interruptible-agent-waits');
  assert.match(migrations[7].sql, /agent_waits ADD COLUMN interruptible/);
  assert.equal(migrations[8].name, 'agent-turn-loop');
  assert.match(migrations[8].sql, /CREATE TABLE agent_turns/);
  assert.match(migrations[8].sql, /CREATE TABLE agent_tool_calls/);
  assert.equal(migrations[9].name, 'attempt-owned-tool-calls');
  assert.match(migrations[9].sql, /ADD COLUMN attempt_id/);
  assert.equal(migrations[10].name, 'input-delivery-modes');
  assert.match(migrations[10].sql, /ADD COLUMN delivery/);
  assert.equal(migrations[11].name, 'accepted-agent-input-host-context');
  assert.match(migrations[11].sql, /ADD COLUMN host_context/);
  assert.equal(migrations[12].name, 'agent-session-transport-v2');
  assert.match(migrations[12].sql, /CREATE TABLE agent_chunk_transfers/);
  assert.match(migrations[12].sql, /CREATE TABLE agent_chunk_parts/);
});

test('bounded Zod 4 collections check their size before parsing members', async () => {
  const { z } = await import('zod');
  const parsed = [];
  const item = z.string().transform(value => { parsed.push(value); return value; });
  const schema = z.array(item).max(1);
  assert.equal(schema.safeParse(['red', 'blue']).success, false);
  assert.deepEqual(parsed, []);
  assert.deepEqual(schema.parse(['red']), ['red']);
  assert.deepEqual(parsed, ['red']);
});

test('the command sandbox uses the shared Zod v3 API and preserves Windows access rules', async () => {
  const { SandboxRuntimeConfigSchema } = await import('@anthropic-ai/sandbox-runtime');
  const { z } = await import('zod/v3');
  assert.ok(SandboxRuntimeConfigSchema instanceof z.ZodType);
  const filesystem = {
    denyRead: [{ path: 'C:\\school', literal: true }], denyWrite: [],
    allowRead: [], allowWrite: [{ path: 'C:\\session', literal: true }],
  };
  for (const windows of [{ backend: 'mxc' }, { backend: 'srt-win', srtWin: { path: fileURLToPath(import.meta.url) } }]) {
    const config = { windows, filesystem, network: { allowedDomains: [], deniedDomains: [] } };
    const accepted = SandboxRuntimeConfigSchema.parse(config);
    assert.deepEqual(accepted.filesystem, filesystem);
    assert.deepEqual(accepted.windows, windows);
    const rejected = SandboxRuntimeConfigSchema.safeParse({ ...config, filesystem: { ...filesystem, denyRead: [false] } });
    assert.equal(rejected.success, false);
    assert.deepEqual(rejected.error.issues[0].path, ['filesystem', 'denyRead', 0]);
  }
});

test('the Windows stage rejects a second Zod package shadowing the shared copy', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xj-sandbox-zod-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const modules = join(dir, 'node_modules');
  const source = dirname(fileURLToPath(import.meta.resolve('zod/package.json')));
  const install = async target => {
    await mkdir(join(target, 'v3'), { recursive: true });
    for (const file of ['package.json', 'v3/index.cjs']) await cp(join(source, file), join(target, file));
  };
  await install(join(modules, 'zod'));
  await packaging.checkCommandSandboxZod(modules);
  await install(join(modules, '@anthropic-ai/sandbox-runtime/node_modules/zod'));
  await assert.rejects(packaging.checkCommandSandboxZod(modules), /shared zod/);
});

test('the isolated Windows install and workspace lock the same sandbox and Zod archives', async () => {
  const lock = async dir => JSON.parse(await readFile(new URL(dir + 'package-lock.json', import.meta.url), 'utf8')).packages;
  const main = await lock('../');
  const windows = await lock('./command-sandbox/');
  for (const name of ['@anthropic-ai/sandbox-runtime', '@microsoft/mxc-sdk', 'zod']) {
    const key = 'node_modules/' + name;
    assert.match(windows[key].integrity, /^sha512-/);
    assert.equal(windows[key].integrity, main[key].integrity);
    assert.equal(windows[key].version, main[key].version);
  }
  for (const packages of [main, windows]) {
    assert.deepEqual(Object.keys(packages).filter(key => key.endsWith('node_modules/zod')), ['node_modules/zod']);
  }
});

test('Windows command sandbox drops architectures and modules the product never loads', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xunjie-command-sandbox-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const nodeModules = join(directory, 'node_modules');
  const keep = [
    '@anthropic-ai/sandbox-runtime/vendor/srt-win/x64/srt-win.exe',
    '@microsoft/mxc-sdk/bin/x64/mxc_ffi.dll',
    '@microsoft/mxc-sdk/bin/x64/wxc-exec.exe',
    '@microsoft/mxc-sdk/bin/x64/wslcsdk.dll',
    '@koromix/koffi-win32-x64/win32_x64/koffi.node',
    'koffi/index.js',
    'zod/index.js',
    'other/index.d.ts',
  ];
  const drop = [
    '@microsoft/mxc-sdk/bin/arm64/mxc_ffi.dll',
    '@microsoft/mxc-sdk/bin/x64/libmxc_ffi.so',
    '@microsoft/mxc-sdk/bin/x64/lxc-exec',
    '@microsoft/mxc-sdk/bin/x64/unix-test-proxy',
    '@microsoft/mxc-sdk/bin/x64/mxc-diagnostic-console.exe',
    '@microsoft/mxc-sdk/bin/x64/wxc-test-proxy.exe',
    '@anthropic-ai/sandbox-runtime/vendor/seccomp/x64/apply-seccomp',
    '@anthropic-ai/sandbox-runtime/vendor/srt-win/arm64/srt-win.exe',
    'node-pty/package.json',
    '@microsoft/mxc-sdk/dist/index.js.map',
    '@microsoft/mxc-sdk/dist/index.d.ts',
    '@microsoft/mxc-sdk/bin/x64/mxc_ffi.dll.pdb',
    '@microsoft/mxc-sdk/bin/x64/notice.spdx.json',
    'zod/index.d.ts',
  ];
  for (const relative of [...keep, ...drop]) {
    const path = join(nodeModules, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'x');
  }
  const packages = ['@anthropic-ai/sandbox-runtime', '@microsoft/mxc-sdk', '@koromix/koffi-win32-x64', 'koffi', 'node-pty', 'zod']
    .map(name => join(nodeModules, name));
  await packaging.pruneCommandSandbox(nodeModules, packages);
  for (const relative of keep) assert.equal(await readFile(join(nodeModules, relative), 'utf8'), 'x', relative);
  for (const relative of drop) await assert.rejects(readFile(join(nodeModules, relative)));
});

test('product packaging carries the project license set beside dependency licenses', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xunjie-product-licenses-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.equal(packaging.projectLicenseFiles.includes('LICENSE'), true);
  const notices = await packaging.copyProjectLicenses(directory);
  assert.deepEqual(notices, packaging.projectLicenseFiles.map(name => `licenses/xunjie/${name}`));
  for (const name of packaging.projectLicenseFiles) {
    const body = await readFile(join(directory, 'licenses/xunjie', name), 'utf8');
    assert.ok(body.length > 0, name);
  }
  assert.equal(await readFile(join(directory, 'licenses/xunjie/LICENSE'), 'utf8'),
    await readFile(fileURLToPath(new URL('../LICENSE', import.meta.url)), 'utf8'));
});
