import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { startupStages, startupTraceFields } from '../dist/startup-trace.js';

const exec = promisify(execFile);
const moduleUrl = new URL('../dist/startup-trace.js', import.meta.url).href;
const require = createRequire(import.meta.url);
const desktopTrace = require('../../../apps/desktop/trace.cjs');
const attempt = '5b0a1f3c-7d2e-4a91-8f6b-2c4d5e6f7a8b';

async function run(script, root, env = {}) {
  const result = await exec(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, XUNJIE_STARTUP_ATTEMPT: attempt, XUNJIE_STARTUP_STARTED_AT: String(Date.now() - 500),
      XUNJIE_STARTUP_DIAGNOSTICS: '1', XUNJIE_STARTUP_ROOT: root, ...env },
  });
  return result;
}
const lines = async root => (await readFile(join(root, 'logs', 'startup.jsonl'), 'utf8'))
  .trim().split('\n').map(line => JSON.parse(line));

test('the desktop writer and the runtime writer emit one identical record shape', () => {
  assert.deepEqual([...desktopTrace.fields], [...startupTraceFields]);
  assert.deepEqual([...desktopTrace.stages], [...startupStages]);
});

test('diagnostics stay off until the environment or the launch opts in', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-trace-off-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = `import { configureStartupTrace, traceStartup } from '${moduleUrl}';
    configureStartupTrace({ root: process.env.XUNJIE_STARTUP_ROOT });
    traceStartup('process-start');`;
  await run(script, root, { XUNJIE_STARTUP_DIAGNOSTICS: '0' });
  await assert.rejects(readFile(join(root, 'logs', 'startup.jsonl')), { code: 'ENOENT' });

  // The marker file is the per-environment switch an installer test can leave in place.
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'startup-diagnostics'), '');
  await run(script, root, { XUNJIE_STARTUP_DIAGNOSTICS: '' });
  const [record] = await lines(root);
  assert.equal(record.attempt, attempt);
  assert.equal(record.stage, 'process-start');
  assert.equal(record.result, 'ok');
  assert.ok(Object.keys(record).every(name => startupTraceFields.includes(name)));
});

test('a broken log path never fails the launch, and unknown stages are dropped', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-trace-broken-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const unknown = `import { configureStartupTrace, traceStartup } from '${moduleUrl}';
    configureStartupTrace({ root: process.env.XUNJIE_STARTUP_ROOT });
    traceStartup('not-a-stage');`;
  await run(unknown, root);
  await assert.rejects(readFile(join(root, 'logs', 'startup.jsonl')), { code: 'ENOENT' });

  // A file where the log directory belongs makes every append fail.
  await writeFile(join(root, 'logs'), 'occupied');
  const broken = `import { configureStartupTrace, traceStartup } from '${moduleUrl}';
    configureStartupTrace({ root: process.env.XUNJIE_STARTUP_ROOT });
    traceStartup('process-start');
    process.stdout.write('survived');`;
  const { stdout } = await run(broken, root);
  assert.equal(stdout, 'survived');
});

test('CLI and daemon records join the desktop attempt on the same timeline', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-trace-join-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const startedAt = Date.now() - 1000;
  const env = { XUNJIE_STARTUP_STARTED_AT: String(startedAt), XUNJIE_STARTUP_ROOT: root };
  await run(`import { configureStartupTrace, traceStartup } from '${moduleUrl}';
    configureStartupTrace({ root: process.env.XUNJIE_STARTUP_ROOT });
    traceStartup('process-start');`, root, env);
  await run(`import { configureStartupTrace, traceStartup } from '${moduleUrl}';
    configureStartupTrace({ root: process.env.XUNJIE_STARTUP_ROOT });
    traceStartup('http-listen');`, root, env);
  const records = await lines(root);
  assert.deepEqual(records.map(record => record.stage), ['process-start', 'http-listen']);
  assert.ok(records.every(record => record.attempt === attempt));
  assert.ok(records.every(record => record.sinceStartMs >= 900 && record.sinceStartMs < 60_000));
  assert.ok(records[1].sinceStartMs >= records[0].sinceStartMs);
});
