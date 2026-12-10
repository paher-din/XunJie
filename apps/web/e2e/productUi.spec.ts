import { evidenceDirectory } from './evidence'
import { resolvePostgresBin, resolvePostgresVersion } from './postgres'
import { test, expect, type Page } from '@playwright/test'
import { randomUUID, createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir, release } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openProductRuntime, createProductRuntimeHost, createProductLearningApplication, resolveCredential } from '@xunjie/product-runtime'
import { controlledActionReceiver } from '../../server/tests/support/action-receiver.mjs'
import { annotationPackage } from '../../../components/material-annotation/package.mjs'
import { aluPackage, aluCoursePackage } from '../../../components/alu-experiment/package.mjs'
import type { AgentConversation } from '@xunjie/contracts/agent-service'
import { openStorage, createFileBackend } from '@xunjie/storage'
import { canonicalDigest } from '@xunjie/storage/identity'
import { agentServiceMigrations } from '@xunjie/agents/transport/session-storage'
import { importLegacyAgentHistory } from '../../../packages/product-runtime/dist/legacy-agent-history.js'
import { fixedPdf } from '../../server/tests/fixtures/pdf-material.mjs'
import { courseTaskCard, createWorkFile, openCourseTasks, openWorkFileActions, openWorkspacePopover, renameWorkFile,
  selectProductSpace, useEmbeddedSchoolFixture, useReturningStudent } from './support/product-ui'

const postgresBin = resolvePostgresBin()
// 整套跳过会让一次没跑的验收看起来像通过；推送闸门用 XUNJIE_E2E_REQUIRE=1 把这种情况变成失败。
if (!postgresBin) {
  const message = '没有找到原生 PostgreSQL，产品验收无法在真实运行时上执行。设置 XUNJIE_PRODUCT_POSTGRES_BIN 或安装桌面端环境。'
  if (process.env.XUNJIE_E2E_REQUIRE === '1') throw new Error(message)
  console.warn(`[productUi] ${message} 本次全部跳过，不算通过。`)
}
test.skip(!postgresBin, 'Requires the native PostgreSQL distribution')
/** 手动闸门没有超时：等不到就挂到整条用例超时，栈里看不出卡在哪一步。 */
async function within<T>(promise: Promise<T>, label: string, ms = 30_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} 在 ${ms}ms 内没有发生`)), ms)
    })])
  } finally { if (timer) clearTimeout(timer) }
}
test.use({ trace: 'off' })
// 首启引导由设备本地记录决定（apps/web/src/first-run/first-run.ts:18）。这些用例验证的是引导之后的主界面，
// 而每个测试的浏览器上下文默认没有这条记录，会先落在连接/引导页；统一先记为已完成，让用例从主界面开始。
test.beforeEach(async ({ page }) => useReturningStudent(page))
const receiver = controlledActionReceiver('ui-regression-receiver')
let root = '', endpoint = '', browserVersion = '', headless = true
let runtime: ReturnType<typeof openProductRuntime>
let host: Awaited<ReturnType<typeof createProductRuntimeHost>>
const cases: { name: string; status: string | undefined; durationMs: number }[] = []
const output = evidenceDirectory('159')
test.beforeAll(async ({ browser }, info) => {
  test.setTimeout(180_000)
  browserVersion = browser.version(); headless = info.project.use.headless !== false
  if (output) await mkdir(output, { recursive: true })
  root = await mkdtemp(join(tmpdir(), 'xj-ui159-tests-'))
  runtime = openProductRuntime({ root, resources: { nodePath: process.execPath, nodeVersion: '24.21.0', postgresBin,
    postgresVersion: postgresBin ? resolvePostgresVersion(postgresBin) : '', webRoot: process.env.XUNJIE_PRODUCT_WEB_ROOT ?? fileURLToPath(new URL('../dist-runtime', import.meta.url)),
    windowsPrerequisitePath: fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)) } })
  await runtime.install({ profile: 'local' })
  host = await createProductRuntimeHost({ root, createApplication: context =>
    createProductLearningApplication({ ...context, filesRoot: join(root, 'XunJie') }, { receivers: [receiver] }) })
  endpoint = host.endpoint
})
test.afterEach(async ({}, info) => { cases.push({ name: info.title, status: info.status, durationMs: info.duration }) })
test.afterAll(async () => {
  await host?.stop(); await runtime?.stop()
  if (output) await writeFile(join(output, `product-ui-${process.platform}.json`), JSON.stringify({ measuredAt: new Date().toISOString(),
    platform: process.platform, arch: process.arch, osRelease: release(), node: process.version,
    browser: 'installed Chrome', browserVersion, headless, backend: 'production host, native PostgreSQL, built product UI',
    receiver: 'controlled test receiver; no real Agent or teaching outcome', cases }, null, 2))
  if (root) await rm(root, { recursive: true, force: true })
})
async function openPersonalActivityFromHome(page: Page, goal = '自主学习-' + randomUUID()) {
  const response = await page.request.post(endpoint + '/api/learning/activities', {
    headers: { 'x-xj-space': 'personal' }, data: { requestId: randomUUID(), goal, question: '', references: [] },
  })
  expect(response.status()).toBe(200)
  const { activityId: id } = await response.json() as { activityId: string }
  await page.goto(endpoint)
  await selectProductSpace(page, '个人空间')
  await page.locator(`[data-activity-id="${id}"]`).click()
  await expect(page.locator('#activity-title')).toHaveText(goal)
  expect(new URL(page.url()).searchParams.get('activity')).toBe(id)
  return id
}

async function useImageModel(page: Page) {
  const headers = { 'x-xj-space': 'personal' }
  const connectionId = randomUUID()
  const created = await page.request.post(endpoint + '/api/learning/models/connections', { headers, data: {
    requestId: randomUUID(), connectionId, expectedVersion: 0, name: 'PDF 框选模型', protocol: 'chat-completions',
    baseUrl: 'http://127.0.0.1:9/v1', path: '/chat/completions', modelId: 'pdf-region-fixture',
    dialect: 'standard', parameterMode: 'plain', enabled: true, imageInput: true, contextWindow: 128_000,
    maxOutputTokens: 1024, credential: { action: 'replace', value: 'synthetic-pdf-region-model' } } })
  expect(created.status()).toBe(200)
  const current = await page.request.get(endpoint + '/api/learning/models/selection', { headers })
  expect(current.status()).toBe(200)
  const { version } = await current.json() as { version: number }
  const selected = await page.request.post(endpoint + '/api/learning/models/selection', { headers, data: {
    requestId: randomUUID(), expectedVersion: version, source: { kind: 'personal', connectionId, owner: 'self' } } })
  expect(selected.status()).toBe(200)
}

async function newFile(page: Page, name: string) {
  await createWorkFile(page, name)
  await page.locator('.monaco-editor textarea').focus()
}
const readWorks = async (page: Page, id: string) => (await page.request.get(endpoint + '/api/learning/workspaces/' + id,
  { headers: { 'x-xj-space': 'personal' } })).json()

test('the personal desktop account is readable before JavaScript and retains live settings actions', async ({ page }) => {
  expect((await page.request.get(endpoint + '/api/learning/context')).ok()).toBe(true)
  let resume!: () => void
  const scripts = new Promise<void>(done => { resume = done })
  await page.addInitScript(() => localStorage.setItem('theme.v1', 'dark'))
  await page.route(/\/assets\/[^/]+\.js$/, async route => {
    if (!new URL(route.request().url()).pathname.includes('/initial-theme-')) await scripts
    await route.continue()
  })
  try {
    const response = await page.goto(endpoint + '/?settings=account', { waitUntil: 'commit' })
    expect(response!.headers()['cache-control']).toBe('private, no-store')
    // 首启状态只存在设备本地，服务端首帧只能给一块品牌等待区；账号内容由浏览器接管后出现。
    await expect(page.locator('.fr-boot')).toContainText('正在打开学习空间…')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  } finally { resume() }
  await expect(page.locator('.product-settings-identity')).toContainText('个人学习空间')
  await expect(page.locator('.product-settings-identity')).toBeInViewport()
  const schoolLogin = page.getByRole('button', { name: '登录学校', exact: true })
  await expect(schoolLogin).toBeEnabled()
  await expect(page.getByRole('heading', { name: '学校登录', exact: true })).toBeVisible()
  expect((await page.request.get(endpoint + '/index-local-account.html')).status()).toBe(404)
  for (const path of ['/?settings=account&space=school', '/?settings=models', '/']) {
    expect(await (await page.request.get(endpoint + path)).text()).not.toContain('data-local-account-preview')
  }
  const withSession = await page.request.get(endpoint + '/?settings=account', { headers: { cookie: 'session=fixture' } })
  expect(await withSession.text()).not.toContain('data-local-account-preview')
})

test('personal home shows owner project titles before JavaScript and opens the same project after startup', async ({ page }) => {
  expect((await page.request.get(endpoint + '/api/learning/context')).ok()).toBe(true)
  const title = '学生项目 <图表> & 输入 ' + randomUUID()
  const created = await page.request.post(endpoint + '/api/learning/activities', {
    headers: { 'x-xj-space': 'personal' }, data: { requestId: randomUUID(), goal: title, question: '', references: [] },
  })
  expect(created.ok()).toBe(true)
  const { activityId } = await created.json()
  await page.goto(endpoint)
  const dashboard = page.locator('#root .dash-section')
  await dashboard.getByRole('button', { name: '编辑', exact: true }).click()
  await dashboard.locator('.t-item').filter({ hasText: '学习投入构成' }).getByRole('button').click()
  await dashboard.getByRole('button', { name: '完成', exact: true }).click()
  const widgets = await dashboard.locator('.dash-grid > .db-card').allTextContents()
  expect(widgets.length).toBe(3)
  let resume!: () => void
  const scripts = new Promise<void>(done => { resume = done })
  await page.route(/\/assets\/[^/]+\.js$/, async route => {
    if (!/\/(initial-theme|local-home-layout)-/.test(route.request().url())) await scripts
    await route.continue()
  })
  try {
    const response = await page.goto(endpoint + '/?space=personal', { waitUntil: 'commit' })
    expect(response!.headers()['cache-control']).toBe('private, no-store')
    const preview = page.locator('#local-home-preview')
    await expect(preview.locator('.db-continue h3')).toHaveText(title)
    await expect(preview.locator(`[data-activity-id="${activityId}"]`)).toBeDisabled()
    await expect(preview.getByRole('heading', { name: title, exact: true }).first()).toBeInViewport()
    await expect.poll(() => preview.locator('.dash-grid > .db-card').allTextContents()).toEqual(widgets)
  } finally { resume() }
  const card = page.locator(`#root [data-activity-id="${activityId}"]`)
  await expect(card).toBeEnabled()
  await expect(page.locator('#local-home-preview')).toHaveCount(0)
  await card.click()
  await expect(page.locator('#activity-title')).toHaveText(title)
  const foreignRequests: Record<string, string>[] = [{ cookie: 'other-session=1' }, { 'sec-fetch-site': 'cross-site' }]
  for (const headers of foreignRequests) {
    const response = await page.request.get(endpoint + '/', { headers })
    expect(await response.text()).not.toContain(activityId)
  }
  expect((await page.request.get(endpoint + '/index-local-home.html')).status()).toBe(404)
})

test('long student history keeps the reading position when prepending and the rail can reach every message', async ({ page }) => {
  const sessionId = randomUUID(), turnId = randomUUID()
  const created = await page.request.post(endpoint + '/api/learning/agent-sessions', {
    headers: { 'x-xj-space': 'personal', 'x-xj-agent-contract': '3' },
    data: { requestId: randomUUID(), sessionId, scenario: 'student-assistant', title: '历史阅读位置' },
  })
  expect(created.status()).toBe(200)
  const messages: AgentConversation['messages'] = Array.from({ length: 500 }, (_, i) => ({
    messageId: 'history-' + i, role: i % 2 ? 'assistant' : 'user', turnId, createdAt: new Date(Date.UTC(2026, 9, 1) + i * 1000).toISOString(),
    state: 'settled', text: '第 ' + (i + 1) + ' 条课堂记录。',
  }))
  const session = await created.json()
  const conversation = { sessionId, lastSeq: 0, reset: true, messages, inputs: [], turns: [], tools: [], questions: [], workspaces: [] }
  const owner = session.owner.target.serviceId
  const storage = await openStorage({ binding: JSON.parse(await resolveCredential(root, 'storage-' + owner)), migrations: agentServiceMigrations,
    backend: createFileBackend({ id: 'teaching-agent', root: join(root, 'learning-resources/teaching-agent') }) })
  try {
    await importLegacyAgentHistory(storage, { session: { sessionId, identity: session.identity, scenario: session.scenario, createdAt: session.createdAt },
      conversation, source: { activityId: randomUUID(), digest: canonicalDigest(conversation) } })
  } finally { await storage.close() }
  const responses: string[] = []
  page.on('request', request => { if (request.url().includes(sessionId + '/conversation')) responses.push(request.url()) })
  const head = page.waitForResponse(response => response.url().endsWith(sessionId + '/conversation?after=0&history=recent'))
  await page.goto(endpoint + '/?space=personal&view=agent&session=' + sessionId)
  const scroller = page.locator('.chat-wrap'), rows = scroller.locator('[data-message-id]')
  const rail = page.getByRole('navigation', { name: '消息导航' })
  await expect(rows).toHaveCount(40)
  const initial = await (await head).json()
  expect(initial.conversation.messages.map((m: { messageId: string }) => m.messageId)).toEqual(messages.slice(-40).map(m => m.messageId))
  expect(responses.filter(url => !new URL(url).searchParams.has('known'))).toHaveLength(1)
  const wrongSubject = await page.request.get(endpoint + '/api/learning/agent-sessions/' + sessionId
    + '/conversation?after=0&history=page&page=0&tag=' + initial.tags[0], { headers: {
    'x-xj-space': 'personal', 'x-xj-agent-contract': '3', 'x-xj-expected-subject': [randomUUID(), randomUUID(), randomUUID()].join('.'),
  } })
  expect(wrongSubject.status()).toBe(403)
  await expect(rail.getByRole('button')).toHaveCount(500)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await expect.poll(() => scroller.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(4)
  const anchor = await scroller.evaluate(el => {
    el.scrollTop = 0
    const first = el.querySelector<HTMLElement>('[data-message-id]')!
    return { id: first.dataset.messageId!, top: first.getBoundingClientRect().top }
  })
  await expect.poll(() => rows.count()).toBeGreaterThan(40)
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const actual = await scroller.locator('[data-message-id="' + anchor.id + '"]').evaluate(el => el.getBoundingClientRect().top)
  expect(Math.abs(actual - anchor.top)).toBeLessThanOrEqual(2)
  const failPages = '**/agent-sessions/' + sessionId + '/conversation?*history=page*'
  await page.route(failPages, route => route.abort('internetdisconnected'))
  await rail.getByRole('button', { name: '跳到第 1 条消息（我）', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: '更早的消息暂时无法读取' })).toBeVisible()
  await expect(rows.last()).toContainText(messages[499]!.text)
  await page.unroute(failPages)
  await page.getByRole('button', { name: '重试跳到第 1 条消息', exact: true }).click()
  await expect(scroller.locator('[data-message-id="history-0"]')).toBeInViewport()
  const last = rail.getByRole('button', { name: '跳到第 500 条消息（学习助手）', exact: true })
  await last.focus(); await last.press('Enter')
  await expect(last).toHaveAttribute('aria-current', 'true')
  await expect(scroller.locator('[data-message-id="history-499"]')).toBeInViewport()
  expect(responses.every(url => new URL(url).searchParams.has('history'))).toBe(true)
})

test('the home stays usable through browser idle and first requests model settings on navigation', async ({ page }) => {
  const modelRequests: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (/\/PersonalModelSettings-[^/]+\.js$/.test(path)) modelRequests.push(path)
  })
  await page.goto(endpoint)
  await expect(page.getByRole('group', { name: '课程分类' })).toBeVisible()
  await page.evaluate(() => new Promise<void>(done => requestIdleCallback(() => done(), { timeout: 3000 })))
  await page.waitForLoadState('networkidle')
  expect(modelRequests).toEqual([])
  await page.getByRole('button', { name: '设置与帮助', exact: true }).click()
  await page.getByRole('button', { name: '模型', exact: true }).click()
  await expect(page.getByRole('heading', { name: '模型', exact: true })).toBeVisible()
  await expect.poll(() => modelRequests.length).toBeGreaterThan(0)
})

