import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createStudentAssistant } from '@xunjie/agents/student-assistant/index';
import { createDocumentTools, attachedSearchDocuments } from '@xunjie/agents/capabilities/documents/index';
import { createWorkspaceDataClient, createWorkspaceDataService } from '@xunjie/agents/transport/workspace-data';
import { agentDependencyMaterialSelectionSchema, agentDependencyDataResultSchemas } from '@xunjie/contracts/agent-dependencies';
import { createLearningData } from '@xunjie/learning-space';
import { createDevicePdfIndex } from '@xunjie/learning-space/learning-data/pdf-index';
import { createSessionMaterials } from '@xunjie/learning-space/learning-data/session-materials';
import { createDownloadedCourses } from '@xunjie/learning-space/courses/downloaded';
import { createOcrInstaller } from '../../../packages/product-runtime/dist/ocr-component/installer.js';
import { learningOwner, sessionDirectory, openSession } from './support/learning-owner.mjs';
import { indexedStudyPdf, encryptedPdf } from './fixtures/pdf-edge-cases.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const upload = (bytes, name = 'study.pdf') => ({ requestId: randomUUID(), documentId: randomUUID(), name, dataBase64: bytes.toString('base64') });
const scopeOf = activity => ({ kind: 'workspace', activityId: activity.activityId });
async function until(check, message, timeout = 75_000) {
  const end = Date.now() + timeout;
  do { const value = await check(); if (value) return value; await delay(75); } while (Date.now() < end);
  assert.fail(message);
}

