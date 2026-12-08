import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  out: { type: 'string' }, baseline: { type: 'string' }, mode: { type: 'string', default: 'live' },
  protocol: { type: 'string', multiple: true }, concurrency: { type: 'string', default: '6' },
  variant: { type: 'string', multiple: true },
  case: { type: 'string', multiple: true }, repetitions: { type: 'string' }, 'fresh-holdout': { type: 'boolean' },
} });
if (!values.out || !values.baseline || !['live', 'fixture'].includes(values.mode)) throw new Error('Use --out directory --baseline checkout --mode live|fixture.');
const root = resolve(new URL('../..', import.meta.url).pathname);
const baseline = resolve(values.baseline), out = resolve(values.out);
await mkdir(out, { recursive: true });
const sha = value => createHash('sha256').update(value).digest('hex');
const files = ['run.mjs', 'cases.mjs', 'witness.mjs'];
for (const file of files) if (!Buffer.from(await readFile(join(root, 'scripts/context-eval', file))).equals(await readFile(join(baseline, 'scripts/context-eval', file)))) throw new Error('Baseline harness differs: ' + file);
const methodologyDigest = sha((await Promise.all(files.map(file => readFile(join(root, 'scripts/context-eval', file), 'utf8')))).join('\n'));
async function identity(checkout) {
  const entries = [];
  for (const pkg of ['contracts', 'storage', 'learning-space', 'model-gateway', 'agent-runtime', 'agents', 'product-runtime']) {
    const folder = join(checkout, 'packages', pkg, 'dist');
    for (const file of (await readdir(folder, { recursive: true, withFileTypes: true })).filter(file => file.isFile()).sort((a,b) => (a.parentPath+a.name).localeCompare(b.parentPath+b.name))) {
      const path = join(file.parentPath, file.name);
      entries.push([path.slice(checkout.length + 1), sha(await readFile(path))]);
    }
  }
  return { checkout, revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim(),
    productionDiffSha256: sha(execFileSync('git', ['diff', '--', 'packages'], { cwd: checkout })),
    distSha256: sha(JSON.stringify(entries)), distFiles: entries.length, node: process.version };
}
const manifest = { startedAt: new Date().toISOString(), mode: values.mode, methodologyDigest,
  A: await identity(baseline), B: await identity(root), concurrency: Number(values.concurrency), jobs: [] };
const variants = values.variant ?? ['A', 'B', 'B-lazy'];
if (variants.some(v => !['A','B','B-lazy'].includes(v))) throw new Error('Unknown variant.');
const pending = [];
for (const protocol of values.protocol ?? ['chat-completions']) for (let repetition = 1; repetition <= Number(values.repetitions ?? (values.mode === 'live' ? 3 : 1)); repetition++) for (const variant of variants) {
  pending.push({ variant, protocol, repetition, name: `${variant}-${values.mode}-${protocol}-${repetition}` });
}
const manifestPath = join(out, `suite-${values.mode}-${Date.now()}.json`);
async function worker() {
  while (pending.length) {
    const job = pending.shift();
    const cwd = job.variant === 'A' ? baseline : root;
    const log = createWriteStream(join(out, job.name + '.log'), { mode: 0o600 });
    const args = ['scripts/context-eval/run.mjs', '--arm', job.variant === 'A' ? 'A' : 'B', '--revision', manifest.A.revision,
      '--mode', values.mode, '--protocol', job.protocol, '--repetition', String(job.repetition), '--out', join(out, job.name + '.json')];
    if (values.mode === 'live') args.push('--credential-runtime', 'http://127.0.0.1:57417');
    if (values['fresh-holdout']) args.push('--fresh-holdout');
    for (const id of values.case ?? []) args.push('--case', id);
    job.startedAt = new Date().toISOString();
    console.log('started', job.name);
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env,
      XUNJIE_CONTEXT_LAZY_CAPABILITIES: job.variant === 'B-lazy' ? '1' : '0', PHOENIX_TRACING: '1', PHOENIX_CAPTURE_CONTENT: '1',
      PHOENIX_COLLECTOR_ENDPOINT: 'http://127.0.0.1:6006/v1/traces', PHOENIX_ENDPOINT: 'http://127.0.0.1:6006',
      PHOENIX_PROJECT: `xunjie-context-eval-20261207-${values['fresh-holdout'] ? 'holdout-' : ''}${values.mode}-${job.variant}` },
    stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.pipe(log); child.stderr.pipe(log);
    job.exitCode = await new Promise((done, reject) => { child.once('error', reject); child.once('close', done); });
    log.end(); job.finishedAt = new Date().toISOString(); manifest.jobs.push(job);
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    console.log('finished', job.name, job.exitCode);
  }
}
await Promise.all(Array.from({ length: Math.min(Number(values.concurrency), pending.length) }, worker));
manifest.finishedAt = new Date().toISOString();
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
if (manifest.jobs.some(job => job.exitCode !== 0)) process.exitCode = 1;
