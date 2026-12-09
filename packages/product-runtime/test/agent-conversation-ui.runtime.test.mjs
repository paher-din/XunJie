import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyAgentConversationDelta } from '@xunjie/contracts/agent-service';
import { createFileBackend, provisionStorage, openStorage } from '@xunjie/storage';
import { createAgentRuntime, agentRuntimeMigrations, validateAgentRuntime } from '@xunjie/agent-runtime';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { createAgentConversationProjection } from '../dist/agent-conversation.js';

test('v3 revision replaces the original bubble and answer, preserves its new timestamp after restart and retains original receipts', async t => {
  const pg = await nativeFixture();
  const owner = { environmentId: randomUUID(), serviceId: randomUUID() };
  const binding = await provisionStorage({ admin: pg.admin, owner, password: randomUUID(), migrations: agentRuntimeMigrations });
  const storage = await openStorage({ binding, migrations: agentRuntimeMigrations,
    backend: createFileBackend({ id: 'agent-ui', root: join(pg.root, 'agent-ui') }) });
  const segments = new Map(), attempts = new Map();
  const connection = { connectionId: randomUUID(), routeId: randomUUID(), version: 1, maxOutputTokens: 4096, contextWindow: 1000000,
    protocol: 'chat-completions', modelId: 'fixture', parameterMode: 'plain', capabilities: {}, enabled: true, hasCredential: true, adapterState: 'ready' };
  const choice = { choice: { connection }, source: { kind: 'personal', ownerScope: 'test', feeSource: 'test' } };
  const gateway = {
    selection: { read: async () => ({ selected: true, version: 1 }), snapshot: async () => choice, pin: async () => choice },
    segments: {
      create: async (_identity, input) => { const segment = { segmentId: input.segmentId, sequence: 0, closed: false, pending: false, pendingTools: [] }; segments.set(input.segmentId, segment); return segment; },
      read: async (_identity, id) => segments.get(id), close: async (_identity, id) => { segments.get(id).closed = true; return segments.get(id); },
    },
    checks: {
      receive: async (_identity, input) => { const attempt = { attemptId: input.attemptId, state: 'accepted', text: '', usage: { state: 'unknown' }, physicalRequestEnded: false, requestRef: randomUUID(), resultRef: null, segment: { segmentId: input.segmentId, sequence: 0 } }; attempts.set(input.attemptId, attempt); return attempt; },
      dispatch: async (_identity, id) => { const attempt = attempts.get(id); Object.assign(attempt, { state: 'completed', physicalRequestEnded: true, text: attempts.size === 1 ? 'old answer' : 'new answer', toolIntents: [], usage: { state: 'final', inputTokens: 10, outputTokens: 5 }, resultRef: randomUUID() }); return attempt; },
      read: async (_identity, id) => attempts.get(id), progress: async () => null, requestPayload: async () => ({}), cancel: async () => {},
    },
  };
  const scenario = { id: 'fixture', version: 1, context: async () => ({ system: 'Answer the latest question.', facts: {}, sources: [] }), tools: async () => [] };
  const options = { authorize: async () => {}, scenario, gateway };
  let runtime = createAgentRuntime(storage, options);
  t.after(async () => { await runtime.close(); await storage.close(); await pg.close(); });
  const identity = { environmentId: owner.environmentId, spaceId: randomUUID(), principalId: randomUUID(), kind: 'personal', name: 'student' };
  const sessionId = randomUUID();
  await runtime.initialize({ sessionId, identity, scenario: 'fixture', createdAt: new Date().toISOString() });
  const request = { sessionId, requestId: randomUUID(), text: 'original question', context: {} };
  const first = await runtime.submit(identity, request); await runtime.drain();
  let projection = createAgentConversationProjection(runtime);
  const before = await projection.conversation(identity, sessionId);
  assert.deepEqual(before.messages.map(item => item.text), ['original question', 'old answer']);
  const edit = { requestId: randomUUID(), expectedVersion: 1, operation: 'edit', text: 'revised question' };
  const receipt = await runtime.inputControl(identity, sessionId, first.inputId, edit);
  assert.equal(receipt.input.inputId, first.inputId); assert.notEqual(receipt.input.turnId, first.turnId);
  assert.deepEqual(await runtime.inputControl(identity, sessionId, first.inputId, edit), receipt);
  await runtime.drain();
  const result = await projection.conversation(identity, sessionId, before.lastSeq);
  assert.equal(result.reset, true);
  assert.deepEqual(result.messages.map(item => item.text), ['revised question', 'new answer']);
  assert.equal(result.messages[0].createdAt, before.messages[0].createdAt);
  assert.ok(result.messages[0].editedAt);
  assert.deepEqual(result.contextUsage, { model: { connectionId: connection.connectionId, version: 1 }, tokens: 10, lowerBound: false });
  const revisedAt = result.messages[0].editedAt;
  await runtime.close(); runtime = createAgentRuntime(storage, options);
  projection = createAgentConversationProjection(runtime);
  assert.equal((await projection.conversation(identity, sessionId)).messages[0].editedAt, revisedAt);
  assert.equal((await runtime.request(identity, sessionId, request.requestId)).input.text, request.text);
  await validateAgentRuntime(storage);
});

