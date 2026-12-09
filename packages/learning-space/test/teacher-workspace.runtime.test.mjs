import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createFileBackend, openStorage, provisionStorage, StorageError } from '@xunjie/storage';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { createTeacherWorkspace, learningMigrations } from '../dist/learning-data/index.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(),
  kind: 'school', name: '教师' };
const courseId = randomUUID(), taskA = randomUUID(), taskB = randomUUID();
const course = {
  courseId, name: '数字逻辑',
  tasks: [
    { taskId: taskA, title: '设计 ALU', summary: '完成四位 ALU', releases: [] },
    { taskId: taskB, title: '验证 ALU', summary: '验证边界输入', releases: [] },
  ],
};

async function fixture(t) {
  const pg = await nativeFixture(), handles = [];
  t.after(async () => { try { for (const value of handles.reverse()) await value.close(); } finally { await pg.close(); } });
  const owner = { environmentId: randomUUID(), serviceId: randomUUID() };
  const binding = await provisionStorage({ admin: pg.admin, owner, password: randomUUID(), migrations: learningMigrations });
  const backend = createFileBackend({ id: 'files', root: pg.root + '/objects' });
  const store = await openStorage({ binding, migrations: learningMigrations, backend });
  handles.push(store);
  const releases = new Map(), drafts = new Map(), previews = new Map();
  const legacy = [], legacyBytes = new Map(), discarded = [];
  const sourceReleases = new Map(), sourceMaterials = new Map();
  const state = { catalog: 'ok', release: 'ok', material: 'ok' };
  let visibleCourse = structuredClone(course);
  let resultUnavailable = true;
  const delegate = async (_identity, _courseId, command) => {
    if (command.action === 'storeActivityComponent' && state.storeComponent) return state.storeComponent(command.bundle);
    if (command.action === 'readActivityComponent' && state.readComponent) return state.readComponent(command.tool);
    if (command.action === 'legacyDrafts') return { drafts: legacy };
    if (command.action === 'readDraftMaterial') {
      const bytes = legacyBytes.get(command.assetId);
      if (!bytes) throw new StorageError('missing');
      return { offset: command.offset, contentBase64: bytes.subarray(command.offset, command.offset + 1024 * 1024).toString('base64') };
    }
    if (command.action === 'read') {
      const draft = drafts.get(command.draftId);
      if (!draft) throw new StorageError('missing');
      return draft;
    }
    if (command.action === 'create') {
      const draft = { draftId: randomUUID(), courseId, revision: 1, updatedAt: new Date().toISOString(), fields: command.fields };
      drafts.set(draft.draftId, draft);
      return draft;
    }
    if (command.action === 'save') {
      const prior = drafts.get(command.draftId);
      if (!prior || prior.revision !== command.revision) throw new StorageError('conflict');
      const draft = { ...prior, revision: command.revision + 1, updatedAt: new Date().toISOString(), fields: command.fields };
      drafts.set(draft.draftId, draft);
      return draft;
    }
    if (command.action === 'preview') {
      const previous = previews.get(command.requestId);
      if (previous) return previous;
      const draft = drafts.get(command.draftId);
      if (!draft || draft.revision !== command.revision) throw new StorageError('conflict');
      const preview = { previewId: randomUUID(), requestId: command.requestId, candidateReleaseId: randomUUID(),
        draftId: command.draftId, revision: command.revision, fields: draft.fields, blocking: [],
        scope: command.scope ?? 'course', componentPreparation: [], visibleMaterialTitles: [] };
      previews.set(command.requestId, preview);
      return preview;
    }
    if (command.action === 'confirm') {
      await state.onConfirm?.();
      const releaseId = randomUUID();
      releases.set(command.requestId, { kind: 'course-release', requestId: command.requestId, courseId,
        taskId: randomUUID(), releaseId, contentDigest: '0'.repeat(64),
        publishedAt: new Date().toISOString(), materials: [] });
      throw new StorageError('unavailable');
    }
    if (command.action === 'result') {
      if (resultUnavailable) { resultUnavailable = false; return null; }
      return releases.get(command.requestId) ?? null;
    }
    if (command.action === 'discardDraft') {
      discarded.push(command.draftId);
      return { discarded: true };
    }
    throw new StorageError('invalid');
  };
  const deps = {
    async authorize() {},
    async catalog() {
      if (state.catalog !== 'ok') throw new StorageError(state.catalog);
      return { courses: [visibleCourse] };
    },
    async readRelease(_identity, _courseId, releaseId) {
      if (state.release !== 'ok') throw new StorageError(state.release);
      const release = sourceReleases.get(releaseId);
      if (!release) throw new StorageError('missing');
      return release;
    },
    async readReleaseMaterial(_identity, _courseId, releaseId, materialId) {
      if (state.material !== 'ok') throw new StorageError(state.material);
      const release = sourceReleases.get(releaseId);
      const bytes = sourceMaterials.get(`${releaseId}:${materialId}`);
      const material = release?.materials.find(item => item.materialId === materialId);
      if (!material || !bytes) throw new StorageError('missing');
      return { materialId, title: material.title, mediaType: material.mediaType, byteLength: material.byteLength,
        sha256: material.sha256, contentBase64: bytes.toString('base64') };
    },
    async readReleaseMaterialPart(_identity, _courseId, releaseId, materialId, offset) {
      if (state.material !== 'ok') throw new StorageError(state.material);
      const bytes = sourceMaterials.get(`${releaseId}:${materialId}`);
      if (!bytes || offset >= bytes.byteLength) throw new StorageError('missing');
      return { offset, contentBase64: bytes.subarray(offset, offset + 1024 * 1024).toString('base64') };
    },
    async roster() { return []; },
    delegate,
  };
  const workspace = () => createTeacherWorkspace(store, deps);
  const addRelease = (release, materials) => {
    sourceReleases.set(release.releaseId, release);
    for (const material of materials) sourceMaterials.set(`${release.releaseId}:${material.materialId}`, material.bytes);
    const task = visibleCourse.tasks.find(item => item.taskId === release.taskId);
    if (task) task.releases = [{ releaseId: release.releaseId, contentDigest: release.contentDigest,
      objectives: release.objectives, publishedAt: release.publishedAt,
      ...(release.deadlineAt ? { deadlineAt: release.deadlineAt } : {}) }];
  };
  return {
    store, workspace, legacy, legacyBytes, discarded, state, sourceReleases, addRelease,
    catalogCourse: () => visibleCourse,
    setCatalogCourse: value => { visibleCourse = value; },
  };
}

