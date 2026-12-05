import assert from 'node:assert/strict';
import { existsSync, globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { defaultJobs, discoverTests, discoverTestWorkspaces, parseOptions, scheduleTestPhases, sensitiveTools, serverTestWeight, shardTests, targetDirectories, targetTasks, verificationPlan } from './test-discovery.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'xunjie-discovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, value = '') => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), value); };
  return { root, write };
}

test('recursive discovery preserves the entire legacy local/external partition', t => {
  const { root, write } = fixture(t);
  const local = ['new/nested/check.test.ts', 'another.test.mjs', 'local.test.py'];
  const external = ['runner/alu-node.runtime.test.ts', 'runner/node.rpc.test.ts', 'server/tutoring/test/real-provider-failures.test.ts'];
  for (const path of [...local, ...external, 'dist/compiled.test.mjs', 'nested/node_modules/dependency.test.ts',
    'nested/evidence/generated.test.ts', 'docs/archive/stale.test.mjs']) write(`apps/server/${path}`);
  assert.deepEqual(discoverTests(root, 'server'), local.sort().map(path => 'apps/server/' + path));
  assert.deepEqual(discoverTests(root, 'server', { external: true }), external.sort().map(path => 'apps/server/' + path));
  write('tools/runner/native.runtime.test.mjs');
  write('tools/local.test.mjs');
  assert.deepEqual(discoverTests(root, 'tools', { external: true }), ['tools/runner/native.runtime.test.mjs']);
  assert.deepEqual(discoverTests(root, 'tools'), ['tools/local.test.mjs']);
});

test('server weighted LPT shards are stable, disjoint and exhaustive with equal unknown weights', () => {
  const files = Array.from({ length: 29 }, (_, i) => `nested/${String(i).padStart(2, '0')}.test.ts`).reverse();
  const shards = Array.from({ length: 4 }, (_, i) => shardTests(files, 'server', { index: i + 1, count: 4 }));
  assert.deepEqual(shards.flat().sort(), files.sort());
  assert.equal(new Set(shards.flat()).size, files.length);
  assert.deepEqual(shards[0], files.filter((_, index) => index % 4 === 0));
});

test('server measured heavy files lead separate LPT shards; unknown files have a conservative estimate', () => {
  const heavy = ['tests/review.test.ts', 'tests/access.test.ts', 'tests/design-activities.test.ts', 'tests/dl-a-app.test.ts'];
  const files = [...heavy, 'runner/alu-check.test.ts', 'new/unknown.test.ts'];
  const shards = Array.from({ length: 4 }, (_, i) => shardTests(files, 'server', { index: i + 1, count: 4 }));
  assert.deepEqual(shards.map(shard => shard[0]), heavy);
  assert.deepEqual(shards.flat().sort(), [...files].sort());
  for (let i = 0; i < 4; i++) assert.deepEqual(shards[i], shardTests([...files].reverse(), 'server', { index: i + 1, count: 4 }));
  assert.equal(serverTestWeight('new/unknown.test.ts'), 10000);
  assert.equal(serverTestWeight('apps/server/tests/review.test.ts'), serverTestWeight('tests/review.test.ts'));
  assert.deepEqual(shardTests(files, 'server'), [...files].sort());
  assert.deepEqual(shardTests(files, 'server', { index: 1, count: 1 }), [...heavy, 'new/unknown.test.ts', 'runner/alu-check.test.ts']);
  assert.deepEqual(shards[2], [heavy[2], 'runner/alu-check.test.ts']);
  assert.deepEqual(shards[3], [heavy[3], 'new/unknown.test.ts']);
  assert.deepEqual(shardTests([], 'server', { index: 4, count: 4 }), []);
  assert.deepEqual(shardTests(['a.test.ts'], 'server', { index: 4, count: 4 }), []);
  for (const selection of [undefined, { index: 1, count: 4 }]) {
    const selected = shardTests(files, 'server', selection).map(file => 'apps/server/' + file);
    assert.deepEqual(targetTasks('/fixture', 'server', selected).map(task => task.name), selected);
  }
});