test('default product entry uses shared UI and stable file identities through rename, deletion and recreation', async ({ page }) => {
  await page.addInitScript(() => {
    const fault = { refuse: false }
    Object.assign(window, { fileDeletionFault: fault })
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      if (fault.refuse && this.name === 'workspaces' && value.files?.length === 0)
        throw new DOMException('Controlled refusal of deletion', 'QuotaExceededError')
      return put.call(this, value, key)
    }
  })
  const id = await openPersonalActivityFromHome(page)
  await expect(page.locator('.shell.immersive')).toBeVisible()
  const status = page.locator('.ws-topbar').getByRole('region', { name: '工作区状态' })
  await expect(status).toHaveCount(0)
  await newFile(page, '中文.txt')
  await page.keyboard.insertText('第一份原文')
  await expect.poll(async () => (await readWorks(page, id)).files[0]?.value).toBe('第一份原文')
  // 正常保存由本机自动完成，顶栏不常驻任何状态；这里确认作品确实落盘且没有残留保存入口。
  await expect(page.locator('.ws-topbar').getByText('已保存', { exact: true })).toHaveCount(0)
  const first = (await readWorks(page, id)).files[0]
  await page.getByRole('button', { name: '关闭 中文.txt 的标签', exact: true }).click()
  await expect(page.getByRole('button', { name: '中文.txt', exact: true })).toHaveCount(0)
  const menu = await openWorkspacePopover(page, '文件')
  await menu.getByRole('button', { name: '中文.txt', exact: true }).click()
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('第一份原文')
  await renameWorkFile(page, '中文.txt', '改名.txt')
  await expect.poll(async () => (await readWorks(page, id)).files[0]?.name).toBe('改名.txt')
  expect((await readWorks(page, id)).files[0].objectId).toBe(first.objectId)
  const row = await openWorkFileActions(page, '改名.txt')
  const [download] = await Promise.all([page.waitForEvent('download'), row.getByRole('button', { name: '导出作品备份' }).click()])
  expect(download.suggestedFilename()).toBe('循阶作品备份.json')
  await download.delete()
  await row.getByRole('button', { name: '删除', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '删除文件' })
  await page.evaluate(() => { (window as unknown as { fileDeletionFault: { refuse: boolean } }).fileDeletionFault.refuse = true })
  await dialog.getByRole('button', { name: '删除文件' }).click()
  await expect(dialog.getByRole('alert')).toContainText('本机未确认删除文件')
  await expect(page.locator('.cw-filetab.active')).toContainText('改名.txt')
  expect((await readWorks(page, id)).files[0]?.objectId).toBe(first.objectId)
  await page.evaluate(() => { (window as unknown as { fileDeletionFault: { refuse: boolean } }).fileDeletionFault.refuse = false })
  await dialog.getByRole('button', { name: '删除文件' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await readWorks(page, id)).files).toHaveLength(0)
  await newFile(page, '改名.txt'); await page.keyboard.insertText('同名新作品')
  await expect.poll(async () => (await readWorks(page, id)).files[0]?.value).toBe('同名新作品')
  expect((await readWorks(page, id)).files[0].objectId).not.toBe(first.objectId)
  await page.getByRole('button', { name: '返回活动列表', exact: true }).click()
  await expect(page.locator('.brand')).toBeVisible()
  await expect(page.locator('.product-home')).toBeVisible()
  await expect(page.locator(`[data-activity-id="${id}"]`)).toBeFocused()
  await page.goBack()
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('同名新作品')
  await page.goForward()
  await expect(page.getByRole('heading', { name: '我的课程' })).toBeVisible()
  await expect(page.getByRole('button', { name: /保存|冻结|确认作品/ })).toHaveCount(0)
  await expect(page.getByText(/演示统计|热力/)).toHaveCount(0)
})

test('workspace discussion starts reading events on first open and keeps the draft when collapsed', async ({ page }) => {
  const eventReads: string[] = []
  page.on('request', request => {
    if (/\/agent-sessions\/[^/]+\/events$/.test(new URL(request.url()).pathname)) eventReads.push(request.url())
  })
  await openPersonalActivityFromHome(page)
  expect(eventReads).toHaveLength(0)
  const open = page.getByRole('button', { name: '打开对话', exact: true, expanded: false })
  await open.click()
  const panel = page.getByRole('complementary', { name: '问题与引用', exact: true })
  const question = panel.getByRole('textbox', { name: '你的问题', exact: true })
  await question.fill('保留这段工作区草稿')
  await expect.poll(() => eventReads.length).toBeGreaterThan(0)
  await page.getByRole('button', { name: '收起对话', exact: true }).click()
  await expect(open).toBeFocused()
  await open.press('Enter')
  await expect(question).toHaveValue('保留这段工作区草稿')
})

test('the workspace shows an error when an image attachment cannot be decoded', async ({ page }) => {
  await openPersonalActivityFromHome(page)
  await page.getByRole('button', { name: '打开对话', exact: true }).click()
  const composer = page.getByRole('complementary', { name: '问题与引用', exact: true })
  await expect(composer.getByRole('textbox', { name: '你的问题', exact: true })).toBeEnabled()
  await composer.locator('input[type=file]').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not a PNG') })
  await expect(page.getByText('无法读取这张图片。', { exact: true })).toBeVisible()
})

function threePagePdf() {
  const pageStream = (text: string) => {
    const body = `BT /F1 18 Tf 30 420 Td (${text}) Tj ET`
    return `<< /Length ${Buffer.byteLength(body)} >>\nstream\n${body}\nendstream`
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 560 440] /Resources << /Font << /F1 6 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 500] /Resources << /Font << /F1 6 0 R >> >> /Contents 8 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 500] /Resources << /Font << /F1 6 0 R >> >> /Contents 9 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    pageStream('Page 1 content'),
    pageStream('Page 2 content'),
    pageStream('Page 3 content'),
  ]
  let pdf = '%PDF-1.7\n'
  const offsets = [0]
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(pdf))
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  pdf += offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')
  return Buffer.from(pdf + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
}

test('local PDF reader keeps continuous pages, navigation and two-page zoom in sync', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openPersonalActivityFromHome(page)
  await page.getByRole('tab', { name: '学习资料', exact: true }).click()
  await page.getByRole('group', { name: '资料分类' }).getByRole('button', { name: '个人 PDF', exact: true }).click()
  await page.getByRole('region', { name: '个人 PDF', exact: true }).locator('input[type=file]')
    .setInputFiles({ name: '连续翻页讲义.pdf', mimeType: 'application/pdf', buffer: threePagePdf() })

  const reader = page.getByRole('region', { name: 'PDF 阅读区', exact: true })
  const viewport = reader.locator('.pdf-reading')
  const pageInput = reader.getByRole('textbox', { name: '实际 PDF 页码', exact: true })
  const prevButton = reader.getByRole('button', { name: '上一页', exact: true })
  const nextButton = reader.getByRole('button', { name: '下一页', exact: true })

  await expect(reader.locator('[data-pdf-page]')).toHaveCount(3)
  await expect(reader.locator('[data-pdf-page="1"] canvas')).toBeVisible()
  await expect(pageInput).toHaveValue('1')
  await expect(prevButton).toBeDisabled()
  await expect(nextButton).toBeEnabled()
  await expect.poll(() => viewport.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)

  await reader.getByText('页面缩略图', { exact: true }).click()
  const thumbnailList = reader.getByRole('navigation', { name: 'PDF 页面缩略图' })
  await expect(thumbnailList.getByRole('button', { name: '第 1 页', exact: true })).toHaveAttribute('aria-current', 'page')

  await nextButton.click()
  await expect(pageInput).toHaveValue('2')
  await expect(reader.locator('[data-pdf-page="2"] canvas')).toBeVisible()
  await thumbnailList.getByRole('button', { name: '第 3 页', exact: true }).click()
  await expect(pageInput).toHaveValue('3')
  await expect(nextButton).toBeDisabled()

  await pageInput.fill('2')
  await pageInput.press('Enter')
  await expect(pageInput).toHaveValue('2')
  await reader.getByRole('button', { name: '相邻两页', exact: true }).click()
  await expect(reader.locator('.pdf-page-count')).toContainText('– 3')
  await expect(reader.locator('[data-pdf-page="2"] canvas')).toBeVisible()
  await expect(reader.locator('[data-pdf-page="3"] canvas')).toBeVisible()
  await expect(thumbnailList.locator('[data-in-view]')).toHaveCount(2)

  const zoomSlider = reader.getByRole('slider', { name: 'PDF 缩放比例', exact: true })
  await zoomSlider.press('End')
  await expect.poll(() => viewport.evaluate(el => el.scrollWidth > el.clientWidth + 1)).toBe(true)
  await reader.getByRole('button', { name: '适合宽度', exact: true }).click()
  await expect.poll(() => viewport.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await expect.poll(() => viewport.evaluate(el => {
    const width = el.querySelector('[data-pdf-page="3"]')!.getBoundingClientRect().width
    return width
  })).toBeGreaterThan(200)
  await reader.getByRole('button', { name: '默认', exact: true }).click()
  await reader.getByRole('button', { name: '单页', exact: true }).click()
  await expect(pageInput).toHaveValue('2')
  await expect(reader.locator('[data-pdf-page]')).toHaveCount(3)
})