test('publication preflight checks the exact component at the destination school', async t => {
  const { workspace, state } = await fixture(t);
  const execute = command => workspace().execute(identity, courseId, command);
  const bytes = Buffer.from('<!doctype html><main>课堂活动</main>');
  const manifest = { formatVersion: 4, preparationProtocolVersion: 2, hostApiVersion: 1,
    componentId: randomUUID(), version: 1, title: '证据归类', requiredCapabilities: [],
    entry: { resourceId: randomUUID(), mediaType: 'text/html', byteLength: bytes.length, sha256: sha(bytes) },
    stateVersion: 1, initialState: {}, stateShape: { type: 'object', properties: {} } };
  const bundle = { requestId: randomUUID(), manifest, contentBase64: bytes.toString('base64') };
  await execute({ action: 'storeActivityComponent', bundle });
  const tool = { key: 'evidence', title: manifest.title, placement: 'step', componentId: manifest.componentId,
    version: 1, sha256: manifest.entry.sha256, sourceKind: 'library', formatVersion: 4 };
  const draft = await execute({ action: 'create', requestId: randomUUID(), fields: { title: '课堂调查',
    summary: '归类证据', requirements: '说明理由', checklist: [], objectives: [], publicMaterials: [],
    assessment: '', helpPolicy: { version: 1, questions: 'allowed', scope: 'course' }, activityTools: [tool] } });
  const preview = () => execute({ action: 'preview', draftId: draft.draftId, revision: draft.revision, requestId: randomUUID() });
  state.storeComponent = () => { throw new StorageError('invalid'); };
  const rejected = await preview();
  assert.match(rejected.blocking[0], /学校接收.*证据归类.*invalid/);
  await assert.rejects(execute({ action: 'confirm', requestId: rejected.requestId, previewId: rejected.previewId }), { code: 'conflict' });
  state.storeComponent = imported => assert.deepEqual(imported.manifest, manifest);
  state.readComponent = () => ({ ...bundle, manifest: { ...manifest, version: 2 } });
  assert.match((await preview()).blocking[0], /学校回读.*conflict/);
  state.readComponent = binding => {
    assert.equal(binding.sourceKind, undefined);
    assert.equal(binding.sha256, manifest.entry.sha256);
    return bundle;
  };
  assert.deepEqual((await preview()).blocking, []);
});

test('teacher workspace preserves a save made while publication waits for the school', async t => {
  const { workspace, state } = await fixture(t);
  const execute = command => workspace().execute(identity, courseId, command);
  const fields = { title: '原版本', summary: '原任务内容', requirements: '原任务要求',
    checklist: [], objectives: [], publicMaterials: [], assessment: '',
    helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } };
  const draft = await execute({ action: 'create', requestId: randomUUID(), fields });
  const preview = await execute({ action: 'preview', requestId: randomUUID(), draftId: draft.draftId,
    revision: draft.revision, scope: 'course' });
  const command = { action: 'confirm', requestId: preview.requestId, previewId: preview.previewId };
  const savedRequestId = randomUUID();
  state.onConfirm = async () => {
    state.onConfirm = undefined;
    await execute({ action: 'save', requestId: savedRequestId, draftId: draft.draftId,
      revision: draft.revision, fields: { ...fields, title: '发布期间保存的新版' } });
  };
  await assert.rejects(execute(command), { code: 'unavailable' });
  const result = await execute(command);
  const latest = await execute({ action: 'read', draftId: draft.draftId });
  assert.equal(latest.fields.title, '发布期间保存的新版');
  assert.equal(latest.taskId, result.taskId);
  assert.equal(latest.baseReleaseId, result.releaseId);
  assert.equal(latest.revision, 3);
  const receipt = await execute({ action: 'draftSaveResult', requestId: savedRequestId });
  assert.equal(receipt.revision, 2);
  assert.equal(receipt.fields.title, latest.fields.title);
  assert.equal(await workspace().execute({ ...identity, principalId: randomUUID() }, courseId,
    { action: 'draftSaveResult', requestId: savedRequestId }), null);
});

