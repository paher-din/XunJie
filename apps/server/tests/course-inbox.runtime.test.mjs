import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openProductRuntime, resolveCredential } from '@xunjie/product-runtime';

// 收件箱只在「学校连接」这条真实路径上成立：本机客户端把请求转发给学校运行时，
// 学生身份是学校空间里的 principal，教师与名单也在那边，所以这里同时起两台运行时。
const postgresBin = process.env.XUNJIE_PRODUCT_POSTGRES_BIN;
if (!postgresBin) throw new Error('Set XUNJIE_PRODUCT_POSTGRES_BIN to a complete native PostgreSQL 18.6 distribution.');

const resources = () => ({
  nodePath: process.execPath, nodeVersion: '24.21.0', postgresVersion: '18.6', postgresBin,
  webRoot: fileURLToPath(new URL('../../web/dist-runtime', import.meta.url)),
  windowsPrerequisitePath: fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)),
});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function releaseFixture({ courseId, taskId, releaseId }) {
  const student = Buffer.from('# ALU 题目\n完成 4 位加减与逻辑运算。');
  const studentMaterialId = randomUUID();
  return {
    formatVersion: 1, requestId: randomUUID(),
    course: { courseId, name: '数字逻辑与部件设计' },
    task: { taskId, title: '设计并验证 4 位 ALU', summary: '从题目到仿真验证。' },
    release: { helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
      releaseId, objectives: ['理解 4 位 ALU 的行为'], requirements: '实现四种运算并用仿真验证边界输入。',
      materials: [{ materialId: studentMaterialId, title: 'ALU 题目', path: 'materials/alu.md', mediaType: 'text/markdown',
        access: 'student', sha256: sha256(student), byteLength: student.byteLength }],
      starterWorks: [], capabilities: [] },
    resources: [{ path: 'materials/alu.md', contentBase64: student.toString('base64') }],
  };
}

