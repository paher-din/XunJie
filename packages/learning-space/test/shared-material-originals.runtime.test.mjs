import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createFileBackend, openStorage, provisionStorage } from '@xunjie/storage';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { createLearningData, learningMigrations } from '../dist/learning-data/index.js';
import { createPdfMaterials, validatePdfMaterials } from '../dist/learning-data/pdf-materials.js';
import { createStudyCopies, validateStudyCopies } from '../dist/learning-data/study-copies.js';
import { createDownloadedCourses } from '../dist/courses/downloaded.js';
import { fixedPdf } from '../../../apps/server/tests/fixtures/pdf-material.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const actor = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'school', name: '学生' };
async function fixture(t) {
  const pg = await nativeFixture(), handles = [];
  t.after(async () => {
    try { for (const s of handles) await s.close().catch(() => {}); } finally { await pg.close(); }
  });
  return async (migrations = learningMigrations, owner = { environmentId: randomUUID(), serviceId: randomUUID() }) => {
    const root = join(pg.root, owner.serviceId), backend = createFileBackend({ id: 'files', root });
    const binding = await provisionStorage({ admin: pg.admin, migrations, owner, password: owner.serviceId });
    const store = await openStorage({ binding, migrations, backend });
    handles.push(store);
    const copies = createStudyCopies(store), data = createLearningData(store, { resolveBinding: async () => ({ ...owner, version: 1 }) });
    return { store, copies, data, root, owner };
  };
}
const descriptor = bytes => ({ materialId: randomUUID(), title: '课程.pdf', mediaType: 'application/pdf',
  sha256: sha(bytes), byteLength: bytes.length });
const release = material => ({ releaseId: randomUUID(), courseId: randomUUID(), taskId: randomUUID(), contentDigest: sha(material.title),
  formatVersion: 1, courseName: '课程', taskTitle: '任务', requirements: '阅读', objectives: [], materials: [material],
  capabilities: [], starterWorks: [], publishedAt: new Date().toISOString(), helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } });
const route = r => `releases/${r.releaseId}/materials/${r.materials[0].materialId}`;

test('concurrent release downloads and PDF imports share a physical original and retain version-specific metadata', async t => {
  const open = await fixture(t), { store, copies, data, root } = await open(), bytes = fixedPdf();
  const first = release(descriptor(bytes)), second = release({ ...descriptor(bytes), title: '修订版.pdf', chunked: true });
  for (const r of [first, second]) await copies.cache(actor, 'releases/' + r.releaseId, r);
  const reads = [];
  const courses = createDownloadedCourses(copies, async () => {}, async (_, path) => {
    reads.push(path);
    if (path === route(first)) return { ...first.materials[0], contentBase64: bytes.toString('base64') };
    const offset = Number(path.split('/').at(-1));
    assert.equal(path, route(second) + '/parts/' + offset);
    return { offset, contentBase64: bytes.subarray(offset, offset + 512).toString('base64') };
  });
  const read = r => courses.readMaterial(actor, r.releaseId, r.materials[0].materialId);
  const [one, two] = await Promise.all([read(first), read(second)]);
  assert.equal(one.title, '课程.pdf'); assert.equal(two.title, '修订版.pdf');
  const activity = await data.create(actor, { requestId: randomUUID(), goal: '阅读 PDF', question: '', references: [] });
  const binding = { associationId: randomUUID(), courseId: first.courseId, courseName: first.courseName,
    taskId: first.taskId, taskTitle: first.taskTitle, releaseId: first.releaseId, contentDigest: first.contentDigest,
    objectives: first.objectives, requirements: first.requirements, materials: first.materials,
    starterWorks: first.starterWorks, capabilities: first.capabilities, helpPolicy: first.helpPolicy };
  const pdf = createPdfMaterials(store, async () => ({ ...activity, course: binding }), courses);
  const doc = await pdf.importCourse(actor, activity.activityId, { requestId: randomUUID(), documentId: randomUUID(), materialId: one.materialId });
  assert.deepEqual(Buffer.from((await pdf.original(actor, activity.activityId, doc.documentId)).bytes), bytes);
  const cache = (await store.read('SELECT resource_id,value FROM study_copy_cache WHERE resource_id IS NOT NULL')).rows;
  assert.equal(cache.length, 2);
  assert.ok(cache.every(row => row.resource_id === cache[0].resource_id && !Object.hasOwn(row.value, 'contentBase64')));
  const reference = await store.resource(cache[0].resource_id);
  assert.deepEqual((await readdir(join(root, reference.locator.key, '..'))), [reference.resourceId]);
  assert.equal((await store.read('SELECT resource_id FROM pdf_documents')).rows[0].resource_id, reference.resourceId);
  await validateStudyCopies(store); await validatePdfMaterials(store);
  const collected = () => store.collect({ olderThan: new Date(Date.now() + 1000), resourceIds: [reference.resourceId] });

  // A verified refetch must repair the one shared original for both versions and the PDF.
  await writeFile(join(root, reference.locator.key), 'damaged on disk');
  assert.equal(await copies.cached(actor, route(second)), null);
  reads.length = 0;
  assert.deepEqual(await read(second), two); assert.ok(reads.length > 1);
  reads.length = 0;
  assert.deepEqual(await read(first), one); assert.deepEqual(reads, []);
  assert.deepEqual(Buffer.from((await pdf.original(actor, activity.activityId, doc.documentId)).bytes), bytes);
  await copies.cache(actor, route(first), null);
  await copies.cache(actor, route(second), null);
  assert.deepEqual(await collected(), []);
  await store.request({ requestId: randomUUID(), fingerprint: 'retire fixture document' }, async tx => {
    await tx.query('DELETE FROM pdf_documents WHERE document_id=$1', [doc.documentId]);
    await tx.unreference('pdf-document:' + doc.documentId); return null;
  });
  assert.deepEqual(await collected(), [reference.resourceId]);
  assert.deepEqual(await read(first), one);
  assert.equal((await store.resource(reference.resourceId)).sha256, one.sha256);
});

