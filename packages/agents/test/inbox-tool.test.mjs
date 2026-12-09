import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AgentError } from '@xunjie/agent-runtime';
import { citationToolDefinition } from '@xunjie/agent-runtime/citations';
import { StorageError } from '@xunjie/storage';
import { operationId } from '@xunjie/storage/identity';
import { toolValidators } from '../../model-gateway/dist/chat-native.js';
import { createDocumentTools } from '../dist/capabilities/documents/index.js';
import { createSkillTools } from '../dist/capabilities/skills/index.js';
import { createUserQuestions } from '../dist/capabilities/user-questions/index.js';
import { createInboxTool } from '../dist/student-assistant/tools/inbox-tool.js';
import { createLearningTools } from '../dist/student-assistant/tools/learning-tools.js';
import { createStudentAssistant } from '../dist/student-assistant/index.js';
import { ruleVersions, SCENE_RULES_VERSION, STUDENT_RULES_VERSION } from '../dist/rules.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/inbox-tool-cases.json', import.meta.url), 'utf8'));
const at = '2026-12-07T07:00:00.000Z';
const earlier = '2026-12-06T07:00:00.000Z';
const leaked = /Storage operation failed|Runtime connection|identity-conflict|commit-unknown|upload-unknown|\b(?:forbidden|unavailable|timeout|corrupt)\b/;

function tokens() {
  const id = () => randomUUID();
  return { course: id(), course2: id(), teacher: id(), teacher2: id(), task: id(), release: id(),
    new: id(), feedback: id(), readNotice: id(), thread: id(), threadRead: id(),
    messageOld: id(), messageNew: id(), missing: id() };
}

function notice(token, over) {
  return { noticeId: token.new, kind: 'new', title: '标题甲', courseId: token.course, courseName: '课程甲',
    taskId: token.task, releaseId: token.release, at, read: false, ...over };
}
function conversation(token, over) {
  return { threadId: token.thread, courseId: token.course, courseName: '课程甲', personId: token.teacher,
    personName: '教师甲', lastAt: at, preview: '预览', unread: 2, ...over };
}
function person(token, over) {
  return { courseId: token.course, courseName: '课程甲', personId: token.teacher, personName: '教师甲', ...over };
}