test('tools shards keep each approved lifecycle pair and automatically collect every other file', () => {
  const rest = ['new/sub/new.test.mjs', 'xj-dev/tests/new-lifecycle.test.mjs', 'other/scheduler.test.mjs'];
  const shards = Array.from({ length: 4 }, (_, i) => shardTests([...rest, ...sensitiveTools].reverse(), 'tools', { index: i + 1, count: 4 }));
  assert.deepEqual(shards[0], ['xj-dev/tests/repro-e2e.test.mjs', 'xj-dev/tests/repro-restore.test.mjs']);
  assert.deepEqual(shards[1], ['xj-dev/tests/env-removal.test.mjs', 'xj-dev/tests/integration.test.mjs']);
  assert.deepEqual(shards[2], ['xj-dev/tests/certificates.test.mjs', 'xj-dev/tests/local-status.test.mjs']);
  assert.deepEqual(shards[3], rest.sort());
  assert.equal(new Set(shards.flat()).size, rest.length + sensitiveTools.size);
  assert.throws(() => shardTests(rest, 'tools', { index: 1, count: 2 }), /i\/4/);
});

test('current checkout discovery equals the original recursive test sets, including external Python', () => {
  const root = dirname(import.meta.dirname);
  // An independent copy of the old classification guards against unintentionally
  // removing tests when the scheduler/discovery implementation changes.
  for (const [target, directory] of Object.entries(targetDirectories)) {
    const discovered = globSync('**/*.test.{ts,mjs,py}', { cwd: join(root, directory),
      exclude: ['**/node_modules/**', '**/dist/**', '**/evidence/**', '**/docs/archive/**'] })
      .map(path => path.replaceAll('\\', '/')).sort();
    const legacyExternal = path => /\.runtime\.test\.(?:ts|mjs)$/.test(path)
      || ['runner/node.rpc.test.ts', 'server/tutoring/test/real-provider-failures.test.ts'].includes(path);
    for (const external of [false, true]) {
      const expected = discovered.filter(path => legacyExternal(path) === external).map(path => directory + '/' + path);
      if (!expected.length && target !== 'contracts' && (external || !discovered.some(legacyExternal))) assert.throws(() => discoverTests(root, target, { external }), /No .* tests discovered/);
      else assert.deepEqual(discoverTests(root, target, { external }).sort(), expected);
    }
  }
});

test('test task commands use exact cwd, a single worker, and Python for .py tests', () => {
  const tasks = targetTasks('/fixture', 'tools', ['tools/xj-dev/tests/integration.test.mjs', 'tools/other.test.mjs', 'tools/i0-hdl/check.test.py']);
  assert.deepEqual(tasks.map(task => task.exclusive), [false, false, false]);
  assert(tasks.every(task => task.cwd === join('/fixture', 'tools')));
  assert.deepEqual(tasks[0].args.slice(0, 2), ['--test', '--test-concurrency=1']);
  assert.equal(tasks[2].command, process.platform === 'win32' ? 'python' : 'python3');
});

test('CLI defaults and compatibility include external, list, jobs and shards without a skip-build option', () => {
  assert.equal(parseOptions([]).jobs, defaultJobs());
  assert.equal(parseOptions(['--jobs', '8']).jobs, 8);
  assert.equal(parseOptions(['--group', 'tests']).group, 'tests');
  assert.deepEqual(parseOptions(['server', '--external', '--list', '--shard', '2/4', '--jobs', '3'], 'test').shard, { index: 2, count: 4 });
  assert.throws(() => parseOptions(['server', '--skip-build'], 'test'), /Usage/);
  assert.throws(() => parseOptions(['tools', '--shard', '1/3'], 'test'), /Usage/);
});

test('every prepare task points at a script that exists in the repository', () => {
  const repository = dirname(dirname(fileURLToPath(import.meta.url)));
  const tasks = verificationPlan(repository, parseOptions(['--group', 'prepare'])).flat();
  for (const task of tasks) {
    assert(existsSync(join(repository, task.args[0])), `${task.name} 指向的 ${task.args[0]} 不存在`);
  }
});