test('PDF native text selection adds a quote citation and locates its page', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openPersonalActivityFromHome(page)
  await page.getByRole('tab', { name: '学习资料', exact: true }).click()
  const categories = page.getByRole('group', { name: '资料分类' })
  await categories.getByRole('button', { name: '个人 PDF', exact: true }).click()
  const library = page.getByRole('region', { name: '个人 PDF', exact: true })
  const pdfName = '文字层讲义.pdf'
  await library.locator('input[type=file]').setInputFiles({ name: pdfName, mimeType: 'application/pdf', buffer: threePagePdf() })

  const reader = page.getByRole('region', { name: 'PDF 阅读区', exact: true })
  const span = reader.locator('[data-pdf-page="1"] .pdf-page-text-layer span').filter({ hasText: 'Page 1 content' }).first()
  await expect(span).toHaveText('Page 1 content')
  const box = await span.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.move(box!.x + 2, box!.y + box!.height / 2)
  await page.mouse.down()
  await page.mouse.move(box!.x + box!.width - 2, box!.y + box!.height / 2, { steps: 8 })
  await page.mouse.up()
  const addText = reader.getByRole('button', { name: '引用文字', exact: true })
  await expect(addText).toBeEnabled()
  await addText.click()

  const references = page.getByRole('region', { name: '上下文引用', exact: true })
  const citation = references.getByRole('button', { name: `定位引用 1：${pdfName} · 第 1 页`, exact: true })
  await expect(citation).toBeVisible()
  await references.getByText('查看引用片段', { exact: true }).click()
  await expect(references.getByText('Page 1 content', { exact: true })).toBeVisible()

  const pageInput = reader.getByRole('textbox', { name: '实际 PDF 页码', exact: true })
  await pageInput.fill('2')
  await pageInput.press('Enter')
  await expect(pageInput).toHaveValue('2')
  await citation.click()
  await expect(pageInput).toHaveValue('1')

  const resynced = page.waitForResponse(response => response.request().method() === 'GET'
    && new URL(response.url()).pathname.startsWith('/api/learning/pdf/'))
  await reader.getByRole('button', { name: '返回 PDF 列表', exact: true }).click()
  await library.getByRole('button', { name: pdfName + '的更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '移除', exact: true }).click()
  await expect(library.getByRole('button', { name: pdfName, exact: true })).toHaveCount(0)
  await categories.getByRole('button', { name: '个人笔记', exact: true }).click()
  await categories.getByRole('button', { name: '个人 PDF', exact: true }).click()
  await resynced
  await expect(library.getByRole('button', { name: '添加 PDF', exact: true })).toBeVisible()
  await page.locator('button.ws-topbar-ask').click()
  await expect(citation).toBeVisible()
  await citation.click()
  await expect(page.getByText('原文件已移除或页码已变化，引用文字仍保留。', { exact: true })).toBeVisible()
})

test('PDF region selection adds one image citation that survives removing the file', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await useImageModel(page)
  await openPersonalActivityFromHome(page)
  await page.getByRole('tab', { name: '学习资料', exact: true }).click()
  const categories = page.getByRole('group', { name: '资料分类' })
  await categories.getByRole('button', { name: '个人 PDF', exact: true }).click()
  const library = page.getByRole('region', { name: '个人 PDF', exact: true })
  const pdfName = '选区讲义.pdf'
  await library.locator('input[type=file]').setInputFiles({ name: pdfName, mimeType: 'application/pdf', buffer: fixedPdf() })

  const reader = page.getByRole('region', { name: 'PDF 阅读区', exact: true })
  await expect(reader.locator('[data-pdf-page="1"] canvas')).toBeVisible()
  const tools = reader.getByRole('button', { name: 'PDF 工具侧栏', exact: true })
  if (await tools.getAttribute('aria-expanded') !== 'true') await tools.click()
  await reader.getByRole('button', { name: '框选区域', exact: true }).click()
  const frame = (await reader.locator('[data-pdf-page="1"] .pdf-page-selection').boundingBox())!
  await page.mouse.move(frame.x + frame.width * .13, frame.y + frame.height * .18)
  await page.mouse.down()
  await page.mouse.move(frame.x + frame.width * .79, frame.y + frame.height * .42, { steps: 10 })
  await page.mouse.up()
  await reader.getByRole('button', { name: '引用选区', exact: true }).click()

  const citation = page.getByRole('button', { name: /^定位引用 1：选区讲义\.pdf · 第 1 页$/ })
  await expect(citation).toBeVisible()
  await expect(page.getByRole('region', { name: '上下文引用' }).locator('img')).toHaveCount(1)
  await expect(reader.getByRole('button', { name: '框选区域', exact: true })).toHaveAttribute('aria-pressed', 'false')

  const resynced = page.waitForResponse(response => response.request().method() === 'GET'
    && new URL(response.url()).pathname.startsWith('/api/learning/pdf/'))
  await reader.getByRole('button', { name: '返回 PDF 列表', exact: true }).click()
  await library.getByRole('button', { name: pdfName + '的更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '移除', exact: true }).click()
  await expect(library.getByRole('button', { name: pdfName, exact: true })).toHaveCount(0)
  await categories.getByRole('button', { name: '个人笔记', exact: true }).click()
  await categories.getByRole('button', { name: '个人 PDF', exact: true }).click()
  await resynced
  await expect(library.getByRole('button', { name: '添加 PDF', exact: true })).toBeVisible()

  await page.locator('button.ws-topbar-ask').click()
  await expect(citation).toBeVisible()
  await citation.click()
  await expect(page.getByText('原文件已移除或页码已变化，引用图仍保留。', { exact: true })).toBeVisible()
  await expect(citation).toBeVisible()
})

test('a directly attached PDF becomes one first-page image reference and uploads the document', async ({ page }) => {
  const fullTextReads: string[] = []
  const actionBodies: string[] = []
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname
    if (/\/pdf\/[^/]+\/read$/.test(pathname)) fullTextReads.push(request.url())
    const body = request.postData()
    if (request.method() === 'POST' && body?.includes('"kind":"pdf-region"')) actionBodies.push(body)
  })
  await useImageModel(page)
  const activityId = await openPersonalActivityFromHome(page)
  await page.getByRole('button', { name: '打开对话', exact: true }).click()
  const composer = page.getByRole('complementary', { name: '问题与引用', exact: true })
  const question = composer.getByRole('textbox', { name: '你的问题', exact: true })
  await question.fill('核对这份直传讲义')
  const uploaded = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/learning/pdf/${activityId}`)
  await composer.locator('input[type=file]').setInputFiles({ name: '直传讲义.pdf', mimeType: 'application/pdf', buffer: fixedPdf() })
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  const document = await (await uploaded).json() as { documentId: string, state: string, pageCount: number, removedAt: string | null }
  expect(document).toMatchObject({ state: 'ready', pageCount: 2 })
  expect(document.removedAt ?? null).toBeNull()
  await expect.poll(() => actionBodies.length).toBeGreaterThan(0)
  const action = actionBodies.at(-1)!
  expect(action).toContain('"kind":"pdf-region"')
  expect(action).toContain(`"documentId":"${document.documentId}"`)
  expect(action).toContain('"page":1')
  expect(action).toContain('"name":"直传讲义.pdf · 第 1 页"')
  expect(fullTextReads).toHaveLength(0)
  const stored = await page.request.get(endpoint + `/api/learning/pdf/${activityId}/documents/${document.documentId}`,
    { headers: { 'x-xj-space': 'personal' } })
  expect(stored.status()).toBe(200)
  expect(await stored.json()).toMatchObject({ documentId: document.documentId, state: 'ready', pageCount: 2 })
  const library = await readdir(join(root, 'XunJie', '资料库'), { recursive: true, withFileTypes: true })
  const indexes = library.filter(entry => entry.isFile() && entry.name.startsWith('直传讲义.pdf--'))
  expect(indexes).toHaveLength(1)
  const index = join(indexes[0]!.parentPath, indexes[0]!.name)
  const html = await readFile(index, 'utf8')
  const link = html.match(/href="([^"]+)">直传讲义\.pdf<\/a>/)
  expect(link).not.toBeNull()
  expect(await readFile(new URL(link![1]!, pathToFileURL(index)))).toEqual(fixedPdf())
})

test('personal notes keep text and formatting while typing common Markdown', async ({ page }) => {
  await openPersonalActivityFromHome(page)
  await page.getByRole('tab', { name: '学习资料', exact: true }).click()
  await page.getByRole('button', { name: '个人笔记', exact: true }).click()
  const notes = page.getByRole('region', { name: '个人笔记', exact: true })
  await notes.getByRole('button', { name: '添加笔记', exact: true }).click()
  await notes.getByLabel('个人笔记名称').fill('Markdown 键盘验收')
  await notes.getByLabel('个人笔记正文').fill('待替换')
  await notes.getByRole('button', { name: '保存笔记', exact: true }).click()
  await notes.getByRole('button', { name: 'Markdown 键盘验收', exact: true }).click()
  const note = page.getByRole('region', { name: '个人笔记阅读区', exact: true })
  await note.getByRole('button', { name: '编辑笔记', exact: true }).click()
  const editor = note.getByRole('textbox', { name: '更新个人笔记正文', exact: true })
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  await editor.press(`${modifier}+a`)
  await page.keyboard.press('Backspace')

  const lines = [
    '# Heading', '', 'Mix **bold** *italic* ~~strike~~ `code` [site](https://example.com) $x^2$ done.', '',
    'Read &amp; \\* ![alt label](https://example.com/image).', '',
    '- First', 'Second', '', '8. Eight', 'Nine', '', '- [x] Complete', 'Pending', '', '> Quote one', 'Quote two', '',
    '```js', 'let result = 42;', '```', '', '$$', 'y^2 + 1', '$$', '', '---', '', 'Paragraph after blocks.',
  ]
  for (const [index, line] of lines.entries()) {
    if (index) await page.keyboard.press('Enter')
    if (line) await page.keyboard.type(line)
  }

  await expect(editor.getByRole('heading', { name: 'Heading', exact: true })).toBeVisible()
  await expect(editor.locator('strong')).toHaveText('bold')
  await expect(editor.locator('em')).toHaveText('italic')
  await expect(editor.locator('s')).toHaveText('strike')
  await expect(editor.locator('.personal-note-link')).toHaveText('site')
  await expect(editor.locator('.personal-note-literal')).toHaveText(['&', '*', 'alt label'])
  await expect(editor.locator('ol[start="8"] li')).toHaveText(['Eight', 'Nine'])
  await expect(editor.locator('li input[checked]')).toHaveCount(1)
  await expect(editor.locator('li input:not([checked])')).toHaveCount(1)
  await expect(editor.locator('blockquote')).toContainText('Quote two')
  await expect(editor.locator('pre code')).toHaveText('let result = 42;')
  await expect(editor.locator('math')).toHaveCount(2)
  await expect(editor.locator('hr')).toHaveCount(1)

  const visibleSyntax = editor.locator('.personal-note-syntax')
  await expect(visibleSyntax).toHaveCount(0)
  await editor.locator('strong').click()
  await expect(visibleSyntax).toHaveText(['**', '**'])
  await expect(editor.locator('strong')).toHaveText('bold')
  await editor.locator('em').click()
  await expect(visibleSyntax).toHaveText(['*', '*'])
  await note.getByRole('button', { name: '取消', exact: true }).focus()
  await expect(visibleSyntax).toHaveCount(0)

  await editor.locator('strong').dblclick()
  await page.keyboard.press(`${modifier}+i`)
  await expect(editor.locator('strong em, em strong')).toHaveText('bold')
  await page.keyboard.press(`${modifier}+i`)
  await expect(editor.locator('strong')).toHaveText('bold')
  await expect(editor.locator('strong em, em strong')).toHaveCount(0)

  const quote = editor.locator('blockquote p')
  await quote.scrollIntoViewIfNeeded()
  const secondLine = await quote.evaluate(paragraph => {
    const text = paragraph.firstChild!
    const range = paragraph.ownerDocument.createRange()
    range.setStart(text, text.textContent!.indexOf('Quote two') + 3)
    range.collapse(true)
    const rect = range.getBoundingClientRect()
    return { x: rect.left, y: (rect.top + rect.bottom) / 2 }
  })
  await page.mouse.click(secondLine.x, secondLine.y)
  await page.keyboard.insertText('※')
  await expect(editor.locator('.cm-line').filter({ hasText: 'Quo※te two' })).toBeVisible()
  await page.keyboard.press(`${modifier}+z`)

  await editor.press(`${modifier}+End`)
  await page.keyboard.press('Shift+Home')
  await page.keyboard.press(`${modifier}+b`)
  await expect(editor.locator('strong')).toHaveText(['bold', 'Paragraph after blocks.'])
  await page.keyboard.press(`${modifier}+z`)
  await expect(editor.locator('strong')).toHaveText('bold')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('| Left | Right |')
  await page.keyboard.press('Enter')
  const table = editor.getByRole('table')
  const first = table.getByRole('textbox', { name: '第 1 行第 1 列', exact: true })
  await expect(first).toBeFocused()
  await first.fill('first cell')
  await first.press('Tab')
  const last = table.getByRole('textbox', { name: '第 1 行第 2 列', exact: true })
  await expect(last).toBeFocused()
  await last.fill('second cell')
  await last.press('Tab')
  const next = table.getByRole('textbox', { name: '第 2 行第 1 列', exact: true })
  await expect(next).toBeFocused()
  await next.fill('new row')
  await next.press('Enter')
  await editor.press(`${modifier}+End`)
  await page.keyboard.type('After table')
  await expect(editor.locator('.cm-line').filter({ hasText: 'After table' })).toBeVisible()
  await note.getByRole('button', { name: '保存新版本', exact: true }).click()
  await expect(note.locator('.personal-material-version')).toContainText('第 2 版')
  await expect(note.getByRole('heading', { name: 'Heading', exact: true })).toBeVisible()
  await expect(note.getByRole('link', { name: 'site', exact: true })).toHaveAttribute('href', 'https://example.com/')
  await expect(note.getByRole('cell', { name: 'new row', exact: true })).toBeVisible()
  await expect(note.locator('p').filter({ hasText: 'After table' })).toBeVisible()
})

test('personal material rows open by name and returning to PDFs rechecks the list', async ({ page }) => {
  await openPersonalActivityFromHome(page)
  const learningTab = page.getByRole('tab', { name: '学习资料', exact: true })
  await learningTab.click()
  const categories = page.getByRole('group', { name: '资料分类' })
  await categories.getByRole('button', { name: '个人笔记', exact: true }).click()
  const notes = page.getByRole('region', { name: '个人笔记', exact: true })
  await notes.getByRole('button', { name: '添加笔记', exact: true }).click()
  await notes.getByLabel('个人笔记名称').fill('界面验收笔记')
  const noteIntro = '# 我的笔记\n\n请看**「关键结论」**再继续，记住**（ALU）**的公式 $x^2$。\n\n$$\n\\frac{1}{2}\n$$'
  const noteTable = '| 左列 | 右列 |\n| :--- | ---: |\n| 左侧内容 | 右侧内容 |'
  const sections = Array.from({ length: 16 }, (_, index) => `## 第 ${index + 1} 节\n\n这里记录本节的学习过程。`)
  const wrappedParagraph = '核对光标位置：' + '这里的中文正文会在编辑器内自然折行。'.repeat(10)
  await notes.getByLabel('个人笔记正文').fill([noteIntro, noteTable, ...sections, wrappedParagraph].join('\n\n'))
  await notes.getByRole('button', { name: '保存笔记', exact: true }).click()
  const noteMenu = notes.getByRole('button', { name: '界面验收笔记的更多操作', exact: true })
  await noteMenu.press('Enter')
  await expect(page.getByRole('menuitem', { name: '更新', exact: true })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '移除', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(noteMenu).toBeFocused()
  await notes.getByRole('button', { name: '界面验收笔记', exact: true }).click()
  const noteReader = page.getByRole('region', { name: '个人笔记阅读区' })
  await expect(noteReader.getByRole('heading', { name: '我的笔记' })).toBeVisible()
  const emphasized = noteReader.locator('strong').filter({ hasText: '「关键结论」' })
  await expect(emphasized).toBeVisible()
  await expect(emphasized).toHaveCSS('font-weight', '600')
  await expect(noteReader.locator('strong').filter({ hasText: '（ALU）' })).toBeVisible()
  await expect(noteReader.locator('math')).toHaveCount(2)
  await expect(noteReader.getByRole('button', { name: '查看原文', exact: true })).toHaveCount(0)

  await noteReader.getByRole('button', { name: '编辑笔记', exact: true }).click()
  const editor = noteReader.getByRole('textbox', { name: '更新个人笔记正文', exact: true })
  await editor.press('ControlOrMeta+End')
  const wrappedLine = editor.locator('.cm-line').filter({ hasText: '核对光标位置：' })
  await wrappedLine.scrollIntoViewIfNeeded()
  const offset = 86
  const hit = await wrappedLine.evaluate((line, offset) => {
    const range = line.ownerDocument.createRange()
    range.setStart(line.firstChild!, offset)
    range.collapse(true)
    const rect = range.getBoundingClientRect()
    return { x: rect.left, y: (rect.top + rect.bottom) / 2, top: line.getBoundingClientRect().top }
  }, offset)
  expect(hit.y - hit.top).toBeGreaterThan(30)
  // 编辑时真正的滚动容器是阅读区，CodeMirror 在内部按内容高度展开。
  expect(await noteReader.locator('.personal-material-reading').evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await page.mouse.click(hit.x, hit.y)
  await page.keyboard.insertText('※')
  await expect(wrappedLine).toHaveText(wrappedParagraph.slice(0, offset) + '※' + wrappedParagraph.slice(offset))
  await noteReader.getByRole('button', { name: '取消', exact: true }).click()

  await noteReader.getByRole('button', { name: '编辑笔记', exact: true }).click()
  await editor.press('ControlOrMeta+Home')
  const table = editor.getByRole('table')
  await table.getByRole('cell', { name: '左侧内容' }).click()
  const firstCell = table.getByRole('textbox', { name: '第 1 行第 1 列' })
  await expect(firstCell).toBeFocused()
  await expect(table.getByRole('columnheader', { name: '左列' })).toBeVisible()
  await expect(table.getByRole('cell', { name: '右侧内容' })).toBeVisible()
  await firstCell.fill('**本格更新** | $y^2$')
  await firstCell.press('Tab')
  await expect(table.locator('td strong')).toHaveText('本格更新')
  await expect(table.locator('td math')).toHaveCount(1)
  const secondCell = table.getByRole('textbox', { name: '第 1 行第 2 列' })
  await expect(secondCell).toBeFocused()
  await secondCell.fill('右侧也更新')
  await noteReader.getByRole('button', { name: '保存新版本', exact: true }).click()
  await expect(noteReader.locator('.personal-material-version')).toContainText('第 2 版')
  const savedTable = noteReader.getByRole('table')
  await expect(savedTable.getByRole('cell', { name: '右侧也更新' })).toHaveAttribute('align', 'right')
  await expect(savedTable.locator('td strong')).toHaveText('本格更新')
  await noteReader.getByRole('button', { name: '返回资料', exact: true }).click()

  const pdfTab = categories.getByRole('button', { name: '个人 PDF', exact: true })
  await pdfTab.click()
  const library = page.getByRole('region', { name: '个人 PDF', exact: true })
  const reader = page.getByRole('region', { name: 'PDF 阅读区', exact: true })
  const pdfName = '待移除的讲义.pdf'
  await library.locator('input[type=file]').setInputFiles({ name: pdfName, mimeType: 'application/pdf', buffer: fixedPdf() })
  await expect(reader.locator('[data-pdf-page="1"] canvas')).toBeVisible()
  await reader.getByRole('button', { name: '返回 PDF 列表', exact: true }).click()
  await library.getByRole('button', { name: pdfName + '的更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '移除', exact: true }).click()
  await expect(library.getByRole('button', { name: pdfName, exact: true })).toHaveCount(0)
  // 重新进入个人 PDF 时后台自动核对列表，不提供手动刷新入口。
  const resynced = page.waitForResponse(response => response.request().method() === 'GET'
    && new URL(response.url()).pathname.startsWith('/api/learning/pdf/'))
  await categories.getByRole('button', { name: '个人笔记', exact: true }).click()
  await categories.getByRole('button', { name: '个人 PDF', exact: true }).click()
  await resynced
  await expect(library.getByRole('button', { name: '添加 PDF', exact: true })).toBeVisible()
  await expect(library.getByRole('button', { name: '刷新', exact: true })).toHaveCount(0)
})

test('browser history cannot bypass a refused local protection transaction', async ({ page }) => {
  await page.addInitScript(() => {
    const fault = { refuse: false }; Object.assign(window, { productUiQuota: fault })
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (fault.refuse) throw new DOMException('Controlled quota refusal', 'QuotaExceededError')
      return Reflect.apply(put, this, args)
    }
  })
  const id = await openPersonalActivityFromHome(page)
  await newFile(page, '离开保护.txt')
  await page.keyboard.insertText('已有正文')
  await expect.poll(async () => (await readWorks(page, id)).files[0]?.value).toBe('已有正文')
  await page.evaluate(() => { (window as unknown as { productUiQuota: { refuse: boolean } }).productUiQuota.refuse = true })
  await page.keyboard.insertText('仍在内存')
  await expect(page.getByRole('button', { name: '导出当前作品' })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(new RegExp('activity=' + id))
  await expect(page.getByLabel('可复制的当前原文')).toHaveValue('已有正文仍在内存')
  await page.evaluate(() => { (window as unknown as { productUiQuota: { refuse: boolean } }).productUiQuota.refuse = false })
  await page.goBack()
  await expect(page.locator('.product-home')).toBeVisible()
  await page.goForward()
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('已有正文仍在内存')
  await expect.poll(async () => (await readWorks(page, id)).files[0]?.value).toBe('已有正文仍在内存')
})

test('selection, fixed send and later input survive the integrated discussion panel and reload', async ({ page }) => {
  const created = await page.request.post(endpoint + '/api/learning/activities', {
    headers: { 'x-xj-space': 'personal' },
    data: { requestId: randomUUID(), goal: '固定发送回归', question: '', references: [] },
  })
  expect(created.status()).toBe(200)
  const { activityId: id } = await created.json()
  await page.goto(endpoint + '/?space=personal&activity=' + id)
  await expect(page.locator('#activity-title')).toHaveText('固定发送回归')
  await newFile(page, '依据.c'); await page.keyboard.insertText('// 固定选择甲')
  await expect.poll(async () => (await readWorks(page, id)).files[0]?.value).toBe('// 固定选择甲')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
  const askSelection = page.getByRole('button', { name: '询问 Agent', exact: true })
  await askSelection.click()
  // A peeking panel closes 220ms after the pointer leaves; pin it so incidental pointer
  // movement while the send is in flight cannot unmount the draft input under test.
  await page.locator('#activity-discussion .product-task-details-pin').click()
  await expect(page.locator('#activity-discussion .product-task-details-pin')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('region', { name: '上下文引用' }).locator('li')).toHaveCount(1)
  const input = page.getByRole('textbox', { name: '你的问题', exact: true })
  await input.fill('问题甲')
  let releaseAccept!: () => void
  const hold = new Promise<void>(resolve => { releaseAccept = resolve })
  const pending = page.waitForRequest(request => request.method() === 'POST' && /\/agent-sessions\/[^/]+\/inputs$/.test(request.url()))
  await page.route('**/agent-sessions/*/inputs', async route => {
    await hold
    await route.continue()
  })
  try {
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    const sent = await pending
    await input.fill('发送后继续输入乙')
    await page.mouse.move(10, 10)
    await page.waitForTimeout(300)
    await expect(page.locator('#activity-discussion')).not.toHaveAttribute('aria-hidden', 'true')
    await page.locator('.monaco-editor textarea').focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
    await page.keyboard.insertText('\n// 作品乙')
    // The protected send owns the first selection. Pin a distinct selection to the next draft
    // so the delayed receipt must preserve a genuinely new reference as well as the new text.
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    const laterReference = page.getByRole('region', { name: '上下文引用' }).locator('li')
    await expect(laterReference).toHaveCount(1)
    releaseAccept()
    const response = await sent.response()
    expect(response?.status()).toBe(200)
    const submitted = sent.postDataJSON()
    const headers = await sent.allHeaders()
    const receipt = await page.request.get(sent.url().replace(/\/inputs$/, '/requests/' + submitted.requestId),
      { headers: Object.fromEntries(Object.entries(headers).filter(([name]) => name.startsWith('x-xj-'))) })
    expect(receipt.status()).toBe(200)
    const accepted = (await receipt.json()).input.context.action
    expect(accepted.scope.activityId).toBe(id)
    expect(accepted.draft.question).toBe('问题甲')
    expect(accepted.works[0].value).toBe('// 固定选择甲')
    expect(accepted.draft.references[0].copy).toBe('// 固定选择甲')
    await expect(input).toHaveValue('发送后继续输入乙')
    await expect(laterReference.locator('pre')).toHaveText('// 作品乙')
    await expect.poll(async () => (await readWorks(page, id)).files[0]?.value).toContain('// 作品乙')
    await page.reload()
    const openConversation = page.getByRole('button', { name: '打开对话', exact: true })
    await expect(input.or(openConversation).first()).toBeVisible()
    if (await openConversation.isVisible()) await openConversation.click()
    await expect(input).toHaveValue('发送后继续输入乙')
    await expect(laterReference.locator('pre')).toHaveText('// 作品乙')
    await expect(page.locator('.monaco-editor .view-lines')).toContainText('// 作品乙')
  } finally { releaseAccept() }
})

test('course content and shared navigation keep usable widths, theme and keyboard focus', async ({ page }) => {
  const control = await resolveCredential(root, 'control')
  const manage = async (path: string, data: unknown) => {
    const response = await page.request.post(endpoint + '/api/learning/manage/' + path, { headers: { authorization: 'Bearer ' + control }, data })
    expect(response.status()).toBe(200); return response.json()
  }
  const courseId = randomUUID(), taskId = randomUUID(), releaseId = randomUUID(), materialId = randomUUID()
  const bytes = Buffer.from('可选择的课程材料，中文原文保持不变。')
  const pdfName = '随堂讲义.pdf', pdfBytes = fixedPdf(), pdfMaterialId = randomUUID()
  const deadlineAt = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const helpPolicy = { version: 1, questions: 'allowed', scope: 'course' }
  await manage('course-import', { formatVersion: 1, requestId: randomUUID(), course: { courseId, name: '课程入口回归' },
    task: { taskId, title: '实际课程任务', summary: '从固定材料进入作品' }, release: { helpPolicy,
      releaseId: randomUUID(), objectives: ['保留旧版依据'], requirements: '这是已固定的旧版要求。', materials: [], starterWorks: [], capabilities: [] }, resources: [] })
  await manage('course-import', { formatVersion: 1, requestId: randomUUID(), course: { courseId, name: '课程入口回归' },
    task: { taskId, title: '实际课程任务', summary: '从固定材料进入作品' }, release: { helpPolicy, releaseId, deadlineAt, objectives: ['保留固定依据', '验证课程结果'],
      requirements: '要求与当前作品一起容易找到。', materials: [
        { materialId, title: '课程材料', path: 'material.txt', access: 'student', mediaType: 'text/plain',
          byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
        { materialId: pdfMaterialId, title: pdfName, path: 'handout.pdf', access: 'student', mediaType: 'application/pdf',
          byteLength: pdfBytes.length, sha256: createHash('sha256').update(pdfBytes).digest('hex') },
      ], starterWorks: [], capabilities: [] },
    resources: [{ path: 'material.txt', contentBase64: bytes.toString('base64') }, { path: 'handout.pdf', contentBase64: pdfBytes.toString('base64') }] })
  const loginName = 'ui-' + randomUUID(), password = randomUUID()
  const member = await manage('members', { requestId: randomUUID(), loginName, password })
  await manage('course-access', { requestId: randomUUID(), courseId, principalId: member.principalId, active: true })
  await useEmbeddedSchoolFixture(page, endpoint, loginName, password)
  await page.setViewportSize({ width: 960, height: 900 }); await page.goto(endpoint + '/?space=school')
  await expect(page.locator('.shell')).toHaveClass(/collapsed/)
  await expect(page.locator('.main')).toHaveCSS('margin-left', '60px')
  await page.getByRole('button', { name: '切换边栏' }).click()
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.setViewportSize({ width: 960, height: 900 })
  await expect(page.locator('.shell')).not.toHaveClass(/collapsed/)
  await page.getByRole('button', { name: /外观/ }).click(); await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: /外观/ })).toBeFocused()
  const dashboard = await page.getByRole('heading', { name: '学习看板', exact: true }).elementHandle()
  await openCourseTasks(page, '课程入口回归')
  expect(await dashboard?.evaluate(element => element.isConnected)).toBe(true)
  await expect(page.locator('.course-region h2')).toContainText('课程与任务')
  await expect(page.getByRole('button', { name: '刷新任务', exact: true })).toHaveCount(0)
  const task = courseTaskCard(page, '实际课程任务')
  await expect(task.getByText('未开始', { exact: true })).toBeVisible()
  await expect(task.getByText('已逾期', { exact: true })).toBeVisible()
  await expect(task.locator('.progresslabel')).toHaveText(/任务进度.*0\/2 项\s*0%/)
  await expect(task.locator('time')).toHaveAttribute('datetime', deadlineAt)
  const search = page.getByRole('textbox', { name: '搜索任务', exact: true })
  await search.fill('不会匹配')
  await expect(task).toHaveCount(0)
  await page.getByRole('button', { name: '清空搜索任务', exact: true }).click()
  await expect(task).toBeVisible()
  const courseUrl = page.url()
  await task.focus(); await page.keyboard.press('Enter')
  const preview = page.getByRole('dialog', { name: '实际课程任务', exact: true })
  const centerError = (atEntrance = false) => preview.evaluate((element, atEntrance) => {
    const animation = atEntrance ? element.getAnimations()[0] : undefined
    const currentTime = animation?.currentTime ?? null
    if (animation) animation.currentTime = 0
    const rect = element.getBoundingClientRect()
    if (animation) animation.currentTime = currentTime
    return Math.max(Math.abs(rect.left + rect.width / 2 - innerWidth / 2), Math.abs(rect.top + rect.height / 2 - innerHeight / 2))
  }, atEntrance)
  expect(await centerError(true)).toBeLessThan(11)
  await expect(preview).toContainText('要求与当前作品一起容易找到。')
  await expect(preview.locator('.ws-intro-meta')).toContainText('截止')
  await page.waitForTimeout(300)
  expect(await centerError()).toBeLessThan(1)
  await page.setViewportSize({ width: 960, height: 480 })
  await expect.poll(() => centerError()).toBeLessThan(1)
  await page.setViewportSize({ width: 960, height: 900 })
  await expect(page).toHaveURL(courseUrl)
  const version = preview.getByRole('combobox', { name: '任务发布版本', exact: true })
  await version.click()
  await preview.getByRole('option').filter({ hasNotText: '最新版本' }).click()
  await expect(preview).toContainText('这是已固定的旧版要求。')
  await page.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)
  await expect(task).toBeFocused()
  await task.click()
  await expect(preview).toContainText('要求与当前作品一起容易找到。')
  await preview.getByRole('button', { name: '开始任务', exact: true }).click()
  await expect(preview).toHaveCount(0)
  await expect(page.locator('.ws-dock')).toHaveCount(0)
  const details = page.getByRole('complementary', { name: '目标与要求', exact: true })
  const detailsToggle = page.locator('.ws-topbar-task')
  await expect(detailsToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(details).toBeVisible()
  await expect(details).toContainText('要求与当前作品一起容易找到。')
  await expect(details.getByRole('heading', { name: /学习材料|PDF|个人笔记/ })).toHaveCount(0)
  await expect(details.getByRole('button', { name: '课程材料', exact: true })).toHaveCount(0)
  const firstObjective = details.getByRole('checkbox', { name: '保留固定依据', exact: true })
  await firstObjective.click()
  await expect(firstObjective).toBeChecked()
  const workArea = page.locator('.product-workspace .ws-center')
  const openWidth = (await workArea.boundingBox())!.width
  await detailsToggle.click()
  await expect(detailsToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(details).toHaveCount(0)
  await expect(detailsToggle).toBeFocused()
  await expect.poll(async () => (await workArea.boundingBox())!.width).toBeGreaterThan(openWidth + 200)
  await detailsToggle.press('Enter')
  await expect(details).toBeVisible()
  await expect(detailsToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(detailsToggle).toBeFocused()
  await expect.poll(async () => (await workArea.boundingBox())!.width).toBeCloseTo(openWidth, 0)
  await expect(firstObjective).toBeChecked()
  const resourceTab = page.getByRole('tab', { name: '学习资料', exact: true })
  const resourceNav = page.getByRole('group', { name: '资料分类' })
  const courseMaterialsTab = resourceNav.getByRole('button', { name: '任务材料', exact: true })
  const library = page.getByRole('region', { name: '任务材料', exact: true })
  await resourceTab.click()
  await expect(courseMaterialsTab).toHaveAttribute('aria-pressed', 'true')
  await library.getByRole('button', { name: '课程材料', exact: true }).click()
  const reader = page.getByRole('region', { name: '任务材料阅读', exact: true })
  await expect(reader).toContainText(bytes.toString())
  await expect(details).toHaveCount(0)
  await reader.getByRole('button', { name: '返回资料', exact: true }).click()
  await expect(library.getByRole('button', { name: '课程材料', exact: true })).toBeVisible()
  const pdfTab = resourceNav.getByRole('button', { name: '个人 PDF', exact: true })
  const pdfList = page.getByRole('region', { name: '个人 PDF', exact: true })
  const pdfReader = page.getByRole('region', { name: 'PDF 阅读区', exact: true })
  const documentLookups: string[] = []
  page.on('request', request => {
    if (request.method() === 'GET' && /\/pdf\/[^/]+\/documents\/[^/]+$/.test(new URL(request.url()).pathname))
      documentLookups.push(request.url())
  })
  await page.route('**/api/learning/pdf/*/course', async route => {
    await route.fetch()
    await route.abort('failed')
  }, { times: 1 })
  await library.getByRole('button', { name: pdfName, exact: true }).click()
  const retryLabel = '核对并继续原请求'
  // 待核对行挂在资料页的列表容器里，不在「任务材料」这一区块内部。
  const courseRetry = page.locator('.workspace-resource-shelves').getByRole('button', { name: retryLabel, exact: true })
  await expect(courseRetry).toBeEnabled()
  expect(documentLookups).toHaveLength(0)
  await pdfTab.click()
  await expect(pdfList.getByRole('button', { name: retryLabel, exact: true })).toHaveCount(0)
  await courseMaterialsTab.click()
  await courseRetry.click()
  await expect(courseMaterialsTab).toHaveAttribute('aria-pressed', 'true')
  await expect(pdfReader.locator('[data-pdf-page="1"] canvas')).toBeVisible()
  await expect(pdfReader.getByRole('heading', { name: pdfName, exact: true })).toBeVisible()
  expect(documentLookups).toHaveLength(1)
  await expect(pdfReader.getByRole('button', { name: '返回作品', exact: true })).toHaveCount(0)
  const pdfTools = pdfReader.getByRole('button', { name: 'PDF 工具侧栏', exact: true })
  await expect(pdfTools).toHaveAttribute('aria-expanded', 'true')
  await pdfReader.getByRole('button', { name: '框选区域', exact: true }).click()
  const courseFrame = (await pdfReader.locator('[data-pdf-page="1"] .pdf-page-selection').boundingBox())!
  await page.mouse.move(courseFrame.x + courseFrame.width * .16, courseFrame.y + courseFrame.height * .2)
  await page.mouse.down()
  await page.mouse.move(courseFrame.x + courseFrame.width * .74, courseFrame.y + courseFrame.height * .44, { steps: 10 })
  await page.mouse.up()
  await pdfReader.getByRole('button', { name: '引用选区', exact: true }).click()
  const collapse = page.getByRole('button', { name: '收起对话', exact: true })
  if (!await collapse.count()) await page.getByRole('button', { name: '固定对话', exact: true }).click()
  await collapse.click()
  await pdfReader.getByRole('button', { name: '返回材料列表', exact: true }).click()
  await pdfTab.click()
  await expect(pdfList.getByRole('button', { name: '添加 PDF', exact: true })).toBeEnabled()
  await expect(pdfList.getByRole('button', { name: pdfName, exact: true })).toHaveCount(0)
  await page.locator('.ws-topbar').getByRole('button', { name: '打开对话', exact: true }).click()
  const references = page.getByRole('region', { name: '上下文引用', exact: true })
  await references.getByRole('button', { name: /^定位引用 1：随堂讲义/ }).click()
  await expect(pdfReader.getByRole('heading', { name: pdfName, exact: true })).toBeVisible()
  await expect(pdfReader.locator('[data-pdf-page="1"] canvas')).toBeVisible()
  await expect(pdfTools).toHaveAttribute('aria-expanded', 'true')
  await pdfReader.getByRole('button', { name: '返回材料列表', exact: true }).click()
  await expect(courseMaterialsTab).toHaveAttribute('aria-pressed', 'true')
  await references.getByRole('button', { name: '移除附件 随堂讲义.pdf · 第 1 页', exact: true }).click()
  await page.getByRole('button', { name: '收起对话', exact: true }).click()
  const notesTab = resourceNav.getByRole('button', { name: '个人笔记', exact: true })
  const notes = page.getByRole('region', { name: '个人笔记', exact: true })
  await notesTab.click()
  await notes.getByRole('button', { name: '添加笔记', exact: true }).click()
  await notes.getByRole('textbox', { name: '个人笔记名称', exact: true }).fill('课程随记')
  const noteText = notes.getByRole('textbox', { name: '个人笔记正文', exact: true })
  await noteText.fill('在任务要求之外记录自己的思路。')
  await pdfTab.click()
  await notesTab.click()
  await expect(noteText).toHaveValue('在任务要求之外记录自己的思路。')
  await notes.getByRole('button', { name: '保存笔记', exact: true }).click()
  await expect(notes.getByText('课程随记', { exact: true })).toBeVisible()
  await notes.getByRole('button', { name: '课程随记', exact: true }).click()
  const noteReader = page.getByRole('region', { name: '个人笔记阅读区', exact: true })
  await expect(noteReader).toContainText('在任务要求之外记录自己的思路。')
  await noteReader.getByRole('button', { name: '返回资料', exact: true }).click()
  await expect(notes.getByText('课程随记', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: '作品', exact: true }).click()
  await newFile(page, '中文.txt')
  const cdp = await page.context().newCDPSession(page)
  // Browser IME protocol; physical OS input is measured separately in the platform evidence.
  await cdp.send('Input.imeSetComposition', { text: '你好', selectionStart: 2, selectionEnd: 2 })
  await cdp.send('Input.insertText', { text: '你好' })
  await page.keyboard.press('Enter')
  await cdp.send('Input.imeSetComposition', { text: '世界', selectionStart: 2, selectionEnd: 2 })
  await cdp.send('Input.insertText', { text: '世界' })
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('你好')
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('世界')
  const courseActivity = new URL(page.url()).searchParams.get('activity')!
  await expect.poll(async () => (await (await page.request.get(endpoint + '/api/learning/workspaces/' + courseActivity,
    { headers: { 'x-xj-space': 'school' } })).json()).files[0]?.value).toBe('你好\n世界')
  await page.getByRole('button', { name: '提交作品', exact: true }).click()
  const submission = page.getByRole('dialog', { name: '提交作品', exact: true })
  await submission.getByRole('button', { name: '确认提交', exact: true }).click()
  await expect(submission.getByRole('region', { name: '我的提交记录', exact: true })).toContainText('学校已接收')
  await submission.getByRole('button', { name: '返回作品', exact: true }).click()
  await page.getByRole('button', { name: '返回活动列表', exact: true }).click()
  await expect(task).toContainText('继续任务')
  await expect(task.getByText('已提交', { exact: true })).toHaveCount(1)
  await expect(task.getByText('已逾期', { exact: true })).toHaveCount(0)
  await expect(task.locator('.progresslabel')).toHaveText(/任务进度.*1\/2 项\s*50%/)
  await expect(task.locator('time')).toHaveAttribute('datetime', deadlineAt)
  await manage('course-import', { formatVersion: 1, requestId: randomUUID(), course: { courseId, name: '课程入口回归' },
    task: { taskId, title: '实际课程任务', summary: '从固定材料进入作品' }, release: { helpPolicy,
      releaseId: randomUUID(), objectives: ['显式选用新版'], requirements: '这是随后发布的要求。', materials: [], starterWorks: [], capabilities: [] }, resources: [] })
  // 本地内嵌学校不提供课程收件箱（该路由仅学校服务档位可用），这里只核对重新发布后卡片仍可进入。
  await page.reload()
  await expect(task).toBeVisible()
  await task.click()
  await version.click()
  const releases = preview.getByRole('option')
  await expect(releases).toHaveCount(3)
  await releases.nth(1).click()
  await expect(preview).toContainText('要求与当前作品一起容易找到。')
  await version.click()
  await expect(preview.getByRole('option')).toHaveCount(3)
  await preview.getByRole('option').filter({ hasText: '最新版本' }).click()
  await expect(preview).toContainText('这是随后发布的要求。')
  await expect(preview.locator('.ws-intro-meta')).toContainText('无截止时间')
  const progress = preview.getByRole('progressbar', { name: '任务进度', exact: true })
  await expect(progress).toHaveAttribute('aria-valuenow', '0')
  await expect(progress).toHaveAttribute('aria-valuetext', /^0%/)
  await expect(preview.getByRole('button', { name: '开始任务', exact: true })).toBeEnabled()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '全部课程', exact: true }).click()
  await expect(page.getByRole('region', { name: '我的学习活动', exact: true })).toHaveCount(0)
  await openCourseTasks(page, '课程入口回归')
  await task.click()
  await version.click()
  await releases.nth(1).click()
  await expect(preview).toContainText('要求与当前作品一起容易找到。')
  await preview.getByRole('button', { name: '继续任务', exact: true }).click()
  await expect(page).toHaveURL(url => url.searchParams.get('activity') === courseActivity)
  await expect(preview).toHaveCount(0)
  await expect(firstObjective).toBeChecked()
  await detailsToggle.click()
  await expect(details).toHaveCount(0)
  await expect(detailsToggle).toHaveAttribute('aria-expanded', 'false')
  await detailsToggle.press('Enter')
  await expect(details).toBeVisible()
  await expect(detailsToggle).toHaveAttribute('aria-expanded', 'true')
  await detailsToggle.press('Enter')
  await expect(details).toHaveCount(0)
  await expect.poll(async () => {
    const response = await page.request.get(endpoint + '/api/learning/activities', { headers: { 'x-xj-space': 'school' } })
    const items = await response.json() as { activityId: string; course?: { taskId: string } }[]
    return items.filter(item => item.course?.taskId === taskId).map(item => item.activityId)
  }).toEqual([courseActivity])
  const discussionTrigger = page.locator('.ws-topbar').getByRole('button', { name: '打开对话', exact: true })
  await discussionTrigger.click()
  await page.getByRole('button', { name: '收起对话', exact: true }).click()
  await expect(discussionTrigger).toBeFocused()
  expect(await page.locator('.ws').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  const cardTitle = '收纳回归学习卡'
  const published = await page.request.post(endpoint + '/api/learning/artifacts/' + courseActivity, {
    headers: { 'x-xj-space': 'school' }, data: { requestId: randomUUID(), payload: {
      formatVersion: 1, title: cardTitle, display: 'card', hostApiVersion: 1,
      html: '<label>我的解释<textarea></textarea></label>', css: '',
      javascript: '(async()=>{const {content}=await window.xunjie.read();const field=document.querySelector("textarea");field.value=content.answer;field.addEventListener("input",()=>window.xunjie.change({answer:field.value}));})();',
      stateVersion: 1, stateShape: { type: 'object', properties: { answer: { type: 'string', maxLength: 400 } } },
      initialState: { answer: '' }, semanticFields: [{ key: 'answer', meaning: '原回答' }], semanticObjects: [],
      requiredCapabilities: ['workspace.read', 'workspace.change'],
    } },
  })
  expect(published.status()).toBe(200)
  const { artifactId, revisionId } = await published.json()
  await discussionTrigger.click()
  const card = page.locator(`.teaching-artifact-card[data-artifact-id="${artifactId}"]`)
  await expect(card).toHaveAttribute('data-revision-id', revisionId)
  await card.getByRole('button', { name: '在工具区打开', exact: true }).click()
  await page.getByRole('button', { name: '收起对话', exact: true }).click()
  await expect(page.locator(`.teaching-artifact-center[data-artifact-id="${artifactId}"]`)).toHaveAttribute('data-revision-id', revisionId)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  if (output) await page.screenshot({ path: join(output, 'course-narrow-dark.png') })
})

test('home citations open the pinned course text and PDF page, then respect course access revocation', async ({ page }) => {
  const control = await resolveCredential(root, 'control')
  async function manage(path: string, data: unknown) {
    const response = await page.request.post(endpoint + '/api/learning/manage/' + path, {
      headers: { authorization: 'Bearer ' + control }, data,
    })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const courseId = randomUUID(), taskId = randomUUID(), oldRelease = randomUUID()
  const loginName = 'citation-' + randomUUID(), password = randomUUID()
  const student = await manage('members', { requestId: randomUUID(), loginName, password })
  const textBytes = Buffer.from('前缀固定讲义后缀')
  const pdfObjects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = pdfObjects.map((object, index) => {
    const offset = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = pdf.length
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  const pdfBytes = Buffer.from(pdf)
  const material = (title: string, path: string, mediaType: string, bytes: Buffer) => ({
    materialId: randomUUID(), title, path, mediaType, access: 'student', sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length,
  })
  const oldText = material('原版讲义', 'old.txt', 'text/plain', textBytes)
  const oldPdf = material('原版双页讲义', 'old.pdf', 'application/pdf', pdfBytes)
  const publish = (releaseId: string, items: ReturnType<typeof material>[], contents: Buffer[]) => manage('course-import', {
    formatVersion: 1, requestId: randomUUID(), course: { courseId, name: '课程出处回归' },
    task: { taskId, title: '阅读讲义', summary: '' },
    release: { releaseId, helpPolicy: { version: 1, questions: 'allowed', scope: 'course' }, objectives: ['阅读固定版本'],
      requirements: '核对引用范围', materials: items, starterWorks: [], capabilities: [] },
    resources: items.map((item, index) => ({ path: item.path, contentBase64: contents[index]!.toString('base64') })),
  })
  await publish(oldRelease, [oldText, oldPdf], [textBytes, pdfBytes])
  const newText = Buffer.from('新版正文不可代替旧版')
  await publish(randomUUID(), [material('新版讲义', 'new.txt', 'text/plain', newText)], [newText])
  const setAccess = (active: boolean) => manage('course-access', { requestId: randomUUID(), courseId, principalId: student.principalId, active })
  await setAccess(true)
  expect((await page.request.post(endpoint + '/api/learning/login', { data: { loginName, password } })).status()).toBe(200)
  const releases = await page.request.get(endpoint + '/api/learning/releases/' + oldRelease, { headers: { 'x-xj-space': 'school' } })
  expect(releases.ok()).toBe(true)
  const { contentDigest } = await releases.json()
  const sessionId = randomUUID(), turnId = randomUUID(), stepId = randomUUID()
  const created = await page.request.post(endpoint + '/api/learning/agent-sessions', {
    headers: { 'x-xj-space': 'personal', 'x-xj-agent-contract': '3' },
    data: { requestId: randomUUID(), sessionId, scenario: 'student-assistant', title: '课程出处回归' },
  })
  expect(created.ok()).toBe(true)
  const cite = (item: typeof oldText, range: Record<string, number>) => ({ turnId, stepId, citation: {
    citationId: randomUUID(), claim: item.title, label: item.title, version: item.sha256, digest: item.sha256, range,
    source: { kind: 'course-material', courseId, taskId, releaseId: oldRelease, materialId: item.materialId,
      materialSha256: item.sha256, mediaType: item.mediaType, contentDigest },
  } })
  const conversation: AgentConversation = { sessionId, lastSeq: 1, reset: true,
    turns: [], inputs: [], questions: [], tools: [], workspaces: [],
    messages: [{ messageId: 'assistant:fixture', turnId, stepId, role: 'assistant', text: '请核对讲义。',
      createdAt: new Date().toISOString(), state: 'settled' }],
    citations: [cite(oldText, { offset: 2, length: 4 }), cite(oldPdf, { page: 2 })],
  }
  await page.route('**/agent-sessions/' + sessionId + '/conversation?*', route => route.fulfill({ json: conversation }))
  await page.goto(endpoint + '/?space=personal&view=agent&session=' + sessionId)
  const textCitation = page.getByRole('button', { name: /原版讲义/ })
  await expect(textCitation).toBeVisible()
  await textCitation.click()
  const textReader = page.getByRole('region', { name: oldText.title, exact: true })
  await expect(textReader).toContainText('固定讲义')
  await expect(textReader).not.toContainText(/前缀|后缀|新版正文/)
  await textReader.getByRole('button', { name: '返回对话' }).click()
  const pdfCitation = page.getByRole('button', { name: /原版双页讲义/ })
  const pdfResponse = page.waitForResponse(response => response.ok() && response.url().endsWith('/releases/' + oldRelease + '/materials/' + oldPdf.materialId))
  await pdfCitation.click()
  const pdfOriginal = await (await pdfResponse).json()
  expect(Buffer.from(pdfOriginal.contentBase64, 'base64')).toEqual(pdfBytes)
  const original = page.getByRole('link', { name: '打开 PDF 第 2 页' })
  await expect(original).toHaveAttribute('href', /^blob:.*#page=2$/)
  const target = await original.getAttribute('href')
  const opened = page.context().waitForEvent('page')
  await original.click()
  const pdfViewer = await opened
  await expect(pdfViewer).toHaveURL(target!)
  await pdfViewer.close()
  await setAccess(false)
  await pdfCitation.click()
  await expect(page.getByText('这份课程资料的固定版本当前无法读取，原出处仍保留。')).toBeVisible()
  await expect(original).toHaveCount(0)
  await expect(pdfCitation).toBeVisible()
})

test('teacher Agent uses the course conversation and preserves its reply on reload', async ({ page }) => {
  const control = await resolveCredential(root, 'control')
  const api = async (path: string, data: unknown, headers: Record<string, string>) => {
    const response = await page.request.post(endpoint + '/api/learning/' + path, { headers, data })
    expect(response.status(), path).toBe(200)
    return response.json()
  }
  const admin = { authorization: 'Bearer ' + control }
  const courseId = randomUUID(), taskId = randomUUID(), loginName = 'context-teacher-' + randomUUID().slice(0, 8)
  const password = randomUUID(), courseName = '上下文验收课程'
  const question = '给学生一个区分电平检测和边沿检测的课堂提问。'
  const answer = '课堂检查建议：比较持续高电平与由低变高的瞬间。'
  await api('manage/course-import', { formatVersion: 1, requestId: randomUUID(), course: { courseId, name: courseName },
    task: { taskId, title: '边沿检测', summary: '' }, release: { releaseId: randomUUID(), objectives: ['理解边沿'],
      requirements: '比较两个波形。', materials: [], starterWorks: [], capabilities: [],
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } }, resources: [] }, admin)
  const teacher = await api('manage/members', { requestId: randomUUID(), loginName, password }, admin)
  await api('manage/member-permissions', { requestId: randomUUID(), principalId: teacher.principalId,
    permission: 'course.manage', enabled: true }, admin)
  await api('manage/course-teaching-roster', { requestId: randomUUID(), courseId, teacherId: teacher.principalId,
    studentIds: [], active: true }, admin)
  await writeFile(join(root, 'teacher-chat.json'), JSON.stringify({ grants: [
    { spaceId: teacher.spaceId, principalId: teacher.principalId, courseId },
  ] }), { mode: 0o600 })
  await page.addInitScript(() => localStorage.setItem('xj.first-run.v1', JSON.stringify({
    version: 1, status: 'complete', role: 'teacher', mode: 'school', updatedAt: Date.now(),
  })))
  await useEmbeddedSchoolFixture(page, endpoint, loginName, password)
  const requests: { messages: { role: string; content: unknown }[] }[] = []
  const provider = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const id = 'teacher-context-browser'
    for (const part of [
      { id, choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null }] },
      { id, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { id, choices: [], usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 } },
    ]) response.write('data: ' + JSON.stringify(part) + '\n\n')
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  try {
    const address = provider.address()
    if (!address || typeof address === 'string') throw new Error('Fixture model server did not start')
    const headers = { 'x-xj-space': 'school', 'x-xj-teacher-agent': '1' }, connectionId = randomUUID()
    await api('models/connections', { requestId: randomUUID(), connectionId, expectedVersion: 0,
      name: '教师验收模型', protocol: 'chat-completions', baseUrl: `http://127.0.0.1:${address.port}`,
      path: '/chat/completions', modelId: 'teacher-context-fixture', dialect: 'standard', parameterMode: 'plain',
      enabled: true, contextWindow: 64_000, maxOutputTokens: 1024,
      credential: { action: 'replace', value: 'synthetic-teacher-model' } }, headers)
    await api('models/teacher-selection', { requestId: randomUUID(), expectedVersion: 0,
      source: { kind: 'personal', owner: 'self', connectionId } }, headers)
    await page.goto(endpoint + '/?teacher=overview&course=' + courseId)
    await page.getByRole('textbox', { name: '向教师 Agent 提问' }).fill(question)
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await expect(page.getByText(answer, { exact: true })).toBeVisible()
    expect(requests).toHaveLength(1)
    expect(JSON.stringify(requests[0].messages.find(message => message.role === 'system')?.content)).toContain('任课教师助手')
    expect(JSON.stringify(requests[0].messages.filter(message => message.role === 'user'))).toContain(question)
    await page.reload()
    await expect(page.getByText(answer, { exact: true })).toBeVisible()
    expect(requests).toHaveLength(1)
  } finally {
    provider.closeAllConnections()
    await new Promise<void>(resolve => provider.close(() => resolve()))
    await rm(join(root, 'teacher-chat.json'), { force: true })
  }
})

test('教师助手：侧栏进入跨课程会话，与课程对话分开保存并保留回答', async ({ page }) => {
  const control = await resolveCredential(root, 'control')
  const api = async (path: string, data: unknown, headers: Record<string, string>) => {
    const response = await page.request.post(endpoint + '/api/learning/' + path, { headers, data })
    expect(response.status(), path).toBe(200)
    return response.json()
  }
  const admin = { authorization: 'Bearer ' + control }
  const courseId = randomUUID(), loginName = 'home-teacher-' + randomUUID().slice(0, 8), password = randomUUID()
  const question = '我这几门课最近有什么要批的？'
  const answer = '先看操作系统待审阅的提交，再处理数字逻辑的迟交。'
  await api('manage/course-import', { formatVersion: 1, requestId: randomUUID(),
    course: { courseId, name: '教师助手验收课程' }, task: { taskId: randomUUID(), title: '跨课程作业', summary: '' },
    release: { releaseId: randomUUID(), objectives: ['理解跨课程协作'], requirements: '完成跨课程作业。',
      materials: [], starterWorks: [], capabilities: [],
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } }, resources: [] }, admin)
  const teacher = await api('manage/members', { requestId: randomUUID(), loginName, password }, admin)
  await api('manage/member-permissions', { requestId: randomUUID(), principalId: teacher.principalId,
    permission: 'course.manage', enabled: true }, admin)
  await api('manage/course-teaching-roster', { requestId: randomUUID(), courseId, teacherId: teacher.principalId,
    studentIds: [], active: true }, admin)
  await page.addInitScript(() => localStorage.setItem('xj.first-run.v1', JSON.stringify({
    version: 1, status: 'complete', role: 'teacher', mode: 'school', updatedAt: Date.now(),
  })))
  await useEmbeddedSchoolFixture(page, endpoint, loginName, password)
  const requests: { messages: { role: string; content: unknown }[] }[] = []
  const provider = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const id = 'teacher-home-browser'
    for (const part of [
      { id, choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null }] },
      { id, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { id, choices: [], usage: { prompt_tokens: 180, completion_tokens: 24, total_tokens: 204 } },
    ]) response.write('data: ' + JSON.stringify(part) + '\n\n')
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  try {
    const address = provider.address()
    if (!address || typeof address === 'string') throw new Error('Fixture model server did not start')
    const teacherHeaders = { 'x-xj-space': 'school', 'x-xj-teacher-agent': '1' }, connectionId = randomUUID()
    await api('models/connections', { requestId: randomUUID(), connectionId, expectedVersion: 0,
      name: '教师助手验收模型', protocol: 'chat-completions', baseUrl: `http://127.0.0.1:${address.port}`,
      path: '/chat/completions', modelId: 'teacher-home-fixture', dialect: 'standard', parameterMode: 'plain',
      enabled: true, contextWindow: 64_000, maxOutputTokens: 1024,
      credential: { action: 'replace', value: 'synthetic-teacher-home-model' } }, teacherHeaders)
    await api('models/teacher-selection', { requestId: randomUUID(), expectedVersion: 0,
      source: { kind: 'personal', owner: 'self', connectionId } }, teacherHeaders)
    await page.goto(endpoint + '/?teacher=overview')
    await page.getByRole('button', { name: '教师助手', exact: true }).click()
    await page.getByRole('textbox', { name: '向教师助手提问' }).fill(question)
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await expect(page.getByText(answer, { exact: true })).toBeVisible()
    expect(requests).toHaveLength(1)
    expect(JSON.stringify(requests[0].messages.find(message => message.role === 'system')?.content)).toContain('教师主页助手')
    expect(JSON.stringify(requests[0].messages.filter(message => message.role === 'user'))).toContain(question)
    const context = await (await page.request.get(endpoint + '/api/learning/context')).json() as { clientNamespace: string }
    const list = await page.request.get(endpoint + '/api/learning/agent-sessions?home=1', { headers: {
      'x-xj-space': 'school', 'x-xj-namespace': context.clientNamespace, 'x-xj-teacher-agent': '1', 'x-xj-agent-contract': '3' } })
    expect(list.status()).toBe(200)
    const home = await list.json() as { items: { scenario: string; courseId?: string }[] }
    expect(home.items).toHaveLength(1)
    expect(home.items[0]).toMatchObject({ scenario: 'teacher-home-assistant' })
    expect(home.items[0].courseId).toBeUndefined()
    await page.reload()
    await page.getByRole('button', { name: '教师助手', exact: true }).click()
    await expect(page.getByText(answer, { exact: true })).toBeVisible()
    expect(requests).toHaveLength(1)
  } finally {
    provider.closeAllConnections()
    await new Promise<void>(resolve => provider.close(() => resolve()))
  }
})

test('retained ALU v4 runs after a new release and a home citation is revoked by local school logout', async ({ page }) => {
  test.setTimeout(180_000)
  const rootAdmin = { authorization: 'Bearer ' + await resolveCredential(root, 'control') }
  const request = async (route: string, data?: unknown, headers: Record<string, string> = {}) => {
    const url = endpoint + '/api/learning/' + route
    const response = data === undefined ? await page.request.get(url, { headers })
      : await page.request.post(url, { data, headers })
    expect(response.status(), route).toBe(200)
    return response.json()
  }
  const manage = (route: string, data: unknown) => request('manage/' + route, data, rootAdmin)
  const definition = await manage('component-import', await aluPackage())
  const latest = await aluCoursePackage()
  latest.release.components![0]!.definition = definition
  const old = structuredClone(latest)
  old.requestId = randomUUID()
  old.release.releaseId = randomUUID()
  old.release.helpPolicy = { version: 1, questions: 'allowed', scope: 'course' }
  const loginName = 'old-alu-' + randomUUID(), password = randomUUID()
  const member = await manage('members', { requestId: randomUUID(), loginName, password })
  await manage('course-import', old)
  await manage('course-access', { requestId: randomUUID(), courseId: old.course.courseId,
    principalId: member.principalId, active: true })
  const login = () => request('login', { loginName, password })
  await login()
  const namespace = (await request('context')).clientNamespace
  const school = { 'x-xj-space': 'school', 'x-xj-namespace': namespace }
  const personal = { 'x-xj-space': 'personal', 'x-xj-namespace': namespace, 'x-xj-agent-contract': '3' }
  const activity = await request('course-activities', { requestId: randomUUID(), releaseId: old.release.releaseId }, school)
  await manage('course-import', latest)
  await page.goto(endpoint)
  await selectProductSpace(page, '学校空间')
  await openCourseTasks(page, latest.course.name)
  await expect(courseTaskCard(page, latest.task.title)).toContainText(latest.release.taskContent!)
  const reopened = await request('activities/' + activity.activityId, undefined, school)
  expect(reopened.course.releaseId).toBe(old.release.releaseId)
  expect(reopened.course.components[0].definition.digest).toBe(definition.digest)
  await page.goto(endpoint + '/?space=school&activity=' + activity.activityId)
  await expect(page.locator('#activity-title')).toHaveText(old.task.title)
  await page.getByRole('tab', { name: '作品', exact: true }).click()
  const panel = page.locator('.alu-tool.runtime-tool-compact')
  const codeArea = page.locator('.monaco-editor').first()
  await expect(codeArea).toBeVisible()
  const inputA = panel.getByRole('textbox', { name: /^A（/ })
  await inputA.fill('16')
  const openHeight = (await codeArea.boundingBox())!.height
  const foldToggle = panel.getByRole('button', { name: /^(展开|收起) ALU 实验面板$/ })
  const panelRun = panel.getByRole('button', { name: '运行并启用作品', exact: true })
  const headerPosition = async () => {
    const [toggle, run] = await Promise.all([foldToggle.boundingBox(), panelRun.boundingBox()])
    return { title: { x: toggle?.x, y: toggle?.y }, run: { x: run?.x, y: run?.y } }
  }
  await expect(panelRun).toBeVisible()
  const taskDetails = page.getByRole('button', { name: old.task.title, exact: true })
  await expect(taskDetails).toHaveAttribute('aria-controls', 'activity-details')
  const expandedPosition = await headerPosition()
  await foldToggle.click()
  await expect(inputA).toBeHidden()
  await expect(foldToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(panelRun).toBeVisible()
  await expect.poll(headerPosition).toEqual(expandedPosition)
  await expect.poll(async () => (await codeArea.boundingBox())!.height).toBeGreaterThan(openHeight + 64)
  await foldToggle.press('Enter')
  await expect(inputA).toHaveValue('16')
  await expect.poll(headerPosition).toEqual(expandedPosition)
  await inputA.fill('0')
  const editor = page.locator('.monaco-editor .view-lines').first()
  await editor.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.setViewportSize({ width: 1440, height: 1000 })
  const invalidAssignments = Array(12).fill('  assign = ;')
  await page.keyboard.insertText(['module alu;', ...invalidAssignments, 'endmodule'].join('\n'))
  const compile = panel.getByRole('button', { name: '运行并启用作品', exact: true })
  await expect(compile).toBeEnabled({ timeout: 60000 })
  await compile.click()
  const problems = page.getByRole('region', { name: '编译问题' })
  const toggleProblems = problems.getByRole('button', { name: '编译问题' })
  await expect(toggleProblems).toHaveAttribute('aria-expanded', 'true', { timeout: 65000 })
  const errorLine = problems.getByRole('button', { name: 'alu.sv:2', exact: true }).first()
  await expect(errorLine).toBeVisible()
  await expect(problems).toContainText(/syntax error/i)
  const compilerOutput = problems.locator('.compiler-problems-output')
  const messages = compilerOutput.getByRole('listitem')
  await expect.poll(() => messages.count()).toBeGreaterThan(6)
  const visibleLines = await compilerOutput.evaluate(el => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))
  expect(visibleLines).toBeCloseTo(6, 1)
  const dock = (await problems.boundingBox())!, code = (await codeArea.boundingBox())!
  expect(dock.y).toBeGreaterThanOrEqual(code.y + code.height - 2)
  await expect(messages.last()).not.toBeInViewport()
  const outputBox = (await compilerOutput.boundingBox())!
  await page.mouse.move(outputBox.x + 40, outputBox.y + 20)
  await page.mouse.wheel(0, await compilerOutput.evaluate(el => el.scrollHeight))
  await expect(messages.last()).toBeInViewport()
  expect((await codeArea.boundingBox())!.height).toBe(code.height)
  await toggleProblems.click()
  await expect(errorLine).toBeHidden()
  await expect.poll(async () => (await codeArea.boundingBox())!.height).toBeGreaterThan(code.height)
  await toggleProblems.press('Enter')
  const workspace = page.getByRole('region', { name: '当前作品', exact: true })
  const stateFile = workspace.getByRole('button', { name: 'components/alu.json', exact: true })
  await stateFile.click()
  await expect(stateFile).toHaveAttribute('aria-pressed', 'true')
  await expect(workspace.locator(':scope > pre')).toContainText('instanceId')
  expect(Math.abs((await problems.boundingBox())!.y - dock.y)).toBeLessThan(1)
  await errorLine.click()
  await expect.poll(() => codeArea.evaluate(el => el.contains(document.activeElement))).toBe(true)
  expect(Math.abs((await problems.boundingBox())!.y - dock.y)).toBeLessThan(1)
  await page.keyboard.insertText('//')
  await expect(problems).toContainText('上次编译')
  await expect(errorLine).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.insertText('module alu(input logic [3:0] A, B, input logic M, input logic [1:0] S, input logic Cin, output logic [3:0] F, output logic Cout); assign F = ~A; assign Cout = 0; endmodule')
  await page.getByRole('tab', { name: 'ALU 实验', exact: true }).click()
  const experiment = page.locator('.alu-tool.runtime-tool-full')
  await expect(experiment.getByRole('button', { name: '先做预测', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(experiment.locator('.alu-board-status')).toHaveText('待比较')
  const helpLabel = experiment.locator('.alu-case-help')
  await expect(helpLabel).toHaveCSS('display', 'flex')
  await expect(helpLabel).toHaveCSS('align-items', 'center')
  await helpLabel.click()
  await expect(helpLabel.getByRole('checkbox')).toBeChecked()
  await experiment.getByRole('button', { name: '自由观察', exact: true }).click()
  const run = experiment.getByRole('button', { name: '运行并启用作品', exact: true })
  await expect(run).toBeEnabled({ timeout: 60000 })
  await run.click()
  const readout = page.locator('.alu-readout-value').last()
  await expect(readout).toContainText('F=1111', { timeout: 65000 })
  await expect(experiment.locator('.alu-case-card')).toContainText('本次观察')
  await expect(experiment.locator('.alu-case-card')).toContainText('F=1111')
  await expect(experiment.getByRole('region', { name: 'ALU 数值输入' })).toBeVisible()
  const rulesToggle = experiment.getByRole('button', { name: '规则与映射', exact: true })
  await expect(rulesToggle).toHaveAttribute('aria-expanded', 'false')
  const initialViewport = page.viewportSize()!
  await page.setViewportSize({ width: 1366, height: 768 })
  const plateBeforeRules = await experiment.locator('.alu-board').boundingBox()
  await rulesToggle.click()
  await expect(rulesToggle).toHaveAttribute('aria-expanded', 'true')
  const plateWithRules = await experiment.locator('.alu-board').boundingBox()
  expect(plateWithRules).toEqual(plateBeforeRules)
  expect(plateWithRules!.width).toBeCloseTo(plateWithRules!.height, 0)
  expect(plateWithRules!.y + plateWithRules!.height).toBeLessThanOrEqual(768)
  await expect(experiment.locator('.alu-workbench-side').getByRole('region', { name: '实验参考内容' })).toBeInViewport()
  await expect(experiment.locator('.alu-case-card .alu-readout-value')).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(rulesToggle).toBeFocused()
  await expect(rulesToggle).toHaveAttribute('aria-expanded', 'false')
  await page.setViewportSize(initialViewport)
  await experiment.getByRole('tab', { name: /全量检查/ }).click()
  await expect(experiment.getByRole('button', { name: '检查全部输入' })).toBeVisible()
  await experiment.getByRole('tab', { name: /历史与记录/ }).click()
  await expect(experiment.locator('.alu-history-columns')).toBeVisible()
  await experiment.getByRole('button', { name: '底层运行记录与产物' }).click()
  await expect(experiment.getByRole('region', { name: '计算记录' })).toBeVisible()
  await experiment.getByRole('tab', { name: '实验与观察' }).click()
  await page.getByRole('tab', { name: '作品', exact: true }).click()
  await expect(problems).toHaveCount(0)
  const getExecution = async (requestId?: string) => (await request('executions/' + activity.activityId + '/history', undefined, school))
    .entries.find((entry: { query: { requestId: string; state: string; output?: { output?: { f: string } } } }) =>
      (!requestId || entry.query.requestId === requestId) && entry.query.state === 'succeeded' && entry.query.output?.output?.f === '1111')
  await expect.poll(async () => (await getExecution())?.query, { timeout: 20000 })
    .toMatchObject({ state: 'succeeded', statusKnowledge: 'confirmed' })
  // Reopening the retained result can acknowledge it once the owner's copy has finished syncing.
  const initialRun = await getExecution()
  await expect.poll(() => request('executions/' + activity.activityId + '/' + initialRun.query.requestId + '/visibility', undefined, school),
    { timeout: 20000 }).toMatchObject({ reveal: true, state: 'succeeded', statusKnowledge: 'confirmed' })
  await page.getByRole('tab', { name: 'ALU 实验', exact: true }).click()
  const restoredReading = experiment.getByRole('region', { name: '当前读数', exact: true })
  await expect(restoredReading).toHaveAttribute('data-readout-request-id', initialRun.query.requestId)
  const restoredValue = restoredReading.getByText('F=1111', { exact: true })
  await restoredValue.scrollIntoViewIfNeeded()
  await expect(restoredValue).toBeInViewport()
  await expect.poll(() => request('executions/' + activity.activityId + '/' + initialRun.query.requestId + '/visibility', undefined, school),
    { timeout: 15000 }).toMatchObject({ previouslyShown: true })
  const history = await request('executions/' + activity.activityId + '/history', undefined, school)
  expect(history.entries.map((entry: { query: { state: string } }) => entry.query.state).sort()).toEqual(['failed', 'succeeded'])
  // Hold one simulator before its first progress report. The retry must run with the student's unchanged inputs.
  await page.evaluate(() => {
    const NativeWorker = window.Worker
    let held = false
    window.Worker = class extends NativeWorker {
      override postMessage(message: { task?: { kind?: string } }, options?: StructuredSerializeOptions | Transferable[]) {
        if (!held && message?.task?.kind === 'simulate') {
          held = true
          window.Worker = NativeWorker
          return
        }
        if (Array.isArray(options)) super.postMessage(message, options)
        else super.postMessage(message, options)
      }
    }
  })
  const inputB = experiment.getByRole('textbox', { name: /^B（/ })
  await inputB.fill('8')
  await expect(restoredReading).toContainText('仿真启动超时', { timeout: 30000 })
  await expect(inputB).toHaveValue('8')
  const failedObservation = await restoredReading.getAttribute('data-readout-request-id')
  expect(failedObservation).toBeTruthy()
  await experiment.getByRole('button', { name: '重试本次观察', exact: true }).click()
  await expect(restoredValue).toBeVisible({ timeout: 30000 })
  await expect(inputB).toHaveValue('8')
  const retriedObservation = await restoredReading.getAttribute('data-readout-request-id')
  expect(retriedObservation).toBeTruthy()
  expect(retriedObservation).not.toBe(failedObservation)
  await expect.poll(() => getExecution(retriedObservation!), { timeout: 25000 }).toMatchObject({
    action: { execution: { operation: { operationId: 'observe-enabled' }, parameters: { B: 8 } } },
    query: { state: 'succeeded', statusKnowledge: 'confirmed' },
  })
  await expect(taskDetails).toBeVisible()
  const pcb = experiment.locator('.alu-board')
  const lowPin = pcb.locator('[data-pin="0"]'), highPin = pcb.locator('[data-pin="15"]')
  await pcb.locator('.alu-board-plate').evaluate((plate: HTMLImageElement) => plate.decode())
  await expect(pcb.locator('.alu-pin')).toHaveCount(16)
  await expect(pcb.locator('.alu-seg-digit')).toHaveCount(8)
  await expect(pcb.locator('.alu-pin-switch')).toHaveCount(16)
  await expect(pcb.locator('.alu-lamp-target')).toHaveCount(16)
  const info = experiment.getByRole('status', { name: '器件信息' })
  const highSwitch = highPin.getByRole('button', { name: /SW15 未绑定/ })
  const lowSwitch = lowPin.getByRole('button', { name: /A 位 0，SW0/ })
  const lowLamp = lowPin.getByRole('button', { name: /F0 · LED0/ })
  const entrySize = page.viewportSize()!
  await page.setViewportSize({ width: 1440, height: 800 })
  const boardPosition = () => pcb.evaluate(node => {
    const plate = node.querySelector('img')!.getBoundingClientRect()
    const pin = node.querySelector('[data-pin="0"] button.alu-pin-switch')!.getBoundingClientRect()
    return { plate: [plate.x, plate.y, plate.width, plate.height], pin: [pin.x, pin.y], scroll: node.closest('.alu-tabpanel')!.scrollTop }
  })
  // Use viewport coordinates. Locator clicks can silently recenter a shifted board.
  await experiment.locator('.alu-mode-options').scrollIntoViewIfNeeded()
  const startingPosition = await boardPosition()
  for (const part of ['以太网接口', 'VGA 接口']) {
    const box = (await pcb.getByRole('button', { name: part, exact: true }).boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(info).toContainText(part)
    expect(await boardPosition()).toEqual(startingPosition)
  }
  await lowSwitch.scrollIntoViewIfNeeded()
  const atSwitches = await boardPosition()
  const swBox = (await lowSwitch.boundingBox())!
  const cx = swBox.x + swBox.width / 2, cy = swBox.y + swBox.height / 2
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx + 8, cy + 7, { steps: 3 })
  await page.mouse.up()
  const boardInputA = experiment.getByRole('textbox', { name: /^A（/ })
  await expect(boardInputA).toHaveValue('1')
  await expect(readout).toContainText('F=1110', { timeout: 65000 })
  expect(await boardPosition()).toEqual(atSwitches)
  for (const bit of [0, 1, 0, 1, 0]) {
    await page.mouse.click(cx, cy)
    await expect(lowSwitch).toHaveAttribute('aria-pressed', String(bit === 1))
    await expect(boardInputA).toHaveValue(String(bit))
    expect(await boardPosition()).toEqual(atSwitches)
  }
  await expect(readout).toContainText('F=1111', { timeout: 65000 })
  expect(await boardPosition()).toEqual(atSwitches)
  await page.setViewportSize(entrySize)
  await experiment.getByRole('button', { name: '先做预测', exact: true }).click()
  await expect(helpLabel.getByRole('checkbox')).toBeChecked()
  await helpLabel.getByRole('checkbox').uncheck()
  await highSwitch.click()
  await expect(highSwitch).toHaveAttribute('aria-pressed', 'true')
  await expect(info).toContainText('SW15 · 未接线')
  await expect(experiment.getByRole('textbox', { name: /^A（/ })).toHaveValue('0')
  const upKey = pcb.getByRole('button', { name: 'BTNU 上键', exact: true })
  await upKey.scrollIntoViewIfNeeded()
  const upBox = (await upKey.boundingBox())!
  await page.mouse.move(upBox.x + upBox.width / 2, upBox.y + upBox.height / 2)
  await page.mouse.down()
  await expect(info).toContainText('按下 · 引脚 1')
  await expect(upKey).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.move(upBox.x - upBox.width, upBox.y)
  await page.mouse.up()
  await expect(info).toContainText('松开 · 引脚 0')
  const reset = pcb.getByRole('button', { name: 'CPU RESET 复位键' })
  await reset.focus()
  await page.keyboard.down('Space')
  await expect(info).toContainText('按下 · 引脚 0')
  await page.keyboard.up('Space')
  await expect(info).toContainText('松开 · 引脚 1')
  await pcb.getByRole('button', { name: 'DDR2 存储器' }).click()
  await expect(info).toContainText('外部内存')
  await pcb.getByRole('button', { name: 'Artix-7 FPGA' }).click()
  await expect(info).toContainText('待比较')
  await lowLamp.click()
  await expect(info).toContainText('待比较')
  const slide = async (track: typeof lowSwitch, up: boolean) => {
    await track.scrollIntoViewIfNeeded()
    const box = (await track.boundingBox())!
    const x = box.x + box.width / 2
    await page.mouse.move(x, box.y + box.height * (up ? .8 : .2))
    await page.mouse.down()
    await page.mouse.move(x, box.y + box.height * (up ? .2 : .8), { steps: 4 })
    await page.mouse.up()
  }
  const power = pcb.getByRole('button', { name: '板面电源', exact: true })
  await slide(power, true)
  await expect(power).toHaveAttribute('aria-pressed', 'true')
  await slide(power, false)
  await expect(power).toHaveAttribute('aria-pressed', 'false')
  await lowSwitch.click()
  await expect(boardInputA).toHaveValue('1')
  await expect(experiment.locator('.alu-board-status')).toHaveText('板面电源已关闭')
  await power.click()
  await expect(lowSwitch).toHaveAttribute('aria-pressed', 'true')
  await expect(highSwitch).toHaveAttribute('aria-pressed', 'true')
  await expect(experiment.locator('.alu-board-status')).toHaveText('待比较')
  await lowSwitch.click()
  const rocker = lowSwitch.locator('.alu-pin-rocker')
  await slide(rocker, true)
  await expect(boardInputA).toHaveValue('1')
  await slide(rocker, true)
  await expect(boardInputA).toHaveValue('1')
  await slide(rocker, false)
  await expect(lowSwitch).toHaveAttribute('aria-pressed', 'false')
  await lowSwitch.press('Space')
  await expect(experiment.getByRole('textbox', { name: /^A（/ })).toHaveValue('1')
  await lowSwitch.press('Enter')
  await expect(lowSwitch).toHaveAttribute('aria-pressed', 'false')
  const checkBoardGeometry = async () => {
    // One atomic read. Separate boundingBox calls can straddle a resize or a scroll being
    // restored after setViewportSize, which moves one pin against the other and fakes a
    // layout failure that the grid cannot produce.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const box = await pcb.evaluate(board => {
      const read = (element: Element | null) => {
        if (!element) throw new Error('ALU board geometry target is missing')
        const { x, y, width, height } = element.getBoundingClientRect()
        return { x, y, width, height }
      }
      const pick = (selector: string) => read(board.querySelector(selector))
      return { surface: read(board), first: pick('[data-pin="15"]'), last: pick('[data-pin="0"]'),
        led: pick('[data-pin="0"] .alu-pin-led'), rocker: pick('[data-pin="0"] .alu-pin-rocker'), displays: pick('.alu-seg') }
    })
    expect(Math.abs(box.surface.width - box.surface.height)).toBeLessThan(1)
    expect(box.first.x).toBeLessThan(box.last.x)
    expect(Math.abs(box.first.y - box.last.y)).toBeLessThan(1)
    expect(box.led.y + box.led.height).toBeLessThan(box.rocker.y)
    expect(Math.abs(box.led.x + box.led.width / 2 - box.rocker.x - box.rocker.width / 2)).toBeLessThan(1)
    // On the Rev. C plate the two display windows sit just above the LED bank in the lower third.
    expect((box.displays.y - box.surface.y) / box.surface.height).toBeCloseTo(0.69, 2)
    expect(box.displays.y + box.displays.height).toBeLessThan(box.led.y)
    expect((box.rocker.y + box.rocker.height - box.surface.y) / box.surface.height).toBeCloseTo(0.94, 2)
  }
  await experiment.getByRole('textbox', { name: /^B（/ }).fill('5')
  await experiment.getByRole('textbox', { name: '预测 F', exact: true }).fill('1110')
  await experiment.getByRole('textbox', { name: '预测 Cout', exact: true }).fill('0')
  await experiment.getByLabel('选择这组输入的理由').fill('检查按位取反时，最低位会怎样变化。')
  await expect(experiment.locator('.alu-board-status')).toHaveText('待比较')
  await expect(experiment.getByRole('table', { name: '预测与实际比较' })).toHaveCount(0)
  const board = experiment.locator('.alu-board-card'), side = experiment.locator('.alu-workbench-side')
  const toolBox = (await experiment.boundingBox())!
  await expect.poll(async () => (await board.boundingBox())!.x - toolBox.x).toBeLessThan(40)
  expect((await side.boundingBox())!.x).toBeGreaterThanOrEqual((await board.boundingBox())!.x + (await board.boundingBox())!.width)
  await checkBoardGeometry()
  if (output) {
    await side.getByRole('heading', { name: '本次预测' }).hover()
    await expect(page.getByText('保存中…', { exact: true })).toBeHidden()
    await experiment.locator('.alu-mode-options').scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(output, 'alu-prediction.png') })
  }
  await page.setViewportSize({ width: 2048, height: 1000 })
  await checkBoardGeometry()
  await page.setViewportSize({ width: 760, height: 900 })
  await checkBoardGeometry()
  await pcb.getByRole('button', { name: 'VGA 接口' }).click()
  await expect(info).toContainText('外接显示器')
  await expect.poll(async () => (await side.boundingBox())!.y).toBeGreaterThan((await board.boundingBox())!.y + (await board.boundingBox())!.height)
  expect((await experiment.locator('.alu-mode-options').boundingBox())!.y).toBeLessThan((await board.boundingBox())!.y)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await experiment.getByRole('button', { name: '运行并比较', exact: true }).click()
  const result = side.getByRole('table', { name: '预测与实际比较' })
  await expect(result).toContainText('F[0] 不同', { timeout: 65000 })
  await expect(result.getByRole('row', { name: /^Cout/ })).toContainText('相同')
  const comparedId = await experiment.locator('.alu-case-results').getAttribute('data-execution-request-id')
  expect(comparedId).toBeTruthy()
  // The browser can show a locally completed comparison before the shared history receives it.
  await expect.poll(async () => !!await getExecution(comparedId!), { timeout: 25000 }).toBe(true)
  const { action, query } = await getExecution(comparedId!)
  await expect.poll(() => request('executions/' + activity.activityId + '/' + comparedId + '/visibility', undefined, school),
    { timeout: 25000 }).toMatchObject({ reveal: true, state: 'succeeded' })
  await lowLamp.click()
  await expect(info).toContainText('LD0 ← F0')
  await expect(lowLamp).toHaveAttribute('data-signal', '1')
  await pcb.getByRole('button', { name: /七段数码管/ }).click()
  await expect(info).toContainText('1111 → 0xF')
  if (output) {
    await expect(page.getByText('比较依据已在本机固定', { exact: false })).toBeHidden({ timeout: 15000 })
    await experiment.locator('.alu-mode-options').scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(output, 'alu-comparison.png') })
    await pcb.screenshot({ path: join(output, 'alu-board.png') })
  }
  expect(action.execution.instance.componentVersion).toBe(4)
  await page.getByRole('button', { name: '到主页追问', exact: true }).click()
  await expect(page).toHaveURL(url => url.searchParams.get('view') === 'agent'
    && url.searchParams.get('space') === 'personal' && !url.searchParams.has('activity'))
  await expect(page.getByText(/已固定工作区实验/)).toBeVisible()
  const fixedExperiment = await page.evaluate(namespace =>
    JSON.parse(sessionStorage.getItem('xj.agent-experiment.' + namespace) ?? 'null'), namespace)
  expect(fixedExperiment).toMatchObject({ activityId: activity.activityId, requestId: query.requestId })
  const ref = { activityId: activity.activityId, requestId: query.requestId, executionRef: query.executionRef,
    inputDigest: query.inputDigest, label: '原 ALU 观察',
    source: { kind: 'component', formatVersion: 1, ...action.scope, origin: 'execution-result',
      instanceId: action.execution.instance.instanceId, componentId: action.execution.instance.componentId,
      componentVersion: 4, definitionDigest: definition.digest, bindingKey: 'alu', objectId: query.requestId,
      contentId: query.output.contentId, requestId: query.requestId, executionRef: query.executionRef } }
  const payloads: string[] = []
  const upstream = createServer(async (incoming, response) => {
    const chunks = []
    for await (const chunk of incoming) chunks.push(chunk)
    payloads.push(Buffer.concat(chunks).toString())
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '已核对当前依据。' }, finish_reason: 'stop' }] })
      + '\n\ndata: [DONE]\n\n')
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  try {
    const address = upstream.address()
    if (!address || typeof address === 'string') throw new Error('Fixture model has no loopback port')
    const connectionId = randomUUID()
    await request('models/connections', { requestId: randomUUID(), connectionId, expectedVersion: 0, name: 'ALU authorization fixture',
      protocol: 'chat-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, path: '/chat/completions',
      modelId: 'alu-auth-fixture', dialect: 'standard', parameterMode: 'plain', enabled: true,
      contextWindow: 128_000, maxOutputTokens: 1024, credential: { action: 'replace', value: 'synthetic-alu-auth-model' } }, personal)
    const selection = await request('models/selection', undefined, personal)
    await request('models/selection', { requestId: randomUUID(), expectedVersion: selection.version,
      source: { kind: 'personal', connectionId, owner: 'self' } }, personal)
    const sessionId = randomUUID(), route = 'agent-sessions/' + sessionId
    await request('agent-sessions', { requestId: randomUUID(), sessionId, scenario: 'student-assistant' }, personal)
    const ask = async (text: string, attach = true) => {
      const before = payloads.length
      const receipt = await request(route + '/inputs', { requestId: randomUUID(), sessionId, text,
        context: attach ? { experimentReferences: [ref] } : {} }, personal)
      await expect.poll(async () => (await request(route + '/runs/' + receipt.turnId, undefined, personal)).state,
        { timeout: 25000 }).toBe('completed')
      expect(payloads).toHaveLength(before + 1)
      const messages = JSON.parse(payloads.at(-1)!).messages as { role: string; content: unknown }[]
      return messages.filter(message => message.role !== 'system').map(message => JSON.stringify(message.content)).join('\n')
    }
    const hasVerifiedResult = (messages: string) => messages.includes('hostVerifiedStage') && messages.includes('1111')
    expect(hasVerifiedResult(await ask('登录后核对原实验'))).toBe(true)
    await request('logout', {}, school)
    const after = await ask('退出后重新核对原实验')
    expect(hasVerifiedResult(after)).toBe(false)
    expect(after.includes('原实验当前不可访问')).toBe(true)
    await login()
    expect(hasVerifiedResult(await ask('仅重新登录后核对先前上下文', false))).toBe(false)
    expect(hasVerifiedResult(await ask('重新登录并授权后核对原实验'))).toBe(true)
  } finally { upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve())) }
})

