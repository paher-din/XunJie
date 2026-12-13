import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { portableHistory, toolFeedback } from '../dist/history.js';
import { createModelAdapter } from '../dist/model.js';
import { StorageError } from '@xunjie/storage';

async function generateWithReplies(reply, steps = [{}], payload = () => ({}), options = {}) {
  const identity = { kind: 'personal', name: 'test', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const segment = { segmentId: randomUUID(), sequence: 0, closed: false };
  const connection = { connectionId: randomUUID(), version: 1, routeId: randomUUID(), modelId: 'test',
    contextWindow: 100000, maxOutputTokens: 100, enabled: true, hasCredential: true, adapterState: 'ready' };
  let state = {}, attempts = [];
  const texts = [], images = [], portable = [], cancelled = [], dispatched = [];
  const store = {
    turnRuntime: async () => ({ model: { connection, selectionVersion: 1, pinId: randomUUID() } }),
    sessionState: async () => state, setSessionState: async (_, next) => { state = next; },
    budgetOf: async () => ({ budget: {}, usage: { inputTokens: 0, outputTokens: 0 } }),
    attemptsOf: async () => attempts, saveAttempt: async (_, attempt) => attempts.push(attempt),
    finishAttempt: async () => {}, recordRequestCapacity: async () => {},
  };
  const gateway = {
    segments: { create: async (_, request) => { portable.push(request.portable); segment.sequence = 0; return segment; }, read: async () => segment, close: async () => {} },
    checks: { receive: async (_, request) => {
      texts.push(request.input.text);
      images.push(request.input.images);
      const response = reply(texts.length);
      if (response.state === 'completed') segment.sequence++;
      return { physicalRequestEnded: true, resultRef: randomUUID(), usage: { state: 'final' }, toolIntents: [],
        ...response };
    }, requestPayload: async () => payload(texts.length), cancel: async (_, id) => { cancelled.push(id); },
    dispatch: async (_, id) => {
      dispatched.push(id);
      segment.sequence++;
      return { state: 'completed', text: 'ok', physicalRequestEnded: true, resultRef: randomUUID(), usage: { state: 'final' }, toolIntents: [] };
    } },
  };
  const adapter = createModelAdapter(gateway, store, {retryBackoffMs:[0, 0], ...options});
  const sessionId = randomUUID(), turnId = randomUUID();
  let result;
  for (const step of steps) {
    result = await adapter.generate({ identity, sessionId, turnId, stepId: randomUUID(), system: '', history: [], text: '继续',
      tools: [], images: [], toolResults: [], signal: new AbortController().signal, ...step });
  }
  return {result, texts, images, portable, cancelled, dispatched};
}

test('oversize native continuation is cancelled before dispatch and rebuilt once with authorized text and frames', async () => {
  const frame = { imageId: randomUUID(), version: 1 }, material = { imageId: randomUUID(), version: 1 };
  const history = [{ id: randomUUID(), version: 1, role: 'user', text: '已确认的设计', images: [frame] }];
  const measured = [];
  const result = await generateWithReplies(n => n === 1 ? { state: 'completed', text: 'ok' } : { state: 'accepted' },
    [{}, { history, images: [material], rebuildText: '当前材料' }], n => {
      measured.push(n);
      return { text: n === 2 ? 'x'.repeat(1_052_042) : '当前材料' };
    });
  assert.deepEqual(measured, [2, 3]);
  assert.equal(result.cancelled.length, 1);
  assert.equal(result.dispatched.length, 1);
  assert.notEqual(result.dispatched[0], result.cancelled[0]);
  assert.equal(result.portable.length, 2);
  assert.equal(result.portable.at(-1)[0].text, '已确认的设计');
  assert.deepEqual(result.texts, ['继续', '继续', '当前材料']);
  assert.deepEqual(result.images.at(-1), [material, frame]);
  let attempts = 0;
  await assert.rejects(generateWithReplies(n => {
    attempts++;
    return n === 1 ? { state: 'completed', text: 'ok' } : { state: 'accepted' };
  }, [{}, { history }], () => ({ text: 'x'.repeat(1_052_042) })), { code: 'context-capacity-preflight' });
  assert.equal(attempts, 3, 'a rebuild that is still too large never loops');
});

test('rebuilding keeps all text, teacher images, the newest preview and unrelated frames', async () => {
  const frame = () => ({ imageId: randomUUID(), version: 1 });
  const material = frame(), other = frame(), latest = [frame(), frame()];
  const history = [ [material], [frame(), frame()], [other], latest ].map((images, i) => ({
    id: randomUUID(), version: 1, text: '第' + i + '步', role: 'user', images,
    ...(i ? { kind: 'tool-result', toolName: 'build_course_component', toolOutcome: 'success' } : { kind: 'message' }),
  }));
  const { images, portable } = await generateWithReplies(() => ({ state:'completed', text:'ok' }), [{ history }], undefined,
    { supersededToolImages: async (_, entries) => {
      assert.deepEqual(entries, history.slice(1));
      return new Set([history[0].id, history[1].id]);
    } });
  assert.deepEqual(images[0], [material, other, ...latest]);
  assert.deepEqual(portable[0].map(p => p.text), history.map(p => p.text));
  assert.equal(history[1].images.length, 2);
});

test('a long native segment keeps its screenshot once and restores it when rebuilt', async () => {
  const screenshot = { imageId: randomUUID(), version: 1 }, newImage = { imageId: randomUUID(), version: 1 };
  const history = [{ id: randomUUID(), version: 1, role: 'user', text: '实屏审查', images: [screenshot] }];
  const steps = Array.from({ length: 10 }, () => ({ history }));
  steps.push({ history, images: [newImage] }, { history, images: [screenshot], system: '新边界' });
  const { images } = await generateWithReplies(() => ({ state: 'completed', text: 'ok' }), steps);
  assert.deepEqual(images, [[screenshot], ...Array.from({ length: 9 }, () => []), [newImage], [screenshot]]);
});

test('a native segment with legacy duplicate screenshots recovers once without dropping the current image', async () => {
  const screenshot = { imageId: randomUUID(), version: 1 }, next = { imageId: randomUUID(), version: 1 };
  const history = [{ id: randomUUID(), version: 1, role: 'user', text: '审查历史', images: [screenshot] }];
  const { images } = await generateWithReplies(n => {
    if (n === 2) throw new StorageError('image-continuation-capacity');
    return { state: 'completed', text: 'ok' };
  }, [{ history }, { history, images: [next] }]);
  assert.deepEqual(images, [[screenshot], [next], [next, screenshot]]);
});

test('a learning request carries all twelve distinct images', async () => {
  const batch = Array.from({ length: 12 }, () => ({ imageId: randomUUID(), version: 1 }));
  const { images } = await generateWithReplies(() => ({ state: 'completed', text: 'ok' }), [{ images: batch }]);
  assert.deepEqual(images, [batch]);
});

test('a rejected call feeds its field error to the next model attempt on the same step', async () => {
  const issue = 'read_marker /nonce must be string';
  const {result, texts} = await generateWithReplies(n => n === 1
    ? {state:'failed', reason:'invalid-native-result', toolArgumentFeedback:issue} : {state:'completed', text:'ok'});
  assert.equal(result.text, 'ok');
  assert.equal(texts.length, 2);
  assert.equal(texts[0], '继续');
  assert.ok(texts[1].includes(issue));
});

test('two rejected tool calls can still be corrected before the step gives up', async () => {
  const issue = '参数 mode 必须是 inventory、ask、confirm 或 detail。';
  const invalid = { state: 'failed', reason: 'invalid-native-result', toolArgumentFeedback: issue };
  const { result, texts } = await generateWithReplies(n => n <= 2 ? invalid : { state: 'completed', text: 'ok' });
  assert.equal(result.text, 'ok');
  assert.equal(texts.length, 3);
  assert.ok(texts[1].includes(issue));
  assert.ok(texts[2].includes(issue));
});

test('a malformed call that exhausts the correction allowance reports tool-arguments-invalid', async () => {
  const invalid = { state: 'failed', reason: 'invalid-native-result', toolArgumentFeedback: '参数不正确' };
  let calls = 0;
  await assert.rejects(generateWithReplies(() => { calls += 1; return invalid; }), { code: 'tool-arguments-invalid' });
  assert.equal(calls, 3);
});

test('a reply that spent the whole output ceiling on thinking retries with a direct-answer nudge', async () => {
  const reasoned = { state: 'incomplete', reason: 'length', text: '', usage: { state: 'final', outputTokens: 65536, reasoningTokens: 65025 } };
  const { result, texts } = await generateWithReplies(n => n === 1 ? reasoned : { state: 'completed', text: 'ok' });
  assert.equal(result.text, 'ok');
  assert.equal(texts.length, 2);
  assert.ok(texts[1].includes('全部输出额度用在了思考上'));
});

test('an output-limited tool call follows the segmented recovery rather than the reasoning nudge', async () => {
  const feedback = '先用 mode=part 分段，再用 mode=assemble。';
  const truncated = { state: 'incomplete', reason: 'length', text: '', toolIntents: [], toolArgumentFeedback: feedback };
  const { result, texts } = await generateWithReplies(n => n === 1 ? truncated : { state: 'completed', text: 'ok' });
  assert.equal(result.text, 'ok');
  assert.equal(texts.length, 2);
  assert.ok(texts[1].includes(feedback));
  assert.doesNotMatch(texts[1], /全部输出额度用在了思考上/);
});

test('a reply that keeps thinking without content fails as reasoning-exhausted after one nudge', async () => {
  const reasoned = { state: 'incomplete', reason: 'length', text: '', usage: { state: 'final', outputTokens: 65536, reasoningTokens: 65025 } };
  let calls = 0;
  await assert.rejects(generateWithReplies(() => { calls += 1; return reasoned; }), { code: 'reasoning-exhausted' });
  assert.equal(calls, 2);
});

test('a truncated reply that did produce text still fails as length', async () => {
  const truncated = { state: 'incomplete', reason: 'length', text: '写到一半的正文', toolIntents: [], usage: { state: 'final' } };
  let calls = 0;
  await assert.rejects(generateWithReplies(() => { calls += 1; return truncated; }), { code: 'length' });
  assert.equal(calls, 1);
});

test('a physically ended incomplete upstream stream retries the model step and preserves the terminal reason', async () => {
  const lost = {state:'incomplete', reason:'upstream-network', upstream:{httpStatus:200, networkCode:'UND_ERR_SOCKET'}};
  const {result, texts} = await generateWithReplies(n => n === 1 ? lost : {state:'completed',text:'ok'});
  assert.equal(result.text, 'ok');
  assert.deepEqual(texts, ['继续','继续']);
  let attempts = 0;
  await assert.rejects(generateWithReplies(n => { attempts = n; return lost; }), {code:'upstream-network'});
  assert.equal(attempts, 3);
  await assert.rejects(generateWithReplies(n => { assert.equal(n, 1); return {...lost,state:'unknown'}; }), {code:'result-unknown'});
  await assert.rejects(generateWithReplies(n => { assert.equal(n, 1); return {...lost,state:'unknown',reason:'upstream-timeout'}; }),
    {code:'upstream-timeout-unknown'});
});

test('a TLS verification failure keeps the diagnostic without retrying an unknown request', async () => {
  const tls = { state: 'unknown', reason: 'upstream-tls', usage: { state: 'unknown' }, text: '',
    upstream: { networkCode: 'SELF_SIGNED_CERT_IN_CHAIN' } };
  await assert.rejects(generateWithReplies(n => { assert.equal(n, 1); return tls; }), { code: 'upstream-tls' });
});

test('retry missing protocol terminals and proven connect failures, never ambiguous post-dispatch timeouts', async () => {
  const missing = { state: 'incomplete', reason: 'missing-terminal', text: '半截回答', upstream: { httpStatus: 200 } };
  const connect = { state: 'unknown', reason: 'upstream-timeout', usage: { state: 'unknown' }, text: '',
    requestRef: randomUUID(), upstream: { networkCode: 'UND_ERR_CONNECT_TIMEOUT' } };
  const replay = await generateWithReplies(n => [missing, connect, { state: 'completed', text: 'done' }][n - 1]);
  assert.equal(replay.result.text, 'done');
  assert.equal(replay.texts.length, 3);
  const preconnectReset = { ...connect, dispatched:false, reason:'upstream-network', upstream:{networkCode:'ECONNRESET'} };
  assert.equal((await generateWithReplies(n => n === 1 ? preconnectReset : {state:'completed',text:'ok'})).texts.length, 2);
  let attempts = 0;
  await assert.rejects(generateWithReplies(n => { attempts = n; return connect; }), { code: 'upstream-timeout' });
  assert.equal(attempts, 3);
  for (const unsafe of [{ cancelRequested: true }, { physicalRequestEnded: false }, { text: '已收到内容' },
    { upstream: { ...connect.upstream, httpStatus: 200 } }, { upstream: { networkCode: 'ETIMEDOUT' } },
    { dispatched:true, upstream: { networkCode: 'ECONNRESET' } }, { usage: { state: 'final' } }]) {
    await assert.rejects(generateWithReplies(n => { assert.equal(n, 1); return { ...connect, ...unsafe }; }), {
      code: unsafe.cancelRequested ? 'upstream-timeout' : 'upstream-timeout-unknown',
    });
  }
  await assert.rejects(generateWithReplies(n => { assert.equal(n, 1); return { ...missing, cancelRequested: true }; }), { code: 'missing-terminal' });
});

test('accepted 和 outcome_unknown 的规范化反馈保留状态与真实句柄，且受 UTF-8 上限约束', () => {
  const accepted = toolFeedback({ kind: 'accepted', taskId: 'task-1', summary: '已受理' }, 'course_operation');
  const unknown = toolFeedback({ kind: 'outcome_unknown', reason: '执行效果未知', taskId: 'task-2', requestRef: 'request-2' }, 'course_operation');
  assert.equal(accepted.outcome, 'success');
  assert.deepEqual(JSON.parse(accepted.text), { tool: 'course_operation', kind: 'accepted', state: 'accepted', summary: '已受理', taskId: 'task-1' });
  assert.equal(unknown.outcome, 'error');
  assert.deepEqual(JSON.parse(unknown.text), { tool: 'course_operation', kind: 'outcome_unknown', state: 'outcome-unknown', summary: '执行效果未知', reason: '执行效果未知', taskId: 'task-2', requestRef: 'request-2' });
  assert.ok(Buffer.byteLength(accepted.text, 'utf8') <= 8192);
  assert.ok(Buffer.byteLength(unknown.text, 'utf8') <= 8192);
});

test('旧版结构化工具历史仍按原文本读取，不重新执行旧工具', () => {
  const text = JSON.stringify({ tool: 'legacy_tool', kind: 'completed', outcome: 'success', summary: '旧结果', taskId: 'legacy-task' });
  const history = portableHistory([{ id: randomUUID(), version: 1, role: 'user', text, kind: 'tool-result', nativeCallId: 'legacy-call' }]);
  assert.deepEqual(history, [{ role: 'user', text, entryId: history[0].entryId }]);
});

test('重启恢复先 settlement 已持久化工具结果，并保留 accepted 与 unknown 句柄', async () => {
  const identity = { kind: 'personal', name: 'test', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const segmentId = randomUUID(), turnId = randomUUID(), stepId = randomUUID();
  const connection = { connectionId: randomUUID(), version: 1, routeId: randomUUID(), protocol: 'chat-completions', modelId: 'test',
    contextWindow: 100_000, maxOutputTokens: 100, enabled: true, hasCredential: true, adapterState: 'ready', capabilities: {} };
  let state = { segment: { segmentId, sequence: 0, closed: false } };
  let recoveredSettlement;
  const oldSegment = { segmentId, sequence: 0, closed: false, pendingTools: [{ callId: 'accepted-call' }, { callId: 'unknown-call' }] };
  const store = {
    turnRuntime: async () => ({ model: { connection, selectionVersion: 1, pinId: randomUUID(), source: {} } }),
    sessionState: async () => state,
    setSessionState: async (_id, next) => { state = next; },
    toolResultsByNative: async () => new Map([
      ['accepted-call', { kind: 'accepted', taskId: 'real-task', summary: '已受理' }],
      ['unknown-call', { kind: 'outcome_unknown', taskId: 'unknown-task', requestRef: 'unknown-request', reason: '执行效果未知' }],
    ]),
    budgetOf: async () => ({ budget: { maxInputTokens: 100_000, maxOutputTokens: 100, maxCallMs: 10_000,
      deadline: new Date(Date.now() + 60_000).toISOString() }, usage: { inputTokens: 0, outputTokens: 0 } }),
    attemptsOf: async () => [], saveAttempt: async () => {}, finishAttempt: async () => {}, recordRequestCapacity: async () => {},
  };
  const segment = { segmentId: randomUUID(), sequence: 0, closed: false, pendingTools: [] };
  const gateway = {
    segments: {
      read: async (_identity, id) => id === segmentId ? oldSegment : segment,
      settle: async (_identity, _id, input) => { recoveredSettlement = input; oldSegment.pendingTools = []; oldSegment.sequence += 1; return oldSegment; },
      close: async () => ({ ...oldSegment, closed: true }), create: async () => segment,
    },
    checks: {
      receive: async () => ({ state: 'accepted', physicalRequestEnded: false, dispatched: false, cancelRequested: false,
        text: '', usage: { state: 'unknown' }, requestRef: randomUUID(), resultRef: null, reason: '', upstreamStopped: 'unknown' }),
      requestPayload: async () => ({ messages: [] }),
      dispatch: async () => ({ state: 'completed', physicalRequestEnded: true, dispatched: true, text: '完成', toolIntents: [],
        usage: { state: 'final', inputTokens: 1, outputTokens: 1 }, requestRef: randomUUID(), resultRef: randomUUID() }),
    },
  };
  const adapter = createModelAdapter(gateway, store, { retryBackoffMs: [0, 0] });
  await adapter.generate({ identity, sessionId: randomUUID(), turnId, stepId, system: 'system', tools: [], history: [], text: '继续',
    images: [], toolResults: [], budget: { maxInputTokens: 100_000, maxOutputTokens: 100, maxCallMs: 10_000,
      deadline: new Date(Date.now() + 60_000).toISOString() }, spent: { inputTokens: 0, outputTokens: 0 }, signal: new AbortController().signal });
  const accepted = recoveredSettlement.results.find(result => result.callId === 'accepted-call');
  const unknown = recoveredSettlement.results.find(result => result.callId === 'unknown-call');
  assert.equal(JSON.parse(accepted.text).taskId, 'real-task');
  assert.equal(JSON.parse(unknown.text).requestRef, 'unknown-request');
  assert.equal(unknown.outcome, 'error');
});
