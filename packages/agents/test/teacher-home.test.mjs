import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { StorageError } from '@xunjie/storage';
import { createTeacherHomeAssistant } from '../dist/teacher-home-assistant/index.js';
import { createInboxTool } from '../dist/student-assistant/tools/inbox-tool.js';
import { createTeacherCoursesTool } from '../dist/teacher-home-assistant/courses-tool.js';

const identity = { kind: 'school', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), name: '教师' };
const courseA = randomUUID(), courseB = randomUUID();
const taskA = randomUUID(), taskB = randomUUID();
const releaseA = randomUUID(), releaseB = randomUUID();
const student = index => ({ principalId: randomUUID(), name: `学生${index}` });

const studentsA = [student(1), student(2), student(3)];
const submissionA = randomUUID();
const attachmentA = randomUUID();
const studentsB = Array.from({ length: 12 }, (_, index) => student(index + 10));

function course(id, name, taskId, releaseId, title) {
  return { courseId: id, name, tasks: [{ taskId, title, summary: '任务说明',
    releases: [{ releaseId, publishedAt: '2026-12-01T00:00:00.000Z', deadlineAt: '2026-12-20T15:59:00.000Z' }] }] };
}
const courses = [course(courseA, '数据结构', taskA, releaseA, '链表实验'), course(courseB, '操作系统', taskB, releaseB, '进程调度')];

function receipt({ studentId, releaseId, submissionId = submissionA, late = false, feedback }) {
  return { submissionId, studentId, taskId: releaseId === releaseA ? taskA : taskB, releaseId,
    receivedAt: '2026-12-05T02:00:00.000Z', late, ...(feedback ? { feedback } : {}),
    files: [{ name: 'main.py', kind: 'text/x-python', bytes: 120 }] };
}

function portOf(overrides = {}) {
  const sent = [];
  const port = {
    courses: async () => courses,
    review: async (_identity, courseId) => courseId === courseA
      ? { students: studentsA, receipts: [receipt({ studentId: studentsA[0].principalId, releaseId: releaseA })] }
      : { students: studentsB, receipts: [] },
    reviewSubmissions: async (_identity, courseId) => courseId === courseA
      ? [{ ...receipt({ studentId: studentsA[0].principalId, releaseId: releaseA }),
        attachments: [{ objectId: attachmentA, name: 'main.py', mediaType: 'text/x-python', source: 'work' }] }]
      : [],
    attachment: async () => ({ objectId: randomUUID(), name: 'main.py', mediaType: 'text/x-python', value: 'print("hi")\n' + 'x'.repeat(9000) }),
    inbox: async () => ({ role: 'teacher', notices: [], threads: [] }),
    markNoticesRead: async () => ({ role: 'teacher', notices: [], threads: [] }),
    openThread: async () => { throw new StorageError('missing'); },
    contacts: async () => [
      ...studentsA.map(item => ({ courseId: courseA, courseName: '数据结构', personId: item.principalId, personName: item.name })),
      ...studentsB.map(item => ({ courseId: courseB, courseName: '操作系统', personId: item.principalId, personName: item.name })),
    ],
    send: async (_identity, input) => {
      sent.push(input);
      if (overrides.send) return overrides.send(input, sent);
      return { thread: { threadId: randomUUID(), courseId: input.courseId, courseName: '数据结构', personId: input.personId,
        personName: '学生', lastAt: '2026-12-05T02:00:00.000Z', preview: input.body, unread: 0 },
      message: { messageId: randomUUID(), authorRole: 'teacher', body: input.body, createdAt: '2026-12-05T02:00:00.000Z' } };
    },
  };
  return { port, sent };
}

function context(overrides = {}) {
  return { identity, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(), toolCallId: randomUUID(),
    signal: new AbortController().signal, inputIds: [], originInputId: null, visibleAnswerInputIds: [],
    assertActive: async () => {},
    ask: overrides.ask ?? (async () => { throw new Error('不该提问'); }), ...overrides };
}

const call = input => ({ input });

async function teacherInbox(port, originText = '') {
  const scene = createTeacherHomeAssistant({ port });
  const tools = await scene.tools({ identity, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(), inputIds: [],
    sessionState: {}, originInput: { inputId: randomUUID(), text: originText, context: {} } });
  return tools.find(tool => tool.definition.name === 'inbox');
}

