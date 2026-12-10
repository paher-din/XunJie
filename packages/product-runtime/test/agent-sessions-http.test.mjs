import { createDocumentTools } from '@xunjie/agents/capabilities/documents/index';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLearningEntry } from '../dist/learning-http/index.js';
import { routeAgentSessions } from '../dist/learning-http/sessions-http.js';
import { createPersonalHistoryPages } from '../dist/learning-http/personal-history.js';
import { conversationHistoryHeadSchema, conversationHistoryPageSchema } from '@xunjie/contracts/agent-service';
import { teacherChatGateway, teacherCourseGrants } from '../dist/teacher-chat.js';
import { createTeacherAssistant } from '@xunjie/agents/teacher-assistant/index';
import { createTeacherCourseTools } from '@xunjie/agents/teacher-assistant/course-tools';
import { createAgentSessionSchema } from '@xunjie/contracts/agent-sessions';
import { StorageError } from '@xunjie/storage';

test('personal history pages keep controls, attachments and revision-bound content at the authorized owner', async () => {
  const sessionId = randomUUID(), identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'personal', name: '学生' };
  const time = new Date().toISOString(), turnIds = Array.from({ length: 60 }, () => randomUUID());
  const inputs = turnIds.map((turnId, i) => ({ turnId, inputId: randomUUID(), version: 1, state: 'adopted',
    text: '原问题' + i, createdAt: time, canEdit: i === 59, attachmentNames: ['题目.txt'] }));
  const messages = inputs.flatMap((input, i) => ['user', 'assistant'].map(role => ({
    messageId: role + i, inputId: input.inputId, turnId: input.turnId, role, state: 'settled', createdAt: time,
    text: role === 'user' ? input.text : '原回答' + i })));
  const tool = { toolCallId: randomUUID(), turnId: turnIds[0], stepId: randomUUID(), name: 'read_result',
    state: 'closed', result: { summary: '早期工具结果' } };
  for (const [i, message] of messages.entries()) message.createdAt = new Date(Date.UTC(2026, 9, 1) + i * 1000).toISOString();
  const citation = { toolCallId: tool.toolCallId, turnId: tool.turnId, stepId: tool.stepId, inputId: inputs[0].inputId,
    citation: { citationId: randomUUID(), label: '讲义', claim: '早期引用', source: {}, range: null, version: null, digest: 'stable' } };
  const question = { sessionId, turnId: turnIds[4], questionId: randomUUID(), stepId: randomUUID(), toolCallId: randomUUID(),
    version: 1, state: 'pending', presentation: { prompt: '仍待回答' }, answer: null, answerRequestId: null,
    deadline: null, createdAt: time, updatedAt: time };
  const value = { sessionId, lastSeq: 1, reset: true, messages, inputs, tools: [tool], citations: [citation], turns: [], questions: [question], workspaces: [] };
  const cursors = [];
  let fullReads = 0, allowed = true;
  const owner = { sessions: { async read() { if (!allowed) throw new StorageError('forbidden'); return { scenario: 'student-assistant' }; } },
    async agent() { return { async conversation(_who, _id, after) {
      fullReads++; cursors.push(after);
      return after === 2 ? { ...value, reset: false, messages: value.messages.slice(-1), inputs: [], tools: [], citations: [] } : value;
    },
      async events(_subject, _session, after) { return value.lastSeq === after ? [] : [{ sessionId, seq: value.lastSeq,
        eventId: randomUUID(), version: 1, kind: 'input-edited', body: {}, createdAt: time }]; } }; } };
  const pages = createPersonalHistoryPages();
  const get = suffix => routeAgentSessions(owner, identity, 'agent-sessions/' + sessionId + '/conversation', 'GET',
    undefined, '?after=0&history=' + suffix, '3', false, undefined, pages);
  const head = conversationHistoryHeadSchema.parse(await get('recent'));
  assert.equal(head.conversation.messages.length, 40);
  assert.equal(head.conversation.inputs.length, 20);
  assert.deepEqual(head.conversation.questions, [question]);
  assert.equal(head.roles.length, 120);
  assert.doesNotMatch(JSON.stringify(head), /早期工具结果|"原问题0"/);
  assert.deepEqual(await get('recent&known=1'), { unchanged: true, sessionId, lastSeq: 1 });
  const page = conversationHistoryPageSchema.parse(await get('page&page=0&tag=' + head.tags[0]));
  assert.deepEqual(page.conversation.tools, [tool]);
  assert.deepEqual(page.conversation.citations, [citation]);
  assert.deepEqual(page.conversation.inputs[0].attachmentNames, ['题目.txt']);
  assert.equal(fullReads, 1);
  allowed = false;
  await assert.rejects(get('page&page=0&tag=' + head.tags[0]), { code: 'forbidden' });
  allowed = true;
  value.lastSeq++;
  value.messages[1].text = '已修订';
  await assert.rejects(get('page&page=0&tag=' + head.tags[0]), { code: 'conflict' });
  const updated = await get('recent&known=1');
  assert.notEqual(updated.tags[0], head.tags[0]);
  assert.equal(updated.tags[1], head.tags[1]);
  assert.equal((await get('page&page=0&tag=' + updated.tags[0])).conversation.messages[1].text, '已修订');
  value.lastSeq++;
  const appended = { ...value.messages.at(-1), messageId: 'last', text: '新的回答', createdAt: '2026-11-01T00:00:00.000Z' };
  value.messages.push(appended);
  const latest = await get('recent&known=2');
  assert.equal(latest.roles.length, 121);
  assert.equal(latest.conversation.messages.at(-1).text, appended.text);
  assert.equal(latest.tags[0], updated.tags[0]);
  assert.deepEqual(cursors, [0, 1, 2]);
});

