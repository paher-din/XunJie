import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openProductRuntime, resolveCredential } from '@xunjie/product-runtime';
import { createFileBackend, openStorage, provisionStorage, StorageError } from '@xunjie/storage';
import { contentResourceId } from '@xunjie/storage/identity';
import { spaceMigrations, spaceCourseMigrations, createSpaces, createCourses, learningMigrations, createLearningData } from '@xunjie/learning-space';

const postgresBin = process.env.XUNJIE_PRODUCT_POSTGRES_BIN;
if (!postgresBin) throw new Error('Set XUNJIE_PRODUCT_POSTGRES_BIN to a complete native PostgreSQL 18.6 distribution.');

const resources = () => ({
  nodePath: process.execPath, nodeVersion: '24.21.0', postgresVersion: '18.6', postgresBin,
  webRoot: fileURLToPath(new URL('../../web/dist-runtime', import.meta.url)),
  windowsPrerequisitePath: fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)),
});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function releaseFixture({ courseId, taskId, releaseId, requirements = '实现四种运算并用仿真验证边界输入。',
  studentText = '# ALU 题目\n完成 4 位加减与逻辑运算。', privateText = '# 教师私有测试\n仅教师可见。' }) {
  const student = Buffer.from(studentText), hidden = Buffer.from(privateText);
  const studentMaterialId = randomUUID(), privateMaterialId = randomUUID(), workId = randomUUID();
  return {
    ids: { studentMaterialId, privateMaterialId, workId },
    manifest: {
      formatVersion: 1, requestId: randomUUID(),
      course: { courseId, name: '数字逻辑与部件设计' },
      task: { taskId, title: '设计并验证 4 位 ALU', summary: '从题目到仿真验证。' },
      release: { helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
        releaseId, objectives: ['理解 4 位 ALU 的行为', '用仿真验证边界输入'], requirements,
        materials: [
          { materialId: studentMaterialId, title: 'ALU 题目', path: 'materials/alu.md', mediaType: 'text/markdown',
            access: 'student', sha256: sha256(student), byteLength: student.byteLength },
          { materialId: privateMaterialId, title: '教师私有测试', path: 'materials/tests.md', mediaType: 'text/markdown',
            access: 'private', sha256: sha256(hidden), byteLength: hidden.byteLength },
        ],
        starterWorks: [{ workId, title: 'alu.sv 起始工程', description: '按题目补全模块', materialId: studentMaterialId }],
        capabilities: [{ kind: 'component', objectId: randomUUID(), version: 2 }],
      },
      resources: [
        { path: 'materials/alu.md', contentBase64: student.toString('base64') },
        { path: 'materials/tests.md', contentBase64: hidden.toString('base64') },
      ],
    },
  };
}

async function withRuntime(t, run, profile = 'local') {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-course-'));
  const runtime = openProductRuntime({ root, resources: resources() });
  try {
    await runtime.install({ profile });
    const started = await runtime.start();
    await run({ root, runtime, endpoint: started.endpoint, environmentId: started.environment.environmentId });
  } finally { await runtime.stop().catch(() => {}); }
}