test('教师主页场景固定职责，规则版本带新场景', async () => {
  const { port } = portOf();
  const scene = createTeacherHomeAssistant({ port });
  const first = await scene.context({ sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(), identity, inputIds: [], sessionState: {} });
  const second = await scene.context({ sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(), identity, inputIds: [], sessionState: {} });
  assert.equal(first.system, second.system);
  assert.match(first.system, /教师主页助手/);
  assert.doesNotMatch(first.system, /run_command/);
  assert.deepEqual(first.ruleVersions.find(rule => rule.kind === 'scene'),
    { kind: 'scene', id: 'teacher-home-assistant', version: 3 });
  assert.equal(first.facts.currentChinaTime.timeZone, 'Asia/Shanghai');
  const tools = await scene.tools({ identity, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(), inputIds: [], sessionState: {} });
  assert.deepEqual(tools.map(tool => tool.definition.name).sort(), ['inbox', 'teacher_courses']);
});

test('教师主页场景与课程场景共用技能工具和可用技能说明', async () => {
  const { port } = portOf();
  const scene = createTeacherHomeAssistant({ port,
    skills: [{ definition: { name: 'skill_load' }, supportsBackground: false,
      async execute() { return { kind: 'completed', outcome: 'success', summary: '', data: {} }; } }],
    contextExtension: async () => '已启用技能：教学检查' });
  const input = { identity, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(), inputIds: [], sessionState: {} };
  const context = await scene.context(input);
  assert.equal(context.facts.selectedSkills, '已启用技能：教学检查');
  const tools = await scene.tools(input);
  assert.deepEqual(tools.map(tool => tool.definition.name).sort(), ['inbox', 'skill_load', 'teacher_courses']);
});

test('同名课程先定位，未交按发布版本的应交名单与回执计算', async () => {
  const { port } = portOf();
  const duplicate = { ...courses[0], courseId: randomUUID() };
  port.courses = async () => [...courses, duplicate];
  const tool = createTeacherCoursesTool(() => port);
  const ambiguous = await tool.execute(call({ action: 'roster', course: '数据结构' }), context());
  assert.equal(ambiguous.outcome, 'error');
  assert.match(ambiguous.summary, /不止一门同名的课程/);
  port.courses = async () => courses;
  const missing = await tool.execute(call({ action: 'missing', course: '数据结构', releaseId: releaseA }), context());
  assert.match(missing.summary, /未交 2 人/);
  assert.deepEqual(missing.data.roster, 3);
  assert.deepEqual(missing.data.delivered, 1);
  assert.deepEqual(missing.data.source, { kind: 'teacher-home-course', courseId: courseA, taskId: taskA });
});

test('提交详情与附件分段读取带上固定出处和续读偏移', async () => {
  const { port } = portOf();
  const tool = createTeacherCoursesTool(() => port);
  const detail = await tool.execute(call({ action: 'submission', course: '数据结构', submissionId: randomUUID() }), context());
  assert.equal(detail.outcome, 'error', '未知提交不会凭空编造');

  const submissionId = submissionA;
  const found = await tool.execute(call({ action: 'submission', course: '数据结构', submissionId }), context());
  assert.match(found.summary, /main\.py/);
  assert.deepEqual(found.data.source, { kind: 'teacher-home-submission', courseId: courseA, taskId: taskA, submissionId });

  const objectId = found.data.files[0].objectId;
  const first = await tool.execute(call({ action: 'attachment', course: '数据结构', submissionId, objectId }), context());
  assert.equal(first.outcome, 'success');
  assert.ok(first.data.nextOffset > 0);
  const next = await tool.execute(call({ action: 'attachment', course: '数据结构', submissionId, objectId,
    offset: first.data.nextOffset }), context());
  assert.equal(next.data.offset, first.data.nextOffset);
  assert.match(next.summary, /已读完|继续读取/);
});