test('teacher chat requires a course and exposes no student or business tools', async () => {
  const input = { requestId: randomUUID(), sessionId: randomUUID(), scenario: 'teacher-assistant' };
  assert.equal(createAgentSessionSchema.safeParse(input).success, false);
  assert.equal(createAgentSessionSchema.safeParse({ ...input, courseId: randomUUID() }).success, true);
  assert.equal(createAgentSessionSchema.safeParse({ ...input, scenario: 'student-assistant', courseId: randomUUID() }).success, false);
  const teacher = createTeacherAssistant();
  assert.deepEqual(await teacher.tools({}), []);
  assert.match((await teacher.context({})).system, /任课教师助手/);
});

test('teacher course tools keep versions and ranges fixed, withhold private material and report ambiguity', async () => {
  const target = { taskId: randomUUID(), releaseId: randomUUID() }, materialId = randomUUID(), courseId = randomUUID();
  const material = { materialId, title: 'ALU 讲义', mediaType: 'text/plain', byteLength: 6, sha256: 'a'.repeat(64) };
  const release = { ...target, courseId, taskTitle: 'ALU', contentDigest: 'b'.repeat(64),
    objectives: ['理解进位'], requirements: '先预测再仿真。', helpPolicy: {}, materials: [material] };
  let revoked = false, materialReads = 0;
  const tools = createTeacherCourseTools({
    list: async () => [{ ...target, title: 'ALU' }],
    find: async () => [target, { ...target, releaseId: randomUUID() }],
    async release(id) {
      if (revoked || id !== target.releaseId) throw new StorageError('forbidden');
      return release;
    },
    async material() { materialReads++; return { ...material, contentBase64: Buffer.from('甲𠮷乙').toString('base64') }; },
  }, { ...target, kind: 'release' });
  assert.doesNotMatch(JSON.stringify(tools.map(tool => tool.definition.inputSchema)), /"format":"uuid"/);
  const call = (name, input) => tools.find(tool => tool.definition.name === name)
    .execute({ input }, { assertActive: async () => {} });
  assert.equal((await call('read_course_task', { query: 'ALU' })).data.status, 'ambiguous');
  assert.equal((await call('read_course_task', { mode: 'list' })).data.tasks[0].releaseId, target.releaseId);
  assert.equal((await call('read_course_task', { mode: 'list', query: 'ALU' })).data.reason, 'invalid');
  assert.equal((await call('read_course_task', {})).data.source.releaseId, target.releaseId);
  assert.equal((await call('read_course_task', { ...target, taskId: randomUUID() })).data.reason, 'invalid');
  assert.equal((await call('read_course_task', { ...target, releaseId: randomUUID() })).data.reason, 'forbidden');
  assert.equal((await call('read_design_material', { mode: 'list' })).data.materials[0].materialId, materialId);
  assert.equal((await call('read_design_material', { materialId, offset: 1, length: 1 })).data.text, '𠮷');
  assert.equal((await call('read_design_material', { materialId: randomUUID() })).data.reason, 'missing');
  assert.equal(materialReads, 1);
  revoked = true;
  assert.equal((await call('read_design_material', { materialId })).data.reason, 'forbidden');
});