test('agent draft edits compare the fixed baseline under lock and retain an atomic review receipt', async t => {
  const { workspace } = await fixture(t);
  const execute = command => workspace().execute(identity, courseId, command);
  const fields = { title: '进位观察', summary: '原任务内容', requirements: '原任务要求',
    checklist: [], objectives: [], publicMaterials: [], assessment: '',
    helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } };
  const draft = await execute({ action: 'create', requestId: randomUUID(), fields });
  const save = (changes, merge) => ({ action: 'save', requestId: randomUUID(), draftId: draft.draftId,
    revision: draft.revision, fields: { ...fields, ...changes }, ...(merge ? { merge } : {}) });
  const read = () => execute({ action: 'read', draftId: draft.draftId });
  await execute(save({ requirements: '教师已保存的要求' }));
  const command = save({ summary: 'Agent 修改任务内容' }, { prefillId: randomUUID() });
  const merged = await execute(command);
  assert.equal(merged.status, 'merged');
  assert.equal(merged.beforeRevision, 2);
  assert.equal(merged.draft.revision, 3);
  assert.deepEqual(merged.changedFields, ['summary']);
  assert.equal(merged.draft.fields.requirements, '教师已保存的要求');
  assert.deepEqual(await execute(command), merged);
  assert.deepEqual(await execute({ action: 'draftSaveResult', requestId: command.requestId }), merged);
  const unchanged = await execute(save({ requirements: '教师已保存的要求' }, { prefillId: randomUUID() }));
  assert.deepEqual(unchanged.changedFields, []);
  assert.equal(unchanged.draft.revision, 3);

  const overlap = save({ title: '尚待审阅的新标题', requirements: 'Agent 修改的要求' }, { prefillId: randomUUID() });
  const review = await execute(overlap);
  assert.equal(review.status, 'prefilled');
  assert.deepEqual(review.conflicts, ['requirements']);
  assert.equal(review.fields.title, '尚待审阅的新标题');
  assert.equal(review.target.revision, 3);
  assert.deepEqual(await read(), merged.draft);
  assert.deepEqual(await execute(overlap), review);
  assert.deepEqual(await execute({ action: 'draftSaveResult', requestId: overlap.requestId }), review);
  assert.equal(await workspace().execute({ ...identity, principalId: randomUUID() }, courseId,
    { action: 'draftSaveResult', requestId: overlap.requestId }), null);

  const live = await read();
  const unsaved = await execute({ ...save({ title: 'Agent 修改标题' }, { prefillId: randomUUID(),
    workingFields: [{ field: 'title', text: '教师尚未保存的标题' }] }),
    revision: live.revision, fields: { ...live.fields, title: 'Agent 修改标题' } });
  assert.deepEqual(unsaved.conflicts, ['title']);
  assert.deepEqual(await read(), live);
});

test('chat file saves are atomic and retain replayable import and review receipts', async t => {
  const { workspace } = await fixture(t);
  const service = workspace();
  const execute = command => service.execute(identity, courseId, command);
  const first = Buffer.from('第一份课件'), second = Buffer.from('第二份课件');
  const source = bytes => ({ kind: 'personal-material', scope: { kind: 'session', sessionId: randomUUID() },
    objectId: randomUUID(), requestId: randomUUID(), sha256: sha(bytes), version: 1 });
  const one = source(first), two = source(second);
  const attachments = [{ name: '一.txt', reference: one }, { name: '二.txt', reference: two }];
  const fields = { title: '进位实验', summary: '任务内容', requirements: '任务要求',
    checklist: [], objectives: [], publicMaterials: [], assessment: '',
    helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } };
  const command = { action: 'createWithSessionMaterials', requestId: randomUUID(), fields, attachments };
  let rejectSecond = true;
  const load = async ref => {
    if (ref.objectId === two.objectId && rejectSecond) throw new StorageError('forbidden');
    const bytes = ref.objectId === one.objectId ? first : second;
    return { bytes, title: ref.objectId === one.objectId ? '一.txt' : '二.txt', mediaType: 'text/plain', sha256: sha(bytes) };
  };
  await assert.rejects(service.saveWithSessionMaterials(identity, courseId, command, load), { code: 'forbidden' });
  assert.deepEqual(await execute({ action: 'list' }), []);
  rejectSecond = false;
  const created = await service.saveWithSessionMaterials(identity, courseId, command, load);
  assert.equal(created.revision, 1);
  assert.equal(created.fields.title, fields.title);
  assert.equal(created.fields.publicMaterials.length, 2);
  assert.deepEqual(await execute({ action: 'draftSaveResult', requestId: command.requestId }), created);

  const importCommand = { requestId: randomUUID(), attachment: one, draftId: created.draftId, revision: 1 };
  const imported = await service.importSessionMaterial(identity, courseId, importCommand, load);
  const latest = await execute({ action: 'save', requestId: randomUUID(), draftId: created.draftId, revision: 1,
    fields: { ...created.fields, publicMaterials: [...created.fields.publicMaterials, { title: '新资料', url: 'https://example.org/' }] } });
  const unavailable = async () => { throw new StorageError('forbidden'); };
  assert.deepEqual(await service.importSessionMaterial(identity, courseId, importCommand, unavailable), imported);
  await assert.rejects(service.importSessionMaterial(identity, courseId, { ...importCommand, attachment: two }, load), { code: 'identity-conflict' });

  const third = Buffer.from('新的会话附件'), three = source(third);
  const reviewed = { action: 'saveWithSessionMaterials', requestId: randomUUID(), draftId: created.draftId,
    revision: 1, fields: { ...created.fields, summary: 'Agent 修改内容' }, merge: { prefillId: randomUUID() },
    attachments: [{ name: '三.txt', reference: three }] };
  const review = await service.saveWithSessionMaterials(identity, courseId, reviewed,
    async () => ({ bytes: third, title: '三.txt', mediaType: 'text/plain', sha256: three.sha256 }));
  assert.equal(review.status, 'prefilled');
  assert.deepEqual(review.conflicts, ['publicMaterials']);
  assert.deepEqual(review.attachments, reviewed.attachments);
  assert.deepEqual(await service.saveWithSessionMaterials(identity, courseId, reviewed, unavailable), review);
  assert.deepEqual(await execute({ action: 'draftSaveResult', requestId: reviewed.requestId }), review);
  assert.deepEqual(await execute({ action: 'read', draftId: created.draftId }), latest);
});

