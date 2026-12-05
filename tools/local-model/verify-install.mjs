import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, parse, resolve } from 'node:path';
import { hostname, tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const { values } = parseArgs({ options: {
  ...Object.fromEntries(['resources','catalog','web','app','out','screenshot'].map(k => [k, { type: 'string' }])),
  'custom-location': { type: 'boolean', default: false },
} });
assert(values.resources && values.out, 'Pass a product resources.json (or installation.json) and --out');
const resourceFile = resolve(values.resources), source = JSON.parse((await readFile(resourceFile, 'utf8')).replace(/^\uFEFF/, ''));
const resources = { ...(source.resources ?? source) };
for (const key of ['nodePath','postgresBin','windowsPrerequisitePath','windowsSessionHelper','webRoot','localModelCatalog'])
  if (resources[key]) resources[key] = resolve(dirname(resourceFile), resources[key]);
if (values.catalog) resources.localModelCatalog = resolve(values.catalog);
if (values.web) resources.webRoot = resolve(values.web);
assert(resources.localModelCatalog);
delete process.env.XJ_ON_DEVICE_MODEL_PORT; delete process.env.XJ_ON_DEVICE_MODEL_TOKEN;
const { createProductRuntimeHost, createProductLearningApplication, openProductRuntime } = await import(values.app
  ? pathToFileURL(resolve(values.app)).href : '@xunjie/product-runtime');
const out = resolve(values.out);
await mkdir(dirname(out), { recursive: true });
const homeBase = values['custom-location'] ? resolve(tmpdir()) : dirname(out);
const root = await mkdtemp(join(homeBase, 'first-install-'));
const customRoot = values['custom-location'] ? await mkdtemp(join(dirname(out), 'model-storage-')) : undefined;
const chosen = customRoot && join(customRoot, '课后 模型');
const workspaceFiles = join(root, 'on-device-model');
const runtime = openProductRuntime({ root, resources });
const startHost = () => createProductRuntimeHost({ root, createApplication: createProductLearningApplication });
let host, browser, page, headers;
const proof = { host: hostname(), time: new Date().toISOString(), phases: [] };
async function api(route, body) {
  const r = await fetch(host.endpoint + '/api/learning/' + route, { headers: { ...headers, 'content-type': 'application/json' },
    method: body ? 'POST' : 'GET', ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
  assert(r.ok, route + ' HTTP ' + r.status);
  return r.json();
}
async function waitFor(check, label, timeout = 180000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = await check();
    if (value) return value;
    await delay(200);
  }
  throw Error('Timed out: ' + label);
}
async function progress() {
  const job = await api('models/on-device/install');
  if (proof.phases.at(-1) !== job.phase) { proof.phases.push(job.phase); console.log(job.phase); }
  assert.notEqual(job.phase, 'failed', job.error);
  return job;
}
try {
  await runtime.install({ profile: 'local' });
  host = await startHost();
  const context = await api('context'), id = context.identities.find(i => i.key === 'personal').identity;
  headers = { 'x-xj-space': 'personal', 'x-xj-namespace': context.clientNamespace, 'x-xj-agent-contract': '3',
    'x-xj-expected-subject': [id.environmentId, id.spaceId, id.principalId].join('.') };
  assert.equal((await api('models/connections')).length, 0);
  assert.equal((await progress()).phase, 'idle');
  const forbidden = await fetch(host.endpoint + '/api/learning/models/on-device/install', { method: 'POST',
    headers: { ...headers, 'x-xj-expected-subject': '', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'start' }) });
  assert.equal(forbidden.status, 403);
  const activity = await api('activities', { requestId: randomUUID(), goal: '首次安装本机模型', question: '', references: [] });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  proof.chrome = browser.version();
  page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  async function settings() {
    await page.goto(host.endpoint + '/?settings=models&space=personal');
    await page.getByRole('tab', { name: '本机模型', exact: true }).click();
    await page.getByRole('tabpanel', { name: '本机模型' }).locator('.st-on-device').waitFor();
    const configure = page.getByRole('button', { name: '配置本机模型', exact: true });
    if (await configure.isVisible()) await configure.click();
  }
  const button = name => page.getByRole('button', { name, exact: true });
  await settings();
  if (chosen) {
    assert((await progress()).location?.path, 'Host must publish the active installation folder');
    assert((await api('models/on-device/probe')).recommendation, 'The packaged runtime must offer a compatible model');
    await button('更改位置').click();
    const drive = page.getByRole('combobox', { name: '选择磁盘' });
    await drive.click();
    await page.getByRole('option', { name: parse(chosen).root, exact: true }).click();
    const pathInput = page.getByRole('textbox', { name: '文件夹路径' });
    await waitFor(async () => await pathInput.inputValue() === parse(chosen).root, 'browse selected drive');
    await pathInput.fill(chosen);
    await button('打开').click();
    await page.getByText('开始下载时创建这个文件夹', { exact: true }).waitFor();
    await button('使用此位置').click();
    await waitFor(async () => (await progress()).location.path === chosen, 'saved folder');
    await assert.rejects(stat(chosen), { code: 'ENOENT' });
    await mkdir(chosen);
    await writeFile(join(chosen, '保留.txt'), 'keep');
    proof.workspaceDrive = parse(root).root;
    proof.modelDrive = parse(chosen).root;
  }
  const startRequest = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname.endsWith('/models/on-device/install') && response.request().postDataJSON().action === 'start');
  await button('下载并配置').click();
  const firstStart = await startRequest;
  assert(firstStart.ok(), 'Initial download request returned HTTP ' + firstStart.status());
  const firstJob = await firstStart.json();
  assert.equal(firstJob.phase, 'downloading', firstJob.error);
  await button('取消').click();
  await waitFor(async () => (await progress()).phase === 'idle', 'cancel');
  if (chosen) {
    assert.deepEqual(await readdir(chosen), ['保留.txt']);
    assert.equal((await progress()).location.path, chosen);
    proof.cancelKeptUserFiles = true;
  }
  await button('下载并配置').click();
  await waitFor(async () => (await progress()).downloadedBytes > 0, 'real transfer');
  await button('暂停').click();
  const paused = await waitFor(async () => { const job = await progress(); return job.phase === 'paused' && job; }, 'pause');
  assert(paused.downloadedBytes > 0 && paused.downloadedBytes < paused.totalBytes);
  let installedPath;
  if (chosen) {
    const journal = JSON.parse(await readFile(join(workspaceFiles, 'install.json'), 'utf8'));
    assert.equal(journal.storage.parent, chosen);
    const files = join(chosen, 'XunJie-Model-' + journal.connectionId);
    installedPath = join(files, journal.pack.sha256);
    const partial = installedPath + '.part';
    const saved = journal.pack.parts
      ? (await Promise.all((await readdir(partial)).map(name => stat(join(partial, name))))).reduce((sum, file) => sum + file.size, 0)
      : (await stat(partial)).size;
    assert.equal(saved, paused.downloadedBytes);
    assert.deepEqual((await readdir(workspaceFiles)).sort(), ['install.json', 'location.json']);
    proof.partialInChosenFolder = true;
  }
  await host.stop(); host = await startHost();
  await settings();
  assert.equal((await progress()).downloadedBytes, paused.downloadedBytes);
  if (chosen) assert.equal((await progress()).location.path, chosen);
  proof.pausedBytesAfterRestart = paused.downloadedBytes;
  const start = Date.now();
  await button('继续下载').click();
  await waitFor(async () => (await progress()).phase === 'ready', 'verified install & binding', 1_200_000);
  proof.resumeToReadyMs = Date.now() - start;
  if (installedPath) {
    assert((await stat(join(installedPath, 'weights/config.json'))).isFile());
    assert((await stat(join(installedPath, 'python/python.exe'))).isFile());
    assert.deepEqual((await readdir(workspaceFiles)).sort(), ['install.json', 'location.json']);
    assert.equal(await readFile(join(chosen, '保留.txt'), 'utf8'), 'keep');
    proof.weightsAndRuntimeInChosenFolder = true;
  }
  await page.getByText('正在运行', { exact: true }).waitFor();
  if (values.screenshot) await page.getByRole('tabpanel', { name: '本机模型' }).screenshot({ path: resolve(values.screenshot) });
  proof.model = await api('models/on-device/status');
  const pointer = (await api('models/selection')).selected;
  assert.equal(pointer?.connection.modelId, 'wepocketmodel-4b');
  assert.equal((await api('models/connections')).length, 1);
  const activityUrl = () => host.endpoint + '/?activity=' + activity.activityId + '&space=personal';
  async function openActivity() {
    await page.goto(activityUrl());
    await page.locator('#activity-title').waitFor();
    const open = button('打开对话'); if (await open.isVisible()) await open.click();
  }
  await openActivity();
  const tag = 'J' + randomInt(1000, 10000), ms = randomInt(15, 90);
  const pane = page.locator('.product-discussion');
  await pane.getByRole('textbox', { name: '你的问题', exact: true }).fill('回执 ' + tag + ' 记载采样间隔为 ' + ms + ' 毫秒。请给出回执编号、采样间隔和单位。');
  const accepted = page.waitForResponse(response => response.request().method() === 'POST'
    && /\/agent-sessions\/[^/]+\/inputs$/.test(new URL(response.url()).pathname));
  await pane.getByRole('button', { name: '发送消息', exact: true }).click();
  const input = await accepted;
  assert(input.ok());
  const { turnId } = await input.json(), sessionId = new URL(input.url()).pathname.split('/').at(-2);
  const conversation = await waitFor(async () => {
    const view = await api('agent-sessions/' + sessionId + '/conversation');
    const turn = view.turns.find(item => item.turnId === turnId);
    if (turn && ['failed','blocked','waiting','interrupted','stopped'].includes(turn.state)) throw Error('Turn ended: ' + turn.state);
    return turn?.state === 'completed' && view;
  }, 'completed activity turn');
  const message = conversation.messages.filter(item => item.turnId === turnId && item.role === 'assistant').at(-1)?.text ?? '';
  assert(message.includes(tag) && new RegExp(ms + '\\s*(毫秒|ms)', 'i').test(message));
  const answer = pane.locator('.chat-message.agent .turn-body').filter({ hasText: tag }).last();
  await waitFor(async () => { const text = await answer.textContent({ timeout: 500 }).catch(() => ''); return text.includes(String(ms)) && text.includes('毫秒'); }, 'correct visible response');
  proof.receipt = { tag, ms, answer: message, turn: 'completed' };
  await host.stop(); host = await startHost();
  await waitFor(async () => (await progress()).phase === 'ready', 'offline relaunch');
  if (chosen) assert.equal((await progress()).location.path, chosen);
  assert.equal((await api('models/selection')).selected.connection.connectionId, pointer.connection.connectionId);
  await openActivity(); await answer.waitFor();
  proof.persistedAnswer = (await answer.innerText()).includes(String(ms));
  assert(proof.persistedAnswer);
  console.log('First-run conversation verified');
} catch (error) {
  proof.error = error.message; console.error(error.message);
  if (page) console.error(await page.getByRole('tabpanel', { name: '本机模型' }).innerText({ timeout: 1000 }).catch(() => ''));
  process.exitCode = 1;
}
finally {
  await browser?.close();
  await host?.stop();
  await runtime.stop();
  for (const [parent, path] of [[homeBase, root], [dirname(out), customRoot]]) {
    if (!path) continue;
    assert.equal(dirname(resolve(path)), parent);
    await rm(path, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
  }
  await writeFile(out, JSON.stringify(proof, null, 2) + '\n');
}