test('同一课程 10 人以内的普通提醒直接发送，逐人回执', async () => {
  const { port, sent } = portOf();
  const tool = await teacherInbox(port, '给学生1、学生2 发提醒：明天上课带电脑。');
  const result = await tool.execute(call({ action: 'send', course: '数据结构', people: ['学生1', '学生2'],
    body: '明天上课带电脑。' }), context());
  assert.equal(result.outcome, 'success');
  assert.equal(result.data.status, 'sent');
  assert.equal(sent.length, 2);
  assert.deepEqual(result.data.receipts.map(item => item.status), ['sent', 'sent']);
});

test('超过 10 人先展示完整名单和正文，确认只对这一次的名单发送', async () => {
  const { port, sent } = portOf();
  const tool = await teacherInbox(port);
  let asked;
  const result = await tool.execute(call({ course: '操作系统', all: true, body: '请记得提交作业。' }),
    context({ ask: async input => { asked = input; return { kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'choice', optionId: 'confirm' } }; } }));
  assert.ok(asked, '必须提问确认');
  assert.match(asked.presentation.question, /确认给以下 12 人发送/);
  assert.match(asked.presentation.question, /请记得提交作业。/);
  assert.deepEqual(asked.presentation.options.map(option => option.id), ['confirm', 'cancel']);
  assert.equal(result.data.status, 'sent');
  assert.equal(sent.length, 12);
  const ids = new Set(sent.map(item => item.requestId));
  assert.equal(ids.size, 12, '每人一条独立请求标识');
});

test('取消或文字回答不发信', async () => {
  const { port, sent } = portOf();
  const tool = await teacherInbox(port);
  const cancelled = await tool.execute(call({ course: '操作系统', all: true, body: '请记得提交作业。' }),
    context({ ask: async () => ({ kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'choice', optionId: 'cancel' } }) }));
  assert.equal(cancelled.data.status, 'cancelled');
  const text = await tool.execute(call({ course: '操作系统', all: true, body: '请记得提交作业。' }),
    context({ ask: async () => ({ kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'text', text: '改一下措辞' } }) }));
  assert.equal(text.data.status, 'cancelled');
  assert.equal(sent.length, 0);
});

test('条件展开的名单没有点名时仍先确认，点名才直发', async () => {
  const { port, sent } = portOf();
  let asked = false;
  const expanded = await (await teacherInbox(port, '给未交作业的同学发提醒：请在周五前提交。')).execute(
    call({ action: 'send', course: '数据结构', people: ['学生1', '学生2'], body: '请在周五前提交。' }),
    context({ ask: async () => { asked = true; return { kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'choice', optionId: 'cancel' } }; } }));
  assert.equal(asked, true, '用户没点名的人不能凭模型查到的名单直发');
  assert.equal(expanded.data.status, 'cancelled');
  assert.equal(sent.length, 0);

  const direct = await (await teacherInbox(port, '给学生1、学生2 发提醒：请在周五前提交。')).execute(
    call({ action: 'send', course: '数据结构', people: ['学生1', '学生2'], body: '请在周五前提交。' }), context());
  assert.equal(direct.data.status, 'sent');
  assert.equal(sent.length, 2);
});

test('文字“确认”不能替代工具确认，名单仍要展示一次', async () => {
  const { port, sent } = portOf();
  let asked = false;
  const result = await (await teacherInbox(port, '确认')).execute(
    call({ action: 'send', course: '数据结构', people: ['学生1', '学生2'], body: '请在周五前提交。' }),
    context({ ask: async () => { asked = true; return { kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'choice', optionId: 'cancel' } }; } }));
  assert.equal(asked, true, '确认只对工具展示过的名单有效');
  assert.equal(result.data.status, 'cancelled');
  assert.equal(sent.length, 0);
});

test('个人成绩与敏感评价即使人少也要确认', async () => {
  const { port } = portOf();
  const tool = await teacherInbox(port);
  let asked = false;
  const result = await tool.execute(call({ course: '数据结构', people: ['学生1'], body: '你的成绩不及格，需要重修。' }),
    context({ ask: async () => { asked = true; return { kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'choice', optionId: 'cancel' } }; } }));
  assert.equal(asked, true);
  assert.equal(result.data.status, 'cancelled');
});

