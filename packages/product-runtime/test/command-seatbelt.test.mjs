import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ensureCommandDirectory, materializeCommandSkills } from '../src/command-directory.ts';
import { planCommandSeatbelt, runSeatbeltCommand } from '../src/command-seatbelt.ts';

const darwin = process.platform === 'darwin';

function envFor(session) {
  return {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin',
    HOME: session, TMPDIR: path.join(session, 'tmp'), LANG: 'C',
  };
}

async function sessionPair(t) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'xj-seatbelt-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const session = await ensureCommandDirectory(dataRoot, randomUUID());
  const other = await ensureCommandDirectory(dataRoot, randomUUID());
  await mkdir(path.join(session, 'tmp'), { mode: 0o700 });
  await writeFile(path.join(dataRoot, 'secret.txt'), 'product-secret');
  await writeFile(path.join(other, 'other.txt'), 'other-secret');
  await materializeCommandSkills(session, [{ skillId: 'demo', path: 'script.py', bytes: Buffer.from('print("skill")\n') }]);
  const skills = path.join(session, 'skills');
  const plan = planCommandSeatbelt({
    sessionRoot: session,
    readOnlyRoots: [],
    denyReadRoots: [dataRoot, other],
  });
  assert.ok(plan);
  return { dataRoot, session, other, skills, plan };
}

async function run(plan, session, command) {
  return runSeatbeltCommand(plan, { command, cwd: session, env: envFor(session), killAfterMs: 15_000 });
}

test('命令沙箱配置和模拟器配置分开，并且不给监听', { skip: !darwin }, async t => {
  const { plan, session, skills } = await sessionPair(t);
  assert.equal(plan.profileVersion, 'xunjie-command-v1');
  assert.match(plan.profileText, /\(deny default\)/);
  assert.match(plan.profileText, /\(allow process-exec\)/);
  assert.doesNotMatch(plan.profileText, /network-bind/);
  assert.doesNotMatch(plan.profileText, /network-inbound/);
  assert.match(plan.profileText, /\(allow network-outbound\)/);
  assert.match(plan.profileText, new RegExp(session.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(skills.startsWith(session), true);
});

test('命令能写自己的目录并运行自己的脚本，写不了外面和另一会话', { skip: !darwin }, async t => {
  const { plan, session, other, dataRoot } = await sessionPair(t);
  const wrote = await run(plan, session, 'print -r -- inside > note.txt');
  assert.equal(wrote.exitCode, 0, wrote.stderr);
  assert.equal(await readFile(path.join(session, 'note.txt'), 'utf8'), 'inside\n');
  const outside = await run(plan, session, `print -r -- no > ${path.join(dataRoot, 'nope.txt')}`);
  assert.notEqual(outside.exitCode, 0);
  await assert.rejects(readFile(path.join(dataRoot, 'nope.txt'), 'utf8'));
  const ownScript = await run(plan, session, 'mkdir -p work && print -r -- \'print -r -- ran\' > work/run.zsh && /bin/zsh work/run.zsh');
  assert.equal(ownScript.exitCode, 0, ownScript.stderr);
  assert.match(ownScript.stdout, /ran/);
  const otherWrite = await run(plan, session, `print -r -- no > ${path.join(other, 'nope.txt')}`);
  assert.notEqual(otherWrite.exitCode, 0);
  await assert.rejects(readFile(path.join(other, 'nope.txt'), 'utf8'));
});

test('命令读不到产品数据、另一会话和用户主目录', { skip: !darwin }, async t => {
  const { plan, session, other, dataRoot } = await sessionPair(t);
  const secret = await run(plan, session, `cat ${path.join(dataRoot, 'secret.txt')}`);
  assert.notEqual(secret.exitCode, 0);
  assert.doesNotMatch(secret.stdout, /product-secret/);
  const sibling = await run(plan, session, `cat ${path.join(other, 'other.txt')}`);
  assert.notEqual(sibling.exitCode, 0);
  assert.doesNotMatch(sibling.stdout, /other-secret/);
  const home = await run(plan, session, `test -r ${homedir()}`);
  assert.notEqual(home.exitCode, 0);
});

test('出站可以连上，监听不行', { skip: !darwin }, async t => {
  const { plan, session } = await sessionPair(t);
  const outbound = await run(plan, session, '/usr/bin/curl -fsS --max-time 8 -o /dev/null https://example.com');
  assert.equal(outbound.exitCode, 0, outbound.stderr);
  const listen = await run(plan, session, '/usr/bin/python3 -c \'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(1); print("listening")\'');
  assert.notEqual(listen.exitCode, 0, listen.stdout + listen.stderr);
  assert.doesNotMatch(listen.stdout, /listening/);
});