test('teacher attachment tools reject unselected objects, older versions and alternate PDF references', async () => {
  const scope = { kind: 'session', sessionId: randomUUID() }, materialId = randomUUID(), sha256 = 'a'.repeat(64);
  let calls = 0;
  const unexpected = async () => { calls++; throw new Error('read outside the current attachment set'); };
  const tools = createDocumentTools({ scope,
    source: { sourceId: 'local-test', owner: { environmentId: randomUUID(), serviceId: randomUUID(), version: 1 } },
    attachments: [{ kind: 'personal-material', scope, objectId: materialId, requestId: randomUUID(), version: 2, sha256 }],
    materials: { personal: { list: async () => [], original: unexpected }, pdf: { list: async () => [], document: unexpected },
      search: unexpected },
  });
  const execute = (name, input) => tools.find(tool => tool.definition.name === name)
    .execute({ input }, { assertActive: async () => {} });
  for (const input of [{ materialId: randomUUID(), version: 2 }, { materialId, version: 1 }]) {
    await assert.rejects(execute('read_personal_material', { ...input, sha256, start: 0, length: 1 }), { code: 'forbidden' });
  }
  await assert.rejects(execute('search_materials', { query: 'ALU',
    pdfReferences: [{ documentId: randomUUID(), readingId: randomUUID(), sha256 }] }), { code: 'forbidden' });
  assert.equal(calls, 0);
});

test('long teacher task replies retain all three independent continuation paths', async () => {
  const target = { taskId: randomUUID(), releaseId: randomUUID() };
  const release = { ...target, courseId: randomUUID(), taskTitle: '任务'.repeat(150), contentDigest: 'c'.repeat(64),
    objectives: ['目'.repeat(500), '第二个目标'], requirements: '字'.repeat(1600),
    helpPolicy: { version: 1, questions: 'allowed', scope: 'course', note: '规'.repeat(2000) }, materials: [] };
  const [tool] = createTeacherCourseTools({ release: async () => release }, { ...target, kind: 'release' });
  async function read(args) {
    const result = await tool.execute({ input: args }, { assertActive: async () => {} });
    return JSON.parse(result.summary);
  }
  const first = await read({});
  assert.ok(first.requirements.nextOffset > 0);
  assert.ok(first.helpNote.nextOffset > 0);
  const next = await read({ offset: first.requirements.nextOffset, helpNoteOffset: first.helpNote.nextOffset, objectiveOffset: first.nextObjectiveOffset });
  assert.equal(next.requirements.offset, first.requirements.length);
  assert.equal(next.helpNote.offset, first.helpNote.length);
  assert.deepEqual(next.objectives, ['第二个目标']);
});

