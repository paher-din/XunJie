import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createFileBackend, openStorage, provisionStorage } from '@xunjie/storage';
import { activitySchema, composeStudentProfileDocument, parseStudentProfileDocument } from '@xunjie/contracts/learning-data';
import { learningMigrations } from '@xunjie/learning-space/learning-data';
import { createWorkspaceAssistant } from '@xunjie/agents/workspace-assistant/index';
import { createStudentAssistant } from '@xunjie/agents/student-assistant/index';
import { toolMaterial } from '@xunjie/agent-runtime/context';
import { createStudentProfiles } from '../../learning-space/dist/learning-data/student-profiles.js';
import { createWorks } from '../../learning-space/dist/learning-data/works.js';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { analyzeProfile, createStudentProfileAnalyzer, profileModel, ProfileInputOverLimit } from '../dist/student-profile-analyzer.js';
import { recordProfileConversation } from '../dist/student-profile-conversation.js';
import { createLearningMarkdownFiles } from '../dist/student-profile-markdown.js';
import { createLearningEntry } from '../dist/learning-http/index.js';
import { profileMaterials, studentAgentEvidence, studentProfileMaterials } from '../dist/student-profile-context.js';
import { aluCoursePackage } from '../../../components/alu-experiment/package.mjs';

const agentMarkdown = '## 从观察到独立推导\n\n证据有限，先用当前任务确认。 [本机001/L001]\n\n可让学生换一个用例先作预测。';
const platformFacts = '- 解释发生在获得反馈之后，独立推导仍待确认。 [本机001/L001]';
const courseDocument = section => `## 课程学习总览\n\n${section} [本机001/L001]`;
const platformProfessional = section => `## 代码实现\n\n${section} [本机001/L001]\n\n## 逻辑推理\n\n现有记录不足以判断这一项。\n\n## 验证能力\n\n现有记录不足以判断这一项。`;
const platformDocument = section => `## 学生平台画像总览\n\n已有观察。\n\n${platformProfessional(section)}`;
const platformAgent = platformProfessional('把已给规则落实到实现时，仍需要检查例外条件。');

test('the portrait view reads only the bound school subject on the local device', async t => {
  const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'school', name: '学生' };
  const spaceKey = `school:${randomUUID()}`, namespace = randomUUID();
  let connected = true, reads = 0, restored;
  const view = { platform: null, courses: [] };
  const courseId = randomUUID();
  const target = { kind: 'course', courseId };
  const history = { target, latestVersion: 2, effectiveVersion: 1, versions: [
    { version: 2, submissionLabel: '本机002', courseName: '数字逻辑', publishedAt: new Date().toISOString(),
      studentMarkdown: '## 课程学习总览\n\n最新学生版', professionalMarkdown: '## 学习观察\n\n最新专业版' },
    { version: 1, submissionLabel: '本机001', courseName: '数字逻辑', publishedAt: new Date().toISOString(),
      studentMarkdown: '## 课程学习总览\n\n旧学生版', professionalMarkdown: '## 学习观察\n\n旧专业版' },
  ] };
  const restoreResult = { requestId: randomUUID(), target, restoredVersion: 1, latestVersion: 2, effectiveVersion: 1,
    restoredAt: new Date().toISOString() };
  const server = createServer((request, response) => void handle(request, response));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const handle = createLearningEntry({
    environment: { profile: 'local', environmentId: randomUUID(), clientNamespace: namespace, services: [{ endpoint }] },
    client: { async list() { return connected ? [{ key: spaceKey, identity }] : []; } },
    async readStudentProfiles(who) { assert.equal(who, identity); reads++; return view; },
    async studentProfileHistory(who, value) { assert.equal(who, identity); assert.deepEqual(value, target); return history; },
    async restoreStudentProfile(who, value) { assert.equal(who, identity); restored = value; return restoreResult; },
  });
  const fetchView = (extra = {}, method = 'GET') => fetch(`${endpoint}/api/learning/student-profiles`, { method, headers: {
    'x-xj-space': spaceKey, 'x-xj-namespace': namespace,
    'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.'), ...extra,
  } });
  const response = await fetchView();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), view);
  for (const headers of [{ 'x-xj-space': 'personal' }, { 'x-xj-expected-subject': randomUUID() },
    { 'x-xj-namespace': randomUUID() }, { 'x-xj-teacher-agent': '1' }]) {
    assert.equal((await fetchView(headers)).status, 403);
  }
  assert.equal((await fetchView({}, 'POST')).status, 403);
  const historyResponse = await fetch(`${endpoint}/api/learning/student-profile-history?scope=course&courseId=${courseId}`, { headers: {
    'x-xj-space': spaceKey, 'x-xj-namespace': namespace,
    'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.'),
  } });
  assert.equal(historyResponse.status, 200);
  assert.deepEqual(await historyResponse.json(), history);
  const restoreInput = { requestId: restoreResult.requestId, target, version: 1 };
  const restoreResponse = await fetch(`${endpoint}/api/learning/student-profile-restore`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-xj-space': spaceKey, 'x-xj-namespace': namespace,
      'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.') },
    body: JSON.stringify(restoreInput) });
  assert.equal(restoreResponse.status, 200);
  assert.deepEqual(await restoreResponse.json(), restoreResult);
  assert.deepEqual(restored, restoreInput);
  connected = false;
  assert.equal((await fetchView()).status, 403);
  assert.equal((await fetch(`${endpoint}/api/learning/student-profile-history?scope=course&courseId=${courseId}`, { headers: {
    'x-xj-space': spaceKey, 'x-xj-namespace': namespace,
    'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.'),
  } })).status, 403);
  assert.equal(reads, 1);
});

