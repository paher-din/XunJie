import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { commandKillMs } from '@xunjie/agents/capabilities/command';
import { settleCommandExit, windowsCommandAccess, withSealedProcessEnv } from '../dist/command-windows.js';
import { commandHostKind, commandHostSupportsTool, hostCommandTool, prepareCommandSandbox, releaseCommandSandbox } from '../dist/command-host.js';
import { planCommandSeatbelt, runSeatbeltCommand } from '../dist/command-seatbelt.js';

const darwin = process.platform === 'darwin' && process.arch === 'arm64';
const windows = process.platform === 'win32' && process.arch === 'x64' && process.env.XJ_COMMAND_WINDOWS_PROBE === '1';

function context(sessionId) {
  return { identity: { actorId: randomUUID(), role: 'student' }, sessionId, turnId: randomUUID(),
    stepId: randomUUID(), toolCallId: randomUUID(), signal: new AbortController().signal, inputIds: [],
    originInputId: null, visibleAnswerInputIds: [], assertActive: async () => {}, ask: async () => ({ kind: 'closed' }) };
}

test('Apple Silicon 和 Windows x64 挂上命令工具，其他平台不挂', () => {
  assert.equal(commandHostKind('linux', 'x64'), 'unsupported');
  assert.equal(commandHostKind('win32', 'x64'), 'windows');
  assert.equal(commandHostKind('win32', 'arm64'), 'unsupported');
  assert.equal(commandHostKind('darwin', 'x64'), 'unsupported');
  assert.equal(commandHostSupportsTool('win32', 'x64'), true);
  assert.equal(commandHostSupportsTool('linux', 'x64'), false);
  if (darwin) assert.equal(commandHostKind(), 'seatbelt');
});

test('Windows 命令的读写名单只重新打开当前会话', () => {
  const access = windowsCommandAccess({
    sessionRoot: 'D:\\data\\command-workspaces\\a',
    denyReadRoots: ['D:\\data', 'C:\\Users\\h'],
    siblings: ['D:\\data\\command-workspaces\\b'],
    systemReads: ['C:\\Windows', 'D:\\data\\tools'],
  });
  const paths = list => list.map(entry => entry.path.toLowerCase());
  assert.deepEqual(paths(access.allowWrite), ['d:\\data\\command-workspaces\\a']);
  assert.ok(paths(access.allowRead).includes('d:\\data\\command-workspaces\\a'));
  assert.ok(paths(access.allowRead).includes('c:\\windows'));
  assert.equal(paths(access.allowRead).includes('d:\\data\\tools'), false);
  assert.equal(paths(access.denyRead).includes('d:\\data'), false);
  assert.ok(paths(access.denyRead).includes('c:\\users\\h'));
  assert.ok(paths(access.denyRead).includes('d:\\data\\command-workspaces\\b'));
  assert.equal(paths(access.denyRead).includes('d:\\data\\command-workspaces\\a'), false);
});

test('run_command 把结果留在命令目录，读不到产品数据，600 秒是宿主上限', { skip: !darwin }, async t => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'xj-command-host-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  await writeFile(path.join(dataRoot, 'secret.txt'), 'product-secret');
  const tool = hostCommandTool(dataRoot);
  assert.ok(tool);
  assert.equal(commandKillMs, 600_000);
  const sessionId = randomUUID();
  const wrote = await tool.execute({ toolCallId: randomUUID(), nativeCallId: 'run_command', callIndex: 0,
    name: 'run_command', input: { command: 'print -r -- inside > note.txt' }, executionMode: 'foreground' }, context(sessionId));
  assert.equal(wrote.outcome, 'success', wrote.summary);
  assert.match(wrote.summary, /"exitCode":0/);
  const note = await readFile(path.join(dataRoot, 'command-workspaces', sessionId, 'note.txt'), 'utf8');
  assert.equal(note, 'inside\n');
  const secret = await tool.execute({ toolCallId: randomUUID(), nativeCallId: 'run_command', callIndex: 0,
    name: 'run_command', input: { command: `cat ${path.join(dataRoot, 'secret.txt')}` }, executionMode: 'foreground' }, context(sessionId));
  assert.equal(secret.outcome, 'success');
  assert.equal(secret.data.sandboxDenied, true);
  assert.doesNotMatch(secret.summary, /product-secret/);
});