test('conversation projection keeps Step order and tool timestamps for one chronological execution list', async () => {
  const sessionId = randomUUID(), turnId = randomUUID(), firstStep = randomUUID(), secondStep = randomUUID();
  const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'personal', name: 'student' };
  const at = second => new Date(Date.UTC(2026, 10, 16, 0, 0, second)).toISOString();
  const turn = { turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'completed', reason: '',
    ownerInstanceId: 'fixture', createdAt: at(0), updatedAt: at(6), completedAt: at(6) };
  const step = (stepId, stepNo, createdAt) => ({ stepId, turnId, stepNo, state: 'completed', snapshot: {}, createdAt,
    updatedAt: createdAt, completedAt: createdAt });
  const call = (toolCallId, stepId, createdAt) => ({ toolCallId, stepId, callIndex: 1, nativeCallId: toolCallId, name: 'skill_load',
    input: {}, executionMode: 'foreground', state: 'closed', result: { kind: 'completed', summary: 'read', data: {} },
    taskId: null, createdAt, updatedAt: createdAt });
  const firstAttempt = randomUUID(), secondAttempt = randomUUID();
  const runtime = {
    events: async () => [
      { sessionId, seq: 1, eventId: randomUUID(), kind: 'model-progress', version: 1, createdAt: at(1),
        body: { turnId, stepId: firstStep, attemptId: firstAttempt, revision: 1, text: '', thinking: 'first thinking' } },
      { sessionId, seq: 2, eventId: randomUUID(), kind: 'model-progress', version: 1, createdAt: at(4),
        body: { turnId, stepId: secondStep, attemptId: secondAttempt, revision: 1, text: '', thinking: 'second thinking' } },
    ],
    sessionSnapshot: async () => ({ session: { sessionId, identity, scenario: 'fixture', createdAt: at(0) }, automaticWakeBlocked: null,
      turns: [turn], inputs: [], steps: [step(firstStep, 1, at(0)), step(secondStep, 2, at(3))], attempts: [],
      toolCalls: [call(randomUUID(), secondStep, at(5)), call(randomUUID(), firstStep, at(2))], questions: [], notifications: [] }),
  };
  const conversation = await createAgentConversationProjection(runtime).conversation(identity, sessionId);
  assert.deepEqual(conversation.thinking.map(item => ({ stepNo: item.stepNo, createdAt: item.createdAt })), [
    { stepNo: 1, createdAt: at(1) }, { stepNo: 2, createdAt: at(4) },
  ]);
  // 思考落到同一 Step 派发的工具调用为止，界面据此算「思考 xm xs」，不再靠相邻记录猜。
  assert.deepEqual(conversation.thinking.map(item => item.completedAt), [at(2), at(5)]);
  assert.deepEqual(conversation.tools.map(item => ({ stepNo: item.stepNo, createdAt: item.createdAt })), [
    { stepNo: 2, createdAt: at(5) }, { stepNo: 1, createdAt: at(2) },
  ]);
});

test('question answers stay in the question record and never become duplicate user bubbles', async () => {
  const sessionId = randomUUID(), turnId = randomUUID(), normalInput = randomUUID(), answerInput = randomUUID();
  const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'personal', name: 'student' };
  const at = new Date().toISOString();
  const input = (inputId, text, context) => ({ inputId, turnId, version: 1, state: 'adopted', createdAt: at,
    input: { requestId: randomUUID(), sessionId, text, context } });
  const runtime = {
    events: async () => [],
    sessionSnapshot: async () => ({ session: { sessionId, identity, scenario: 'fixture', createdAt: at }, automaticWakeBlocked: null,
      turns: [{ turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'active', reason: '',
        ownerInstanceId: 'fixture', createdAt: at, updatedAt: at, completedAt: null }],
      inputs: [input(normalInput, 'normal question', {}), input(answerInput, 'selected answer', { questionId: randomUUID(), questionVersion: 2 })],
      steps: [], attempts: [], toolCalls: [], questions: [], notifications: [] }),
  };
  const conversation = await createAgentConversationProjection(runtime).conversation(identity, sessionId);
  assert.deepEqual(conversation.messages.map(message => message.text), ['normal question']);
  assert.ok(conversation.inputs.some(item => item.inputId === answerInput), 'the durable answer input remains available to replay');
});