test('ALU 预测草稿隐藏读数，提交预测后能读取实测值和 4096 组检查报告', async ({ page }) => {
  test.setTimeout(180_000)
  const admin = { authorization: 'Bearer ' + await resolveCredential(root, 'control') }
  const post = async (route: string, data: unknown, headers: Record<string, string>) => {
    const response = await page.request.post(endpoint + '/api/learning/' + route, { data, headers })
    expect(response.status(), route).toBe(200)
    return response.json()
  }
  const course = await aluCoursePackage()
  course.release.components![0]!.definition = await post('manage/component-import', await aluPackage(), admin)
  await post('manage/course-import', course, admin)
  const loginName = 'predict-' + randomUUID(), password = randomUUID()
  const member = await post('manage/members', { requestId: randomUUID(), loginName, password }, admin)
  await post('manage/course-access', { requestId: randomUUID(), courseId: course.course.courseId, principalId: member.principalId, active: true }, admin)
  await useEmbeddedSchoolFixture(page, endpoint, loginName, password)
  const context = await (await page.request.get(endpoint + '/api/learning/context')).json()
  const activity = await post('course-activities', { requestId: randomUUID(), releaseId: course.release.releaseId },
    { 'x-xj-space': 'school', 'x-xj-namespace': context.clientNamespace })
  const visibilityStatuses: number[] = []
  page.on('response', response => {
    if (response.url().endsWith('/visibility')) visibilityStatuses.push(response.status())
  })
  await page.goto(endpoint + '/?space=school&activity=' + activity.activityId)
  await page.getByRole('tab', { name: '作品', exact: true }).click()
  await page.locator('.monaco-editor .view-lines').first().click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.insertText('module alu(input logic [3:0] A, B, input logic M, input logic [1:0] S, input logic Cin, output logic [3:0] F, output logic Cout); assign F = ~A; assign Cout = 0; endmodule')
  await page.getByRole('tab', { name: 'ALU 实验', exact: true }).click()
  const tool = page.locator('.alu-tool.runtime-tool-full')
  await tool.getByRole('button', { name: '运行并启用作品', exact: true }).click()
  await expect(tool.getByText('已启用', { exact: true })).toBeVisible({ timeout: 65_000 })
  await tool.getByRole('button', { name: '先做预测', exact: true }).click()
  for (const [control, value] of Object.entries({ A: '5', B: '3', M: '1', S: '0', Cin: '1' }))
    await tool.getByRole('textbox', { name: new RegExp('^' + control + '（') }).fill(value)
  await tool.getByRole('textbox', { name: '预测 F', exact: true }).fill('1010')
  await tool.getByRole('textbox', { name: '预测 Cout', exact: true }).fill('0')
  await expect(tool.getByRole('region', { name: '当前读数' }).locator('.alu-readout-value')).toHaveText('待比较')
  await tool.getByRole('button', { name: '运行并比较', exact: true }).click()
  const comparison = tool.getByRole('table', { name: '预测与实际比较' })
  const observedF = comparison.getByRole('row').filter({ hasText: /^F/ }).getByRole('cell').nth(1)
  await expect(observedF).toHaveText('1010', { timeout: 65_000 })
  await expect(tool.locator('.alu-readout-value')).toContainText('F=1010')
  const waveform = tool.getByRole('region', { name: '实验波形', exact: true })
  const outputBits = waveform.getByRole('img', { name: /^experiment\.F\[[0-3]\]，/ })
  await expect(outputBits).toHaveCount(4)
  await waveform.getByRole('button', { name: '折叠 experiment.F[3:0]', exact: true }).click()
  await expect(outputBits).toHaveCount(0)
  await expect(waveform.getByRole('img', { name: /^experiment\.F\[3:0\]，/ })).toBeVisible()
  await waveform.getByRole('button', { name: '展开 experiment.F[3:0]', exact: true }).click()
  await expect(outputBits).toHaveCount(4)
  const cursor = waveform.getByRole('slider', { name: '波形时间光标' })
  await cursor.press('Home')
  await expect(cursor).toHaveAttribute('aria-valuetext', '0 tick')
  await cursor.press('ArrowRight')
  await expect(cursor).toHaveAttribute('aria-valuetext', '1 tick')
  await tool.getByRole('tab', { name: /全量检查/ }).click()
  const check = tool.getByRole('region', { name: '全量行为检查' })
  await check.getByRole('button', { name: '检查全部输入', exact: true }).click()
  await expect(check.getByText('检查未通过：发现行为错误', { exact: true })).toBeVisible({ timeout: 65_000 })
  await expect(check.getByText('唯一输入', { exact: true }).locator('..')).toContainText('4096')
  expect(visibilityStatuses).toContain(200)
  expect(visibilityStatuses).not.toContain(403)
})

