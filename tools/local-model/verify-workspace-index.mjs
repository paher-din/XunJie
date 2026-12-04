import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { chromium } from 'playwright';
import { createProductLearningApplication, createProductRuntimeHost, openProductRuntime, resolveCredential } from '@xunjie/product-runtime';
import { createFileBackend, openStorage } from '@xunjie/storage';
import { learningMigrations } from '@xunjie/learning-space';
import { modelMigrations } from '@xunjie/model-gateway';
import { agentServiceMigrations } from '@xunjie/agents/transport/session-storage';
import { until } from '../../packages/product-runtime/test/support/installed-agent-v2.mjs';

// Windows acceptance with genuine DeepSeek tools, local CUDA embeddings and offline OCR. Requires the
// development WePocketModel 4B SDK/venv, its bridge, python-docx, python-pptx, Pillow and desktop Chrome.
const { values } = parseArgs({ options: Object.fromEntries(
  ['resources', 'model-dir', 'bridge', 'ocr-archive', 'fixture-python'].map(name => [name, { type: 'string' }])) });
for (const name of ['resources', 'model-dir', 'ocr-archive']) assert(values[name], 'Missing --' + name);
const bridge = values.bridge ? resolve(values.bridge) : fileURLToPath(new URL('wepm_server.py', import.meta.url));
const chatModel = 'deepseek-v4-pro';
const apiKey = process.env.DEEPSEEK_API_KEY || (process.env.ANTHROPIC_BASE_URL
  && new URL(process.env.ANTHROPIC_BASE_URL).origin === 'https://api.deepseek.com' && process.env.ANTHROPIC_AUTH_TOKEN);
assert.ok(apiKey, 'Set DEEPSEEK_API_KEY to run the live model acceptance.');
const root = await mkdtemp(join(tmpdir(), 'xj-workspace-index-')), modelDir = resolve(values['model-dir']);
const assets = resolve(values.resources), archive = resolve(values['ocr-archive']);
const token = randomBytes(32).toString('base64url');
const resources = { nodePath: process.execPath, nodeVersion: process.versions.node, postgresVersion: '18.6',
  postgresBin: join(assets, 'postgres', 'bin'), webRoot: fileURLToPath(new URL('../../apps/web/dist-runtime', import.meta.url)),
  windowsPrerequisitePath: join(assets, 'prerequisites', 'windows-vc.ps1') };
