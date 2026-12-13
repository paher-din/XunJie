import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { agentSessionCallSchema, applyAgentConversationDelta } from '@xunjie/contracts/agent-service';
import { modelProgressSchema } from '@xunjie/contracts/model-connections';
import { createFileBackend, provisionStorage, openStorage } from '@xunjie/storage';
import { createAgentRuntime, agentRuntimeMigrations, validateAgentRuntime } from '@xunjie/agent-runtime';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { createAgentConversationProjection } from '../dist/agent-conversation.js';

test('component generation progress follows the current attempt, survives an empty delta and ends before execution', async () => {
  const sessionId=randomUUID(),turnId=randomUUID(),stepId=randomUUID(),attemptId=randomUUID(),at=new Date().toISOString();
  const snapshot = {
    session:{sessionId,scenario:'teacher-home-assistant'},questions:[],notifications:[],toolCalls:[],
    turns:[{turnId,sessionId,requestId:randomUUID(),trigger:'user',originNotificationId:null,state:'active',reason:'',ownerInstanceId:'test',createdAt:at,updatedAt:at,completedAt:null}],
    steps:[{stepId,turnId,stepNo:1,state:'generating',createdAt:at}],
    inputs:[{inputId:randomUUID(),turnId,version:1,state:'adopted',createdAt:at,input:{requestId:randomUUID(),sessionId,text:'设计组件',
      context:{pluginRefs:[{pluginId:'teacher-component-design',version:'6.3.3'}]}}}],
    attempts:[{stepId,attemptId,attemptNo:1,state:'pending',createdAt:at}],
  };
  const events=[{seq:1,kind:'model-progress',createdAt:at,body:{turnId,stepId,attemptId,revision:1,text:'',
    tools:[{callId:'draft',name:'build_course_component',property:'argument-length',characters:2060}]}}];
  const api = createAgentConversationProjection({events:async (_i,_s,after)=>events.filter(e=>e.seq>after),sessionSnapshot:async()=>snapshot});
  const view=await api.conversation({},sessionId);
  assert.deepEqual(view.componentProgress.receiving,{stage:'build',characters:2060});
  assert.equal(view.messages.length,1);
  const poll=async previous=>applyAgentConversationDelta(previous,await api.conversation({},sessionId,1));
  assert.deepEqual((await poll(view)).componentProgress,view.componentProgress);
  const latest = new Date(Date.parse(at) + 24000).toISOString();
  const waiting = {...view,componentProgress:{turnId,attemptId,updatedAt:latest}};
  assert.equal((await poll(waiting)).componentProgress.updatedAt,latest);
  Object.assign(snapshot.attempts[0],{state:'failed',error:'upstream-network'});
  snapshot.attempts.push({stepId,attemptId:randomUUID(),attemptNo:2,state:'pending',createdAt:at});
  const retried=await poll(view);
  assert.equal(retried.componentProgress.retry,'network');
  assert.equal(retried.componentProgress.receiving,undefined);
  snapshot.steps[0].state='executing';
  assert.equal((await poll(retried)).componentProgress,undefined);
});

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
  const thinking = '测试内容'.repeat(16384) + '🧪末尾';
  const gateway = {
    selection: { read: async () => ({ selected: true, version: 1 }), snapshot: async () => choice, pin: async () => choice },
    segments: {
      create: async (_identity, input) => { const segment = { segmentId: input.segmentId, sequence: 0, closed: false, pending: false, pendingTools: [] }; segments.set(input.segmentId, segment); return segment; },
      read: async (_identity, id) => segments.get(id), close: async (_identity, id) => { segments.get(id).closed = true; return segments.get(id); },
    },
    checks: {
      receive: async (_identity, input) => { const attempt = { attemptId: input.attemptId, state: 'accepted', text: '', usage: { state: 'unknown' }, physicalRequestEnded: false, requestRef: randomUUID(), resultRef: null, segment: { segmentId: input.segmentId, sequence: 0 } }; attempts.set(input.attemptId, attempt); return attempt; },
      dispatch: async (_identity, id) => { const attempt = attempts.get(id); Object.assign(attempt, { state: 'completed', physicalRequestEnded: true, text: attempts.size === 1 ? 'old answer' : 'new answer', toolIntents: [], usage: { state: 'final', inputTokens: 10, outputTokens: 5 }, resultRef: randomUUID() }); return attempt; },
      read: async (_identity, id) => attempts.get(id),
      progress: async (identity, attemptId) => {
        const progress = modelProgressSchema.parse({ text: '', revision: 1, thinking });
        return agentSessionCallSchema.parse({ version: 3, operation: 'recordProgress', identity, sessionId, args: { attemptId, progress } }).args.progress;
      },
      requestPayload: async () => ({}), cancel: async () => {},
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
  // Opening a long conversation must not collect all model prompts, screenshots and
  // intermediate artifacts in a single JSON value. The full diagnostic API stays intact.
  let projection = createAgentConversationProjection({ ...runtime, async sessionSnapshot(...args) {
    const view = await runtime.sessionSnapshot(...args);
    const full = await runtime.sessionSnapshot(identity, sessionId);
    assert.ok(full.steps[0].snapshot.context);
    assert.deepEqual(view.steps, full.steps.map(step => ({ ...step, snapshot: {} })));
    const cited = await runtime.sessionSnapshot(identity, sessionId, { inlineCitationStepIds: [full.steps[0].stepId] });
    assert.deepEqual(cited.steps[0].snapshot, { context: { materials: full.steps[0].snapshot.context.materials ?? null } });
    assert.deepEqual(cited.steps.slice(1), view.steps.slice(1));
    return view;
  } });
  const before = await projection.conversation(identity, sessionId);
  assert.deepEqual(before.messages.map(item => item.text), ['original question', 'old answer']);
  assert.equal(before.thinking[0]?.text === thinking, true, 'long thinking must pass the gateway and session contracts');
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
  const reopened = await projection.conversation(identity, sessionId);
  assert.equal(reopened.messages[0].editedAt, revisedAt);
  assert.equal(reopened.thinking[0]?.text === thinking, true, 'long thinking must survive reopening the session');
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
  assert.deepEqual(conversation.thinking.map(item => item.active), [false, false]);
  assert.deepEqual(conversation.tools.map(item => ({ stepNo: item.stepNo, createdAt: item.createdAt })), [
    { stepNo: 2, createdAt: at(5) }, { stepNo: 1, createdAt: at(2) },
  ]);
});