test('teacher plan cards and replies keep the visible request across question answers and actual steering', async () => {
  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID();
  const at = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString();
  const input = (n, text, context = {}) => ({ inputId: randomUUID(), turnId, version: 1, state: 'adopted', createdAt: at(n),
    input: { requestId: randomUUID(), sessionId, text, context } });
  const original = input(0, '做一个统计练习'), answer = input(1, '比较比例', { questionId: randomUUID() });
  const confirmation = input(3, '确认方案', { questionId: randomUUID() }), next = input(5, '另讨论一个问题');
  const reply = (seq, text) => ({ seq, kind: 'assistant', createdAt: at(seq), body: { turnId, attemptId: randomUUID(), text } });
  const projection = createAgentConversationProjection({ events: async () => [reply(4, '方案已存'), reply(6, '收到新要求')],
    sessionSnapshot: async () => ({ session: { sessionId, scenario: 'teacher-assistant' }, turns: [], attempts: [],
      inputs: [original, answer, confirmation, next], steps: [{ stepId, turnId, stepNo: 2, createdAt: at(2) }],
      toolCalls: [{ toolCallId: randomUUID(), stepId, state: 'closed', name: 'design_course_component', result: null, createdAt: at(2) }],
      questions: [], notifications: [] }) });
  const c = await projection.conversation({}, sessionId);
  assert.equal(c.tools[0].inputId, original.inputId);
  assert.deepEqual(c.messages.filter(m => m.role === 'assistant').map(m => m.inputId), [original.inputId, next.inputId]);
  assert.equal(c.inputs.length, 4);
});

test('teacher-home-assistant keeps process narration in the trace and only the final reply in the message flow', async () => {
  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID(), attemptId = randomUUID();
  const replyStep = randomUUID(), replyAttempt = randomUUID();
  const at = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString();
  const input = (n, text, context = {}) => ({ inputId: randomUUID(), turnId, version: 1, state: 'adopted', createdAt: at(n),
    input: { requestId: randomUUID(), sessionId, text, context } });
  const original = input(0, '新建观点卡组件'), answer = input(1, '确认方案', { questionId: randomUUID() });
  const events = [
    { seq: 2, kind: 'model-progress', createdAt: at(2), body: { turnId, stepId, attemptId, revision: 1, text: '已生成草稿', thinking: '先检索组件库' } },
    { seq: 4, kind: 'assistant', createdAt: at(4), body: { turnId, stepId, attemptId, text: '已生成草稿' } },
    { seq: 6, kind: 'assistant', createdAt: at(6), body: { turnId, stepId: replyStep, attemptId: replyAttempt, text: '方案已确认，草稿在这里。' } },
  ];
  const projection = createAgentConversationProjection({
    events: async () => events,
    sessionSnapshot: async () => ({
      session: { sessionId, scenario: 'teacher-home-assistant' },
      turns: [{ turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'completed', reason: '', ownerInstanceId: 'test', createdAt: at(0), updatedAt: at(7), completedAt: at(7) }],
      attempts: [],
      inputs: [original, answer],
      steps: [{ stepId, turnId, stepNo: 1, createdAt: at(2) }, { stepId: replyStep, turnId, stepNo: 2, createdAt: at(5) }],
      toolCalls: [{ toolCallId: randomUUID(), stepId, state: 'closed', name: 'design_course_component', result: null, createdAt: at(3) }],
      questions: [],
      notifications: [],
    }),
  });
  const c = await projection.conversation({}, sessionId);
  assert.equal(c.thinking[0].inputId, original.inputId);
  assert.equal(c.tools[0].inputId, original.inputId);
  assert.deepEqual(c.commentary.map(item => ({ text: item.text, stepNo: item.stepNo, inputId: item.inputId })),
    [{ text: '已生成草稿', stepNo: 1, inputId: original.inputId }]);
  const replies = c.messages.filter(m => m.role === 'assistant');
  assert.deepEqual(replies.map(m => m.text), ['方案已确认，草稿在这里。']);
  assert.equal(replies[0].inputId, original.inputId);
});