function preset(name, token) {
  const published = notice(token, { noticeId: token.new, kind: 'new', title: '发布题', read: false });
  const feedback = notice(token, { noticeId: token.feedback, kind: 'feedback', title: '反馈题', read: false,
    feedback: { text: '请补充边界。', state: 'feedback', revisionRequested: true, revision: 1, reviewedAt: at } });
  const read = notice(token, { noticeId: token.readNotice, kind: 'updated', title: '已读题', read: true });
  const open = conversation(token);
  const quiet = conversation(token, { threadId: token.threadRead, courseId: token.course2, courseName: '课程丙',
    personId: token.teacher2, personName: '教师丙', unread: 0, preview: '已读预览' });
  if (name === 'homework') return { role: 'student', contacts: [], messages: {},
    notices: [published, read, feedback, notice(token, { noticeId: randomUUID(), kind: 'feedback', title: '作业批注', read: true })],
    threads: [conversation(token, { preview: '请带上作业' }), quiet] };
  if (name === 'long-name') return { role: 'student', notices: [], contacts: [], messages: {},
    threads: [conversation(token, { courseName: '课程甲乙丙丁戊己庚辛壬癸', personName: '教师甲乙丙丁戊' })] };
  if (name === 'empty') return { role: 'student', notices: [], threads: [], contacts: [], messages: {} };
  if (name === 'teacher') return { role: 'teacher', notices: [published], threads: [], contacts: [], messages: {} };
  if (name === 'all-read') return { role: 'student', notices: [read], threads: [], contacts: [], messages: {} };
  if (name === 'ambiguous') return { role: 'student', notices: [], contacts: [], messages: {},
    threads: [open, conversation(token, { threadId: randomUUID(), personId: token.teacher2, personName: '教师甲乙', preview: '另一位' })] };
  if (name === 'contacts-only') return { role: 'student', notices: [], threads: [], messages: {},
    contacts: [person(token, { courseId: token.course2, courseName: '课程乙', personId: token.teacher2, personName: '教师乙' })] };
  if (name === 'long-feedback') {
    const text = `${'馈'.repeat(7900)}TAIL-UNIQUE-MARKER`;
    return { role: 'student', threads: [], contacts: [], messages: {},
      notices: [notice(token, { noticeId: token.feedback, kind: 'feedback', title: '长反馈', read: false,
        feedback: { text, state: 'feedback', revisionRequested: false, revision: 2, reviewedAt: at } })] };
  }
  if (name === 'bulk') {
    const notices = Array.from({ length: 40 }, (_, index) => notice(token, {
      noticeId: randomUUID(), kind: index % 2 ? 'feedback' : 'new', title: `题${index}`, read: index > 3,
      at: new Date(Date.parse(at) - index * 60_000).toISOString() }));
    const threads = Array.from({ length: 20 }, (_, index) => conversation(token, {
      threadId: randomUUID(), personId: randomUUID(), personName: `教师${index}`, unread: index < 2 ? 1 : 0,
      preview: `预览${index}`, lastAt: new Date(Date.parse(at) - index * 60_000).toISOString() }));
    return { role: 'student', notices, threads, contacts: [], messages: {} };
  }
  return { role: 'student', notices: [published, feedback, read], threads: [open, quiet],
    contacts: [], messages: {
      [token.thread]: [
        { messageId: token.messageOld, authorRole: 'teacher', body: '更早的一句', createdAt: earlier },
        { messageId: token.messageNew, authorRole: 'teacher', body: '最新的一句', createdAt: at },
      ],
      [token.threadRead]: [
        { messageId: randomUUID(), authorRole: 'teacher', body: '已经看过', createdAt: earlier },
      ],
    } };
}

function throwFor(code) {
  if (code === 'connection') return new Error('Runtime connection: timeout');
  return new StorageError(code);
}

function world(spec, token) {
  const state = spec.preset === 'logged-out' ? null : structuredClone(preset(spec.preset, token));
  const calls = [];
  const fail = spec.throwOn ?? {};
  const port = {
    async read() {
      calls.push({ op: 'read' });
      if (fail.read) throw throwFor(fail.read);
      return { role: state.role, notices: state.notices, threads: state.threads };
    },
    async markNoticesRead(noticeIds) {
      calls.push({ op: 'mark', noticeIds });
      if (fail.mark) throw throwFor(fail.mark);
      if (spec.markSticks !== false) for (const notice of state.notices) if (noticeIds.includes(notice.noticeId)) notice.read = true;
      return { role: state.role, notices: state.notices, threads: state.threads };
    },
    async openThread(threadId) {
      calls.push({ op: 'open', threadId });
      if (fail.open) throw throwFor(fail.open);
      const thread = state.threads.find(item => item.threadId === threadId);
      const view = { thread: { ...thread }, messages: state.messages[threadId] ?? [] };
      thread.unread = 0;
      return view;
    },
    async send(input) {
      calls.push({ op: 'send', input });
      if (fail.send) throw throwFor(fail.send);
      const known = [...state.threads, ...state.contacts].find(item => item.personId === input.personId && item.courseId === input.courseId);
      return { thread: conversation(token, { threadId: known.threadId ?? randomUUID(), courseId: input.courseId,
        courseName: known.courseName, personId: input.personId, personName: known.personName, unread: 0, preview: input.body.slice(0, 80) }),
        message: { messageId: randomUUID(), authorRole: 'student', body: input.body, createdAt: at } };
    },
    async contacts() {
      calls.push({ op: 'contacts' });
      if (fail.contacts) throw throwFor(fail.contacts);
      return state.contacts;
    },
  };
  return { calls, port };
}