const schoolRoot = join(root, 'school'), deviceRoot = join(root, 'device');
const school = openProductRuntime({ root: schoolRoot, resources }), device = openProductRuntime({ root: deviceRoot, resources });
const cases = [
  ['工作区的晨间灌溉记录中，每个花盆需要多少水？', 'garden.md', 'text', String(randomInt(170, 340))],
  ['What voltage does the backup supply provide according to the test record?', 'battery.pdf', 'pdf-ocr', String(randomInt(31, 68))],
  ['实验里发声器的振动频率是多少？请核对工作区资料。', 'sound.docx', 'docx-paragraph', String(randomInt(433, 920))],
  ['请核对观测讲义，夜空长时间摄影要打开快门多久？', 'sky.pptx', 'pptx-slide', String(randomInt(71, 150))],
];
const answerLocations = {
  text: /[2二]\s*行|(?:lines?|行号|行)\s*[\d\s–—~～至到-]*2\b|\bL2\b/iu,
  'pdf-ocr': /[1一]\s*页|(?:page|p\.|页码)\s*[:：]?\s*1\b/iu,
  'docx-paragraph': /[3三]\s*(?:个)?段|(?:paragraphs?|段落)\s*[\d\s–—~～至到-]*3\b/iu,
  'pptx-slide': /[2二]\s*(?:张|页)|(?:slide|幻灯片)\s*[:：]?\s*2\b/iu,
};
let browser, schoolHost, deviceHost, model, modelClosed, ledger, agentLedger, modelLedger, embeds = 0;
const serve = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };
const modelEvents = [];
const component = createServer(async (_req, res) => {
  res.writeHead(200, { 'content-length': (await stat(archive)).size }); createReadStream(archive).pipe(res);
});
async function request(endpoint, route, body, headers = {}, expected = 200) {
  const reply = await fetch(endpoint + '/api/learning/' + route, { headers: {
    'content-type': 'application/json', 'x-xj-agent-contract': '3', ...headers },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
  const value = await reply.json();
  assert.equal(reply.status, expected, route + ' HTTP ' + reply.status + ' ' + (value.error ?? ''));
  return { value, cookie: reply.headers.get('set-cookie')?.split(';')[0] };
}
async function sendQuestion(page, api, text, expectedAnswer) {
  const open = page.getByRole('button', { name: '打开对话', exact: true });
  if (await open.isVisible()) await open.click();
  const panel = page.locator('.product-discussion');
  await panel.getByRole('textbox', { name: '你的问题', exact: true }).fill(text);
  const [sent] = await Promise.all([page.waitForResponse(r => r.request().method() === 'POST'
    && /\/agent-sessions\/[^/]+\/inputs$/.test(new URL(r.url()).pathname)), panel.getByRole('button', { name: '发送消息', exact: true }).click()]);
  assert.equal(sent.ok(), true);
  const sessionId = new URL(sent.url()).pathname.split('/').at(-2), { turnId } = await sent.json();
  assert.ok(turnId, 'The submitted question must have a turn receipt');
  const result = await until(async () => {
    const conversation = await api('agent-sessions/' + sessionId + '/conversation');
    const turn = conversation.turns.find(item => item.turnId === turnId);
    if (!turn || turn.state === 'active') return;
    assert.equal(turn.state, 'completed', 'Turn ' + turn.state + ' ' + turn.reason);
    const replies = conversation.messages.filter(m => m.turnId === turnId && m.role === 'assistant');
    return { records: conversation.tools.filter(tool => tool.turnId === turnId), reply: replies.at(-1) };
  }, 'Workspace answer timed out', 120000);
  const calls = (await agentLedger.read(`SELECT s.step_no, c.name, c.native_call_id, c.input->>'query' AS query, c.result->>'outcome' AS outcome
    FROM agent_tool_calls c JOIN agent_steps s USING(step_id) WHERE s.turn_id=$1 ORDER BY s.step_no,c.call_index`, [turnId])).rows;
  assert.ok(result.reply, 'The completed Turn must contain a visible assistant message');
  const [route] = (await modelLedger.read(`SELECT s.body->'snapshot'->'connection'->>'modelId' AS model,
    (s.body->'prefix'->'tools') @> '[{"name":"search_workspace_index"}]'::jsonb AS exposed,
    jsonb_array_length(s.body->'prefix'->'tools') AS tools FROM model_segments s
    JOIN model_attempts a ON a.body->'segment'->>'segmentId'=s.id::text
    WHERE a.id=$1 AND s.body->>'sessionId'=$2`, [result.reply.attemptId, sessionId])).rows;
  assert.ok(route, 'The final assistant message must belong to an actual model attempt in this session');
  console.log('Model route', route, 'actions', calls.map(c => [c.step_no, c.name, c.query, c.outcome]));
  assert.ok(result.reply.text.includes(expectedAnswer), 'The answer should include the fact from the original: ' + result.reply.text);
  const message = panel.locator('[data-message-id="' + result.reply.messageId + '"]');
  // The backend settles before Chrome finishes revealing the Markdown. Copy is attached only after the final character.
  await message.getByRole('button', { name: '复制回复', exact: true }).waitFor({ state: 'attached', timeout: 30000 });
  const body = message.locator('.turn-body').filter({ hasText: expectedAnswer });
  await body.waitFor({ state: 'visible', timeout: 20000 });
  return { records: result.records, answer: await body.innerText(), calls, route };
}
try {
  const fixtures = join(root, 'originals'); await mkdir(fixtures);
  await promisify(execFile)(values['fixture-python'] ?? 'python', [fileURLToPath(new URL('workspace-index-fixtures.py', import.meta.url)),
    fixtures, ...cases.map(row => row[3])], { windowsHide: true });
  const port = await serve(component);
  const venv = join(modelDir, '.venv', 'Scripts', 'python.exe');
  const { stdout: basePython } = await promisify(execFile)(venv, ['-c', 'import sys;print(sys._base_executable)']);
  model = spawn(basePython.trim(), ['-B', '-u', '-X', 'utf8', bridge,
    '--port', '0', '--model', 'wepocketmodel-4b', '--backend', 'cuda', '--weights', join(modelDir, 'weights'),
    '--sdk', join(modelDir, 'runtime', 'inference'), '--parent-pid', String(process.pid)], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, __PYVENV_LAUNCHER__: venv, XJ_ON_DEVICE_MODEL_TOKEN: token } });
  modelClosed = once(model, 'close');
  let diagnostic = '';
  model.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1000); });
  createInterface({ input: model.stdout }).on('line', line => {
    if (!line.startsWith('{"event":')) return;
    const event = JSON.parse(line); modelEvents.push(event);
    if (event.kind === 'embed' && event.stop === 'completed') embeds++;
  });
  const listener = await until(() => {
    assert.equal(model.exitCode, null, 'Local model exited: ' + diagnostic);
    return modelEvents.find(e => e.event === 'listening');
  }, 'Waiting for model listener', 30000);
  await school.install({ profile: 'school', deployment: { formatVersion: 1, modules: ['space-course', 'learning-data'], dependencies: {} } });
  await device.install({ profile: 'local' });
  schoolHost = await createProductRuntimeHost({ root: schoolRoot, createApplication: createProductLearningApplication });
  deviceHost = await createProductRuntimeHost({ root: deviceRoot, createApplication: context =>
    createProductLearningApplication({ ...context, ocr: { root: join(root, 'ocr'), url: 'http://127.0.0.1:' + port + '/release.zip' } }) });
  const schoolApi = (route, body, headers) => request(schoolHost.endpoint, route, body, headers);
  const deviceApi = async (route, body, headers, expected) => (await request(deviceHost.endpoint, route, body, headers, expected)).value;
  const admin = { authorization: 'Bearer ' + await resolveCredential(schoolRoot, 'control') };
  const loginName = 'index-student', password = randomUUID();
  const { value: member } = await schoolApi('manage/members', { requestId: randomUUID(), loginName, password }, admin);
  const { cookie } = await schoolApi('login', { loginName, password });
  const courseId = randomUUID(), releaseId = randomUUID(), docs = [], originals = [];
  for (const [name, mediaType] of [['sound.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['sky.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'], ['teacher-only.md', 'text/markdown']]) {
    const bytes = name === 'teacher-only.md' ? Buffer.from('Private fixture 91847') : await readFile(join(fixtures, name));
    docs.push({ materialId: randomUUID(), title: name, path: name, mediaType, access: name === 'teacher-only.md' ? 'private' : 'student',
      byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    originals.push({ path: name, contentBase64: bytes.toString('base64') });
  }
  await schoolApi('manage/course-import', { formatVersion: 1, requestId: randomUUID(), course: { courseId, name: '跨学科实验' },
    task: { taskId: randomUUID(), title: '查阅实验记录', summary: '' }, release: { releaseId, objectives: ['根据原件回答'],
      requirements: '按资料作答。', materials: docs, starterWorks: [], capabilities: [], helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } }, resources: originals }, admin);
  await schoolApi('manage/course-access', { requestId: randomUUID(), courseId, principalId: member.principalId, active: true }, admin);
  const connection = randomUUID();
  await deviceApi('client/start', { requestId: connection, schoolEndpoint: schoolHost.endpoint });
  await schoolApi('connections/approve', { requestId: connection }, { cookie, 'x-xj-space': 'school' });
  await deviceApi('client/complete', { requestId: connection });
  const context = await deviceApi('context'), space = 'school:' + connection;
  const headersFor = key => { const { identity } = context.identities.find(item => item.key === key);
    return { 'x-xj-space': key, 'x-xj-namespace': context.clientNamespace,
      'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.') }; };
  const memberHeaders = headersFor(space), personalHeaders = headersFor('personal');
  const api = (route, body) => deviceApi(route, body, memberHeaders);
  await api('courses');
  const activity = await api('course-activities', { requestId: randomUUID(), releaseId });
  const noteId = randomUUID();
  await api('materials/' + activity.activityId, { requestId: randomUUID(), materialId: noteId, name: 'garden.md', mediaType: 'text/markdown',
    dataBase64: (await readFile(join(fixtures, 'garden.md'))).toString('base64') });
  await api('pdf/' + activity.activityId, { requestId: randomUUID(), documentId: randomUUID(), name: 'battery.pdf',
    dataBase64: (await readFile(join(fixtures, 'battery.pdf'))).toString('base64') });
  const choose = async (baseUrl, modelId, headers, secret) => {
    const id = randomUUID();
    await deviceApi('models/connections', { requestId: randomUUID(), connectionId: id, expectedVersion: 0, name: modelId,
      protocol: 'chat-completions', baseUrl, path: '/chat/completions', modelId, dialect: modelId === chatModel ? 'deepseek' : 'standard',
      parameterMode: 'plain', enabled: true, contextWindow: modelId === chatModel ? 131072 : 4096,
      maxOutputTokens: modelId === chatModel ? 2048 : 384, credential: { action: 'replace', value: secret } }, personalHeaders);
    const current = await deviceApi('models/selection', undefined, headers);
    const grantId = randomUUID();
    if (headers === personalHeaders) await deviceApi('models/grants', { requestId: randomUUID(), connectionId: id, grantId, owner: 'self' }, personalHeaders);
    await deviceApi('models/selection', { requestId: randomUUID(), expectedVersion: current.version,
      source: { kind: 'personal', connectionId: id, ...(headers === personalHeaders ? { grantId } : { owner: 'device' }) } }, headers);
  };
  await choose('https://api.deepseek.com/v1', chatModel, memberHeaders, apiKey);
  await until(async () => {
    assert.equal(model.exitCode, null, 'WePocketModel exited during startup: ' + diagnostic);
    const health = await fetch('http://127.0.0.1:' + listener.port + '/v1/xunjie/status',
      { headers: { authorization: 'Bearer ' + token } });
    return health.ok && (await health.json()).ready;
  }, 'Waiting for WePocketModel to load its weights', 180000);
  const status = await (await fetch(deviceHost.endpoint + '/runtime/status')).json();
  async function inspectOwner(name, migrations) {
    const unit = status.environment.services.find(s => s.unit === name);
    const binding = JSON.parse(await resolveCredential(deviceRoot, 'storage-' + unit.serviceId));
    return openStorage({ binding, migrations, backend: createFileBackend({ id: name, root: join(deviceRoot, 'learning-resources', name) }) });
  }
  ledger = await inspectOwner('learning-data', learningMigrations);
  agentLedger = await inspectOwner('teaching-agent', agentServiceMigrations);
  modelLedger = await inspectOwner('model-connection', modelMigrations);
  const count = async () => (await ledger.read('SELECT count(*)::int AS n FROM workspace_index_documents WHERE complete')).rows[0].n;
  assert.equal(await count(), 0); assert.equal(embeds, 0);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const url = deviceHost.endpoint + '/?activity=' + activity.activityId + '&space=' + encodeURIComponent(space);
  const open = async path => {
    const [prepared] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/workspace-index/prepare')), page.goto(path)]);
    assert.equal(prepared.status(), 202); await page.locator('#activity-title').waitFor();
  };
  await open(url);
  assert.equal(await count(), 0); assert.equal(embeds, 0);
  await choose('http://127.0.0.1:' + listener.port + '/v1/xunjie', 'wepocketmodel-4b', personalHeaders, token);
  console.log('Chrome', browser.version(), 'opened the course workspace. Local model configured; waiting for four originals.');
  await until(async () => await count() === 4, 'Four indexed documents', 180000);
  assert.ok(embeds >= 5);
  const before = embeds; await open(url);
  let queries = 0;
  for (const [question, file, method, expected] of cases) {
    const { answer, records, calls, route } = await sendQuestion(page, api, question + ' 请写出数字、来源文件名和位置。', expected);
    assert.equal(route.model, chatModel); assert.equal(route.exposed, true);
    assert.ok(calls.some(c => c.name === 'search_workspace_index' && c.native_call_id && c.query?.trim() && c.outcome === 'success'));
    const searches = records.filter(r => r.name === 'search_workspace_index' && r.result?.outcome === 'success');
    queries += searches.length;
    const retrieval = searches.map(r => r.result).find(r => r.data.hits.some(h => h.source.label === file && h.text.includes(expected)));
    assert.ok(retrieval, 'Expected a model-initiated search containing the original for ' + file + '. Actual tools: ' + records.map(r => r.name).join(','));
    const shown = JSON.parse(retrieval.summary).hits?.find(h => h.name === file && h.text.includes(expected));
    assert.ok(shown, 'The fact must occur in the tool feedback sent to the model');
    assert.match(shown.text, answerLocations[method]);
    const result = retrieval.data;
    const hit = result.hits.find(h => h.source.label === file && h.text.includes(expected));
    assert.equal(hit.method, method);
    assert.equal(result.indexed, 4); assert.equal(result.sources, 4); assert.equal(result.status, 'ready');
    if (method === 'pdf-ocr') assert.equal(hit.locator.page, 1);
    if (method === 'pptx-slide') assert.equal(hit.locator.slide, 2);
    assert.ok(answer.includes(file), 'Expected the answer to identify its source: ' + answer);
    assert.match(answer, answerLocations[method], 'Expected the visible answer to identify the location of the original fact: ' + answer);
    console.log(chatModel, file, method, JSON.stringify(hit.locator), 'answer:', answer);
  }
  assert.equal(embeds - before, queries, 'Reopening reuses document embeddings; exactly one new embedding per successful query');
  await deviceApi('workspace-index/prepare', { activityId: activity.activityId }, { ...memberHeaders, 'x-xj-expected-subject': '' }, 403);
  const own = await deviceApi('activities', { requestId: randomUUID(), goal: '独立试验', question: '', references: [] }, personalHeaders);
  await deviceApi('materials/' + own.activityId, { requestId: randomUUID(), materialId: randomUUID(), name: '独立笔记.md', mediaType: 'text/markdown',
    dataBase64: Buffer.from('本项目的光学标定片编号为 JUNIPER-862。').toString('base64') }, personalHeaders);
  await open(deviceHost.endpoint + '/?activity=' + own.activityId + '&space=personal');
  await until(async () => await count() === 5, 'Personal workspace indexed', 30000);
  const ownResult = await sendQuestion(page, (route, body) => deviceApi(route, body, personalHeaders),
    '查我的资料，告诉我用于校准光学设备的片子编号。只回答编号。', 'JUNIPER-862');
  assert.equal(ownResult.route.model, 'wepocketmodel-4b');
  assert.equal(ownResult.route.tools, 0); assert.equal(ownResult.calls.length, 0);
  console.log('Real local text answer:', ownResult.answer);
} finally {
  await browser?.close(); await ledger?.close(); await agentLedger?.close(); await modelLedger?.close();
  if (model && model.exitCode === null) model.kill();
  if (modelClosed) await modelClosed;
  await deviceHost?.stop(); await schoolHost?.stop();
  for (const runtime of [device, school]) await runtime.stop().catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (component.listening) await new Promise(done => component.close(done));
  await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
}