test('messages steer Skill facts, tools and history without rewriting the Turn rules', async () => {
  const projectSkill = { skillId: randomUUID(), version: 1 }, readSkill = { skillId: randomUUID(), version: 2 };
  const packageDigest = 'd'.repeat(64);
  const scopes = [];
  const scene = createTeacherAssistant({ course: {}, skills: {
    owner: { environmentId: randomUUID(), serviceId: randomUUID(), version: 1 },
    scope: selections => { scopes.push(selections); return { resolveSession: async () => ({ catalog: selections.map(skill => ({
      ...skill, digest: packageDigest, name: '项目式备课', description: '', selected: true,
    })) }) }; },
  } });
  const first = { turnId: randomUUID(), originInput: { inputId: randomUUID(),
    context: { teacherSkills: [projectSkill, readSkill] } } };
  const next = { ...first, originInput: { inputId: randomUUID(), context: {} } };
  const again = { ...next, originInput: { ...next.originInput, context: { teacherSkills: [readSkill] } } };
  const legacy = { ...first, originInput: { inputId: randomUUID(), context: { teacherSkill: projectSkill } } };
  assert.equal((await scene.context(first)).system, (await scene.context(next)).system);
  const anyAvailable = (...skills) => ({ available: skills.map(skill => ({ ...skill, name: '项目式备课', description: '' })) });
  assert.deepEqual((await scene.context(first)).facts.teacherSkills, anyAvailable(projectSkill, readSkill));
  assert.equal((await scene.context(next)).facts.teacherSkills, undefined);
  assert.deepEqual((await scene.context(again)).facts.teacherSkills, anyAvailable(readSkill));
  assert.deepEqual((await scene.context(legacy)).facts.teacherSkills, anyAvailable(projectSkill));
  assert.ok(scopes.some(selections => selections.length === 2));
  assert.ok((await scene.tools(first)).some(tool => tool.definition.name === 'skill_load'));
  assert.ok(!(await scene.tools(next)).some(tool => tool.definition.name === 'skill_load'));
  const entry = { id: randomUUID(), turnId: first.turnId, toolName: 'skill_load', sources: [{ source:
    { kind: 'tool-call', toolName: 'skill_load', source: { kind: 'teacher-skill', inputId: first.originInput.inputId, ...readSkill, packageDigest } },
  }] };
  assert.deepEqual(await scene.authorizeHistory(first, [entry]), [entry]);
  assert.deepEqual(await scene.authorizeHistory(again, [entry]), []);
  assert.deepEqual(await scene.authorizeHistory(next, [entry]), []);
  const foreign = { ...entry, sources: [{ source: { kind: 'tool-call', toolName: 'skill_load',
    source: { kind: 'teacher-skill', inputId: randomUUID(), ...readSkill } } }] };
  assert.deepEqual(await scene.authorizeHistory(first, [foreign]), []);
  const stale = { ...entry, sources: [{ source: { kind: 'tool-call', toolName: 'skill_load',
    source: { kind: 'teacher-skill', inputId: first.originInput.inputId, skillId: randomUUID(), version: 1 } } }] };
  assert.deepEqual(await scene.authorizeHistory(again, [stale]), []);
});

test('teacher continue restores the fixed draft, PDF reference and selected Skill', async () => {
  const skill = { skillId: randomUUID(), version: 1 };
  const sessionId = randomUUID(), inputId = randomUUID(), turnId = randomUUID();
  const teacherTarget = { kind: 'draft', draftId: randomUUID(), revision: 2 };
  const sha256 = 'a'.repeat(64);
  const pdf = { kind: 'pdf', scope: { kind: 'session', sessionId }, objectId: randomUUID(),
    requestId: randomUUID(), version: sha256, sha256 };
  const scene = createTeacherAssistant({ course: {}, documents: attachments => {
    assert.deepEqual(attachments, [pdf]);
    return [{ definition: { name: 'read_pdf' } }];
  }, skills: {
    owner: { environmentId: randomUUID(), serviceId: randomUUID(), version: 1 },
    scope: skills => ({ resolveSession: async () => ({ catalog: skills.map(item => ({
      ...item, name: '项目式备课', description: '', selected: true,
    })) }) }),
  } });
  const input = { sessionId, turnId, resumedInput: { inputId, context: { teacherTarget, materials: [pdf], teacherSkills: [skill] } } };
  const context = await scene.context(input);
  assert.deepEqual(context.facts.teacherTarget, teacherTarget);
  assert.deepEqual(context.facts.teacherSkills.available, [{ ...skill, name: '项目式备课', description: '' }]);
  assert.ok(context.materials.some(item => item.inputId === inputId && item.source.objectId === pdf.objectId));
  const tools = (await scene.tools(input)).map(tool => tool.definition.name);
  assert.ok(tools.includes('read_pdf'));
  assert.ok(tools.includes('skill_load'));
});

