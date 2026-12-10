import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDesktopFiles } from '../dist/desktop-files.js';
import { createLearningEntry } from '../dist/learning-http/index.js';

test('desktop catalogs use one original across conversation attachments and a versioned package', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xj-desktop-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const identity = { kind: 'personal', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const files = createDesktopFiles(root);
  const sessionId = randomUUID();
  const scope = '个人-' + createHash('sha256').update([identity.environmentId, identity.spaceId, identity.principalId].join('/')).digest('hex').slice(0, 24);
  const original = join(root, '原件', '指导.md');
  await mkdir(join(root, '原件'));
  await writeFile(original, '原文\n');
  await files.conversation(identity, '中文会话', {
    sessionId, messages: [
      { role: 'user', state: 'settled', text: '可见问题', createdAt: '2026-02-01T00:00:00.000Z' },
      { role: 'assistant', state: 'streaming', text: '尚未提交', createdAt: '2026-02-01T00:00:00.000Z' },
    ], inputs: [], thinking: [{ text: '内部过程' }],
  });
  await files.original(identity, '资料库', randomUUID(), '指导.md', original, sessionId);
  await files.package(identity, '技能', randomUUID(), '1', '指导', [{ filename: 'SKILL.md', path: original }]);
  const session = join(root, '会话', scope, sessionId);
  const text = await readFile(join(session, 'conversation.md'), 'utf8');
  assert.match(text, /中文会话[\s\S]+可见问题/);
  assert.doesNotMatch(text, /尚未提交|内部过程/);
  const [attachment] = await readdir(join(session, '附件'));
  assert.match(await readFile(join(session, '附件', attachment), 'utf8'), /%E6%8C%87%E5%AF%BC\.md/);
  const [packageName] = await readdir(join(root, '技能', scope));
  const packageFile = join(root, '技能', scope, packageName, '1', 'SKILL.md');
  assert.equal(await readFile(packageFile, 'utf8'), '原文\n');
  assert.equal((await lstat(packageFile)).ino, (await lstat(original)).ino);
});

test('desktop save reads the fixed school release through the current authorized account', async t => {
  const identity = { kind: 'school', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const subject = [identity.environmentId, identity.spaceId, identity.principalId].join('.');
  const key = 'school:' + randomUUID(), namespace = randomUUID(), releaseId = randomUUID(), materialId = randomUUID();
  const original = { materialId, title: '实验资料.pdf' };
  const reads = [], saved = [];
  const handle = createLearningEntry({
    environment: { profile: 'local', environmentId: randomUUID(), clientNamespace: namespace,
      services: [{ endpoint: 'http://127.0.0.1' }] },
    client: {
      async list() { return [{ key, identity }]; },
      async forward(...args) { reads.push(args); return original; },
    },
    async saveCourseOriginal(...args) { saved.push(args); },
  });
  const server = createServer(handle);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = (space, expected) => fetch('http://127.0.0.1:' + server.address().port + '/api/learning/files/course-material', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-xj-space': space,
      'x-xj-expected-subject': expected, 'x-xj-namespace': namespace },
    body: JSON.stringify({ releaseId, materialId }),
  });
  assert.equal((await post('school:' + randomUUID(), subject)).status, 403);
  assert.equal((await post(key, 'another-subject')).status, 403);
  assert.equal(reads.length, 0);
  assert.deepEqual(await (await post(key, subject)).json(), { saved: true });
  assert.deepEqual(reads, [[key.slice(7), `releases/${releaseId}/materials/${materialId}`, undefined, subject]]);
  assert.deepEqual(saved, [[identity, releaseId, materialId, original]]);
});
