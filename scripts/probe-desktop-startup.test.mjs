import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStartupProbeWorkspace, startupProbeEnvironment } from './lib/startup-probe-workspace.mjs';

const probe = fileURLToPath(new URL('./probe-desktop-startup.mjs', import.meta.url));

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'xunjie-probe-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function invoke(args, overrides = {}) {
  return spawnSync(process.execPath, [probe, '--executable', process.execPath, ...args], {
    encoding: 'utf8', env: { ...process.env, ...overrides }, timeout: 5000, windowsHide: true,
  });
}

test('cold reset touches only its new environment, browser profile and resource store', async t => {
  const parent = await fixture(t);
  const live = join(parent, 'other-environment');
  await mkdir(live);
  const sentinel = join(live, 'keep.txt');
  await writeFile(sentinel, 'existing XunJie data');
  const sandbox = await createStartupProbeWorkspace(join(parent, 'probe'));
  for (const dir of [sandbox.root, sandbox.store, sandbox.browserProfile]) {
    await mkdir(dir);
    await writeFile(join(dir, 'sample.txt'), 'temporary sample');
  }
  for (const dir of [sandbox.root, sandbox.store, sandbox.browserProfile]) {
    await sandbox.reset(dir);
    await assert.rejects(readFile(join(dir, 'sample.txt')), { code: 'ENOENT' });
  }
  await assert.rejects(sandbox.reset(live), /outside/);
  assert.equal(await readFile(sentinel, 'utf8'), 'existing XunJie data');
});

test('omitting --root allocates a fresh workspace for every instance', async t => {
  const first = await createStartupProbeWorkspace();
  t.after(() => rm(first.workspace, { recursive: true, force: true }));
  const second = await createStartupProbeWorkspace();
  t.after(() => rm(second.workspace, { recursive: true, force: true }));
  assert.notEqual(first.workspace, second.workspace);
  assert.notEqual(first.store, second.store);
  assert.notEqual(first.browserProfile, second.browserProfile);
});

test('CLI rejects an existing directory even when it is empty', async t => {
  const root = await fixture(t);
  const result = invoke(['--root', root, '--scenario', 'reopen']);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /refuses to use an existing directory/);
});

test('CLI rejects children of the default desktop directory, including a junction alias', async t => {
  const parent = await fixture(t);
  const overrides = process.platform === 'win32' ? { LOCALAPPDATA: parent }
    : process.platform === 'darwin' ? { HOME: parent } : { XDG_DATA_HOME: parent };
  const app = process.platform === 'darwin' ? join(parent, 'Library', 'Application Support', 'XunJie') : join(parent, 'XunJie');
  const environment = join(app, 'environments');
  await mkdir(environment, { recursive: true });
  const alias = join(parent, 'alias');
  await symlink(environment, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const candidate of [join(environment, 'default'), join(alias, 'test-profile')]) {
    const result = invoke(['--root', candidate, '--scenario', 'all'], overrides);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /desktop data directory/);
  }
});

test('CLI rejects an explicit desktop profile even if not created yet', async t => {
  const parent = await fixture(t);
  const future = join(parent, 'future-profile');
  const result = invoke(['--root', future], { XUNJIE_DESKTOP_ROOT: future });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /desktop data directory/);
});

test('reset rejects a store-parent junction that points at unrelated data', async t => {
  const parent = await fixture(t);
  const target = join(parent, 'foreign');
  await mkdir(join(target, 'environment'), { recursive: true });
  const marker = join(target, 'environment', 'keep.txt');
  await writeFile(marker, 'do not remove');
  const sandbox = await createStartupProbeWorkspace(join(parent, 'probe'));
  const storeParent = join(sandbox.workspace, 'desktop-resources');
  await rm(storeParent, { recursive: true });
  await symlink(target, storeParent, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(sandbox.reset(sandbox.store), /original directories/);
  assert.equal(await readFile(marker, 'utf8'), 'do not remove');
});

test('CLI refuses the old installer option before creating the workspace', async t => {
  const parent = await fixture(t);
  const root = join(parent, 'probe');
  const result = invoke(['--root', root, '--install', process.execPath]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /--install is not supported/);
  await assert.rejects(readFile(root), { code: 'ENOENT' });
});

test('probe subprocesses get the new root, not inherited XunJie overrides', () => {
  const remember = process.env.XUNJIE_DESKTOP_URL;
  try {
    process.env.XUNJIE_DESKTOP_URL = 'http://127.0.0.1:1234';
    const env = startupProbeEnvironment('synthetic-root');
    assert.equal(env.XUNJIE_DESKTOP_URL, undefined);
    assert.equal(env.XUNJIE_DESKTOP_ROOT, 'synthetic-root');
    assert.equal(env.XUNJIE_STARTUP_DIAGNOSTICS, '1');
  } finally {
    if (remember === undefined) delete process.env.XUNJIE_DESKTOP_URL;
    else process.env.XUNJIE_DESKTOP_URL = remember;
  }
});

test('CLI default root stays outside the desktop profile before processing a payload', async t => {
  const parent = await fixture(t);
  const profile = join(parent, 'live-profile');
  await mkdir(profile);
  const marker = join(profile, 'keep.txt');
  await writeFile(marker, 'do not remove');
  const result = invoke(['--keep-store', '--payload', join(parent, 'missing')], {
    TEMP: parent, TMP: parent, TMPDIR: parent, XUNJIE_DESKTOP_ROOT: profile,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /ENOENT.*distribution\.json/);
  assert.match(result.stdout, /Startup probe workspace: .*xunjie-startup-probe-/);
  assert.equal(await readFile(marker, 'utf8'), 'do not remove');
});

test('new sandbox cannot be an ancestor of a configured desktop profile', async t => {
  const parent = await fixture(t);
  const sandbox = join(parent, 'sandbox');
  const result = invoke(['--root', sandbox], { XUNJIE_DESKTOP_ROOT: join(sandbox, 'environment') });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /desktop data directory/);
});