function resolveValue(value, token) {
  if (typeof value === 'string' && value.startsWith('$')) {
    if (value === '$long') return '字'.repeat(4001);
    const found = token[value.slice(1)];
    if (!found) throw new Error(`unknown fixture token ${value}`);
    return found;
  }
  if (Array.isArray(value)) return value.map(item => resolveValue(item, token));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveValue(item, token)]));
  return value;
}

function hostIdentity() {
  const identity = { kind: 'personal', name: '学生', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const target = { environmentId: identity.environmentId, serviceId: randomUUID(), version: 1 };
  const host = { localPersonalIdentity: identity, localLearningTarget: target,
    query: { listLearningTasks: async () => { throw new Error('unused'); }, searchLearning: async () => { throw new Error('unused'); },
      readLearning: async () => { throw new Error('unused'); } },
    projects: { create: async () => { throw new Error('unused'); }, receipt: async () => null },
    questions: { read: async () => null },
    workspaceSessions: { ensure: async () => { throw new Error('unused'); }, receipt: async () => null },
    materials: { adopt: async () => { throw new Error('unused'); }, receipt: async () => null } };
  return { identity, host };
}

function context(identity, over = {}) {
  const controller = new AbortController();
  if (over.abort) controller.abort();
  return { identity, sessionId: randomUUID(), turnId: over.turnId ?? randomUUID(), stepId: randomUUID(), toolCallId: randomUUID(),
    signal: controller.signal, inputIds: [], originInputId: null, visibleAnswerInputIds: [],
    assertActive: over.assertActive ?? (async () => {}), ask: async () => ({ kind: 'closed' }) };
}

test('inbox 的描述和 schema 留在主页工具预算内', () => {
  const tool = createInboxTool(async () => null);
  assert.ok(Buffer.byteLength(tool.definition.description, 'utf8') <= fixture.budgets.description);
  assert.ok(Buffer.byteLength(JSON.stringify(tool.definition.inputSchema), 'utf8') <= fixture.budgets.schema);
  assert.equal(tool.definition.name, 'inbox');
});

test('主页实际工具名单能通过网关校验，超限名单会被拒绝', () => {
  const { host } = hostIdentity();
  const sessionId = randomUUID();
  const learning = createLearningTools({ ...host, tasks: () => { throw new Error('unused'); }, inbox: async () => null });
  const documents = createDocumentTools({ materials: {}, models: {}, source: { sourceId: 'local-personal', owner: host.localLearningTarget },
    scope: { kind: 'session', sessionId } });
  const skills = createSkillTools({ owner: host.localLearningTarget, skills: {
    resolveSession: async () => { throw new Error('unused'); }, loadSession: async () => { throw new Error('unused'); } } });
  const definitions = [...learning, createUserQuestions(), ...documents, ...skills].map(tool => tool.definition);
  definitions.push(citationToolDefinition);
  const names = definitions.map(tool => tool.name).sort();
  assert.deepEqual(names, ['cite_source', 'create_personal_project', 'discover_skills', 'inbox', 'list_learning_tasks',
    'list_materials', 'read_learning', 'read_pdf', 'read_pdf_images', 'read_pdf_text', 'read_personal_material',
    'schedule', 'search_learning', 'search_materials', 'search_workspace_history', 'skill_load', 'skill_read', 'student_ask']);
  assert.equal(toolValidators(definitions).size, definitions.length);
  const oversized = [...definitions, { name: 'padding', description: 'x'.repeat(40000), inputSchema: { type: 'object', additionalProperties: false, properties: {} } }];
  assert.throws(() => toolValidators(oversized), error => error instanceof StorageError && error.code === 'invalid');
});

test('没有学校端口时不装配 inbox，有端口时才出现在工具里', () => {
  const { host } = hostIdentity();
  assert.equal(createLearningTools(host).some(tool => tool.definition.name === 'inbox'), false);
  const withInbox = createLearningTools({ ...host, inbox: async () => null });
  assert.equal(withInbox.filter(tool => tool.definition.name === 'inbox').length, 1);
});

test('学生场景只在实际提供 inbox 时加入收件箱规则', async () => {
  const { identity, host } = hostIdentity();
  const scene = ruleVersions(undefined, 'student-assistant').find(item => item.kind === 'scene');
  assert.equal(scene.version, STUDENT_RULES_VERSION);
  assert.equal(ruleVersions().find(item => item.id === 'workspace-assistant').version, SCENE_RULES_VERSION);
  const absent = createStudentAssistant({ learning: host });
  const absentContext = await absent.context({ identity, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(),
    inputIds: [], sessionState: {} });
  assert.doesNotMatch(absentContext.system, /只用 inbox/);
  const scenario = createStudentAssistant({ learning: { ...host, inbox: async () => null } });
  const input = { identity, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(),
    inputIds: [], sessionState: {} };
  const context = await scenario.context(input);
  assert.match(context.system, /只用 inbox/);
  assert.match(context.system, /list 不改已读/);
  assert.match(context.system, /结果不确定/);
  assert.match(context.system, /不能替学生打开任务/);
  assert.equal(context.ruleVersions.find(item => item.kind === 'scene').version, scenario.version);
  assert.doesNotMatch((await scenario.context({ ...input, textOnlyModel: true })).system, /只用 inbox/);
});

test('收件箱夹具覆盖副作用、错误种类和回执字节', async () => {
  const only = process.env.INBOX_CASE;
  const cases = only ? fixture.cases.filter(spec => spec.id === only) : fixture.cases;
  assert.ok(cases.length > 0, only ? `unknown case ${only}` : 'no cases');
  for (const spec of cases) {
    const token = tokens();
    const { calls, port } = world(spec, token);
    const tool = createInboxTool(async () => spec.preset === 'logged-out' ? null : port);
    const { identity } = hostIdentity();
    const turnId = randomUUID();
    const ctx = context(identity, { turnId,
      abort: spec.stop === 'abort',
      assertActive: spec.stop === 'cancel' ? async () => { throw new AgentError('cancelled'); } : undefined });
    const run = input => tool.execute({ toolCallId: randomUUID(), nativeCallId: 'inbox', callIndex: 0, name: 'inbox',
      input, executionMode: spec.background ? 'background' : 'foreground' }, ctx);
    if (spec.listFirst) await run({ action: 'list' });
    if (spec.sendFirst) await run({ action: 'send', ...resolveValue(spec.sendFirst, token) });
    const results = [];
    for (let index = 0; index < (spec.repeat ?? 1); index += 1) results.push(await run(resolveValue(spec.input, token)));
    const result = results.at(-1);
    assert.deepEqual(calls.map(call => call.op), spec.calls, spec.id);
    if (spec.interrupted) {
      assert.equal(result.kind, 'interrupted', spec.id);
      continue;
    }
    assert.equal(result.kind, 'completed', spec.id);
    for (const text of spec.include ?? []) assert.ok(result.summary.includes(text), `${spec.id} missing ${text}\n${result.summary}`);
    for (const text of spec.exclude ?? []) assert.equal(result.summary.includes(text), false, `${spec.id} leaked ${text}\n${result.summary}`);
    if (spec.secondInclude) for (const text of spec.secondInclude) assert.ok(results[1].summary.includes(text), spec.id);
    assert.doesNotMatch(result.summary, leaked, spec.id);
    if (spec.maxBytes) assert.ok(Buffer.byteLength(result.summary, 'utf8') <= spec.maxBytes, spec.id);
    if (spec.id === 'same-turn-send') {
      const sent = calls.filter(call => call.op === 'send');
      assert.equal(sent.length, 1);
      assert.equal(sent[0].input.requestId, operationId(`inbox-send:${turnId}:${token.course}:${token.teacher}:同一句`));
    }
    if (spec.id === 'mark-all') assert.deepEqual(calls.find(call => call.op === 'mark').noticeIds, [token.new, token.feedback]);
    if (spec.id === 'bulk-list') {
      assert.ok(result.summary.includes('notice='));
      assert.ok(result.summary.split('\n').filter(line => line.includes('notice=')).length <= 6);
    }
  }
});

test('同轮同正文只发一次，换一轮或改一个字才是新消息', async () => {
  const token = tokens();
  const spec = { preset: 'mixed' };
  const { calls, port } = world(spec, token);
  const tool = createInboxTool(async () => port);
  const { identity } = hostIdentity();
  const turnId = randomUUID();
  const run = (body, id = turnId) => tool.execute({ toolCallId: randomUUID(), nativeCallId: 'inbox', callIndex: 0, name: 'inbox',
    input: { action: 'send', threadId: token.thread, body }, executionMode: 'foreground' }, context(identity, { turnId: id }));
  await run('同一句');
  await run('同一句');
  await run('另一句');
  const sent = calls.filter(call => call.op === 'send').map(call => call.input);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].requestId, operationId(`inbox-send:${turnId}:${token.course}:${token.teacher}:同一句`));
  assert.notEqual(sent[0].requestId, sent[1].requestId);
  const again = await run('同一句', randomUUID());
  assert.equal(again.outcome, 'success');
  assert.match(again.summary, /已发给/);
  assert.equal(calls.filter(call => call.op === 'send').length, 3);
});

