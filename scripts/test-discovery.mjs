import { existsSync, globSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import serverTimings from './server-test-weights.json' with { type: 'json' };
import taskTimings from './test-task-weights.json' with { type: 'json' };

/** Local runs use idle cores, while CI's 4-core runners keep the historical 4 workers. */
export const defaultJobs = () => Math.max(1, Math.min(8, availableParallelism()));

export const targetDirectories = {
  server: 'apps/server', contracts: 'packages/contracts', storage: 'packages/storage',
  'agent-runtime': 'packages/agent-runtime', agents: 'packages/agents', 'learning-space': 'packages/learning-space',
  'product-runtime': 'packages/product-runtime', tools: 'tools', checks: 'scripts',
};
export const groups = ['prepare', 'build', 'static', 'unit', 'server', 'tools', 'tests'];
export const verifyUsage = 'Usage: npm run verify [-- --group prepare|build|static|unit|server|tools|tests] [--shard i/n] [--jobs N] [--report-dir DIR] [--list | --help]\n'
  + 'No arguments: prepare, then all local tests. build: outputs only. static: typecheck + docs + browser contracts in parallel.\n'
  + 'Jobs: 1..8 (default: up to 8, bounded by available CPUs). Unit shards partition Node tests and Vitest files; server shards use measured-weight LPT; tools has four fixed shards.\n'
  + 'Results go to the console. --report-dir explicitly saves raw logs and a latest.json summary for diagnosis.';
export const testUsage = `Usage: node scripts/test.mjs <${Object.keys(targetDirectories).join('|')}> [--external] [--shard i/n] [--jobs N] [--report-dir DIR] [--list | --help]`;

export function parseOptions(args, mode = 'verify') {
  const usage = mode === 'verify' ? verifyUsage : testUsage;
  const fail = () => { throw new Error(usage); };
  const options = { jobs: defaultJobs(), group: undefined, target: undefined, external: false, list: false, help: false };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    let arg = args[i];
    if (arg === '-h') arg = '--help';
    if (seen.has(arg)) fail();
    seen.add(arg);
    if (arg === '--help') options.help = true;
    else if (arg === '--list') options.list = true;
    else if (arg === '--external' && mode === 'test') options.external = true;
    else if (['--group', '--jobs', '--shard', '--report-dir'].includes(arg)) {
      const value = args[++i];
      if (!value) fail();
      if (arg === '--report-dir') {
        if (value.startsWith('--')) fail();
        options.reportDir = value;
      } else if (arg === '--group') {
        if (mode !== 'verify' || !groups.includes(value)) fail();
        options.group = value;
      } else if (arg === '--jobs') {
        if (!/^[1-8]$/.test(value)) fail();
        options.jobs = Number(value);
      } else {
        const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value);
        if (!match) fail();
        const [index, count] = match.slice(1).map(Number);
        if (!Number.isSafeInteger(count) || index > count) fail();
        options.shard = { index, count };
      }
    } else if (mode === 'test' && !options.target && Object.hasOwn(targetDirectories, arg)) options.target = arg;
    else fail();
  }
  if (options.help && options.list) fail();
  if (mode === 'test' && !options.target && !options.help) fail();
  if (mode === 'verify' && options.shard && !['unit', 'server', 'tools'].includes(options.group)) fail();
  if ((options.group ?? options.target) === 'tools' && options.shard && options.shard.count !== 4) fail();
  return options;
}

export function isExternalTest(path) {
  return /\.runtime\.test\.(?:ts|mjs)$/.test(path)
    || ['runner/node.rpc.test.ts', 'server/tutoring/test/real-provider-failures.test.ts'].includes(path);
}

const toolsShards = [
  ['repro-e2e', 'repro-restore'], ['env-removal', 'integration'], ['local-status', 'certificates'],
].map(names => names.map(name => `xj-dev/tests/${name}.test.mjs`));
export const sensitiveTools = new Set(toolsShards.flat());

