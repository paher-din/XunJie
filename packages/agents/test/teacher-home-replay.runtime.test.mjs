import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { join } from 'node:path';
import { createFileBackend, openStorage, provisionStorage } from '@xunjie/storage';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { createAgentRuntime, agentRuntimeMigrations } from '../../agent-runtime/dist/index.js';
import { createTeacherHomeAssistant } from '../dist/teacher-home-assistant/index.js';

const connection = { connectionId: randomUUID(), name: '脚本模型', routeId: randomUUID(), version: 1,
  maxOutputTokens: 4096, contextWindow: 200_000, protocol: 'chat-completions', baseUrl: 'https://example.test/v1',
  path: '/chat/completions', modelId: 'scripted', dialect: 'standard', parameterMode: 'plain', enabled: true,
  capabilities: { text: 'verified', images: 'unknown', tools: 'verified', strictSchema: 'unknown' },
  hasCredential: true, adapterState: 'ready' };

/** A scripted gateway: each dispatch takes the next queued reply, so the run needs no model. */
function scriptedGateway(replies, requests = []) {
  const queue = [...replies];
  const segments = new Map();
  const attempts = new Map();
  let sequence = 0;
  const segment = (segmentId, seq) => ({ sessionId: undefined, segmentId, formatVersion: 1, sequence: seq,
    connection, prefixDigest: '0'.repeat(64), projectionId: null, resultRef: null, pending: false, closed: false, pendingTools: [] });
  return {
    selection: { read: async () => ({ selected: true, version: 1 }),
      pin: async () => ({ choice: { connection }, source: { kind: 'personal', ownerScope: 's', feeSource: 'f' } }),
      snapshot: async () => ({ choice: { connection }, source: { kind: 'personal', ownerScope: 's', feeSource: 'f' } }),
      pinSource: async () => ({}), pinned: async () => ({}), resolveChoice: async () => ({}) },
    segments: {
      create: async (_identity, input) => { const value = segment(input.segmentId, sequence); segments.set(input.segmentId, value); return value; },
      read: async (_identity, segmentId) => segments.get(segmentId) ?? null,
      settle: async (_identity, segmentId, input) => { requests.push({ settle: input });
        const value = segments.get(segmentId);
        value.sequence = input.expectedSequence + 1; value.pendingTools = []; return value; },
      close: async (_identity, segmentId) => { const value = segments.get(segmentId); value.closed = true;
        return { ...value, boundary: { owner: { environmentId: 'e', serviceId: 's' }, segmentId, sequence: value.sequence,
          routeId: connection.routeId, resultRef: null } }; },
    },
    checks: {
      receive: async (_identity, input) => { requests.push(input);
        const value = { attemptId: input.attemptId, state: 'accepted', physicalRequestEnded: false,
        dispatched: false, cancelRequested: false, text: '', usage: { state: 'unknown' }, requestRef: randomUUID(), resultRef: null,
        reason: '', upstreamStopped: 'unknown', createdAt: new Date().toISOString(), purpose: 'learning', connection,
        limits: input.limits, input: input.input };
      attempts.set(input.attemptId, value); return value; },
      dispatch: async (_identity, attemptId) => {
        const value = attempts.get(attemptId);
        const reply = queue.shift() ?? { text: '完成', toolIntents: [] };
        Object.assign(value, { state: 'completed', physicalRequestEnded: true, dispatched: true, text: reply.text,
          toolIntents: reply.toolIntents ?? [], usage: { state: 'final', inputTokens: 10, outputTokens: 5 },
          resultRef: randomUUID(), segment: { segmentId: [...segments.keys()].at(-1), sequence: 0 } });
        const current = segments.get(value.segment.segmentId); if (current) current.sequence += 1;
        return value;
      },
      read: async (_identity, attemptId) => attempts.get(attemptId),
      progress: async () => null, summary: async () => null, requestPayload: async () => ({}),
      cancel: async (_identity, attemptId) => attempts.get(attemptId),
    },
    results: { retain: async () => null },
    images: { upload: async () => ({}), read: async () => ({}) },
  };
}

const courseId = randomUUID(), releaseId = randomUUID(), taskId = randomUUID();
const roster = ['陈一', '陈二', '陈三'].map(name => ({ principalId: randomUUID(), name }));

function port(sent) {
  return {
    courses: async () => [{ courseId, name: '操作系统', tasks: [{ taskId, title: '进程调度', summary: '实现调度器',
      releases: [{ releaseId, publishedAt: '2026-12-01T00:00:00.000Z', deadlineAt: '2026-12-20T15:59:00.000Z' }] }] }],
    review: async () => ({ students: roster, receipts: [] }),
    reviewSubmissions: async () => [],
    attachment: async () => { throw new Error('unused'); },
    inbox: async () => ({ role: 'teacher', notices: [], threads: [] }),
    markNoticesRead: async () => ({ role: 'teacher', notices: [], threads: [] }),
    openThread: async () => { throw new Error('unused'); },
    contacts: async () => roster.map(item => ({ courseId, courseName: '操作系统', personId: item.principalId, personName: item.name })),
    send: async (_identity, input) => { sent.push(input);
      return { thread: { threadId: randomUUID(), courseId: input.courseId, courseName: '操作系统', personId: input.personId,
        personName: '学生', lastAt: '2026-12-08T02:00:00.000Z', preview: input.body, unread: 0 },
      message: { messageId: randomUUID(), authorRole: 'teacher', body: input.body, createdAt: '2026-12-08T02:00:00.000Z' } }; },
  };
}