test('a late browser-history activity read cannot reopen the activity after forward returns to the list', async ({ page }) => {
  const goal = '历史活动读取-' + randomUUID()
  const id = await openPersonalActivityFromHome(page, goal)
  await page.getByRole('button', { name: '返回活动列表', exact: true }).click()
  await expect(page.locator('.product-home')).toBeVisible()
  await selectProductSpace(page, '个人空间')
  await expect(page.locator(`[data-activity-id="${id}"]`)).toContainText(goal)
  // A fresh document keeps the browser's back entry and clears its in-memory activity read.
  await page.reload()
  await expect(page.locator('.product-home')).toBeVisible()
  let releaseRead!: () => void, reading!: () => void, delivered!: () => void
  const held = new Promise<void>(resolve => { releaseRead = resolve })
  const started = new Promise<void>(resolve => { reading = resolve })
  const finished = new Promise<void>(resolve => { delivered = resolve })
  await page.route('**/api/learning/activities/' + id, async route => {
    const response = await route.fetch(); reading(); await held
    try { await route.fulfill({ response }) }
    catch (cause) { if (!(cause instanceof Error) || !/already handled/.test(cause.message)) throw cause }
    finally { delivered() }
  })
  try {
    await page.goBack(); await within(started, '被拦截的读取开始')
    await page.goForward()
    await expect(page.locator('.product-home')).toBeVisible()
    releaseRead(); await within(finished, '被拦截的读取返回')
    await page.unroute('**/api/learning/activities/' + id)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.locator('#activity-title')).toHaveCount(0)
    expect(new URL(page.url()).searchParams.has('activity')).toBe(false)
  } finally { releaseRead() }
})

