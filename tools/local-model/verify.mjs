import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { cpus, hostname, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { profileDraftPrompt } from './profile-draft.mjs';
import { verifyWorkspaceRouting } from './workspace-routing.mjs';

const keys = ['python', 'model', 'backend', 'weights', 'sdk', 'dll', 'context', 'max-input', 'resources', 'web', 'app', 'out'];
const { values: args } = parseArgs({ options: { ...Object.fromEntries(keys.map(key => [key, { type: 'string' }])),
  'cold-only': { type: 'boolean' }, 'workspace-routing': { type: 'boolean' } } });
assert(!(args['cold-only'] && args['workspace-routing']), 'Choose one verification mode');
for (const key of ['python', 'model', 'backend', 'weights', 'sdk', 'resources', 'web', 'out']) assert(args[key], `Missing --${key}`);
const { openProductRuntime, createProductRuntimeHost, createProductLearningApplication } =
  await import(args.app ? pathToFileURL(resolve(args.app)) : '@xunjie/product-runtime');
const cases = JSON.parse(await readFile(new URL('benchmark-cases.json', import.meta.url), 'utf8'));
const out = resolve(args.out), resources = resolve(args.resources), token = randomBytes(32).toString('base64url');
await mkdir(dirname(out), { recursive: true });
const root = await mkdtemp(join(dirname(out), 'isolated-product-'));
const report = { measuredAt: new Date().toISOString(), hostname: hostname(), cpu: cpus()[0]?.model, ramBytes: totalmem(),
  modelId: args.model, backend: args.backend, chrome: null, browser: [], profiles: [], decisions: [], embeddings: [],
  retrieval: [], events: [], diagnostics: {} };

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
  return port;
}

async function until(read, label, timeout = 10_000, interval = 100) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = await read();
    if (value) return value;
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const port = await freePort(), baseUrl = `http://127.0.0.1:${port}/v1/xunjie`;
process.env.XJ_ON_DEVICE_MODEL_PORT = String(port);
process.env.XJ_ON_DEVICE_MODEL_TOKEN = token;
const runtime = openProductRuntime({ root, resources: { nodePath: process.execPath, nodeVersion: process.versions.node,
  postgresBin: join(resources, 'postgres', 'bin'), postgresVersion: '18.6', webRoot: resolve(args.web),
  windowsPrerequisitePath: join(resources, 'prerequisites', 'windows-vc.ps1') } });
let host, browser, worker, workerExited, headers;
const terminal = new Set(['completed', 'interrupted', 'failed', 'stopped', 'blocked', 'waiting']);