export function serverTestWeight(path) {
  return serverTimings.durationMs[path.replace(/^apps\/server\//, '')] ?? serverTimings.defaultDurationMs;
}

function longestFirst(files) {
  return [...files].sort((a, b) => serverTestWeight(b) - serverTestWeight(a) || (a < b ? -1 : a > b ? 1 : 0));
}

export function shardTests(files, target, shard) {
  const sorted = [...files].sort();
  if (!shard) return sorted;
  if (target === 'server') {
    // LPT: descending weights, then lexical paths; equal loads choose the
    // lowest shard index. Never use machine-dependent runtime measurements.
    const bins = Array.from({ length: Math.min(shard.count, sorted.length) }, () => ({ load: 0, files: [] }));
    for (const file of longestFirst(sorted)) {
      let selected = 0;
      for (let index = 1; index < bins.length; index++) if (bins[index].load < bins[selected].load) selected = index;
      bins[selected].files.push(file);
      bins[selected].load += serverTestWeight(file);
    }
    return bins[shard.index - 1]?.files ?? [];
  }
  if (target === 'tools') {
    if (shard.count !== 4) throw new Error('tools requires --shard i/4');
    return sorted.filter(path => {
      const assigned = toolsShards.findIndex(paths => paths.includes(path));
      return (assigned < 0 ? 4 : assigned + 1) === shard.index;
    });
  }
  return sorted.filter((_, index) => index % shard.count === shard.index - 1);
}

export function discoverTests(root, target, { external = false, shard } = {}) {
  const directory = targetDirectories[target];
  if (!directory) throw new Error(`Unknown test target: ${target}`);
  const discovered = globSync('**/*.test.{ts,mjs,py}', {
    cwd: join(root, directory),
    exclude: ['**/node_modules/**', '**/dist/**', '**/evidence/**', '**/docs/archive/**'],
  }).map(path => path.replaceAll('\\', '/')).sort();
  const selected = discovered.filter(path => isExternalTest(path) === external);
  // A native-only workspace contributes no local tasks; it is never counted as a passed native test.
  if (!selected.length && target !== 'contracts' && (external || !discovered.some(isExternalTest))) throw new Error(`No ${external ? 'external' : 'local'} tests discovered in ${directory}`);
  return shardTests(selected, target, shard).map(path => `${directory}/${path}`);
}

export function targetTasks(root, target, files) {
  const directory = targetDirectories[target];
  const group = ['server', 'tools'].includes(target) ? target : 'unit';
  return files.map(file => ({
    name: file, group, cwd: join(root, directory),
    command: file.endsWith('.py') ? (process.platform === 'win32' ? 'python' : 'python3') : process.execPath,
    args: file.endsWith('.py') ? [join(root, file)] : ['--test', '--test-concurrency=1', join(root, file)],
    // Contracts compile into staging; byte-identical outputs stay in place.
    // Keep the bounded fencing protocol assertion outside competing test load.
    exclusive: file === 'packages/product-runtime/test/connections.test.ts',
  }));
}

export function discoverTestWorkspaces(root) {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const patterns = manifest.workspaces?.packages ?? manifest.workspaces ?? [];
  return globSync(patterns.map(pattern => pattern + '/package.json'), { cwd: root,
    exclude: ['**/node_modules/**', '**/dist/**', '**/docs/archive/**'] })
    .map(path => path.replaceAll('\\', '/')).sort()
    .filter(path => /^(?:apps|packages)\//.test(path))
    .map(path => ({ directory: path.slice(0, -'/package.json'.length),
      manifest: JSON.parse(readFileSync(join(root, path), 'utf8')) }))
    .filter(workspace => typeof workspace.manifest.scripts?.test === 'string' && workspace.manifest.scripts.test.trim()
      || Object.values(targetDirectories).includes(workspace.directory)
        && globSync('**/*.test.{ts,mjs,py}', { cwd: join(root, workspace.directory),
          exclude: ['**/node_modules/**', '**/dist/**', '**/evidence/**', '**/docs/archive/**'] }).length > 0);
}

function npmCli() {
  const binaryDirectory = dirname(process.execPath);
  const candidates = [process.env.npm_execpath,
    join(binaryDirectory, 'node_modules/npm/bin/npm-cli.js'),
    join(binaryDirectory, '../lib/node_modules/npm/bin/npm-cli.js'),
  ];
  const cli = candidates.find(path => path && existsSync(path));
  if (!cli) throw new Error('npm CLI not found; run verification with the supported Node/npm distribution.');
  return cli;
}

function workspaceTasks(root, workspace, options) {
  const target = Object.keys(targetDirectories).find(target => targetDirectories[target] === workspace.directory);
  if (target) return targetTasks(root, target, discoverTests(root, target, target === 'server' ? options : {}));
  if (workspace.directory === 'apps/web') {
    const count = options.shard?.count ?? options.jobs ?? 4;
    const shards = options.shard ? [options.shard] : Array.from({ length: count }, (_, index) => ({ index: index + 1, count }));
    return shards.map(({ index, count }) => ({
      name: count === 1 ? 'web' : `web:${index}/${count}`, group: 'unit', cwd: join(root, 'apps/web'), command: process.execPath,
      args: [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--maxWorkers=1', '--minWorkers=1', '--no-file-parallelism', `--shard=${index}/${count}`],
    }));
  }
  // Preserve npm's automatic apps/packages workspace coverage. Unknown runners
  // and their lifecycle hooks own their concurrency, so reserve the whole pool.
  return [{ name: `workspace:${workspace.directory}`, group: 'unit', cwd: root,
    command: process.execPath, args: [npmCli(), 'test', '--workspace', workspace.directory], exclusive: true }];
}

function interleaveGroups(tasks) {
  const queues = new Map();
  for (const task of tasks) {
    if (!queues.has(task.group)) queues.set(task.group, []);
    queues.get(task.group).push(task);
  }
  // Keep long test files out of the tail when local groups share four workers.
  // Weights affect scheduling only; discovery and coverage are independent.
  const weight = task => task.group === 'server' ? serverTestWeight(task.name)
    : taskTimings.durationMs[task.name] ?? (task.name.startsWith('web:')
      ? taskTimings.durationMs.web / Number(task.name.split('/').at(-1)) : taskTimings.defaultDurationMs);
  for (const queue of queues.values()) queue.sort((a, b) => weight(b) - weight(a));
  const result = [];
  for (let index = 0; result.length < tasks.length; index++) {
    for (const queue of queues.values()) if (queue[index]) result.push(queue[index]);
  }
  return result;
}

export function scheduleTestPhases(tasks) {
  const independent = interleaveGroups(tasks.filter(task => !task.exclusive));
  const exclusive = tasks.filter(task => task.exclusive);
  return [independent, exclusive].filter(phase => phase.length);
}

export function verificationPlan(root, options) {
  const selected = options.group ?? 'full';
  const phases = [];
  const prepareTasks = [
    { name: 'typecheck', args: ['scripts/build.mjs', 'typecheck'] },
    { name: 'build', args: ['scripts/build.mjs', 'all'] },
    { name: 'check:contracts:browser', args: ['scripts/check-contracts-browser.mjs'] },
    { name: 'check:docs', args: ['scripts/check-doc-links.mjs'] },
    { name: 'check:skills', args: ['scripts/check-skill-links.mjs'] },
    { name: 'check:licenses', args: ['scripts/check-licenses.mjs'] },
    { name: 'check:agent-text', args: ['scripts/check-agent-text.mjs'] },
    { name: 'check:design-tokens', args: ['scripts/check-design-tokens.mjs'] },
    { name: 'check:ui-catalog', args: ['scripts/check-ui-catalog.mjs'] },
    { name: 'check:secrets', args: ['scripts/check-secrets.mjs'] },
    { name: 'check:css-hex', args: ['scripts/check-css-hex.mjs'] },
    { name: 'check:input-focus', args: ['scripts/check-input-focus.mjs'] },
    { name: 'check:resource-shelves', args: ['scripts/check-resource-shelves.mjs'] },
    { name: 'check:selection-hover', args: ['scripts/check-selection-hover.mjs'] },
    { name: 'check:switch-stability', args: ['scripts/check-switch-stability.mjs'] },
    { name: 'check:e2e-surface', args: ['scripts/check-e2e-surface.mjs'] },
  ].map(task => ({ ...task, command: process.execPath, cwd: root, group: 'prepare', exclusive: true }));
  if (selected === 'full' || selected === 'prepare') {
    phases.push(prepareTasks);
  } else if (selected === 'build') {
    phases.push([{ ...prepareTasks[1], group: 'build' }]);
  } else if (selected === 'static') {
    // These checks read the tree independently; run them side by side instead of
    // serializing behind the build lock. Only local verification uses this split;
    // the full prepare group remains the ordered local entry point.
    phases.push(prepareTasks.filter(task => task.name !== 'build')
      .map(task => ({ ...task, group: 'static', exclusive: false })));
  }
  if (['prepare', 'build', 'static'].includes(selected)) return phases;
  phases.push([{ name: 'build:test', command: process.execPath, args: ['scripts/build.mjs', 'test'], group: 'build:test', cwd: root }]);
  const tasks = [];
  if (['full', 'tests', 'unit'].includes(selected)) {
    tasks.push(...targetTasks(root, 'checks', discoverTests(root, 'checks')));
  }
  if (selected !== 'tools') {
    for (const workspace of discoverTestWorkspaces(root)) {
      const group = workspace.directory === 'apps/server' ? 'server' : 'unit';
      if (['full', 'tests', group].includes(selected)) tasks.push(...workspaceTasks(root, workspace, options));
    }
  }
  if (['full', 'tests', 'tools'].includes(selected)) {
    tasks.push(...targetTasks(root, 'tools', discoverTests(root, 'tools', options)));
  }
  // Partition the complete Node/npm unit task set once, including future
  // workspace fallbacks. Each CI shard also owns its matching Vitest shard.
  let selectedTasks = tasks;
  if (options.shard && selected === 'unit') {
    const unit = tasks.filter(task => task.name !== 'web' && !task.name.startsWith('web:'));
    const selectedUnit = new Set(unit.filter((_, index) => index % options.shard.count === options.shard.index - 1));
    selectedTasks = tasks.filter(task => !unit.includes(task) || selectedUnit.has(task));
  }
  phases.push(...scheduleTestPhases(selectedTasks));
  return phases;
}