test('course browser history retires both visible and in-flight release details from the other course', async ({ page }) => {
  const courses = await courseHistoryFixture(page)
  await page.goto(endpoint + '/?space=school')
  await openCourseTasks(page, '课程历史 A')
  await page.getByRole('button', { name: '全部课程', exact: true }).click()
  await openCourseTasks(page, '课程历史 B')
  await courseTaskCard(page, courses[1].title).click()
  await expect(page.getByRole('dialog', { name: courses[1].title })).toContainText('核对当前课程')
  await page.goBack()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goBack()
  await expect(page.locator('.course-breadcrumb')).toContainText(courses[0].name)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // 重载清掉内存里的 release 预取，下面拦截的读取才会真正发出请求。
  await page.reload()
  await expect(courseTaskCard(page, courses[0].title)).toBeVisible()
  let releaseRead!: () => void, reading!: () => void, delivered!: () => void
  const held = new Promise<void>(resolve => { releaseRead = resolve })
  const started = new Promise<void>(resolve => { reading = resolve })
  const finished = new Promise<void>(resolve => { delivered = resolve })
  await page.route('**/api/learning/releases/' + courses[0].releaseId, async route => {
    const response = await route.fetch(); reading(); await held; await route.fulfill({ response }); delivered()
  })
  try {
    await courseTaskCard(page, courses[0].title).click(); await within(started, '被拦截的读取开始')
    await page.goBack(); releaseRead(); await within(finished, '被拦截的读取返回')
    await page.unroute('**/api/learning/releases/' + courses[0].releaseId)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally { releaseRead() }
})

test('an initial activity reopen cannot undo browser back to the list while its read is pending', async ({ page }) => {
  const id = await openPersonalActivityFromHome(page)
  await page.getByRole('button', { name: '返回活动列表', exact: true }).click()
  await expect(page.locator(`[data-activity-id="${id}"]`)).toBeVisible()
  await page.goto(endpoint + '/?space=personal&activity=' + id)
  await expect(page.locator('#activity-title')).toBeVisible()
  let releaseRead!: () => void, reading!: () => void, delivered!: () => void
  const held = new Promise<void>(resolve => { releaseRead = resolve })
  const started = new Promise<void>(resolve => { reading = resolve })
  const finished = new Promise<void>(resolve => { delivered = resolve })
  await page.route('**/api/learning/activities/' + id, async route => {
    const response = await route.fetch(); reading(); await held
    try { await route.fulfill({ response }) }
    catch (cause) { if (!(cause instanceof Error) || !/already handled/.test(cause.message)) throw cause }
    finally { delivered() }
  })
  try {
    await page.reload(); await within(started, '被拦截的读取开始')
    await page.goBack()
    await expect(page.locator('.product-home')).toBeVisible()
    releaseRead(); await within(finished, '被拦截的读取返回')
    await page.unroute('**/api/learning/activities/' + id)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.locator('#activity-title')).toHaveCount(0)
    expect(new URL(page.url()).searchParams.has('activity')).toBe(false)
  } finally { releaseRead() }
})

