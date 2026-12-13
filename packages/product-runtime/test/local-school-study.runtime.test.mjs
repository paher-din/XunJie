import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, request as httpRequest } from 'node:http';
import { completed, question, versionHeaders } from './support/installed-agent-v2.mjs';
import { openProductRuntime, resolveCredential, restoreProductRecovery } from '@xunjie/product-runtime';
import { openStorage, createFileBackend } from '@xunjie/storage';
import { learningMigrations, validateLearningData } from '@xunjie/learning-space';
import { createStudentProfiles } from '../../learning-space/dist/learning-data/student-profiles.js';

const resources = { nodePath: process.execPath, nodeVersion: '24.21.0',
  postgresBin: process.env.XUNJIE_PRODUCT_POSTGRES_BIN, postgresVersion: '18.6',
  webRoot: process.env.XUNJIE_PRODUCT_WEB_ROOT ?? fileURLToPath(new URL('../../../apps/web/dist-runtime', import.meta.url)),
  windowsPrerequisitePath: fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)) };
if (!resources.postgresBin) throw new Error('Requires native PostgreSQL 18.6.');

test('school delivery leaves drafts, Agent inputs and unfinished works on the device, including offline and rebind', { timeout: 240000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xj-local-school-study-'));
  const schoolRoot = join(directory, 'school'), deviceRoot = join(directory, 'device');
  const school = openProductRuntime({ root: schoolRoot, resources }), device = openProductRuntime({ root: deviceRoot, resources });
  const secondDevice = openProductRuntime({ root: join(directory, 'second-device'), resources });
  const slowCourse = randomUUID(), slowRelease = randomUUID(), materialId = randomUUID();
  const materialPath = `/api/learning/releases/${slowRelease}/materials/${materialId}`;
  const holdDownload = () => ({ started: Promise.withResolvers(), resume: Promise.withResolvers() });
  let gate = holdDownload(), schoolEndpoint, materialRequests = 0;
  const cleanup = Promise.withResolvers();
  const schoolLink = createServer(async (req, res) => {
    if (req.url === materialPath) {
      materialRequests++;
      gate.started.resolve();
      if (await gate.resume.promise === false) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end('{"error":"unavailable"}');
        return;
      }
    }
    const upstream = httpRequest(new URL(req.url, schoolEndpoint), { method: req.method, headers: req.headers }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
      if (req.url === '/api/learning/study-transfer/ack' && reply.statusCode === 200) reply.on('end', cleanup.resolve);
    });
    upstream.on('error', () => { res.writeHead(503); res.end('{"error":"unavailable"}'); });
    req.pipe(upstream);
  });
  let generations = 0, ledger, latestPrompt = '', beforeProfileRead = '', beforeHomeRead = '';
  const provider = createServer(async (request, response) => {
    const body = [];
    for await (const part of request) body.push(part);
    latestPrompt = Buffer.concat(body).toString('utf8');
    generations++;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = value => response.write(`data: ${JSON.stringify(value)}\n\n`);
    if (generations === 2 || generations === 4) {
      if (generations === 2) beforeProfileRead = latestPrompt;
      else beforeHomeRead = latestPrompt;
      const scopes = generations === 2 ? ['course', 'platform'] : ['platform'];
      send({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: scopes.map((scope, index) => ({
        index, id: 'read-' + scope, type: 'function', function: { name: `read_student_${scope}_profile`, arguments: '{}' },
      })) }, finish_reason: null }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    } else send({ choices: [{ index: 0, delta: { content: '仅保留在本机的回答' }, finish_reason: 'stop' }] });
    send({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 } });
    response.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  await new Promise(resolve => schoolLink.listen(0, '127.0.0.1', resolve));
  const link = 'http://127.0.0.1:' + schoolLink.address().port;
  const request = async (endpoint, route, body, headers = {}, expected = 200) => {
    const response = await fetch(endpoint + '/api/learning/' + route, { headers: { 'content-type': 'application/json', ...versionHeaders(route), ...headers },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
    const value = await response.json();
    assert.equal(response.status, expected, route + ': ' + JSON.stringify(value));
    return { value, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  try {
    await school.install({ profile: 'school', deployment: { formatVersion: 1, modules: ['space-course', 'learning-data'], dependencies: {} } });
    await device.install({ profile: 'local', deployment: { formatVersion: 1,
      modules: ['space-course', 'learning-data', 'teaching-agent', 'model-connection', 'tool-execution'], dependencies: {} } });
    const schoolState = await school.start(), deviceState = await device.start();
    const schoolApi = (route, body, headers, expected) => request(schoolState.endpoint, route, body, headers, expected);
    const deviceApi = (route, body, headers, expected) => request(deviceState.endpoint, route, body, headers, expected);
    const admin = { authorization: 'Bearer ' + await resolveCredential(schoolRoot, 'control') };
    const loginName = 'local-study-' + randomUUID(), password = randomUUID();
    const identity = (await schoolApi('manage/members', { requestId: randomUUID(), loginName, password }, admin)).value;
    const login = await schoolApi('login', { loginName, password }), member = { cookie: login.cookie, 'x-xj-space': 'school' };
    const otherName = 'other-' + randomUUID(), otherPassword = randomUUID();
    const secondIdentity = (await schoolApi('manage/members', { requestId: randomUUID(), loginName: otherName, password: otherPassword }, admin)).value;
    const otherLogin = await schoolApi('login', { loginName: otherName, password: otherPassword });
    const otherMember = { cookie: otherLogin.cookie, 'x-xj-space': 'school' };
    const otherActivity = (await schoolApi('activities', { requestId: randomUUID(), goal: '另一成员的活动', question: '', references: [] }, otherMember)).value;
    const otherDraft = (await schoolApi('drafts/' + otherActivity.activityId, undefined, otherMember)).value;
    await schoolApi('drafts/' + otherActivity.activityId, { requestId: randomUUID(), draftId: otherDraft.draftId, baseRevision: 0,
      question: '另一成员的草稿必须保持原样', references: [], bases: [] }, otherMember);
    const courseId = randomUUID(), taskId = randomUUID(), releaseId = randomUUID();
    await schoolApi('manage/course-import', { formatVersion: 1, requestId: randomUUID(), course: { courseId, name: '本地学习课程' },
      task: { taskId, title: '本地编辑，明确提交', summary: '' }, release: { releaseId, objectives: ['保持学习过程在本机'],
        requirements: '提交最终作品。', materials: [], starterWorks: [], capabilities: [],
        helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } }, resources: [] }, admin);
    await schoolApi('manage/course-access', { requestId: randomUUID(), courseId, principalId: identity.principalId, active: true }, admin);
    const original = (await schoolApi('course-activities', { requestId: randomUUID(), releaseId }, member)).value;
    schoolEndpoint = schoolState.endpoint;
    const bytes = Buffer.from('background-only reading');
    const material = { materialId, title: '后台材料', path: 'slow.txt', mediaType: 'text/plain', access: 'student',
      sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length };
    await schoolApi('manage/course-import', { formatVersion: 1, requestId: randomUUID(), course: { courseId: slowCourse, name: '后台课程' },
      task: { taskId: randomUUID(), title: '后台任务', summary: '' }, release: { releaseId: slowRelease, objectives: ['离线阅读'],
        requirements: '阅读', materials: [material], starterWorks: [], capabilities: [], helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } },
      resources: [{ path: material.path, contentBase64: bytes.toString('base64') }] }, admin);
    await schoolApi('manage/course-access', { requestId: randomUUID(), courseId: slowCourse, principalId: identity.principalId, active: true }, admin);
    const slow = (await schoolApi('course-activities', { requestId: randomUUID(), releaseId: slowRelease }, member)).value;
    const file = { objectId: randomUUID(), contentId: randomUUID(), name: 'solution.txt', kind: 'text', encoding: 'utf8',
      mediaType: 'text/plain', value: '\ufeff原学校过程作品\r\n中文🙂' };
    await schoolApi('workspaces/' + original.activityId, { requestId: randomUUID(), baseRevision: 0, files: [file] }, member);
    const oldDraft = (await schoolApi('drafts/' + original.activityId, undefined, member)).value;
    await schoolApi('drafts/' + original.activityId, { requestId: randomUUID(), draftId: oldDraft.draftId, baseRevision: 0,
      question: '原学校未发送草稿', references: [], bases: [] }, member);
    const connectionId = randomUUID();
    await deviceApi('client/start', { requestId: connectionId, schoolEndpoint: link });
    await schoolApi('connections/approve', { requestId: connectionId }, member);
    await deviceApi('client/complete', { requestId: connectionId });
    let connected = { 'x-xj-space': 'school:' + connectionId };
    assert.equal((await deviceApi('context')).value.account.accountName, loginName);
    const activities = (await deviceApi('activities', undefined, connected)).value;
    const copied = activities.find(activity => activity.activityId === original.activityId);
    assert.ok(copied);
    assert.equal(activities.some(activity => activity.activityId === otherActivity.activityId), false);
    assert.equal(copied.identity.principalId, identity.principalId);
    assert.notEqual(copied.target.environmentId, original.target.environmentId);
    await gate.started.promise;
    assert.equal((await deviceApi('activities/' + copied.activityId, undefined, connected)).value.activityId, copied.activityId,
      'the selected workspace opens during a different course download');
    assert.deepEqual((await deviceApi('workspaces/' + copied.activityId, undefined, connected)).value.files, [file]);
    assert.equal((await deviceApi('drafts/' + copied.activityId, undefined, connected)).value.question, '原学校未发送草稿');
    const data = schoolState.environment.services.find(item => item.unit === 'learning-data');
    const binding = JSON.parse(await resolveCredential(schoolRoot, 'storage-' + data.serviceId));
    ledger = await openStorage({ binding, migrations: learningMigrations,
      backend: createFileBackend({ id: 'learning-data', root: join(schoolRoot, 'learning-resources', 'learning-data') }) });
    assert.ok((await ledger.read('SELECT * FROM question_drafts WHERE principal_id=$1', [identity.principalId])).rows.length,
      'the school keeps the original draft until the whole migration is durable');
    gate.resume.resolve();
    await cleanup.promise;
    assert.equal((await ledger.read('SELECT * FROM question_drafts WHERE principal_id=$1', [identity.principalId])).rows.length, 0);
    assert.equal((await schoolApi('drafts/' + otherActivity.activityId, undefined, otherMember)).value.question, '另一成员的草稿必须保持原样');
    assert.equal((await ledger.read('SELECT * FROM work_heads')).rows.length, 0);
    assert.equal((await ledger.read('SELECT * FROM action_intents')).rows.length, 0);
    await schoolApi('drafts/' + copied.activityId, undefined, member, 403);
    const current = { ...file, contentId: randomUUID(), value: '仍未提交的本机作品' };
    await deviceApi('workspaces/' + copied.activityId, { requestId: randomUUID(), baseRevision: 1, files: [current] }, connected);
    const draft = (await deviceApi('drafts/' + copied.activityId, undefined, connected)).value;
    await deviceApi('drafts/' + copied.activityId, { requestId: randomUUID(), draftId: draft.draftId, baseRevision: draft.revision,
      question: '绝不上传学校的提问正文', references: [], bases: [] }, connected);
    // The school has already acknowledged this member's one-time legacy export.
    // A second installation still receives the course registration and keeps its own study data.
    await schoolApi('study-transfer', undefined, member, 409);
    await secondDevice.install({ profile: 'local' });
    const secondState = await secondDevice.start();
    const secondApi = (route, body, headers, expected) => request(secondState.endpoint, route, body, headers, expected);
    const secondConnection = randomUUID();
    gate = holdDownload();
    await secondApi('client/start', { requestId: secondConnection, schoolEndpoint: link });
    await schoolApi('connections/approve', { requestId: secondConnection }, member);
    await secondApi('client/complete', { requestId: secondConnection });
    const secondHeaders = { 'x-xj-space': 'school:' + secondConnection };
    const secondCourses = (await secondApi('courses', undefined, secondHeaders)).value.courses;
    assert.ok(secondCourses.some(course => course.courseId === courseId));
    const secondActivities = (await secondApi('activities', undefined, secondHeaders)).value;
    const secondCopy = secondActivities.find(activity => activity.activityId === copied.activityId);
    assert.equal(secondCopy?.target.environmentId, secondState.environment.environmentId);
    assert.equal(secondCopy.course.releaseId, copied.course.releaseId);
    await gate.started.promise;
    const openingSlow = secondApi('activities/' + slow.activityId, undefined, secondHeaders, 503);
    assert.ok((await secondApi('activities?releaseId=' + releaseId, undefined, secondHeaders)).value
      .some(activity => activity.activityId === copied.activityId));
    assert.equal((await secondApi('activities/' + copied.activityId, undefined, secondHeaders)).value.activityId, copied.activityId);
    const fresh = await secondApi('course-activities', { requestId: randomUUID(), releaseId }, secondHeaders);
    assert.equal(fresh.value.course.releaseId, releaseId, 'new acquisition also bypasses an unrelated download');
    gate.resume.resolve(false);
    assert.equal((await openingSlow).value.error, 'unavailable', 'a partial workspace cannot be opened');
    assert.equal(materialRequests, 2, 'opening a release already downloading uses the same transfer on each device');
    gate = holdDownload();
    const retry = secondApi('activities/' + slow.activityId, undefined, secondHeaders);
    await gate.started.promise;
    gate.resume.resolve();
    assert.equal((await retry).value.course.releaseId, slowRelease);
    assert.equal(materialRequests, 3);
    assert.deepEqual((await secondApi('workspaces/' + copied.activityId, undefined, secondHeaders)).value.files, []);
    assert.equal((await secondApi('drafts/' + copied.activityId, undefined, secondHeaders)).value.question, '');
    const secondFile = { ...file, objectId: randomUUID(), contentId: randomUUID(), value: '第二个本机环境的作品' };
    await secondApi('workspaces/' + copied.activityId, { requestId: randomUUID(), baseRevision: 0, files: [secondFile] }, secondHeaders);
    assert.deepEqual((await secondApi('workspaces/' + copied.activityId, undefined, secondHeaders)).value.files, [secondFile]);
    assert.deepEqual((await deviceApi('workspaces/' + copied.activityId, undefined, connected)).value.files, [current]);
    assert.equal((await deviceApi('drafts/' + copied.activityId, undefined, connected)).value.question, '绝不上传学校的提问正文');
    await secondDevice.stop();
    const modelId = randomUUID();
    await deviceApi('models/connections', { requestId: randomUUID(), connectionId: modelId, expectedVersion: 0, name: '本机测试模型',
      protocol: 'chat-completions', baseUrl: `http://127.0.0.1:${provider.address().port}`, path: '/chat/completions',
      modelId: 'device-fixture', dialect: 'standard', parameterMode: 'plain', enabled: true, contextWindow: 262144,
      maxOutputTokens: 1024, credential: { action: 'replace', value: 'synthetic-device-key' } }, { 'x-xj-space': 'personal' });
    await deviceApi('models/selection', { requestId: randomUUID(), expectedVersion: 0,
      source: { kind: 'personal', connectionId: modelId, owner: 'device' } }, connected);
    const session = (await deviceApi('agent-sessions/workspace', { activityId: copied.activityId, target: copied.target }, connected)).value;
    const sessionPath = `agent-sessions/${session.sessionId}`;
    const ask = async (text, work) => {
      const input = question(copied, session, text, randomUUID(), { works: [work] });
      const { value: receipt } = await deviceApi(`${sessionPath}/inputs`, input, connected);
      return completed(async route => (await deviceApi(route, undefined, connected)).value, session.sessionId, receipt.turnId);
    };
    await ask('绝不上传学校的提问正文', current);
    assert.equal(generations, 1);
    assert.equal((await ledger.read('SELECT * FROM action_intents')).rows.length, 0);
    assert.equal((await ledger.read('SELECT * FROM question_drafts WHERE principal_id=$1', [identity.principalId])).rows.length, 0);
    const submission = { requestId: randomUUID(), works: [current], artifacts: [], evidence: [] };
    assert.deepEqual((await deviceApi(`submissions/${copied.activityId}/fix`, { requestId: submission.requestId, releaseId }, connected)).value,
      { tracked: true });
    const received = (await deviceApi(`submissions/${copied.activityId}`, submission, connected)).value;
    assert.equal(received.state, 'accepted');
    assert.deepEqual((await deviceApi(`submissions/${copied.activityId}`, submission, connected)).value, received);
    const fixed = (await deviceApi(`submissions/${copied.activityId}/${received.submissionId}`, undefined, connected)).value;
    assert.deepEqual(fixed.works, [current]);
    assert.equal((await ledger.read('SELECT * FROM school_submissions')).rows.length, 1);
    const deviceData = deviceState.environment.services.find(item => item.unit === 'learning-data');
    const deviceProfiles = await openStorage({ binding: JSON.parse(await resolveCredential(deviceRoot, 'storage-' + deviceData.serviceId)),
      migrations: learningMigrations, backend: createFileBackend({ id: 'learning-data', root: join(deviceRoot, 'learning-resources', 'learning-data') }) });
    try {
      const profiles = createStudentProfiles(deviceProfiles, async () => copied);
      const course = await profiles.pending(received.submissionId);
      assert.equal(course?.state, 'course');
      await profiles.publish(course, { agent: '## 独立尝试\n\n课程专业观察标记 [本机001/L001]',
        student: '## 课程学习总览\n\n课程学生可见标记' });
      const platform = await profiles.pending(received.submissionId);
      assert.equal(platform?.state, 'platform');
      await profiles.publish(platform, { agent: '## 验证能力\n\n平台专业观察标记 [本机001/L001]',
        student: '## 学生平台画像总览\n\n平台学生可见标记' });
    } finally { await deviceProfiles.close(); }
    const later = { ...current, contentId: randomUUID(), value: '提交后仍在本机继续编辑' };
    await school.stop();
    await deviceApi('workspaces/' + copied.activityId, { requestId: randomUUID(), baseRevision: 2, files: [later] }, connected);
    await device.stop(); await device.start();
    assert.equal((await deviceApi('context')).value.account.accountName, loginName);
    const restoredConversation = (await deviceApi(`${sessionPath}/conversation`, undefined, connected)).value;
    assert.equal(restoredConversation.messages.filter(message => message.role === 'assistant').at(-1)?.text, '仅保留在本机的回答');
    await ask('学校断连后继续本机学习', later);
    assert.equal(generations, 3);
    assert.match(beforeProfileRead, /read_student_course_profile/);
    assert.match(beforeProfileRead, /read_student_platform_profile/);
    assert.doesNotMatch(beforeProfileRead, /专业观察标记|学生可见标记/);
    assert.match(latestPrompt, /课程专业观察标记/);
    assert.match(latestPrompt, /平台专业观察标记/);
    assert.match(latestPrompt, /课程学生可见标记/);
    assert.match(latestPrompt, /平台学生可见标记/);
    const afterProfileRead = (await deviceApi(`${sessionPath}/conversation`, undefined, connected)).value;
    const profileTools = afterProfileRead.tools.filter(tool => /^read_student_(course|platform)_profile$/.test(tool.name));
    assert.equal(profileTools.length, 2);
    assert.ok(profileTools.every(tool => tool.result.outcome === 'success'));
    assert.doesNotMatch(JSON.stringify(profileTools), /专业观察标记|学生可见标记/);
    const personal = { 'x-xj-space': 'personal' };
    await deviceApi('models/selection', { requestId: randomUUID(), expectedVersion: 0,
      source: { kind: 'personal', connectionId: modelId, owner: 'self' } }, personal);
    const home = (await deviceApi('agent-sessions', { requestId: randomUUID(), sessionId: randomUUID(),
      scenario: 'student-assistant', title: '查看我的画像' }, personal)).value;
    const { value: homeReceipt } = await deviceApi(`agent-sessions/${home.sessionId}/inputs`, {
      requestId: randomUUID(), sessionId: home.sessionId, text: '你好，你看一下我的画像', context: {},
    }, personal);
    const homeConversation = await completed(async route => (await deviceApi(route, undefined, personal)).value, home.sessionId, homeReceipt.turnId);
    assert.equal(generations, 5);
    assert.match(beforeHomeRead, /「看一下我的画像」时先调用 read_student_platform_profile/);
    assert.doesNotMatch(beforeHomeRead, /专业观察标记|学生可见标记/);
    assert.match(latestPrompt, /平台专业观察标记/);
    assert.match(latestPrompt, /平台学生可见标记/);
    assert.doesNotMatch(latestPrompt, /课程专业观察标记|课程学生可见标记/);
    assert.deepEqual(homeConversation.tools.map(tool => tool.name), ['read_student_platform_profile']);
    const deferred = { requestId: randomUUID(), works: [later], artifacts: [], evidence: [] };
    await deviceApi(`submissions/${copied.activityId}`, deferred, connected, 503);
    await school.start();
    const delivered = (await deviceApi(`submissions/${copied.activityId}`, deferred, connected)).value;
    assert.notEqual(delivered.submissionId, received.submissionId);
    assert.deepEqual((await deviceApi(`submissions/${copied.activityId}/${received.submissionId}`, undefined, connected)).value.works, [current]);
    await deviceApi('connections/revoke', { connectionId }, connected);
    assert.equal((await deviceApi('context')).value.account, null);
    await deviceApi(`workspaces/${copied.activityId}`, undefined, connected, 403);
    const rebound = randomUUID();
    await deviceApi('client/start', { requestId: rebound, schoolEndpoint: schoolState.endpoint });
    await schoolApi('connections/approve', { requestId: rebound }, member);
    await deviceApi('client/complete', { requestId: rebound });
    connected = { 'x-xj-space': 'school:' + rebound };
    assert.deepEqual((await deviceApi(`workspaces/${copied.activityId}`, undefined, connected)).value.files, [later]);
    assert.equal((await deviceApi('context')).value.account.accountName, loginName);
    assert.equal(generations, 5, 'Migration, recovery, submission and rebind must not generate again');
    assert.ok(secondIdentity.principalId !== identity.principalId);
    // Exercise the real encrypted backup/restore boundary, including the new copy manifest,
    // original WorkFile bytes, submission resources and their receipt identities.
    for (const [name, runtime, state, originalFile] of [['device', device, deviceState, later], ['school', school, schoolState, current]]) {
      const key = randomBytes(32), backupRoot = join(directory, name + '-backups'), restoredRoot = join(directory, name + '-restored');
      await runtime.setCredential('local-study-recovery', key.toString('base64'));
      const backup = await runtime.recovery.backup({ directory: backupRoot, recoveryKeyRef: 'local-study-recovery', leaveClosed: false });
      let restored, storage;
      try {
        restored = await restoreProductRecovery({ root: restoredRoot, resources, key,
          backupDirectory: join(backupRoot, backup.backupId) });
        const owner = state.environment.services.find(service => service.unit === 'learning-data');
        storage = await openStorage({ binding: JSON.parse(await resolveCredential(restoredRoot, 'storage-' + owner.serviceId)),
          migrations: learningMigrations, backend: createFileBackend({ id: 'learning-data', root: join(restoredRoot, 'learning-resources/learning-data') }) });
        await validateLearningData(storage);
        if (name === 'device') {
          assert.equal((await storage.read('SELECT * FROM study_copy_imports')).rows.length, 1);
          assert.equal(Buffer.from(await storage.readResource(originalFile.contentId)).toString('utf8'), originalFile.value);
          const retained = (await storage.read('SELECT value FROM study_copy_cache WHERE cache_key=$1',
            [`outbox/submission/${copied.activityId}/${deferred.requestId}`])).rows[0]?.value;
          assert.equal(retained.receipt.submissionId, delivered.submissionId);
        } else {
          const retained = (await storage.read('SELECT body FROM school_submissions WHERE request_id=$1', [submission.requestId])).rows[0]?.body;
          assert.deepEqual(retained.works, [originalFile]);
          assert.equal(retained.submissionId, received.submissionId);
          assert.equal((await storage.read('SELECT * FROM action_intents')).rows.length, 0);
        }
      } finally {
        await storage?.close();
        for (const owner of restored?.owners ?? []) await owner.close?.();
        await openProductRuntime({ root: restoredRoot }).stop().catch(() => {});
      }
    }
  } finally {
    gate.resume.resolve();
    if (ledger) await ledger.close();
    await Promise.allSettled([secondDevice.stop(), device.stop(), school.stop()]);
    provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve));
    schoolLink.closeAllConnections(); await new Promise(resolve => schoolLink.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