test('all four agent scenarios separate process narration from the final reply', async () => {
  const at = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString();
  for (const scenario of ['student-assistant', 'workspace-assistant', 'teacher-assistant', 'teacher-home-assistant']) {
    const sessionId = randomUUID(), turnId = randomUUID();
    const stepId = randomUUID(), attemptId = randomUUID(), replyStep = randomUUID(), replyAttempt = randomUUID();
    const projection = createAgentConversationProjection({
      events: async () => [
        { seq: 1, kind: 'assistant', createdAt: at(2), body: { turnId, stepId, attemptId, text: '我先读一下材料。' } },
        { seq: 2, kind: 'assistant', createdAt: at(4), body: { turnId, stepId: replyStep, attemptId: replyAttempt, text: '结论如下。' } },
      ],
      sessionSnapshot: async () => ({
        session: { sessionId, scenario },
        turns: [{ turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'completed', reason: '', ownerInstanceId: 'test', createdAt: at(0), updatedAt: at(5), completedAt: at(5) }],
        attempts: [], inputs: [],
        steps: [{ stepId, turnId, stepNo: 1, createdAt: at(1) }, { stepId: replyStep, turnId, stepNo: 2, createdAt: at(3) }],
        toolCalls: [{ toolCallId: randomUUID(), stepId, state: 'closed', name: 'read_course_task', result: null, createdAt: at(2) }],
        questions: [], notifications: [],
      }),
    });
    const c = await projection.conversation({}, sessionId);
    assert.deepEqual(c.commentary.map(item => item.text), ['我先读一下材料。'], scenario);
    assert.deepEqual(c.messages.filter(m => m.role === 'assistant').map(m => m.text), ['结论如下。'], scenario);
  }
});

test('applyAgentConversationDelta retracts a streamed draft when the Step turns out to be process narration', () => {  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID(), attemptId = randomUUID();
  const at = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString();
  const turn = { turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'active', reason: '', ownerInstanceId: 'test', createdAt: at(0), updatedAt: at(1), completedAt: null };
  const initial = {
    sessionId, lastSeq: 1, messages: [{ messageId: 'assistant:' + attemptId, turnId, stepId, attemptId,
      role: 'assistant', text: '我先读一下材料', createdAt: at(1), state: 'streaming' }],
    turns: [turn], inputs: [], questions: [], tools: [], workspaces: [], thinking: [],
  };
  const delta = {
    sessionId, lastSeq: 2, messages: [],
    commentary: [{ messageId: 'commentary:' + attemptId, turnId, stepId, stepNo: 1, attemptId,
      text: '我先读一下材料', createdAt: at(1) }],
    retractedMessageIds: ['assistant:' + attemptId],
    turns: [turn], inputs: [], questions: [], tools: [], workspaces: [], thinking: [],
  };
  const merged = applyAgentConversationDelta(initial, delta);
  assert.deepEqual(merged.messages, []);
  assert.deepEqual(merged.commentary.map(item => item.text), ['我先读一下材料']);
});

test('applyAgentConversationDelta retracts the process narration of a superseded retry', () => {
  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID(), oldAttempt = randomUUID();
  const at = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString();
  const turn = { turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'active', reason: '', ownerInstanceId: 'test', createdAt: at(0), updatedAt: at(1), completedAt: null };
  const initial = { sessionId, lastSeq: 1, messages: [], turns: [turn], inputs: [], questions: [], tools: [], workspaces: [], thinking: [],
    commentary: [{ messageId: 'commentary:' + oldAttempt, turnId, stepId, stepNo: 1, attemptId: oldAttempt, text: '旧尝试的旁白', createdAt: at(1) }] };
  const delta = { sessionId, lastSeq: 2, messages: [], commentary: [], retractedMessageIds: ['commentary:' + oldAttempt],
    turns: [turn], inputs: [], questions: [], tools: [], workspaces: [], thinking: [] };
  assert.deepEqual(applyAgentConversationDelta(initial, delta).commentary, []);
});

test('applyAgentConversationDelta preserves thinking start timestamp and settles completion across deltas', () => {
  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID(), attemptId = randomUUID();
  const at = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString();
  const baseTurn = { turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'active', reason: '', ownerInstanceId: 'test', createdAt: at(0), updatedAt: at(1), completedAt: null };
  const initial = {
    sessionId, lastSeq: 1, messages: [], turns: [baseTurn], inputs: [], questions: [], tools: [], workspaces: [],
    thinking: [{ messageId: 'thinking:' + attemptId, turnId, stepId, stepNo: 1, text: '正在检索', createdAt: at(1), active: true }],
  };
  const nextDelta = {
    sessionId, lastSeq: 2,
    messages: [{ messageId: 'assistant:' + attemptId, turnId, stepId, attemptId, role: 'assistant', text: '结论如下', createdAt: at(3), state: 'settled' }],
    turns: [{ ...baseTurn, state: 'completed', updatedAt: at(4), completedAt: at(4) }],
    inputs: [], questions: [], tools: [], workspaces: [], thinking: [],
  };
  const merged = applyAgentConversationDelta(initial, nextDelta);
  assert.equal(merged.thinking.length, 1);
  assert.equal(merged.thinking[0].createdAt, at(1));
  assert.equal(merged.thinking[0].active, false);
  assert.equal(merged.thinking[0].completedAt, at(3));
});