async function api(route, body, overrides = {}) {
  const response = await fetch(`${host.endpoint}/api/learning/${route}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { ...headers, ...overrides, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(182_000) });
  const value = await response.json();
  assert(response.ok, `${route} HTTP ${response.status} ${value.error ?? ''}`);
  return value;
}

async function registerModel({ name, baseUrl, modelId, contextWindow, credential }) {
  const connectionId = randomUUID(), grantId = randomUUID();
  await api('models/connections', { requestId: randomUUID(), connectionId, expectedVersion: 0, name,
    protocol: 'chat-completions', baseUrl, path: '/chat/completions', modelId, dialect: 'standard',
    parameterMode: 'plain', enabled: true, contextWindow, maxOutputTokens: 384, compactionHeadroomTokens: 256,
    imageInput: false, credential: { action: 'replace', value: credential } });
  await api('models/grants', { requestId: randomUUID(), connectionId, grantId, owner: 'self' });
  return { kind: 'personal', connectionId, grantId };
}

async function selectModel(source) {
  const selection = await api('models/selection');
  await api('models/selection', { requestId: randomUUID(), expectedVersion: selection.version, source });
}

function launchModel() {
  const script = fileURLToPath(new URL('wepm_server.py', import.meta.url));
  const modelArgs = ['-B', '-u', '-X', 'utf8', script, '--port', String(port)];
  for (const name of ['model', 'backend', 'weights', 'sdk', 'dll', 'context', 'max-input']) {
    if (args[name]) modelArgs.push(`--${name}`, args[name]);
  }
  worker = spawn(resolve(args.python), modelArgs, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HF_HUB_DISABLE_PROGRESS_BARS: '1' } });
  workerExited = new Promise(done => { worker.once('exit', done); worker.once('error', done); });
  let recentStderr = '';
  worker.stderr.setEncoding('utf8').on('data', text => { recentStderr = (recentStderr + text).slice(-1500); });
  worker.once('exit', code => { if (code) report.workerError = recentStderr; });
  createInterface({ input: worker.stdout }).on('line', line => {
    if (!line.startsWith('{"event":')) return;
    const event = JSON.parse(line);
    report.events.push(event);
    if (event.event === 'ready') console.log(`${args.model} ready ${event.loadMs.toFixed(0)} ms`);
  });
}

function createActivity(id) {
  return api('activities', { requestId: randomUUID(), goal: `本机模型验收 ${id}`, question: '', references: [] });
}

async function prepareQuestion(id, text, activity) {
  activity ??= await createActivity(id);
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await page.goto(`${host.endpoint}/?activity=${activity.activityId}&space=personal`);
  const title = page.locator('#activity-title').filter({ hasText: activity.goal });
  const local = page.getByRole('button', { name: '先在本机学习', exact: true });
  const skip = page.locator('.first-run[data-stage="onboarding"]').getByRole('button', { name: '跳过引导' });
  await local.or(skip).or(title).first().waitFor({ timeout: 20_000 });
  if (await local.isVisible()) { await local.click(); await skip.waitFor(); }
  if (await skip.isVisible()) await skip.click();
  await title.waitFor({ timeout: 20_000 });
  const open = page.getByRole('button', { name: '打开对话', exact: true });
  if (await open.isVisible()) await open.click();
  await page.locator('.product-discussion').getByRole('textbox', { name: '你的问题', exact: true }).fill(text);
  return page;
}

async function waitTurn(sessionId, turnId) {
  return until(async () => {
    const conversation = await api(`agent-sessions/${sessionId}/conversation`);
    const turn = turnId ? conversation.turns.find(item => item.turnId === turnId) : conversation.turns.at(-1);
    if (!turn || !terminal.has(turn.state)) return undefined;
    const text = conversation.messages.filter(m => m.turnId === turn.turnId && m.role === 'assistant').at(-1)?.text ?? '';
    return { state: turn.state, reason: turn.reason || null, text };
  }, 'formal session terminal', 175_000, 200);
}

function generationSince(index) { return report.events.slice(index).filter(e => e.event === 'request' && e.kind === 'generate'); }

async function chromeQuestion(page, id, check, mode, modelEventsToIgnore = []) {
  const row = { id, mode, firstVisibleMs: null, correctness: false };
  const fromEvent = report.events.length;
  const button = page.locator('.product-discussion').getByRole('button', { name: '发送消息', exact: true });
  const post = page.waitForResponse(r => r.request().method() === 'POST'
    && /\/api\/learning\/agent-sessions\/[^/]+\/inputs$/.test(new URL(r.url()).pathname), { timeout: 20_000 });
  post.catch(() => {});
  try {
    await page.evaluate(() => {
      const startObservation = event => {
        const clicked = event.target instanceof Element ? event.target.closest('.product-discussion button') : null;
        if (clicked?.getAttribute('aria-label') !== '发送消息') return;
        document.removeEventListener('click', startObservation, true);
        const started = performance.now();
        const previousTurns = new Set(Array.from(document.querySelectorAll('.product-discussion [data-turn-id]'), node => node.dataset.turnId));
        window.localModelClick = { firstVisibleMs: null };
        const observe = () => {
          const body = Array.from(document.querySelectorAll('.product-discussion .chat-message.agent .turn-body'))
            .find(node => !previousTurns.has(node.closest('[data-turn-id]')?.dataset.turnId));
          if (body?.getClientRects().length && body.innerText.trim()) {
            window.localModelClick.firstVisibleMs = performance.now() - started;
          } else if (performance.now() - started < 175_000) requestAnimationFrame(observe);
        };
        requestAnimationFrame(observe);
      };
      document.addEventListener('click', startObservation, true);
    });
    const time = performance.now();
    await button.click({ timeout: 15_000 });
    const reply = await post;
    assert(reply.ok(), `Workspace input HTTP ${reply.status()}`);
    const sessionId = new URL(reply.url()).pathname.split('/').at(-2);
    const { turnId } = await reply.json();
    const result = await waitTurn(sessionId, turnId);
    row.totalMs = performance.now() - time;
    row.state = result.state;
    row.reason = result.reason;
    row.answer = result.text;
    row.correctness = result.state === 'completed' && check(result.text);
    if (result.text) await page.waitForFunction(() => typeof window.localModelClick?.firstVisibleMs === 'number',
      undefined, { timeout: 4000 }).catch(() => {});
    row.firstVisibleMs = await page.evaluate(() => window.localModelClick?.firstVisibleMs ?? null);
    if (mode === 'workspace-routing') {
      const session = await api(`agent-sessions/${sessionId}`);
      assert.equal(session.scenario, 'workspace-assistant');
      Object.assign(row, { sessionId, turnId, activityId: session.workspace.activityId });
      const answer = page.locator(`.product-discussion [data-turn-id="${turnId}"] .chat-message.agent .turn-body`).last();
      row.visibleAnswerCorrect = row.correctness && await until(async () =>
        check(await answer.innerText({ timeout: 300 }).catch(() => '')), 'rendered workspace reply', 8000).catch(() => false);
    }
  } catch (error) {
    row.error = String(error.message).split('\n')[0];
  } finally {
    row.modelRequests = generationSince(fromEvent).filter(e => !modelEventsToIgnore.includes(e.requestId)).map(e => e.requestId);
    if (mode === 'workspace-routing') row.decisionRequests = report.events.slice(fromEvent)
      .filter(e => e.event === 'request' && e.kind === 'decide').map(({ requestId, stop }) => ({ requestId, stop }));
    await page.close();
  }
  report.browser.push(row);
  console.log(`Chrome ${id}: ${row.reason || row.state || row.error}, visible ${row.firstVisibleMs?.toFixed(0) ?? 'none'} ms, correct ${row.correctness}`);
  return row;
}

function profileValid(text, records) {
  try {
    const draft = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
    return !!draft.uncertainty?.trim() && !!draft.items?.length
      && draft.items.every(item => Object.hasOwn(records, item.source) && typeof item.text === 'string' && item.text.trim());
  } catch { return false; }
}

async function profileBatch(id, records, startSignal) {
  const sessionId = randomUUID();
  await api('agent-sessions', { requestId: randomUUID(), sessionId, scenario: 'student-assistant', title: `本机画像验收 ${id}` });
  const index = report.events.length, submitted = Date.now(), start = performance.now();
  const row = { id, submittedMs: submitted, structuralPass: false };
  try {
    const { turnId } = await api(`agent-sessions/${sessionId}/inputs`, { requestId: randomUUID(), sessionId, text: profileDraftPrompt(records), context: {} });
    startSignal?.(index);
    const result = await waitTurn(sessionId, turnId);
    row.totalMs = performance.now() - start;
    row.state = result.state;
    row.reason = result.reason;
    row.structuralPass = result.state === 'completed' && profileValid(result.text, records);
    row.contentCheck = row.structuralPass && /助教|提示|协助/.test(result.text) && /复验|待核实|尚未/.test(result.text);
    row.answer = result.text;
  } catch (error) {
    row.error = String(error.message).split('\n')[0];
  }
  const model = generationSince(index)[0];
  if (model) {
    row.modelRequest = model.requestId;
    row.firstTokenMs = model.firstTokenMs == null ? null : model.acceptedUnixMs + model.queueMs + model.firstTokenMs - submitted;
  }
  report.profiles.push(row);
  console.log(`Profile ${id}: ${row.reason || row.state || row.error}, structure ${row.structuralPass}`);
  return row;
}

async function measureDecision({ id, state, expected, prompt }) {
  const start = performance.now();
  const value = await api('models/on-device/decide', { state, instructions: cases.instructions[prompt], criteria: cases.criteria });
  assert.equal(value.modelId, args.model);
  const predicted = value.scores.cloud >= cases.threshold ? 'cloud' : 'local';
  const decision = { id, expected, predicted, cloudScore: value.scores.cloud, inputTokens: value.inputTokens,
    modelMs: value.modelMs, totalMs: performance.now() - start };
  report.decisions.push(decision);
  return decision;
}

async function testHeads() {
  for (const sample of cases.decisions) await measureDecision(sample);
  async function embed(id, kind, text) {
    const start = performance.now();
    const { modelId, vector, modelMs, inputTokens } = await api('models/on-device/embed', { text });
    const totalMs = performance.now() - start;
    assert.equal(modelId, args.model);
    const norm = Math.hypot(...vector);
    assert(Math.abs(norm - 1) < 1e-4);
    report.embeddings.push({ id, kind, dims: vector.length, norm, modelMs, totalMs, inputTokens });
    return vector;
  }
  for (const { id, query, gold, documents } of cases.retrieval) {
    const q = await embed(id, 'query', query);
    const scored = [];
    for (const item of documents) {
      const d = await embed(item.id, 'document', item.text);
      scored.push([item.id, d.reduce((sum, value, i) => sum + value * q[i], 0)]);
    }
    scored.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    report.retrieval.push({ id, expected: gold, top: scored.map(item => item[0]), top1: gold.includes(scored[0][0]) });
  }
  console.log(`Device heads: ${report.decisions.length} decisions, ${report.embeddings.length} embeddings`);
}

const prompts = [
  { id: 'python-pop', text: 'Python 列表要移除并返回最后一个元素，用哪个方法？请用一句话回答。', check: text => /\bpop\b/i.test(text) },
  { id: 'receipt', text: '根据回执 R23：V2 已执行，采样间隔为 27 毫秒。只回答采样间隔和回执号。', check: text => /27\s*(毫秒|ms)/i.test(text) && /R23/i.test(text) },
  { id: 'python-append', text: 'Python 列表要在末尾添加一个元素，用哪个方法？请用一句话回答。', check: text => /\bappend\b/i.test(text) },
];

const profile = {
  E1: '第一次测试时将采样窗口设为 17 毫秒，日志缺少触发点。助教提示先固定触发点再观察。',
  E2: '按助教提示固定触发点后，学生重新记录 12 次。学生用连续表格对照前后记录，没有独立完成首次定位。',
  E3: '学生将更改和受助条件写进交接便签。低电压档复验仍待完成，尚无判断该条件是否稳定的证据。',
};

function longReceipt(count) {
  const lines = Array.from({ length: count }, (_, i) => `L${i + 1} 设备巡检记录，温度 ${25 + i % 7} 摄氏度，转速 ${500 + i * 2} 转每分。`);
  lines.splice(Math.floor(count / 2), 0, '回执 R23 V2 已执行，采样间隔为 27 毫秒。');
  return '找回执 R23 的采样间隔并给回执号。其余资料用于排除干扰。\n' + lines.join('\n');
}

async function testScenarios(contextWindow) {
  await testHeads();
  for (const { id, text, check } of prompts) await chromeQuestion(await prepareQuestion(id, text), id, check, 'warm');
  for (const count of [26, 56]) {
    const id = `receipt-${count}-lines`;
    await chromeQuestion(await prepareQuestion(id, longReceipt(count)), id, prompts[1].check, 'warm-long');
  }
  await profileBatch('three-sources', profile);
  await profileBatch('long-record', { E1: `${profile.E1}\n${profile.E2}\n${profile.E3}\n设备日志仅供排除干扰。\n${longReceipt(23).split('\n').slice(1).join('\n')}` });
  const mixedPage = await prepareQuestion('mixed', prompts[1].text);
  let begin;
  const admitted = new Promise(done => { begin = done; });
  let mixedResult;
  const mixed = profileBatch('mixed-three-sources', profile, begin).then(result => { mixedResult = result; return result; });
  const profileIndex = await Promise.race([admitted, mixed.then(() => null)]);
  if (profileIndex !== null) {
    const event = await until(() => report.events.slice(profileIndex).find(e => e.event === 'first-token') ?? mixedResult,
      'background first token', 120_000, 30);
    if (event.requestId && !mixedResult) await chromeQuestion(mixedPage, 'mixed', prompts[1].check, 'profile-active', [event.requestId]);
    else await mixedPage.close();
  } else await mixedPage.close();
  await mixed;
  const oversized = await prepareQuestion('over-budget', longReceipt(contextWindow === 4096 ? 140 : 285));
  await chromeQuestion(oversized, 'over-budget', () => false, 'expected-rejection');
}

try {
  await runtime.install({ profile: 'local' });
  host = await createProductRuntimeHost({ root, createApplication: createProductLearningApplication });
  const context = await api('context');
  const { environmentId, spaceId, principalId } = context.identities.find(value => value.key === 'personal').identity;
  headers = { 'x-xj-space': 'personal', 'x-xj-namespace': context.clientNamespace, 'x-xj-agent-contract': '3',
    'x-xj-expected-subject': [environmentId, spaceId, principalId].join('.') };
  const contextWindow = Number(args.context ?? (args.backend === 'cuda' && args.model.endsWith('4b') ? 4096 : 8192));
  const localSource = await registerModel({ name: 'WePocketModel 本机验收', baseUrl, modelId: args.model, contextWindow, credential: token });
  await selectModel(localSource);
  const productStatus = await (await fetch(`${host.endpoint}/runtime/status`)).json();
  report.diagnostics.product = { state: productStatus.state, modules: productStatus.deployment?.configuration?.modules,
    services: productStatus.environment?.services?.map(item => item.unit) };
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  report.chrome = browser.version();
  const cold = await prepareQuestion('cold', prompts[0].text);
  launchModel();
  await until(() => report.events.find(e => e.event === 'listening') || worker.exitCode != null, 'loopback listener');
  report.diagnostics.coldState = await api('models/on-device/status');
  await chromeQuestion(cold, 'cold', prompts[0].check, 'loading');
  await until(() => report.events.find(e => e.event === 'ready') || worker.exitCode != null, 'loaded model', 150_000);
  report.diagnostics.model = await api('models/on-device/status');
  assert(report.diagnostics.model.ready);
  const badSubject = await fetch(`${host.endpoint}/api/learning/models/on-device/status`, { headers: { ...headers, 'x-xj-expected-subject': '' } });
  const withoutBearer = await fetch(`${baseUrl}/models`);
  report.diagnostics.boundary = { badSubject: badSubject.status, noBearer: withoutBearer.status };
  assert.equal(badSubject.status, 403);
  assert.equal(withoutBearer.status, 401);
  const provider = await api('models/providers/test-connection', { baseUrl, protocol: 'chat-completions', credential: { action: 'replace', value: token } });
  report.diagnostics.provider = { status: provider.status, modelCount: provider.modelCount, elapsedMs: provider.elapsedMs };
  assert.equal(provider.status, 'passed');
  if (args['workspace-routing']) {
    report.workspaceRouting = await verifyWorkspaceRouting({ registerModel, selectModel, readSelection: () => api('models/selection'), localSource, createActivity, measureDecision,
      ask: async (activity, id, question, check) => chromeQuestion(await prepareQuestion(id, question, activity), id, check, 'workspace-routing') });
    for (const sample of cases.decisions) await measureDecision(sample);
    assert(report.workspaceRouting.passed, 'Workspace conversations did not pass automatic local/cloud routing');
  } else if (!args['cold-only']) await testScenarios(contextWindow);
} catch (error) {
  report.error = error.stack ?? String(error);
  console.error(report.error);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (worker?.pid && worker.exitCode === null) worker.kill();
  await workerExited;
  try {
    await host?.stop();
    await runtime.stop().catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
  } catch (error) {
    report.cleanupError = error.message;
    process.exitCode = 1;
  }
  await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  console.log(`Measurements written to ${out}`);
}
