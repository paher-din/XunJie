import { resolvePostgresBin, resolvePostgresVersion } from './postgres'
import { test, expect } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openProductRuntime, createProductRuntimeHost, createProductLearningApplication, resolveCredential } from '@xunjie/product-runtime'
import { renderAuthoredComponent } from '@xunjie/ui/course-component'
import { controlledActionReceiver } from '../../server/tests/support/action-receiver.mjs'
import { useEmbeddedSchoolFixture, useReturningStudent } from './support/product-ui'

const postgresBin = resolvePostgresBin()
if (!postgresBin) {
  const message = '没有找到原生 PostgreSQL，教师组件库 E2E 无法在真实运行时上执行。设置 XUNJIE_PRODUCT_POSTGRES_BIN 或安装桌面端环境。'
  if (process.env.XUNJIE_E2E_REQUIRE === '1') throw new Error(message)
  console.warn(`[teacherComponentLibrary] ${message} 本次跳过，不算通过。`)
}
test.skip(!postgresBin, 'Requires the native PostgreSQL distribution')
test.use({ trace: 'off' })
test.beforeEach(async ({ page }) => useReturningStudent(page))

const receiver = controlledActionReceiver('teacher-component-library-e2e')
let root = '', endpoint = ''
let runtime: ReturnType<typeof openProductRuntime>
let host: Awaited<ReturnType<typeof createProductRuntimeHost>>

test.beforeAll(async () => {
  test.setTimeout(180_000)
  root = await mkdtemp(join(tmpdir(), 'xj-tcl-e2e-'))
  runtime = openProductRuntime({
    root,
    resources: {
      nodePath: process.execPath,
      nodeVersion: '24.21.0',
      postgresBin,
      postgresVersion: postgresBin ? resolvePostgresVersion(postgresBin) : '',
      webRoot: process.env.XUNJIE_PRODUCT_WEB_ROOT ?? fileURLToPath(new URL('../dist-runtime', import.meta.url)),
      windowsPrerequisitePath: fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)),
    },
  })
  await runtime.install({ profile: 'local' })
  host = await createProductRuntimeHost({
    root,
    createApplication: context => createProductLearningApplication(context, { receivers: [receiver] }),
  })
  endpoint = host.endpoint
})

test.afterAll(async () => {
  await host?.stop()
  await runtime?.stop()
  if (root) await rm(root, { recursive: true, force: true })
})

function buildImportableV4Bundle(title = '导入实验计数器 v4') {
  const html = renderAuthoredComponent({
    title,
    markup: '<main><h1 id="title">' + title + '</h1><p id="count">0</p><button id="inc" type="button">增加一次</button></main>',
    css: '',
    script: [
      'let state = { count: 0 };',
      'const out = document.getElementById("count");',
      'window.courseWork.onRestore(saved => {',
      '  state = saved && typeof saved.count === "number" ? saved : { count: 0 };',
      '  if (out) out.textContent = String(state.count);',
      '});',
      'document.getElementById("inc")?.addEventListener("click", () => {',
      '  state = { count: state.count + 1 };',
      '  if (out) out.textContent = String(state.count);',
      '  window.courseWork.save(state);',
      '});',
    ].join('\n'),
    work: {
      shape: {
        type: 'object',
        properties: {
          count: { type: 'number' },
          items: {
            type: 'array',
            maxItems: 20,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', maxLength: 64 },
                title: { type: 'string', maxLength: 120 },
              },
            },
          },
        },
      },
      initial: { count: 0, items: [] },
    },
  })
  const bytes = Buffer.from(html, 'utf8')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return {
    requestId: randomUUID(),
    manifest: {
      formatVersion: 4,
      componentId: randomUUID(),
      version: 1,
      hostApiVersion: 1,
      preparationProtocolVersion: 2,
      title,
      entry: {
        resourceId: randomUUID(),
        sha256,
        byteLength: bytes.byteLength,
        mediaType: 'text/html',
      },
      stateVersion: 1,
      stateShape: {
        type: 'object',
        properties: {
          count: { type: 'number' },
          items: {
            type: 'array',
            maxItems: 20,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', maxLength: 64 },
                title: { type: 'string', maxLength: 120 },
              },
            },
          },
        },
      },
      initialState: { count: 0, items: [] },
      requiredCapabilities: ['workspace.read', 'workspace.change'],
      meta: {
        summary: '用于 E2E 验证 v4 导入与跨课程复用的计数器组件。',
        tags: ['E2E导入', '计数器'],
      },
      semanticReferences: [{
        kind: 'state-objects',
        typeId: 'component-state-objects',
        version: 1,
        origin: 'state',
        listPath: 'items',
        idField: 'id',
        titleField: 'title',
        summaryFields: ['title'],
      }],
      agentInterface: {
        version: 1,
        stateViews: [{
          viewId: 'counter-view',
          description: '读取当前计数状态与记录条目',
          fields: [
            { path: 'count', meaning: '计数数值', maxChars: 32 },
            { path: 'items[].title', meaning: '条目标题', maxChars: 120 },
          ],
        }],
        agentGuidance: {
          summary: '供教师设计并复用的计数器组件。',
          nonClaims: ['演示状态仅记录交互计数。'],
        },
      },
      selfTest: {
        selfTestVersion: 1,
        kind: 'state-roundtrip',
        checks: [
          { checkId: 'ok', description: '接受合法数值', sampleState: { count: 2, items: [{ id: 'i1', title: '记录' }] }, expectValid: true },
          { checkId: 'bad', description: '拒绝非数字计数', sampleState: { count: 'invalid', items: [] }, expectValid: false },
        ],
      },
    },
    contentBase64: bytes.toString('base64'),
  }
}

