#!/usr/bin/env node
/**
 * Paired startup sampling for an installed desktop candidate.
 *
 * Every run launches the real executable with diagnostics enabled, waits for a
 * named stage in the environment's startup.jsonl, and reports P50/P95/max from
 * the launch wall clock to that stage. Scenarios map to the budgets in the plan:
 * cold (service stopped), reopen (service warm, window closed), hot (window
 * alive, second launch). `--scenario all` runs every series in one go and
 * prints a pass/fail line per budget.
 *
 *   node scripts/probe-desktop-startup.mjs --executable XunJie.exe --payload <extracted-payload> --runs 20
 *   node scripts/probe-desktop-startup.mjs --executable dist-app/mac/循阶.app/Contents/MacOS/循阶 --runs 20
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createStartupProbeWorkspace, startupProbeEnvironment } from './lib/startup-probe-workspace.mjs';

const { values } = parseArgs({ strict: true, options: {
  executable: { type: 'string' }, root: { type: 'string' }, node: { type: 'string' }, cli: { type: 'string' },
  scenario: { type: 'string', default: 'cold' }, mark: { type: 'string' }, runs: { type: 'string', default: '5' },
  timeout: { type: 'string', default: '90000' }, json: { type: 'string' }, install: { type: 'string' }, 'install-ms': { type: 'string' },
  warmup: { type: 'string' }, baseline: { type: 'string' }, 'keep-store': { type: 'boolean' },
  payload: { type: 'string' },
} });

if (values.install !== undefined) {
  throw new Error('--install is not supported: the desktop installer writes to the per-user installation. Measure it separately in a disposable VM and pass --install-ms.');
}
const installMs = values['install-ms'] === undefined ? undefined : Number(values['install-ms']);
if (installMs !== undefined && (!Number.isFinite(installMs) || installMs < 0 || !values['install-ms'].trim())) {
  throw new Error('--install-ms must be a non-negative elapsed time in milliseconds.');
}
const scenario = values.scenario;
if (!['cold', 'reopen', 'hot', 'all'].includes(scenario)) throw new Error('--scenario must be cold, reopen, hot or all.');
const executable = values.executable && resolve(values.executable);
if (!executable || !existsSync(executable)) throw new Error('--executable must point at the installed app binary.');
const mark = values.mark ?? (scenario === 'hot' ? 'reopen-responsive' : 'connect-submittable');
const runs = Number(values.runs);
if (!Number.isSafeInteger(runs) || runs < 1 || runs > 200) throw new Error('--runs must be 1..200.');
const warmup = Number(values.warmup ?? 1);
const timeout = Number(values.timeout);
if (!Number.isSafeInteger(warmup) || warmup < 0 || warmup > 200) throw new Error('--warmup must be 0..200.');
if (!Number.isSafeInteger(timeout) || timeout < 1) throw new Error('--timeout must be a positive integer.');
const probe = await createStartupProbeWorkspace(values.root);
const { root, store, browserProfile } = probe;
const probeEnv = startupProbeEnvironment(root);
const log = join(root, 'logs', 'startup.jsonl');
console.log('Startup probe workspace:', probe.workspace);

async function newestRelease() {
  const entries = await readdir(store, { withFileTypes: true }).catch(() => []);
  const published = await Promise.all(entries
    .filter(entry => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name))
    .map(async entry => ({ name: entry.name, at: (await stat(join(store, entry.name))).mtimeMs })));
  if (!published.length) throw new Error(`No published release under ${store}. Launch the app once first.`);
  return join(store, published.sort((a, b) => b.at - a.at)[0].name);
}

async function cliCommand(args) {
  await probe.assertReady();
  const node = values.node ?? join(await newestRelease(), 'resources', 'node', process.platform === 'win32' ? 'node.exe' : 'node');
  const cli = values.cli ?? join(await newestRelease(), 'app', 'cli.js');
  const child = spawn(node, [cli, ...args, '--root', root, '--json'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: probeEnv });
  let stdout = '';
  child.stdout.on('data', bytes => { stdout += bytes; });
  await new Promise((done, fail) => child.on('error', fail).on('exit', code => code === 0 ? done() : fail(new Error(`cli ${args[0]} exited ${code}: ${stdout.trim().slice(-400)}`))));
  return stdout;
}

async function records() {
  try {
    return (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch { return []; }
}

async function waitFor(predicate, deadline) {
  for (;;) {
    const found = (await records()).filter(predicate);
    if (found.length) return found.at(-1);
    if (Date.now() > deadline) return undefined;
    await delay(40);
  }
}

async function launch() {
  await probe.assertReady();
  const startedAt = Date.now();
  const child = spawn(executable, ['--user-data-dir=' + browserProfile], {
    stdio: 'ignore', windowsHide: true, env: probeEnv,
  });
  child.on('error', () => {});
  return { startedAt, child };
}

async function terminate(child) {
  if (!child?.pid) return;
  const pid = child.pid;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
  // The next sample must not land on the single-instance lock of a surviving
  // window: wait for this PID to disappear before launching again.
  const deadline = Date.now() + 8000;
  for (;;) {
    try { process.kill(pid, 0); }
    catch { return; }
    if (Date.now() > deadline) {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      await delay(500);
      return;
    }
    await delay(100);
  }
}

const samples = [];
const stages = [];

function warmBundled(directory) {
  const windows = process.platform === 'win32';
  const binaries = [
    join(directory, 'resources', 'node', windows ? 'node.exe' : 'bin/node'),
    join(directory, 'resources', 'postgres', 'bin', windows ? 'initdb.exe' : 'initdb'),
    join(directory, 'resources', 'postgres', 'bin', windows ? 'postgres.exe' : 'postgres'),
  ];
  return Promise.all(binaries.map(path => new Promise(done => {
    try {
      const child = spawn(path, ['--version'], { stdio: 'ignore', windowsHide: true, env: probeEnv });
      child.on('error', () => done());
      child.on('exit', () => done());
    } catch { done(); }
  })));
}

async function payloadDigest(directory) {
  // The installer names the staged copy after the digest of its manifest, so a
  // payload replayed into an isolated store has to carry the same name.
  const bytes = await readFile(join(directory, 'distribution.json'));
  return createHash('sha256').update(bytes).digest('hex');
}

async function resetEnvironment() {
  // A first run is only comparable across samples when every sample starts from
  // an empty environment. Dropping the store as well keeps the resource copy and
  // its verification inside the measurement, the same way a fresh install has to
  // pay for them; --keep-store reuses the sandbox store between samples.
  await cliCommand(['stop']).catch(() => {});
  await probe.reset(root);
  await probe.reset(browserProfile);
  await mkdir(root, { recursive: true });
  if (!values['keep-store']) {
    await probe.reset(store);
    await stagePayload();
  }
}

async function stagePayload() {
  if (!values.payload) return;
  await probe.assertReady();
  const source = resolve(values.payload);
  // Mirror the installer's staged payload without running the installer.
  const incoming = join(store, `${await payloadDigest(source)}.incoming`);
  await mkdir(store, { recursive: true });
  await cp(source, incoming, { recursive: true });
  await warmBundled(incoming);
}

async function coldSeries({ name, mark: wanted, count, warmupRuns, reset = true }) {
  const series = [];
  for (let index = 0; index < count + warmupRuns; index++) {
    // Reopen keeps the environment a real user already set up; only the service
    // is stopped, which is what "quit and start again" means.
    if (reset) await resetEnvironment();
    else await cliCommand(['stop']).catch(() => {});
    const { startedAt, child } = await launch();
    const record = await waitFor(entry => entry.stage === wanted && Date.parse(entry.at) >= startedAt, startedAt + timeout);
    if (index < warmupRuns) {
      // The first launch builds whatever state the series assumes exists.
      await terminate(child);
      await cliCommand(['stop']).catch(() => {});
      continue;
    }
    if (!record) {
      await terminate(child);
      throw new Error(`${name} run ${index + 1 - warmupRuns}: no ${wanted} record within ${timeout} ms; see ${log}`);
    }
    series.push({ mark: wanted, ms: Date.parse(record.at) - startedAt });
    for (const stage of await records()) {
      if (stage.stage !== wanted && stage.durationMs !== undefined && Date.parse(stage.at) >= startedAt) {
        stages.push({ stage: stage.stage, ms: stage.durationMs });
      }
    }
    await terminate(child);
    await cliCommand(['stop']).catch(() => {});
  }
  samples.push(...series);
  return series;
}

async function hotSeries({ count }) {
  const series = [];
  // One window stays alive; a second launch hits the single-instance lock and
  // the resident window records request -> responsive. That delta is the number
  // the plan caps at 500 ms.
  const base = await launch();
  const ready = await waitFor(entry => entry.stage === 'http-listen', Date.now() + timeout);
  if (!ready) { await terminate(base.child); throw new Error(`hot window never became ready; see ${log}`); }
  for (let index = 0; index < count; index++) {
    await delay(400);
    const began = Date.now();
    const again = await launch();
    const request = await waitFor(entry => entry.stage === 'reopen-request' && Date.parse(entry.at) >= began, Date.now() + timeout);
    if (!request) { await terminate(again.child); await terminate(base.child); throw new Error(`hot run ${index + 1}: no reopen-request record; see ${log}`); }
    const response = await waitFor(entry => entry.stage === 'reopen-responsive' && entry.attempt === request.attempt && Date.parse(entry.at) >= Date.parse(request.at), Date.now() + 10000);
    await terminate(again.child);
    if (!response) { await terminate(base.child); throw new Error(`hot run ${index + 1}: window never answered the reopen`); }
    series.push({ mark: 'reopen-responsive', ms: Math.max(1, Date.parse(response.at) - Date.parse(request.at)) });
  }
  await terminate(base.child);
  samples.push(...series);
  return series;
}

if (values['keep-store'] || scenario === 'reopen' || scenario === 'hot') await stagePayload();

const series = {};
const skipped = [];
if (scenario === 'all') {
  series['cold-editable'] = await coldSeries({ name: 'cold-editable', mark: 'school-address-editable', count: runs, warmupRuns: 0 });
  series['cold-submittable'] = await coldSeries({ name: 'cold-submittable', mark: 'connect-submittable', count: runs, warmupRuns: 1 });
  // The product page only loads once the environment has a learning space, so a
  // never-set-up root can answer the first-run series but not this one.
  series.reopen = await coldSeries({ name: 'reopen', mark: 'product-first-frame', count: runs, warmupRuns: 0, reset: false })
    .catch(error => { skipped.push({ series: 'reopen', reason: error.message }); return []; });
  series.hot = await hotSeries({ count: Math.min(runs, 10) });
} else if (scenario === 'hot') {
  series.hot = await hotSeries({ count: runs });
} else {
  // "reopen" means the environment a user already set up stays in place and only
  // the service is stopped; cold keeps resetting everything.
  series[scenario] = await coldSeries({ name: scenario, mark, count: runs, warmupRuns: warmup, reset: scenario !== 'reopen' });
}

function percentile(sorted, fraction) {
  if (!sorted.length) return 0;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return Math.round(sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower));
}

const summary = list => {
  const sorted = list.map(sample => sample.ms).sort((a, b) => a - b);
  return { samples: sorted.length, p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), max: sorted.at(-1) ?? 0 };
};
const byStage = new Map();
for (const stage of stages) byStage.set(stage.stage, [...(byStage.get(stage.stage) ?? []), stage]);

// Budgets come from the plan: the Windows host is the strict target for the
// install-to-submit total, macOS gets a looser first-submit cap.
const win = process.platform === 'win32';
const budgets = {
  'cold-editable': { label: '首启·地址可编辑', budget: 1500 },
  'cold-submittable': { label: '首启·可提交', budget: win ? 10000 : 5000 },
  reopen: { label: '完全退出后重开', budget: win ? 3000 : 2000 },
  hot: { label: '热重开', budget: 500 },
};
const budgetFor = name => budgets[{ cold: 'cold-submittable', reopen: 'reopen', hot: 'hot' }[name] ?? name];
const verdicts = Object.entries(series).filter(([, list]) => list.length).map(([name, list]) => {
  const value = summary(list);
  const budget = budgetFor(name);
  if (!budget) return undefined;
  return { series: name, label: budget.label, ...value, budget: budget.budget, pass: value.p95 <= budget.budget };
}).filter(Boolean);

const report = { platform: `${process.platform}-${process.arch}`, scenario, mark, runs, installMs,
  series: Object.fromEntries(Object.entries(series).map(([name, list]) => [name, summary(list)])),
  verdicts, skipped, stages: Object.fromEntries([...byStage].map(([stage, list]) => [stage, summary(list)])),
  samples: Object.fromEntries(Object.entries(series).map(([name, list]) => [name, list])) };

for (const verdict of verdicts) {
  const seconds = value => `${(value / 1000).toFixed(2)} s`;
  console.log(`${verdict.pass ? 'PASS' : 'FAIL'}  ${verdict.label}: P50 ${seconds(verdict.p50)} / P95 ${seconds(verdict.p95)} / max ${seconds(verdict.max)} (预算 ${seconds(verdict.budget)}, n=${verdict.samples})`);
}
for (const entry of skipped) console.log(`SKIP  ${entry.series}: ${entry.reason}`);
for (const [stage, value] of Object.entries(report.stages)) {
  console.log(`  ${stage.padEnd(22)} ${String(value.p50).padStart(6)} / ${String(value.p95).padStart(6)} / ${String(value.max).padStart(6)} ms`);
}
if (values.baseline) {
  // "安装开始 → 首次可提交" against the recorded baseline, the plan's ≥20% bar.
  const baseline = Number(values.baseline);
  const first = series['cold-submittable']?.[0]?.ms;
  if (installMs !== undefined && first !== undefined && Number.isFinite(baseline)) {
    const total = installMs + first;
    const drop = 1 - total / baseline;
    report.installToSubmit = { installMs, firstSubmitMs: first, totalMs: total, baselineMs: baseline, drop };
    console.log(`${drop >= 0.2 ? 'PASS' : 'FAIL'}  安装→首次可提交: ${(total / 1000).toFixed(2)} s, 基线 ${(baseline / 1000).toFixed(2)} s, 降幅 ${(drop * 100).toFixed(1)}% (目标 ≥20%)`);
  }
}
if (values.json) {
  await mkdir(dirname(resolve(values.json)), { recursive: true });
  await writeFile(resolve(values.json), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(`report: ${resolve(values.json)}`);
}
if (verdicts.some(verdict => !verdict.pass)) process.exitCode = 1;
