import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { createProductRuntimeHost, openProductRuntime } from '@xunjie/product-runtime';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../../../apps/local-runtime/dist/cli.js', import.meta.url));

async function exists(path) {
  try { await stat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function frontendFixture(directory, name, marker) {
  const root = join(directory, name);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'index.html'), `<html><body><script type="module" src="/assets/${name}.js"></script>${marker}</body></html>`);
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', `${name}.js`), `globalThis.__frontend = ${JSON.stringify(marker)};`);
  return root;
}

async function manifest(directory, name, webRoot) {
  const path = join(directory, `${name}.json`);
  await writeFile(path, JSON.stringify({ nodePath: process.execPath, nodeVersion: process.versions.node, webRoot }));
  return path;
}

async function invoke(args, root) {
  try {
    const result = await execute(process.execPath, [cli, ...args, '--root', root, '--json'], { timeout: 120_000, windowsHide: true });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

const lastJson = (text) => JSON.parse(text.trim().split(/\r?\n/).filter(Boolean).at(-1));

test('a source preview describes its checkout and never falls back to the installed web root', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xj-dev-frontend-'));
  const root = join(directory, 'environment');
  const oldWeb = await frontendFixture(directory, 'installed-web', 'OLD-PACKAGE');
  const checkout = join(directory, 'checkout');
  await mkdir(checkout);
  await writeFile(join(oldWeb, 'legacy.txt'), 'OLD-PACKAGE-SECRET');
  const resources = { nodePath: process.execPath, nodeVersion: process.versions.node, webRoot: oldWeb };
  const runtime = openProductRuntime({ root, resources });
  let host;
  try {
    await runtime.install({ profile: 'remote' });
    host = await createProductRuntimeHost({ root, frontend: {
      root: checkout,
      async handle(request, response) {
        if (request.url !== '/') return false;
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end('DEV-PREVIEW');
        return true;
      },
      async close() {},
    } });
    const status = await host.status();
    assert.equal(status.frontend?.source, 'development');
    assert.equal(status.frontend?.root, await realpath(checkout));
    assert.equal(await (await fetch(status.endpoint)).text(), 'DEV-PREVIEW');
    // A path the middleware does not handle is a 404, not the packaged asset
    // recorded by the installation.
    const legacy = await fetch(new URL('/legacy.txt', status.endpoint));
    assert.equal(legacy.status, 404);
    assert.doesNotMatch(await legacy.text(), /OLD-PACKAGE-SECRET/);
    const missing = await fetch(new URL('/assets/installed-web.js', status.endpoint));
    assert.equal(missing.status, 404);
  } finally {
    await host?.stop();
    await runtime.stop().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
});

test('start serves only the selected package frontend, reuses the same build and preserves the record', { timeout: 180_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xj-frontend-selection-'));
  const root = join(directory, 'environment');
  const oldWeb = await frontendFixture(directory, 'old-web', 'OLD-FRONTEND');
  const newWeb = await frontendFixture(directory, 'new-web', 'NEW-FRONTEND');
  const missingWeb = join(directory, 'missing-web');
  await mkdir(missingWeb);
  const oldResources = await manifest(directory, 'old', oldWeb);
  const newResources = await manifest(directory, 'new', newWeb);
  const missingResources = await manifest(directory, 'missing', missingWeb);
  try {
    assert.equal((await invoke(['install', '--profile', 'remote', '--resources', oldResources], root)).code, 0);
    const installed = JSON.parse(await readFile(join(root, 'installation.json'), 'utf8'));
    const identity = await readFile(join(root, 'environment.json'), 'utf8');
    assert.equal(installed.resources.webRoot, oldWeb);

    assert.equal((await invoke(['start', '--resources', oldResources], root)).code, 0);
    let status = lastJson((await invoke(['status'], root)).stdout);
    assert.equal(status.frontend.source, 'package');
    assert.match(await (await fetch(status.endpoint)).text(), /OLD-FRONTEND/);

    // Selecting another build must fail before touching the running process.
    const refused = await invoke(['start', '--resources', newResources], root);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /另一个前端版本/);
    assert.match(refused.stderr, /已保留原进程/);
    status = lastJson((await invoke(['status'], root)).stdout);
    assert.match(await (await fetch(status.endpoint)).text(), /OLD-FRONTEND/);

    // Switching after an explicit stop serves the new build without rewriting
    // the installation record or the environment identity.
    assert.equal((await invoke(['stop'], root)).code, 0);
    assert.equal((await invoke(['start', '--resources', newResources], root)).code, 0);
    status = lastJson((await invoke(['status'], root)).stdout);
    assert.match(await (await fetch(status.endpoint)).text(), /NEW-FRONTEND/);
    assert.equal(JSON.parse(await readFile(join(root, 'installation.json'), 'utf8')).resources.webRoot, oldWeb);
    assert.equal(await readFile(join(root, 'environment.json'), 'utf8'), identity);

    const reusedPid = JSON.parse(await readFile(join(root, 'launch.json'), 'utf8')).pid;
    assert.equal((await invoke(['start', '--resources', newResources], root)).code, 0);
    assert.equal(JSON.parse(await readFile(join(root, 'launch.json'), 'utf8')).pid, reusedPid);
    assert.match(await (await fetch(status.endpoint)).text(), /NEW-FRONTEND/);

    // A selected frontend without an entry fails by itself and leaves the
    // running service untouched.
    const missing = await invoke(['start', '--resources', missingResources], root);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /缺少 index\.html/);
    status = lastJson((await invoke(['status'], root)).stdout);
    assert.match(await (await fetch(status.endpoint)).text(), /NEW-FRONTEND/);
  } finally {
    await invoke(['stop'], root).catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
});

test('a fresh launch installs from the selected package and a source checkout points at dev:product', { timeout: 120_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xj-frontend-launch-'));
  const fresh = join(directory, 'fresh');
  const web = await frontendFixture(directory, 'candidate-web', 'CANDIDATE');
  const resources = await manifest(directory, 'candidate', web);
  try {
    const launched = await invoke(['launch', '--no-open', '--profile', 'remote', '--resources', resources], fresh);
    assert.equal(launched.code, 0, launched.stderr);
    const status = lastJson(launched.stdout);
    assert.match(await (await fetch(status.endpoint)).text(), /CANDIDATE/);
    assert.equal(JSON.parse(await readFile(join(fresh, 'installation.json'), 'utf8')).resources.webRoot, web);
    assert.equal((await invoke(['stop'], fresh)).code, 0);
  } finally {
    await invoke(['stop'], fresh).catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }

  // This checkout ships no package manifest next to the built CLI. Starting it
  // must ask for an explicit frontend instead of borrowing the saved webRoot.
  assert.equal(await exists(fileURLToPath(new URL('../../../apps/local-runtime/resources.json', import.meta.url))), false);
  for (const command of ['launch', 'start']) {
    const source = await invoke([command, ...(command === 'launch' ? ['--no-open'] : [])], join(directory, 'source-environment'));
    assert.equal(source.code, 1);
    assert.match(source.stderr, /dev:product/);
    assert.match(source.stderr, /--resources/);
  }
  await rm(directory, { recursive: true, force: true });
});

test('a headless school host serves runtime and API routes without a web entry', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xj-headless-'));
  const root = join(directory, 'environment');
  const web = await frontendFixture(directory, 'school-web', 'SCHOOL-WEB');
  const resources = { nodePath: process.execPath, nodeVersion: process.versions.node, webRoot: web };
  const runtime = openProductRuntime({ root, resources });
  let host;
  try {
    await runtime.install({ profile: 'remote' });
    let frontendHandled = false;
    host = await createProductRuntimeHost({ root, headless: true,
      frontend: { root: web, handle: async () => { frontendHandled = true; return true }, close: async () => {} } });
    const status = await host.status();
    assert.equal(status.frontend, undefined);
    assert.equal((await fetch(status.endpoint)).status, 404);
    assert.equal(frontendHandled, false);
    assert.equal((await fetch(new URL('/assets/school-web.js', status.endpoint))).status, 404);
    const runtimeStatus = await fetch(new URL('/runtime/status', status.endpoint));
    assert.equal(runtimeStatus.status, 200);
    assert.equal((await runtimeStatus.json()).state, 'ready');
  } finally {
    await host?.stop();
    await runtime.stop().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
});
