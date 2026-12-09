import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFileBackend, openStorage, provisionStorage } from '@xunjie/storage';
import { createSpaces, createCourses, createLearningData, createTeacherWorkspace, learningMigrations, spaceCourseMigrations } from '@xunjie/learning-space';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';

function activityPackage(title) {
  const bytes = Buffer.from('<!doctype html><title>' + title + '</title>');
  return { requestId: randomUUID(), manifest: { formatVersion: 1, hostApiVersion: 1, componentId: randomUUID(), version: 1, title,
    entry: { resourceId: randomUUID(), mediaType: 'text/html', sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length },
    stateVersion: 1, stateShape: { type: 'object', properties: {} }, initialState: {}, requiredCapabilities: [] }, contentBase64: bytes.toString('base64') };
}

test('教师从设备草稿选择的组件随发布抵达学生；每个版本固定资源、顺序与呈现方式', { timeout: 90000 }, async t => {
  const pg = await nativeFixture(), stores = [], environmentId = randomUUID();
  t.after(async () => { try { for (const store of stores.reverse()) await store.close(); } finally { await pg.close(); } });
  async function open(id, migrations) {
    const binding = await provisionStorage({ admin: pg.admin, owner: { environmentId, serviceId: randomUUID() }, password: randomUUID(), migrations });
    const store = await openStorage({ binding, migrations, backend: createFileBackend({ id, root: join(pg.root, id) }) });
    stores.push(store); return store;
  }
  const school = await open('school', spaceCourseMigrations), device = await open('device', learningMigrations);
  const spaces = createSpaces(school), courses = createCourses(school, spaces), learning = createLearningData(device, spaces, courses);
  const courseId = randomUUID(), policy = { version: 1, questions: 'allowed', scope: 'course' };
  await courses.registerRelease({ formatVersion: 1, requestId: randomUUID(), course: { courseId, name: '课堂活动验收' },
    task: { taskId: randomUUID(), title: '示例', summary: '课程起点' }, release: { releaseId: randomUUID(), helpPolicy: policy,
      objectives: [], requirements: '打开材料', materials: [], starterWorks: [], capabilities: [] }, resources: [] });
  const teacher = await spaces.createMember({ requestId: randomUUID(), loginName: 'design-teacher', password: randomUUID() });
  const student = await spaces.createMember({ requestId: randomUUID(), loginName: 'design-student', password: randomUUID() });
  await spaces.setMemberPermission({ requestId: randomUUID(), principalId: teacher.principalId, permission: 'course.manage', enabled: true });
  await courses.setAccess({ requestId: randomUUID(), courseId, principalId: student.principalId, active: true });
  await courses.teacherPublications.setRoster({ requestId: randomUUID(), courseId, teacherId: teacher.principalId, studentIds: [student.principalId], active: true });
  await spaces.bindMember(student, { ...device.owner, version: 1 });
  const workspace = createTeacherWorkspace(device, { authorize: async () => {}, catalog: who => courses.listTeacherCourses(who),
    roster: (who, id) => courses.teacherPublications.roster(who, id),
    readRelease: (who, id, release) => courses.teacherPublished(who, id, async () => {}).release(release),
    delegate: (who, id, command) => courses.teacherDesign(who, id, command), verifyEvidence: async () => {} });
  const design = command => workspace.execute(teacher, courseId, command);
  const sources = [activityPackage('操作台'), activityPackage('观察记录')];
  const tools = [];
  for (const [index, bundle] of sources.entries()) {
    const receipt = await design({ action: 'storeActivityComponent', bundle });
    assert.deepEqual(await design({ action: 'storeActivityComponent', bundle }), receipt);
    tools.push({ ...receipt, key: index ? 'notes' : 'board', title: bundle.manifest.title, placement: index ? 'companion' : 'step' });
  }
  const draft = await design({ action: 'create', requestId: randomUUID(), fields: { title: '比较与记录', summary: '比较两次尝试',
    objectives: [], checklist: [], requirements: '记录一项观察', assessment: '', publicMaterials: [], helpPolicy: policy, activityTools: tools } });
  const preview = await design({ action: 'preview', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision });
  assert.deepEqual(preview.blocking, []);
  const confirm = { action: 'confirm', requestId: preview.requestId, previewId: preview.previewId };
  const release = await design(confirm);
  assert.deepEqual(await design(confirm), release);
  const activity = await learning.createCourse(student, { requestId: randomUUID(), releaseId: release.releaseId });
  assert.deepEqual(activity.course.components.map(({ key, configuration }) => [key, configuration.placement]), [['board', 'step'], ['notes', 'companion']]);
  for (const [index, tool] of tools.entries()) {
    const bytes = await courses.readComponent(student, release.releaseId, tool.key);
    assert.equal(bytes.contentBase64, sources[index].contentBase64);
    assert.equal(bytes.definition.manifest.entry.sha256, tool.sha256);
  }
  const revision = await design({ action: 'releaseDesign', taskId: release.taskId, releaseId: release.releaseId });
  assert.deepEqual(revision.selected.fields.activityTools.map(item => item.sourceReleaseId), [release.releaseId, release.releaseId]);
});