test('a streamed draft is moved into commentary as soon as its Step has a tool', async () => {
  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID(), attemptId = randomUUID();
  const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'personal', name: 'student' };
  const at = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString();
  const runtime = {
    events: async () => [
      { sessionId, seq: 1, eventId: randomUUID(), kind: 'model-progress', version: 1, createdAt: at(1),
        body: { turnId, stepId, attemptId, revision: 1, text: '我先读一下材料。', thinking: '' } },
      { sessionId, seq: 2, eventId: randomUUID(), kind: 'assistant', version: 1, createdAt: at(2),
        body: { turnId, stepId, attemptId, revision: 1, text: '我再补充一句。', thinking: '' } },
    ],
    sessionSnapshot: async () => ({ session: { sessionId, identity, scenario: 'student-assistant', createdAt: at(0) }, automaticWakeBlocked: null,
      turns: [{ turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'active', reason: '',
        ownerInstanceId: 'fixture', createdAt: at(0), updatedAt: at(1), completedAt: null }],
      inputs: [], steps: [{ stepId, turnId, stepNo: 1, state: 'executing', snapshot: {}, createdAt: at(0), updatedAt: at(1), completedAt: null }],
      attempts: [], toolCalls: [{ toolCallId: randomUUID(), stepId, callIndex: 1, nativeCallId: randomUUID(), name: 'read_material',
        input: {}, executionMode: 'foreground', state: 'pending', result: null, taskId: null, createdAt: at(1), updatedAt: at(1) }],
      questions: [], notifications: [] }),
  };
  const conversation = await createAgentConversationProjection(runtime).conversation(identity, sessionId);
  assert.deepEqual(conversation.messages.filter(message => message.role === 'assistant'), []);
  assert.deepEqual(conversation.commentary.map(item => ({ text: item.text, sequence: item.sequence, createdAt: item.createdAt })), [
    { text: '我再补充一句。', sequence: 1, createdAt: at(1) },
  ]);
});

test('conversation projection closes a thought when the next process row begins', async () => {
  const sessionId = randomUUID(), turnId = randomUUID(), firstStep = randomUUID(), secondStep = randomUUID();
  const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'personal', name: 'student' };
  const at = second => new Date(Date.UTC(2026, 10, 16, 0, 0, second)).toISOString();
  const turn = { turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'completed', reason: '',
    ownerInstanceId: 'fixture', createdAt: at(0), updatedAt: at(6), completedAt: at(6) };
  const step = (stepId, stepNo, createdAt) => ({ stepId, turnId, stepNo, state: 'completed', snapshot: {}, createdAt,
    updatedAt: createdAt, completedAt: createdAt });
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
      toolCalls: [{ toolCallId: randomUUID(), stepId: secondStep, callIndex: 1, nativeCallId: randomUUID(), name: 'skill_load',
        input: {}, executionMode: 'foreground', state: 'closed', result: { kind: 'completed', summary: 'read', data: {} },
        taskId: null, createdAt: at(5), updatedAt: at(5) }], questions: [], notifications: [] }),
  };
  const conversation = await createAgentConversationProjection(runtime).conversation(identity, sessionId);
  const first = conversation.thinking.find(item => item.stepNo === 1);
  assert.equal(first.completedAt, at(4));
  assert.equal(first.active, false);
});