test('单数 person 与复数 people 走同一确认门：未点名先确认', async () => {
  const { port, sent } = portOf();
  let asked = false;
  const result = await (await teacherInbox(port, '提醒一下没交的同学。')).execute(
    call({ action: 'send', course: '数据结构', person: '学生1', body: '请在周五前提交。' }),
    context({ ask: async () => { asked = true; return { kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'choice', optionId: 'cancel' } }; } }));
  assert.equal(asked, true, '单数收件人不能绕过确认门');
  assert.equal(result.data.status, 'cancelled');
  assert.equal(sent.length, 0);
});

test('单数 person 点名且非敏感才直发', async () => {
  const { port, sent } = portOf();
  const result = await (await teacherInbox(port, '给学生1发提醒：请在周五前提交。')).execute(
    call({ action: 'send', course: '数据结构', person: '学生1', body: '请在周五前提交。' }), context());
  assert.equal(result.data.status, 'sent');
  assert.equal(sent.length, 1);
});

test('单数 person 的敏感正文同样要确认', async () => {
  const { port, sent } = portOf();
  let asked = false;
  const result = await (await teacherInbox(port, '给学生1发一下成绩。')).execute(
    call({ action: 'send', course: '数据结构', person: '学生1', body: '你的成绩不及格，需要重修。' }),
    context({ ask: async () => { asked = true; return { kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'choice', optionId: 'cancel' } }; } }));
  assert.equal(asked, true);
  assert.equal(result.data.status, 'cancelled');
  assert.equal(sent.length, 0);
});

test('单数 threadId 未点名也要确认', async () => {
  const { port, sent } = portOf();
  const threadId = randomUUID();
  port.inbox = async () => ({ role: 'teacher', notices: [], threads: [{ threadId, courseId: courseA,
    courseName: '数据结构', personId: studentsA[0].principalId, personName: '学生1',
    lastAt: '2026-12-05T02:00:00.000Z', preview: '', unread: 0 }] });
  let asked = false;
  const result = await (await teacherInbox(port, '回复一下这条会话。')).execute(
    call({ action: 'send', threadId, body: '请在周五前提交。' }),
    context({ ask: async () => { asked = true; return { kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'choice', optionId: 'cancel' } }; } }));
  assert.equal(asked, true);
  assert.equal(result.data.status, 'cancelled');
  assert.equal(sent.length, 0);
});

test('只给 course 或空白 person 不会落到旧路径直发', async () => {
  const { port, sent } = portOf();
  port.contacts = async () => [{ courseId: courseA, courseName: '数据结构',
    personId: studentsA[0].principalId, personName: '学生1' }];
  const tool = await teacherInbox(port, '发个通知。');
  const courseOnly = await tool.execute(call({ action: 'send', course: '数据结构', body: '你的成绩不及格。' }), context());
  assert.equal(sent.length, 0, '单联系人课程只给 course 不能直发');
  assert.notEqual(courseOnly.data?.status, 'sent');
  const blankPerson = await tool.execute(call({ action: 'send', person: '   ', body: '你的成绩不及格。' }), context());
  assert.equal(sent.length, 0, '空白 person 不能当成无过滤直发');
  assert.notEqual(blankPerson.data?.status, 'sent');
});

test('点名按最长匹配：提到学生11不算点名学生1', async () => {
  const { port, sent } = portOf();
  let asked = false;
  const result = await (await teacherInbox(port, '给学生11发提醒：请在周五前提交。')).execute(
    call({ action: 'send', course: '数据结构', people: ['学生1'], body: '请在周五前提交。' }),
    context({ ask: async () => { asked = true; return { kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'choice', optionId: 'cancel' } }; } }));
  assert.equal(asked, true, '前缀重名不能把未点名的人判成已点名');
  assert.equal(result.data.status, 'cancelled');
  assert.equal(sent.length, 0);
});

test('确认后复核名单：失去资格的人跳过，不自动加入新人', async () => {
  const { port, sent } = portOf();
  let calls = 0;
  const originalContacts = port.contacts;
  port.contacts = async who => {
    calls += 1;
    const all = await originalContacts(who);
    return calls === 1 ? all : all.filter(item => item.courseId !== courseB || item.personName !== '学生11');
  };
  const tool = await teacherInbox(port);
  const result = await tool.execute(call({ course: '操作系统', all: true, body: '请记得提交作业。' }),
    context({ ask: async () => ({ kind: 'answered', questionId: randomUUID(), version: 1,
      answer: { kind: 'choice', optionId: 'confirm' } }) }));
  assert.equal(result.data.status, 'sent');
  assert.equal(sent.length, 11);
  const skipped = result.data.receipts.filter(item => item.status === 'skipped');
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].reason, /不在应交名单|失去权限/);
});

