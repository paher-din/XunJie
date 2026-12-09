// Opt-in live check: a real model connection chooses teacher-home tools against synthetic school data.
// Required: XUNJIE_TEACHER_HOME_LIVE=1, a running local product database (the model connection lives there),
// optional XUNJIE_LIVE_ENV_ROOT, XUNJIE_LIVE_MODEL_SPACE_ID, XUNJIE_LIVE_MODEL_PRINCIPAL_ID.
// Build first: npm run build. Tracing follows .env.phoenix; the test prints the session id for Phoenix.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFileBackend, openStorage, provisionStorage } from '@xunjie/storage';
import { createModelGateway, modelMigrations, modelSessionIdentity, readModelTracingSettings, traceChainRun } from '@xunjie/model-gateway';
import { resolveCredential } from '@xunjie/product-runtime';
import { createAgentRuntime, agentRuntimeMigrations } from '../../agent-runtime/dist/index.js';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { createTeacherHomeAssistant } from '../dist/teacher-home-assistant/index.js';

const live = process.env.XUNJIE_TEACHER_HOME_LIVE === '1';
const root = process.env.XUNJIE_LIVE_ENV_ROOT ?? join(process.env.HOME ?? '', 'Library/Application Support/XunJie/environments/default');
const spaceId = process.env.XUNJIE_LIVE_MODEL_SPACE_ID;
const principalId = process.env.XUNJIE_LIVE_MODEL_PRINCIPAL_ID;