async function courseHistoryFixture(page: Page, withComponent = false) {
  const control = await resolveCredential(root, 'control')
  const manage = async (path: string, data: unknown) => {
    const response = await page.request.post(endpoint + '/api/learning/manage/' + path, { headers: { authorization: 'Bearer ' + control }, data })
    expect(response.status()).toBe(200); return response.json()
  }
  const loginName = 'history-' + randomUUID(), password = randomUUID()
  const member = await manage('members', { requestId: randomUUID(), loginName, password })
  const definition = withComponent ? await manage('component-import', { requestId: randomUUID(), ...await annotationPackage() }) : undefined
  const courses: { courseId: string; releaseId: string; name: string; title: string }[] = []
  for (const label of ['A', 'B']) {
    const courseId = randomUUID(), releaseId = randomUUID(), name = '课程历史 ' + label, title = '发布任务 ' + label
    await manage('course-import', { formatVersion: 1, requestId: randomUUID(), course: { courseId, name },
      task: { taskId: randomUUID(), title, summary: '' }, release: { helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },  releaseId, objectives: ['固定课程依据'], requirements: '核对当前课程', materials: [], starterWorks: [], capabilities: [],
        ...(definition ? { components: [{ key: 'annotation', definition, configuration: { title: '材料标注' }, materialIds: [] }] } : {}) }, resources: [] })
    await manage('course-access', { requestId: randomUUID(), courseId, principalId: member.principalId, active: true })
    courses.push({ courseId, releaseId, name, title })
  }
  await useEmbeddedSchoolFixture(page, endpoint, loginName, password)
  return courses
}

