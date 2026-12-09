import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { contentManifest, runBuildGraph } from './build-cache.mjs';
import { buildServer } from './build-server.mjs';

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const workspaces = {
  contracts: 'packages/contracts', storage: 'packages/storage',
  'agent-runtime': 'packages/agent-runtime', 'model-gateway': 'packages/model-gateway',
  'learning-space': 'packages/learning-space', agents: 'packages/agents',
  server: 'apps/server', 'product-runtime': 'packages/product-runtime', ui: 'packages/ui', web: 'apps/web', 'local-runtime': 'apps/local-runtime',
};
const dependencies = {
  contracts: [], storage: ['contracts'],
  'agent-runtime': ['contracts', 'storage', 'model-gateway'], 'model-gateway': ['contracts', 'storage'],
  'learning-space': ['contracts', 'storage'],
  agents: ['agent-runtime', 'model-gateway', 'learning-space', 'publication-preview', 'contracts', 'storage'],
  server: ['contracts', 'storage', 'agents', 'agent-runtime', 'model-gateway', 'learning-space'],
  'product-runtime': ['contracts', 'storage', 'agents', 'agent-runtime', 'model-gateway', 'learning-space'], ui: ['contracts'], web: ['contracts', 'ui'], 'local-runtime': ['product-runtime'],
};
const excluded = name => /(?:^|\/)(?:node_modules|dist|dist-runtime|dist-home|\.git|\.cache|\.verification|\.playwright|test-results|playwright-report|evidence)(?:\/|$)/.test(name)
  || /\.tsbuildinfo$/.test(name);
const environment = env => Object.fromEntries(Object.entries(env).filter(([key]) =>
  /^(?:VITE_|TS_|TSC_|BROWSERSLIST|XUNJIE_)/.test(key) || ['NODE_ENV', 'NODE_OPTIONS', 'SOURCE_DATE_EPOCH', 'TZ', 'LANG'].includes(key))
  .filter(([key]) => key !== 'XUNJIE_VITE_CACHE_DIR').sort(([a], [b]) => a.localeCompare(b)));

/** Resolve from the workspace, never from the root/.bin shim (server uses TS7). */
export async function resolveTool(root, workspace, name, bin, from) {
  const require = createRequire(from ?? join(root, workspaces[workspace], 'package.json'));
  const manifest = require.resolve(`${name}/package.json`);
  const metadata = JSON.parse(await readFile(manifest, 'utf8'));
  const executable = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.[bin];
  if (!executable) throw new Error(`Missing ${bin} executable in ${name}`);
  return { path: join(dirname(manifest), executable), directory: dirname(manifest), metadata, require: createRequire(manifest) };
}