test('teacher publication distributes files and upgrades the same school activity', { timeout: 120000 }, async t => {
  await withRuntime(t, async ({ root, endpoint }) => {
    const admin = { authorization: `Bearer ${await resolveCredential(root, 'control')}` };
    async function call(path, input, headers = {}, status = 200) {
      const response = await fetch(new URL('/api/learning/' + path, endpoint), {
        method: input === undefined ? 'GET' : 'POST', headers: { ...headers, 'content-type': 'application/json' },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }),
      });
      const body = await response.json();
      assert.equal(response.status, status, `${path}: ${JSON.stringify(body).slice(0,300)}`);
      return { body, cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    const courseId = randomUUID();
    await call('manage/course-import', releaseFixture({ courseId, taskId: randomUUID(), releaseId: randomUUID() }).manifest, admin);
    async function member(loginName) {
      const password = randomUUID();
      const { body } = await call('manage/members', { requestId: randomUUID(), loginName, password }, admin);
      const logged = await call('login', { loginName, password });
      return { principalId: body.principalId, identity: logged.body.identity, headers: { cookie: logged.cookie } };
    }
    const teacher = await member('publication-teacher'), student = await member('publication-student');
    const later = await member('publication-later');
    const otherTeacher = await member('publication-other-teacher');
    await call('manage/member-permissions', { requestId: randomUUID(), principalId: teacher.principalId,
      permission: 'course.manage', enabled: true }, admin);
    await call('manage/member-permissions', { requestId: randomUUID(), principalId: otherTeacher.principalId,
      permission: 'course.manage', enabled: true }, admin);
    for (const principalId of [student.principalId, later.principalId]) {
      await call('manage/course-access', { requestId: randomUUID(), courseId, principalId, active: true }, admin);
    }
    const roster = (studentIds, active = true) => call('manage/course-teaching-roster',
      { requestId: randomUUID(), courseId, teacherId: teacher.principalId, studentIds, active }, admin);
    await roster([student.principalId]);
    await call('manage/course-teaching-roster',
      { requestId: randomUUID(), courseId, teacherId: otherTeacher.principalId, studentIds: [later.principalId], active: true }, admin);
    const design = async command => (await call('manage/teacher-task-design', { courseId, command }, teacher.headers)).body;
    const { principalId } = (await design({ action: 'roster' }))[0];
    assert.equal(principalId, student.principalId);
    const first = { itemId: randomUUID(), text: '编译作品' }, second = { itemId: randomUUID(), text: '核对波形' };
    const fields = { title: '真实任务', summary: '编写并调试作品。', requirements: '提交代码和波形。', objectives: [],
      checklist: [first, second], assessment: '', helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } };
    let draft = await design({ action: 'create', requestId: randomUUID(), fields });
    const library = async (command, account = teacher) => call('teacher-library', { courseId, command }, {
      ...account.headers, 'x-xj-teacher-agent': '1',
      'x-xj-expected-subject': [account.identity.environmentId, account.identity.spaceId, account.identity.principalId].join('.'),
    });
    const seeded = (await library({ action: 'addText', requestId: randomUUID(), targetTaskId: draft.draftId,
      title: '资料库讲义', text: '从资料库选入的固定版本' })).body.item;
    const seededSelection = (await library({ action: 'select', requestId: randomUUID(), itemId: seeded.itemId,
      version: seeded.version, targetTaskId: draft.draftId })).body.material;
    const uploadId = randomUUID();
    const upload = { action: 'uploadChunk', draftId: draft.draftId, uploadId, title: '波形.bin', mediaType: 'application/octet-stream' };
    const firstPart = { ...upload, requestId: randomUUID(), offset: 0, contentBase64: 'YWJj', complete: false };
    assert.deepEqual(await design(firstPart), { offset: 3 });
    assert.deepEqual(await design(firstPart), { offset: 3 });
    const { material } = await design({ ...upload, requestId: randomUUID(), offset: 3, contentBase64: 'ZA==', complete: true });
    const libraryWave = (await library({
      action: 'uploadChunk', requestId: randomUUID(), uploadId: randomUUID(), targetTaskId: draft.draftId,
      title: '资料库波形.bin', mediaType: 'application/octet-stream', offset: 0,
      contentBase64: Buffer.from('abcd').toString('base64'), complete: true,
    })).body.item;
    const libraryWaveSelection = (await library({ action: 'select', requestId: randomUUID(),
      itemId: libraryWave.itemId, version: libraryWave.version, targetTaskId: draft.draftId })).body.material;
    const largeUpload = { ...upload, uploadId: randomUUID(), title: '大文件.bin' };
    const unit = 1024 * 1024;
    const largeHash = createHash('sha256');
    let largeMaterial;
    for (let index = 0; index < 50; index++) {
      const bytes = Buffer.alloc(unit, index);
      largeHash.update(bytes);
      const response = await design({ ...largeUpload, requestId: randomUUID(), offset: index * unit,
        contentBase64: bytes.toString('base64'), complete: index === 49 });
      assert.equal(response.offset, (index + 1) * unit);
      largeMaterial = response.material;
    }
    assert.equal(largeMaterial.sha256, largeHash.digest('hex'));
    const additionalFiles = [];
    for (let index = 0; index < 100; index++) {
      const { material: file } = await design({ ...upload, title: `补充资料-${index}.txt`, mediaType: 'text/plain',
        uploadId: randomUUID(), requestId: randomUUID(), offset: 0, contentBase64: 'eA==', complete: true });
      additionalFiles.push(file);
    }
    draft = await design({ action: 'save', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision,
      fields: { ...fields, publicMaterials: [seededSelection, material, libraryWaveSelection, largeMaterial, ...additionalFiles,
        { title: '参考链接', url: 'https://example.org/' }] } });
    const libraryList = (await library({ action: 'list' })).body;
    const waveItem = libraryList.items.find(item => item.title === '波形.bin' && item.source === 'draft');
    assert.ok(waveItem);
    const wavePage = (await library({ action: 'read', itemId: waveItem.itemId,
      version: waveItem.version, offset: 0 })).body;
    assert.equal(Buffer.from(wavePage.contentBase64, 'base64').toString(), 'abcd');
    assert.ok(!(await library({ action: 'list' }, otherTeacher)).body.items.some(item =>
      item.source === 'draft' && item.itemId === waveItem.itemId));
    await call('teacher-library', { courseId, command: { action: 'list' } }, {
      ...student.headers, 'x-xj-teacher-agent': '1',
      'x-xj-expected-subject': [student.identity.environmentId, student.identity.spaceId, student.identity.principalId].join('.'),
    }, 403);
    const publish = async (draft, settings) => {
      const preview = await design({ action: 'preview', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision, ...settings });
      assert.deepEqual(preview.blocking, []);
      const confirm = { action: 'confirm', requestId: preview.requestId, previewId: preview.previewId };
      const result = await design(confirm);
      assert.deepEqual(await design(confirm), result);
      return result;
    };
    const published = await publish(draft, { scope: 'selected', studentIds: [student.principalId],
      deadlineAt: '2020-01-01T00:00:00Z' });
    assert.equal(published.materials.length, 105);
    const sameWaveBytes = published.materials.filter(item => item.sha256 ===
      createHash('sha256').update('abcd').digest('hex'));
    assert.deepEqual(sameWaveBytes.map(item => item.title).sort(), ['波形.bin', '资料库波形.bin'].sort());
    const publishedWave = published.materials.find(item => item.title === '波形.bin');
    const publishedLarge = published.materials.find(item => item.title === '大文件.bin');
    assert.ok(publishedWave);
    assert.ok(publishedLarge);
    const initialDesign = await design({ action: 'releaseDesign', taskId: published.taskId });
    assert.equal(initialDesign.selected.releaseId, published.releaseId);
    assert.equal(initialDesign.selected.isCurrent, true);
    assert.deepEqual(initialDesign.selected.settings.studentIds, [student.principalId]);
    assert.equal(initialDesign.draft, null);
    assert.deepEqual(initialDesign.versions.map(version => [version.releaseId, version.isCurrent]),
      [[published.releaseId, true]]);
    assert.equal((await design({ action: 'list' })).length, 0);
    const publishedLibrary = (await library({ action: 'list' })).body;
    assert.equal(publishedLibrary.items.filter(item => item.title === seeded.title).length, 1);
    const publishedLargeItem = publishedLibrary.items.find(item => item.title === publishedLarge.title);
    assert.ok(publishedLargeItem);
    const teacherDownloadHash = createHash('sha256');
    for (let offset = 0; offset < publishedLarge.byteLength;) {
      const page = (await library({ action: 'read', itemId: publishedLargeItem.itemId,
        version: publishedLargeItem.version, offset })).body;
      assert.equal(page.offset, offset);
      const bytes = Buffer.from(page.contentBase64, 'base64');
      assert.ok(bytes.byteLength);
      teacherDownloadHash.update(bytes);
      offset = page.nextOffset ?? offset + bytes.byteLength;
    }
    assert.equal(teacherDownloadHash.digest('hex'), publishedLarge.sha256);
    const publishedSeed = publishedLibrary.items.find(item => item.title === seeded.title);
    const publishedSeedPage = (await library({ action: 'read', itemId: publishedSeed.itemId,
      version: publishedSeed.version, offset: 0 })).body;
    assert.equal(Buffer.from(publishedSeedPage.contentBase64, 'base64').toString(), '从资料库选入的固定版本');
    await library({ action: 'delete', requestId: randomUUID(), itemId: publishedSeed.itemId,
      version: publishedSeed.version });
    const retainedLibrary = (await library({ action: 'list' })).body;
    const retainedSeed = retainedLibrary.items.find(item => item.title === seeded.title);
    assert.equal(retainedSeed.source, 'release');
    const retainedPage = (await library({ action: 'read', itemId: retainedSeed.itemId,
      version: retainedSeed.version, offset: 0 })).body;
    assert.equal(Buffer.from(retainedPage.contentBase64, 'base64').toString(), '从资料库选入的固定版本');
    const ownCatalog = (await call('manage/course-catalog', { scope: 'teacher-agent' }, teacher.headers)).body;
    assert.ok(ownCatalog.courses.flatMap(course => course.tasks).some(task => task.taskId === published.taskId));
    const otherCatalog = (await call('manage/course-catalog', { scope: 'teacher-agent' }, otherTeacher.headers)).body;
    assert.ok(!otherCatalog.courses.flatMap(course => course.tasks).some(task => task.taskId === published.taskId));
    const otherTaskPage = (await call('manage/teacher-course-query',
      { courseId, offset: 0, limit: 5 }, otherTeacher.headers)).body;
    assert.ok(Array.isArray(otherTaskPage));
    assert.ok(!otherTaskPage.some(task => task.taskId === published.taskId));
    await call('manage/teacher-course-read',
      { courseId, releaseId: published.releaseId }, otherTeacher.headers, 403);
    await call('manage/teacher-task-design',
      { courseId, command: { action: 'releaseSettings', releaseId: published.releaseId } }, otherTeacher.headers, 403);
    await call('manage/teacher-task-design',
      { courseId, command: { action: 'revise', requestId: randomUUID(), releaseId: published.releaseId } }, otherTeacher.headers, 403);
    await call('manage/teacher-task-design',
      { courseId, command: { action: 'releaseDesign', taskId: published.taskId } }, otherTeacher.headers, 403);
    const releasePath = `releases/${published.releaseId}`;
    const partPath = `${releasePath}/materials/${publishedWave.materialId}/parts/3`;
    assert.deepEqual((await call(partPath, undefined, student.headers)).body, { offset: 3, contentBase64: 'ZA==' });
    await call(partPath, undefined, later.headers, 403);
    const receivedHash = createHash('sha256');
    for (let offset = 0; offset < publishedLarge.byteLength; offset += unit) {
      const part = (await call(`${releasePath}/materials/${publishedLarge.materialId}/parts/${offset}`, undefined, student.headers)).body;
      assert.equal(part.offset, offset);
      receivedHash.update(Buffer.from(part.contentBase64, 'base64'));
    }
    assert.equal(receivedHash.digest('hex'), largeMaterial.sha256);
    assert.equal((await call('course-inbox', undefined, student.headers)).body.notices[0].kind, 'new');
    const activity = (await call('course-activities', { requestId: randomUUID(), releaseId: published.releaseId }, student.headers)).body;
    for (const objectiveIndex of [0, 1]) {
      await call('course-progress', { requestId: randomUUID(), activityId: activity.activityId, objectiveIndex, completed: true }, student.headers);
    }
    const submissionPath = `submissions/${activity.activityId}`;
    const work = { objectId: randomUUID(), contentId: randomUUID(), name: 'works.txt', kind: 'text',
      encoding: 'utf8', mediaType: 'text/plain', value: '保留这份作品' };
    await call(`workspaces/${activity.activityId}`, { requestId: randomUUID(), baseRevision: 0, files: [work] }, student.headers);
    const submitted = (await call(submissionPath, { requestId: randomUUID(), releaseId: published.releaseId,
      works: [work] }, student.headers)).body;
    assert.equal(submitted.late, true);
    const submittedCatalog = (await call('courses', undefined, student.headers)).body;
    const submittedRelease = submittedCatalog.courses.flatMap(course => course.tasks)
      .flatMap(task => task.releases).find(release => release.releaseId === published.releaseId);
    assert.equal(submittedRelease.submitted, true);
    draft = await design({ action: 'revise', requestId: randomUUID(), releaseId: published.releaseId });
    assert.equal((await design({ action: 'list' })).length, 0);
    assert.equal((await design({ action: 'releaseDesign', taskId: published.taskId })).draft.draftId, draft.draftId);
    const noChangePreview = await design({ action: 'preview', requestId: randomUUID(), draftId: draft.draftId,
      revision: draft.revision, scope: 'selected', studentIds: [student.principalId],
      deadlineAt: '2020-01-01T00:00:00Z' });
    assert.ok(noChangePreview.blocking.includes('任务内容与发布设置均未变化。'));
    const changedFields = { ...draft.fields, title: '修订任务', checklist: [second, { ...first, text: '编译并验证进位' }] };
    draft = await design({ action: 'save', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision,
      fields: changedFields });
    const changedList = await design({ action: 'list' });
    assert.deepEqual(changedList.map(item => item.taskId), [published.taskId]);
    draft = await design({ action: 'save', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision,
      fields: initialDesign.selected.fields });
    assert.equal((await design({ action: 'list' })).length, 0);
    assert.equal((await design({ action: 'releaseDesign', taskId: published.taskId })).draft.draftId, draft.draftId);
    draft = await design({ action: 'save', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision,
      fields: changedFields });
    const updated = await publish(draft, { scope: 'course' });
    assert.equal(updated.taskId, published.taskId);
    const updatedDesign = await design({ action: 'releaseDesign', taskId: published.taskId });
    assert.deepEqual(updatedDesign.versions.map(version => version.releaseId), [updated.releaseId, published.releaseId]);
    assert.equal(updatedDesign.currentReleaseId, updated.releaseId);
    assert.equal(updatedDesign.selected.isCurrent, true);
    const historicalDesign = await design({ action: 'releaseDesign', taskId: published.taskId, releaseId: published.releaseId });
    assert.equal(historicalDesign.selected.isCurrent, false);
    assert.equal(historicalDesign.selected.fields.title, '真实任务');
    assert.equal(historicalDesign.draft, null);
    assert.equal((await call('course-inbox', undefined, student.headers)).body.notices[0].kind, 'updated');
    const opened = (await call(`activities/${activity.activityId}`, undefined, student.headers)).body;
    assert.equal(opened.course.releaseId, updated.releaseId);
    assert.deepEqual(opened.completedObjectives, [0]);
    assert.equal((await call(`workspaces/${activity.activityId}`, undefined, student.headers)).body.files[0].value, work.value);
    assert.equal((await call(submissionPath, undefined, student.headers)).body.submissions[0].course.releaseId, published.releaseId);
    assert.equal((await call(submissionPath, { requestId: randomUUID(), releaseId: updated.releaseId,
      works: [work] }, student.headers)).body.late, false);
    const { receipts } = await design({ action: 'submissionReceipts', releaseId: updated.releaseId });
    assert.deepEqual(receipts.map(item => [item.studentName, item.releaseId, item.late]),
      [['publication-student', updated.releaseId, false], ['publication-student', published.releaseId, true]]);
    const reviews = (await design({ action: 'reviewSubmissions' })).submissions;
    assert.equal(reviews.length, 2);
    assert.deepEqual(reviews[0].attachments, [{
      objectId: work.objectId, name: work.name, mediaType: work.mediaType, byteLength: Buffer.byteLength(work.value),
    }]);
    const command = { action: 'reviewAttachment', submissionId: reviews[0].submissionId, objectId: work.objectId };
    assert.deepEqual(await design(command), work);
    await call('manage/teacher-task-design', { courseId, command }, student.headers, 403);
    await call('manage/teacher-task-design', { courseId, command }, otherTeacher.headers, 404);
    const teacherClientRoot = await mkdtemp(join(tmpdir(), 'xunjie-course-teacher-client-'));
    const teacherClient = openProductRuntime({ root: teacherClientRoot, resources: resources() });
    try {
      await teacherClient.install({ profile: 'local' });
      const client = await teacherClient.start();
      const invoke = async (path, input, headers = {}) => {
        const response = await fetch(new URL('/api/learning/' + path, client.endpoint), {
          method: input === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers },
          ...(input === undefined ? {} : { body: JSON.stringify(input) }),
        });
        const value = await response.json();
        assert.equal(response.status, 200, `${path}: ${JSON.stringify(value).slice(0, 250)}`);
        return value;
      };
      const pending = await invoke('client/start', { requestId: randomUUID(), schoolEndpoint: endpoint });
      await call('connections/approve', { requestId: pending.requestId }, teacher.headers);
      const connection = await invoke('client/complete', { requestId: pending.requestId });
      const { clientNamespace } = await invoke('context');
      const headers = { 'x-xj-space': 'school:' + connection.connectionId, 'x-xj-namespace': clientNamespace,
        'x-xj-teacher-agent': '1', 'x-xj-expected-subject': [teacher.identity.environmentId,
          teacher.identity.spaceId, teacher.identity.principalId].join('.') };
      assert.deepEqual((await invoke('teacher-task-design', { courseId, command: { action: 'reviewSubmissions' } }, headers)).submissions,
        reviews);
      assert.deepEqual(await invoke('teacher-task-design', { courseId, command }, headers), work);
    } finally {
      await teacherClient.stop().catch(() => {});
      await rm(teacherClientRoot, { recursive: true, force: true });
    }
    await roster([later.principalId]);
    assert.equal((await call('course-inbox', undefined, later.headers)).body.notices[0].kind, 'new');
    await roster([student.principalId], false);
    await call(`releases/${updated.releaseId}`, undefined, student.headers, 403);
    await call(submissionPath, { requestId: randomUUID(), works: [work] }, student.headers, 403);
    const settingsDraft = await design({ action: 'revise', requestId: randomUUID(), releaseId: updated.releaseId });
    const settingsPreview = await design({ action: 'preview', requestId: randomUUID(), draftId: settingsDraft.draftId,
      revision: settingsDraft.revision, scope: 'course', deadlineAt: '2028-01-01T00:00:00Z' });
    assert.deepEqual(settingsPreview.blocking, []);
    const settingsUpdated = await design({ action: 'confirm', requestId: settingsPreview.requestId,
      previewId: settingsPreview.previewId });
    assert.equal(settingsUpdated.taskId, updated.taskId);
    const finalDesign = await design({ action: 'releaseDesign', taskId: updated.taskId });
    assert.equal(finalDesign.currentReleaseId, settingsUpdated.releaseId);
    assert.equal(finalDesign.selected.fields.title, '修订任务');
    assert.equal(finalDesign.selected.settings.deadlineAt, '2028-01-01T00:00:00Z');
    assert.equal(finalDesign.versions.length, 3);
    const afterSettingsLibrary = (await library({ action: 'list' })).body;
    assert.equal(afterSettingsLibrary.items.filter(item => item.title === seeded.title).length, 1);
  }, 'school');
});