test('a wall clock from an earlier process row never closes a later live thought', async () => {
  const sessionId = randomUUID(), turnId = randomUUID(), priorStep = randomUUID(), liveStep = randomUUID(), priorToolId = randomUUID();
  const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'personal', name: 'student' };
  const at = second => new Date(Date.UTC(2026, 10, 16, 0, 0, second)).toISOString();
  const step = (stepId, stepNo, createdAt) => ({ stepId, turnId, stepNo, state: 'executing', snapshot: {}, createdAt,
    updatedAt: createdAt, completedAt: null });
  const runtime = {
    events: async () => [
      { sessionId, seq: 1, eventId: randomUUID(), kind: 'tool-prepared', version: 1, createdAt: at(2),
        body: { turnId, stepId: priorStep, toolCallId: priorToolId, callId: 'call-prior' } },
      { sessionId, seq: 2, eventId: randomUUID(), kind: 'assistant', version: 1, createdAt: at(9),
        body: { turnId, stepId: priorStep, attemptId: randomUUID(), text: '上一步的过程说明' } },
      { sessionId, seq: 3, eventId: randomUUID(), kind: 'model-progress', version: 1, createdAt: at(1),
        body: { turnId, stepId: liveStep, attemptId: randomUUID(), revision: 1, text: '', thinking: '这一段仍在输出' } },
    ],
    sessionSnapshot: async () => ({ session: { sessionId, identity, scenario: 'student-assistant', createdAt: at(0) },
      automaticWakeBlocked: null,
      turns: [{ turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'active',
        reason: '', ownerInstanceId: 'fixture', createdAt: at(0), updatedAt: at(9), completedAt: null }],
      inputs: [], steps: [step(priorStep, 1, at(0)), step(liveStep, 2, at(1))],
      attempts: [], questions: [], notifications: [],
      toolCalls: [{ toolCallId: priorToolId, stepId: priorStep, callIndex: 1, nativeCallId: 'call-prior', name: 'skill_load',
        input: {}, executionMode: 'foreground', state: 'closed', result: { kind: 'completed', summary: 'read', data: {} },
        taskId: null, createdAt: at(2), updatedAt: at(2) }] }),
  };
  const conversation = await createAgentConversationProjection(runtime).conversation(identity, sessionId);
  const live = conversation.thinking.find(item => item.stepNo === 2);
  assert.equal(live.active, true);
  assert.equal(live.completedAt, undefined);
});

test('conversation projection keeps event sequence when timestamps are skewed across a question answer', async () => {
  const sessionId = randomUUID(), turnId = randomUUID(), firstStep = randomUUID(), secondStep = randomUUID();
  const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'personal', name: 'student' };
  const at = second => new Date(Date.UTC(2026, 10, 16, 0, 0, second)).toISOString();
  const step = (stepId, stepNo, createdAt) => ({ stepId, turnId, stepNo, state: 'completed', snapshot: {}, createdAt,
    updatedAt: createdAt, completedAt: createdAt });
  const runtime = {
    events: async () => [
      { sessionId, seq: 1, eventId: randomUUID(), kind: 'assistant', version: 1, createdAt: at(9),
        body: { turnId, stepId: firstStep, attemptId: randomUUID(), text: '先输出的内容' } },
      { sessionId, seq: 2, eventId: randomUUID(), kind: 'assistant', version: 1, createdAt: at(1),
        body: { turnId, stepId: secondStep, attemptId: randomUUID(), text: '提问回答后的内容' } },
    ],
    sessionSnapshot: async () => ({ session: { sessionId, identity, scenario: 'student-assistant', createdAt: at(0) },
      automaticWakeBlocked: null,
      turns: [{ turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'completed',
        reason: '', ownerInstanceId: 'fixture', createdAt: at(0), updatedAt: at(9), completedAt: at(9) }],
      inputs: [], steps: [step(firstStep, 1, at(0)), step(secondStep, 2, at(0))], attempts: [], toolCalls: [],
      questions: [], notifications: [] }),
  };
  const conversation = await createAgentConversationProjection(runtime).conversation(identity, sessionId);
  assert.deepEqual(conversation.messages.map(message => message.text), ['先输出的内容', '提问回答后的内容']);
  assert.deepEqual(conversation.messages.map(message => message.sequence), [1, 2]);
});