test('teacher gateway reads and pins the independent selection without touching student selection', async () => {
  const identity = { kind: 'school' }, connectionId = randomUUID(), pinId = randomUUID();
  const choice = { connection: { connectionId } };
  const base = { selection: {
    read: async () => { throw new Error('student selection must not be read'); },
    pin: async () => { throw new Error('student selection must not be pinned'); },
  } };
  const selection = {
    read: async () => ({ version: 1, selected: choice, options: [] }),
    async pin(who, id, version) {
      assert.equal(who, identity); assert.equal(id, pinId); assert.equal(version, 1);
      return { choice };
    },
  };
  const gateway = teacherChatGateway(base, selection);
  assert.deepEqual(await gateway.selection.read(identity), { version: 1, selected: choice, options: [] });
  assert.deepEqual(await gateway.selection.pin(identity, pinId, 1), { choice });
  const unavailable = teacherChatGateway(base, { ...selection, read: async () => ({ version: 1, selected: null, options: [] }) });
  await assert.rejects(unavailable.selection.read(identity), { code: 'teacher-model-unavailable' });
});

test('the product HTTP boundary rejects old Agent contracts and authenticates a connected subject before session routing', async t => {
  let entry, forwarded = 0, selected = 0, items = [];
  const server = createServer((request, response) => void entry(request, response));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const endpoint = `http://127.0.0.1:${server.address().port}`, connectionId = randomUUID();
  const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'school', name: '当前学校学生' };
  const environment = { environmentId: randomUUID(), installationId: randomUUID(), clientNamespace: randomUUID(), profile: 'local',
    services: [{ endpoint }] };
  const client = { async list() { return [{ key: 'school:' + connectionId, identity }]; }, async account() { return null; },
    async start() {}, async complete() {}, async forward() { forwarded++; return { wrongOwner: true }; } };
  const headers = { 'x-xj-space': 'school:' + connectionId, 'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.') };
  entry = createLearningEntry({ environment, administratorToken: 'synthetic-control', client });
  const old = await fetch(endpoint + '/api/learning/agent-sessions', { headers: { ...headers, 'x-xj-agent-contract': '1' } });
  assert.deepEqual(await old.json(), { error: 'incompatible' });
  assert.equal(forwarded, 0);
  entry = createLearningEntry({ environment, administratorToken: 'synthetic-control', client, async agentSessions(who) {
    assert.deepEqual(who, identity); selected++;
    return { sessions: { async list() { return items; } } };
  } });
  const wrong = await fetch(endpoint + '/api/learning/agent-sessions', { headers: { ...headers,
    'x-xj-agent-contract': '3', 'x-xj-expected-subject': randomUUID() } });
  assert.equal(wrong.status, 403);
  assert.equal(selected, 0);
  const current = await fetch(endpoint + '/api/learning/agent-sessions', { headers: { ...headers, 'x-xj-agent-contract': '3' } });
  assert.equal(current.status, 200);
  assert.deepEqual(await current.json(), { items: [] });
  assert.equal(selected, 1);
  assert.equal(forwarded, 0);
  const now = new Date().toISOString();
  items = Array.from({ length: 12 }, () => ({ sessionId: randomUUID(), requestId: randomUUID(), identity,
    scenario: 'student-assistant', title: '反馈', pinned: false, archived: false, deleted: false, state: 'ready',
    createdAt: now, updatedAt: now, readyAt: now, owner: { version: 1, connectionId, installationId: environment.installationId,
      target: { environmentId: identity.environmentId, serviceId: randomUUID(), unit: 'teaching-agent', endpoint,
        protocolVersion: 1, capabilities: ['agent.sessions.v3'] } } }));
  for (const encoding of ['gzip', 'gzip;q=0, *;q=1']) {
    const result = await fetch(endpoint + '/api/learning/agent-sessions', {
      headers: { ...headers, 'x-xj-agent-contract': '3', 'accept-encoding': encoding },
    });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('content-encoding'), encoding === 'gzip' ? 'gzip' : null);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.get('vary'), 'Accept-Encoding');
    assert.deepEqual(await result.json(), { items });
  }
});