test('course inbox carries publication notices and two-way course messages across the school boundary', { timeout: 240000 }, async t => {
  const hostRoot = await mkdtemp(join(tmpdir(), 'xunjie-inbox-host-'));
  const schoolRoot = await mkdtemp(join(tmpdir(), 'xunjie-inbox-school-'));
  const host = openProductRuntime({ root: hostRoot, resources: resources() });
  const school = openProductRuntime({ root: schoolRoot, resources: resources() });
  t.after(async () => { await host.stop().catch(() => {}); await school.stop().catch(() => {}); });
  await host.install({ profile: 'local' });
  await school.install({ profile: 'school' });
  const hostEndpoint = (await host.start()).endpoint;
  const schoolEndpoint = (await school.start()).endpoint;

  const hostApi = async (path, body, headers = {}, status = 200) => {
    const response = await fetch(new URL('/api/learning/' + path, hostEndpoint), {
      method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload = await response.json();
    assert.equal(response.status, status, `${path}: ${JSON.stringify(payload).slice(0, 300)}`);
    return { body: payload, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  const schoolApi = async (path, body, headers = {}, status = 200) => {
    const response = await fetch(new URL('/api/learning/' + path, schoolEndpoint), {
      method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload = await response.json();
    assert.equal(response.status, status, `${path}: ${JSON.stringify(payload).slice(0, 300)}`);
    return { body: payload, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };

  const admin = { authorization: `Bearer ${await resolveCredential(schoolRoot, 'control')}` };
  const courseId = randomUUID();
  await schoolApi('manage/course-import', releaseFixture({ courseId, taskId: randomUUID(), releaseId: randomUUID() }), admin);
  async function schoolMember(loginName) {
    const password = randomUUID();
    const { body } = await schoolApi('manage/members', { requestId: randomUUID(), loginName, password }, admin);
    const logged = await schoolApi('login', { loginName, password });
    return { principalId: body.principalId, identity: logged.body.identity, headers: { cookie: logged.cookie } };
  }
  const teacher = await schoolMember('inbox-teacher');
  await schoolApi('manage/member-permissions', { requestId: randomUUID(), principalId: teacher.principalId,
    permission: 'course.manage', enabled: true }, admin);
  const teacherHeaders = { ...teacher.headers, 'x-xj-teacher-agent': '1',
    'x-xj-expected-subject': [teacher.identity.environmentId, teacher.identity.spaceId, teacher.principalId].join('.') };

  // 学生通过真实的「客户端连接学校」流程成为学校空间里的 principal。
  const pending = (await hostApi('client/start', { requestId: randomUUID(), schoolEndpoint })).body;
  const student = await schoolMember('inbox-student');
  await schoolApi('connections/approve', { requestId: pending.requestId }, { cookie: student.headers.cookie });
  const connection = (await hostApi('client/complete', { requestId: pending.requestId })).body;
  assert.equal(connection.identity.principalId, student.principalId);
  const schoolSpace = 'school:' + connection.connectionId;
  const studentHeaders = { 'x-xj-space': schoolSpace,
    'x-xj-expected-subject': [connection.identity.environmentId, connection.identity.spaceId, student.principalId].join('.') };

  await schoolApi('manage/course-access', { requestId: randomUUID(), courseId, principalId: student.principalId, active: true }, admin);
  const roster = (studentIds, active = true) => schoolApi('manage/course-teaching-roster',
    { requestId: randomUUID(), courseId, teacherId: teacher.principalId, studentIds, active }, admin);
  await roster([student.principalId]);

  const design = async command => (await schoolApi('manage/teacher-task-design', { courseId, command }, teacher.headers)).body;
  const fields = { title: '收件箱验证任务', summary: '写一份作业。', requirements: '提交代码。', objectives: [],
    checklist: [], assessment: '', helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } };
  const draft = await design({ action: 'create', requestId: randomUUID(), fields });
  const preview = await design({ action: 'preview', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision,
    scope: 'selected', studentIds: [student.principalId] });
  assert.deepEqual(preview.blocking, []);
  const published = await design({ action: 'confirm', requestId: preview.requestId, previewId: preview.previewId });

  await t.test('a publication reaches the student once, and reading it keeps only one read mark', async () => {
    const first = (await hostApi('course-inbox', undefined, studentHeaders)).body;
    assert.equal(first.role, 'student');
    assert.equal(first.notices.length, 1);
    assert.equal(first.notices[0].kind, 'new');
    assert.equal(first.notices[0].read, false);
    assert.equal(first.notices[0].taskId, published.taskId);
    assert.equal(first.notices[0].courseName, '数字逻辑与部件设计');
    const again = (await hostApi('course-inbox', undefined, studentHeaders)).body;
    assert.deepEqual(again.notices.map(item => item.noticeId), first.notices.map(item => item.noticeId));
    const read = (await hostApi('course-inbox', { action: 'readNotices', noticeIds: [first.notices[0].noticeId] }, studentHeaders)).body;
    assert.equal(read.notices[0].read, true);
    assert.equal((await hostApi('course-inbox', undefined, studentHeaders)).body.notices[0].read, true);
  });

  let threadId;
  let submissionId;
  await t.test('a submission arrives as one teacher notice, and reading it keeps only one read mark', async () => {
    const activity = (await hostApi('course-activities', { requestId: randomUUID(),
      releaseId: published.releaseId }, studentHeaders)).body;
    const work = { objectId: randomUUID(), contentId: randomUUID(), name: 'alu.txt', kind: 'text', encoding: 'utf8',
      mediaType: 'text/plain', value: '四种运算与边界输入验证。' };
    await hostApi('workspaces/' + activity.activityId, { requestId: randomUUID(), baseRevision: 0, files: [work] }, studentHeaders);
    const submitted = (await hostApi('submissions/' + activity.activityId, { requestId: randomUUID(),
      releaseId: published.releaseId, works: [work] }, studentHeaders)).body;
    submissionId = submitted.submissionId;

    const inbox = (await schoolApi('course-inbox', undefined, teacherHeaders)).body;
    assert.equal(inbox.role, 'teacher');
    assert.deepEqual(inbox.notices.map(notice => [notice.kind, notice.read, notice.studentName, notice.taskId]),
      [['submitted', false, 'inbox-student', published.taskId]]);
    assert.equal(inbox.notices[0].noticeId, submissionId);
    assert.equal(inbox.notices[0].courseName, '数字逻辑与部件设计');
    const read = (await schoolApi('course-inbox', { action: 'readNotices', noticeIds: [submissionId] },
      teacherHeaders)).body;
    assert.equal(read.notices[0].read, true);
    assert.equal((await schoolApi('course-inbox', undefined, teacherHeaders)).body.notices[0].read, true);
  });

  await t.test('a school teacher reaches the same inbox from their own local runtime', async () => {
    const teacherHostRoot = await mkdtemp(join(tmpdir(), 'xunjie-inbox-teacher-host-'));
    const teacherHost = openProductRuntime({ root: teacherHostRoot, resources: resources() });
    try {
      await teacherHost.install({ profile: 'local' });
      const endpoint = (await teacherHost.start()).endpoint;
      const api = async (path, body, headers = {}) => {
        const response = await fetch(new URL('/api/learning/' + path, endpoint), {
          method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const payload = await response.json();
        assert.equal(response.status, 200, `${path}: ${JSON.stringify(payload).slice(0, 300)}`);
        return payload;
      };
      const pending = await api('client/start', { requestId: randomUUID(), schoolEndpoint });
      assert.ok(pending.requestId);
      await schoolApi('connections/approve', { requestId: pending.requestId }, { cookie: teacher.headers.cookie });
      const bound = await api('client/complete', { requestId: pending.requestId });
      const { clientNamespace: namespace } = await api('context');
      const relayHeaders = { 'x-xj-space': 'school:' + bound.connectionId, 'x-xj-namespace': namespace,
        'x-xj-teacher-agent': '1',
        'x-xj-expected-subject': [teacher.identity.environmentId, teacher.identity.spaceId, teacher.principalId].join('.') };
      const inbox = await api('course-inbox', undefined, relayHeaders);
      assert.equal(inbox.role, 'teacher');
      assert.deepEqual(inbox.notices.map(notice => notice.studentName), ['inbox-student']);
      const contacts = (await api('course-inbox/contacts', undefined, relayHeaders)).contacts;
      assert.deepEqual(contacts.map(item => [item.courseId, item.personId, item.personName]),
        [[courseId, student.principalId, 'inbox-student']]);
    } finally { await teacherHost.stop().catch(() => {}); }
  });

  await t.test('the student writes to the teacher and the teacher sees one unread conversation', async () => {
    const contacts = (await hostApi('course-inbox/contacts', undefined, studentHeaders)).body.contacts;
    assert.deepEqual(contacts.map(item => [item.courseId, item.personId, item.personName]),
      [[courseId, teacher.principalId, 'inbox-teacher']]);
    const requestId = randomUUID();
    const sent = (await hostApi('course-inbox', { action: 'send', requestId, courseId, personId: teacher.principalId,
      body: '老师，仿真波形应该附在哪一版作业里？' }, studentHeaders)).body;
    threadId = sent.thread.threadId;
    assert.equal(sent.thread.unread, 0);
    const replay = (await hostApi('course-inbox', { action: 'send', requestId, courseId, personId: teacher.principalId,
      body: '老师，仿真波形应该附在哪一版作业里？' }, studentHeaders)).body;
    assert.equal(replay.thread.threadId, threadId);

    const inbox = (await schoolApi('course-inbox', undefined, teacherHeaders)).body;
    assert.equal(inbox.role, 'teacher');
    assert.equal(inbox.threads.length, 1);
    assert.equal(inbox.threads[0].threadId, threadId);
    assert.equal(inbox.threads[0].unread, 1);
    assert.equal(inbox.threads[0].personName, 'inbox-student');
    assert.match(inbox.threads[0].preview, /仿真波形/);
    const opened = (await schoolApi('course-inbox', { action: 'openThread', threadId }, teacherHeaders)).body;
    assert.equal(opened.messages.length, 1);
    assert.equal(opened.messages[0].authorRole, 'student');
    assert.equal((await schoolApi('course-inbox', undefined, teacherHeaders)).body.threads[0].unread, 0);
  });

  await t.test('the teacher replies, and the student sees the reply as one unread message', async () => {
    await schoolApi('course-inbox', { action: 'send', requestId: randomUUID(), courseId, personId: student.principalId,
      body: '附在最新一次提交里，把波形一起交上来。' }, teacherHeaders);
    const studentInbox = (await hostApi('course-inbox', undefined, studentHeaders)).body;
    assert.equal(studentInbox.threads[0].unread, 1);
    const opened = (await hostApi('course-inbox', { action: 'openThread', threadId }, studentHeaders)).body;
    assert.deepEqual(opened.messages.map(message => message.authorRole), ['student', 'teacher']);
    assert.equal((await hostApi('course-inbox', undefined, studentHeaders)).body.threads[0].unread, 0);
  });

  await t.test('a student outside the roster can neither write nor keep the conversation', async () => {
    const outsider = await schoolMember('inbox-outsider');
    await schoolApi('manage/course-access', { requestId: randomUUID(), courseId, principalId: outsider.principalId, active: true }, admin);
    await schoolApi('course-inbox', { action: 'send', requestId: randomUUID(), courseId, personId: teacher.principalId,
      body: '我不在这门课里。' }, { ...outsider.headers, 'x-xj-expected-subject':
      [outsider.identity.environmentId, outsider.identity.spaceId, outsider.principalId].join('.') }, 403);
    await roster([student.principalId], false);
    assert.deepEqual((await hostApi('course-inbox', undefined, studentHeaders)).body.threads, []);
    await roster([student.principalId]);
    assert.deepEqual((await hostApi('course-inbox', undefined, studentHeaders)).body.threads, []);
  });
});