test('applyAgentConversationDelta keeps event sequence when a poll carries an update without its first event', () => {
  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID(), attemptId = randomUUID();
  const at = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString();
  const turn = { turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'active', reason: '', ownerInstanceId: 'test', createdAt: at(0), updatedAt: at(1), completedAt: null };
  const initial = {
    sessionId, lastSeq: 5,
    messages: [{ messageId: 'assistant:' + attemptId, turnId, stepId, attemptId, role: 'assistant', text: '先输出的内容',
      createdAt: at(1), sequence: 5, state: 'streaming' }],
    commentary: [{ messageId: 'commentary:' + attemptId, turnId, stepId, stepNo: 1, attemptId, text: '过程发言',
      createdAt: at(1), sequence: 5 }],
    turns: [turn], inputs: [], questions: [], tools: [], workspaces: [], thinking: [],
  };
  const delta = {
    sessionId, lastSeq: 9,
    messages: [
      { messageId: 'assistant:' + attemptId, turnId, stepId, attemptId, role: 'assistant', text: '先输出的内容，后续更新',
        createdAt: at(9), sequence: 9, state: 'settled' },
      { messageId: 'assistant:later', turnId, stepId, attemptId: randomUUID(), role: 'assistant', text: '提问回答后的内容',
        createdAt: at(0), sequence: 8, state: 'settled' },
    ],
    commentary: [{ messageId: 'commentary:' + attemptId, turnId, stepId, stepNo: 1, attemptId, text: '过程发言，后续更新',
      createdAt: at(9), sequence: 9 }],
    turns: [turn], inputs: [], questions: [], tools: [], workspaces: [], thinking: [],
  };
  const merged = applyAgentConversationDelta(initial, delta);
  assert.deepEqual(merged.messages.map(item => item.text), ['先输出的内容，后续更新', '提问回答后的内容']);
  assert.equal(merged.messages[0].sequence, 5);
  assert.equal(merged.commentary[0].createdAt, at(1));
  assert.equal(merged.commentary[0].sequence, 5);
});

test('applyAgentConversationDelta uses sequence when a later wall clock belongs to an earlier process row', () => {
  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID(), attemptId = randomUUID();
  const at = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString();
  const turn = { turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'active', reason: '',
    ownerInstanceId: 'test', createdAt: at(0), updatedAt: at(9), completedAt: null };
  const initial = {
    sessionId, lastSeq: 10,
    messages: [], commentary: [{ messageId: 'commentary:prior', turnId, stepId, stepNo: 1, attemptId, text: '上一步的过程说明',
      createdAt: at(9), sequence: 1 }],
    turns: [turn], inputs: [], questions: [], tools: [], workspaces: [],
    thinking: [{ messageId: 'thinking:live', turnId, stepId, stepNo: 2, text: '这一段仍在输出',
      createdAt: at(1), sequence: 10, active: true }],
  };
  const delta = { sessionId, lastSeq: 11, messages: [], commentary: [], turns: [turn], inputs: [], questions: [], tools: [], workspaces: [], thinking: [] };
  const merged = applyAgentConversationDelta(initial, delta);
  assert.equal(merged.thinking[0].active, true);
  assert.equal(merged.thinking[0].completedAt, undefined);
});

test('applyAgentConversationDelta lets a newer active update reopen a previously closed thought', () => {
  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID();
  const at = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString();
  const turn = { turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'active', reason: '',
    ownerInstanceId: 'test', createdAt: at(0), updatedAt: at(9), completedAt: null };
  const initial = {
    sessionId, lastSeq: 10, messages: [], commentary: [], turns: [turn], inputs: [], questions: [], tools: [], workspaces: [],
    thinking: [{ messageId: 'thinking:live', turnId, stepId, stepNo: 1, text: '前半段', createdAt: at(1), sequence: 10,
      completedAt: at(2), active: false }],
  };
  const delta = {
    sessionId, lastSeq: 12, messages: [], commentary: [], turns: [turn], inputs: [], questions: [], tools: [], workspaces: [],
    thinking: [{ messageId: 'thinking:live', turnId, stepId, stepNo: 1, text: '前半段后半段', createdAt: at(3), sequence: 10,
      active: true }],
  };
  const merged = applyAgentConversationDelta(initial, delta);
  assert.equal(merged.thinking[0].active, true);
  assert.equal(merged.thinking[0].completedAt, undefined);
  assert.equal(merged.thinking[0].text, '前半段后半段');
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