test('profile batches freeze one workspace, resume their stage and send separate complete profile inputs', { timeout: 120_000 }, async t => {
  const pg = await nativeFixture();
  t.after(() => pg.close());
  const owner = { environmentId: randomUUID(), serviceId: randomUUID() };
  const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), kind: 'school', name: '学生' };
  const root = join(pg.root, 'profiles');
  const provision = { admin: pg.admin, owner, password: randomUUID() };
  const prior = [...learningMigrations.filter(migration => migration.version < 45),
    ...learningMigrations.filter(item => item.version === 47 || item.version === 48).map(({ formerVersion, ...migration }) => ({ ...migration, version: formerVersion }))];
  const backend = createFileBackend({ id: 'profiles', root });
  const oldBinding = await provisionStorage({ ...provision, migrations: prior });
  const old = await openStorage({ binding: oldBinding, migrations: prior, backend });
  await old.request({ requestId: randomUUID(), fingerprint: randomUUID() }, async tx => {
    await tx.query('INSERT INTO student_profile_preferences(subject_key,markdown,processed) VALUES($1,$2,0)',
      ['preserved-subject', '原有学习偏好']);
    return null;
  });
  await old.participant().closeWrites();
  await old.participant().closeDispatch();
  await old.close();
  const binding = await provisionStorage({ ...provision, migrations: learningMigrations });
  const options = { binding, migrations: learningMigrations, backend };
  let storage = await openStorage(options);
  t.after(() => storage.close());
  await storage.participant().resume();
  assert.equal((await storage.read('SELECT markdown FROM student_profile_preferences WHERE subject_key=$1', ['preserved-subject']))
    .rows[0].markdown, '原有学习偏好');
  const firstCourseId = randomUUID();
  const make = (courseId, courseName, taskTitle) => activitySchema.parse({ identity, activityId: randomUUID(), target: { ...owner, version: 1 },
    goal: taskTitle, question: '', references: [], status: 'open', createdAt: new Date().toISOString(),
    course: { associationId: randomUUID(), courseId, courseName, taskTitle, taskId: randomUUID(), releaseId: randomUUID(),
      contentDigest: 'a'.repeat(64), objectives: ['完成任务'], requirements: '解释结果', materials: [], starterWorks: [], capabilities: [],
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } } });
  const alu = make(firstCourseId, '数字逻辑', 'ALU'), counter = make(firstCourseId, '数字逻辑', '计数器');
  const programming = make(randomUUID(), '程序设计', '数组');
  const activities = [alu, counter, programming];
  for (const entry of activities) await storage.request({ requestId: randomUUID(), fingerprint: randomUUID() }, async tx => {
    await tx.query('INSERT INTO activities VALUES($1,$2,$3,$4,$5)',
      [entry.activityId, identity.environmentId, identity.spaceId, identity.principalId, JSON.stringify(entry)]);
    return null;
  });
  const access = async (_, id) => activities.find(activity => activity.activityId === id);
  let profiles = createStudentProfiles(storage, access);
  const at = new Date().toISOString();
  const event = (key, text) => ({ key, at, kind: '学生预测', fields: { text, f: '0000', installationId: 'excluded' } });
  const fix = async activity => {
    const input = { requestId: randomUUID(), releaseId: activity.course.releaseId };
    await profiles.fix(identity, activity.activityId, input);
    return input;
  };
  const receipt = (activity, input, n, seconds) => ({ version: 1, state: 'accepted', requestId: input.requestId, submissionId: randomUUID(),
    courseSubmissionNumber: n, receivedAt: new Date(Date.parse(at) + seconds * 1000).toISOString(), contentDigest: 'a'.repeat(64),
    scope: { environmentId: identity.environmentId, spaceId: identity.spaceId, principalId: identity.principalId, activityId: activity.activityId },
    course: { courseId: activity.course.courseId, taskId: activity.course.taskId, releaseId: activity.course.releaseId, contentDigest: 'a'.repeat(64) } });
  await profiles.append(alu, [event('first', 'first evidence')]);
  await profiles.append(counter, [event('counter', 'counter evidence')]);
  const first = await fix(alu), accepted = receipt(alu, first, 1, 1);
  await profiles.append(alu, [event('later', 'after cutoff')]);
  assert.deepEqual(await profiles.fix(identity, alu.activityId, first), { ordinal: 1 });
  await profiles.accept(identity, alu.activityId, accepted);
  await profiles.accept(identity, alu.activityId, accepted);
  const second = await fix(counter), secondReceipt = receipt(counter, second, 2, 3);
  await profiles.accept(identity, counter.activityId, secondReceipt);

  const third = await fix(programming);
  await profiles.accept(identity, programming.activityId, receipt(programming, third, 1, 2));
  const calls = [], studentCalls = [];
  const model = { fits: () => true, async run(key, prompt, messages) {
    if (key.endsWith(':evidence')) return platformFacts;
    const platform = key.includes(':platform:');
    if (key.endsWith(':student')) {
      studentCalls.push({ key, prompt, messages });
      assert.equal(messages.length, 1);
      assert.ok(messages[0].includes(platform ? platformAgent : agentMarkdown));
      assert.doesNotMatch(messages[0], /first evidence|after cutoff/);
      return platform ? platformDocument('平台教学画像') : courseDocument('完整教学画像');
    }
    calls.push({ key, prompt, messages });
    return platform ? platformAgent : agentMarkdown;
  } };
  const signal = AbortSignal.timeout(20_000);
  const process = async () => {
    const batch = await profiles.pending();
    assert.ok(batch);
    await profiles.publish(batch, await analyzeProfile(profiles, batch, model, signal));
    return batch;
  };
  assert.equal((await process()).requestId, first.requestId);
  assert.equal(calls[0].messages.length, 4);
  assert.match(calls[0].messages[3], /first evidence/);
  assert.match(calls[0].messages[3], /0000/);
  assert.doesNotMatch(calls[0].messages[3], /counter evidence|after cutoff|installationId/);
  assert.ok((await profiles.read(alu)).course);
  assert.equal((await profiles.read(alu)).courseAgent, undefined);
  assert.match((await profiles.read(alu)).course.markdown, /^# 专业版\n[\s\S]+\n# 学生可见版\n/);
  assert.equal(parseStudentProfileDocument((await profiles.read(alu)).course.markdown).agent, agentMarkdown);
  assert.equal((await profiles.read(alu)).platform, undefined);
  const sessionInputId = randomUUID();
  const scenario = createWorkspaceAssistant({ workspace: async () => alu, learning: { open: async () => alu },
    studentProfileMaterials: activity => studentProfileMaterials(profiles, activity) });
  const scenarioInput = { identity, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(), inputIds: [sessionInputId],
    sessionState: { workspaceInputs: [{ inputId: sessionInputId, action: { requestId: randomUUID(), scope: accepted.scope,
      receiver: { receiverId: 'teaching-agent', location: 'local', kind: 'question' },
      draft: { token: randomUUID(), question: '我应该先做哪一步？', references: [], bases: [] }, works: [], evidence: [] } }] } };
  assert.notEqual(identity.environmentId, owner.environmentId);
  const promptContext = await scenario.context(scenarioInput);
  assert.equal(promptContext.materials.some(item => item.source.kind === 'student-profile'), false);
  const readProfile = async (scope, scene = scenario, input = scenarioInput) => {
    const tool = (await scene.tools(input)).find(item => item.definition.name === `read_student_${scope}_profile`);
    assert.ok(tool);
    const toolCallId = randomUUID();
    const result = await tool.execute({ input: {} }, { identity: input.identity, sessionId: input.sessionId,
      turnId: input.turnId, toolCallId, assertActive: async () => {} });
    const sources = toolMaterial({ name: tool.definition.name, toolCallId, nativeCallId: toolCallId, state: 'closed', result })
      .map(({ sourceId, source, label }) => ({ sourceId, source, label }));
    return { result, history: { id: toolCallId, role: 'user', text: result.summary, version: 1, turnId: input.turnId,
      kind: 'tool-result', toolName: tool.definition.name, toolOutcome: result.outcome, sources } };
  };
  const afterRead = (history, input = scenarioInput) => ({ ...input, sessionState: { ...input.sessionState, history } });
  const courseRead = await readProfile('course');
  assert.equal(courseRead.result.outcome, 'success');
  assert.doesNotMatch(JSON.stringify(courseRead.result), /先用当前任务确认|完整教学画像/);
  const courseContext = await scenario.context(afterRead([courseRead.history]));
  const courseProfile = courseContext.materials.find(item => item.source.kind === 'student-profile');
  assert.ok(courseProfile.content.includes(agentMarkdown));
  assert.ok(courseProfile.content.includes(courseDocument('完整教学画像')));
  assert.equal(courseProfile.citationAllowed, false);
  assert.doesNotMatch(JSON.stringify(courseContext), /first evidence/);
  await assert.rejects(scenario.context({ ...scenarioInput, identity: { ...identity, principalId: randomUUID() } }), { code: 'forbidden' });
  const priorReply = { id: 'old-tutoring-reply', version: 1, role: 'assistant', text: '此前的建议',
    sources: [{ sourceId: 'student-tutoring:' + alu.activityId, source: { kind: 'student-tutoring', activityId: alu.activityId }, label: '旧辅导画像' }] };
  const unrecoverable = await scenario.authorizeHistory(scenarioInput, [priorReply]);
  assert.equal(unrecoverable.some(entry => entry.id === priorReply.id), false);
  await storage.close(); storage = await openStorage(options); profiles = createStudentProfiles(storage, access);
  assert.equal((await process()).state, 'platform');
  const platformRead = await readProfile('platform');
  const profileBodies = context => context.materials.filter(item => item.source.kind === 'student-profile');
  const platformOnly = profileBodies(await scenario.context(afterRead([platformRead.history])));
  assert.equal(platformOnly.length, 1);
  assert.ok(platformOnly[0].content.includes(platformAgent) && platformOnly[0].content.includes(platformDocument('平台教学画像')));
  assert.deepEqual(profileBodies(await scenario.context(afterRead([courseRead.history, platformRead.history])))
    .map(item => item.source.profileKey), [alu.course.courseId, 'platform']);
  const homeInput = { ...scenarioInput, sessionId: randomUUID(), turnId: randomUUID(),
    identity: { ...identity, kind: 'personal' }, sessionState: {}, originInput: { text: '你好，你看一下我的画像' } };
  let boundStudent = identity;
  const home = createStudentAssistant({ tools: async () => [], studentProfiles: (input, keys) =>
    profileMaterials(profiles, boundStudent, { sessionId: input.sessionId }, keys ?? [alu.course.courseId, 'platform']) });
  const homeBefore = await home.context(homeInput);
  assert.match(homeBefore.system, /「看一下我的画像」时先调用 read_student_platform_profile/);
  assert.deepEqual(profileBodies(homeBefore), []);
  for (const scope of ['course', 'platform']) {
    const lookup = await readProfile(scope, home, homeInput);
    assert.equal(lookup.result.outcome, 'success');
    const after = afterRead([lookup.history], homeInput);
    assert.equal(profileBodies(await home.context(after)).length, 1);
    assert.ok(profileBodies(await home.context(after))[0].content.includes('# 学生可见版'));
    assert.deepEqual(await home.authorizeHistory(after, [lookup.history]), [lookup.history]);
    boundStudent = { ...identity, principalId: randomUUID() };
    assert.deepEqual(profileBodies(await home.context(after)), []);
    assert.equal((await home.authorizeHistory(after, [lookup.history])).some(entry => entry.id === lookup.history.id), false);
    boundStudent = identity;
  }
  const authorizedProfileReply = { ...priorReply, sources: [{ sourceId: courseProfile.sourceId,
    source: courseProfile.source, label: courseProfile.label }] };
  assert.deepEqual(await scenario.authorizeHistory(scenarioInput, [authorizedProfileReply]), [authorizedProfileReply]);
  const nextTurn = afterRead([courseRead.history], { ...scenarioInput, turnId: randomUUID() });
  assert.equal((await scenario.context(nextTurn)).materials.some(item => item.source.kind === 'student-profile'), false);
  const nativeProfile = { ...authorizedProfileReply, id: 'native-source:0' };
  const nextHistory = await scenario.authorizeHistory(nextTurn, [nativeProfile, authorizedProfileReply]);
  assert.deepEqual(nextHistory, [authorizedProfileReply]);
  const { release } = await aluCoursePackage();
  const gatedActivity = activitySchema.parse({ ...alu, course: { ...alu.course,
    components: release.components, helpPolicy: release.helpPolicy } });
  const gatedScenario = createWorkspaceAssistant({ workspace: async () => gatedActivity,
    learning: { open: async () => gatedActivity }, studentProfileMaterials: () => assert.fail('画像含有可能被隐藏的历史结果') });
  const gatedContext = await gatedScenario.context(scenarioInput);
  assert.equal(gatedContext.facts.teachingPhase, 'pending');
  assert.equal(gatedContext.materials.some(item => item.source.kind === 'student-profile'), false);
  assert.equal((await readProfile('course', gatedScenario)).result.outcome, 'error');
  assert.equal((await gatedScenario.authorizeHistory(scenarioInput, [authorizedProfileReply]))
    .some(entry => entry.id === authorizedProfileReply.id), false);
  assert.deepEqual(await studentProfileMaterials(profiles, { ...alu, identity: { ...identity, principalId: randomUUID() } }), []);
  assert.deepEqual(await studentProfileMaterials(profiles, { ...alu, purpose: 'preview' }), []);
  assert.equal(calls[1].messages.length, 4);
  assert.match(calls[1].messages[2], /学生预测.*001\/L001/);
  assert.doesNotMatch(calls[1].messages[2], /first evidence|0000/);
  await process(); await process();
  const pending = await profiles.pending();
  assert.equal(pending.requestId, second.requestId);
  await assert.rejects(analyzeProfile(profiles, pending, { ...model, fits: () => false }, signal), ProfileInputOverLimit);
  assert.equal((await profiles.pending()).requestId, second.requestId);
  await process(); await process();
  assert.match(calls[4].messages[2], /first evidence/);
  assert.doesNotMatch(calls[4].messages[2], /after cutoff/);
  assert.match(calls[4].messages[3], /counter evidence/);
  assert.match(calls[5].messages[1], /从课程学习总览和课程专业版整理的学习行为/);
  assert.match(calls[5].messages[1], /独立推导仍待确认/);
  assert.equal(await profiles.pending(), null);

  const late = await fix(alu), lateReceipt = receipt(alu, late, 3, 4);
  delete lateReceipt.courseSubmissionNumber;
  await profiles.accept(identity, alu.activityId, lateReceipt);
  await profiles.accept(identity, alu.activityId, lateReceipt);
  const legacy = await profiles.pending(lateReceipt.submissionId);
  assert.equal(legacy.submissionLabel, '本机003');
  assert.deepEqual([legacy.first, legacy.last], [2, 2]);
  const modelSettings = [];
  const analyzer = createStudentProfileAnalyzer(profiles, { personal: async () => identity, model: async (_identity, settings) => {
    modelSettings.push(settings);
    return model;
  } });
  await analyzer.runSubmission(identity, lateReceipt.submissionId, { connectionId: randomUUID(), version: 1 }, randomUUID());
  assert.equal(await profiles.submissionState(lateReceipt.submissionId), 'complete');
  assert.match(calls[6].messages[3], /提交：本机003[\s\S]*after cutoff/);
  assert.match(calls[7].messages[2], /提交 本机003/);
  assert.equal(await profiles.settings(identity), null);
  const portrait = await profiles.view(identity);
  assert.equal(portrait.platform.version, 4);
  assert.equal(portrait.platform.submissionLabel, '本机003');
  assert.equal((await profiles.read(alu)).platformAgent, undefined);
  assert.equal(parseStudentProfileDocument((await profiles.read(alu)).platform.markdown).agent, platformAgent);
  const courseTarget = { kind: 'course', courseId: firstCourseId };
  const courseHistory = await profiles.profileHistory(identity, courseTarget);
  assert.equal(courseHistory.latestVersion, 3);
  assert.equal(courseHistory.effectiveVersion, 3);
  assert.deepEqual(courseHistory.versions.map(version => version.version), [3, 2, 1]);
  assert.ok(courseHistory.versions.every(version => version.studentMarkdown === courseDocument('完整教学画像')
    && version.professionalMarkdown === agentMarkdown));
  const platformHistory = await profiles.profileHistory(identity, { kind: 'platform' });
  assert.deepEqual([platformHistory.latestVersion, platformHistory.effectiveVersion], [4, 4]);
  assert.deepEqual(platformHistory.versions.map(version => version.version), [4, 3, 2, 1]);
  const restoreInput = { requestId: randomUUID(), target: courseTarget, version: 1 };
  const restored = await profiles.restore(identity, restoreInput);
  assert.deepEqual([restored.restoredVersion, restored.latestVersion, restored.effectiveVersion], [1, 3, 1]);
  assert.deepEqual(await profiles.restore(identity, restoreInput), restored);
  const restoredHistory = await profiles.profileHistory(identity, courseTarget);
  assert.deepEqual([restoredHistory.latestVersion, restoredHistory.effectiveVersion], [3, 1]);
  assert.equal((await profiles.read(alu)).course.version, 1);
  assert.equal((await profiles.view(identity)).courses.find(course => course.courseId === firstCourseId).version, 3);
  const restoredAgentMaterials = await profileMaterials(profiles, identity, {}, [firstCourseId]);
  assert.equal(restoredAgentMaterials[0].source.version, 1);
  assert.ok(restoredAgentMaterials[0].content.includes('# 专业版\n\n' + agentMarkdown));
  const { platform: originalPlatform, course: originalCourse } = await profiles.read(alu);
  await assert.rejects(profiles.savePresentation(identity, originalPlatform, '能把规则组织成可运行的实现。'), { code: 'conflict' });
  assert.equal((await profiles.view(identity)).platform.markdown, platformDocument('平台教学画像'));
  assert.equal((await profiles.read(alu)).platform.markdown, originalPlatform.markdown);
  assert.equal(portrait.courses.length, 2);
  assert.deepEqual(portrait.courses.find(course => course.courseId === firstCourseId), {
    courseId: firstCourseId, courseName: '数字逻辑', submissionLabel: '本机003', version: 3,
    markdown: courseDocument('完整教学画像'),
  });
  const revisedCourse = '能把多种运算接入同一实现。下一步可用保留模式的用例核对规格覆盖。';
  await assert.rejects(profiles.savePresentation(identity, originalCourse, revisedCourse), { code: 'conflict' });
  const revised = await profiles.view(identity);
  assert.equal(revised.courses.find(course => course.courseId === firstCourseId).markdown, courseDocument('完整教学画像'));
  assert.deepEqual(revised.courses.filter(course => course.courseId !== firstCourseId),
    portrait.courses.filter(course => course.courseId !== firstCourseId));
  assert.equal((await profiles.read(alu)).course.markdown, originalCourse.markdown);
  assert.deepEqual(await profiles.view({ ...identity, principalId: randomUUID() }), { platform: null, courses: [] });

  const sessionId = randomUUID(), questionId = randomUUID(), session = { sessionId, scenario: 'workspace-assistant' };
  const conversation = { sessionId, messages: [
    { messageId: 'student', role: 'user', state: 'settled', text: '原话', createdAt: at },
    { messageId: 'stream', role: 'assistant', state: 'streaming', text: '暂时片段', createdAt: at },
    { messageId: 'answer', role: 'assistant', state: 'settled', text: '可见答复', createdAt: at },
  ], questions: [{ questionId, state: 'answered', version: 2, createdAt: at, updatedAt: at,
    presentation: { question: '去哪了？', options: ['进位', '丢弃'] }, answer: { kind: 'choice', option: '进位' } }] };
  await recordProfileConversation(profiles, session, conversation, alu, identity);
  await recordProfileConversation(profiles, session, conversation, alu, identity);
  const log = await profiles.log(alu.activityId);
  assert.match(log, /原话/);
  assert.match(log, /可见答复/);
  assert.match(log, /丢弃/);
  assert.match(log, /"kind": "choice"/);
  assert.doesNotMatch(log, /暂时片段/);
  assert.equal((log.match(/可见答复/g) ?? []).length, 1);
  assert.deepEqual((await profiles.preferenceInput(identity)).messages.map(item => item.text), ['原话', '可见答复']);

  const works = createWorks(storage, access, true);
  const initialCode = { objectId: randomUUID(), contentId: randomUUID(), name: 'alu.sv', kind: 'code', encoding: 'utf8',
    mediaType: 'text/plain', value: 'assign F = A;\n' };
  const changedCode = { ...initialCode, contentId: randomUUID(), value: 'assign F = A + ;\n' };
  await works.sync(identity, alu.activityId, { requestId: randomUUID(), baseRevision: 0, files: [initialCode] });
  await works.sync(identity, alu.activityId, { requestId: randomUUID(), baseRevision: 1, files: [changedCode] });
  await works.sync(identity, alu.activityId, { requestId: randomUUID(), baseRevision: 2, files: [changedCode] });
  const fullLog = await profiles.log(alu.activityId);
  assert.match(fullLog, /```diff\n[^\n]*\n-assign F = A;\n\+assign F = A \+ ;/);
  assert.equal((fullLog.match(/\+assign F = A \+ ;/g) ?? []).length, 1);
  const markdown = createLearningMarkdownFiles(root, profiles);
  markdown.poll();
  await markdown.drain();
  assert.equal(await readFile(join(root, 'private', 'learning-logs', `${alu.activityId}.md`), 'utf8'), fullLog);
  const portraitDirectory = join(root, 'private', 'student-profiles', legacy.subjectKey);
  assert.equal(await readFile(join(portraitDirectory, `course-${firstCourseId}.md`), 'utf8'), originalCourse.markdown);
  assert.equal(await readFile(join(portraitDirectory, 'platform.md'), 'utf8'), originalPlatform.markdown);

  const automatic = { requestId: randomUUID(), releaseId: alu.course.releaseId };
  const automaticReceipt = receipt(alu, automatic, 4, 5);
  const connection = { connectionId: randomUUID(), version: 1 };
  const preferencesConnection = { connectionId: randomUUID(), version: 1 };
  await profiles.configure(identity, preferencesConnection, randomUUID(), true);
  await profiles.configure(identity, connection, randomUUID());
  assert.deepEqual(await profiles.settings(identity, 'preferences'), preferencesConnection);
  await profiles.configure(identity, connection, randomUUID(), false);
  await profiles.configure(identity, connection, randomUUID());
  assert.deepEqual(await profiles.settings(identity), connection);
  assert.equal(await profiles.settings(identity, 'preferences'), null);
  const [local, duplicate] = await Promise.all([
    profiles.submitLocally(identity, alu.activityId, automatic), profiles.submitLocally(identity, alu.activityId, automatic),
  ]);
  assert.deepEqual(local, duplicate);
  assert.equal(await profiles.submissionState(automatic.requestId), 'course');
  assert.equal(await profiles.submissionState(automaticReceipt.submissionId), undefined);
  await profiles.append(alu, [event('unsubmitted', 'not included after confirmation')]);
  assert.deepEqual(await profiles.submitLocally(identity, alu.activityId, automatic), local);
  const previousCallCount = calls.length;
  const previousModelCount = modelSettings.length;
  analyzer.reconfigure();
  try {
    const deadline = Date.now() + 5000;
    while (await profiles.submissionState(automatic.requestId) !== 'complete' && Date.now() < deadline) {
      analyzer.poll();
      await delay(25);
    }
    assert.equal(await profiles.submissionState(automatic.requestId), 'complete');
    assert.equal(calls.length - previousCallCount, 2);
    assert.equal(studentCalls.length, calls.length);
    assert.deepEqual(modelSettings.slice(previousModelCount), [connection, connection]);
    assert.match(calls[previousCallCount].prompt, /本课程中的学习画像/);
    assert.match(calls[previousCallCount].prompt, /把 Agent 对话放在发生它的学习环节/);
    assert.match(calls[previousCallCount + 1].prompt, /平台能力画像/);
    for (const { prompt } of studentCalls.slice(previousCallCount)) {
      assert.match(prompt, /日志证据简写，学习分析展开/);
      assert.match(prompt, /把会改变结论的证据条件直接写进判断/);
      assert.match(prompt, /避免把未记录的动作写成没有发生/);
    }
    assert.match(studentCalls[previousCallCount].prompt, /模式实验写实际比较、观察现象和可核对的规则/);
    assert.match(calls[previousCallCount].messages[3], /本机004/);
    assert.doesNotMatch(calls[previousCallCount].messages[3], /not included after confirmation/);
    await profiles.accept(identity, alu.activityId, automaticReceipt);
    await profiles.accept(identity, alu.activityId, automaticReceipt);
    assert.equal(await profiles.submissionState(automaticReceipt.submissionId), 'complete');
    assert.equal((await profiles.view(identity)).platform.submissionLabel, '本机004');
    assert.equal((await profiles.view(identity)).platform.markdown,
      parseStudentProfileDocument((await profiles.read(alu)).platform.markdown).student);
    assert.equal((await profiles.view(identity)).courses.find(course => course.courseId === firstCourseId).markdown,
      parseStudentProfileDocument((await profiles.read(alu)).course.markdown).student);
    assert.equal((await profiles.read(alu)).course.version, 4);
    assert.equal((await profiles.profileHistory(identity, courseTarget)).effectiveVersion, 4);
    assert.equal(await profiles.pending(), null);
    assert.deepEqual((await profiles.preferenceInput(identity)).messages.map(item => item.text), ['原话', '可见答复']);
  } finally { await analyzer.pause(); }
});

test('platform professional generation reads course professional evidence and student rewriting reads only its result', async () => {
  const batch = { requestId: 'current', state: 'platform', retryKey: '', activityId: 'activity', courseId: 'logic', subjectKey: 'student',
    courseNumber: 2, submissionLabel: '本机002', first: 73, last: 72, context: { courseName: '数字逻辑', taskTitle: 'ALU' } };
  const versions = [
    { requestId: 'current', profileKey: 'logic', courseName: '数字逻辑', courseNumber: 2, submissionLabel: '本机002',
      markdown: composeStudentProfileDocument({ student: '## 课程学习总览\n\nCOURSE_OVERVIEW\n\n## 课程正文\n\nSTUDENT_ONLY',
        agent: agentMarkdown.replace('证据有限，先用当前任务确认。', '获得提示后解释了结果。独立推导仍待确认。') }) },
    { requestId: 'other', profileKey: 'statistics', courseName: '统计', courseNumber: 1,
      markdown: '## 样本判断\n\n能指出样本范围。\n\nLEGACY_DETAIL' },
    { requestId: 'old', profileKey: 'platform', courseName: '数字逻辑', courseNumber: 1,
      markdown: '# 学生平台画像总览\n\nOLD_DETAIL\n\n## 建模能力\n\nOLD_MODEL_DETAIL' },
  ];
  let messages, sourceMessages;
  const store = { effectiveVersions: async () => versions, log: async () => '' };
  const model = { fits: () => true, run: async (key, _prompt, input) => {
    if (key.endsWith(':evidence')) { sourceMessages = input; return platformFacts; }
    if (key.endsWith(':student')) {
      assert.equal(input.length, 1);
      assert.ok(input[0].includes(platformAgent));
      assert.doesNotMatch(input[0], /STUDENT_ONLY|仍待确认/);
      return platformDocument('已有能力判断。');
    }
    messages = input;
    return platformAgent;
  } };
  const signal = AbortSignal.timeout(1000);
  await analyzeProfile(store, batch, model, signal);
  assert.doesNotMatch(messages[0], /OLD_DETAIL|OLD_MODEL_DETAIL/);
  assert.match(sourceMessages[0], /统计/);
  assert.match(sourceMessages[0], /COURSE_OVERVIEW/);
  assert.doesNotMatch(messages[1], /COURSE_OVERVIEW|STUDENT_ONLY/);
  assert.doesNotMatch(messages[3], /COURSE_OVERVIEW|STUDENT_ONLY/);
  assert.match(messages[1], /含学习记录引用的课程共 1 门/);
  assert.match(messages[1], /仍待确认/);
  assert.doesNotMatch(sourceMessages[0], /STUDENT_ONLY|LEGACY_DETAIL|能指出样本范围/);
  assert.match(messages[2], /本机002 未新增学习记录/);
  assert.match(messages[2], /迁移判断写成待新任务验证的线索/);
  const withSecondCourse = versions.map(item => item.profileKey === 'statistics' ? { ...item,
    markdown: composeStudentProfileDocument({ student: item.markdown, agent: agentMarkdown }) } : item);
  await analyzeProfile({ ...store, effectiveVersions: async () => withSecondCourse }, batch, model, signal);
  assert.match(messages[1], /含学习记录引用的课程共 2 门/);
  assert.doesNotMatch(messages[2], /目前证据来自一门课/);
  await analyzeProfile({ ...store, log: async () => '### L073 · 2026-12-05T00:00:00Z · 批量实验结果\n\nSECRET_REPORT_FIELDS' },
    { ...batch, last: 73 }, model, signal);
  assert.match(messages[2], /批量实验结果.*本机002\/L073/);
  assert.doesNotMatch(messages[2], /SECRET_REPORT_FIELDS/);
  await analyzeProfile(store, batch, { ...model, async run(key, prompt, input) {
    if (key.includes(':evidence')) return `${platformFacts}\n- 原始值为 F=0110。 [本机001/L999]`;
    return model.run(key, prompt, input);
  } }, signal);
  assert.match(messages[1], /独立推导仍待确认/);
  assert.doesNotMatch(messages[1], /F=0110|L999|COURSE_OVERVIEW/);
  const drafts = [];
  const wrong = platformDocument('能使用`temp`，并读到失败结论，发现 481 组反例。')
    .replace('L001', 'L999').replace('## 逻辑推理', '## 学习表现');
  const analytical = platformDocument('你可以从一个容易复现的问题入手，先改变一个条件，再比较结果。');
  const result = await analyzeProfile(store, batch, { ...model, async run(key, prompt, input) {
    if (key.endsWith(':evidence')) return platformFacts;
    drafts.push({ key, prompt, input });
    if (key.endsWith(':professional')) return agentMarkdown;
    if (key.endsWith(':professional-revision')) return platformAgent;
    return key.endsWith(':student') ? wrong : analytical;
  } }, signal);
  assert.equal(result.student, analytical);
  assert.equal(result.agent, platformAgent);
  assert.equal(drafts.length, 4);
  assert.match(drafts[1].key, /professional-revision$/);
  assert.match(drafts[1].prompt.split('【本次重写要求】').at(-1), /代码实现.*逻辑推理.*验证能力/);
  assert.match(drafts[3].key, /student-revision$/);
  const studentRevision = drafts[3].prompt.split('【本次重写要求】').at(-1);
  assert.match(studentRevision, /代码实现.*逻辑推理.*验证能力/);
  assert.match(studentRevision, /替换成平台能力判断/);
  assert.match(studentRevision, /照录专业版的完整证据引用/);
  assert.equal(drafts[3].input.length, 1);
  assert.ok(drafts[3].input[0].includes(platformAgent));
  assert.match(drafts[3].input[0], /本次请优先修正以下问题/);
});

test('historical professional evidence remains available to the analyzer', () => {
  const agent = {
    version: 1,
    summary: '还需要在新进位情境中确认独立推导。',
    observations: [{ statement: '看到结果并获得提示后解释了低位保留规则。',
      conditions: '仅在已获得提示时观察到。', basis: 'needs-confirmation', evidence: ['[本机001/L003–L005]'] }],
    guidance: [{ trigger: '遇到同类进位题', action: '先请学生写出保留位与进位信号，再运行核对。',
      evidence: ['[本机001/L003–L005]'], avoid: '学生已给出完整推导时不要先讲答案。' }],
  };
  const context = studentAgentEvidence('# 课程学习总览\n\n学生画像正文。', JSON.stringify(agent));
  assert.match(context, /仍待确认/);
  assert.match(context, /先请学生写出保留位与进位信号/);
  assert.doesNotMatch(context, /学生画像正文/);
  const legacyMarkdown = '## 学习观察\n\n- 提示后解释了进位。 [本机001/L003]\n\n## 教学参考\n\n暂无有依据的教学建议。';
  const legacy = studentAgentEvidence(composeStudentProfileDocument({ student: '学生画像正文。', agent: legacyMarkdown }));
  assert.match(legacy, /提示后解释了进位/);
  assert.doesNotMatch(legacy, /学生画像正文/);
  assert.equal(studentAgentEvidence('# 课程学习总览\n\n旧版学生画像。'), undefined);
});

test('course history fits intact batches by recency and then oldest, and sends them in submission order', async () => {
  const last = { requestId: 'new', state: 'course', retryKey: '', activityId: 'a5', courseId: 'c', subjectKey: 's', courseNumber: 5,
    first: 1, last: 1, context: { courseName: '课程', taskTitle: '任务' } };
  const history = [1, 2, 3, 4].map(n => ({ ...last, activityId: `a${n}`, courseNumber: n }));
  const store = { effectiveVersions: async () => [], history: async () => history, log: async id => `evidence from ${id}` };
  const model = { fits: (_prompt, messages) => (messages[2]?.match(/evidence from/g) ?? []).length <= 2,
    async run(key, _prompt, messages) {
      if (key.endsWith(':student')) return `${courseDocument('检查覆盖 4096 组输入，共有 481 条反例。')}\n\n## Agent 对话中的位数修正\n\n收到提示。`;
      if (key.endsWith(':student-revision')) {
        assert.equal(messages.length, 1);
        assert.ok(messages[0].includes(agentMarkdown));
        assert.match(_prompt, /保留理解学科差异所必需的细节/);
        assert.match(_prompt, /把 Agent 对话并入/);
        return courseDocument('四位结果与第五位进位需要分别核对，才能看出错误发生在换算还是规则理解。');
      }
      assert.match(messages[2], /已载入：001、004/);
      assert.match(messages[2], /因容量未载入：002、003/);
      assert.ok(messages[2].indexOf('evidence from a1') < messages[2].indexOf('evidence from a4'));
      assert.match(messages[3], /evidence from a5/);
      return agentMarkdown;
    } };
  assert.deepEqual(await analyzeProfile(store, last, model, AbortSignal.timeout(1000)), {
    student: courseDocument('四位结果与第五位进位需要分别核对，才能看出错误发生在换算还是规则理解。'),
    agent: agentMarkdown,
  });
});

