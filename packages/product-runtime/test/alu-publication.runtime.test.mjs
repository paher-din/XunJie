import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFileBackend, openStorage, provisionStorage, StorageError } from '@xunjie/storage';
import { createSpaces, createCourses, createLearningData, learningMigrations, spaceCourseMigrations } from '@xunjie/learning-space';
import { aluPackage, aluCoursePackage } from '../../../components/alu-experiment/package.mjs';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';

test('ALU 发布 306 可在已有 v4 的环境导入，旧活动仍绑定原发布', { timeout: 60_000 }, async t => {
  const pg = await nativeFixture(), storages = [], environmentId = randomUUID();
  t.after(async () => {
    for (const storage of storages.reverse()) await storage.close();
    await pg.close();
  });
  async function open(name, migrations) {
    const owner = { environmentId, serviceId: randomUUID() };
    const binding = await provisionStorage({ admin: pg.admin, owner, password: randomUUID(), migrations });
    const storage = await openStorage({ binding, migrations, backend: createFileBackend({ id: name, root: join(pg.root, name) }) });
    storages.push(storage);
    return storage;
  }
  const space = await open('space', spaceCourseMigrations), data = await open('data', learningMigrations);
  const spaces = createSpaces(space), courses = createCourses(space, spaces);
  const student = await spaces.createMember({ requestId: randomUUID(), loginName: 'alu-publication', password: randomUUID() });
  await spaces.bindMember(student, { ...data.owner, version: 1 });
  const learning = createLearningData(data, spaces, courses);
  const component = await aluPackage(), publication = await aluCoursePackage();
  const definition = await courses.components.register(component);
  assert.equal(definition.digest, '6f9c2da7c7deffa13904692866a23f071948b8d900533ccfa6a9fdbfb102169e');
  publication.release.components[0].definition = definition;
  const old = structuredClone(publication);
  old.requestId = '19200000-0000-4000-8000-000000000204';
  old.release.releaseId = '19200000-0000-4000-8000-000000000205';
  old.release.helpPolicy = { version: 1, questions: 'allowed', scope: 'course',
    note: '只解释，不修改学生 SystemVerilog，不自写测试代码，不应用补丁或提供整份可提交答案。Agent 验证与学生预测分开保留，不据验证推断掌握或教师接收。' };
  await courses.registerRelease(old);
  await courses.setAccess({ requestId: randomUUID(), courseId: old.course.courseId, principalId: student.principalId, active: true });
  const start = releaseId => learning.createCourse(student, { requestId: randomUUID(), releaseId });
  const oldActivity = await start(old.release.releaseId);
  assert.deepEqual(await courses.components.register(component), definition);
  await courses.registerRelease(publication);
  const studentCatalog = await courses.listCourses(student);
  assert.notEqual(publication.task.summary, publication.release.taskContent);
  assert.equal(studentCatalog.courses[0].tasks[0].summary, publication.release.taskContent);
  const newActivity = await start(publication.release.releaseId);
  const reopened = await learning.open(student, oldActivity.activityId);
  assert.equal(reopened.course.releaseId, old.release.releaseId);
  assert.equal(reopened.course.helpPolicy.predictionGate, undefined);
  assert.equal(newActivity.course.helpPolicy.predictionGate.hideResultsBeforePrediction, true);
  for (const activity of [reopened, newActivity])
    assert.equal((await courses.readComponent(student, activity.course.releaseId, 'alu')).definition.digest, definition.digest);

  const teacher = await spaces.createMember({ requestId: randomUUID(), loginName: 'alu-publication-teacher', password: randomUUID() });
  let allowed = true;
  const authorize = async () => { if (!allowed) throw new StorageError('forbidden'); };
  const published = courses.teacherPublished(teacher, publication.course.courseId, authorize);
  assert.deepEqual((await published.find(publication.task.title)).map(task => task.releaseId), [publication.release.releaseId]);
  await assert.rejects(courses.readRelease(teacher, publication.release.releaseId), { code: 'forbidden' });
  const teacherRelease = await published.release(publication.release.releaseId);
  assert.equal(teacherRelease.releaseId, publication.release.releaseId);
  const entry = teacherRelease.materials[0];
  assert.equal((await published.material(teacherRelease.releaseId, entry.materialId)).sha256, entry.sha256);
  const wrongCourse = courses.teacherPublished(teacher, randomUUID(), authorize);
  await assert.rejects(wrongCourse.release(teacherRelease.releaseId), { code: 'forbidden' });
  assert.equal((await published.list(0, 2)).length, 1);
  assert.deepEqual((await published.find('设计并验证４位ＡＬＵ')).map(task => task.releaseId), [publication.release.releaseId]);
  await assert.rejects(courses.teacherDesign(teacher, publication.course.courseId, { action: 'list' }), { code: 'forbidden' });
  await spaces.setMemberPermission({ requestId: randomUUID(), principalId: teacher.principalId, permission: 'course.manage', enabled: true });
  const design = command => courses.teacherDesign(teacher, publication.course.courseId, command);
  const draft = await design({ action: 'create', requestId: randomUUID(), fields: {
    title: '教师备课 ALU', summary: '比较进位结果', objectives: ['解释进位'], requirements: '先预测，再验证。', assessment: '',
    helpPolicy: publication.release.helpPolicy, publicMaterials: [{ title: '预测讲义', text: '记录输入和进位。' }],
    componentSource: { taskId: publication.task.taskId, releaseId: publication.release.releaseId },
  } });
  const fileBytes = Buffer.from('%PDF-1.4\n%%EOF\n');
  const upload = { action: 'uploadMaterial', draftId: draft.draftId, requestId: randomUUID(), title: '课件.pdf',
    contentBase64: fileBytes.toString('base64') };
  const file = await design(upload);
  assert.deepEqual(await design(upload), file);
  const officeBytes = Buffer.from('504b0304000000', 'hex');
  const officeFiles = await Promise.all(['讲义.docx', '课件.pptx'].map(title => design({
    ...upload, requestId: randomUUID(), title, contentBase64: officeBytes.toString('base64'),
  })));
  const saved = await design({ action: 'save', draftId: draft.draftId, revision: draft.revision, requestId: randomUUID(),
    fields: { ...draft.fields, publicMaterials: [...draft.fields.publicMaterials, file, ...officeFiles] } });
  const ref = { draftId: draft.draftId, revision: saved.revision };
  const unverified = { action: 'propose', ...ref, requestId: randomUUID(), proposal: {
    patch: { assessment: '应由附件佐证。' }, rationale: '备课建议', pending: [],
    evidence: [{ kind: 'attachment', attachment: { kind: 'personal-material', scope: { kind: 'session', sessionId: randomUUID() },
      objectId: randomUUID(), requestId: randomUUID(), version: 1, sha256: 'a'.repeat(64) } }],
  } };
  await assert.rejects(design(unverified), { code: 'forbidden' });
  await assert.rejects(courses.teacherDesign(teacher, publication.course.courseId, unverified, async () => {
    throw new StorageError('missing');
  }), { code: 'missing' });
  const proposal = await design({ action: 'propose', ...ref, requestId: randomUUID(), proposal: {
    patch: { assessment: '对照预测与运行结果解释进位。' }, rationale: '补充评价依据', evidence: [], pending: [],
  } });
  const outdated = await design({ action: 'preview', ...ref, requestId: randomUUID() });
  const newDraft = await design({ action: 'adopt', ...ref, requestId: randomUUID(), proposalId: proposal.proposalId, fields: ['assessment'] });
  await assert.rejects(design({ action: 'confirm', requestId: outdated.requestId, previewId: outdated.previewId }), { code: 'conflict' });
  const preview = await design({ action: 'preview', draftId: draft.draftId, revision: newDraft.revision, requestId: randomUUID() });
  assert.deepEqual(preview.blocking, []);
  assert.ok(preview.visibleMaterialTitles.includes('预测讲义'));
  assert.ok(preview.visibleMaterialTitles.includes(file.title));
  const confirm = { action: 'confirm', requestId: preview.requestId, previewId: preview.previewId };
  const result = await design(confirm);
  assert.deepEqual(await design(confirm), result);
  assert.deepEqual(await design({ action: 'result', requestId: preview.requestId }), result);
  assert.deepEqual(await design({ action: 'list' }), []);
  assert.equal((await design({ action: 'read', draftId: draft.draftId })).revision, newDraft.revision);
  await assert.rejects(design({ action: 'save', requestId: randomUUID(), draftId: draft.draftId,
    revision: newDraft.revision, fields: newDraft.fields }), { code: 'conflict' });
  await assert.rejects(design({ ...upload, requestId: randomUUID() }), { code: 'conflict' });
  assert.deepEqual(await design(upload), file);
  const studentActivity = await start(result.releaseId);
  assert.match(studentActivity.course.requirements, /对照预测与运行结果解释进位/);
  assert.ok(studentActivity.course.materials.some(item => item.title === '预测讲义'));
  const publishedFile = studentActivity.course.materials.find(item => item.title === file.title);
  assert.equal(publishedFile.mediaType, 'application/pdf');
  assert.deepEqual(Buffer.from((await courses.readMaterial(student, result.releaseId, publishedFile.materialId)).contentBase64, 'base64'), fileBytes);
  for (const source of officeFiles) {
    const published = studentActivity.course.materials.find(item => item.title === source.title);
    assert.equal(published.mediaType, source.mediaType);
    assert.deepEqual(Buffer.from((await courses.readMaterial(student, result.releaseId, published.materialId)).contentBase64, 'base64'), officeBytes);
  }
  assert.equal((await courses.readComponent(student, result.releaseId, 'alu')).definition.digest, definition.digest);
  allowed = false;
  await assert.rejects(published.material(teacherRelease.releaseId, entry.materialId), { code: 'forbidden' });
});