test('teacher navigates to component library, blocks bad L1 import, imports valid v4, live-previews starter, and publishes immutable version', async ({ page }) => {
  test.setTimeout(180_000)
  const control = await resolveCredential(root, 'control')
  const manage = async (path: string, data: unknown) => {
    const response = await page.request.post(endpoint + '/api/learning/manage/' + path, {
      headers: { authorization: 'Bearer ' + control },
      data,
    })
    expect(response.status()).toBe(200)
    return response.json()
  }

  const courseId = randomUUID()
  await manage('course-import', {
    formatVersion: 1,
    requestId: randomUUID(),
    course: { courseId, name: '课程组件验收课' },
    task: { taskId: randomUUID(), title: '课前导学', summary: '验收课程基础任务' },
    release: {
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
      releaseId: randomUUID(),
      objectives: ['理解课程组件设计流程'],
      requirements: '完成课堂交互观察。',
      materials: [],
      starterWorks: [],
      capabilities: [],
    },
    resources: [],
  })

  const loginName = 'teacher-tcl-' + randomUUID()
  const password = randomUUID()
  const member = await manage('members', { requestId: randomUUID(), loginName, password })
  await manage('member-permissions', {
    requestId: randomUUID(),
    principalId: member.principalId,
    permission: 'course.manage',
    enabled: true,
  })
  await manage('course-access', {
    requestId: randomUUID(),
    courseId,
    principalId: member.principalId,
    active: true,
  })

  await manage('course-teaching-roster', {
    requestId: randomUUID(), courseId, teacherId: member.principalId, studentIds: [], active: true,
  })

  await useEmbeddedSchoolFixture(page, endpoint, loginName, password)
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.goto(endpoint + '/?teacher=overview')

  const libraryNav = page.getByRole('button', { name: '组件库', exact: true })
  await expect(libraryNav).toBeVisible()
  await libraryNav.click()

  await expect(page).toHaveURL(/\?teacher=components/)
  await expect(page.getByRole('heading', { name: '课程组件库', level: 1 })).toBeVisible()

  // 1. Open import menu -> import dialog: reject tampered L1 SHA-256, then publish valid v4 bundle
  await page.getByRole('button', { name: '导入', exact: true }).click()
  await page.getByRole('menuitem', { name: '导入组件包', exact: true }).click()
  const importDialog = page.getByRole('dialog')
  await expect(importDialog).toBeVisible()

  const validBundle = buildImportableV4Bundle('导入实验计数器 v4')
  const brokenBundle = {
    ...validBundle,
    manifest: {
      ...validBundle.manifest,
      entry: {
        ...validBundle.manifest.entry,
        sha256: '0'.repeat(64),
      },
    },
  }

  const jsonInput = importDialog.locator('#cd-import-json')
  await jsonInput.fill(JSON.stringify(brokenBundle))
  await importDialog.getByRole('button', { name: '预检', exact: true }).click()
  await expect(importDialog).toContainText('发现 1 项错误')
  await importDialog.getByRole('button', { name: '导入并发布', exact: true }).click()
  await expect(importDialog.getByRole('alert')).toContainText('校验未通过，无法直接发布')

  await jsonInput.fill(JSON.stringify(validBundle))
  await importDialog.getByRole('button', { name: '导入并发布', exact: true }).click()
  await Promise.race([
    importDialog.waitFor({ state: 'hidden', timeout: 60_000 }),
    importDialog.getByRole('alert').waitFor({ timeout: 60_000 }).then(async () => {
      throw new Error(await importDialog.locator('[role=alert],.cd-diag--error').allTextContents().then(messages => messages.join(' ')))
    }),
  ])

  await expect(page.getByLabel('组件名称', { exact: true })).toHaveValue('导入实验计数器 v4')
  await expect(page.locator('.cd-designer-left')).toContainText('v1')

  // 2. Return to library, start co-creation starter draft, interact with live ComponentView sandbox
  await page.getByRole('button', { name: '返回组件库', exact: true }).click()
  await expect(page.getByRole('heading', { name: '课程组件库', level: 1 })).toBeVisible()

  await page.getByRole('button', { name: '新建组件', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: '设计新组件' })).toBeVisible()
  const setup = page.getByRole('button', { name: '安装并启用' })
  await expect(setup).toBeVisible()
  await setup.click()
  await expect(page.locator('.cd-plugin-setup')).toHaveCount(0)
  await page.getByRole('button', { name: '使用观点卡示例' }).click()
  await expect(page.getByLabel('组件名称', { exact: true })).toHaveValue('新建课堂学习组件')
  await expect(page.locator('.cd-designer-left')).toContainText('草稿')
  await expect(page.locator('.cd-inspector')).toHaveCount(0)

  const designerBox = await page.locator('.cd-designer').boundingBox()
  expect(designerBox).not.toBeNull()
  expect(designerBox!.width).toBeGreaterThanOrEqual(960)
  expect(designerBox!.height).toBeGreaterThanOrEqual(760)

  const topbarBox = await page.locator('.cd-topbar').boundingBox()
  expect(topbarBox).not.toBeNull()
  expect(topbarBox!.height).toBeLessThanOrEqual(56)

  const titleBox = await page.getByLabel('组件名称', { exact: true }).boundingBox()
  const statusBadgeBox = await page.locator('.cd-designer-left .cd-badge').first().boundingBox()
  expect(titleBox).not.toBeNull()
  expect(statusBadgeBox).not.toBeNull()
  expect(statusBadgeBox!.x - (titleBox!.x + titleBox!.width)).toBeLessThanOrEqual(24)

  const workBox = await page.locator('.cd-work').boundingBox()
  const agentPanel = page.locator('#cd-agent-panel')
  await expect(agentPanel).toBeVisible()
  const agentBox = await agentPanel.boundingBox()
  expect(workBox).not.toBeNull()
  expect(agentBox).not.toBeNull()
  expect(agentBox!.x).toBeGreaterThanOrEqual(workBox!.x + workBox!.width - 1)

  const agentToggle = page.locator('button[aria-controls="cd-agent-panel"]')
  await expect(agentToggle).toHaveAttribute('aria-expanded', 'true')
  await agentToggle.click()
  await expect(agentToggle).toHaveAttribute('aria-expanded', 'false')
  await agentToggle.click()
  await expect(agentToggle).toHaveAttribute('aria-expanded', 'true')

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(agentToggle).toBeInViewport()
  expect((await agentPanel.boundingBox())!.height).toBeGreaterThan(200)
  await page.getByRole('tab', { name: '预览', exact: true }).click()
  await expect(page.locator('.cd-preview-frame iframe')).toBeInViewport()
  await page.setViewportSize({ width: 1280, height: 840 })
  await agentToggle.click()
  const titleInput = page.getByLabel('组件名称', { exact: true })
  await titleInput.fill('待保存的观点卡')
  await page.getByRole('button', { name: '返回组件库', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '继续编辑' }).click()
  await expect(titleInput).toHaveValue('待保存的观点卡')
  const surface = page.frameLocator('.cd-preview-frame iframe').frameLocator('[data-course-surface]')
  await expect(surface.locator('#material-preview')).toContainText('示例课堂材料')
  await expect(surface.locator('html')).toHaveAttribute('data-title-font', 'ready')
  await expect(surface.locator('#add-card')).toHaveCSS('border-radius', '8px')
  await expect(surface.locator('#add-card')).toHaveCSS('height', '32px')
  await expect(surface.locator('#board-title')).toHaveCSS('font-size', '17px')
  await surface.locator('#add-card').click()
  await expect(surface.locator('#card-list')).toContainText('观点 1')

  await surface.getByLabel('支持观点 1 的依据').fill('材料第二段')
  await expect(surface.getByLabel('支持观点 1 的依据')).toHaveValue('材料第二段')
  await titleInput.fill('新建课堂学习组件')
  // 3. Toggle Advanced Mode via overflow menu, inspect live state, exit back to clean teacher view, validate & publish v1
  await page.getByRole('button', { name: /更多操作/ }).click()
  await page.getByRole('menuitem', { name: '开启高级模式', exact: true }).click()
  await expect(page.getByRole('tab', { name: '高级调试', exact: true })).toBeVisible()
  await page.locator('.cd-tabpanel details summary', { hasText: '实时状态与引用事件' }).click()
  await expect(page.locator('.cd-inspector')).toContainText('观点 1')

  await page.getByRole('button', { name: /更多操作/ }).click()
  await page.getByRole('menuitem', { name: '退出高级模式', exact: true }).click()
  await expect(page.getByRole('tab', { name: '高级调试', exact: true })).toHaveCount(0)

  await page.getByRole('tab', { name: /设置/ }).click()
  const validation = page.waitForResponse(response => response.url().endsWith('/teacher-component-library')
    && response.request().postDataJSON()?.action === 'validate')
  await page.getByRole('button', { name: '重新检查', exact: true }).click()
  const checked = await (await validation).json()
  expect(checked.errors).toEqual([])
  await expect(page.getByRole('tabpanel', { name: /设置/ })).toContainText('已通过发布检查')

  await page.getByRole('button', { name: '发布', exact: true }).click()
  const confirmDialog = page.getByRole('dialog')
  await expect(confirmDialog).toBeVisible()
  const firstPublication = page.waitForResponse(response => response.url().endsWith('/teacher-component-library')
    && response.request().postDataJSON()?.action === 'publishVersion')
  await confirmDialog.getByRole('button', { name: '确认发布', exact: true }).click()
  await expect(confirmDialog).toHaveCount(0, { timeout: 45_000 })

  await expect(page.locator('.cd-designer-left')).toContainText('v1')
  await expect(page.getByRole('button', { name: '新建修改版', exact: true })).toBeVisible()
  const published = await firstPublication
  const v1 = (await published.json()).item.versions[0]
  const scopeHeaders = Object.fromEntries(Object.entries(published.request().headers()).filter(([key]) => key.startsWith('x-xj-')))
  const taskCommand = async (command: object) => {
    const response = await page.request.post(endpoint + '/api/learning/teacher-task-design', {
      headers: scopeHeaders, data: { courseId, command },
    })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const draft = await taskCommand({ action: 'create', requestId: randomUUID(), fields: {
    title: '史料辨析', summary: '读材料并记录依据。', requirements: '提交一张观点卡。', objectives: [], checklist: [],
    publicMaterials: [], assessment: '', helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    activityTools: [{ key: 'cards', title: '史料观点卡', placement: 'step', sourceKind: 'library',
      componentId: v1.componentId, version: 1, sha256: v1.entrySha256, formatVersion: v1.formatVersion }],
  } })
  const preview = await taskCommand({ action: 'preview', requestId: randomUUID(), draftId: draft.draftId, revision: draft.revision, scope: 'course' })
  expect(preview.blocking).toEqual([])
  const previous = await taskCommand({ action: 'confirm', requestId: preview.requestId, previewId: preview.previewId })

  // 4. Reload browser on ?teacher=components to verify PostgreSQL persistence
  await page.reload()
  await expect(page.getByRole('heading', { name: '课程组件库', level: 1 })).toBeVisible()
  await expect(page.locator('.cd-grid')).toContainText('导入实验计数器 v4')
  await expect(page.locator('.cd-grid')).toContainText('新建课堂学习组件')

  // 5. Phase 2: Open published starter component via whole-card hit button, upgrade to C2 with mark.js, and verify Agent Dry-Run + Sync dialog
  await page.getByRole('button', { name: '打开组件：新建课堂学习组件', exact: true }).click()
  await expect(page.getByLabel('组件名称', { exact: true })).toHaveValue('新建课堂学习组件')

  await page.getByRole('button', { name: '新建修改版', exact: true }).click()
  await expect(page.locator('.cd-designer-left')).toContainText('草稿')

  await page.getByRole('tab', { name: /设置/ }).click()
  const markToggle = page.locator('.cd-dep-card input[type="checkbox"]').first()
  await expect(markToggle).toBeVisible()
  await markToggle.check()

  await page.getByRole('button', { name: '重新检查', exact: true }).click()
  await expect(page.getByRole('tabpanel', { name: /设置/ })).toContainText('已通过发布检查', { timeout: 45_000 })

  await page.getByRole('button', { name: '发布', exact: true }).click()
  const publishC2Dialog = page.getByRole('dialog')
  await expect(publishC2Dialog).toBeVisible()
  await publishC2Dialog.getByRole('button', { name: '确认发布', exact: true }).click()
  await expect(publishC2Dialog).toHaveCount(0, { timeout: 45_000 })
  await expect(page.locator('.cd-designer-left')).toContainText('v2')

  await page.getByRole('button', { name: /更多操作/ }).click()
  await page.getByRole('menuitem', { name: '开启高级模式', exact: true }).click()
  await expect(page.locator('.cd-designer-left')).toContainText('C2')

  await page.getByRole('tab', { name: '高级调试', exact: true }).click()
  await page.locator('#cd-dryrun-state').fill('{"cards":[{"id":"1","title":"一手史料论点","note":"符合史料时间线"}]}')
  await page.getByRole('button', { name: '运行试跑', exact: true }).click()
  await expect(page.locator('.cd-trace-section')).toContainText('一手史料论点', { timeout: 20_000 })

  // Phase 3: Expand cross-machine preparation diagnostics in Advanced Debug tab and verify real runtime roundtrip
  const diagDetails = page.locator('.cd-tabpanel details').filter({ hasText: '跨机准备与执行诊断（C2–C4）' })
  const diagSummary = diagDetails.locator('summary')
  await expect(diagSummary).toBeVisible()
  const diagResponsePromise = page.waitForResponse(
    response => response.url().endsWith('/teacher-component-library')
      && response.request().postDataJSON()?.action === 'readPreparationDiagnostics',
  )
  await diagSummary.click()
  const diagPayload = await (await diagResponsePromise).json()
  expect(diagPayload.capabilityLevel).toBe('C2')
  expect(diagPayload.version).toBe(2)
  expect(diagPayload.totalReports).toBe(0)
  expect(diagPayload.advisoryNote).toContain('不构成任何新设备的就绪凭据')

  await expect(diagDetails).toContainText('C2 · none')
  await expect(diagDetails).toContainText('课堂实测 0')
  await expect(diagDetails).toContainText('预览探测 0')
  await expect(diagDetails).toContainText('不构成任何新设备的就绪凭据')

  const refreshDiagPromise = page.waitForResponse(
    response => response.url().endsWith('/teacher-component-library')
      && response.request().postDataJSON()?.action === 'readPreparationDiagnostics',
  )
  await diagDetails.getByRole('button', { name: '刷新跨机诊断', exact: true }).click()
  expect((await refreshDiagPromise).status()).toBe(200)

  await page.getByRole('button', { name: '查看任务更新', exact: true }).click()
  const syncDialog = page.getByRole('dialog')
  await expect(syncDialog).toContainText('任务组件更新')
  await syncDialog.getByRole('button', { name: '前往任务', exact: true }).click()
  const adopt = page.getByRole('button', { name: '采用 v2', exact: true })
  await expect(adopt).toBeVisible()
  const currentTask = () => taskCommand({ action: 'releaseDesign', taskId: previous.taskId })
  await page.getByRole('button', { name: '暂不更新', exact: true }).click()
  await expect(adopt).toHaveCount(0)
  expect(await currentTask()).toMatchObject({ currentReleaseId: previous.releaseId, draft: null })
  await page.getByRole('button', { name: '史料观点卡的更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '查看 v2 更新', exact: true }).click()
  expect(await currentTask()).toMatchObject({ currentReleaseId: previous.releaseId, draft: null })
  await adopt.click()
  expect(await currentTask()).toMatchObject({ currentReleaseId: previous.releaseId, draft: null })
  await page.getByRole('button', { name: '更新', exact: true }).click()
  await page.getByRole('button', { name: '预览发布', exact: true }).click()
  await expect(page.getByRole('button', { name: '确认发布', exact: true })).toBeEnabled()
  expect((await currentTask()).currentReleaseId).toBe(previous.releaseId)
  const confirmation = page.waitForResponse(response => response.url().endsWith('/teacher-task-design')
    && response.request().postDataJSON()?.command?.action === 'confirm')
  await page.getByRole('button', { name: '确认发布', exact: true }).click()
  const receipt = await (await confirmation).json()
  expect(receipt).toMatchObject({ taskId: previous.taskId })
  expect(receipt.releaseId).not.toBe(previous.releaseId)
  expect((await currentTask()).selected.fields.activityTools[0].version).toBe(2)
  const original = await taskCommand({ action: 'releaseDesign', taskId: previous.taskId, releaseId: previous.releaseId })
  expect(original.selected.fields.activityTools[0].version).toBe(1)

  // 6. Phase 2: Extract WP09 teaching artifact via JSON paste in ComponentExtractDialog
  await libraryNav.click()
  await page.getByRole('button', { name: '导入', exact: true }).click()
  await page.getByRole('menuitem', { name: '从课堂产物提取', exact: true }).click()
  const extractDialog = page.getByRole('dialog')
  await expect(extractDialog).toContainText('从课堂产物提取组件')
  await extractDialog.getByRole('button', { name: '粘贴 JSON', exact: true }).click()
  await extractDialog.locator('#cd-extract-json').fill(JSON.stringify({
    formatVersion: 1,
    title: '课堂讨论摘要卡',
    display: 'card',
    html: '<section data-root><h2>讨论摘要</h2></section>',
    css: '[data-root]{font-size:15px;}',
    javascript: 'window.xunjie.read().catch(() => {});',
    hostApiVersion: 1,
    stateVersion: 1,
    stateShape: {
      type: 'object',
      properties: {
        notes: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', maxLength: 40 },
              quote: { type: 'string', maxLength: 200 },
            },
          },
        },
      },
    },
    initialState: { notes: [] },
    semanticFields: [{ key: 'notes', meaning: '课堂笔记列表' }],
    semanticObjects: [],
    requiredCapabilities: ['workspace.read', 'workspace.change', 'student.respond', 'materials.read'],
  }))
  await extractDialog.getByRole('button', { name: '提取为组件草稿', exact: true }).click()
  await expect(extractDialog).toHaveCount(0, { timeout: 30_000 })
  await expect(page.getByLabel('组件名称', { exact: true })).toHaveValue('课堂讨论摘要卡')
  await expect(page.locator('.cd-designer-left')).toContainText('草稿')
  await page.getByRole('button', { name: /更多操作/ }).click()
  await page.getByRole('menuitem', { name: '删除组件', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click()
  await expect(page.getByLabel('组件名称', { exact: true })).toHaveValue('课堂讨论摘要卡')
  await page.getByRole('button', { name: /更多操作/ }).click()
  await page.getByRole('menuitem', { name: '删除组件', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '删除组件' }).click()
  await expect(page.getByRole('heading', { name: '课程组件库' })).toBeVisible()
  await expect(page.getByRole('button', { name: '打开组件：课堂讨论摘要卡' })).toHaveCount(0)
  await page.getByRole('button', { name: '新建课堂学习组件的更多操作' }).click()
  await page.getByRole('menuitem', { name: '删除组件', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '删除组件' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: '打开组件：导入实验计数器 v4' })).toBeVisible()
  await expect(page.getByRole('button', { name: '打开组件：新建课堂学习组件' })).toHaveCount(0)
  expect((await currentTask()).selected.fields.activityTools[0].version).toBe(2)
})