test('an invalid professional profile cannot be used to generate a student profile', async () => {
  const batch = { requestId: 'fallback', state: 'course', retryKey: '', activityId: 'activity', courseId: 'course', subjectKey: 'student',
    courseNumber: 1, first: 1, last: 1, context: { courseName: '课程', taskTitle: '任务' } };
  const store = { effectiveVersions: async () => [], history: async () => [], log: async () => '学生完成实现。' };
  let calls = 0;
  await assert.rejects(analyzeProfile(store, batch, {
    fits: () => true,
    async run(key) {
      assert.match(key, /professional/);
      calls++;
      if (calls === 1) return '## 学习观察\n\n- 解释了已知结果。 [本机001/L001]\n\n## 教学参考\n\n暂无有依据的教学建议。';
      return `${agentMarkdown}\n\n## 验证能力\n\n已能独立设计实验。`;
    },
  }, AbortSignal.timeout(1000)), { name: 'Error' });
  assert.equal(calls, 2);
});

test('profile generation pins direct text where supported and preserves output capacity otherwise', async () => {
  const connectionId = randomUUID(), version = 1;
  const completed = { state: 'completed', physicalRequestEnded: true, text: '画像' };
  const connection = { connectionId, version, enabled: true, hasCredential: true, adapterState: 'ready', baseUrl: 'https://api.deepseek.com',
    modelId: 'deepseek-flash', protocol: 'chat-completions', contextWindow: 100_000, maxOutputTokens: 65_536, reasoningEffort: 'high' };
  let output, source, effort;
  const selection = { pinSource: async (_, _pin, _version, route) => {
    effort = route.reasoningEffort;
    return { choice: { connection: { ...connection, reasoningEffort: route.reasoningEffort } } };
  } };
  const models = { list: async () => [connection], selection, segments: { create: async (_, input) => { source = input.source; },
    read: async () => ({ sequence: 1 }), close: async () => {} },
    checks: { receive: async (_, attempt) => { output = attempt.limits.maxOutputTokens; return completed; } } };
  const run = async () => (await profileModel(models, {}, { connectionId, version }))
    .run('synthetic-profile', '系统指令', ['学习材料'], AbortSignal.timeout(1000));
  assert.equal(await run(), '画像');
  assert.equal(output, 4096);
  assert.ok(source.pinId);
  assert.equal(effort, 'none');
  connection.reasoningLevels = ['low', 'high', 'max'];
  await run();
  assert.equal(effort, 'none');
  connection.reasoningLevels = ['low', 'high'];
  assert.equal(await run(), '画像');
  assert.equal(effort, 'low');
  connection.reasoningLevels = ['high'];
  assert.equal(await run(), '画像');
  assert.equal(output, 16_384);
  assert.deepEqual(source, { connectionId, version });
  connection.maxOutputTokens = 6000;
  assert.equal(await run(), '画像');
  assert.equal(output, 6000);
});