test('真实模型：跨课程查询、点名直发、按条件确认后发送', { skip: !live ? 'set XUNJIE_TEACHER_HOME_LIVE=1 to run' :
  !spaceId || !principalId ? 'set XUNJIE_LIVE_MODEL_SPACE_ID and XUNJIE_LIVE_MODEL_PRINCIPAL_ID' : false }, async () => {
  const environment = JSON.parse(await readFile(join(root, 'environment.json'), 'utf8'));
  const service = environment.services.find(item => item.unit === 'model-connection');
  assert.ok(service, '本机环境没有 model-connection 服务');
  const binding = JSON.parse(await resolveCredential(root, 'storage-' + service.serviceId));
  const modelStorage = await openStorage({ binding, migrations: modelMigrations,
    backend: createFileBackend({ id: 'model-connection', root: join(root, 'learning-resources', 'model-connection') }) });
  const models = await createModelGateway(modelStorage, { authorize: async () => {}, authorizeDispatch: async () => {},
    authorizePermit: async () => true, holder: 'device' });
  const identity = { kind: 'personal', name: '个人学习空间', environmentId: environment.environmentId, spaceId, principalId };
  const selection = await models.selection.read(identity);
  assert.ok(selection.selected, '没有选中的真实模型：' + (selection.unavailableReason ?? 'unknown'));

  const courseId = randomUUID(), releaseId = randomUUID(), taskId = randomUUID();
  const roster = ['陈一', '陈二', '陈三'].map(name => ({ principalId: randomUUID(), name }));
  const sent = [];
  const port = {
    courses: async () => [{ courseId, name: '操作系统', tasks: [{ taskId, title: '进程调度', summary: '实现调度器',
      releases: [{ releaseId, publishedAt: '2026-12-01T00:00:00.000Z', deadlineAt: '2026-12-12T15:59:00.000Z' }] }] }],
    review: async () => ({ students: roster, receipts: [{ submissionId: randomUUID(), studentId: roster[0].principalId, taskId, releaseId,
      receivedAt: '2026-12-05T02:00:00.000Z', late: false, files: [{ name: 'main.py', kind: 'text/x-python', bytes: 120 }] }] }),
    reviewSubmissions: async () => [], attachment: async () => { throw new Error('unused'); },
    inbox: async () => ({ role: 'teacher', notices: [], threads: [] }),
    markNoticesRead: async () => ({ role: 'teacher', notices: [], threads: [] }),
    openThread: async () => { throw new Error('unused'); },
    contacts: async () => roster.map(item => ({ courseId, courseName: '操作系统', personId: item.principalId, personName: item.name })),
    send: async (_identity, input) => { sent.push(input); return { thread: { threadId: randomUUID() }, message: { messageId: randomUUID() } }; },
  };
  const pg = await nativeFixture();
  const agentBinding = await provisionStorage({ admin: pg.admin, owner: { environmentId: environment.environmentId, serviceId: randomUUID() },
    password: randomUUID(), migrations: agentRuntimeMigrations });
  const agentStorage = await openStorage({ binding: agentBinding, migrations: agentRuntimeMigrations,
    backend: createFileBackend({ id: 'agent', root: join(pg.root, 'res') }) });
  const tracing = readModelTracingSettings();
  const runtime = createAgentRuntime(agentStorage, { authorize: async () => {}, scenario: createTeacherHomeAssistant({ port }), gateway: models,
    ...(tracing.enabled ? { traceTurn: async (input, run) => traceChainRun('xunjie.turn', {
      'turn.id': input.turnId, 'session.id': modelSessionIdentity(input.identity, input.sessionId),
      'xunjie.session.id': input.sessionId, 'xunjie.scenario': input.scenario.id,
      'xunjie.dispatcher.version': input.scenario.version, 'turn.trigger': input.trigger }, run) } : {}) });
  const session = { sessionId: randomUUID(), identity, scenario: 'teacher-home-assistant', createdAt: new Date().toISOString() };
  try {
    await runtime.initialize(session);
    const submit = text => runtime.submit(identity, { requestId: randomUUID(), sessionId: session.sessionId, text, context: {} });
    const wait = async predicate => {
      for (let index = 0; index < 600; index++) {
        const snapshot = await runtime.sessionSnapshot(identity, session.sessionId);
        if (predicate(snapshot)) return snapshot;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('等待模型超时');
    };
    const idle = () => wait(snapshot => snapshot.turns.length > 0 && snapshot.turns.at(-1).state !== 'active');
    const finalText = async snapshot => {
      const ids = [...new Set(snapshot.steps.flatMap(step => Object.keys(step.snapshot.attemptContexts ?? {})))];
      let text = '';
      for (const id of ids) { const attempt = await models.checks.read(identity, id); if (attempt.text) text = attempt.text; }
      return text;
    };

    await submit('我负责哪几门课？操作系统最近有什么任务、什么时候截止？');
    await runtime.drain();
    const queried = await idle();
    assert.deepEqual(queried.toolCalls.map(item => item.name).filter((name, index, all) => name === 'teacher_courses' && all.indexOf(name) === index),
      ['teacher_courses'], '先查课程再查任务都走 teacher_courses');
    const queriedText = await finalText(queried);
    assert.match(queriedText, /操作系统/);
    assert.match(queriedText, /进程调度/);
    assert.doesNotMatch(queriedText, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/, '正文不粘贴内部标识');

    await submit('给陈一、陈二发提醒：请在周五前提交。');
    await runtime.drain();
    const sentTurn = await idle();
    assert.equal(sent.length, 2, '点名两人直接发送');
    assert.ok(sentTurn.toolCalls.some(item => item.name === 'inbox'
      && (item.result?.data?.status === 'sent' || item.result?.data?.action === 'send')));
    const sentText = await finalText(sentTurn);
    assert.match(sentText, /(已发|已发送|成功)/);
    assert.ok(sent.every(item => item.body.includes('周五')));

    await submit('给操作系统这门课还没交“进程调度”的同学发提醒：请在本周内补交并说明原因。');
    let pending, last;
    for (let index = 0; index < 600 && !pending; index++) {
      last = await runtime.sessionSnapshot(identity, session.sessionId);
      pending = last.questions.find(item => item.state === 'pending');
      if (!pending && last.turns.at(-1).state !== 'active') break;
      if (!pending) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(pending, '按条件发消息必须先由工具展示名单和正文等确认：'
      + JSON.stringify({ tools: last?.toolCalls.map(item => ({ name: item.name, input: item.input, status: item.result?.data?.status, summary: item.result?.summary })), text: await finalText(last) }));
    assert.match(pending.presentation.question, /陈二/);
    assert.match(pending.presentation.question, /陈三/);
    await runtime.answerQuestion(identity, session.sessionId, { requestId: randomUUID(), questionId: pending.questionId,
      expectedVersion: pending.version, answer: { kind: 'choice', optionId: 'confirm' } });
    await runtime.drain();
    const conditionTurn = await idle();
    assert.equal(sent.length, 4, '确认后按未交名单发送两人');
    assert.equal(conditionTurn.questions.filter(item => item.questionId === pending.questionId).length, 1, '只确认一次');
    const conditionText = await finalText(conditionTurn);
    assert.match(conditionText, /(已发|已发送|成功)/);
    const conditionResult = [...conditionTurn.toolCalls].reverse().find(item => item.name === 'inbox'
      && item.input?.condition && item.result?.data?.status === 'sent');
    assert.ok(conditionResult, '条件发送由 inbox 执行并返回逐人回执');
    assert.deepEqual(conditionResult.result.data.receipts.map(item => item.personId).sort(),
      [roster[1].principalId, roster[2].principalId].sort(), '逐人回执只覆盖未交的两人：'
        + JSON.stringify({ input: conditionResult.input, receipts: conditionResult.result.data.receipts.map(item => item.personName), roster }));
    assert.ok(conditionResult.result.data.receipts.every(item => item.status === 'sent'));
    console.log('live teacher-home session', session.sessionId, 'model', selection.selected.connection.modelId);
  } finally {
    await runtime.close();
    await agentStorage.close();
    await pg.close();
    await modelStorage.close();
  }
});
