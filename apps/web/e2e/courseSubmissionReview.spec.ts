import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openProductRuntime, resolveCredential } from '@xunjie/product-runtime'
import { evidenceDirectory, evidencePath } from './evidence'
import { courseTaskCard, createWorkFile, openCourseTasks, selectProductSpace } from './support/product-ui'

const postgresBin = process.env.XUNJIE_PRODUCT_POSTGRES_BIN
test.skip(!postgresBin, 'Requires native PostgreSQL 18.6')
test.use({ trace: 'off', actionTimeout: 15_000 })
test.setTimeout(240_000)

const course = '数据分析实践'
const legacySummary = '先把原始观测值记在表格里，再开始课后练习。'
const legacyObjective = '了解观测记录格式'
const task = '解释一组三次观测'
const summary = '阅读观测记录，计算平均值，并说明你的计算方法。'
const requirements = '提交一份纯文本报告，写出加法、除法和最终单位。'
const checklist = ['抄录三个观测值', '计算平均值并解释单位']
const material = '观测记录.txt'
const materialText = '三次观测分别用了 12、18、30 分钟。'
const filename = '平均值报告.txt'
const work = '12 + 18 + 30 = 60，60 / 3 = 20。三次观测平均耗时 20 分钟。'
const feedback = '计算和单位正确，三次观测的平均耗时为 20 分钟。'

const runtimes: { root: string; runtime: ReturnType<typeof openProductRuntime> }[] = []
let teacherUrl: string, studentUrl: string

async function startRuntime(profile: 'school' | 'local') {
  const root = await mkdtemp(join(tmpdir(), 'xj-course-review-'))
  const runtime = openProductRuntime({ root, resources: {
    nodePath: process.execPath, nodeVersion: '24.21.0', postgresBin, postgresVersion: '18.6',
    webRoot: resolve('dist-runtime'), windowsPrerequisitePath: resolve('../../scripts/windows-prereq-prepare.ps1'),
  } })
  runtimes.push({ root, runtime })
  await runtime.install({ profile, deployment: { formatVersion: 1, dependencies: {},
    modules: profile === 'school' ? ['space-course', 'learning-data']
      : ['space-course', 'learning-data', 'teaching-agent', 'model-connection', 'tool-execution'] } })
  const state = await runtime.start()
  expect(state.endpoint).toBeTruthy()
  return { root, endpoint: state.endpoint! }
}

async function post(endpoint: string, route: string, data: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(endpoint + '/api/learning/' + route, { method: 'POST',
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data) })
  expect(response.status, route).toBe(200)
  return response
}

test.beforeAll(async () => {
  // Only the pre-existing class, its roster and account pairing are provisioned. The tested task starts in the teacher UI.
  const school = await startRuntime('school')
  const admin = { authorization: 'Bearer ' + await resolveCredential(school.root, 'control') }
  const courseId = randomUUID()
  await post(school.endpoint, 'manage/course-import', { formatVersion: 1, requestId: randomUUID(),
    course: { courseId, name: course }, task: { taskId: randomUUID(), title: '开课说明', summary: legacySummary },
    release: { releaseId: randomUUID(), objectives: [legacyObjective], requirements: '阅读开课说明。', materials: [],
      starterWorks: [], capabilities: [], helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } },
    resources: [] }, admin)
  async function bindMember(loginName: string) {
    const password = randomUUID()
    const member = await (await post(school.endpoint, 'manage/members', { requestId: randomUUID(), loginName, password }, admin)).json()
    const cookie = (await post(school.endpoint, 'login', { loginName, password })).headers.get('set-cookie')!.split(';')[0]!
    const device = await startRuntime('local')
    const requestId = randomUUID()
    await post(device.endpoint, 'client/start', { requestId, schoolEndpoint: school.endpoint })
    await post(school.endpoint, 'connections/approve', { requestId }, { cookie })
    await post(device.endpoint, 'client/complete', { requestId })
    return { endpoint: device.endpoint, principalId: member.principalId }
  }
  const teacher = await bindMember('practice-teacher')
  const student = await bindMember('practice-student')
  await post(school.endpoint, 'manage/member-permissions', { requestId: randomUUID(), principalId: teacher.principalId,
    permission: 'course.manage', enabled: true }, admin)
  await post(school.endpoint, 'manage/course-access', { requestId: randomUUID(), courseId, principalId: student.principalId, active: true }, admin)
  await post(school.endpoint, 'manage/course-teaching-roster', { requestId: randomUUID(), courseId,
    teacherId: teacher.principalId, studentIds: [student.principalId], active: true }, admin)
  teacherUrl = teacher.endpoint
  studentUrl = student.endpoint
})

