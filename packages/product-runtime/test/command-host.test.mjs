import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { commandKillMs } from '@xunjie/agents/capabilities/command';
import { settleCommandExit, windowsCommandAccess, withSealedProcessEnv } from '../src/command-windows.ts';
import { commandHostKind, commandHostSupportsTool, hostCommandTool } from '../dist/command-host.js';
import { planCommandSeatbelt, runSeatbeltCommand } from '../dist/command-seatbelt.js';

const darwin = process.platform === 'darwin' && process.arch === 'arm64';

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
