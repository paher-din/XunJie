import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = join(import.meta.dirname, '../../../apps/local-runtime/dist/cli.js');

test('desktop launches serialize ownership, publish healthy resources and retain the rollback release', { timeout: 150000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), '循阶 desktop '));
  const root = join(dir, 'local');
  const owned = ['--desktop-owner', randomUUID()];
  const other = ['--desktop-owner', randomUUID()];
  const run = async (...args) => JSON.parse((await exec(process.execPath, [cli, ...args, '--json', '--root', root])).stdout);
  const versions = join(dir, 'desktop-resources', 'local');
  async function stage(id) {
    const webRoot = join(versions, id.repeat(64), 'web');
    await mkdir(webRoot, { recursive: true });
    await writeFile(join(webRoot, 'index.html'), id);
    const path = join(webRoot, '..', 'resources.json');
    await writeFile(path, JSON.stringify({ nodePath: process.execPath, nodeVersion: '24.21.0', webRoot }));
    return path;
  }
  const launch = (manifest, owner) => run('launch', '--profile', 'remote', '--no-open', '--resources', manifest, ...owner);
  const conflict = error => error.code === 1 && JSON.parse(error.stderr).code === 'desktop-owner-conflict';
  try {
    const a = await stage('a'), b = await stage('b'), c = await stage('c');
    await run('install', '--resources', a, '--profile', 'remote');
    const legacy = await launch(a, []);
    await assert.rejects(launch(a, owned), conflict);
    assert.deepEqual(await run('stop', ...owned), { stopped: false });
    assert.equal((await run('status')).endpoint, legacy.endpoint);
    await run('stop');

    const results = await Promise.allSettled([launch(a, owned), launch(a, other)]);
    const winner = results[0].status === 'fulfilled' ? owned : other;
    const loser = winner === owned ? other : owned;
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.ok(conflict(results.find(r => r.status === 'rejected').reason));
    assert.equal((await launch(a, winner)).endpoint, legacy.endpoint);
    await assert.rejects(launch(b, winner), conflict);
    assert.deepEqual(await run('active-work', ...winner), { active: false });
    await assert.rejects(run('active-work', ...loser), conflict);
    assert.deepEqual(await run('stop', ...loser), { stopped: false });
    assert.deepEqual(await run('stop', ...winner), { stopped: true });
    assert.deepEqual(await run('stop', ...winner), { stopped: false });

    const installed = join(root, 'installation.json');
    const previous = await readFile(installed, 'utf8');
    const blocker = createServer();
    await new Promise((done, reject) => blocker.once('error', reject).listen(new URL(legacy.endpoint).port * 1, '127.0.0.1', done));
    try { await assert.rejects(launch(b, owned)); }
    finally { await new Promise(done => blocker.close(done)); }
    assert.equal(await readFile(installed, 'utf8'), previous);
    assert.deepEqual(await run('stop', ...owned), { stopped: false });
    for (const version of [a, b, c]) {
      const running = await launch(version, owned);
      assert.equal(running.environment.installationId, legacy.environment.installationId);
      assert.equal(running.endpoint, legacy.endpoint);
      assert.deepEqual(await run('stop', ...owned), { stopped: true });
    }
    // Retired releases are removed after the new binding is durable; a failed
    // removal stays queued, so the check waits for the deletion instead of
    // reading the directory list once.
    const deadline = Date.now() + 10_000;
    for (;;) {
      try { await access(a); }
      catch { break; }
      if (Date.now() > deadline) throw new Error('retired desktop release was not removed');
      await new Promise(done => setTimeout(done, 50));
    }
    await Promise.all([access(b), access(c)]);
    assert.equal(JSON.parse(await readFile(installed)).resources.webRoot, join(versions, 'c'.repeat(64), 'web'));
  } finally {
    await run('stop').catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});