test('4000 个 UTF-16 码元可以发送，再多一个不发送；续读不切开代理对', async () => {
  const token = tokens();
  const { calls, port } = world({ preset: 'mixed' }, token);
  const tool = createInboxTool(async () => port);
  const { identity } = hostIdentity();
  const ctx = context(identity);
  const run = body => tool.execute({ toolCallId: randomUUID(), nativeCallId: 'inbox', callIndex: 0, name: 'inbox',
    input: { action: 'send', threadId: token.thread, body }, executionMode: 'foreground' }, ctx);
  const accepted = await run('😀'.repeat(2000));
  assert.equal(accepted.outcome, 'success');
  const rejected = await run('😀'.repeat(2001));
  assert.match(rejected.summary, /消息超过 4000 字，没有发出/);
  const huge = await run('字'.repeat(8001));
  assert.match(huge.summary, /消息超过 4000 字，没有发出/);
  assert.equal(calls.filter(call => call.op === 'send').length, 1);
  assert.equal(calls.filter(call => call.op === 'send').length, 1);

  const text = `${'馈'.repeat(1999)}😀尾`;
  const noticePort = world({ preset: 'long-feedback' }, token).port;
  noticePort.read = async () => ({ role: 'student', threads: [], notices: [notice(token, { noticeId: token.feedback, kind: 'feedback',
    title: '边界', read: true, feedback: { text, state: 'feedback', revisionRequested: false, revision: 1, reviewedAt: at } })] });
  const reader = createInboxTool(async () => noticePort);
  const first = await reader.execute({ toolCallId: randomUUID(), nativeCallId: 'inbox', callIndex: 0, name: 'inbox',
    input: { action: 'notice', noticeId: token.feedback }, executionMode: 'foreground' }, context(identity));
  assert.doesNotMatch(first.summary, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  assert.doesNotMatch(first.summary, /😀/);
  const next = Number(first.summary.match(/offset (\d+)/)[1]);
  const rest = await reader.execute({ toolCallId: randomUUID(), nativeCallId: 'inbox', callIndex: 0, name: 'inbox',
    input: { action: 'notice', noticeId: token.feedback, offset: next }, executionMode: 'foreground' }, context(identity, { turnId: ctx.turnId }));
  assert.match(rest.summary, /😀尾/);
});
