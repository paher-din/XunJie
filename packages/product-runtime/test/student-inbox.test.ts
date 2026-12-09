import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { StorageError } from '@xunjie/storage';
import { createInboxTool } from '@xunjie/agents/student-assistant/tools/inbox-tool';
import { RuntimeConnectionError } from '@xunjie/product-runtime/connections';
import { createStudentInbox } from '@xunjie/product-runtime/student-inbox';

const at = '2026-12-07T07:00:00.000Z';

function identity() {
  return { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
}

function inbox(who = identity()) {
  const courseId = randomUUID();
  const noticeId = randomUUID();
  const threadId = randomUUID();
  const personId = randomUUID();
  const value = { role: 'student' as const, notices: [{ noticeId, kind: 'feedback' as const, title: '反馈题', courseId,
    courseName: '课程甲', taskId: randomUUID(), releaseId: randomUUID(), at, read: false,
    feedback: { text: '请修订。', state: 'feedback' as const, revisionRequested: true, revision: 1, reviewedAt: at } }],
    threads: [{ threadId, courseId, courseName: '课程甲', personId, personName: '教师甲', lastAt: at, preview: '预览', unread: 1 }] };
  return { who, courseId, noticeId, threadId, personId, value };
}

function client(options: { account?: { key: string } | null; identity?: ReturnType<typeof identity> | null;
  forward?: (route: string, body: unknown) => unknown; fail?: unknown } = {}) {
  const calls: Array<{ connectionId: string; route: string; body: unknown; expectedSubject?: string; search?: string }> = [];
  const who = options.identity === undefined ? identity() : options.identity;
  const current = options.account === undefined ? { key: `school:${randomUUID()}` } : options.account;
  const school = { async account() { return current; },
    async list() { return who && current ? [{ key: current.key, identity: who }] : []; },
    async forward(connectionId: string, route: string, body?: unknown, expectedSubject?: string, search?: string) {
      calls.push({ connectionId, route, body, expectedSubject, search });
      if (options.fail) throw options.fail;
      return options.forward ? options.forward(route, body) : undefined;
    } };
  return { calls, who, current, school };
}

function ctx() {
  const who = { kind: 'personal' as const, name: '学生', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  return { identity: who, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(), toolCallId: randomUUID(),
    signal: new AbortController().signal, inputIds: [], originInputId: null, visibleAnswerInputIds: [],
    assertActive: async () => {}, ask: async () => ({ kind: 'closed' as const }) };
}

test('未登录学校不转发', async () => {
  const { calls, school } = client({ account: null });
  assert.equal(await createStudentInbox(school)(), null);
  assert.equal(calls.length, 0);
});

test('转发走 course-inbox，带学生身份，不传教师角色', async () => {
  const sample = inbox();
  const thread = sample.value.threads[0]!;
  const { calls, who, current, school } = client({ identity: sample.who, forward: (route, body) => {
    if (route.endsWith('/contacts')) return { contacts: [{ courseId: sample.courseId, courseName: '课程甲', personId: sample.personId, personName: '教师甲' }] };
    const action = body && typeof body === 'object' && 'action' in body ? (body as { action: string }).action : '';
    if (action === 'openThread') return { thread, messages: [{ messageId: randomUUID(), authorRole: 'teacher', body: '原文', createdAt: at }] };
    if (action === 'send') return { thread: { ...thread, unread: 0, preview: '收到' },
      message: { messageId: randomUUID(), authorRole: 'student', body: '收到', createdAt: at } };
    return sample.value;
  } });
  const port = await createStudentInbox(school)();
  assert.ok(port);
  const read = await port.read();
  assert.equal(read.notices[0]?.noticeId, sample.noticeId);
  await port.markNoticesRead([sample.noticeId]);
  await port.openThread(sample.threadId);
  await port.send({ requestId: randomUUID(), courseId: sample.courseId, personId: sample.personId, body: '收到' });
  await port.contacts();
  assert.deepEqual(calls.map(call => call.route), ['course-inbox', 'course-inbox', 'course-inbox', 'course-inbox', 'course-inbox/contacts']);
  assert.equal(calls[0]?.body, undefined);
  assert.deepEqual(calls[1]?.body, { action: 'readNotices', noticeIds: [sample.noticeId] });
  assert.deepEqual(calls[2]?.body, { action: 'openThread', threadId: sample.threadId });
  assert.equal((calls[3]?.body as { action: string }).action, 'send');
  assert.equal(calls[4]?.body, undefined);
  for (const call of calls) {
    assert.equal(call.connectionId, current?.key.slice('school:'.length));
    assert.equal(call.expectedSubject, `${who?.environmentId}.${who?.spaceId}.${who?.principalId}`);
    assert.equal(call.search, undefined);
    assert.equal(JSON.stringify(call).includes('teacher'), false);
    assert.equal(JSON.stringify(call).includes('role'), false);
  }
});

test('学校连不上和契约不符都不会把连接码传出工具', async () => {
  const broken = client({ fail: new RuntimeConnectionError('timeout') });
  await assert.rejects(createStudentInbox(broken.school)().then(port => port!.read()), (error: unknown) => {
    assert.ok(error instanceof StorageError);
    assert.equal(error.code, 'unavailable');
    assert.equal(error.message.includes('Runtime connection'), false);
    assert.equal(error.message.includes('timeout'), false);
    return true;
  });
  const corrupt = client({ forward: () => ({ role: 'student' }) });
  await assert.rejects(createStudentInbox(corrupt.school)().then(port => port!.read()), (error: unknown) => {
    assert.ok(error instanceof StorageError);
    assert.equal(error.code, 'corrupt');
    assert.equal(error.message.includes('Expected'), false);
    return true;
  });
  const denied = client({ fail: new StorageError('forbidden') });
  const tool = createInboxTool(createStudentInbox(denied.school));
  const result = await tool.execute({ toolCallId: randomUUID(), nativeCallId: 'inbox', callIndex: 0, name: 'inbox',
    input: { action: 'list' }, executionMode: 'foreground' }, ctx());
  assert.equal(result.kind, 'completed');
  if (result.kind !== 'completed') return;
  assert.match(result.summary, /当前账号不能使用这所学校的收件箱/);
  assert.doesNotMatch(result.summary, /Storage operation failed|Runtime connection|forbidden|timeout/);
});