async function harness(replies, sent, requests) {
  const postgres = await nativeFixture();
  const owner = { environmentId: randomUUID(), serviceId: randomUUID() };
  const binding = await provisionStorage({ admin: postgres.admin, owner, password: randomUUID(), migrations: agentRuntimeMigrations });
  const backend = createFileBackend({ id: 'agent', root: join(postgres.root, 'res') });
  const storage = await openStorage({ binding, migrations: agentRuntimeMigrations, backend });
  const scenario = createTeacherHomeAssistant({ port: port(sent) });
  const runtime = createAgentRuntime(storage, { authorize: async () => {}, scenario, gateway: scriptedGateway(replies, requests) });
  const identity = { kind: 'school', name: '教师', environmentId: owner.environmentId, spaceId: randomUUID(), principalId: randomUUID() };
  const session = { sessionId: randomUUID(), identity, scenario: 'teacher-home-assistant', createdAt: new Date().toISOString() };
  await runtime.initialize(session);
  return { runtime, storage, identity, session,
    async close() { await runtime.close(); await storage.close(); await postgres.close(); } };
}

async function waitQuestion(runtime, identity, sessionId) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const question = (await runtime.sessionSnapshot(identity, sessionId)).questions.find(item => item.state === 'pending');
    if (question) return question;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return undefined;
}

test('教师主页回放：未交名单进确认问题，确认后逐人发信并留下可核对回执', async () => {
  const sent = [];
  const requests = [];
  const h = await harness([
    { text: '', toolIntents: [{ callId: 'c1', name: 'teacher_courses',
      arguments: { action: 'missing', course: '操作系统', releaseId } }] },
    { text: '', toolIntents: [{ callId: 'c2', name: 'inbox',
      arguments: { action: 'send', course: '操作系统', condition: 'missing', releaseId, body: '请尽快提交作业。' } }] },
    { text: '名单已确认，消息按三人逐一发出。', toolIntents: [] },
  ], sent, requests);
  try {
    await h.runtime.submit(h.identity, { requestId: randomUUID(), sessionId: h.session.sessionId,
      text: '操作系统还有谁没交作业？发个提醒。', context: {} });
    const question = await waitQuestion(h.runtime, h.identity, h.session.sessionId);
    assert.ok(question, '发送前必须留下确认问题');
    assert.equal(question.presentation.purpose, 'confirm_teacher_send');
    assert.match(question.presentation.question, /确认给以下 3 人发送/);
    assert.match(question.presentation.question, /请尽快提交作业。/);
    assert.equal(sent.length, 0, '未确认前不发信');

    await h.runtime.answerQuestion(h.identity, h.session.sessionId, { requestId: randomUUID(),
      questionId: question.questionId, expectedVersion: question.version, answer: { kind: 'choice', optionId: 'confirm' } });
    await h.runtime.drain();
    assert.equal(sent.length, 3);
    assert.deepEqual(new Set(sent.map(item => item.personId)), new Set(roster.map(item => item.principalId)));
    const snapshot = await h.runtime.sessionSnapshot(h.identity, h.session.sessionId);
    const tool = snapshot.toolCalls.find(item => item.name === 'inbox' && item.result?.data?.status);
    assert.equal(tool.result.outcome, 'success');
    assert.match(tool.result.summary, /已发 3，跳过 0，失败 0，结果待核实 0/);
    // 证据确实进入了模型可见的分段记录：未交名单在确认前回灌，逐人回执在发送后回灌，
    // 且回执之后还有一次真实派发，说明最终模型请求是从带证据的分段续接的。
    const settles = requests.filter(item => item.settle).map(item => item.settle)
    const missing = settles.findIndex(item => /未交 3 人/.test(JSON.stringify(item)) && /陈一/.test(JSON.stringify(item)))
    const receipt = settles.findIndex(item => /已发 3，跳过 0，失败 0，结果待核实 0/.test(JSON.stringify(item)))
    assert.ok(missing >= 0, '未交名单必须回灌进模型分段')
    assert.ok(receipt > missing, '逐人回执必须回灌进模型分段')
    const receiptAt = requests.findIndex(item => item.settle && /已发 3，跳过 0，失败 0，结果待核实 0/.test(JSON.stringify(item.settle)))
    const dispatches = requests.map((item, index) => item.attemptId ? index : -1).filter(index => index >= 0)
    const lastDispatch = dispatches[dispatches.length - 1]
    assert.ok(lastDispatch !== undefined && lastDispatch > receiptAt, '回执之后仍要发起真实模型请求')
  } finally { await h.close(); }
});

test('教师主页回放：取消确认时不发信，也不留下发送回执', async () => {
  const sent = [];
  const h = await harness([
    { text: '', toolIntents: [{ callId: 'c1', name: 'inbox',
      arguments: { action: 'send', course: '操作系统', all: true, body: '明天带电脑。' } }] },
    { text: '已取消，没有发出。', toolIntents: [] },
  ], sent);
  try {
    await h.runtime.submit(h.identity, { requestId: randomUUID(), sessionId: h.session.sessionId,
      text: '给全班发个提醒。', context: {} });
    const question = await waitQuestion(h.runtime, h.identity, h.session.sessionId);
    assert.ok(question);
    await h.runtime.answerQuestion(h.identity, h.session.sessionId, { requestId: randomUUID(),
      questionId: question.questionId, expectedVersion: question.version, answer: { kind: 'choice', optionId: 'cancel' } });
    await h.runtime.drain();
    assert.equal(sent.length, 0);
    const tool = (await h.runtime.sessionSnapshot(h.identity, h.session.sessionId)).toolCalls.find(item => item.name === 'inbox' && item.result?.data?.status);
    assert.match(tool.result.summary, /没有确认/);
  } finally { await h.close(); }
});
