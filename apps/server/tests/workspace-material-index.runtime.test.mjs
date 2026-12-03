import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkspaceMaterialIndex } from '@xunjie/learning-space/learning-data/workspace-material-index';
import { createLearningData, learningMigrations } from '@xunjie/learning-space';
import { createFileBackend, openStorage, provisionStorage } from '@xunjie/storage';
import { nativeFixture } from '../../../packages/storage/test/native-fixture.mjs';
import { ENGINE } from '../../../packages/learning-space/dist/pdf-engine/protocol.js';
import { fixedPdf } from './fixtures/pdf-material.mjs';
import { learningOwner } from './support/learning-owner.mjs';

test('the first open waits for a local model, reuses embeddings and respects live material versions', { timeout: 120000 }, async t => {
  const f = await learningOwner(t), learning = f.data, who = f.identity;
  const activity = async goal => (await learning.create(who, { requestId: randomUUID(), goal, question: '', references: [] })).activityId;
  const a = await activity('已打开的工作区'), b = await activity('独立工作区');
  const base64 = text => Buffer.from(text).toString('base64');
  const note = async (id, text) => learning.materials.receive(who, id, { requestId: randomUUID(), materialId: randomUUID(),
    name: '笔记.md', mediaType: 'text/markdown', dataBase64: base64(text) });
  const first = await note(a, '原件甲'), other = await note(b, '原件乙');
  let enabled = false, key = 'model-v1', pauseQuery;
  const embedded = [], count = async () => (await f.storage.read('SELECT count(*)::int AS n FROM workspace_index_documents WHERE complete')).rows[0].n;
  function indexer() {
    return createWorkspaceMaterialIndex(f.storage, { owner: async () => learning, writable: async () => true,
      temporaryDirectory: tmpdir(), model: async () => enabled ? { key, async embed(text) {
        embedded.push(text);
        if (text === '并发查询') await pauseQuery?.();
        const vector = Array(1024).fill(0); vector[0] = 1; return vector;
      } } : undefined });
  }
  async function waitFor(test, label) {
    for (let i = 0; i < 300; i++) { if (await test()) return; await delay(20); }
    assert.fail(label);
  }
  let index = indexer();
  f.beforeClose(() => index.close());
  index.focus(who, a);
  assert.equal((await index.search(who, a, { query: '查资料' })).status, 'model-unavailable');
  assert.equal(await count(), 0); assert.deepEqual(embedded, []);

  enabled = true; index.wake();
  await waitFor(async () => await count() === 1, 'the open workspace should index when its local model becomes available');
  index.focus(who, a); index.focus(who, a);
  const found = await index.search(who, a, { query: '查资料' });
  assert.equal(found.status, 'ready'); assert.equal(found.hits[0].source.id, first.materialId);
  assert.ok(!embedded.includes('原件乙'));
  await index.close(); index = indexer(); index.focus(who, a);
  assert.equal((await index.search(who, a, { query: '重开' })).hits[0].text, '原件甲');
  assert.equal(embedded.filter(s => s === '原件甲').length, 1);

  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  pauseQuery = () => { entered.resolve(); return resume.promise; };
  const inFlight = index.search(who, a, { query: '并发查询' });
  await entered.promise;
  try {
    await learning.materials.update(who, a, first.materialId, { requestId: randomUUID(), materialId: first.materialId,
      expectedVersion: 1, name: '笔记.md', dataBase64: base64('修订后的甲') });
  } finally { resume.resolve(); }
  assert.deepEqual((await inFlight).hits, [], 'superseded snippets must be suppressed even when the query is in flight');
  assert.equal(await index.canRead(who, a, found.hits[0].source), false);
  index.wake(a);
  await waitFor(async () => (await index.search(who, a, { query: '新版' })).hits.some(h => h.source.version === '2'), 'revised note');
  index.focus(who, b);
  await waitFor(async () => await count() === 2, 'second workspace');
  assert.deepEqual((await index.search(who, b, { query: '查资料' })).hits.map(h => h.source.id), [other.materialId]);
  key = 'model-v2'; index.wake();
  await waitFor(async () => embedded.filter(s => s === '原件乙').length === 2, 'changing model rebuilds its vectors');
  await learning.materials.remove(who, a, first.materialId, { requestId: randomUUID(), materialId: first.materialId, expectedVersion: 2 });
  index.wake(a);
  assert.deepEqual((await index.search(who, a, { query: '删除后' })).hits, []);
  await waitFor(async () => await count() === 1, 'removed index is pruned');
  await assert.rejects(index.search({ ...who, principalId: randomUUID() }, b, { query: '不可见' }));
});