test('teacher library persists text, duplicate confirmation, numbering, moves and verified reads', async t => {
  const { workspace } = await fixture(t);
  const addRequestId = randomUUID();
  const addCommand = {
    action: 'addText', requestId: addRequestId, title: '课堂讲义', text: '第一版', targetTaskId: taskA,
  };
  const first = await workspace().library(identity, courseId, addCommand);
  assert.deepEqual(await workspace().library(identity, courseId, addCommand), first);
  assert.equal(first.item.title, '课堂讲义');
  const duplicate = await workspace().library(identity, courseId, {
    action: 'addText', requestId: randomUUID(), title: '课堂讲义', text: '第一版', targetTaskId: taskA,
  });
  assert.equal(duplicate.item, null);
  assert.equal(duplicate.duplicate.item.itemId, first.item.itemId);
  const confirmed = await workspace().library(identity, courseId, {
    action: 'addText', requestId: randomUUID(), title: '课堂讲义', text: '第一版', targetTaskId: taskA,
    confirmDuplicate: true,
  });
  assert.equal(confirmed.item.title, '课堂讲义（1）');
  const sameContentDifferentTitle = await workspace().library(identity, courseId, {
    action: 'addText', requestId: randomUUID(), title: '课堂讲义副本', text: '第一版', targetTaskId: taskA,
  });
  assert.ok([first.item.itemId, confirmed.item.itemId].includes(sameContentDifferentTitle.duplicate.item.itemId));
  const link = await workspace().library(identity, courseId, {
    action: 'addLink', requestId: randomUUID(), title: '课程链接', url: 'https://example.org/course',
  });
  const linkPage = await workspace().library(identity, courseId, {
    action: 'read', itemId: link.item.itemId, version: link.item.version, offset: 0,
  });
  assert.equal(Buffer.from(linkPage.contentBase64, 'base64').toString(), 'https://example.org/course');
  const moveCommand = {
    action: 'update', requestId: randomUUID(), itemId: confirmed.item.itemId, version: confirmed.item.version,
    targetTaskId: taskB, title: '验证讲义',
  };
  const moved = await workspace().library(identity, courseId, moveCommand);
  assert.deepEqual(await workspace().library(identity, courseId, moveCommand), moved);
  assert.equal(moved.item.taskId, taskB);
  const page = await workspace().library(identity, courseId, {
    action: 'read', itemId: moved.item.itemId, version: moved.item.version, offset: 0,
  });
  assert.equal(Buffer.from(page.contentBase64, 'base64').toString(), '第一版');
  await assert.rejects(workspace().library(identity, courseId, {
    action: 'update', requestId: randomUUID(), itemId: moved.item.itemId, version: moved.item.version,
    targetTaskId: randomUUID(),
  }), error => error instanceof StorageError && error.code === 'missing');
  const list = await workspace().library(identity, courseId, { action: 'list' });
  assert.equal(list.items.length, 3);
  const deleteCommand = {
    action: 'delete', requestId: randomUUID(), itemId: moved.item.itemId, version: moved.item.version,
  };
  const deleted = await workspace().library(identity, courseId, deleteCommand);
  assert.deepEqual(await workspace().library(identity, courseId, deleteCommand), deleted);
  assert.equal((await workspace().library(identity, courseId, { action: 'list' })).items.length, 2);
  await assert.rejects(workspace().library(identity, courseId, {
    action: 'uploadChunk', requestId: randomUUID(), uploadId: randomUUID(), title: '超限文件.bin',
    mediaType: 'application/octet-stream', offset: 50 * 1024 * 1024,
    contentBase64: 'eA==', complete: true,
  }), error => error instanceof StorageError && error.code === 'invalid');
  await assert.rejects(workspace().library(identity, courseId, {
    action: 'uploadChunk', requestId: randomUUID(), uploadId: randomUUID(), title: '空文件.bin',
    mediaType: 'application/octet-stream', offset: 0, contentBase64: '', complete: true,
  }), error => error instanceof StorageError && error.code === 'invalid');
  const concurrent = await Promise.all(['a', 'b'].map(() => workspace().library(identity, courseId, {
    action: 'addText', requestId: randomUUID(), title: '并发讲义', text: '不同请求同时加入', targetTaskId: taskB,
    confirmDuplicate: true,
  })));
  assert.deepEqual(concurrent.map(result => result.item.title).sort(), ['并发讲义', '并发讲义（1）']);
});