test('the connected teacher workbench can submit a response to its own pending design question', async t => {
  const connectionId = randomUUID(), sessionId = randomUUID(), questionId = randomUUID(), requestId = randomUUID(), turnId = randomUUID();
  const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'school', name: '教师' };
  let entry, scenario = 'teacher-assistant', writes = 0;
  const server = createServer((request, response) => void entry(request, response));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const environment = { environmentId: randomUUID(), installationId: randomUUID(), clientNamespace: randomUUID(), profile: 'local', services: [{ endpoint }] };
  const key = 'school:' + connectionId;
  entry = createLearningEntry({ environment, administratorToken: 'test-only', client: { list: async () => [{ key, identity }] },
    authorizeTeacher: async () => {}, async agentSessions() { return {
      sessions: { async read(who, id) { assert.deepEqual(who, identity); assert.equal(id, sessionId); return { scenario }; } },
      async agent() { return { async answerQuestion(who, id, input) {
        assert.deepEqual(who, identity); assert.equal(id, sessionId); assert.equal(input.answer.text, '提交后提示');
        writes++; return { requestId, questionId, questionVersion: 2, turnId, status: 'accepted', reason: 'answered' };
      } }; },
    }; } });
  const headers = { 'content-type': 'application/json', 'x-xj-teacher-agent': '1', 'x-xj-agent-contract': '3', 'x-xj-space': key,
    'x-xj-namespace': environment.clientNamespace, 'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.') };
  const respond = () => fetch(endpoint + '/api/learning/agent-sessions/' + sessionId + '/waits/' + questionId + '/responses',
    { headers, method: 'POST', body: JSON.stringify({ requestId, questionId, expectedVersion: 1, answer: { kind: 'text', text: '提交后提示' } }) });
  assert.equal((await respond()).status, 200);
  scenario = 'student-assistant';
  assert.equal((await respond()).status, 403);
  assert.equal(writes, 1);
});

test('the school honors explicit teacher course grants on its connected detail route', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xj-teacher-grants-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const identity = { kind: 'school', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const allowed = randomUUID(), releaseId = randomUUID();
  let entry, reads = 0;
  const server = createServer((request, response) => void entry(request, response));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  entry = createLearningEntry({
    environment: { ...identity, profile: 'school', services: [{ endpoint }] },
    target: { environmentId: identity.environmentId, serviceId: randomUUID(), version: 1 },
    administratorToken: 'synthetic-control',
    spaces: { async authenticate(_token, kind) { assert.equal(kind, 'connection'); return identity; },
      async hasMemberPermission() { return true; } },
    courses: { teacherPublished() { return { async release() { reads++; return { releaseId }; } }; } },
    async authorizeTeacherCourse(who, courseId) {
      if (!(await teacherCourseGrants(root, who)).has(courseId)) throw new StorageError('forbidden');
    },
  });
  const detail = (courseId = allowed) => fetch(endpoint + '/api/learning/manage/teacher-course-read', {
    method: 'POST', headers: { authorization: 'Bearer synthetic-connection', 'content-type': 'application/json' },
    body: JSON.stringify({ courseId, releaseId }),
  });
  const write = grants => writeFile(join(root, 'teacher-chat.json'), JSON.stringify({
    grants, budget: { maxSteps: 4, maxToolCalls: 4, maxInputTokens: 4000, maxOutputTokens: 1000,
      maxCallMs: 1000, hardDeadlineMs: 10000 },
  }));
  assert.equal((await detail()).status, 403);
  const unassigned = randomUUID();
  await write([
    { spaceId: identity.spaceId, principalId: identity.principalId, courseId: allowed },
    { spaceId: identity.spaceId, principalId: randomUUID(), courseId: unassigned },
    { spaceId: randomUUID(), principalId: identity.principalId, courseId: randomUUID() },
  ]);
  assert.equal((await detail(unassigned)).status, 403);
  assert.deepEqual(await (await detail()).json(), { releaseId });
  await write([]);
  assert.equal((await detail()).status, 403);
  assert.equal(reads, 1);
});

