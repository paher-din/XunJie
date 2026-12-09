import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { createOcrInstaller } from '../dist/ocr-component/installer.js';

const bytes = Buffer.from('verified fixture archive payload');
async function setup(t, version = '0.1.0') {
  const root = await mkdtemp(join(tmpdir(), 'xj-ocr-host-'));
  const devices = [];
  t.after(async () => {
    await Promise.all(devices.map(device => device.close()));
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 60 });
  });
  const release = { platform: 'win32-x64', protocolVersion: 1, version,
    sha256: createHash('sha256').update(bytes).digest('hex'), archiveBytes: bytes.length, installedBytes: 10, requiredFreeBytes: 1024 };
  return { root, release, devices, retryMs: 50, freeBytes: async () => 10000,
    async unpack(_archive, stage) {
      await mkdir(join(stage, 'runtime'));
      await writeFile(join(stage, 'runtime/python.exe'), '');
      await writeFile(join(stage, 'worker.py'), '');
      await writeFile(join(stage, 'component.json'), JSON.stringify(release));
    }, async selfTest() {} };
}
function installer(_t, { devices, ...options }) {
  const device = createOcrInstaller(options);
  devices.push(device);
  return device;
}
async function serve(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port + '/component.zip';
}
async function waitFor(device, check, timeout = 30000) {
  const until = Date.now() + timeout;
  for (;;) {
    const state = await device.status();
    if (check(state)) return state;
    if (Date.now() > until) assert.fail('Last OCR state: ' + JSON.stringify(state));
    await sleep(80);
  }
}

test('offline import recovers a rejected package, activates after self-test and survives a new host', async t => {
  const opts = await setup(t);
  const first = installer(t, { ...opts, url: '' });
  first.prepare();
  await waitFor(first, state => state.phase === 'awaiting-release');
  await assert.rejects(first.importArchive(Readable.from([Buffer.alloc(bytes.length)])), /invalid-package/);
  assert.equal((await first.status()).activeVersion, null);
  assert.equal((await first.importArchive(Readable.from([bytes]))).activeVersion, '0.1.0');
  const restored = installer(t, { ...opts, url: '', selfTest: () => assert.fail('Unexpected second installation') });
  assert.equal((await restored.status()).phase, 'ready');
  await rm(join(opts.root, 'active.json')); // Process stopped after self-test and before activation.
  restored.prepare();
  await waitFor(restored, state => state.phase === 'ready');
});

for (const honorsRange of [true, false]) test('automatic retry keeps partial bytes, server honors Range = ' + honorsRange, async t => {
  const opts = await setup(t);
  let requests = 0;
  const server = await serve(t, (req, res) => {
    requests++;
    if (requests === 1) {
      res.writeHead(200, { 'content-length': bytes.length });
      res.write(bytes.subarray(0, 7));
      setTimeout(() => res.destroy(), 180);
    } else {
      assert.equal(req.headers.range, 'bytes=7-');
      if (honorsRange) {
        res.writeHead(206, { 'content-range': 'bytes 7-' + (bytes.length - 1) + '/' + bytes.length });
        res.end(bytes.subarray(7));
      } else res.end(bytes);
    }
  });
  const device = installer(t, { ...opts, url: server, retryMs: 600 });
  device.prepare();
  const waiting = await waitFor(device, state => state.phase === 'waiting-network');
  assert.equal(waiting.receivedBytes, 7);
  await waitFor(device, state => state.phase === 'ready');
  assert.equal(requests, 2);
});

test('competing installers share one download and activation, a broken upgrade keeps the active version', async t => {
  const opts = await setup(t);
  let gets = 0, checks = 0;
  const url = await serve(t, (_req, res) => { gets++; setTimeout(() => res.end(bytes), 180); });
  const config = { ...opts, url, selfTest: async () => { checks++; } };
  const a = installer(t, config), b = installer(t, config);
  a.prepare(); b.prepare(); a.prepare();
  await Promise.all([waitFor(a, s => s.phase === 'ready'), waitFor(b, s => s.phase === 'ready')]);
  const next = installer(t, { ...config, release: { ...opts.release, version: '0.2.0' },
    async unpack(_zip, stage) { await opts.unpack(_zip, stage);
      await writeFile(join(stage, 'component.json'), JSON.stringify({ ...opts.release, version: '0.2.0' })); },
    selfTest: async () => { throw new Error('Fixture self-test failed'); } });
  assert.equal(gets, 1); assert.equal(checks, 1);
  await assert.rejects(next.importArchive(Readable.from([bytes])), /self-test/);
  assert.equal((await next.status()).activeVersion, '0.1.0');
  assert.equal(JSON.parse(await readFile(join(opts.root, 'active.json'), 'utf8')).version, '0.1.0');
});