test('legacy inline downloads survive upgrade; corrupt partial downloads are refetched and only verified content is retained', async t => {
  const open = await fixture(t), before = await open(learningMigrations.filter(m => m.version < 37));
  const bytes = fixedPdf();
  const splitBytes = Buffer.concat([bytes, Buffer.from('\n')]);
  const full = release(descriptor(bytes)), split = release({ ...descriptor(splitBytes), chunked: true });
  const content = { ...full.materials[0], contentBase64: bytes.toString('base64') };
  const key = sha(JSON.stringify([actor.environmentId, actor.spaceId, actor.principalId]));
  const seed = [[route(full), content], [route(split) + '/parts/0', { offset: 0, contentBase64: Buffer.alloc(splitBytes.length).toString('base64') }]];
  for (const r of [full, split]) seed.push(['releases/' + r.releaseId, r]);
  await before.store.request({ requestId: randomUUID(), fingerprint: 'legacy inline rows' }, async tx => {
    for (const [name, value] of seed) await tx.query('INSERT INTO study_copy_cache VALUES($1,$2,$3,$4)', [key, actor, name, value]);
    return null;
  });
  await before.store.participant().closeWrites();
  await before.store.participant().closeDispatch();
  await before.store.close();
  const { store, copies } = await open(learningMigrations, before.owner);
  await store.participant().resume();
  let serveCorrupt = true, calls = 0;
  const courses = createDownloadedCourses(copies, async () => {}, async (_, path) => {
    assert.equal(path, route(split) + '/parts/0'); calls++;
    return { offset: 0, contentBase64: (serveCorrupt ? Buffer.alloc(splitBytes.length) : splitBytes).toString('base64') };
  });
  assert.deepEqual(await courses.readMaterial(actor, full.releaseId, content.materialId), content);
  assert.equal(calls, 0);
  const readSplit = () => courses.readMaterial(actor, split.releaseId, split.materials[0].materialId);
  await assert.rejects(readSplit, { code: 'corrupt' });
  assert.equal(await copies.cached(actor, route(split)), null);
  serveCorrupt = false;
  assert.equal((await readSplit()).contentBase64, splitBytes.toString('base64'));
  assert.equal(calls, 2);
  assert.equal(await copies.cached(actor, route(split) + '/parts/0'), null);
  assert.equal((await store.read('SELECT count(*)::int AS n FROM _storage_resources')).rows[0].n, 2);
  await validateStudyCopies(store);
});

test('a frozen legacy PDF transfers across migration with its original digest, pins and acknowledgement', async t => {
  const open = await fixture(t), old = await open(learningMigrations.filter(m => m.version < 37));
  const activity = await old.data.create(actor, { requestId: randomUUID(), goal: '冻结前的 PDF', question: '', references: [] });
  const bytes = fixedPdf(), documentId = randomUUID(), requestId = randomUUID();
  const body = { activityId: activity.activityId, name: '旧资料.pdf', documentId, requestId, sha256: sha(bytes),
    byteLength: bytes.length, pageCount: 2, pageLabels: [], state: 'ready' };
  await old.store.stageResource({ uploadId: documentId, bytes, scope: 'pdf-document:' + body.activityId, mediaType: 'application/pdf', contentVersion: 1 });
  await old.store.request({ requestId: 'pdf-upload:' + requestId, fingerprint: 'legacy' }, async tx => {
    await tx.query('INSERT INTO pdf_documents(document_id,activity_id,request_id,input_digest,body) VALUES($1,$2,$3,$4,$5)',
      [documentId, body.activityId, requestId, 'legacy', body]);
    await tx.reference('pdf-document:' + documentId, documentId); return body;
  });
  const transfer = await old.copies.exportScope(actor);
  await old.store.participant().closeWrites();
  await old.store.participant().closeDispatch();
  await old.store.close();
  const upgraded = await open(learningMigrations, old.owner);
  await upgraded.store.participant().resume();
  assert.deepEqual(await upgraded.copies.exportScope(actor), transfer);
  const target = await open();
  await target.store.participant().resume();
  const receipt = await target.copies.importScope(actor, transfer);
  assert.deepEqual(await target.copies.importScope(actor, transfer), receipt);
  assert.equal(receipt.digest, transfer.digest);
  assert.deepEqual(Buffer.from((await createPdfMaterials(target.store, target.data.open).original(actor, body.activityId, documentId)).bytes), bytes);
  assert.notEqual((await target.store.read('SELECT resource_id FROM pdf_documents')).rows[0].resource_id, documentId);
  await validateStudyCopies(target.store);
  assert.equal((await upgraded.copies.acknowledgeExport(actor, receipt)).state, 'acknowledged');
  await validatePdfMaterials(target.store);
});