test('the browser session snapshot projects away kernel assembly, source tracing and metering', async () => {
  const environmentId = randomUUID(), serviceId = randomUUID();
  const identity = { environmentId, spaceId: randomUUID(), principalId: randomUUID(), kind: 'personal', name: '学生' };
  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID(), attemptId = randomUUID(), toolCallId = randomUUID();
  const now = new Date().toISOString();
  const session = { sessionId, requestId: randomUUID(), identity, scenario: 'student-assistant',
    owner: { version: 1, connectionId: randomUUID(), installationId: randomUUID(),
      target: { environmentId, serviceId, unit: 'teaching-agent', endpoint: 'http://127.0.0.1:1', protocolVersion: 1,
        capabilities: ['agent.sessions.v3'] } },
    title: null, pinned: false, archived: false, deleted: false, state: 'ready', createdAt: now, updatedAt: now, readyAt: now };
  const snapshot = {
    session: { sessionId, identity, scenario: 'student-assistant', createdAt: now }, automaticWakeBlocked: 'maintenance-secret',
    turns: [{ turnId, sessionId, requestId: randomUUID(), trigger: 'user', originNotificationId: null, state: 'completed',
      reason: '', ownerInstanceId: 'secret-owner', createdAt: now, updatedAt: now, completedAt: now }],
    inputs: [],
    steps: [{ stepId, turnId, stepNo: 1, state: 'completed', createdAt: now, updatedAt: now, completedAt: now,
      snapshot: { systemDigest: 'secret-system', attemptContexts: { [attemptId]: { materials: [{ owner: 'secret-owner' }] } } } }],
    attempts: [{ attemptId, stepId, attemptNo: 1, state: 'completed', requestRef: randomUUID(), responseRef: randomUUID(),
      usage: { state: 'final', inputTokens: 99, outputTokens: 10 }, reserved: { inputTokens: 111, outputTokens: 22 },
      error: 'secret-error', createdAt: now, updatedAt: now }],
    toolCalls: [{ toolCallId, stepId, callIndex: 0, nativeCallId: 'call-secret', name: 'read_result',
      input: { requestId: randomUUID(), owner: 'secret-owner' }, executionMode: 'foreground', state: 'closed',
      result: { kind: 'completed', outcome: 'success', summary: '公开摘要', data: { secret: 'secret-result' }, resultRef: randomUUID() },
      taskId: null, createdAt: now, updatedAt: now }],
    questions: [],
    notifications: [{ notificationId: randomUUID(), sessionId, originTurnId: turnId, taskId: 'task-1', taskVersion: 'v1',
      terminalStatus: 'success', summary: '完成', resultRef: 'secret-notification', state: 'adopted', consumedByStepId: stepId, createdAt: now }],
  };
  const projected = await routeAgentSessions({
    sessions: { list: async () => [], create: async () => { throw new Error('unused'); },
      read: async () => session, update: async () => { throw new Error('unused'); }, workspace: async () => { throw new Error('unused'); } },
    async agent() { return { sessionSnapshot: async () => snapshot }; },
  }, identity, `agent-sessions/${sessionId}/snapshots/${turnId}`, 'GET', undefined, '', '3');
  assert.deepEqual(projected.steps[0].snapshot, {});
  assert.equal(projected.automaticWakeBlocked, null);
  assert.equal(projected.attempts[0].requestRef, null);
  assert.equal(projected.attempts[0].usage.state, 'unknown');
  assert.equal(projected.toolCalls[0].input && Object.keys(projected.toolCalls[0].input).length, 0);
  assert.equal(projected.toolCalls[0].result.data, undefined);
  assert.equal(projected.notifications[0].resultRef, null);
  assert.doesNotMatch(JSON.stringify(projected), /secret-/);
});