test('unit/server/tools interleave; only connections and unknown npm runners run exclusively last', t => {
  const { root, write } = fixture(t);
  write('package.json', JSON.stringify({ workspaces: ['apps/*', 'packages/*'] }));
  for (const path of ['apps/server', 'packages/contracts', 'packages/storage', 'packages/product-runtime']) {
    write(`${path}/package.json`, JSON.stringify({ scripts: { test: 'fixture' } }));
  }
  for (const path of ['scripts/check.test.mjs', 'apps/server/server.test.mjs', 'packages/storage/storage.test.mjs',
    'packages/product-runtime/product.test.mjs', 'packages/product-runtime/test/connections.test.ts', 'tools/tool.test.mjs']) write(path);
  for (const path of sensitiveTools) write('tools/' + path);
  write('packages/new-package/package.json', JSON.stringify({ scripts: { test: 'custom-runner' } }));
  mkdirSync(join(root, 'packages/contracts'), { recursive: true });
  const prepare = verificationPlan(root, parseOptions(['--group', 'prepare'])).flat();
  // 清单本身不再逐条抄进断言：多份副本正是新增检查时漏改的地方。
  // 这里只保证「每个检查项都有脚本」，脚本存在性由下一条用真实仓库校验。
  assert(prepare.length > 2);
  assert.deepEqual(prepare.slice(0, 2).map(task => task.name), ['typecheck', 'build']);
  assert(prepare.slice(2).every(task => task.name.startsWith('check:') && task.args.length === 1));
  const build = verificationPlan(root, parseOptions(['--group', 'build']));
  assert.deepEqual(build.flat().map(task => [task.group, task.name]), [['build', 'build']]);
  const staticChecks = verificationPlan(root, parseOptions(['--group', 'static']));
  assert.deepEqual(staticChecks.flat().map(task => task.name), prepare.filter(task => task.name !== 'build').map(task => task.name));
  assert(staticChecks.flat().every(task => task.group === 'static' && task.exclusive === false));
  const plan = verificationPlan(root, parseOptions(['--group', 'tests']));
  assert.deepEqual(plan[0].map(task => task.args), [['scripts/build.mjs', 'test']]);
  assert.equal(plan.length, 3);
  assert.deepEqual(plan[1].slice(0, 3).map(task => task.group), ['unit', 'server', 'tools']);
  assert.deepEqual([...new Set(plan[1].map(task => task.group))], ['unit', 'server', 'tools']);
  assert(plan[1].every(task => !task.exclusive));
  assert(plan[2].every(task => task.exclusive));
  assert.deepEqual(plan[2].map(task => task.name).sort(),
    ['workspace:packages/new-package', 'packages/product-runtime/test/connections.test.ts'].sort());
  assert.deepEqual(plan[1].filter(task => task.group === 'tools').map(task => task.name).sort(),
    ['tools/tool.test.mjs', ...[...sensitiveTools].map(path => 'tools/' + path)].sort());
  assert.equal(plan.flat().filter(task => task.name === 'build:test').length, 1);
  const unit = verificationPlan(root, parseOptions(['--group', 'unit']));
  assert(unit.at(-1).some(task => task.name === 'packages/product-runtime/test/connections.test.ts' && task.exclusive));
  const direct = targetTasks(root, 'product-runtime', discoverTests(root, 'product-runtime'));
  assert.equal(direct.find(task => task.name.endsWith('/connections.test.ts')).exclusive, true);
  assert.equal(direct.find(task => task.name.endsWith('/product.test.mjs')).exclusive, false);
});

