#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { failureEnvelope, printResult, resultEnvelope } from './src/envelope.mjs';
import { PINNED_NODE, TOOL_VERSION } from './src/paths.mjs';
import { locatePinnedRuntime } from './src/runtime.mjs';
import { reproRoute, baselineRoute } from './src/repro-routes.mjs';

const HELP = `xj-dev — XunJie 本地全栈开发环境

用法：
  node tools/xj-dev/xj-dev.mjs <命令> [选项]

命令：
  doctor    检查运行时、仓库、依赖、openssl、证书与当前环境状态
  up        启动（或恢复）当前工作树的本地全栈环境
  status    查看环境、进程、页面入口、数据归属与能力状态
  down      停止本工作树登记的环境；不删除任何数据
  delete    显式删除当前工作树/实例的已登记环境数据；保留永久锁守卫
  repro     capture --context FILE --out ZIP / inspect ZIP / restore ZIP [--target DIR] / verify ZIP
  baseline  list / publish --context FILE --version VERSION / use VERSION [--target DIR]

全局选项：
  --json            以 JSON 输出结果（默认即为 JSON；日志始终在 stderr）
  --worktree <dir>  指定工作树（默认：从当前目录向上查找）
  --instance <name> 同一工作树的额外独立环境实例（默认空）
  --help            显示帮助

说明：
  - 运行时需要精确的 Node ${PINNED_NODE}；doctor 会报告定位结果与安装方式。
  - 环境数据在仓库外工具目录（XJ_DEV_HOME，默认 ~/.xunjie/xj-dev/envs/<环境ID>/），
    重复 up 沿用数据不重置；显式 delete 删除已登记环境数据，之后 up 重建。
  - 每个工作树与实例使用自己的数据库、个人模型目录、证书与浏览器身份。
  - 复现包与基线在本地文件闭环中交接，不依赖云端服务或对象存储。
`;

function parseArgs(argv) {
  const options = { command: undefined, argument: undefined, extraArgs: [], worktree: undefined, instance: undefined, help: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--json') continue;
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    if (arg === '--worktree') { options.worktree = argv[++index]; continue; }
    if (arg === '--instance') { options.instance = argv[++index]; continue; }
    // Subcommands own their arguments; only the global environment flags above
    // are consumed here. #130 registers their handlers in commandRoutes below.
    if (['repro', 'baseline'].includes(options.command)) { options.extraArgs.push(arg); continue; }
    if (arg.startsWith('--')) throw Object.assign(new Error(`未知选项：${arg}`), { code: 'UNKNOWN_ARGUMENT' });
    if (options.command) throw Object.assign(new Error(`多余参数：${arg}`), { code: 'UNKNOWN_ARGUMENT' });
    options.command = arg;
  }
  return options;
}

async function main() {
  const argv = process.argv.slice(2);
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    printResult(failureEnvelope(TOOL_VERSION, 'parse', { stage: 'arguments', code: error.code ?? 'INVALID_ARGUMENTS', message: error.message, retryable: false, recovery: '运行 --help 查看用法。' }));
    process.exitCode = 1;
    return;
  }
  if (options.help || !options.command) {
    process.stdout.write(HELP);
    return;
  }
  const { resolveContext, doctor, up, status, down, deleteEnvironment } = await import('./src/commands.mjs');
  const commandRoutes = {
    repro: reproRoute,
    baseline: baselineRoute,
    doctor: (context) => doctor(context),
    up: (context, options, log) => up(context, log),
    status: (context) => status(context),
    down: (context) => down(context),
    delete: (context) => deleteEnvironment(context),
  };
  if (!Object.hasOwn(commandRoutes, options.command)) {
    printResult(failureEnvelope(TOOL_VERSION, options.command, { stage: 'arguments', code: 'UNKNOWN_COMMAND', message: `未知命令：${options.command}`, retryable: false, recovery: '运行 --help 查看命令。' }));
    process.exitCode = 1;
    return;
  }
  if (process.version !== PINNED_NODE) {
    let located;
    try {
      located = locatePinnedRuntime(process.env, undefined);
    } catch (error) {
      printResult(failureEnvelope(TOOL_VERSION, options.command, error));
      process.exitCode = 1;
      return;
    }
    const result = spawnSync(located.path, [fileURLToPath(import.meta.url), ...argv], { stdio: 'inherit' });
    process.exit(result.status ?? 1);
  }
  const { logLine } = await import('./src/envelope.mjs');
  const command = options.command;
  try {
    const context = resolveContext({ worktree: options.worktree, instance: options.instance });
    const log = message => logLine(message);
    const body = await commandRoutes[command](context, options, log);
    const envelope = resultEnvelope(TOOL_VERSION, command, body);
    printResult(envelope);
    if (!envelope.ok) process.exitCode = 1;
  } catch (error) {
    printResult(failureEnvelope(TOOL_VERSION, command, error));
    process.exitCode = 1;
  }
}

await main();