test('run_command 用实际命令沙箱读取指定 Skill，保留 workdir 并清理临时文件', { skip: !darwin && !windows }, async t => {
  if (windows) await prepareCommandSandbox();
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'xj-command-skill-'));
  const ctx = context(randomUUID()), skill = { skillId: randomUUID(), version: 2 };
  t.after(async () => {
    await releaseCommandSandbox(dataRoot, ctx.sessionId);
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 3 });
  });
  const workspace = path.join(dataRoot, 'command-workspaces');
  const session = path.join(workspace, ctx.sessionId);
  await mkdir(path.join(session, 'work'), { recursive: true });
  const tool = hostCommandTool(dataRoot, async (actualCtx, actualSkill) => {
    assert.equal(actualCtx, ctx);
    if (actualSkill.version !== skill.version) return [];
    assert.deepEqual(actualSkill, skill);
    return [
      { skillId: skill.skillId, path: 'SKILL.md', bytes: Buffer.from('固定说明') },
      { skillId: skill.skillId, path: 'references/例子.md', bytes: Buffer.from('配套原文') },
    ];
  });
  const invoke = input => tool.execute({ toolCallId: ctx.toolCallId, nativeCallId: 'command-skill', callIndex: 0,
    name: 'run_command', input, executionMode: 'foreground' }, ctx);
  assert.ok(tool.definition.inputSchema.properties.skill);
  const command = windows
    ? 'Get-Content -Encoding UTF8 -LiteralPath (Join-Path $env:XUNJIE_SKILL_DIR SKILL.md); Get-Content -Encoding UTF8 -LiteralPath (Join-Path $env:XUNJIE_SKILL_DIR references/例子.md); Set-Content -LiteralPath result.txt -Value kept'
    : 'cat "$XUNJIE_SKILL_DIR/SKILL.md" "$XUNJIE_SKILL_DIR/references/例子.md" && print kept > result.txt';
  const refused = await invoke({ command, workdir: 'work', skill: { ...skill, version: 1 } });
  assert.equal(refused.outcome, 'error', refused.summary);
  assert.equal(refused.data.code, 'skill-unavailable');
  assert.deepEqual(await readdir(path.join(session, 'work')), []);
  const result = await invoke({ command, workdir: 'work', skill });
  assert.equal(result.outcome, 'success', result.summary);
  assert.equal(result.data.exitCode, 0, result.summary);
  assert.equal(result.data.cwd, 'work');
  assert.match(result.data.stdout, /固定说明\s*配套原文/);
  assert.equal((await readFile(path.join(session, 'work', 'result.txt'), 'utf8')).trim(), 'kept');
  assert.deepEqual((await readdir(workspace)).sort(), ['.skill-staging', ctx.sessionId]);
  assert.deepEqual(await readdir(path.join(workspace, '.skill-staging')), []);
  assert.deepEqual((await readdir(session)).sort(), ['tmp', 'work']);

  const abort = new AbortController();
  ctx.signal = abort.signal;
  const started = path.join(session, 'work', 'started');
  const running = invoke({ workdir: 'work', skill, command: windows
    ? 'Set-Content -LiteralPath started -Value yes; Start-Sleep -Seconds 30'
    : 'print yes > started && sleep 30' });
  const cancelled = assert.rejects(running, { name: 'AgentError', code: 'cancelled' });
  try {
    let seen = false;
    for (let attempt = 0; !seen && attempt < 200; attempt++) {
      seen = await access(started).then(() => true, () => false);
      if (!seen) await delay(50);
    }
    assert.equal(seen, true);
  } finally {
    abort.abort();
    await cancelled;
  }
  assert.deepEqual((await readdir(workspace)).sort(), ['.skill-staging', ctx.sessionId]);
  assert.deepEqual(await readdir(path.join(workspace, '.skill-staging')), []);
  assert.deepEqual((await readdir(session)).sort(), ['tmp', 'work']);
});

test('到点后进程组被杀掉，不必真的等满 600 秒', { skip: !darwin }, async () => {
  const plan = planCommandSeatbelt({ sessionRoot: tmpdir(), readOnlyRoots: [], denyReadRoots: [tmpdir()] });
  assert.ok(plan);
  const started = Date.now();
  const result = await runSeatbeltCommand(plan, {
    command: 'sleep 30', cwd: tmpdir(), killAfterMs: 400,
    env: { PATH: '/usr/bin:/bin', HOME: tmpdir(), TMPDIR: tmpdir() },
  });
  assert.equal(result.timedOut, true);
  assert.ok(Date.now() - started < 5_000);
});

test('沙箱拉起期间宿主临时目录和用户路径不会交给库', async () => {
  const previous = { PATH: process.env.PATH, PATHEXT: process.env.PATHEXT, TEMP: process.env.TEMP, TMP: process.env.TMP };
  const homeBin = path.join(homedir(), `xj-not-on-path-${randomUUID()}`);
  const hostTemp = path.join(homedir(), 'AppData', 'Local', 'Temp');
  const session = 'D:\\data\\command-workspaces\\' + randomUUID();
  process.env.PATH = `${previous.PATH ?? ''}${path.delimiter}${homeBin}`;
  process.env.TEMP = hostTemp;
  try {
    let seen;
    await withSealedProcessEnv(session, ['D:\\data', homedir()], async () => {
      seen = { PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP };
      throw new Error('library failed');
    }).catch(error => { if (error.message !== 'library failed') throw error; });
    assert.equal(seen.TEMP, session + '\\tmp');
    assert.equal(seen.TMP, seen.TEMP);
    assert.equal(seen.PATH.includes(homeBin), false);
    assert.equal(process.env.TEMP, hostTemp);
    assert.equal(process.env.PATH, `${previous.PATH ?? ''}${path.delimiter}${homeBin}`);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('命令进程没启动时不是一条已结束的命令', async () => {
  const failed = new EventEmitter();
  const pending = settleCommandExit(failed);
  failed.emit('error', new Error('ENOENT'));
  await assert.rejects(pending, { reason: 'spawn-failed' });
  const exited = new EventEmitter();
  const done = settleCommandExit(exited);
  exited.emit('exit', 2, null);
  assert.deepEqual(await done, { exitCode: 2, timedOut: false });
});