test('new apps/packages test scripts are discovered automatically and run via an exclusive npm fallback', t => {
  const { root, write } = fixture(t);
  write('package.json', JSON.stringify({ workspaces: { packages: ['apps/*', 'packages/*', 'tools/*'] } }));
  write('scripts/check.test.mjs');
  for (const [directory, scripts] of [
    ['apps/new-app', { test: 'node --test custom.mjs' }],
    ['packages/new-package', { test: 'custom-runner' }],
    ['packages/no-tests', { build: 'tsc' }],
    ['packages/empty-test', { test: '  ' }],
    ['tools/new-tool', { test: 'node --test' }],
  ]) write(`${directory}/package.json`, JSON.stringify({ scripts }));
  assert.deepEqual(discoverTestWorkspaces(root).map(workspace => workspace.directory), ['apps/new-app', 'packages/new-package']);
  const plan = verificationPlan(root, parseOptions(['--group', 'unit']));
  const fallback = plan.flat().filter(task => task.name.startsWith('workspace:'));
  assert.deepEqual(fallback.map(task => task.name), ['workspace:apps/new-app', 'workspace:packages/new-package']);
  assert(fallback.every(task => task.group === 'unit' && task.exclusive && task.cwd === root && task.command === process.execPath));
  assert(plan.at(-1).every(task => task.exclusive));
  assert(plan.slice(1, -1).flat().every(task => !task.exclusive));
  assert.deepEqual(fallback.map(task => task.args.slice(1)), [['test', '--workspace', 'apps/new-app'], ['test', '--workspace', 'packages/new-package']]);
});

test('unit CI shards cover every Node/npm task once and own disjoint Vitest shards', t => {
  const { root, write } = fixture(t);
  write('package.json', JSON.stringify({ workspaces: ['apps/*', 'packages/*'] }));
  write('scripts/check.test.mjs');
  for (const path of ['apps/web', 'packages/storage', 'packages/new-workspace', 'packages/product-runtime']) {
    write(`${path}/package.json`, JSON.stringify({ scripts: { test: 'fixture' } }));
  }
  for (const name of ['a', 'b', 'c', 'd', 'e']) write(`packages/storage/${name}.test.mjs`);
  write('packages/product-runtime/test/connections.test.ts');
  const unitTasks = options => verificationPlan(root, options).flat().filter(task => task.group === 'unit');
  for (const checkout of [root, dirname(import.meta.dirname)]) {
    const full = verificationPlan(checkout, parseOptions(['--group', 'unit'])).flat().filter(task => task.group === 'unit');
    for (const count of [1, 2, 4, 7]) {
      const shards = Array.from({ length: count }, (_, index) => verificationPlan(checkout,
        parseOptions(['--group', 'unit', '--shard', `${index + 1}/${count}`])).flat().filter(task => task.group === 'unit'));
      const isWeb = task => task.name === 'web' || task.name.startsWith('web:');
      const nodeNames = tasks => tasks.filter(task => !isWeb(task)).map(task => task.name).sort();
      const actual = nodeNames(shards.flat());
      assert.deepEqual(actual, nodeNames(full));
      assert.equal(new Set(actual).size, actual.length);
      for (const [index, shard] of shards.entries()) {
        const web = shard.filter(isWeb);
        assert.equal(web.length, 1);
        assert(web[0].args.includes(`--shard=${index + 1}/${count}`));
        assert(web[0].args.includes('--maxWorkers=1'));
      }
    }
  }
  const singleWorker = unitTasks(parseOptions(['--group', 'unit', '--jobs', '1']));
  assert.equal(singleWorker.filter(task => task.name === 'web').length, 1);
});

test('local scheduling starts measured slow files first without losing interleaving or exclusivity', () => {
  const tasks = [
    { name: 'unit', group: 'unit' },
    { name: 'apps/server/runner/alu-check.test.ts', group: 'server' },
    { name: 'tools', group: 'tools' },
    { name: 'apps/server/tests/review.test.ts', group: 'server' },
    { name: 'exclusive', group: 'unit', exclusive: true },
    { name: 'tools/xj-dev/tests/repro-e2e.test.mjs', group: 'tools' },
    { name: 'web:1/4', group: 'unit' },
  ];
  const phases = scheduleTestPhases(tasks);
  assert.deepEqual(phases[0].map(task => task.name), ['web:1/4', 'apps/server/tests/review.test.ts', 'tools/xj-dev/tests/repro-e2e.test.mjs', 'unit', 'apps/server/runner/alu-check.test.ts', 'tools']);
  assert.deepEqual(phases[1], [tasks[4]]);
});