test('page index backfills, gives native hits without a model, resumes completed scans and collects only the final binding', { timeout: 200_000 }, async t => {
  const f = await learningOwner(t), { identity } = f;
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'xj-pdf-index-'));
  const activity = await f.data.create(identity, { requestId: randomUUID(), goal: 'PDF index', question: '', references: [] });
  const scope = scopeOf(activity), actor = { identity, scope }, bytes = await indexedStudyPdf(), sha = hash(bytes);
  const existing = await f.data.pdf.upload(identity, activity.activityId, upload(bytes));
  const directory = sessionDirectory(f.storage, who => f.spaces.authorize(who), f.data.open);
  const openScope = (who, s) => s.kind === 'session' ? directory.read(who, s.sessionId) : f.data.open(who, s.activityId);
  let reader = null, index, calls = 0, active = 0, maxActive = 0;
  const options = { temporaryDirectory, runtime: async () => reader, openScope, writable: async () => true };
  f.beforeClose(async () => { await index?.close(); await rm(temporaryDirectory, { recursive: true, force: true }); });
  index = createDevicePdfIndex(f.storage, options);
  const hooks = { notice: (...args) => index.notice(...args), wake: who => index.wake(who), lookup: (...args) => index.lookup(...args) };
  const sessionMaterials = createSessionMaterials(f.storage, { openScope, pdfIndexNotice: hooks.notice, pdfIndexLookup: hooks.lookup });
  const data = createLearningData(f.storage, f.spaces, f.courses, {}, undefined, undefined, undefined, hooks);
  const query = (text) => index.find(actor, 'document/' + existing.documentId, sha, text);
  const count = async table => (await f.storage.read('SELECT count(*)::int AS n FROM ' + table + ' WHERE sha=$1', [sha])).rows[0].n;
  index.focus(identity, scope);
  await until(async () => await count('pdf_index_pages') === 9, 'all nine native layers must be visited while offline');
  assert.deepEqual((await query('Native course evidence')).map(x => [x.page, x.origin]), [[1, 'native']]);
  assert.deepEqual((await query('Fixed lab header')).map(x => x.page), [2]);
  assert.deepEqual((await query('Native caption')).map(x => x.page), [3]);
  assert.equal((await f.storage.read('SELECT page FROM pdf_index_pages WHERE needs_ocr ORDER BY page')).rows.length, 8);
  assert.equal(await count('pdf_index_ocr'), 0);
  assert.deepEqual(await index.coverage(actor, 'document/' + existing.documentId, sha), {
    state: 'waiting-component', totalPages: 9, completedPages: 1,
    failedPages: 0, nativeTextPages: 3, ocrPages: 0, pendingPages: 8, reason: null
  });
  const token = () => f.storage.read('SELECT page,xmin::text AS stamp FROM pdf_index_ocr WHERE sha=$1 ORDER BY page', [sha]);
  reader = {
    model: 'fixture/1', start: async () => {
      active++; maxActive = Math.max(maxActive, active); return {
        async recognize(_, signal) {
          calls++; if (calls === 3) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
          return { lines: ['Fixed lab header', '进位标志 ALU LAB 4072'] };
        }, close: async () => { active--; }
      };
    }
  };
  index.wake();
  await until(() => calls === 3, 'stop during the third scan');
  await index.close();
  assert.equal(active, 0);
  const partial = (await token()).rows;
  assert.equal(partial.length, 2);
  assert.deepEqual(await readdir(temporaryDirectory), []);
  index = createDevicePdfIndex(f.storage, options);
  index.focus(identity, scope);
  await until(async () => await count('pdf_index_ocr') === 8, 'resume the remaining scan pages');
  assert.deepEqual((await token()).rows.slice(0, 2), partial);
  assert.equal(maxActive, 1);
  assert.equal(calls, 9, 'one interrupted page is retried');
  assert.equal((await index.coverage(actor, 'document/' + existing.documentId, sha)).state, 'complete');
  assert.equal((await query('进位标志')).length, 8);
  assert.ok(!(await f.storage.read('SELECT ocr_text FROM pdf_index_ocr WHERE page=2')).rows[0].ocr_text.includes('Fixed lab header'));
  assert.equal((await f.storage.read('SELECT count(*)::int AS n FROM pdf_readings')).rows[0].n, 0);
  await assert.rejects(index.find({ identity: { ...identity, principalId: randomUUID() }, scope }, 'document/' + existing.documentId, sha, 'ALU'));
  const broken = await data.pdf.upload(identity, activity.activityId, upload(encryptedPdf()));
  await until(async () => (await f.storage.read('SELECT reason FROM pdf_index_files WHERE sha=$1', [broken.sha256])).rows[0]?.reason === 'encrypted',
    'subsequent uploads must enqueue without reopening the project');
  const session = await openSession(directory, identity), sessionScope = { kind: 'session', sessionId: session.sessionId };
  const sessionDoc = await sessionMaterials.pdf.upload(identity, sessionScope, upload(bytes));
  const sessionRef = { documentId: sessionDoc.documentId, sha256: sha };
  const retained = await sessionMaterials.pdf.read(identity, sessionScope, { documentId: sessionDoc.documentId, requestId: randomUUID(), pages: [2], region: null });
  const region = await sessionMaterials.pdf.read(identity, sessionScope, { documentId: sessionDoc.documentId, requestId: randomUUID(), pages: [2],
    region: { x: 0, y: 0, width: 0.4, height: 0.4 } });
  const turn = { identity, sessionId: session.sessionId, turnId: randomUUID(), originInput: { context: { materials: [{ kind: 'pdf', scope: sessionScope,
    objectId: sessionDoc.documentId, version: sha, requestId: sessionDoc.requestId, sha256: sha }] } } };
  const searchTool = grants => createDocumentTools({ scope: sessionScope, source: { sourceId: 'student', owner: f.target },
    pdfDocuments: grants, materials: { ...sessionMaterials, search: (who, s, input, selected) =>
      sessionMaterials.search(who, s, input, agentDependencyMaterialSelectionSchema.parse(selected)) } }).find(t => t.definition.name === 'search_materials');
  const execute = async (grants, query, extra = {}) => (await searchTool(grants).execute({ input: { query, ...extra } }, turn)).data;
  const fixed = { pdfReferences: [{ ...sessionRef, readingId: retained.readingId }] };
  assert.deepEqual((await execute([], '4072', fixed)).matches.map(m => [m.locator.page, m.readMethod]), [[2, 'ocr-pdf-text']]);
  assert.equal((await execute([], 'Native caption', fixed)).matches.length, 0);
  assert.equal((await execute([], 'Fixed lab header', { pdfReferences: [{ ...sessionRef, readingId: region.readingId }] })).matches.length, 0);
  assert.equal((await execute([], '4072', { pdfReferences: [] })).matches.length, 0);
  assert.equal((await execute(attachedSearchDocuments(turn), '4072')).matches.length, 0);
  await assert.rejects(execute([], '4072', { ...fixed, pdfDocuments: [sessionRef] }), { code: 'forbidden' });
  assert.deepEqual(attachedSearchDocuments({ ...turn, sessionId: randomUUID() }), []);
  const whole = await execute(attachedSearchDocuments(turn), '4072', { pdfDocuments: [sessionRef] });
  assert.ok(whole.matches.some(m => m.locator.page === 3 && m.source.documentId === sessionDoc.documentId && !m.source.readingId));
  const assistant = createStudentAssistant({ materialSearchOwner: sessionMaterials, compaction: false });
  const history = [{ id: 'search', role: 'tool', sources: [{ source: { kind: 'tool-call', toolName: 'search_materials', source: whole.source } }] }];
  const retainsSearch = async input => (await assistant.authorizeHistory(input, history)).some(entry => entry.id === 'search');
  assert.equal(await retainsSearch(turn), true);
  assert.equal(await retainsSearch({ ...turn, originInput: { context: { materials: [] } } }), false);
  assert.equal(await retainsSearch({ ...turn, turnId: randomUUID() }), false);
  assert.equal(await retainsSearch({ ...turn, identity: { ...identity, principalId: randomUUID() } }), false);
  assert.deepEqual(await sessionMaterials.pdf.reading(identity, sessionScope, retained.readingId), retained);
  assert.equal(retained.pages[0].textOrigin, 'native');
  assert.equal(retained.pages[0].ocr, 'not-performed');
  const adopted = await sessionMaterials.adopt(identity, scope, {
    kind: 'pdf', requestId: randomUUID(), documentId: randomUUID(),
    source: { scope: sessionScope, documentId: sessionDoc.documentId, sha256: sha }
  });
  assert.equal((await index.find(actor, 'document/' + adopted.documentId, sha, '4072')).length, 8);
  await data.pdf.remove(identity, activity.activityId, existing.documentId, { requestId: randomUUID() });
  await assert.rejects(query('4072'));
  await data.pdf.remove(identity, activity.activityId, adopted.documentId, { requestId: randomUUID() });
  assert.equal(await count('pdf_index_ocr'), 8, 'independent session binding retains output');
  await directory.update(identity, { requestId: randomUUID(), sessionId: session.sessionId, deleted: true });
  assert.equal(await retainsSearch(turn), false);
  assert.equal(await count('pdf_index_files'), 0);
  assert.equal(await count('pdf_index_ocr'), 0);
});