test('部分失败、停止与重试沿用原请求标识', async () => {
  const { port, sent } = portOf();
  let first = true;
  port.send = async (_identity, input) => {
    sent.push(input);
    if (first) { first = false; throw new StorageError('commit-unknown'); }
    return { thread: { threadId: randomUUID(), courseId: input.courseId, courseName: '数据结构', personId: input.personId,
      personName: '学生', lastAt: '2026-12-05T02:00:00.000Z', preview: input.body, unread: 0 },
    message: { messageId: randomUUID(), authorRole: 'teacher', body: input.body, createdAt: '2026-12-05T02:00:00.000Z' } };
  };
  const tool = await teacherInbox(port, '给学生1、学生2 发提醒：请输入学号。');
  const session = context();
  const result = await tool.execute(call({ course: '数据结构', people: ['学生1', '学生2'], body: '请输入学号。' }), session);
  assert.deepEqual(result.data.receipts.map(item => item.status), ['uncertain', 'skipped']);
  assert.match(result.data.receipts[1].reason, /待核实/);
  const again = await tool.execute(call({ course: '数据结构', people: ['学生1', '学生2'], body: '请输入学号。' }), { ...session, turnId: randomUUID() });
  assert.deepEqual(again.data.receipts.map(item => item.status), ['sent', 'sent']);
  assert.deepEqual(sent.map(item => item.personId).length, 3);
  assert.equal(sent[0].requestId, sent[1].requestId, '同一会话、同一正文与对象沿用原请求标识');
  assert.equal(sent[0].personId, sent[1].personId, '重试先补发上一批待核实的那一封');

  const stoppedController = new AbortController();
  const { port: stoppedPort, sent: stoppedSent } = portOf();
  stoppedPort.send = async (_identity, input) => {
    stoppedSent.push(input);
    stoppedController.abort();
    throw Object.assign(new Error('stopped'), { code: 'cancelled' });
  };
  const stopped = await (await teacherInbox(stoppedPort, '给学生1、学生2、学生3 发提醒：停一下。')).execute(
    call({ course: '数据结构', people: ['学生1', '学生2', '学生3'], body: '停一下。' }), context({ signal: stoppedController.signal }));
  assert.deepEqual(stopped.data.receipts.map(item => item.status), ['uncertain', 'skipped', 'skipped']);
  assert.equal(stoppedSent.length, 1);
});

test('撤权课程从后续历史移除并留下缺口说明', async () => {
  const { port } = portOf();
  const scene = createTeacherHomeAssistant({ port });
  const kept = { id: 'a', version: 1, role: 'assistant', text: '数据结构有 3 人',
    sources: [{ sourceId: 's1', label: '课程', source: { kind: 'teacher-home-course', courseId: courseA } }] };
  const revoked = { id: 'b', version: 1, role: 'assistant', text: '操作系统有 12 人',
    sources: [{ sourceId: 's2', label: '课程', source: { kind: 'teacher-home-course', courseId: courseB } }] };
  port.courses = async () => [courses[0]];
  const history = await scene.authorizeHistory({ identity, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(),
    inputIds: [], sessionState: {} }, [kept, revoked]);
  assert.deepEqual(history.map(item => item.id).slice(0, 1), ['a']);
  assert.equal(history.length, 2);
  assert.match(history[1].text, /因来源课程当前不可访问或无法核实/);
});

test('课程目录读不到时教师主页历史失败关闭', async () => {
  const { port } = portOf();
  const scene = createTeacherHomeAssistant({ port });
  const kept = { id: 'a', version: 1, role: 'assistant', text: '数据结构有 3 人',
    sources: [{ sourceId: 's1', label: '课程', source: { kind: 'teacher-home-course', courseId: courseA } }] };
  port.courses = async () => { throw new StorageError('unavailable'); };
  const history = await scene.authorizeHistory({ identity, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(),
    inputIds: [], sessionState: {} }, [kept]);
  assert.equal(history.length, 1);
  assert.match(history[0].text, /无法核实/);
});