test.afterAll(async () => {
  for (const { root, runtime } of runtimes.reverse()) {
    await runtime.stop()
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
})

async function capture(page: Page, name: string) {
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath(name + '.png'), animations: 'disabled' })
}

test('教师发布的作业在学生端保持原内容，正式提交后教师可读取原件并反馈', async ({ page: teacher, browser }) => {
  const studentContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const student = await studentContext.newPage()
  const faults: string[] = []
  for (const page of [teacher, student]) {
    page.on('pageerror', error => faults.push(error.message))
    page.on('response', response => {
      if (response.status() >= 500) faults.push(response.status() + ' ' + new URL(response.url()).pathname)
    })
  }
  await teacher.setViewportSize({ width: 1440, height: 900 })
  try {
    await test.step('教师从任务设计发布给指定学生', async () => {
      await teacher.goto(teacherUrl)
      await teacher.getByRole('button', { name: '工作台', exact: true }).click()
      await teacher.getByRole('button', { name: new RegExp(course) }).click()
      await teacher.getByRole('tab', { name: '任务设计' }).click()
      await teacher.getByRole('button', { name: '新建任务', exact: true }).first().click()
      await teacher.getByLabel(/^任务标题/).fill(task)
      await teacher.getByLabel(/^任务内容/).fill(summary)
      await teacher.getByLabel(/^任务要求/).fill(requirements)
      const items = teacher.getByRole('textbox', { name: /^清单项 / })
      for (const [index, text] of checklist.entries()) {
        if (await items.count() <= index) await teacher.getByRole('button', { name: '添加清单项' }).click()
        await items.nth(index).fill(text)
      }
      await teacher.getByRole('button', { name: '添加学习材料' }).click()
      const add = teacher.getByRole('dialog', { name: '添加学习材料' })
      await add.locator('input[type=file]').setInputFiles({ name: material, mimeType: 'text/plain', buffer: Buffer.from(materialText) })
      await add.getByRole('button', { name: '全部添加' }).click()
      await expect(add).toHaveCount(0)
      await teacher.getByRole('button', { name: '发布任务', exact: true }).click()
      const publish = teacher.getByRole('dialog')
      await publish.getByRole('radio', { name: /指定学生/ }).check()
      await publish.getByRole('checkbox', { name: 'practice-student' }).check()
      const deadline = new Date()
      deadline.setDate(deadline.getDate() + 7)
      const day = [deadline.getFullYear(), String(deadline.getMonth() + 1).padStart(2, '0'), String(deadline.getDate()).padStart(2, '0')].join('-')
      await publish.locator('input[type=datetime-local]').fill(day + 'T18:30')
      await publish.getByRole('button', { name: '预览发布' }).click()
      const preview = publish.getByRole('region', { name: '发布预览' })
      for (const text of [task, summary, requirements, ...checklist, material, '指定学生', '18:30']) await expect(preview).toContainText(text)
      await publish.getByRole('button', { name: '确认发布' }).scrollIntoViewIfNeeded()
      await capture(teacher, 'teacher-publication')
      await publish.getByRole('button', { name: '确认发布' }).click()
      await expect(teacher.getByRole('button', { name: '打开任务：' + task })).toBeVisible()
      await teacher.getByRole('tab', { name: '作业审阅' }).click()
      await expect(teacher.getByRole('heading', { name: '还没有学生提交' })).toBeVisible()
    })

    await test.step('学生核对介绍和材料原文，完成清单并写作业', async () => {
      await student.goto(studentUrl)
      await selectProductSpace(student, '学校空间')
      await openCourseTasks(student, course)
      await courseTaskCard(student, task).click()
      const intro = student.getByRole('dialog')
      for (const text of [course, task, summary, requirements, material, '18:30']) await expect(intro).toContainText(text)
      await expect(intro.locator('.course-content-section > h3')).toHaveText(['任务内容', '任务要求', '学习清单', '学习材料'])
      await expect(intro.locator('.course-points li')).toHaveText(checklist)
      await capture(student, 'student-introduction')
      await student.setViewportSize({ width: 1280, height: 720 })
      await expect(intro.getByRole('button', { name: '开始任务' })).toBeInViewport()
      await expect.poll(() => student.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
      await capture(student, 'student-introduction-1280')
      await student.setViewportSize({ width: 1440, height: 900 })
      await intro.getByRole('button', { name: material, exact: true }).click()
      const reader = student.getByRole('dialog').filter({ hasText: materialText })
      await expect(reader).toBeVisible()
      await student.keyboard.press('Escape')
      await intro.getByRole('button', { name: '开始任务' }).click()
      const details = student.getByRole('complementary', { name: '目标与要求' })
      for (const text of [summary, requirements]) await expect(details).toContainText(text)
      for (const text of checklist) {
        const item = details.getByRole('checkbox', { name: text })
        await item.check()
        await expect(item).toBeChecked()
      }
      await student.getByRole('tab', { name: '作品', exact: true }).click()
      await capture(student, 'student-workspace')
      await createWorkFile(student, filename)
      await student.locator('.monaco-editor textarea').focus()
      await student.keyboard.insertText(work)
      await expect(student.locator('.monaco-editor .view-lines')).toContainText('20 分钟')
    })

    await test.step('学生明确提交并从学校回读固定作品', async () => {
      await student.getByRole('button', { name: '提交作品', exact: true }).click()
      const dialog = student.getByRole('dialog', { name: '提交作品', exact: true })
      await expect(dialog).toContainText(filename)
      await capture(student, 'student-submit')
      const confirm = dialog.getByRole('button', { name: '确认提交' })
      for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
        await student.setViewportSize(size)
        await expect(dialog).toBeInViewport()
        await expect(confirm).toBeInViewport()
      }
      await student.setViewportSize({ width: 1440, height: 900 })
      await confirm.click()
      await expect(dialog.getByRole('region', { name: '我的提交记录' })).toContainText('学校已接收')
      await dialog.getByRole('button', { name: '查看提交内容' }).click()
      const fixed = dialog.getByRole('region', { name: '已提交作品（只读）' })
      await fixed.getByText(filename, { exact: true }).click()
      await expect(fixed.locator('pre')).toHaveText(work)
      await capture(student, 'student-receipt')
    })

    await test.step('教师留在审阅页也能接收新作业，从首页待审阅进入可核对原件', async () => {
      await expect(teacher.getByRole('button', { name: '打开附件 ' + filename })).toBeVisible({ timeout: 12_000 })
      await teacher.getByRole('tab', { name: '任务设计' }).click()
      await teacher.getByRole('tab', { name: '作业审阅' }).click()
      await expect(teacher.getByRole('button', { name: '打开附件 ' + filename }),
        '学生已有学校回执，教师重新进入作业审阅页签应能看见新提交').toBeVisible({ timeout: 5_000 })
      await teacher.getByRole('button', { name: '教学概览' }).click()
      const inbox = teacher.getByRole('button', { name: new RegExp('待审阅.*' + task) })
      await expect(inbox).toBeVisible()
      await inbox.click()
      const panel = teacher.getByRole('tabpanel', { name: /作业审阅/ })
      await expect(panel).toContainText('practice-student')
      await expect(panel).toContainText('第 1 次提交')
      await panel.getByRole('button', { name: '打开附件 ' + filename }).click()
      await expect(teacher.getByRole('dialog')).toContainText(work)
      await teacher.keyboard.press('Escape')
      await expect(panel.getByRole('button', { name: '打开附件 ' + filename })).toBeFocused()
      await capture(teacher, 'teacher-review')
      await teacher.setViewportSize({ width: 1280, height: 720 })
      await expect.poll(() => teacher.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
      await capture(teacher, 'teacher-review-1280')
      expect(faults).toEqual([])
    })

    await test.step('教师发送评语并完成审阅，学生在提交记录和收件箱均可读回', async () => {
      const review = teacher.getByRole('textbox', { name: '教师反馈' })
      await expect(review, '正式作业审阅页应能填写并提交反馈').toBeVisible()
      await review.fill(feedback)
      await teacher.getByRole('button', { name: '发送反馈' }).click()
      const record = student.getByRole('region', { name: '我的提交记录' }).getByRole('region', { name: '教师反馈' })
      await expect(record).toContainText(feedback, { timeout: 15_000 })
      await teacher.getByRole('combobox', { name: '按状态筛选' }).click()
      await teacher.getByRole('option', { name: /^已反馈/ }).click()
      await expect(review).toHaveValue(feedback)
      await teacher.getByRole('button', { name: '完成审阅' }).click()
      await expect(record).toContainText('已完成审阅', { timeout: 15_000 })
      await capture(student, 'student-feedback')
      await teacher.getByRole('combobox', { name: '按状态筛选' }).click()
      await teacher.getByRole('option', { name: /^已完成/ }).click()
      await expect(review).toHaveValue(feedback)
      await capture(teacher, 'teacher-reviewed')
      await teacher.getByRole('button', { name: '教学概览' }).click()
      await expect(teacher.getByRole('heading', { name: '待处理' })).toBeVisible()
      await expect(teacher.getByRole('button', { name: new RegExp('待审阅.*' + task) })).toHaveCount(0)
      await teacher.reload()
      await teacher.getByRole('button', { name: '工作台', exact: true }).click()
      await teacher.getByRole('button', { name: new RegExp(course) }).click()
      await teacher.getByRole('tab', { name: '作业审阅' }).click()
      await teacher.getByRole('combobox', { name: '按状态筛选' }).click()
      await teacher.getByRole('option', { name: /^已完成/ }).click()
      await expect(review).toHaveValue(feedback)
      await student.getByRole('button', { name: '返回作品' }).click()
      await student.getByRole('button', { name: '返回活动列表' }).click()
      await expect(student.locator('.product-home-date')).toBeVisible()
      await expect(student.getByRole('button', { name: /^学校通知/ })).toHaveCount(0)
      await student.getByRole('button', { name: /^收件箱/ }).first().click()
      const inboxRail = student.getByRole('complementary', { name: '收件箱清单' })
      const noticeRow = inboxRail.getByRole('button', { name: new RegExp(task + '.*教师反馈') })
      await noticeRow.click({ timeout: 45_000 })
      const notification = student.getByRole('region', { name: '收件箱详情' }).getByRole('region', { name: '教师反馈' })
      await expect(notification).toContainText(feedback)
      await expect(notification).toContainText('已完成审阅')
      await capture(student, 'student-feedback-notice')
      await student.reload()
      await expect(noticeRow).toBeVisible({ timeout: 45_000 })
      await noticeRow.click()
      await expect(notification).toContainText(feedback)
      expect(faults).toEqual([])
    })
  } finally { await studentContext.close() }
})

test('已有课程的介绍也保留教师端读取的任务内容与条目', async ({ page: teacher, browser }) => {
  await teacher.goto(teacherUrl)
  await teacher.getByRole('button', { name: '工作台', exact: true }).click()
  await teacher.getByRole('button', { name: new RegExp(course) }).click()
  await teacher.getByRole('tab', { name: '任务设计' }).click()
  await teacher.getByRole('button', { name: '打开任务：开课说明' }).click()
  await expect(teacher.getByLabel(/^任务内容/)).toHaveValue(legacySummary)
  await expect(teacher.getByRole('textbox', { name: /^清单项 / })).toHaveValue(legacyObjective)
  const student = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  try {
    await student.goto(studentUrl)
    await selectProductSpace(student, '学校空间')
    await openCourseTasks(student, course)
    await courseTaskCard(student, '开课说明').click()
    const intro = student.getByRole('dialog')
    await expect(intro).toContainText('阅读开课说明。')
    await expect(intro).toContainText(legacyObjective)
    await capture(student, 'legacy-student-introduction')
    await expect(intro.locator('.course-content-section > h3')).toHaveText(['任务内容', '任务要求', '学习清单', '学习材料'])
    await expect(intro, '领取前应展示教师端可读的原任务内容').toContainText(legacySummary)
    await intro.getByRole('button', { name: '开始任务' }).click()
    const details = student.getByRole('complementary', { name: '目标与要求' })
    await expect(details.getByRole('heading', { level: 3 })).toHaveText(['任务内容', '任务要求', '学习清单'])
    await expect(details.getByRole('checkbox', { name: legacyObjective })).toBeVisible()
    await expect(details, '领取后也应能读到旧版本的任务内容').toContainText(legacySummary)
    await student.reload()
    await expect(details).toContainText(legacySummary)
  } finally { await student.close() }
})