test('legacy teacher draft discovery keeps unowned data and verifies file parts before cleanup', { timeout: 120000 }, async t => {
  await withRuntime(t, async ({ root, runtime, environmentId: environment }) => {
    const database = await runtime.database();
    const { credentialRef, ...connection } = database;
    const admin = { ...connection, password: await resolveCredential(root, credentialRef) };
    const binding = await provisionStorage({ admin, owner: { environmentId: environment, serviceId: randomUUID() },
      password: randomUUID(), migrations: spaceCourseMigrations });
    const storage = await openStorage({ binding, migrations: spaceCourseMigrations,
      backend: createFileBackend({ id: 'legacy-space', root: join(root, 'legacy-space') }) });
    t.after(() => storage.close());
    const spaces = createSpaces(storage), courses = createCourses(storage, spaces);
    const password = randomUUID();
    const teacher = await spaces.createMember({ requestId: randomUUID(), loginName: 'legacy-teacher', password });
    await spaces.setMemberPermission({ requestId: randomUUID(), principalId: teacher.principalId,
      permission: 'course.manage', enabled: true });
    const courseId = randomUUID();
    await courses.registerRelease(releaseFixture({ courseId, taskId: randomUUID(), releaseId: randomUUID() }).manifest);
    const fields = { title: '', summary: '', requirements: '', objectives: [], checklist: [],
      publicMaterials: [], assessment: '', helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } };
    const useful = await courses.teacherDesign(teacher, courseId, { action: 'create', requestId: randomUUID(), fields });
    const bytes = Buffer.from('历史附件内容');
    const uploaded = await courses.teacherDesign(teacher, courseId, {
      action: 'uploadChunk', requestId: randomUUID(), draftId: useful.draftId, uploadId: randomUUID(),
      title: '历史附件.txt', mediaType: 'text/plain', offset: 0,
      contentBase64: bytes.toString('base64'), complete: true,
    });
    await courses.teacherDesign(teacher, courseId, {
      action: 'save', requestId: randomUUID(), draftId: useful.draftId, revision: useful.revision,
      fields: { ...fields, title: '有内容草稿', summary: '待迁移', requirements: '完成',
        publicMaterials: [uploaded.material] },
    });
    const execute = command => courses.teacherDesign(teacher, courseId, command);
    const concurrent = { action: 'save', requestId: randomUUID(), draftId: useful.draftId, revision: useful.revision,
      fields: { ...useful.fields, assessment: 'Agent 添加说明' }, merge: { prefillId: randomUUID() } };
    const merged = await execute(concurrent);
    assert.equal(merged.status, 'merged');
    assert.equal(merged.draft.fields.title, '有内容草稿');
    assert.deepEqual(merged.draft.fields.publicMaterials, [uploaded.material]);
    assert.deepEqual(await execute({ action: 'draftSaveResult', requestId: concurrent.requestId }), merged);
    const conflict = { ...concurrent, requestId: randomUUID(), fields: { ...useful.fields, title: 'Agent 标题' },
      merge: { prefillId: randomUUID() } };
    const review = await execute(conflict);
    assert.equal(review.status, 'prefilled');
    assert.deepEqual(review.conflicts, ['title']);
    assert.deepEqual(await execute({ action: 'draftSaveResult', requestId: conflict.requestId }), review);
    assert.deepEqual(await execute({ action: 'read', draftId: useful.draftId }), merged.draft);
    const blank = await courses.teacherDesign(teacher, courseId, { action: 'create', requestId: randomUUID(), fields });
    const unowned = await courses.teacherDesign(teacher, courseId, {
      action: 'create', requestId: randomUUID(), fields: { ...fields, title: '归属未知', summary: '不得自动删除' },
    });
    await storage.request({ requestId: randomUUID(), fingerprint: 'make legacy draft unowned' }, tx =>
      tx.query('UPDATE teacher_task_drafts SET author_id=NULL WHERE draft_id=$1', [unowned.draftId]).then(() => null));

    const discovered = await courses.teacherDesign(teacher, courseId, { action: 'legacyDrafts' });
    const usefulEntry = discovered.drafts.find(entry => entry.draft.draftId === useful.draftId);
    const blankEntry = discovered.drafts.find(entry => entry.draft.draftId === blank.draftId);
    const unownedEntry = discovered.drafts.find(entry => entry.draft.draftId === unowned.draftId);
    assert.equal(usefulEntry.safeToDiscard, false);
    assert.equal(usefulEntry.files.length, 1);
    assert.equal(blankEntry.safeToDiscard, true);
    assert.equal(unownedEntry.unowned, true);
    assert.equal(unownedEntry.safeToDiscard, false);
    const part = await courses.teacherDesign(teacher, courseId, {
      action: 'readDraftMaterial', draftId: useful.draftId, assetId: uploaded.material.assetId, offset: 0,
    });
    assert.deepEqual(Buffer.from(part.contentBase64, 'base64'), bytes);
    await courses.teacherDesign(teacher, courseId, { action: 'discardDraft', requestId: randomUUID(), draftId: blank.draftId });
    const remaining = await courses.teacherDesign(teacher, courseId, { action: 'legacyDrafts' });
    assert.ok(!remaining.drafts.some(entry => entry.draft.draftId === blank.draftId));
    assert.ok(remaining.drafts.some(entry => entry.draft.draftId === unowned.draftId));
  });
});