test('教师收件箱按教师身份读、问与标已读', async () => {
  const { port } = portOf();
  const noticeId = randomUUID();
  let marked = [];
  port.inbox = async () => ({ role: 'teacher', notices: [{ noticeId, kind: 'submitted', title: '链表实验',
    courseId: courseA, courseName: '数据结构', taskId: taskA, releaseId: releaseA, submissionId: randomUUID(),
    studentId: studentsA[0].principalId, studentName: '学生1', attempt: 1, late: false,
    at: '2026-12-05T02:00:00.000Z', read: false }], threads: [] });
  port.markNoticesRead = async (_identity, ids) => { marked = ids; const current = await port.inbox();
    return { ...current, notices: current.notices.map(item => ids.includes(item.noticeId) ? { ...item, read: true } : item) }; };
  const tool = createInboxTool(async () => ({ read: () => port.inbox(), markNoticesRead: ids => port.markNoticesRead(identity, ids),
    openThread: id => port.openThread(identity, id), contacts: () => port.contacts(identity), send: input => port.send(identity, input) }), 'teacher');
  const list = await tool.execute(call({ action: 'list' }), context());
  assert.match(list.summary, /学生提交|未读通知 1/);
  assert.equal(marked.length, 0, 'list 不改已读');
  const opened = await tool.execute(call({ action: 'notice', noticeId }), context());
  assert.match(opened.summary, /已标为已读/);
  assert.deepEqual(marked, [noticeId]);
  const studentTool = createInboxTool(async () => ({ read: () => port.inbox(), markNoticesRead: ids => port.markNoticesRead(identity, ids),
    openThread: id => port.openThread(identity, id), contacts: () => port.contacts(identity), send: input => port.send(identity, input) }), 'student');
  const refused = await studentTool.execute(call({ action: 'list' }), context());
  assert.equal(refused.outcome, 'error');
});