test('verified downloaded release and personal source index locally under their respective accounts', { timeout: 240_000 }, async t => {
  const f = await learningOwner(t), root = await mkdtemp(join(tmpdir(), 'xj-course-index-'));
  const bytes = await indexedStudyPdf(3), sha = hash(bytes);
  const actor = { ...f.identity, kind: 'school', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const material = { materialId: randomUUID(), title: 'Lab.pdf', mediaType: 'application/pdf', byteLength: bytes.length, sha256: sha };
  const release = {
    formatVersion: 1, courseId: randomUUID(), taskId: randomUUID(), releaseId: randomUUID(), contentDigest: 'a'.repeat(64), courseName: 'Lab',
    taskTitle: 'Manual', publishedAt: new Date().toISOString(), objectives: ['Read'], requirements: 'Read PDF', materials: [material], starterWorks: [],
    capabilities: [], helpPolicy: { version: 1, questions: 'allowed', scope: 'course' }
  };
  const activity = {
    activityId: randomUUID(), identity: actor, target: { environmentId: actor.environmentId, serviceId: randomUUID(), version: 1 },
    goal: 'Manual', question: '', references: [], status: 'open', createdAt: release.publishedAt, course: { ...release, associationId: randomUUID() }
  };
  delete activity.course.formatVersion; delete activity.course.publishedAt;
  let index, runtime = null;
  const hooks = { notice: (...args) => index?.notice(...args), wake: who => index?.wake(who), lookup: (...args) => index.lookup(...args) };
  const copies = createLearningData(f.storage, f.spaces, undefined, {}, undefined, undefined, undefined, hooks).studyCopies;
  const downloaded = createDownloadedCourses(copies, async who => assert.equal(who.principalId, actor.principalId));
  const local = createLearningData(f.storage, { resolveBinding: async () => f.target }, downloaded, {}, undefined, undefined, undefined, hooks);
  const installer = createOcrInstaller({ root: join(root, 'component') });
  f.beforeClose(async () => { await index?.close(); await installer.close(); await rm(root, { recursive: true, force: true, maxRetries: 4 }); });
  index = createDevicePdfIndex(f.storage, {
    temporaryDirectory: join(root, 'pages'), runtime: async () => runtime,
    writable: async () => true, openScope: (who, s) => who.kind === 'school' ? local.open(who, s.activityId) : f.data.open(who, s.activityId)
  });
  const actorScope = { identity: actor, scope: scopeOf(activity) }, prefix = 'releases/' + release.releaseId, id = 'course/' + release.releaseId + '/' + material.materialId;
  await copies.importActivities(actor, [activity]); await copies.cache(actor, prefix, release);
  await assert.rejects(index.find(actorScope, id, sha, '4072'), 'a pointer cannot supply an original');
  assert.equal((await f.storage.read('SELECT * FROM pdf_index_files')).rowCount, 0);
  assert.equal((await index.coverage(actorScope, id, sha)).state, 'waiting-original');
  const archive = process.env.XUNJIE_TEST_OCR_ARCHIVE;
  if (archive) {
    assert.equal((await installer.importArchive(createReadStream(archive))).phase, 'ready');
    runtime = await installer.runtime();
  } else runtime = { model: 'fixture/2', start: async () => ({ recognize: async () => ({ lines: ['进位标志 ALU LAB 4072'] }), close: async () => { } }) };
  await copies.cache(actor, prefix + '/materials/' + material.materialId, { ...material, contentBase64: bytes.toString('base64') });
  const courseHits = await until(async () => { const hits = await index.find(actorScope, id, sha, '4072'); return hits.length === 2 && hits; }, 'course download completion triggers indexing');
  assert.deepEqual(courseHits.map(h => [h.page, h.origin]), [[2, 'ocr'], [3, 'ocr']]);
  assert.ok((await index.find(actorScope, id, sha, '进位标志')).length === 2);
  const courseSearch = await local.search.library(actor, activity.activityId, '进位标志');
  assert.deepEqual(courseSearch.matches.map(m => [m.source.releaseId, m.source.materialId, m.locator.page, m.readMethod]), [
    [release.releaseId, material.materialId, 2, 'ocr-pdf-text'], [release.releaseId, material.materialId, 3, 'ocr-pdf-text']]);
  const service = createWorkspaceDataService({ learning: local, courses: downloaded, assertWritable: async () => {} });
  const client = createWorkspaceDataClient(async call => {
    const raw = await service(call);
    return call.operation === 'data' ? agentDependencyDataResultSchemas[call.args[0]].parse(raw) : raw;
  });
  assert.deepEqual((await client.data.search.search(actor, activity.activityId, { query: '进位标志' })).matches, courseSearch.matches);
  const project = await f.data.create(f.identity, { requestId: randomUUID(), goal: 'Personal', question: '', references: [] });
  const personal = { identity: f.identity, scope: scopeOf(project) };
  await assert.rejects(index.find(personal, id, sha, '4072'));
  index.focus(f.identity, personal.scope);
  const doc = await createLearningData(f.storage, f.spaces, f.courses, {}, undefined, undefined, undefined, hooks).pdf.upload(f.identity, project.activityId, upload(bytes));
  await until(async () => (await index.find(personal, 'document/' + doc.documentId, sha, '进位标志')).length === 2, 'the same PDF is indexed under the personal account');
  assert.equal((await f.storage.read('SELECT count(DISTINCT subject)::int AS n FROM pdf_index_ocr')).rows[0].n, 2);
  assert.equal((await f.storage.read('SELECT count(*)::int AS n FROM pdf_readings')).rows[0].n, 0);
  const personalFilter = { query: '4072', scope: { courseMaterials: false, pdfDocumentIds: [doc.documentId], skillAttachments: false } };
  const outside = await local.search.search(actor, activity.activityId, personalFilter, { pdfDocuments: [{ documentId: doc.documentId, sha256: sha }] });
  assert.equal(outside.matches.length, 0);
  assert.ok(outside.sources.every(s => !s.source?.label));
  const inWorkspace = await local.pdf.upload(actor, activity.activityId, upload(bytes, '我的实验.pdf'));
  const old = await local.pdf.read(actor, activity.activityId, { requestId: randomUUID(), documentId: inWorkspace.documentId, pages: [2], region: null });
  const pdfRef = { source: { kind: 'pdf', activityId: activity.activityId, documentId: inWorkspace.documentId, documentSha256: sha, readingId: old.readingId } };
  const within = await client.data.search.search(actor, activity.activityId, { query: '进位标志', scope: { courseMaterials: false } }, { pdfReferences: [pdfRef] });
  assert.deepEqual(within.matches.map(m => [m.locator.page, m.source.readingId]), [[2, old.readingId]]);
  const both = await local.search.library(actor, activity.activityId, '进位标志');
  assert.deepEqual(both.matches.map(m => [m.source.kind, m.locator.page]), [['course-material', 2], ['course-material', 3], ['pdf', 2], ['pdf', 3]]);
  await local.pdf.remove(actor, activity.activityId, inWorkspace.documentId, { requestId: randomUUID() });
  assert.ok((await local.search.library(actor, activity.activityId, '进位标志')).matches.every(m => m.source.kind === 'course-material'));
  await copies.observePdfAccess(actor, [activity.activityId], []);
  await assert.rejects(index.find(actorScope, id, sha, '4072'));
  assert.equal((await f.storage.read('SELECT count(DISTINCT subject)::int AS n FROM pdf_index_ocr')).rows[0].n, 1);
  await copies.observePdfAccess(actor, [activity.activityId], [activity.activityId]);
  index.focus(actor, actorScope.scope);
  await until(async () => (await index.find(actorScope, id, sha, '4072')).length === 2, 'reconfirmed permission rebuilds from the local copy');
  await copies.uncache(actor, prefix + '/materials/' + material.materialId);
  await assert.rejects(index.find(actorScope, id, sha, '4072'));
  assert.equal((await f.storage.read('SELECT count(DISTINCT subject)::int AS n FROM pdf_index_ocr')).rows[0].n, 1);
});
