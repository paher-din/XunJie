import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openProductRuntime, createProductRuntimeHost, createProductLearningApplication, resolveCredential } from '@xunjie/product-runtime'
import { selectProductSpace } from './support/product-ui'

const archive = process.env.XUNJIE_E2E_OCR_ARCHIVE
const postgresBin = process.env.XUNJIE_PRODUCT_POSTGRES_BIN
test.skip(process.platform !== 'win32' || !archive || !postgresBin, 'Requires the Windows candidate and native PostgreSQL')

for (const mode of ['download', 'import'] as const) test('desktop student prepares OCR by ' + mode, async ({ page, context }) => {
  test.setTimeout(240000)
  const directory = await mkdtemp(join(tmpdir(), 'xj-ocr-browser-'))
  const file = archive!, bytes = (await stat(file)).size
  let releaseDownload!: () => void
  const gate = new Promise<void>(done => { releaseDownload = done })
  let requests = 0
  const source = createServer(async (_req, res) => {
    requests++
    if (mode === 'import') { res.writeHead(503); res.end(); return }
    await gate
    res.writeHead(200, { 'content-type': 'application/zip', 'content-length': bytes })
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
  })
  await new Promise<void>(done => source.listen(0, '127.0.0.1', done))
  const address = source.address()
  if (!address || typeof address === 'string') throw new Error('Unable to allocate release fixture')
  const root = join(directory, 'environment')
  const resources = { nodePath: process.execPath, nodeVersion: '24.21.0',
    postgresBin, postgresVersion: '18.6', webRoot: process.env.XUNJIE_PRODUCT_WEB_ROOT ?? fileURLToPath(new URL('../dist-runtime', import.meta.url)),
    windowsPrerequisitePath: fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)) }
  const runtime = openProductRuntime({ root, resources })
  const schoolRoot = join(directory, 'school')
  const school = openProductRuntime({ root: schoolRoot, resources })
  let schoolHost: Awaited<ReturnType<typeof createProductRuntimeHost>> | undefined
  let host: Awaited<ReturnType<typeof createProductRuntimeHost>> | undefined
  try {
    await runtime.install({ profile: 'local' })
    host = await createProductRuntimeHost({ root, createApplication: app => createProductLearningApplication({
      ...app, ocr: { root: join(directory, 'components'), url: 'http://127.0.0.1:' + address.port + '/component.zip' },
    }) })
    const endpoint = host.endpoint
    const goal = '识别扫描资料 ' + randomUUID().slice(0, 8)
    if (mode === 'download') {
      const activity = await page.request.post(endpoint + '/api/learning/activities', {
        headers: { 'x-xj-space': 'personal' }, data: { requestId: randomUUID(), goal, question: '', references: [] },
      })
      expect(activity.status()).toBe(200)
      const { activityId } = await activity.json()
      await page.goto(endpoint)
      await selectProductSpace(page, '个人空间')
      expect(requests).toBe(0)
      await page.locator('[data-activity-id="' + activityId + '"]').click()
    } else {
      await school.install({ profile: 'school', deployment: { formatVersion: 1, modules: ['space-course', 'learning-data'], dependencies: {} } })
      schoolHost = await createProductRuntimeHost({ root: schoolRoot, createApplication: app => createProductLearningApplication(app) })
      const schoolEndpoint = schoolHost.endpoint
      const post = async (base: string, route: string, data: unknown, headers: Record<string, string> = {}) => {
        const resp = await page.request.post(base + '/api/learning/' + route, { data, headers })
        expect(resp.status(), route).toBe(200)
        return resp.json()
      }
      const admin = { authorization: 'Bearer ' + await resolveCredential(schoolRoot, 'control') }
      const loginName = 'ocr-' + randomUUID(), password = randomUUID()
      const who = await post(schoolEndpoint, 'manage/members', { requestId: randomUUID(), loginName, password }, admin)
      await post(schoolEndpoint, 'login', { loginName, password })
      const schoolContext = await (await page.request.get(schoolEndpoint + '/api/learning/context')).json()
      expect(schoolContext.deviceOcr).toBeUndefined()
      const courseId = randomUUID(), releaseId = randomUUID(), connection = randomUUID()
      await post(schoolEndpoint, 'manage/course-import', { formatVersion: 1, requestId: randomUUID(), course: { courseId, name: '文字识别课程' },
        task: { taskId: randomUUID(), title: goal, summary: '' }, release: { releaseId, objectives: ['打开工作区'],
          requirements: '核对资料', materials: [], starterWorks: [], capabilities: [],
          helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } }, resources: [] }, admin)
      await post(schoolEndpoint, 'manage/course-access', { requestId: randomUUID(), courseId, principalId: who.principalId, active: true }, admin)
      const { activityId } = await post(schoolEndpoint, 'course-activities', { requestId: randomUUID(), releaseId }, { 'x-xj-space': 'school' })
      await post(endpoint, 'client/start', { requestId: connection, schoolEndpoint })
      await post(schoolEndpoint, 'connections/approve', { requestId: connection }, { 'x-xj-space': 'school' })
      await post(endpoint, 'client/complete', { requestId: connection })
      const space = 'school:' + connection
      const copies = await (await page.request.get(endpoint + '/api/learning/activities', { headers: { 'x-xj-space': space } })).json()
      expect(copies.some((copy: { activityId: string }) => copy.activityId === activityId)).toBe(true)
      await schoolHost.stop(); schoolHost = undefined
      expect(requests).toBe(0)
      await page.goto(endpoint + '/?' + new URLSearchParams({ space, course: courseId, activity: activityId }))
    }
    await expect(page.locator('#activity-title')).toHaveText(goal)
    const projectUrl = page.url()
    const second = await context.newPage()
    await second.goto(projectUrl)
    await expect(second.locator('#activity-title')).toHaveText(goal)
    if (mode === 'download') await expect.poll(() => requests).toBe(1)
    else await expect.poll(() => requests).toBeGreaterThanOrEqual(1)
    await second.goto(endpoint + '/?settings=models')
    await expect(second.getByRole('heading', { name: '扫描资料文字识别' })).toBeVisible()
    if (mode === 'download') {
      await expect(second.getByText('正在接收组件', { exact: true })).toBeVisible()
      releaseDownload()
    } else {
      await expect(second.getByText('等待联网准备 OCR', { exact: true })).toBeVisible()
      await second.getByLabel('选择 OCR 离线包').setInputFiles({ name: 'incorrect.zip', mimeType: 'application/zip', buffer: Buffer.from('invalid') })
      await expect(second.getByText('文件与当前版本不匹配，请重新选择组件包。')).toBeVisible()
      await second.getByLabel('选择 OCR 离线包').setInputFiles(file)
    }
    await expect(second.getByText('已就绪，可离线识别', { exact: true })).toBeVisible({ timeout: 120000 })
    if (mode === 'download') expect(requests).toBe(1)
    await page.reload()
    await expect(page.locator('#activity-title')).toHaveText(goal)
    await second.reload()
    await expect(second.getByText('已就绪，可离线识别', { exact: true })).toBeVisible()
    await second.close()
  } finally {
    releaseDownload()
    await host?.stop()
    await runtime.stop()
    if (mode === 'import') { await schoolHost?.stop(); await school.stop() }
    await new Promise<void>(done => { source.close(() => done()); source.closeAllConnections() })
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