test('course releases pin versions, project only open material and follow current eligibility', { timeout: 300000 }, async t => {
  await withRuntime(t, async ({ root, runtime, endpoint }) => {
    const control = await resolveCredential(root, 'control');
    const admin = { authorization: `Bearer ${control}` };
    const api = async (path, body, headers = {}) => {
      const response = await fetch(new URL('/api/learning/' + path, endpoint), { method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, headers: response.headers, value: await response.json().catch(() => null) };
    };
    const courseId = randomUUID(), taskId = randomUUID(), releaseOne = randomUUID();
    const v1 = releaseFixture({ courseId, taskId, releaseId: releaseOne });
    const imported = await api('manage/course-import', v1.manifest, admin);
    assert.equal(imported.status, 200);
    assert.equal(imported.value.releaseId, releaseOne);
    assert.equal(imported.value.materials.length, 2);
    assert.equal(imported.value.materials.find(item => item.access === 'private').title, '教师私有测试');
    assert.deepEqual((await api('manage/course-import', v1.manifest, admin)).value, imported.value);
    const retryWithoutFiles = structuredClone(v1.manifest);
    retryWithoutFiles.resources = [];
    assert.deepEqual((await api('manage/course-import', retryWithoutFiles, admin)).value, imported.value);
    assert.equal((await api('manage/course-result', { requestId: v1.manifest.requestId }, admin)).value.contentDigest,
      imported.value.contentDigest);
    const changed = structuredClone(v1.manifest);
    changed.release.requirements += ' 追加要求。';
    assert.equal((await api('manage/course-import', changed, admin)).status, 409);
    const duplicateRelease = structuredClone(v1.manifest);
    duplicateRelease.requestId = randomUUID();
    duplicateRelease.release.requirements += ' 另一个用途。';
    assert.equal((await api('manage/course-import', duplicateRelease, admin)).status, 409);

    const password = randomUUID();
    const member = await api('manage/members', { requestId: randomUUID(), loginName: 'course-student', password }, admin);
    assert.equal(member.status, 200);
    const login = async (loginName, pass) => {
      const logged = await api('login', { loginName, password: pass });
      assert.equal(logged.status, 200);
      return { cookie: logged.headers.get('set-cookie').split(';')[0], identity: logged.value.identity };
    };
    const first = await login('course-student', password);
    const cookie = first.cookie, principalId = first.identity.principalId;
    assert.deepEqual((await api('courses', undefined, { cookie })).value, { courses: [] });
    assert.equal((await api('releases/' + releaseOne, undefined, { cookie })).status, 403);
    assert.equal((await api('releases/' + releaseOne + '/materials/' + v1.ids.studentMaterialId, undefined, { cookie })).status, 403);

    assert.equal((await api('manage/course-access', { requestId: randomUUID(), courseId, principalId, active: true }, admin)).status, 200);
    const catalog = await api('courses', undefined, { cookie });
    assert.equal(catalog.status, 200);
    assert.equal(catalog.value.courses.length, 1);
    assert.equal(catalog.value.courses[0].tasks[0].releases[0].releaseId, releaseOne);
    const release = await api('releases/' + releaseOne, undefined, { cookie });
    assert.equal(release.status, 200);
    assert.equal(release.value.materials.length, 1);
    assert.equal(release.value.materials[0].materialId, v1.ids.studentMaterialId);
    assert.ok(!JSON.stringify(release.value).includes('教师私有测试'));
    assert.ok(!JSON.stringify(catalog.value).includes('教师私有测试'));
    assert.equal((await api('releases/' + releaseOne + '/materials/' + v1.ids.privateMaterialId, undefined, { cookie })).status, 404);
    assert.equal((await api('releases/' + releaseOne + '/materials/' + randomUUID(), undefined, { cookie })).status, 404);
    assert.equal((await api('releases/' + randomUUID(), undefined, { cookie })).status, 404);
    const material = await api('releases/' + releaseOne + '/materials/' + v1.ids.studentMaterialId, undefined, { cookie });
    assert.equal(material.status, 200);
    assert.equal(Buffer.from(material.value.contentBase64, 'base64').toString('utf8'), '# ALU 题目\n完成 4 位加减与逻辑运算。');
    assert.ok(!JSON.stringify(material.value).includes('教师私有测试'));

    const activityRequest = randomUUID();
    const created = await api('course-activities', { requestId: activityRequest, releaseId: releaseOne }, { cookie });
    assert.equal(created.status, 200);
    assert.equal(created.value.course.releaseId, releaseOne);
    assert.equal(created.value.course.contentDigest, imported.value.contentDigest);
    assert.equal(created.value.course.materials.length, 1);
    assert.ok(!JSON.stringify(created.value).includes('教师私有测试'));
    const workspacePath = 'workspaces/' + created.value.activityId;
    const work = { objectId: randomUUID(), contentId: randomUUID(), name: 'course.txt', kind: 'text',
      encoding: 'utf8', mediaType: 'text/plain', value: 'Course work survives release changes.' };
    assert.deepEqual((await api(workspacePath, { requestId: randomUUID(), baseRevision: 0, files: [work] }, { cookie })).value,
      { revision: 1, files: [work] });
    assert.deepEqual((await api('course-activities', { requestId: activityRequest, releaseId: releaseOne }, { cookie })).value,
      created.value);
    assert.deepEqual((await api('course-activity-results/' + activityRequest, undefined, { cookie })).value,
      { requestId: activityRequest, state: 'accepted', activity: created.value, error: null });

    const releaseTwo = randomUUID();
    const v2 = releaseFixture({ courseId, taskId, releaseId: releaseTwo, requirements: '第二版要求：加入减法扩展。' });
    assert.equal((await api('manage/course-import', v2.manifest, admin)).status, 200);
    assert.equal((await api('course-activities', { requestId: activityRequest, releaseId: releaseTwo }, { cookie })).status, 409);
    assert.equal((await api('activities/' + created.value.activityId, undefined, { cookie })).value.course.releaseId, releaseOne);
    assert.equal((await api(workspacePath, undefined, { cookie })).value.files[0].value, work.value);
    assert.equal((await api('course-activities', { requestId: randomUUID(), releaseId: releaseTwo }, { cookie })).status, 200);
    assert.equal((await api('releases/' + releaseTwo, undefined, { cookie })).value.requirements, '第二版要求：加入减法扩展。');
    assert.equal((await api(`releases/${releaseOne}/materials/${v2.ids.studentMaterialId}`, undefined, { cookie })).status, 404);

    await runtime.stop(); await runtime.start();
    const reopened = await api('activities/' + created.value.activityId, undefined, { cookie });
    assert.equal(reopened.status, 200);
    assert.deepEqual(reopened.value, created.value);
    assert.equal((await api('courses', undefined, { cookie })).status, 200);

    const environment = JSON.parse(await readFile(join(root, 'environment.json'), 'utf8'));
    const courseService = environment.services.find(service => service.unit === 'space-course');
    const studentMaterial = v1.manifest.release.materials[0];
    const materialPath = join(root, 'learning-resources', 'space-course', environment.environmentId,
      courseService.serviceId, contentResourceId(studentMaterial.sha256, studentMaterial.byteLength));
    const originalMaterial = await readFile(materialPath);
    await unlink(materialPath);
    assert.equal((await api(`releases/${releaseOne}/materials/${v1.ids.studentMaterialId}`, undefined, { cookie })).status, 404);
    assert.equal((await api('activities/' + created.value.activityId, undefined, { cookie })).status, 404);
    assert.equal((await api('courses', undefined, { cookie })).status, 200);
    const missingList = await api('activities', undefined, { cookie });
    assert.equal(missingList.value.length, 2);
    assert.deepEqual(new Set(missingList.value.map(activity => activity.course.releaseId)), new Set([releaseOne, releaseTwo]));
    const missingRequest = randomUUID();
    assert.equal((await api('course-activities', { requestId: missingRequest, releaseId: releaseOne }, { cookie })).status, 404);
    assert.deepEqual((await api('course-activity-results/' + missingRequest, undefined, { cookie })).value,
      { requestId: missingRequest, state: 'rejected', activity: null, error: 'missing' });
    await writeFile(materialPath, originalMaterial);
    assert.equal((await api(`releases/${releaseOne}/materials/${v1.ids.studentMaterialId}`, undefined, { cookie })).status, 200);
    assert.equal((await api('activities/' + created.value.activityId, undefined, { cookie })).status, 200);
    const corrupt = Buffer.from(originalMaterial);
    corrupt[corrupt.length - 1] ^= 0xff;
    await writeFile(materialPath, corrupt);
    const corruptMaterial = await api(`releases/${releaseOne}/materials/${v1.ids.studentMaterialId}`, undefined, { cookie });
    assert.equal(corruptMaterial.status, 503);
    assert.equal(corruptMaterial.value.error, 'corrupt');
    const corruptOpen = await api('activities/' + created.value.activityId, undefined, { cookie });
    assert.equal(corruptOpen.status, 503);
    assert.equal(corruptOpen.value.error, 'corrupt');
    const corruptRequest = randomUUID();
    const corruptCreate = await api('course-activities', { requestId: corruptRequest, releaseId: releaseOne }, { cookie });
    assert.equal(corruptCreate.status, 503);
    assert.equal(corruptCreate.value.error, 'corrupt');
    assert.equal((await api('course-activity-results/' + corruptRequest, undefined, { cookie })).value.state, 'rejected');
    assert.equal((await api('activities', undefined, { cookie })).value.length, 2);
    await writeFile(materialPath, originalMaterial);
    assert.equal((await api('activities/' + created.value.activityId, undefined, { cookie })).status, 200);
    assert.equal((await api('activities', undefined, { cookie })).value.length, 2);

    const revoked = await api('manage/course-access', { requestId: randomUUID(), courseId, principalId, active: false }, admin);
    assert.equal(revoked.status, 200);
    assert.equal((await api('activities/' + created.value.activityId, undefined, { cookie })).status, 403);
    assert.equal((await api(workspacePath, undefined, { cookie })).status, 403);
    assert.deepEqual((await api('courses', undefined, { cookie })).value, { courses: [] });
    assert.equal((await api('releases/' + releaseOne, undefined, { cookie })).status, 403);
    assert.equal((await api('releases/' + releaseOne + '/materials/' + v1.ids.studentMaterialId, undefined, { cookie })).status, 403);
    assert.equal((await api('course-activities', { requestId: activityRequest, releaseId: releaseOne }, { cookie })).status, 403);
    assert.equal((await api('course-activity-results/' + activityRequest, undefined, { cookie })).status, 403);
    const blockedRequest = randomUUID();
    assert.equal((await api('course-activities', { requestId: blockedRequest, releaseId: releaseOne }, { cookie })).status, 403);
    assert.deepEqual((await api('course-activity-results/' + blockedRequest, undefined, { cookie })).value,
      { requestId: blockedRequest, state: 'rejected', activity: null, error: 'forbidden' });
    const autonomous = await api('activities', { requestId: randomUUID(), goal: '撤销课程后仍可自主学习', question: '', references: [] },
      { cookie });
    assert.equal(autonomous.status, 200);
    assert.equal((await api('activities', undefined, { cookie })).value.length, 1);

    assert.equal((await api('manage/course-access', { requestId: randomUUID(), courseId, principalId, active: true }, admin)).status, 200);
    assert.equal((await api('activities/' + created.value.activityId, undefined, { cookie })).status, 200);
    assert.equal((await api('activities', undefined, { cookie })).value.length, 3);

    assert.equal((await api('manage/membership', { requestId: randomUUID(), principalId, active: false }, admin)).status, 200);
    assert.equal((await api('activities/' + created.value.activityId, undefined, { cookie })).status, 403);
    assert.equal((await api('manage/membership', { requestId: randomUUID(), principalId, active: true }, admin)).status, 200);
    assert.equal((await api('activities/' + created.value.activityId, undefined, { cookie })).status, 403);
    const second = await login('course-student', password);
    assert.equal((await api('activities/' + created.value.activityId, undefined, { cookie: second.cookie })).status, 200);
    assert.deepEqual((await api('activities/' + created.value.activityId, undefined, { cookie: second.cookie })).value, created.value);

    const otherPassword = randomUUID();
    assert.equal((await api('manage/members', { requestId: randomUUID(), loginName: 'other-student', password: otherPassword }, admin)).status, 200);
    const other = await login('other-student', otherPassword);
    assert.equal((await api('activities/' + created.value.activityId, undefined, { cookie: other.cookie })).status, 404);
    assert.equal((await api('course-activity-results/' + activityRequest, undefined, { cookie: other.cookie })).value, null);
    assert.equal((await api('releases/' + releaseOne, undefined, { cookie: other.cookie })).status, 403);

    const reusedReleaseId = randomUUID();
    const reuse = structuredClone(v1.manifest);
    reuse.requestId = randomUUID();
    reuse.release.releaseId = reusedReleaseId;
    reuse.release.objectives = ['复用已发布材料并保留固定任务'];
    reuse.release.requirements = '新版本复用同一材料，不改变旧活动。';
    const reused = await api('manage/course-import', reuse, admin);
    assert.equal(reused.status, 200);
    const reusedRelease = await api('releases/' + reusedReleaseId, undefined, { cookie: second.cookie });
    assert.equal(reusedRelease.status, 200);
    assert.equal(reusedRelease.value.materials[0].materialId, v1.ids.studentMaterialId);
    const reusedActivity = await api('course-activities', { requestId: randomUUID(), releaseId: reusedReleaseId }, { cookie: second.cookie });
    assert.equal(reusedActivity.status, 200);
    assert.equal(reusedActivity.value.course.releaseId, reusedReleaseId);
    const reusedCatalog = await api('courses', undefined, { cookie: second.cookie });
    const reusedSummary = reusedCatalog.value.courses.flatMap(course => course.tasks)
      .flatMap(task => task.releases).find(release => release.releaseId === reusedReleaseId);
    assert.equal(reusedSummary.submitted, false);
    assert.equal((await api(`releases/${reusedReleaseId}/materials/${v1.ids.studentMaterialId}`, undefined, { cookie: second.cookie })).status, 200);
    assert.equal((await api('activities', undefined, { cookie: second.cookie })).value.length, 4);
  });
});

test('a deleted work accepts its selected historical basis without reviving the head', { timeout: 180000 }, async t => {
  await withRuntime(t, async ({ endpoint }) => {
    const api = async (path, body) => {
      const response = await fetch(new URL('/api/learning/' + path, endpoint), { method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', 'x-xj-space': 'personal' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, value: await response.json() };
    };
    const activity = await api('activities', { requestId: randomUUID(), goal: 'Historical selection', question: '', references: [] });
    const id = activity.value.activityId;
    const file = { objectId: randomUUID(), contentId: randomUUID(), name: 'history.sv', kind: 'code',
      encoding: 'utf8', mediaType: 'text/plain', value: 'module before;\nendmodule\n' };
    assert.equal((await api('workspaces/' + id, { requestId: randomUUID(), baseRevision: 0, files: [file] })).status, 200);
    const basis = { ...file, contentId: randomUUID(), value: 'module selected;\nendmodule\n' };
    const empty = await api('drafts/' + id);
    assert.equal((await api('workspaces/' + id, { requestId: randomUUID(), baseRevision: 1, files: [] })).status, 200);
    const result = await api('drafts/' + id, { requestId: randomUUID(), draftId: empty.value.draftId, baseRevision: 0,
      question: 'What did I select?', references: [{ referenceId: randomUUID(), source: { kind: 'work', objectId: file.objectId,
        contentId: basis.contentId }, range: { kind: 'code', start: 0, end: basis.value.length }, copy: basis.value,
        sourceName: file.name }], bases: [basis] });
    assert.equal(result.status, 200);
    assert.equal(result.value.references[0].copy, basis.value);
    assert.deepEqual((await api('workspaces/' + id)).value, { revision: 2, files: [] });
    assert.equal((await api('workspaces/' + id, { requestId: randomUUID(), baseRevision: 2, files: [basis] })).status, 409);
  });
});

test('work reference bases keep their identity after a display-name change', { timeout: 180000 }, async t => {
  await withRuntime(t, async ({ endpoint }) => {
    const api = async (path, body) => {
      const response = await fetch(new URL('/api/learning/' + path, endpoint), { method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', 'x-xj-space': 'personal' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, value: await response.json() };
    };
    const activity = await api('activities', { requestId: randomUUID(), goal: 'Renamed source', question: '', references: [] });
    const id = activity.value.activityId;
    const file = { objectId: randomUUID(), contentId: randomUUID(), name: 'before.sv', kind: 'code',
      encoding: 'utf8', mediaType: 'text/plain', value: 'module renamed;\nendmodule\n' };
    assert.equal((await api('workspaces/' + id, { requestId: randomUUID(), baseRevision: 0, files: [file] })).status, 200);
    const empty = await api('drafts/' + id);
    const source = { kind: 'work', objectId: file.objectId, contentId: file.contentId };
    const reference = { referenceId: randomUUID(), source, range: { kind: 'code', start: 0, end: 6 },
      copy: 'module', sourceName: file.name };
    assert.equal((await api('drafts/' + id, { requestId: randomUUID(), draftId: empty.value.draftId, baseRevision: 0,
      question: '', references: [reference], bases: [file] })).status, 200);
    const renamed = { ...file, name: 'after.sv' };
    assert.equal((await api('workspaces/' + id, { requestId: randomUUID(), baseRevision: 1, files: [renamed] })).status, 200);
    const second = { ...reference, referenceId: randomUUID(), sourceName: renamed.name,
      range: { kind: 'code', start: 7, end: 14 }, copy: 'renamed' };
    const result = await api('drafts/' + id, { requestId: randomUUID(), draftId: empty.value.draftId, baseRevision: 1,
      question: '', references: [reference, second], bases: [renamed] });
    assert.equal(result.status, 200);
    assert.deepEqual(result.value.references.map(item => item.copy), ['module', 'renamed']);
  });
});

test('course activities resume across prepared, confirmed and committed stages with one stable activity', { timeout: 300000 }, async t => {
  await withRuntime(t, async ({ root, runtime, environmentId: environment }) => {
    const database = await runtime.database();
    const { credentialRef, ...connection } = database;
    const admin = { ...connection, password: await resolveCredential(root, credentialRef) };
    const spaceBinding = await provisionStorage({ admin, owner: { environmentId: environment, serviceId: randomUUID() },
      password: randomUUID(), migrations: spaceCourseMigrations });
    const dataBinding = await provisionStorage({ admin, owner: { environmentId: environment, serviceId: randomUUID() },
      password: randomUUID(), migrations: learningMigrations });
    const spaceStorage = await openStorage({ binding: spaceBinding, migrations: spaceCourseMigrations,
      backend: createFileBackend({ id: 'space', root: join(root, 'space-files') }) });
    const dataStorage = await openStorage({ binding: dataBinding, migrations: learningMigrations,
      backend: createFileBackend({ id: 'data', root: join(root, 'data-files') }) });
    let inTransaction = false;
    const guardedData = new Proxy(dataStorage, { get(target, property) {
      if (property === 'request') {
        return (input, effect) => target.request(input, async tx => {
          inTransaction = true;
          try { return await effect(tx); } finally { inTransaction = false; }
        });
      }
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    try {
      const spaces = createSpaces(spaceStorage);
      const courses = createCourses(spaceStorage, spaces);
      const password = randomUUID();
      const member = await spaces.createMember({ requestId: randomUUID(), loginName: 'resume-student', password });
      const target = { ...dataBinding.owner, version: 1 };
      await spaces.bindMember(member, target);
      const courseId = randomUUID(), taskId = randomUUID(), releaseId = randomUUID();
      const fixture = releaseFixture({ courseId, taskId, releaseId });
      await courses.registerRelease(fixture.manifest);
      await courses.setAccess({ requestId: randomUUID(), courseId, principalId: member.principalId, active: true });

      let failure = 'confirm';
      const flaky = {
        prepare: input => courses.prepare(input),
        confirm: async input => {
          if (failure === 'confirm') { failure = ''; throw new StorageError('unavailable'); }
          if (failure === 'confirmed') { failure = ''; await courses.confirm(input); throw new StorageError('unavailable'); }
          return courses.confirm(input);
        },
        authorize: (identity, pointer) => {
          if (inTransaction) throw new Error('course authorization must stay outside the activity transaction');
          return courses.authorize(identity, pointer);
        },
      };
      const learning = createLearningData(guardedData, spaces, flaky);
      const requestId = randomUUID();
      await assert.rejects(learning.createCourse(member, { requestId, releaseId }), { code: 'unavailable' });
      assert.equal((await learning.courseResult(member, requestId)).state, 'pending');
      const first = await learning.createCourse(member, { requestId, releaseId });
      assert.equal(first.course.releaseId, releaseId);
      assert.deepEqual(await learning.createCourse(member, { requestId, releaseId }), first);
      assert.equal((await learning.list(member)).length, 1);
      assert.equal((await learning.courseResult(member, requestId)).state, 'accepted');
      const statusRequest = randomUUID();
      const closed = await learning.setStatus(member, { requestId: statusRequest, activityId: first.activityId, status: 'closed' });
      assert.equal(closed.status, 'closed');

      failure = 'confirmed';
      const secondRequest = randomUUID();
      await assert.rejects(learning.createCourse(member, { requestId: secondRequest, releaseId }), { code: 'unavailable' });
      assert.equal((await learning.courseResult(member, secondRequest)).state, 'pending');
      const second = await learning.createCourse(member, { requestId: secondRequest, releaseId });
      assert.notEqual(second.activityId, first.activityId);
      assert.equal((await learning.list(member)).length, 2);
      assert.equal((await courses.bindingResult(
        (await learning.courseResult(member, secondRequest)).activity.course.associationId)).state, 'accepted');

      const revoked = randomUUID();
      await courses.setAccess({ requestId: randomUUID(), courseId, principalId: member.principalId, active: false });
      await assert.rejects(learning.createCourse(member, { requestId: revoked, releaseId }), { code: 'forbidden' });
      assert.equal((await learning.courseResult(member, revoked)).state, 'rejected');
      await assert.rejects(learning.setStatus(member, { requestId: statusRequest, activityId: first.activityId, status: 'closed' }),
        { code: 'forbidden' });
      await courses.setAccess({ requestId: randomUUID(), courseId, principalId: member.principalId, active: true });
      const replayed = await learning.setStatus(member, { requestId: statusRequest, activityId: first.activityId, status: 'closed' });
      assert.equal(replayed.status, 'closed');
      assert.equal((await learning.open(member, first.activityId)).course.releaseId, releaseId);

      const otherRelease = randomUUID();
      await courses.registerRelease(releaseFixture({ courseId, taskId, releaseId: otherRelease }).manifest);
      const otherRequest = randomUUID();
      const changed = await learning.createCourse(member, { requestId: otherRequest, releaseId });
      assert.ok(changed.activityId);
      await assert.rejects(learning.createCourse(member, { requestId: otherRequest, releaseId: otherRelease }),
        { code: 'identity-conflict' });
    } finally {
      await Promise.allSettled([spaceStorage.close(), dataStorage.close()]);
    }
  });
});

test('existing owners upgrade to course schema without losing autonomous state', { timeout: 300000 }, async t => {
  await withRuntime(t, async ({ root, runtime, environmentId: environment }) => {
    const database = await runtime.database();
    const { credentialRef, ...connection } = database;
    const admin = { ...connection, password: await resolveCredential(root, credentialRef) };
    const spaceOwner = { environmentId: environment, serviceId: randomUUID() };
    const dataOwner = { environmentId: environment, serviceId: randomUUID() };
    const spacePassword = randomUUID(), dataPassword = randomUUID();
    const oldSpace = await provisionStorage({ admin, owner: spaceOwner, password: spacePassword, migrations: spaceMigrations });
    const oldData = await provisionStorage({ admin, owner: dataOwner, password: dataPassword, migrations: learningMigrations.slice(0, 2) });
    const backend = id => createFileBackend({ id, root: join(root, `${id}-files`) });
    let spaceStorage = await openStorage({ binding: oldSpace, migrations: spaceMigrations, backend: backend('space') });
    let dataStorage = await openStorage({ binding: oldData, migrations: learningMigrations.slice(0, 2), backend: backend('data') });
    const memberPassword = randomUUID();
    let member, legacy, legacyWorks;
    try {
      const spaces = createSpaces(spaceStorage);
      member = await spaces.createMember({ requestId: randomUUID(), loginName: 'upgrade-student', password: memberPassword });
      await spaces.bindMember(member, { ...dataOwner, version: 1 });
      const learning = createLearningData(dataStorage, spaces);
      legacy = await learning.create(member, { requestId: randomUUID(), goal: '升级前建立的活动', question: '', references: [] });
      const file = { objectId: randomUUID(), contentId: randomUUID(), name: 'before.txt', kind: 'text',
        encoding: 'utf8', mediaType: 'text/plain', value: 'Existing WP02 work.' };
      await learning.works.registerBasis(member, legacy.activityId, file);
      const { value: _value, ...metadata } = file;
      const manifest = JSON.stringify([metadata]);
      // Seed the published V2 head using its original tables. The current sync
      // operation also checks teaching artifacts, which did not exist in V2.
      await dataStorage.request({ requestId: randomUUID(), fingerprint: file.contentId }, async tx => {
        await tx.query('INSERT INTO work_heads VALUES($1,1,$2)', [legacy.activityId, manifest]);
        await tx.query('INSERT INTO work_versions VALUES($1,1,$2)', [legacy.activityId, manifest]);
        return null;
      });
      legacyWorks = { revision: 1, files: [file] };
      for (const storage of [spaceStorage, dataStorage]) {
        const participant = storage.participant();
        await participant.closeWrites(); await participant.closeDispatch();
      }
    } finally {
      await Promise.allSettled([spaceStorage.close(), dataStorage.close()]);
    }
    await provisionStorage({ admin, owner: spaceOwner, password: spacePassword, migrations: spaceCourseMigrations });
    await provisionStorage({ admin, owner: dataOwner, password: dataPassword, migrations: learningMigrations });
    spaceStorage = await openStorage({ binding: oldSpace, migrations: spaceCourseMigrations, backend: backend('space') });
    dataStorage = await openStorage({ binding: oldData, migrations: learningMigrations, backend: backend('data') });
    await spaceStorage.participant().resume();
    await dataStorage.participant().resume();
    try {
      const spaces = createSpaces(spaceStorage);
      const courses = createCourses(spaceStorage, spaces);
      const learning = createLearningData(dataStorage, spaces, courses);
      assert.deepEqual(await learning.open(member, legacy.activityId), legacy);
      assert.deepEqual(await learning.works.read(member, legacy.activityId), legacyWorks);
      assert.equal((await learning.list(member)).length, 1);
      const courseId = randomUUID(), taskId = randomUUID(), releaseId = randomUUID();
      await courses.registerRelease(releaseFixture({ courseId, taskId, releaseId }).manifest);
      await courses.setAccess({ requestId: randomUUID(), courseId, principalId: member.principalId, active: true });
      const pinned = await learning.createCourse(member, { requestId: randomUUID(), releaseId });
      assert.equal(pinned.course.releaseId, releaseId);
      assert.equal((await learning.list(member)).length, 2);
      await spaces.validate(); await courses.validate(); await learning.validate();
    } finally {
      await Promise.allSettled([spaceStorage.close(), dataStorage.close()]);
    }
  });
});

test('installed client forwards course discovery, materials and pinned activities under the school grant', { timeout: 300000 }, async () => {
  const schoolRoot = await mkdtemp(join(tmpdir(), 'xunjie-course-school-'));
  const clientRoot = await mkdtemp(join(tmpdir(), 'xunjie-course-client-'));
  const schoolRuntime = openProductRuntime({ root: schoolRoot, resources: resources() });
  const clientRuntime = openProductRuntime({ root: clientRoot, resources: resources() });
  const call = async (endpoint, path, body, headers = {}) => {
    const response = await fetch(new URL('/api/learning/' + path, endpoint), { method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, headers: response.headers, value: await response.json().catch(() => null) };
  };
  try {
    await schoolRuntime.install({ profile: 'school' });
    const school = await schoolRuntime.start();
    await clientRuntime.install({ profile: 'local' });
    const client = await clientRuntime.start();
    const control = await resolveCredential(schoolRoot, 'control');
    const admin = { authorization: `Bearer ${control}` };
    const courseId = randomUUID(), taskId = randomUUID(), releaseId = randomUUID();
    const fixture = releaseFixture({ courseId, taskId, releaseId });
    assert.equal((await call(school.endpoint, 'manage/course-import', fixture.manifest, admin)).status, 200);
    const password = randomUUID();
    const member = await call(school.endpoint, 'manage/members', { requestId: randomUUID(), loginName: 'client-course', password }, admin);
    assert.equal(member.status, 200);
    assert.equal((await call(school.endpoint, 'manage/course-access', { requestId: randomUUID(), courseId,
      principalId: member.value.principalId, active: true }, admin)).status, 200);
    const logged = await call(school.endpoint, 'login', { loginName: 'client-course', password });
    assert.equal(logged.status, 200);
    const schoolCookie = logged.headers.get('set-cookie').split(';')[0];
    const pending = await call(client.endpoint, 'client/start', { requestId: randomUUID(), schoolEndpoint: school.endpoint });
    assert.equal(pending.status, 200);
    assert.equal((await call(school.endpoint, 'connections/approve', { requestId: pending.value.requestId }, { cookie: schoolCookie })).status, 200);
    const completed = await call(client.endpoint, 'client/complete', { requestId: pending.value.requestId });
    assert.equal(completed.status, 200);
    const connection = completed.value;
    assert.equal(connection.identity.kind, 'school');
    const remote = { 'x-xj-space': 'school:' + connection.connectionId };

    assert.equal((await call(client.endpoint, 'manage/course-import', fixture.manifest, remote)).status, 403);
    const catalog = await call(client.endpoint, 'courses', undefined, remote);
    assert.equal(catalog.status, 200);
    assert.equal(catalog.value.courses[0].tasks[0].releases[0].releaseId, releaseId);
    const release = await call(client.endpoint, 'releases/' + releaseId, undefined, remote);
    assert.equal(release.status, 200);
    assert.equal(release.value.materials.length, 1);
    assert.equal((await call(client.endpoint, `releases/${releaseId}/materials/${fixture.ids.privateMaterialId}`, undefined, remote)).status, 404);
    const material = await call(client.endpoint, `releases/${releaseId}/materials/${fixture.ids.studentMaterialId}`, undefined, remote);
    assert.equal(material.status, 200);
    assert.equal(Buffer.from(material.value.contentBase64, 'base64').toString('utf8'), '# ALU 题目\n完成 4 位加减与逻辑运算。');
    const activityRequest = randomUUID();
    const created = await call(client.endpoint, 'course-activities', { requestId: activityRequest, releaseId }, remote);
    assert.equal(created.status, 200);
    assert.equal(created.value.course.releaseId, releaseId);
    assert.deepEqual(created.value.identity, connection.identity);
    assert.deepEqual((await call(client.endpoint, 'course-activities', { requestId: activityRequest, releaseId }, remote)).value,
      created.value);
    assert.equal((await call(client.endpoint, 'course-activity-results/' + activityRequest, undefined, remote)).value.state, 'accepted');
    const statusRequest = randomUUID();
    assert.equal((await call(client.endpoint, 'activity-status', { requestId: statusRequest,
      activityId: created.value.activityId, status: 'closed' }, remote)).status, 200);

    assert.equal((await call(school.endpoint, 'manage/course-access', { requestId: randomUUID(), courseId,
      principalId: member.value.principalId, active: false }, admin)).status, 200);
    assert.deepEqual((await call(client.endpoint, 'courses', undefined, remote)).value.courses, []);
    assert.equal((await call(client.endpoint, 'releases/' + releaseId, undefined, remote)).status, 403);
    assert.equal((await call(client.endpoint, 'activities/' + created.value.activityId, undefined, remote)).status, 403);
    assert.equal((await call(client.endpoint, 'activity-status', { requestId: statusRequest,
      activityId: created.value.activityId, status: 'closed' }, remote)).status, 403);
    assert.equal((await call(client.endpoint, 'course-activity-results/' + activityRequest, undefined, remote)).status, 403);
    assert.equal((await call(client.endpoint, 'connections/revoke', { connectionId: connection.connectionId }, remote)).status, 200);
    assert.equal((await call(client.endpoint, 'courses', undefined, remote)).status, 403);
  } finally {
    await clientRuntime.stop().catch(() => {});
    await schoolRuntime.stop().catch(() => {});
  }
});

test('question drafts fix course and work references across edits, deletion and eligibility', { timeout: 300000 }, async t => {
  await withRuntime(t, async ({ root, endpoint }) => {
    const control = await resolveCredential(root, 'control');
    const admin = { authorization: `Bearer ${control}` };
    const api = async (path, body, headers = {}) => {
      const response = await fetch(new URL('/api/learning/' + path, endpoint), { method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, headers: response.headers, value: await response.json().catch(() => null) };
    };
    const studentText = '\uFEFF# ALU 题目\r\n完成 4 位加减与逻辑运算。';
    const courseId = randomUUID(), taskId = randomUUID(), releaseId = randomUUID();
    const fixture = releaseFixture({ courseId, taskId, releaseId, studentText });
    const imported = await api('manage/course-import', fixture.manifest, admin);
    assert.equal(imported.status, 200);
    const password = randomUUID();
    const member = await api('manage/members', { requestId: randomUUID(), loginName: 'draft-student', password }, admin);
    const principalId = member.value.principalId;
    await api('manage/course-access', { requestId: randomUUID(), courseId, principalId, active: true }, admin);
    const logged = await api('login', { loginName: 'draft-student', password });
    const cookie = logged.headers.get('set-cookie').split(';')[0];
    const auth = { cookie };
    const activity = await api('course-activities', { requestId: randomUUID(), releaseId }, auth);
    assert.equal(activity.status, 200);
    const activityId = activity.value.activityId;
    const draftPath = 'drafts/' + activityId;
    const empty = await api(draftPath, undefined, auth);
    assert.equal(empty.status, 200);
    assert.equal(empty.value.revision, 0);
    assert.equal(empty.value.revisionId, null);
    assert.deepEqual(empty.value.references, []);
    const draftId = empty.value.draftId;

    const workValue = '// 初始代码\nmodule demo;\nendmodule\n';
    const work = { objectId: randomUUID(), contentId: randomUUID(), name: 'demo.sv', kind: 'code',
      encoding: 'utf8', mediaType: 'text/plain', value: workValue };
    assert.equal((await api('workspaces/' + activityId, { requestId: randomUUID(), baseRevision: 0, files: [work] }, auth)).status, 200);
    const importedMaterial = fixture.manifest.release.materials[0];
    const materialCopy = '完成 4 位加减与逻辑运算。';
    const requirementsCopy = fixture.manifest.release.requirements.slice(0, 6);
    const codeCopy = 'module demo;';
    const materialStart = studentText.indexOf(materialCopy);
    const requirementsStart = fixture.manifest.release.requirements.indexOf(requirementsCopy);
    const codeStart = workValue.indexOf(codeCopy);
    const courseBasis = { courseId, taskId, releaseId, contentDigest: imported.value.contentDigest };
    const materialReference = { referenceId: randomUUID(), source: { kind: 'course-material', ...courseBasis,
      materialId: importedMaterial.materialId, materialSha256: importedMaterial.sha256, mediaType: 'text/markdown' },
      range: { kind: 'text', start: materialStart, end: materialStart + materialCopy.length },
      copy: materialCopy, sourceName: 'ALU 题目' };
    const requirementsReference = { referenceId: randomUUID(), source: { kind: 'course-field', ...courseBasis,
      field: 'requirements' }, range: { kind: 'text', start: requirementsStart,
      end: requirementsStart + requirementsCopy.length }, copy: requirementsCopy, sourceName: '任务要求' };
    const workReference = { referenceId: randomUUID(), source: { kind: 'work', objectId: work.objectId,
      contentId: work.contentId }, range: { kind: 'code', start: codeStart, end: codeStart + codeCopy.length },
      copy: codeCopy, sourceName: 'demo.sv' };
    const basisA = { objectId: work.objectId, contentId: work.contentId, name: work.name, kind: 'code',
      encoding: 'utf8', mediaType: work.mediaType, value: workValue };
    const requestId = randomUUID();
    const draftInput = { requestId, draftId, baseRevision: 0, question: '请解释这段逻辑。',
      references: [materialReference, requirementsReference, workReference], bases: [basisA] };
    const first = await api(draftPath, draftInput, auth);
    assert.equal(first.status, 200, JSON.stringify(first.value));
    assert.equal(first.value.revision, 1);
    assert.equal(typeof first.value.revisionId, 'string');
    assert.equal(first.value.references.length, 3);
    assert.equal(first.value.references[0].copy, materialCopy);
    assert.equal(first.value.references[0].copyDigest, sha256(Buffer.from(materialCopy)));
    assert.equal(first.value.references[1].copy, requirementsCopy);
    assert.equal(first.value.references[2].source.contentId, work.contentId);
    assert.ok(!JSON.stringify(first.value).includes('sourceText'));
    assert.ok(!JSON.stringify(first.value).includes('教师私有测试'));
    assert.deepEqual((await api(draftPath, undefined, auth)).value, first.value);
    assert.deepEqual((await api(`drafts/${activityId}/receipts/${requestId}`, undefined, auth)).value, first.value);
    assert.deepEqual((await api(`drafts/${activityId}/revisions/${first.value.revisionId}`, undefined, auth)).value, first.value);
    assert.deepEqual((await api(draftPath, draftInput, auth)).value, first.value);
    assert.equal((await api(draftPath, { ...draftInput, question: '改过的同一请求。' }, auth)).status, 409);
    assert.equal((await api(draftPath, { ...draftInput, requestId: randomUUID() }, auth)).status, 409);
    const forged = { ...workReference, referenceId: randomUUID(), copy: 'module other;' };
    assert.equal((await api(draftPath, { requestId: randomUUID(), draftId, baseRevision: 1, question: '伪造副本。',
      references: [materialReference, requirementsReference, forged], bases: [] }, auth)).status, 400);

    const workValueB = '// 新代码\nmodule demo;\n  wire ready = 1;\nendmodule\n';
    const workB = { ...work, contentId: randomUUID(), value: workValueB };
    assert.equal((await api('workspaces/' + activityId, { requestId: randomUUID(), baseRevision: 1, files: [workB] }, auth)).status, 200);
    assert.deepEqual((await api(draftPath, undefined, auth)).value, first.value);
    const codeB = 'wire ready = 1;';
    const codeBReference = { referenceId: randomUUID(), source: { kind: 'work', objectId: work.objectId,
      contentId: workB.contentId }, range: { kind: 'code', start: workValueB.indexOf(codeB),
      end: workValueB.indexOf(codeB) + codeB.length }, copy: codeB, sourceName: 'demo.sv' };
    const stripped = references => references.map(({ copyDigest: _digest, ...reference }) => reference);
    const second = await api(draftPath, { requestId: randomUUID(), draftId, baseRevision: 1,
      question: '旧片段与当前代码分别是什么？', references: stripped(first.value.references).concat(codeBReference),
      bases: [{ objectId: work.objectId, contentId: workB.contentId, name: workB.name, kind: 'code',
        encoding: 'utf8', mediaType: workB.mediaType, value: workValueB }] }, auth);
    assert.equal(second.status, 200);
    assert.equal(second.value.revision, 2);
    assert.equal(second.value.references.length, 4);
    assert.equal(second.value.references[0].copy, materialCopy);
    assert.equal(second.value.references[2].copy, codeCopy);
    assert.equal(second.value.references[3].copy, codeB);

    assert.equal((await api('workspaces/' + activityId, { requestId: randomUUID(), baseRevision: 2, files: [] }, auth)).status, 200);
    const afterDelete = await api(draftPath, { requestId: randomUUID(), draftId, baseRevision: 2,
      question: second.value.question, references: stripped(second.value.references), bases: [] }, auth);
    assert.equal(afterDelete.status, 200);
    assert.equal(afterDelete.value.revision, 3);
    assert.deepEqual(afterDelete.value.references.map(reference => reference.copy),
      second.value.references.map(reference => reference.copy));
    assert.deepEqual((await api(`drafts/${activityId}/revisions/${first.value.revisionId}`, undefined, auth)).value, first.value);

    const orphan = { objectId: randomUUID(), contentId: randomUUID(), name: 'orphan.sv', kind: 'code',
      encoding: 'utf8', mediaType: 'text/plain', value: '// 未进入 head 的选择\nmodule orphan;\nendmodule\n' };
    const orphanCopy = 'module orphan;';
    const orphanReference = { referenceId: randomUUID(), source: { kind: 'work', objectId: orphan.objectId,
      contentId: orphan.contentId }, range: { kind: 'code', start: orphan.value.indexOf(orphanCopy),
      end: orphan.value.indexOf(orphanCopy) + orphanCopy.length }, copy: orphanCopy, sourceName: orphan.name };
    const withBasis = await api(draftPath, { requestId: randomUUID(), draftId, baseRevision: 3,
      question: afterDelete.value.question, references: stripped(afterDelete.value.references).concat(orphanReference),
      bases: [orphan] }, auth);
    assert.equal(withBasis.status, 200);
    assert.equal(withBasis.value.revision, 4);
    assert.equal(withBasis.value.references[4].copy, orphanCopy);
    assert.deepEqual((await api('workspaces/' + activityId, undefined, auth)).value.revision, 3);
    assert.equal((await api(`workspaces/${activityId}/contents/${orphan.contentId}`, undefined, auth)).value.value, orphan.value);
    assert.equal((await api(draftPath, { requestId: randomUUID(), draftId, baseRevision: 4, question: '',
      references: [{ ...orphanReference, referenceId: randomUUID(), range: { ...orphanReference.range, kind: 'text' } }],
      bases: [] }, auth)).status, 409);

    const secondActivity = await api('course-activities', { requestId: randomUUID(), releaseId }, auth);
    assert.equal(secondActivity.status, 200);
    const isolated = await api('drafts/' + secondActivity.value.activityId, undefined, auth);
    assert.equal(isolated.value.revision, 0);
    assert.equal((await api(`drafts/${secondActivity.value.activityId}/revisions/${first.value.revisionId}`, undefined, auth)).value, null);
    const foreignWork = { ...workReference, referenceId: randomUUID(), copy: codeCopy };
    assert.equal((await api('drafts/' + secondActivity.value.activityId, { requestId: randomUUID(),
      draftId: isolated.value.draftId, baseRevision: 0, question: '', references: [foreignWork], bases: [] }, auth)).status, 404);
    const privateReference = { referenceId: randomUUID(), source: { kind: 'course-material', ...courseBasis,
      materialId: fixture.ids.privateMaterialId, materialSha256: sha256(Buffer.from('# 教师私有测试\n仅教师可见。')),
      mediaType: 'text/markdown' }, range: { kind: 'text', start: 0, end: 2 }, copy: '# ', sourceName: '教师私有测试' };
    assert.equal((await api(draftPath, { requestId: randomUUID(), draftId, baseRevision: 4, question: '',
      references: [privateReference], bases: [] }, auth)).status, 404);

    await api('manage/course-access', { requestId: randomUUID(), courseId, principalId, active: false }, admin);
    assert.equal((await api(draftPath, undefined, auth)).status, 403);
    assert.equal((await api(`drafts/${activityId}/revisions/${first.value.revisionId}`, undefined, auth)).status, 403);
    assert.equal((await api(draftPath, { requestId: randomUUID(), draftId, baseRevision: 4, question: '撤权后写入。',
      references: [], bases: [] }, auth)).status, 403);
    await api('manage/course-access', { requestId: randomUUID(), courseId, principalId, active: true }, admin);
    assert.deepEqual((await api(draftPath, undefined, auth)).value, withBasis.value);

    const secondPassword = randomUUID();
    const secondMember = await api('manage/members', { requestId: randomUUID(), loginName: 'draft-other', password: secondPassword }, admin);
    await api('manage/course-access', { requestId: randomUUID(), courseId, principalId: secondMember.value.principalId, active: true }, admin);
    const secondLogin = await api('login', { loginName: 'draft-other', password: secondPassword });
    const other = { cookie: secondLogin.headers.get('set-cookie').split(';')[0] };
    assert.equal((await api(draftPath, undefined, other)).status, 404);
    assert.equal((await api(draftPath, { requestId: randomUUID(), draftId, baseRevision: 0, question: '他人草稿。',
      references: [], bases: [] }, other)).status, 404);
  });
});
