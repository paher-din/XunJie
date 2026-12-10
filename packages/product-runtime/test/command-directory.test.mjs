import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { StorageError } from '@xunjie/storage';
import { ensureCommandDirectory, materializeCommandSkills, reapCommandSkillInputs, removeCommandDirectory, withCommandSkillFiles } from '../src/command-directory.ts';

async function fixture(t) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'xj-command-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  return dataRoot;
}

test('重启只清理失去宿主的命令输入目录', async t => {
  const dataRoot = await fixture(t);
  const session = await ensureCommandDirectory(dataRoot, randomUUID());
  const staging = path.join(path.dirname(session), '.skill-staging');
  for (const parent of [staging, session]) {
    await mkdir(path.join(parent, '.skill-input-DEMO12'));
    await writeFile(path.join(parent, '.skill-input-DEMO12', 'SKILL.md'), '上次运行');
  }
  await writeFile(path.join(session, 'result.txt'), '运行结果');
  await reapCommandSkillInputs(dataRoot);
  assert.deepEqual(await readdir(staging), []);
  assert.deepEqual(await readdir(session), ['result.txt']);
});

test('命令目录按会话创建，再次确保不换目录', async t => {
  const dataRoot = await fixture(t);
  const sessionId = randomUUID();
  const first = await ensureCommandDirectory(dataRoot, sessionId);
  await writeFile(path.join(first, 'keep.txt'), 'stay');
  const second = await ensureCommandDirectory(dataRoot, sessionId);
  assert.equal(second, first);
  assert.equal(await readFile(path.join(second, 'keep.txt'), 'utf8'), 'stay');
  if (process.platform !== 'win32') {
    const mode = (await lstat(first)).mode & 0o777;
    assert.equal(mode, 0o700);
  }
});

test('会话标识不能把命令目录建到数据根外面', async t => {
  const dataRoot = await fixture(t);
  await assert.rejects(() => ensureCommandDirectory(dataRoot, '../outside'), StorageError);
  const names = await readdir(dataRoot);
  assert.deepEqual(names, []);
});

test('已授权技能写进 skills，越界路径和符号链接不会改到目录外', async t => {
  const dataRoot = await fixture(t);
  const outside = path.join(dataRoot, 'outside.txt');
  await writeFile(outside, 'intact');
  const session = await ensureCommandDirectory(dataRoot, randomUUID());
  await materializeCommandSkills(session, [{ skillId: 'skill-1', path: 'scripts/run.py', bytes: Buffer.from('print(1)\n') }]);
  const script = path.join(session, 'skills', 'skill-1', 'scripts', 'run.py');
  assert.equal(await readFile(script, 'utf8'), 'print(1)\n');
  if (process.platform !== 'win32') assert.equal((await lstat(script)).mode & 0o777, 0o444);
  await materializeCommandSkills(session, [{ skillId: 'skill-1', path: 'scripts/run.py', bytes: Buffer.from('print(2)\n') }]);
  assert.equal(await readFile(script, 'utf8'), 'print(2)\n');
  await assert.rejects(() => materializeCommandSkills(session, [{ skillId: '../skill-1', path: 'run.py', bytes: Buffer.from('x') }]), StorageError);
  await assert.rejects(() => materializeCommandSkills(session, [{ skillId: 'skill-1', path: '../../outside.txt', bytes: Buffer.from('changed') }]), StorageError);
  assert.equal(await readFile(outside, 'utf8'), 'intact');
  const linked = path.join(session, 'skills', 'skill-1', 'scripts', 'linked.py');
  await symlink(outside, linked);
  await materializeCommandSkills(session, [{ skillId: 'skill-1', path: 'scripts/linked.py', bytes: Buffer.from('local') }]);
  assert.equal(await readFile(outside, 'utf8'), 'intact');
  assert.equal(await readFile(linked, 'utf8'), 'local');
  assert.equal((await lstat(linked)).isSymbolicLink(), false);
  await symlink(dataRoot, path.join(session, 'skills', 'skill-1', 'escaped'));
  await assert.rejects(() => materializeCommandSkills(session, [{
    skillId: 'skill-1', path: 'escaped/file.py', bytes: Buffer.from('no'),
  }]), StorageError);
  assert.equal(await readFile(outside, 'utf8'), 'intact');
  assert.equal((await readdir(dataRoot)).includes('file.py'), false);
});

test('删除命令目录不会跟着符号链接删掉外面的文件', async t => {
  const dataRoot = await fixture(t);
  const sessionId = randomUUID();
  const session = await ensureCommandDirectory(dataRoot, sessionId);
  const outside = path.join(dataRoot, 'kept.txt');
  await writeFile(outside, 'kept');
  await symlink(outside, path.join(session, 'link.txt'));
  await removeCommandDirectory(dataRoot, sessionId);
  await assert.rejects(lstat(session));
  assert.equal(await readFile(outside, 'utf8'), 'kept');
  await removeCommandDirectory(dataRoot, sessionId);
});

test('每次调用单独交付 Skill，失败和无效文件只清理本次输入', async t => {
  const dataRoot = await fixture(t);
  const session = await ensureCommandDirectory(dataRoot, randomUUID());
  const files = [{ skillId: 'demo', path: 'SKILL.md', bytes: Buffer.from('fixed') }];
  await withCommandSkillFiles(session, 'demo', files, async outer => {
    let inner;
    await assert.rejects(withCommandSkillFiles(session, 'demo', files, async root => {
      inner = root;
      assert.notEqual(inner, outer);
      assert.equal(await readFile(path.join(inner, 'SKILL.md'), 'utf8'), 'fixed');
      throw new Error('command stopped');
    }), /command stopped/);
    await assert.rejects(lstat(inner), { code: 'ENOENT' });
    const invalid = ['../outside.txt', 'C:secret.txt', 'references\\other.md'];
    if (process.platform === 'win32') invalid.push('references/com¹.txt', 'references/a?.md');
    for (const path of invalid) {
      await assert.rejects(withCommandSkillFiles(session, 'demo', [...files, { ...files[0], path }],
        async () => assert.fail('malformed input ran')), StorageError);
    }
    if (process.platform !== 'win32') {
      const attachment = { ...files[0], path: 'references/example?.md' };
      await withCommandSkillFiles(session, 'demo', [...files, attachment], async root => {
        assert.equal(await readFile(path.join(root, attachment.path), 'utf8'), 'fixed');
      });
    }
    assert.equal(await readFile(path.join(outer, 'SKILL.md'), 'utf8'), 'fixed');
  });
  assert.deepEqual(await readdir(session), []);
  const workspace = path.dirname(session);
  assert.deepEqual((await readdir(workspace)).sort(), ['.skill-staging', path.basename(session)]);
  assert.deepEqual(await readdir(path.join(workspace, '.skill-staging')), []);
});

test('命令目录的父级如果是符号链接就拒绝创建', async t => {
  const dataRoot = await fixture(t);
  const elsewhere = await mkdtemp(path.join(tmpdir(), 'xj-command-else-'));
  t.after(() => rm(elsewhere, { recursive: true, force: true }));
  await symlink(elsewhere, path.join(dataRoot, 'command-workspaces'));
  await assert.rejects(() => ensureCommandDirectory(dataRoot, randomUUID()), StorageError);
  assert.deepEqual(await readdir(elsewhere), []);
});