test('moving or renaming a manual item allocates the next title in its destination', async t => {
  const { workspace } = await fixture(t);
  const first = await workspace().library(identity, courseId, {
    action: 'addText', requestId: randomUUID(), title: '同名材料', text: '甲版本', targetTaskId: taskA,
  });
  const second = await workspace().library(identity, courseId, {
    action: 'addText', requestId: randomUUID(), title: '同名材料', text: '乙版本', targetTaskId: taskB,
  });
  const moved = await workspace().library(identity, courseId, {
    action: 'update', requestId: randomUUID(), itemId: first.item.itemId, version: first.item.version,
    targetTaskId: taskB,
  });
  assert.equal(moved.item.title, '同名材料（1）');
  const renamed = await workspace().library(identity, courseId, {
    action: 'update', requestId: randomUUID(), itemId: second.item.itemId, version: second.item.version,
    title: '同名材料（1）',
  });
  assert.equal(renamed.item.title, '同名材料（2）');
});

test('selected files are independent task snapshots while equal bytes share one physical resource', async t => {
  const { store, workspace } = await fixture(t);
  const bytes = Buffer.from('shared bytes');
  const uploadId = randomUUID();
  const added = await workspace().library(identity, courseId, {
    action: 'uploadChunk', requestId: randomUUID(), uploadId, title: '讲义.pdf',
    mediaType: 'application/pdf', offset: 0, contentBase64: bytes.toString('base64'), complete: true,
  });
  const draft = await workspace().execute(identity, courseId, {
    action: 'create', requestId: randomUUID(), fields: {
      title: '新任务', summary: '读取讲义', requirements: '完成练习', objectives: [], checklist: [],
      publicMaterials: [], assessment: '',
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
  });
  const selectRequestId = randomUUID();
  const selected = await workspace().library(identity, courseId, {
    action: 'select', requestId: selectRequestId, itemId: added.item.itemId, version: added.item.version,
    targetTaskId: draft.draftId,
  });
  assert.equal(selected.material.sha256, sha(bytes));
  await workspace().execute(identity, courseId, {
    action: 'save', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision,
    fields: { ...draft.fields, publicMaterials: [selected.material] },
  });
  const library = await workspace().library(identity, courseId, { action: 'list' });
  assert.equal(library.items.length, 1);
  assert.deepEqual(library.items[0].taskIds, [draft.draftId]);
  assert.equal(library.items[0].sha256, sha(bytes));
  const renamed = await workspace().library(identity, courseId, {
    action: 'update', requestId: randomUUID(), itemId: added.item.itemId, version: added.item.version,
    title: '讲义改名.pdf', targetTaskId: taskA,
  });
  const afterMove = await workspace().library(identity, courseId, { action: 'list' });
  assert.equal(afterMove.items.length, 2);
  assert.ok(afterMove.items.some(item => item.source === 'draft' && item.title === '讲义.pdf'));
  const replacement = Buffer.from('replacement bytes');
  const replaced = await workspace().library(identity, courseId, {
    action: 'uploadChunk', requestId: randomUUID(), uploadId: randomUUID(),
    itemId: renamed.item.itemId, version: renamed.item.version, targetTaskId: taskA,
    title: renamed.item.title, mediaType: 'application/pdf', offset: 0,
    contentBase64: replacement.toString('base64'), complete: true,
  });
  const afterReplace = await workspace().library(identity, courseId, { action: 'list' });
  assert.equal(afterReplace.items.length, 2);
  assert.equal(afterReplace.items.filter(item => item.source === 'manual').length, 1);
  assert.equal(afterReplace.items.find(item => item.source === 'manual').sha256, sha(replacement));
  const resources = await store.read(`SELECT count(*)::int AS n FROM _storage_resources
    WHERE resource_id=$1 AND state='ready'`, [selected.material.assetId]);
  assert.equal(resources.rows[0].n, 1);
  await workspace().library(identity, courseId, {
    action: 'delete', requestId: randomUUID(), itemId: replaced.item.itemId, version: replaced.item.version,
  });
  assert.deepEqual(await workspace().library(identity, courseId, {
    action: 'select', requestId: selectRequestId, itemId: added.item.itemId, version: added.item.version,
    targetTaskId: draft.draftId,
  }), selected);
  const remaining = await workspace().library(identity, courseId, { action: 'list' });
  assert.equal(remaining.items.length, 1);
  const read = await workspace().library(identity, courseId, {
    action: 'read', itemId: remaining.items[0].itemId, version: remaining.items[0].version, offset: 0,
  });
  assert.equal(Buffer.from(read.contentBase64, 'base64').toString(), bytes.toString());
});

test('one source version shared by two tasks is one all-item and remains after source deletion', async t => {
  const { workspace } = await fixture(t);
  const source = await workspace().library(identity, courseId, {
    action: 'addText', requestId: randomUUID(), title: '共享讲义', text: '两个任务共用同一来源版本',
  });
  const first = await workspace().execute(identity, courseId, {
    action: 'create', requestId: randomUUID(), fields: {
      title: '任务甲', summary: '读取共享讲义', requirements: '完成甲', objectives: [], checklist: [],
      publicMaterials: [], assessment: '',
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
  });
  const second = await workspace().execute(identity, courseId, {
    action: 'create', requestId: randomUUID(), fields: {
      title: '任务乙', summary: '读取共享讲义', requirements: '完成乙', objectives: [], checklist: [],
      publicMaterials: [], assessment: '',
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
  });
  for (const draft of [first, second]) {
    const selected = await workspace().library(identity, courseId, {
      action: 'select', requestId: randomUUID(), itemId: source.item.itemId, version: source.item.version,
      targetTaskId: draft.draftId,
    });
    await workspace().execute(identity, courseId, {
      action: 'save', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision,
      fields: { ...draft.fields, publicMaterials: [selected.material] },
    });
  }
  const shared = await workspace().library(identity, courseId, { action: 'list' });
  assert.equal(shared.items.length, 1);
  assert.deepEqual([...shared.items[0].taskIds].sort(), [first.draftId, second.draftId].sort());
  const renamed = await workspace().library(identity, courseId, {
    action: 'update', requestId: randomUUID(), itemId: source.item.itemId, version: source.item.version,
    title: '共享讲义新版',
  });
  const beforeDelete = await workspace().library(identity, courseId, { action: 'list' });
  assert.equal(beforeDelete.items.length, 2);
  assert.ok(beforeDelete.items.some(item => item.title === '共享讲义' && item.taskIds.length === 2));
  assert.ok(beforeDelete.items.some(item => item.itemId === renamed.item.itemId && item.title === '共享讲义新版'));
  await workspace().library(identity, courseId, {
    action: 'delete', requestId: randomUUID(), itemId: renamed.item.itemId, version: renamed.item.version,
  });
  const retained = await workspace().library(identity, courseId, { action: 'list' });
  assert.equal(retained.items.length, 1);
  assert.deepEqual([...retained.items[0].taskIds].sort(), [first.draftId, second.draftId].sort());
  const page = await workspace().library(identity, courseId, {
    action: 'read', itemId: retained.items[0].itemId, version: retained.items[0].version, offset: 0,
  });
  assert.equal(Buffer.from(page.contentBase64, 'base64').toString(), '两个任务共用同一来源版本');
});

test('library chunk uploads retain every part until the final item is committed', async t => {
  const { store, workspace } = await fixture(t);
  const uploadId = randomUUID();
  const first = Buffer.from('first-chunk');
  const started = await workspace().library(identity, courseId, {
    action: 'uploadChunk', requestId: randomUUID(), uploadId, title: '分段讲义.txt',
    mediaType: 'text/plain', offset: 0, contentBase64: first.toString('base64'), complete: false,
  });
  assert.equal(started.offset, first.byteLength);
  const { rows: [part] } = await store.read(
    'SELECT resource_id FROM teacher_library_upload_parts WHERE part_offset=0');
  assert.ok(part.resource_id);
  assert.deepEqual(await store.collect({
    olderThan: new Date(Date.now() + 60_000),
    resourceIds: [part.resource_id],
  }), []);

  const final = Buffer.from('-final-chunk');
  const completed = await workspace().library(identity, courseId, {
    action: 'uploadChunk', requestId: randomUUID(), uploadId, title: '分段讲义.txt',
    mediaType: 'text/plain', offset: first.byteLength, contentBase64: final.toString('base64'), complete: true,
  });
  assert.equal(completed.item.byteLength, first.byteLength + final.byteLength);
  const { rows: [references] } = await store.read(
    "SELECT count(*)::int AS n FROM _storage_references WHERE reference_id LIKE 'teacher-library-part:%'");
  assert.equal(references.n, 0);
  const { rows: [state] } = await store.read(
    'SELECT complete FROM teacher_library_uploads WHERE title=$1', ['分段讲义.txt']);
  assert.equal(state.complete, true);
});

test('abandoned library upload parts are reclaimed after the retry window', async t => {
  const { store, workspace } = await fixture(t);
  const uploadId = randomUUID();
  await workspace().library(identity, courseId, {
    action: 'uploadChunk', requestId: randomUUID(), uploadId, title: '未完成讲义.txt',
    mediaType: 'text/plain', offset: 0, contentBase64: Buffer.from('partial').toString('base64'), complete: false,
  });
  await store.request({ requestId: randomUUID(), fingerprint: sha(Buffer.from('expire-upload')) }, tx =>
    tx.query("UPDATE teacher_library_uploads SET updated_at=clock_timestamp()-interval '8 days' WHERE title=$1",
      ['未完成讲义.txt']).then(() => ({ expired: true })));
  await workspace().library(identity, courseId, { action: 'list' });
  const { rows: [uploads] } = await store.read(
    'SELECT count(*)::int AS n FROM teacher_library_uploads WHERE title=$1', ['未完成讲义.txt']);
  assert.equal(uploads.n, 0);
  const { rows: [references] } = await store.read(
    "SELECT count(*)::int AS n FROM _storage_references WHERE reference_id LIKE 'teacher-library-part:%'");
  assert.equal(references.n, 0);
});

test('a library source already present in the current publication cannot be selected again', async t => {
  const { store, workspace, addRelease } = await fixture(t);
  const added = await workspace().library(identity, courseId, {
    action: 'addText', requestId: randomUUID(), title: '发布讲义', text: '发布版本内容', targetTaskId: taskA,
  });
  const draft = await workspace().execute(identity, courseId, {
    action: 'create', requestId: randomUUID(), fields: {
      title: '发布任务', summary: '保存来源快照', requirements: '完成练习', objectives: [], checklist: [],
      publicMaterials: [], assessment: '',
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
  });
  const selected = await workspace().library(identity, courseId, {
    action: 'select', requestId: randomUUID(), itemId: added.item.itemId, version: added.item.version,
    targetTaskId: draft.draftId,
  });
  await workspace().execute(identity, courseId, {
    action: 'save', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision,
    fields: { ...draft.fields, publicMaterials: [selected.material] },
  });
  const releaseId = randomUUID(), materialId = randomUUID();
  const content = Buffer.from(selected.material.text);
  addRelease({
    formatVersion: 1, courseId, taskId: taskA, releaseId, contentDigest: '2'.repeat(64),
    objectives: ['完成练习'], requirements: '完成练习', taskContent: '发布任务', checklist: [],
    materials: [{ materialId, title: added.item.title, mediaType: 'text/plain',
      byteLength: content.byteLength, sha256: sha(content) }],
    starterWorks: [], capabilities: [], publishedAt: '2026-11-30T00:00:00.000Z',
    courseName: course.name, helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    taskTitle: course.tasks[0].title,
  }, [{ materialId, bytes: content }]);
  await store.request({ requestId: randomUUID(), fingerprint: sha(Buffer.from('published-source-fixture')) }, tx =>
    tx.query('UPDATE teacher_workspace_drafts SET task_id=$2,published_release_id=$3 WHERE draft_id=$1',
      [draft.draftId, taskA, releaseId]).then(() => ({ published: true })));
  await assert.rejects(workspace().library(identity, courseId, {
    action: 'select', requestId: randomUUID(), itemId: added.item.itemId, version: added.item.version,
    targetTaskId: taskA,
  }), error => error instanceof StorageError && error.code === 'conflict');
  const revision = await workspace().execute(identity, courseId, {
    action: 'revise', requestId: randomUUID(), releaseId,
  });
  await assert.rejects(workspace().library(identity, courseId, {
    action: 'select', requestId: randomUUID(), itemId: added.item.itemId, version: added.item.version,
    targetTaskId: taskA,
  }), error => error instanceof StorageError && error.code === 'conflict');
  await workspace().execute(identity, courseId, {
    action: 'save', requestId: randomUUID(), draftId: revision.draftId, revision: revision.revision,
    fields: { ...revision.fields, publicMaterials: [] },
  });
  const reselected = await workspace().library(identity, courseId, {
    action: 'select', requestId: randomUUID(), itemId: added.item.itemId, version: added.item.version,
    targetTaskId: taskA,
  });
  assert.equal(reselected.material.text, selected.material.text);
});

test('teacher library records stay isolated by school account and course', async t => {
  const { workspace, catalogCourse, setCatalogCourse } = await fixture(t);
  const added = await workspace().library(identity, courseId, {
    action: 'addText', requestId: randomUUID(), title: '甲账号资料', text: '只在甲账号可见',
  });
  const otherIdentity = { ...identity, principalId: randomUUID(), name: '另一位教师' };
  assert.deepEqual((await workspace().library(otherIdentity, courseId, { action: 'list' })).items, []);
  await assert.rejects(workspace().library(otherIdentity, courseId, {
    action: 'update', requestId: randomUUID(), itemId: added.item.itemId, version: added.item.version,
    title: '越权改名',
  }), error => error instanceof StorageError && error.code === 'conflict');

  const originalCourse = catalogCourse();
  setCatalogCourse({
    ...structuredClone(originalCourse),
    courseId: randomUUID(),
    name: '另一门课程',
  });
  const otherCourseId = catalogCourse().courseId;
  assert.deepEqual((await workspace().library(identity, otherCourseId, { action: 'list' })).items, []);
  setCatalogCourse(originalCourse);
  assert.ok((await workspace().library(identity, courseId, { action: 'list' })).items
    .some(item => item.itemId === added.item.itemId));
});

test('publication resumes the same school request after the first receipt is lost', async t => {
  const { workspace } = await fixture(t);
  const draft = await workspace().execute(identity, courseId, {
    action: 'create', requestId: randomUUID(), fields: {
      title: '可恢复任务', summary: '先保存本机', requirements: '完成发布', objectives: [], checklist: [],
      publicMaterials: [{ title: '说明', text: '材料留在本机直到发布确认。' }], assessment: '',
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
  });
  const preview = await workspace().execute(identity, courseId, {
    action: 'preview', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision, scope: 'course',
  });
  assert.deepEqual(preview.blocking, []);
  await assert.rejects(workspace().execute(identity, courseId, {
    action: 'confirm', requestId: preview.requestId, previewId: preview.previewId,
  }), error => error instanceof StorageError && error.code === 'unavailable');
  const pending = await workspace().execute(identity, courseId, {
    action: 'publicationForDraft', draftId: draft.draftId,
  });
  assert.equal(pending.preview.requestId, preview.requestId);
  assert.equal(pending.result, null);
  const result = await workspace().execute(identity, courseId, {
    action: 'confirm', requestId: preview.requestId, previewId: preview.previewId,
  });
  assert.equal(result.releaseId.length, 36);
  const stored = await workspace().execute(identity, courseId, {
    action: 'result', requestId: preview.requestId,
  });
  assert.deepEqual(stored, result);
});

test('legacy school drafts migrate verified attachments before deletion and blank drafts are discarded', async t => {
  const { store, workspace, legacy, legacyBytes, discarded } = await fixture(t);
  const file = Buffer.from('legacy attachment');
  const oldAssetId = randomUUID();
  legacyBytes.set(oldAssetId, file);
  const fields = {
    title: '旧版任务', summary: '迁移草稿', requirements: '完成旧练习', objectives: [], checklist: [],
    publicMaterials: [{ title: '旧讲义.txt', assetId: oldAssetId, mediaType: 'text/plain',
      byteLength: file.byteLength, sha256: sha(file) }],
    assessment: '', helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
  };
  const usefulId = randomUUID();
  const useful = { courseId, draftId: usefulId, revision: 2, updatedAt: new Date().toISOString(), fields };
  legacy.push({
    draft: useful, revisions: [{ ...useful, revision: 1 }, useful], files: fields.publicMaterials,
    proposals: [], conflicts: [], safeToDiscard: false, pending: false, unowned: false,
  });
  const blankId = randomUUID();
  const blankFields = { ...fields, title: '', summary: '', requirements: '', publicMaterials: [] };
  const blank = { courseId, draftId: blankId, revision: 1, updatedAt: new Date().toISOString(), fields: blankFields };
  legacy.push({
    draft: blank, revisions: [blank], files: [], proposals: [], conflicts: [],
    safeToDiscard: true, pending: false, unowned: false,
  });

  const listed = await workspace().execute(identity, courseId, { action: 'list' });
  assert.deepEqual(listed.map(draft => draft.draftId), [usefulId]);
  assert.equal(listed[0].fields.publicMaterials[0].assetId === oldAssetId, false);
  assert.deepEqual(new Set(discarded), new Set([usefulId, blankId]));
  assert.deepEqual(Buffer.from(await store.readResource(listed[0].fields.publicMaterials[0].assetId)), file);
  const stored = await workspace().execute(identity, courseId, {
    action: 'read', draftId: usefulId,
  });
  assert.deepEqual(stored.fields.publicMaterials[0].sha256, sha(file));
});

test('cached course data remains manageable offline and definitive revocation clears it', async t => {
  const { workspace, state, addRelease } = await fixture(t);
  const releaseId = randomUUID(), materialId = randomUUID();
  const content = Buffer.from('离线可读的课程讲义');
  const material = { materialId, title: '课程讲义.txt', mediaType: 'text/plain',
    byteLength: content.byteLength, sha256: sha(content) };
  addRelease({
    formatVersion: 1, courseId, taskId: taskA, releaseId, contentDigest: '1'.repeat(64),
    objectives: ['读取讲义'], requirements: '完成离线练习', taskContent: '离线任务', checklist: [],
    materials: [material], starterWorks: [], capabilities: [], publishedAt: '2026-11-30T00:00:00.000Z',
    courseName: '数字逻辑', helpPolicy: { version: 1, questions: 'allowed', scope: 'course' }, taskTitle: '设计 ALU',
  }, [{ materialId, bytes: content }]);

  await workspace().execute(identity, courseId, { action: 'releaseDesign', taskId: taskA });
  const online = await workspace().library(identity, courseId, { action: 'list' });
  const released = online.items.find(item => item.source === 'release' && item.title === material.title);
  assert.ok(released);
  await workspace().library(identity, courseId, {
    action: 'read', itemId: released.itemId, version: released.version, offset: 0,
  });

  state.catalog = 'unavailable';
  state.release = 'unavailable';
  state.material = 'unavailable';
  const offline = await workspace().library(identity, courseId, { action: 'list' });
  assert.ok(offline.items.some(item => item.itemId === released.itemId));
  const page = await workspace().library(identity, courseId, {
    action: 'read', itemId: released.itemId, version: released.version, offset: 0,
  });
  assert.equal(Buffer.from(page.contentBase64, 'base64').toString(), content.toString());
  const local = await workspace().execute(identity, courseId, {
    action: 'create', requestId: randomUUID(), fields: {
      title: '离线草稿', summary: '仍然可以保存', requirements: '完成', objectives: [], checklist: [],
      publicMaterials: [], assessment: '', helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
  });
  assert.equal(local.fields.title, '离线草稿');

  state.catalog = 'forbidden';
  state.release = 'forbidden';
  state.material = 'forbidden';
  await assert.rejects(workspace().library(identity, courseId, { action: 'list' }),
    error => error instanceof StorageError && error.code === 'forbidden');
});