async function toolIdentity(tool) {
  const files = await contentManifest(tool.directory, ['.'], { exclude: name => /(?:^|\/)node_modules(?:\/|$)/.test(name) });
  const native = [];
  // TS7, esbuild and Rollup dispatch to platform packages. Identify their bytes.
  for (const name of Object.keys(tool.metadata.optionalDependencies ?? {})) {
    let manifest;
    try { manifest = tool.require.resolve(`${name}/package.json`); }
    catch (error) { if (['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) continue; throw error; }
    native.push([name, await contentManifest(dirname(manifest), ['.'], { exclude: path => /(?:^|\/)node_modules(?:\/|$)/.test(path) })]);
  }
  return { name: tool.metadata.name, version: tool.metadata.version, files, native };
}

export async function createBuildTasks({ root = repository, env = process.env } = {}) {
  const tasks = {};
  const tools = new Map();
  const tool = (workspace, name = 'typescript', bin = 'tsc') => {
    const key = `${workspace}:${name}`;
    if (!tools.has(key)) tools.set(key, (async () => {
      const from = workspace === 'web' && ['esbuild', 'rollup'].includes(name)
        ? join((await tool('web', 'vite', 'vite')).directory, 'package.json') : undefined;
      return resolveTool(root, workspace, name, bin, from);
    })());
    return tools.get(key);
  };
  const common = async () => ({
    node: { version: process.version, versions: process.versions, platform: process.platform, arch: process.arch },
    env: environment(env),
    files: await contentManifest(root, ['package.json', 'package-lock.json', '.npmrc', '.node-version', '.nvmrc',
      // npm can change the installed graph without rewriting the root lock.
      // Include independent workspace installs and parent resolution locations.
      'node_modules/.package-lock.json', 'apps/node_modules/.package-lock.json', 'packages/node_modules/.package-lock.json',
      ...Object.values(workspaces).map(path => `${path}/node_modules/.package-lock.json`),
      'scripts/build.mjs', 'scripts/build-cache.mjs', 'scripts/build-server.mjs']),
  });
  const fingerprint = (workspace, paths, names = [['typescript', 'tsc']]) => async () => ({
    common: await common(),
    source: await contentManifest(root, [
      ...paths.map(path => join(workspaces[workspace], path)),
      // Web consumes the UI workspace directly from source, including its CSS and assets.
      ...(workspace === 'web' ? ['packages/ui/src', 'packages/ui/package.json', 'scripts/build-personal-home.mjs'] : []),
    ], { exclude: excluded }),
    tools: await Promise.all(names.map(async ([name, bin]) => toolIdentity(await tool(workspace, name, bin)))),
  });
  for (const [name, path] of Object.entries(workspaces)) {
    if (name === 'web' || name === 'ui') continue;
    tasks[name] = {
      deps: dependencies[name], outputs: [`${path}/dist`],
      requiredOutputs: [`${path}/dist/${name === 'server' ? 'server/main' : name === 'local-runtime' ? 'cli' : 'index'}.js`],
      fingerprint: fingerprint(name, ['.']),
      async run({ run, signal }) {
        const compiler = (await tool(name)).path;
        if (name === 'server') return buildServer({ root, compiler, run });
        if (name === 'contracts') {
          const cache = join(root, '.cache/xunjie-build');
          await mkdir(cache, { recursive: true });
          const staging = await mkdtemp(join(cache, 'contracts-'));
          const dist = join(root, path, 'dist');
          try {
            await run(process.execPath, [compiler, '-p', 'tsconfig.json', '--outDir', staging], { cwd: join(root, path) });
            signal?.throwIfAborted();
            const staged = await contentManifest(staging, ['.'], { required: true });
            const existing = await contentManifest(dist, ['.']);
            signal?.throwIfAborted();
            // Instrumented CLI readers can rebuild under a different loader
            // environment. Keep their live dependency untouched when it matches.
            if (JSON.stringify(staged) !== JSON.stringify(existing)) {
              await rm(dist, { recursive: true, force: true });
              await rename(staging, dist);
            }
          } finally { await rm(staging, { recursive: true, force: true }); }
          return;
        }
        await rm(join(root, path, 'dist'), { recursive: true, force: true });
        await run(process.execPath, [compiler, '-p', 'tsconfig.json'], { cwd: join(root, path) });
      },
    };
    tasks[`${name}:typecheck`] = {
      // Emitting with the same tsconfig already checks the complete package.
      // Server alone has a distinct, wider test-inclusive checking config.
      deps: name === 'server' ? [...dependencies[name], 'product-runtime'] : [name], outputs: [], fingerprint: fingerprint(name, ['.']),
      async run({ run }) {
        if (name !== 'server') return;
        if (name === 'server') await run(process.execPath, ['tools/check-runtime.mjs'], { cwd: join(root, path) });
        await run(process.execPath, [(await tool(name)).path, '-p', 'tsconfig.json', '--noEmit'], { cwd: join(root, path) });
      },
    };
  }
  const previewOutput = 'packages/learning-space/.cache/publication-preview';
  tasks['publication-preview'] = {
    deps: ['contracts'], outputs: [previewOutput], requiredOutputs: [previewOutput + '/review.js'],
    fingerprint: fingerprint('web', ['src/component-preparation', 'src/tool-execution', 'vite.publication.config.ts', '../../components/alu-icarus-runtime'],
      [['vite', 'vite'], ['esbuild', 'esbuild'], ['rollup', 'rollup']]),
    async run({ run }) {
      await run(process.execPath, [(await tool('web', 'vite', 'vite')).path, 'build', '--config', 'vite.publication.config.ts'], { cwd: join(root, workspaces.web) });
    },
  };
  // UI is a source workspace consumed directly by Vite. Check every exported
  // component even when a particular application entry does not import it.
  tasks.ui = {
    deps: [], outputs: [], fingerprint: fingerprint('ui', ['.']),
    async run({ run }) {
      await run(process.execPath, [(await tool('ui')).path, '--noEmit', '-p', 'tsconfig.json'], { cwd: join(root, workspaces.ui) });
    },
  };
  tasks['ui:typecheck'] = { deps: ['ui'], outputs: [], fingerprint: fingerprint('ui', ['.']), async run() {} };
  tasks['web:src'] = {
    deps: ['contracts', 'ui'], outputs: [],
    fingerprint: fingerprint('web', ['src', 'tsconfig.json', 'package.json', '.env', '.env.local', '.env.production', '.env.production.local']),
    async run({ run }) {
      await run(process.execPath, [(await tool('web')).path, '--noEmit', '-p', 'tsconfig.json'], { cwd: join(root, workspaces.web) });
    },
  };
  tasks['web:node'] = {
    // E2E specs type-check against emitted product-runtime types.
    deps: ['contracts', 'ui', 'product-runtime'], outputs: [], fingerprint: fingerprint('web', ['.']),
    async run({ run }) {
      await run(process.execPath, [(await tool('web')).path, '--noEmit', '-p', 'tsconfig.node.json'], { cwd: join(root, workspaces.web) });
    },
  };
  for (const [id, output, args] of [['web', 'dist', []], ['web:runtime', 'dist-runtime', ['--config', 'vite.runtime.config.ts']]]) {
    const homeRenderer = 'packages/product-runtime/dist-home';
    tasks[id] = {
      deps: ['web:src'], outputs: [`${workspaces.web}/${output}`, ...(id === 'web:runtime' ? [homeRenderer] : [])],
      requiredOutputs: [`${workspaces.web}/${output}/index.html`, ...(id === 'web:runtime' ? [homeRenderer + '/personal-home.cjs'] : [])],
      fingerprint: fingerprint('web', ['.', '../../plugins/teacher-component-design'], [['vite', 'vite'], ['esbuild', 'esbuild'], ['rollup', 'rollup']]),
      async run({ run }) {
        await rm(join(root, workspaces.web, output), { recursive: true, force: true });
        await run(process.execPath, [(await tool('web', 'vite', 'vite')).path, 'build', ...args], { cwd: join(root, workspaces.web) });
        if (id === 'web:runtime') {
          await run(process.execPath, [join(root, 'scripts/build-personal-home.mjs'), join(root, homeRenderer)], { cwd: root });
        }
      },
    };
  }
  return tasks;
}

export function expandTargets(targets = 'all') {
  const all = [...Object.keys(workspaces), 'web:runtime'];
  return [...new Set((Array.isArray(targets) ? targets : [targets]).flatMap(value => {
    const target = value.replace(/^@xunjie\//, '');
    if (['all', 'test', 'tools:test'].includes(target)) return all;
    if (target === 'typecheck') return Object.keys(workspaces).filter(name => name !== 'web').map(name => `${name}:typecheck`).concat('web:src', 'web:node');
    if (target === 'web:typecheck') return ['web:src', 'web:node'];
    if (target.endsWith(':test')) {
      const name = target.slice(0, -5);
      if (['server', 'product-runtime', 'local-runtime'].includes(name)) return all;
      // The learning-data HTTP body tests consume the public product HTTP adapter.
      if (name === 'learning-space') return ['product-runtime'];
      if (name in workspaces) return name === 'web' ? ['web', 'web:runtime'] : [name];
    }
    if (target in workspaces || ['publication-preview', 'web:runtime', 'web:src', 'web:node'].includes(target)
      || (target.endsWith(':typecheck') && target.slice(0, -10) in workspaces)) return [target];
    throw new Error(`Unknown build target: ${value}`);
  }))];
}

/** Content-checked preparation only. No test execution or test-result caching. */
export async function ensureBuild(targets = 'all', options = {}) {
  const { force = false, signal, env = process.env, root = repository, log = console.log, args = [] } = options;
  const expanded = expandTargets(targets);
  const tasks = await createBuildTasks({ root, env });
  if (args.length) {
    if (expanded.length !== 1 || !['web', 'web:runtime', ...Object.keys(workspaces).filter(name => name !== 'web')].includes(expanded[0])) {
      throw new Error('Custom build arguments require exactly one workspace build target.');
    }
    const id = expanded[0];
    const workspace = id === 'web:runtime' ? 'web' : id;
    tasks[id] = {
      ...tasks[id], outputs: [], requiredOutputs: [], cache: false,
      fingerprint: async () => ({ custom: args }),
      async run({ run }) {
        const cwd = join(root, workspaces[workspace]);
        if (workspace === 'web') {
          const vite = await resolveTool(root, 'web', 'vite', 'vite');
          await run(process.execPath, [vite.path, 'build', ...(id === 'web:runtime' ? ['--config', 'vite.runtime.config.ts'] : []), ...args], { cwd });
        } else {
          const compiler = (await resolveTool(root, workspace, 'typescript', 'tsc')).path;
          if (workspace === 'server') await buildServer({ root, compiler, run, args });
          else await run(process.execPath, [compiler, '-p', 'tsconfig.json', ...args], { cwd });
        }
      },
    };
  }
  return runBuildGraph({ root, tasks, targets: expanded, force, signal, env, log });
}

/**
 * npm rebuilds a Windows command line for `run <script> -- <args>` and quotes
 * every passthrough argument; cmd keeps the inner quotes, so Vite later
 * receives `"C:\out\web"` as part of a relative path. Strip that one quoting
 * layer. Values are never re-quoted by us: the caller already received them
 * as separate argv entries.
 */
export function normalizePassthroughArgs(args, platform = process.platform) {
  if (platform !== 'win32') return [...args];
  return args.map(arg => {
    let value = arg;
    while (/^"([^"]*)"$/.test(value)) value = value.slice(1, -1);
    return value;
  });
}

export function parseBuildArgs(argv, platform = process.platform) {
  const split = argv.indexOf('--');
  const flags = split < 0 ? argv : argv.slice(0, split);
  const args = normalizePassthroughArgs(split < 0 ? [] : argv.slice(split + 1), platform);
  if (flags.length === 1 && ['--help', '-h'].includes(flags[0])) return { help: true };
  if (flags.filter(arg => arg === '--force').length > 1 || flags.some(arg => arg.startsWith('-') && arg !== '--force')
    || flags.filter(arg => arg !== '--force').length > 1) throw new Error('Usage: node scripts/build.mjs [all|<workspace>|typecheck|test] [--force] [-- <compiler/Vite arguments>]');
  const target = flags.find(arg => arg !== '--force') ?? 'all';
  expandTargets(target);
  return { target, force: flags.includes('--force'), args };
}

export async function buildCli(argv = process.argv.slice(2)) {
  const options = parseBuildArgs(argv);
  if (options.help) {
    console.log('Usage: node scripts/build.mjs [all|<workspace>|typecheck|test] [--force]\nWorkspace custom compiler/Vite arguments follow -- and are never cached.');
    return;
  }
  const controller = new AbortController();
  let interrupted;
  const stop = signal => { interrupted = signal; controller.abort(new Error(`Build interrupted: ${signal}`)); };
  const interrupt = () => stop('SIGINT');
  const terminate = () => stop('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  try { await ensureBuild(options.target, { ...options, signal: controller.signal }); }
  catch (error) { process.exitCode = interrupted === 'SIGINT' ? 130 : interrupted === 'SIGTERM' ? 143 : 1; throw error; }
  finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  buildCli().catch(error => { console.error(`[build] ${error.message}`); process.exitCode ||= 1; });
}