test('教师主页助手在组件设计工作区支持插件工具、源码读取、附件校验与提问验证', async () => {
  const { port } = portOf();
  const componentId = randomUUID();
  const sha256 = 'a'.repeat(64);
  const scene = createTeacherHomeAssistant({
    port,
    readComponentCall: async () => null,
    componentLibrary: {
      list: async () => ({
        items: [{
          componentId,
          origin: 'authored',
          title: '已有观点卡',
          summary: '梳理观点',
          tags: ['写作'],
          formatVersion: 4,
          capabilityLevel: 'C1',
          status: 'draft',
          latestVersion: null,
          activeDraftId: randomUUID(),
          validationValid: true,
          errorCount: 0,
          warningCount: 0,
          usageCount: 0,
          versions: [],
          createdAt: '2026-12-09T00:00:00.000Z',
          updatedAt: '2026-12-09T00:00:00.000Z',
        }],
      }),
      read: async () => ({
        item: {
          componentId,
          origin: 'authored',
          title: '已有观点卡',
          summary: '梳理观点',
          tags: ['写作'],
          formatVersion: 4,
          capabilityLevel: 'C1',
          status: 'draft',
          latestVersion: null,
          activeDraftId: randomUUID(),
          validationValid: true,
          errorCount: 0,
          warningCount: 0,
          usageCount: 0,
          versions: [],
          createdAt: '2026-12-09T00:00:00.000Z',
          updatedAt: '2026-12-09T00:00:00.000Z',
        },
        draft: {
          draftId: randomUUID(),
          componentId,
          title: '已有观点卡',
          summary: '梳理观点',
          tags: ['写作'],
          metadata: {},
          authoredSource: { markup: '<main>原组件</main>', css: '', script: '', work: { shape: {}, initial: {} } },
          bundle: {
            formatVersion: 4,
            manifest: {
              formatVersion: 4,
              componentId,
              version: 1,
              title: '已有观点卡',
              entry: { path: 'index.html', sha256, byteLength: 10 },
              resources: [],
              requiredCapabilities: [],
              stateShape: { type: 'object', properties: {} },
              initialState: {},
            },
            contentBase64: Buffer.from('<main>原组件</main>').toString('base64'),
          },
          validation: { valid: true, capabilityLevel: 'C1', errors: [], warnings: [] },
          updatedAt: '2026-12-09T00:00:00.000Z',
        },
        latestBundle: null,
      }),
    },
  });

  const sessionId = randomUUID();
  const originInput = {
    inputId: randomUUID(),
    text: '微调组件',
    context: {
      componentWorkspace: { mode: 'edit', componentId, title: '已有观点卡', version: 1, entrySha256: sha256 },
      pluginRefs: [{ pluginId: 'teacher-component-design', version: '6.2.0' }],
    },
  };
  const ctx = await scene.context({
    sessionId,
    turnId: randomUUID(),
    stepId: randomUUID(),
    identity,
    inputIds: [originInput.inputId],
    originInput,
    sessionState: {},
  });
  assert.match(ctx.system, /教师正在课程组件设计器中/);
  assert.deepEqual(ctx.facts.componentWorkspace, originInput.context.componentWorkspace);
  assert.ok(ctx.historyScope);

  const pluginTools = await scene.pluginTools(
    { sessionId, turnId: randomUUID(), stepId: randomUUID(), identity, inputIds: [], originInput, sessionState: {} },
    new Set(['design_course_component', 'build_course_component']),
  );
  const designer = pluginTools.find(tool => tool.definition.name === 'design_course_component');
  assert.ok(designer);
  assert.ok(pluginTools.some(tool => tool.definition.name === 'build_course_component'));

  const inv = await designer.execute(call({ mode: 'inventory' }), context());
  assert.equal(inv.outcome, 'success');
  assert.match(inv.summary, /已有观点卡/);

  const src = await designer.execute(call({ mode: 'workspaceSource', section: 'markup' }), context());
  assert.equal(src.outcome, 'success');
  assert.match(src.summary, /原组件/);

  const plan = { question: '学生操作及验收条件。'.repeat(400), source: '课程组件设计',
    options: [{ id: 'confirm', label: '按此方案细化' }], allowText: true, skippable: true };
  const choice = { kind: 'choice', optionId: 'confirm' };
  await scene.validateAnswer(plan, choice);
  await assert.rejects(scene.validateAnswer(plan, { kind: 'choice', optionId: 'absent' }));
  await assert.rejects(scene.validateAnswer({ ...plan, source: '普通提问' }, choice));
  await assert.rejects(scene.validateAnswer({ ...plan, question: '字'.repeat(5000) }, choice));
});

test('教师主页助手在 continueSession 的 resumedInput 回合保留组件工作区、附件、图片和工具', async () => {
  const { port } = portOf();
  const sessionId = randomUUID();
  const imageId = randomUUID();
  const objectId = randomUUID();
  const sha256 = 'b'.repeat(64);
  const scene = createTeacherHomeAssistant({
    port,
    readComponentCall: async () => null,
    documents: attachments => [{
      definition: { name: 'doc_read', description: '读附件', inputSchema: { type: 'object', properties: {} } },
      supportsBackground: false,
      async execute() { return { kind: 'completed', outcome: 'success', summary: 'ok:' + attachments.length }; },
    }],
  });
  const resumedInput = {
    inputId: randomUUID(),
    text: '继续生成',
    context: {
      componentWorkspace: { mode: 'new' },
      pluginRefs: [{ pluginId: 'teacher-component-design', version: '6.2.0' }],
      materials: [{ kind: 'personal-material', scope: { kind: 'session', sessionId }, requestId: randomUUID(), objectId, version: 1, sha256 }],
      messageImages: [{ imageId, version: 1, sha256, name: 'sketch.png' }],
    },
  };
  const input = { sessionId, turnId: randomUUID(), stepId: randomUUID(), identity, inputIds: [], inputs: [], resumedInput, sessionState: {} };
  const ctx = await scene.context(input);
  assert.match(ctx.system, /教师正在课程组件设计器中/);
  assert.deepEqual(ctx.facts.componentWorkspace, { mode: 'new' });
  assert.equal(ctx.materials.length, 2);
  const imgs = await scene.messageImages(input);
  assert.equal(imgs?.images.length, 1);
  const tools = await scene.tools(input);
  assert.ok(tools.some(t => t.definition.name === 'doc_read'));
});