test('teacher home sessions stay apart from course and student conversations', async () => {
  const identity = { kind: 'school', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), name: '教师' };
  const now = new Date().toISOString();
  const owner = { version: 1, connectionId: randomUUID(), installationId: randomUUID(),
    target: { environmentId: identity.environmentId, serviceId: randomUUID(), unit: 'teaching-agent', endpoint: 'http://127.0.0.1:1',
      protocolVersion: 1, capabilities: ['agent.sessions.v3'] } };
  const make = (scenario, courseId) => ({ sessionId: randomUUID(), requestId: randomUUID(), identity, scenario,
    ...(courseId ? { courseId } : {}), title: null, pinned: false, archived: false, deleted: false, state: 'ready',
    createdAt: now, updatedAt: now, readyAt: now, owner });
  const courseId = randomUUID();
  const home = make('teacher-home-assistant'), course = make('teacher-assistant', courseId), student = make('student-assistant');
  const items = [home, course, student];
  let created;
  const host = {
    materials: async () => ({
      personal: { list: async (_who, scope) => [{ scope, kind: 'text' }] },
      pdf: { list: async () => [] },
    }),
    sessions: { list: async () => items, create: async (_identity, input) => {
      created = { ...make(input.scenario, input.courseId), sessionId: input.sessionId, requestId: input.requestId };
      if (created.scenario === 'teacher-home-assistant' && created.courseId) throw new StorageError('invalid');
      return created;
    }, read: async (_identity, id) => items.find(item => item.sessionId === id) ?? (() => { throw new StorageError('missing') })(),
    update: async () => { throw new Error('unused'); }, workspace: async () => { throw new Error('unused'); } },
  };
  const route = (search, method = 'GET', body) => routeAgentSessions(host, identity, 'agent-sessions', method, body, search, '3', true);
  const listed = await route('?home=1');
  assert.deepEqual(listed.items.map(item => item.sessionId), [home.sessionId]);
  const perCourse = await route('?courseId=' + courseId);
  assert.deepEqual(perCourse.items.map(item => item.sessionId), [course.sessionId]);
  await assert.rejects(route(''), { code: 'invalid' });
  await assert.rejects(route('', 'POST', { requestId: randomUUID(), sessionId: randomUUID(), scenario: 'student-assistant' }),
    { code: 'forbidden' });
  const session = randomUUID();
  const accepted = await route('', 'POST', { requestId: randomUUID(), sessionId: session, scenario: 'teacher-home-assistant' });
  assert.equal(accepted.scenario, 'teacher-home-assistant');
  assert.equal(accepted.sessionId, session);
  const read = id => routeAgentSessions(host, identity, 'agent-sessions/' + id, 'GET', undefined, '', '3', true);
  assert.equal((await read(home.sessionId)).scenario, 'teacher-home-assistant');
  await assert.rejects(read(student.sessionId), { code: 'forbidden' });
  const listedMaterials = await routeAgentSessions(host, identity, `agent-sessions/${home.sessionId}/materials`, 'GET', undefined, '', '3', true);
  assert.deepEqual(listedMaterials, [{ scope: { kind: 'session', sessionId: home.sessionId }, kind: 'text' }]);
});