test('an existing PDF page index upgrades in place and its authorized OCR pages supply embeddings', { timeout: 120000 }, async t => {
  const pg = await nativeFixture(), owner = { environmentId: randomUUID(), serviceId: randomUUID() }, password = randomUUID();
  const who = { environmentId: owner.environmentId, spaceId: randomUUID(), principalId: randomUUID(), kind: 'personal', name: '学生' };
  const authority = { resolveBinding: async () => ({ ...owner, version: 1 }) };
  const backend = createFileBackend({ id: 'existing-ocr', root: join(pg.root, 'objects') });
  let storage, index;
  t.after(async () => { try { await index?.close(); await storage?.close(); } finally { await pg.close(); } });
  async function open(migrations) {
    const binding = await provisionStorage({ admin: pg.admin, owner, password, migrations });
    return openStorage({ binding, backend, migrations });
  }
  const previous = learningMigrations.filter(migration => migration.version <= 41);
  assert.equal(previous.at(-1).name, 'school-submission-inbox-reads');
  storage = await open(previous);
  const oldLearning = createLearningData(storage, authority);
  const { activityId } = await oldLearning.create(who, { requestId: randomUUID(), goal: '沿用扫描件', question: '', references: [] });
  const original = await oldLearning.pdf.upload(who, activityId, { requestId: randomUUID(), documentId: randomUUID(),
    name: '读数.pdf', dataBase64: fixedPdf().toString('base64') });
  const subject = [who.environmentId, who.spaceId, who.principalId, who.kind].join('/');
  const ids = [subject, original.sha256, ENGINE + '/page-index-v1'];
  const inboxMark = [randomUUID(), randomUUID()];
  await storage.request({ requestId: randomUUID(), fingerprint: original.sha256 }, async tx => {
    await tx.query('INSERT INTO course_submission_notice_reads(teacher_id,submission_id) VALUES($1,$2)', inboxMark);
    await tx.query('INSERT INTO pdf_index_files(subject,sha,extractor,pages) VALUES($1,$2,$3,2)', ids);
    for (const [page, text] of [[1, ''], [2, 'Fixed evidence: 37 volts']]) {
      await tx.query("INSERT INTO pdf_index_pages(subject,sha,extractor,page,native_text,needs_ocr) VALUES($1,$2,$3,$4,'',true)", [...ids, page]);
      await tx.query("INSERT INTO pdf_index_ocr(subject,sha,extractor,page,model,ocr_text) VALUES($1,$2,$3,$4,'scan-model',$5)", [...ids, page, text]);
    }
    return null;
  });
  const participant = storage.participant();
  await participant.closeDispatch(); await participant.closeWrites(); await participant.drain();
  await storage.close(); storage = await open(learningMigrations);
  await storage.participant().resume();
  assert.equal((await storage.read('SELECT 1 FROM course_submission_notice_reads WHERE teacher_id=$1 AND submission_id=$2', inboxMark)).rows.length, 1);
  const learning = createLearningData(storage, authority);
  let starts = 0;
  index = createWorkspaceMaterialIndex(storage, { owner: async () => learning, temporaryDirectory: pg.root, writable: async () => true,
    ocr: async () => ({ model: 'scan-model', start: async () => { starts++; throw new Error('unexpected repeated OCR'); } }),
    model: async () => ({ key: 'cached-ocr-test', embed: async () => Array(1024).fill(1) }) });
  index.focus(who, activityId);
  const deadline = Date.now() + 15000;
  let result;
  do { await delay(80); result = await index.search(who, activityId, { query: '读数' }); } while (result.status === 'indexing' && Date.now() < deadline);
  assert.equal(result.status, 'ready'); assert.equal(starts, 0);
  assert.equal(result.hits[0].locator.page, 2); assert.match(result.hits[0].text, /37 volts/);
});