test('default upstream assembly resumes at the last complete block, verifies mirror bytes and shares the offline pin', async t => {
  const options = await setup(t);
  const body = Buffer.from('abcdefgh');
  const digest = data => createHash('sha256').update(data).digest('hex');
  const requests = [];
  let corrupt = false;
  const mirror = await serve(t, (req, res) => {
    requests.push([req.url, req.headers.range]);
    const first = req.headers.range === 'bytes=0-3';
    const start = first ? 0 : 4;
    const data = !first && (req.url === '/bad' || corrupt) ? Buffer.from('xxxx') : body.subarray(start, start + 4);
    res.writeHead(206, { 'content-range': 'bytes ' + start + '-' + (start + 3) + '/8' });
    res.end(data);
  });
  const urls = ['/bad', '/good'].map(path => new URL(path, mirror).href);
  const layout = { literals: Buffer.from('[|]').toString('base64'), chunks: [0, 4].map(start => ({
    source: 0, start, bytes: 4, sha256: digest(body.subarray(start, start + 4)), copies: [[1, 0, 4]],
  })) };
  const full = Buffer.from('[abcd|efgh]');
  const release = { ...options.release, archiveBytes: full.length, sha256: digest(full),
    assembly: { sources: [{ urls, size: 8 }], layout: gzipSync(JSON.stringify(layout)).toString('base64') } };
  const partial = join(options.root, release.sha256 + '.part');
  await writeFile(partial, '[abcd|e'); // A previous process stopped mid-block.
  const device = installer(t, { ...options, release });
  device.prepare();
  await waitFor(device, state => state.phase === 'ready');
  assert.deepEqual(requests, [['/bad', 'bytes=4-7'], ['/good', 'bytes=4-7']]);
  assert.equal((await device.importArchive(Readable.from([full]))).phase, 'ready');
  // An upgrade with no valid mirror must not activate.
  corrupt = true;
  const nextRelease = { ...release, version: '0.2.0', sha256: digest(Buffer.from('new')) };
  const next = installer(t, { ...options, release: nextRelease });
  next.prepare();
  const failed = await waitFor(next, state => state.reason === 'invalid-package');
  assert.equal(failed.activeVersion, options.release.version);
});

test('retry clears an interrupted extraction before measuring available space', async t => {
  const opts = await setup(t);
  const unfinished = join(opts.root, opts.release.version + '-' + opts.release.sha256.slice(0, 24));
  await mkdir(unfinished);
  const leftover = join(unfinished, 'incomplete');
  await writeFile(leftover, 'incomplete extraction');
  const device = installer(t, { ...opts, url: '', freeBytes: async () => access(leftover).then(() => 0, () => 10000) });
  assert.equal((await device.importArchive(Readable.from([bytes]))).phase, 'ready');
});

test('insufficient disk reports a recoverable failure before requesting the archive', async t => {
  const opts = await setup(t);
  let free = 4, gets = 0;
  const url = await serve(t, (_req, res) => { gets++; res.end(bytes); });
  const device = installer(t, { ...opts, url, freeBytes: async () => free });
  device.prepare();
  await waitFor(device, s => s.reason === 'disk-space');
  assert.equal(gets, 0);
  free = 10000;
  device.prepare(true);
  await waitFor(device, s => s.phase === 'ready');
  assert.equal(gets, 1);
});

test('a forced retry requested during an attempt runs after the attempt fails', async t => {
  const opts = await setup(t);
  let spaceChecks = 0, gets = 0;
  const url = await serve(t, (_req, res) => { gets++; res.end(bytes); });
  const device = installer(t, { ...opts, url, freeBytes: async () => ++spaceChecks === 1 ? 4 : 10000 });
  device.prepare();
  device.prepare(true);
  await waitFor(device, s => s.phase === 'ready', 5000);
  assert.equal(gets, 1);
});