test('component-only navigation protects an unretained action and its independent later question draft', async ({ page }) => {
  const [course] = await courseHistoryFixture(page, true)
  const created = await page.request.post(endpoint + '/api/learning/course-activities', { data: { requestId: randomUUID(), releaseId: course.releaseId } })
  expect(created.status()).toBe(200); const activity = await created.json()
  await page.goto(endpoint + '?space=school&activity=' + activity.activityId)
  await page.getByRole('tab', { name: '材料标注', exact: true }).click()
  await expect(page.frameLocator('iframe[title="材料标注"]').getByRole('button', { name: '标注选中文字' })).toBeEnabled()
  await page.getByRole('button', { name: '打开对话', exact: true }).click()
  const input = page.getByRole('textbox', { name: '你的问题', exact: true })
  await input.fill('动作中固定的问题')
  await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled()
  await page.evaluate(() => {
    Object.assign(window, { actionStorageBlocked: true, refusedActions: 0 })
    const original = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function(...args) {
      const fault = window as unknown as { actionStorageBlocked: boolean; refusedActions: number }
      if (this.name === 'actions' && fault.actionStorageBlocked) {
        ++fault.refusedActions
        throw new DOMException('Controlled action storage refusal', 'QuotaExceededError')
      }
      return Reflect.apply(original, this, args)
    }
  })
  try {
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window as unknown as { refusedActions: number }).refusedActions)).toBeGreaterThan(0)
    await expect(input).toHaveValue('动作中固定的问题')
    await input.fill('发送后继续写的独立草稿')
    const refusals = await page.evaluate(() => (window as unknown as { refusedActions: number }).refusedActions)
    await page.getByRole('button', { name: '返回活动列表', exact: true }).click()
    // 离场要先把工作区与草稿写盘才轮到动作队列，慢机上这一步比一次点击的间隔长。
    // 等页面亲口说“没保护住”再放开存储，否则这次离场可能在放开之后才写成功并自行离开。
    await expect(page.getByText('本机内容尚未得到保护，请保留当前页面并复制或导出作品。')).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as unknown as { refusedActions: number }).refusedActions)).toBeGreaterThan(refusals)
    await expect(page).toHaveURL(url => url.searchParams.get('activity') === activity.activityId)
    await expect(page.locator('iframe[title="材料标注"]')).toBeVisible()
    await expect(input).toHaveValue('发送后继续写的独立草稿')
    await page.evaluate(() => { Object.assign(window, { actionStorageBlocked: false }) })
    const accepted = page.waitForResponse(response => response.request().method() === 'POST'
      && /\/agent-sessions\/[^/]+\/inputs$/.test(response.url()))
    await page.getByRole('button', { name: '返回活动列表', exact: true }).click()
    await expect(page.locator('#activity-title')).toHaveCount(0)
    if (!await page.getByRole('button', { name: '全部课程', exact: true }).isVisible()) await openCourseTasks(page, course.name)
    await courseTaskCard(page, course.title).click()
    await page.getByRole('dialog').getByRole('button', { name: '继续任务', exact: true }).click()
    if (await page.getByRole('button', { name: '打开对话', exact: true }).isVisible())
      await page.getByRole('button', { name: '打开对话', exact: true }).click()
    await expect(input).toHaveValue('发送后继续写的独立草稿')
    const response = await accepted
    expect(response.ok()).toBe(true)
    expect(response.request().postDataJSON().context.action).toMatchObject({
      scope: { activityId: activity.activityId }, draft: { question: '动作中固定的问题' },
    })
    const receipt = await response.json()
    const headers = Object.fromEntries(Object.entries(await response.request().allHeaders()).filter(([name]) => name.startsWith('x-xj-')))
    await expect.poll(async () => (await (await page.request.get(response.url().replace(/\/inputs$/, '/runs/' + receipt.turnId),
      { headers })).json()).state).toMatch(/^(completed|failed|stopped)$/)
  } finally { await page.evaluate(() => { Object.assign(window, { actionStorageBlocked: false }) }).catch(() => {}) }
})

test('cross-space browser history waits for the destination list before reopening its activity', async ({ page }) => {
  const [course] = await courseHistoryFixture(page)
  const personalGoal = '个人历史-' + randomUUID()
  await openPersonalActivityFromHome(page, personalGoal)
  await page.getByRole('button', { name: '返回活动列表', exact: true }).click()
  await selectProductSpace(page, '个人空间')
  await expect(page.locator('[data-activity-id]').filter({ hasText: personalGoal })).toBeVisible()
  await selectProductSpace(page, '学校空间')
  await openCourseTasks(page, course.name)
  await courseTaskCard(page, course.title).click()
  await page.getByRole('dialog').getByRole('button', { name: '开始任务', exact: true }).click()
  await expect(page.locator('#activity-title')).toHaveText(course.title)
  const schoolId = new URL(page.url()).searchParams.get('activity')!
  const schoolEntry = await page.evaluate(() => history.length)
  await page.locator('.ws-topbar-task').click()
  await newFile(page, '学校历史.txt'); await page.keyboard.insertText('学校空间的原文')
  await page.getByRole('button', { name: '返回活动列表', exact: true }).click()
  await expect(page.locator(`[data-activity-id="${schoolId}"]`)).toContainText(course.title)
  await page.getByRole('button', { name: '全部课程', exact: true }).click()
  await selectProductSpace(page, '个人空间')
  await expect(page.locator(`[data-activity-id]`).filter({ hasText: personalGoal })).toBeVisible()
  const distance = await page.evaluate(() => history.length) - schoolEntry
  expect(distance).toBeGreaterThan(0)
  await page.evaluate(delta => history.go(-delta), distance)
  await expect(page.locator('#activity-title')).toHaveText(course.title)
  await expect(page.getByRole('button', { name: '学校历史.txt', exact: true })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('activity')).toBe(schoolId)
  expect(new URL(page.url()).searchParams.get('space')).toBe('school')
})

test('a late older course result cannot clear the newer unknown request', async ({ page }) => {
  const courses = await courseHistoryFixture(page)
  let releaseA!: () => void, releaseB!: () => void, startedA!: () => void, startedB!: () => void, doneA!: () => void, doneB!: () => void
  const heldA = new Promise<void>(resolve => { releaseA = resolve }), heldB = new Promise<void>(resolve => { releaseB = resolve })
  const sentA = new Promise<void>(resolve => { startedA = resolve }), sentB = new Promise<void>(resolve => { startedB = resolve })
  const finishedA = new Promise<void>(resolve => { doneA = resolve }), finishedB = new Promise<void>(resolve => { doneB = resolve })
  const posted: { requestId: string; releaseId: string }[] = []
  await page.route('**/api/learning/course-activities', async route => {
    const input = route.request().postDataJSON(); posted.push(input)
    const response = await route.fetch()
    if (input.releaseId === courses[0].releaseId) {
      startedA(); await heldA; await route.fulfill({ response }); doneA()
    } else { startedB(); await heldB; await route.abort('failed'); doneB() }
  })
  try {
    await page.goto(endpoint + '/?space=school')
    await openCourseTasks(page, '课程历史 A')
    await courseTaskCard(page, courses[0].title).click()
    await page.getByRole('dialog').getByRole('button', { name: '开始任务', exact: true }).click(); await within(sentA, '第一个开始请求发出')
    await expect(page.getByRole('dialog').locator('button[aria-busy="true"]')).toBeDisabled()
    await expect(page.getByRole('button', { name: '核对并继续原请求', exact: true })).toHaveCount(0)
    await page.goBack()
    await openCourseTasks(page, '课程历史 B')
    await courseTaskCard(page, courses[1].title).click()
    await page.getByRole('dialog').getByRole('button', { name: '开始任务', exact: true }).click(); await within(sentB, '第二个开始请求发出')
    const retained = await page.evaluate(() => Object.entries(localStorage)
      .filter(([key]) => key.startsWith('xj.course-activity-request.')).map(([, value]) => JSON.parse(value).requestId))
    expect(retained).toEqual(expect.arrayContaining(posted.map(input => input.requestId)))
    releaseA(); await within(finishedA, '第一个开始请求返回')
    releaseB(); await within(finishedB, '第二个开始请求返回')
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText(/暂时无法连接/)
    await expect(page.getByRole('dialog').getByRole('button', { name: '开始任务', exact: true })).toHaveCount(0)
    const queried: string[] = []
    page.on('request', request => { if (request.url().includes('course-activity-results/')) queried.push(request.url().split('/').at(-1)!) })
    await page.getByRole('dialog').getByRole('button', { name: '核对并继续原请求', exact: true }).click()
    await expect(page.locator('#activity-title')).toHaveText(courses[1].title)
    expect(posted).toHaveLength(2)
    expect(queried.at(-1)).toBe(posted[1].requestId)
  } finally { releaseA(); releaseB() }
})

test('个人 Agent 保留已停用模型的提问并显示连接不可用', async ({ page }) => {
  const context = await (await page.request.get(endpoint + '/api/learning/context')).json()
  const headers = { 'x-xj-space': 'personal', 'x-xj-namespace': context.clientNamespace, 'x-xj-agent-contract': '3' }
  const post = async (route: string, data: unknown) => {
    const response = await page.request.post(endpoint + '/api/learning/' + route, { data, headers })
    expect(response.status(), route).toBe(200)
    return response.json()
  }
  let calls = 0
  const fixture = createServer((_request, reply) => { calls++; reply.writeHead(503).end() })
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve))
  try {
    const address = fixture.address()
    if (!address || typeof address === 'string') throw new Error('Missing test model port')
    const connection = { connectionId: randomUUID(), name: '课堂本机模型', protocol: 'chat-completions',
      baseUrl: 'http://127.0.0.1:' + address.port + '/v1', path: '/chat/completions', modelId: 'retained-4b',
      dialect: 'standard', parameterMode: 'plain', contextWindow: 4096, maxOutputTokens: 384 }
    const saved = await post('models/connections', { ...connection, requestId: randomUUID(), expectedVersion: 0,
      enabled: true, credential: { action: 'replace', value: 'synthetic-disabled-model' } })
    const selection = await (await page.request.get(endpoint + '/api/learning/models/selection', { headers })).json()
    await post('models/selection', { requestId: randomUUID(), expectedVersion: selection.version,
      source: { kind: 'personal', owner: 'self', connectionId: connection.connectionId } })
    await post('models/connections', { ...connection, requestId: randomUUID(), expectedVersion: saved.version,
      enabled: false, credential: { action: 'clear' } })
    const sessionId = randomUUID(), route = 'agent-sessions/' + sessionId
    await post('agent-sessions', { requestId: randomUUID(), sessionId, scenario: 'student-assistant' })
    await post(route + '/inputs', { requestId: randomUUID(), sessionId, text: '保留这次普通提问', context: {} })
    await page.goto(endpoint + '/?space=personal&view=agent&session=' + sessionId)
    await expect(page.getByText('保留这次普通提问', { exact: true })).toBeVisible()
    await expect(page.getByText(/所选模型当前不可用/)).toBeVisible()
    await expect(page.getByText(/尚未配置模型/)).toHaveCount(0)
    expect(calls).toBe(0)
  } finally {
    fixture.closeAllConnections()
    await new Promise<void>(resolve => fixture.close(() => resolve()))
  }
})
