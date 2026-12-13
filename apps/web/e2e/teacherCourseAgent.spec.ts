import { expect, test, type Page } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { strToU8, zipSync } from 'fflate'
import { openProductRuntime, resolveCredential } from '@xunjie/product-runtime'
import { stripPromptTokens } from '@xunjie/ui/chat/prompt-tokens'
import { evidenceDirectory, evidencePath } from './evidence'

const postgresBin = process.env.XUNJIE_PRODUCT_POSTGRES_BIN
test.skip(!postgresBin, 'Requires native PostgreSQL 18.6')
test.use({ trace: 'off' })
test.setTimeout(150_000)
const id = randomUUID
const firstCourse = id(), secondCourse = id(), forbiddenCourse = id()
const taskId = id(), releaseId = id(), materialId = id()
const providerCalls: string[][] = []
const discoveryRequests: { tools: string[]; messages: string }[] = []
const toolInvocations = new Set<string>()
let taskDesignContinuation: 'create' | 'update' | undefined
let taskDesignTarget: { draftId: string; revision: number } | undefined
let reviewFixture: { draftId: string; revision: number; checklistIds: string[]; stage?: 'initial' | 'feedback' }
let readingTools = false
let discoveryInProgress = false
let prefillInProgress = false
let taskDesignTurnInvocations = new Set<string>()
let prefillAttachmentId: string | undefined
const roots: { root: string; runtime: ReturnType<typeof openProductRuntime> }[] = []
// beforeAll 建立的共享运行环境要活到文件结束，只清理各用例自己新建的那些。
let sharedRoots = 0
let provider: Server, device: string, school: string
let teacherHeaders: Record<string, string>, modelConfig: Record<string, unknown>, schoolAdmin: Record<string, string>
const personalHeaders = { 'x-xj-space': 'personal' }
const sharedProviderId = id()
let sharedProviderInput: Record<string, unknown>
let teacherIdentity: { spaceId: string; principalId: string; environmentId: string }
let teacherLogin: { loginName: string; password: string }
let schoolRoot = ''
// 每个用例自己的教师账号：会话、模型选择、权限都挂在账号上，用例之间不再互相污染。
const teacherGrants: { spaceId: string; principalId: string; courseId: string }[] = []
const teacherBudget = { maxSteps: 12, maxToolCalls: 12, maxInputTokens: 96000, maxOutputTokens: 8000, maxCallMs: 25000, hardDeadlineMs: 60000 }
let skill: { skillId: string; version: number }

async function api(endpoint: string, route: string, body?: unknown, headers: Record<string, string> = {}, status = 200) {
  const response = await fetch(endpoint + '/api/learning/' + route, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const value = await response.json()
  expect(response.status, route + ' ' + (value?.error ?? '')).toBe(status)
  return { body: value, cookie: response.headers.get('set-cookie')?.split(';')[0] }
}

async function writeTeacherGrants() {
  await writeFile(join(schoolRoot, 'teacher-chat.json'), JSON.stringify({ grants: teacherGrants, budget: teacherBudget }), { mode: 0o600 })
}

/** 把本机运行时接到当前 teacherLogin 的老师上。同一台设备一次只绑一个学校身份。 */
async function bindTeacher() {
  const bound = (await api(device, 'context')).body.account?.key as string | undefined
  if (bound?.startsWith('school:')) {
    await api(device, 'connections/revoke', { connectionId: bound.slice('school:'.length) }, { 'x-xj-space': bound })
  }
  const cookie = (await api(school, 'login', { loginName: teacherLogin.loginName, password: teacherLogin.password })).cookie!
  const pending = (await api(device, 'client/start', { requestId: id(), schoolEndpoint: school })).body
  await api(school, 'connections/approve', { requestId: pending.requestId }, { cookie })
  await api(device, 'client/complete', { requestId: pending.requestId })
  const context = (await api(device, 'context')).body
  teacherHeaders = { 'x-xj-space': context.account.key, 'x-xj-namespace': context.clientNamespace, 'x-xj-teacher-agent': '1',
    'x-xj-expected-subject': [teacherIdentity.environmentId, teacherIdentity.spaceId, teacherIdentity.principalId].join('.') }
}

test.beforeEach(async () => {
  teacherLogin = { loginName: 'teacher-chat-' + id().slice(0, 8), password: id() }
  teacherIdentity = (await api(school, 'manage/members', { requestId: id(), ...teacherLogin }, schoolAdmin)).body
  await api(school, 'manage/member-permissions', { requestId: id(), principalId: teacherIdentity.principalId,
    permission: 'course.manage', enabled: true }, schoolAdmin)
  for (const courseId of [firstCourse, secondCourse]) {
    await api(school, 'manage/course-teaching-roster', { requestId: id(), courseId,
      teacherId: teacherIdentity.principalId, studentIds: [], active: true }, schoolAdmin)
    if (!teacherGrants.some(grant => grant.principalId === teacherIdentity.principalId && grant.courseId === courseId)) {
      teacherGrants.push({ spaceId: teacherIdentity.spaceId, principalId: teacherIdentity.principalId, courseId })
    }
  }
  await writeTeacherGrants()
  await bindTeacher()
  const imported = (await api(device, 'skills/import', { requestId: id(), source: 'local:project-lesson', packageVersion: '1', files: [
    { path: 'SKILL.md', encoding: 'utf8', content: '---\nname: 项目式备课\ndescription: 用证据准备课程\n---\n阅读 references/lesson.md。' },
    { path: 'references/lesson.md', encoding: 'utf8', content: '先列出目标、实践和评价证据。' },
  ] }, teacherHeaders)).body
  skill = { skillId: imported.skillId, version: imported.version }
})

/** 共享的本机运行时由全文件共用；解绑学校的用例结束前要把教师重新接回来。 */
async function reconnectTeacher() {
  await bindTeacher()
}

/** 全文件共用一个教师账号：每个用例开始前把基线摆回原样，别让上一个用例改过的状态带进来。 */
async function resetTeacherBaseline() {
  await api(school, 'manage/member-permissions', { requestId: id(), principalId: teacherIdentity.principalId,
    permission: 'course.manage', enabled: true }, schoolAdmin)
  const account = (await api(device, 'context')).body.account?.key as string | undefined
  if (account !== 'school:' + teacherIdentity.spaceId) await reconnectTeacher()
  const selection = (await api(device, 'models/teacher-selection', undefined, teacherHeaders)).body
  if (selection.selected) return
  await api(device, 'models/teacher-selection', { requestId: id(), expectedVersion: selection.version,
    source: { kind: 'personal', owner: 'self', connectionId: modelConfig.connectionId } }, teacherHeaders).catch(() => {})
}

test.beforeEach(async () => { await resetTeacherBaseline() })

async function startRuntime(profile: 'local' | 'school') {
  const root = await mkdtemp(join(tmpdir(), 'xj-teacher-course-agent-'))
  const runtime = openProductRuntime({ root, resources: { nodePath: process.execPath, nodeVersion: '24.21.0',
    postgresBin, postgresVersion: '18.6', webRoot: resolve('dist-runtime'),
    windowsPrerequisitePath: resolve('../../scripts/windows-prereq-prepare.ps1') } })
  try {
    await runtime.install({ profile, ...(profile === 'school' ? {
      deployment: { formatVersion: 1, modules: ['space-course', 'learning-data'], dependencies: {} },
    } : {}) })
  } catch (error) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
    throw error
  }
  roots.push({ root, runtime })
  try {
    return { root, endpoint: (await runtime.start()).endpoint! }
  } catch (error) {
    const dir = evidenceDirectory()
    if (dir) {
      const log = await readFile(join(root, 'logs/runtime.log'))
        .catch(() => undefined)
      if (log) {
        await mkdir(dir, { recursive: true })
        await writeFile(evidencePath(`teacher-course-${profile}-startup.log`), log)
      }
    }
    throw error
  }
}

test.beforeAll(async () => {
  test.setTimeout(150_000)
  // Replace only the external provider. The product runtime, persistence, conversation projection and tools are real.
  provider = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    if (response.destroyed) return
    const payload = JSON.parse(Buffer.concat(chunks).toString())
    const messages = payload.messages as { role: string; content?: unknown; tool_calls?: { id: string }[] }[]
    const user = messages.filter(message => message.role === 'user').at(-1)
    if (messages.at(-1)?.role === 'user') taskDesignTurnInvocations = new Set()
    const turnText = JSON.stringify(user?.content ?? '')
    const allText = JSON.stringify(messages)
    const tools = (payload.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name) as string[]
    providerCalls.push(tools)
    const messageId = id()
    const send = (delta: object, finish_reason: string | null = null) =>
      response.write('data: ' + JSON.stringify({ id: messageId, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
    const callTool = (name: string, input: object, callId: string) => {
      send({ role: 'assistant', tool_calls: [{ index: 0, id: callId, type: 'function', function: { name, arguments: JSON.stringify(input) } }] })
      send({}, 'tool_calls')
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (reviewFixture && (turnText.includes('验收同页预填') || turnText.includes('不要让学生看到学习文件') || reviewFixture.stage)) {
      const phase = reviewFixture.stage ?? (turnText.includes('不要让学生看到学习文件') ? 'feedback' : 'initial')
      const invocations: [string, object, string][] = [
        ['activate_plugin', { pluginId: 'teacher-task-design' }, 'same-page-activate-' + phase],
        ['plugin_skill_read', { pluginId: 'teacher-task-design', skill: 'project-lesson-design' }, 'same-page-skill-' + phase],
        ['prefill_task_design', { mode: 'update_draft', draftId: reviewFixture.draftId, revision: reviewFixture.revision,
          changes: phase === 'initial' ? { summary: '新增实验任务说明', requirements: '',
              checklist: [{ itemId: reviewFixture.checklistIds[0], text: '保留观察' }, { itemId: reviewFixture.checklistIds[1], text: '修改进位解释' },
                { itemId: reviewFixture.checklistIds[3], text: '新增验证办法' }] }
            : { requirements: '说明进位并提交观察记录。' } }, 'same-page-prefill-' + phase],
      ]
      const next = invocations.find(([name, , callId]) => tools.includes(name) && !toolInvocations.has(callId))
      reviewFixture.stage = next ? phase : undefined
      if (next) { toolInvocations.add(next[2]); callTool(...next) }
      else { send({ role: 'assistant', content: '同页建议已生成。' }); send({}, 'stop') }
    } else if (turnText.includes('验收自动预填') || prefillInProgress) {
      const next: [string, object, string][] = [
        ['activate_plugin', { pluginId: 'teacher-task-design' }, 'prefill-activate'],
        ['plugin_skill_read', { pluginId: 'teacher-task-design', skill: 'project-lesson-design' }, 'prefill-skill'],
        ['prefill_task_design', { mode: 'create', changes: {
          title: '验收任务：先预测再验证', summary: '观察四位加法的进位。', requirements: '交预测与观察记录。',
          checklist: [{ text: '先预测进位' }, { text: '核对波形' }],
          ...(prefillAttachmentId ? { addAttachmentIds: [prefillAttachmentId] } : {}),
        } }, 'prefill-task'],
      ]
      const ready = next.find(([name, , key]) => tools.includes(name) && !toolInvocations.has(key))
      prefillInProgress = !!ready
      if (ready) { toolInvocations.add(ready[2]); callTool(...ready) }
      else { send({ role: 'assistant', content: toolInvocations.has('prefill-task') ? '任务已填写，尚未保存。' : '任务未改动。' }); send({}, 'stop') }
    } else if (turnText.includes('验收自动插件披露') || discoveryInProgress) {
      discoveryRequests.push({ tools, messages: allText })
      const next: [string, object, string][] = [
        ['activate_plugin', { pluginId: 'teacher-task-design' }, 'automatic-activate'],
        ['plugin_skill_read', { pluginId: 'teacher-task-design', skill: 'project-lesson-design' }, 'automatic-skill'],
        ['plugin_skill_read', { pluginId: 'teacher-task-design', skill: 'project-lesson-design',
          path: 'references/alu-task-example.md' }, 'automatic-reference'],
      ]
      const ready = next.find(([name, , key]) => tools.includes(name) && !toolInvocations.has(key))
      discoveryInProgress = !!ready
      if (ready) {
        toolInvocations.add(ready[2])
        callTool(...ready)
      } else {
        send({ role: 'assistant', content: '自动发现验收结束。' })
        send({}, 'stop')
      }
    } else if (turnText.includes('验收任务设计插件') || taskDesignContinuation) {
      const update = taskDesignContinuation === 'update' || turnText.includes('更新')
      const suffix = update ? 'update' : 'create'
      const next: [string, object, string][] = [
        ['plugin_skill_read', { pluginId: 'teacher-task-design', skill: 'project-lesson-design' }, 'task-skill-' + suffix],
        ['save_task_design', update ? { mode: 'update_draft', ...taskDesignTarget, changes: { summary: '由 Agent 保存的新版任务内容。' } }
          : { mode: 'create', changes: { title: '插件验收：进位观察', summary: '观察四位加法的进位。', requirements: '提交预测和观察记录。',
            checklist: [{ text: '先预测再验证' }] } }, 'task-save-' + suffix],
        ...(update && taskDesignTarget ? [['preview_course_release', { draftId: taskDesignTarget.draftId,
          revision: taskDesignTarget.revision + 1, scope: 'course' }, 'task-preview'] as [string, object, string]] : []),
      ]
      // 选用的插件要求本条消息内先读 Skill 才能执行写工具，进度只在本轮内累计。
      const ready = next.find(([name, , key]) => tools.includes(name) && !taskDesignTurnInvocations.has(key))
      if (ready) {
        taskDesignContinuation = suffix
        taskDesignTurnInvocations.add(ready[2])
        callTool(...ready)
      }
      else {
        taskDesignContinuation = undefined
        send({ role: 'assistant', content: tools.includes('save_task_design') ? '任务操作已完成。' : '本条未装配任务写入工具。' })
        send({}, 'stop')
      }
    } else if (turnText.includes('插件单轮验证')) {
      send({ role: 'assistant', content: tools.includes('plugin_skill_read') ? '本轮已装配插件技能。' : '本轮没有装配插件技能。' })
      send({}, 'stop')
    } else if (turnText.includes('停止验证')) {
      send({ role: 'assistant', content: '停止前已经生成。这段文字用于确认教师端能在模型尚未完成时显示已保存的正文。' })
      await Promise.race([delay(15_000, undefined, { ref: false }), new Promise(resolve => response.once('close', resolve))])
      if (response.destroyed) return
      send({ content: '停止后不应出现。' })
      send({}, 'stop')
    } else if (readingTools || turnText.includes('请用所选技能核对这项任务')) {
      readingTools = true
      const calls: [string, object, string][] = [
        ['skill_load', skill, 'teacher-load'], ['skill_read', { ...skill, path: 'references/lesson.md' }, 'teacher-skill-ref'],
        ['read_course_task', { mode: 'list', limit: 1 }, 'teacher-task-page'],
        ['read_course_task', {}, 'teacher-task'], ['read_design_material', { mode: 'list' }, 'teacher-list'],
        ['read_design_material', { materialId }, 'teacher-material'],
        ['cite_source', { toolCallId: 'teacher-material', claim: '讲义讨论进位' }, 'teacher-citation'],
      ]
      const next = calls.find(([name, , callId]) => tools.includes(name) && !toolInvocations.has(callId))
      if (next) { toolInvocations.add(next[2]); callTool(...next) }
      else {
        readingTools = false
        send({ role: 'assistant', content: '五项读取完成，讲义讨论进位。' })
        send({}, 'stop')
      }
    } else {
      const reply = turnText.includes('刚才的代号')
        ? allText.includes('琥珀') ? '刚才的代号是琥珀。' : '我没有看到代号。'
        : turnText.includes('下一条普通消息') ? '普通消息已回复。'
          : turnText.includes('验证本人模型') ? `本人模型已回复：${payload.model}。` : '确认代号'
      send({ role: 'assistant', content: reply })
      await delay(300)
      if (reply === '确认代号') send({ content: '琥珀。' })
      send({}, 'stop')
    }
    response.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 16, total_tokens: 96 } }) + '\n\n')
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  const port = (provider.address() as { port: number }).port
  const schoolRuntime = await startRuntime('school')
  schoolRoot = schoolRuntime.root
  school = schoolRuntime.endpoint
  schoolAdmin = { authorization: 'Bearer ' + await resolveCredential(schoolRuntime.root, 'control') }
  const loginName = 'teacher-chat-browser', password = id()
  teacherLogin = { loginName, password }
  teacherIdentity = (await api(school, 'manage/members', { requestId: id(), loginName, password }, schoolAdmin)).body
  await api(school, 'manage/member-permissions', { requestId: id(), principalId: teacherIdentity.principalId,
    permission: 'course.manage', enabled: true }, schoolAdmin)
  const cookie = (await api(school, 'login', { loginName, password })).cookie!
  const text = Buffer.from('ALU 通过进位位检测无符号溢出。')
  for (const [courseId, name] of [[firstCourse, '数字逻辑'], [secondCourse, '计算机组成'], [forbiddenCourse, '未授权课程']] as const) {
    const hasMaterial = courseId === firstCourse
    await api(school, 'manage/course-import', { formatVersion: 1, requestId: id(), course: { courseId, name },
      task: { taskId: hasMaterial ? taskId : id(), title: hasMaterial ? 'ALU 设计' : '课程任务', summary: '' },
      release: { releaseId: hasMaterial ? releaseId : id(), objectives: ['解释进位'], requirements: '设计并验证算术逻辑单元。',
        materials: hasMaterial ? [{ materialId, title: 'ALU 公开讲义', path: 'alu.md', mediaType: 'text/markdown',
          access: 'student', sha256: createHash('sha256').update(text).digest('hex'), byteLength: text.length }] : [],
        starterWorks: [], capabilities: [], helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } },
      resources: hasMaterial ? [{ path: 'alu.md', contentBase64: text.toString('base64') }] : [],
    }, schoolAdmin)
  }
  await api(school, 'manage/course-import', { formatVersion: 1, requestId: id(), course: { courseId: firstCourse, name: '数字逻辑' },
    task: { taskId: id(), title: '移位练习', summary: '' },
    release: { releaseId: id(), objectives: ['验证移位'], requirements: '比较移位结果。', materials: [], starterWorks: [],
      capabilities: [], helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } }, resources: [],
  }, schoolAdmin)
  for (const courseId of [firstCourse, secondCourse]) {
    await api(school, 'manage/course-teaching-roster', { requestId: id(), courseId,
      teacherId: teacherIdentity.principalId, studentIds: [], active: true }, schoolAdmin)
  }
  teacherGrants.push(...[firstCourse, secondCourse].map(courseId => ({ spaceId: teacherIdentity.spaceId,
    principalId: teacherIdentity.principalId, courseId })))
  await writeTeacherGrants()
  modelConfig = { requestId: id(), connectionId: id(), expectedVersion: 0, name: '学生端先前配置的本机供应商',
    protocol: 'chat-completions', baseUrl: 'http://127.0.0.1:' + port + '/v1', path: '/chat/completions', modelId: 'teacher-local-model',
    dialect: 'standard', parameterMode: 'plain', enabled: true, contextWindow: 32000, maxOutputTokens: 1024,
    credential: { action: 'replace', value: 'synthetic-teacher-model' },
  }
  device = (await startRuntime('local')).endpoint
  sharedProviderInput = { requestId: id(), providerId: sharedProviderId, expectedVersion: 0,
    name: modelConfig.name, protocol: modelConfig.protocol, baseUrl: modelConfig.baseUrl, enabled: true,
    credential: modelConfig.credential, models: [{ connectionId: modelConfig.connectionId, expectedVersion: 0,
      modelId: modelConfig.modelId, enabled: true, imageInput: true, contextWindow: 32000, maxOutputTokens: 1024 }] }
  await api(device, 'models/providers', sharedProviderInput, personalHeaders)
  const pending = (await api(device, 'client/start', { requestId: id(), schoolEndpoint: school })).body
  await api(school, 'connections/approve', { requestId: pending.requestId }, { cookie })
  await api(device, 'client/complete', { requestId: pending.requestId })
  const context = (await api(device, 'context')).body
  teacherHeaders = { 'x-xj-space': context.account.key, 'x-xj-namespace': context.clientNamespace, 'x-xj-teacher-agent': '1',
    'x-xj-expected-subject': [teacherIdentity.environmentId, teacherIdentity.spaceId, teacherIdentity.principalId].join('.') }
  // No school provider is installed. The browser uses the teacher's local connections.
  const empty = (await api(device, 'models/teacher-selection', undefined, teacherHeaders)).body
  expect(empty).toMatchObject({ selected: null, options: [{ connection: { connectionId: modelConfig.connectionId } }] })
  expect((await api(device, 'models/providers', undefined, teacherHeaders)).body).toEqual(
    (await api(device, 'models/providers', undefined, personalHeaders)).body)
  await api(device, 'models/connections', { ...modelConfig, requestId: id(), connectionId: id(),
    name: '教师备用连接', modelId: 'teacher-personal-model' }, teacherHeaders)
  sharedRoots = roots.length
})

async function useFixtureTeacherModel(page: Page) {
  if ((await api(device, 'models/teacher-selection', undefined, teacherHeaders)).body.selected) return
  await page.getByRole('button', { name: '切换模型', exact: true }).click()
  await page.getByRole('menuitemradio', { name: /teacher-local-model/ }).click({ timeout: 20_000 })
}

test('内置插件在模型首步仅披露摘要并按需装配只读能力', async ({ page }) => {
  await page.goto(device)
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await page.getByRole('button', { name: /数字逻辑/ }).click()
  await useFixtureTeacherModel(page)
  await send(page, '验收自动插件披露，请参考项目式备课方法给建议')
  await expect(page.getByText('自动发现验收结束。', { exact: true })).toBeVisible({ timeout: 30_000 })
  expect(discoveryRequests.map(item => item.tools.includes('plugin_skill_read'))).toEqual([false, true, true, true])
  expect(discoveryRequests[0]?.tools).toContain('activate_plugin')
  expect(discoveryRequests[0]?.messages).toContain('teacher-task-design')
  expect(discoveryRequests[0]?.messages).not.toContain('alu-task-example.md')
  expect(discoveryRequests.every(({ tools }) => !tools.includes('save_task_design'))).toBe(true)
  expect(discoveryRequests.at(-1)?.messages).toContain('alu-task-example.md')
  await send(page, '插件单轮验证')
  await expect(page.getByText('本轮没有装配插件技能。', { exact: true })).toBeVisible()
})

test('自动预填留在原对话，打开表单后由教师保存正式草稿', async ({ page }) => {
  const command = { courseId: firstCourse, command: { action: 'list' } }
  const before = (await api(device, 'teacher-task-design', command, teacherHeaders)).body
  await page.goto(device)
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await page.getByRole('button', { name: /数字逻辑/ }).click()
  await useFixtureTeacherModel(page)
  await send(page, '先验证本课的普通对话')
  await expect(page.getByText('确认代号琥珀。', { exact: true })).toBeVisible({ timeout: 30_000 })
  const main = 'http://schemas.openxmlformats.org/presentationml/2006/main'
  const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
  const pptx = zipSync({
    'ppt/presentation.xml': strToU8(`<p:presentation xmlns:p="${main}" xmlns:r="${relations}"><p:sldIdLst><p:sldId r:id="r1"/></p:sldIdLst></p:presentation>`),
    'ppt/_rels/presentation.xml.rels': strToU8(`<Relationships><Relationship Id="r1" Type="${relations}/slide" Target="slides/slide1.xml"/></Relationships>`),
    'ppt/slides/slide1.xml': strToU8(`<p:sld xmlns:p="${main}" xmlns:a="${drawing}"><a:p><a:r><a:t>先预测再验证</a:t></a:r></a:p></p:sld>`),
  })
  const materialsRoute = /\/agent-sessions\/[^/]+\/materials$/
  let originalRequestId: string | undefined
  await page.route(materialsRoute, async route => {
    const request = route.request()
    if (request.method() !== 'POST' || request.postDataJSON().name !== '课堂讲义.pptx') return route.continue()
    if (originalRequestId) {
      expect(request.postDataJSON().requestId).toBe(originalRequestId)
      return route.continue()
    }
    originalRequestId = request.postDataJSON().requestId
    await route.fulfill({ status: 503, json: { error: 'unavailable' } })
  })
  const picker = page.locator('.product-agent input[type=file]')
  const attach = (name: string) => picker.setInputFiles({
    name, mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: Buffer.from(pptx),
  })
  await composer(page).fill('带两份附件的输入')
  await attach('课堂讲义.pptx')
  const retry = page.getByRole('button', { name: '重试上传 课堂讲义.pptx', exact: true })
  const failed = page.getByRole('progressbar', { name: '课堂讲义.pptx 上传失败' })
  await expect(failed).toBeVisible()
  await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '添加', exact: true })).toBeEnabled()
  await page.reload()
  await expect(retry).toBeEnabled()
  await attach('补充课件.pptx')
  const remove = page.getByRole('button', { name: '移除附件 补充课件.pptx' })
  await expect(remove).toBeEnabled()
  await remove.click()
  await expect(failed).toBeVisible()
  const uploaded = page.waitForResponse(response => materialsRoute.test(response.url()) &&
    response.request().method() === 'POST', { timeout: 25_000 })
  await retry.click()
  const uploadResponse = await uploaded
  const fixed = await uploadResponse.json()
  expect(uploadResponse.ok(), String(fixed.error ?? '')).toBe(true)
  await expect(failed).toHaveCount(0)
  prefillAttachmentId = fixed.materialId
  const material = await api(device, `agent-sessions/${fixed.scope.sessionId}/materials/${fixed.materialId}/versions/1/read`,
    { page: 1, start: 0, length: 100 }, { ...teacherHeaders, 'x-xj-agent-contract': '3' })
  expect(material.body).toMatchObject({ text: '先预测再验证\n', page: 1 })
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('teacher-prefill-before.png') })
  await send(page, '验收自动预填，帮我新建一个先预测再验证的任务，把这份课件加入学生可见资料')
  const open = page.getByText('课堂讲义.pptx', { exact: true }).locator('..')
    .getByRole('button', { name: '前往审阅', exact: true })
  await expect(open).toBeVisible({ timeout: 30_000 })
  await expect(composer(page)).toBeVisible()
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('teacher-prefill-result.png') })
  expect((await api(device, 'teacher-task-design', command, teacherHeaders)).body).toEqual(before)
  await open.click()
  await expect(page.getByRole('region', { name: '任务标题的 Agent 建议' })).toContainText('验收任务：先预测再验证')
  await expect(page.getByRole('region', { name: '学习材料的 Agent 建议' })).toContainText('课堂讲义.pptx')
  await page.getByRole('button', { name: '下一处改动' }).click()
  const titleChange = page.getByRole('group', { name: '任务标题第 1 处改动' })
  await expect(titleChange.getByRole('button', { name: '保留', exact: true })).toBeFocused()
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('teacher-prefill-form.png') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => { document.documentElement.style.zoom = '1.25' })
  await expect(titleChange).toBeVisible()
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('teacher-prefill-dark-125.png') })
  await page.evaluate(() => { document.documentElement.style.zoom = '' })
  await page.emulateMedia({ colorScheme: 'light' })
  await titleChange.getByRole('button', { name: '保留', exact: true }).click()
  await expect(titleChange).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: '任务标题', exact: true })).toHaveValue('验收任务：先预测再验证')
  await expect(page.locator('.t-field').filter({ has: page.getByRole('textbox', { name: '任务标题', exact: true }) })).toBeFocused()
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('teacher-prefill-kept.png') })
  const designPath = /\/api\/learning\/teacher-task-design$/
  let firstSaveRequest: string | undefined
  await page.route(designPath, async route => {
    const request = route.request().postDataJSON()?.command
    if (request?.action !== 'create' || request.fields.title !== '验收任务：先预测再验证') return route.continue()
    firstSaveRequest = request.requestId
    const written = await route.fetch()
    expect(written.ok()).toBe(true)
    await route.abort('connectionreset')
  })
  await page.getByRole('button', { name: '保存草稿', exact: true }).click()
  await expect(page.getByRole('button', { name: '核对保存结果' })).toBeEnabled()
  await page.unroute(designPath)
  await page.reload()
  const reconciled = page.waitForResponse(response => designPath.test(response.url()) &&
    response.request().postDataJSON()?.command?.action === 'draftSaveResult')
  await page.getByRole('button', { name: '核对保存结果' }).click()
  expect((await reconciled).request().postDataJSON().command.requestId).toBe(firstSaveRequest)
  await expect(page.getByRole('textbox', { name: /任务标题/ })).toHaveValue('验收任务：先预测再验证')
  const partial = (await api(device, 'teacher-task-design', command, teacherHeaders)).body
    .find((entry: { fields: { title: string } }) => entry.fields.title === '验收任务：先预测再验证')
  expect(partial.fields).toMatchObject({ summary: '', checklist: [], publicMaterials: [] })
  await page.reload()
  const checklist = page.getByRole('region', { name: '学习清单的 Agent 建议' })
  await expect(checklist.getByRole('group', { name: '学习清单第 1 处改动' })).toContainText('先预测进位')
  await checklist.getByRole('group', { name: '学习清单第 2 处改动' }).getByRole('button', { name: '撤销' }).click()
  await page.getByRole('button', { name: '审阅操作', exact: true }).click()
  await page.getByRole('button', { name: '全部保留', exact: true }).click()
  await page.getByRole('button', { name: '保存草稿', exact: true }).click()
  await expect(page.getByText('草稿已保存', { exact: true })).toBeVisible()
  expect((await api(device, 'teacher-task-design', command, teacherHeaders)).body).toEqual(expect.arrayContaining([
    expect.objectContaining({ fields: expect.objectContaining({ title: '验收任务：先预测再验证',
      checklist: [expect.objectContaining({ text: '先预测进位' })],
      publicMaterials: expect.arrayContaining([expect.objectContaining({ title: '课堂讲义.pptx', sha256: fixed.versions[0].sha256 })]) }) }),
  ]))
})

test('同页自动审阅并从原处发送批注，续改保留已选内容', async ({ page }) => {
  const checklistIds = [id(), id(), id(), id()]
  const created = (await api(device, 'teacher-task-design', { courseId: firstCourse, command: {
    action: 'create', requestId: id(), fields: { title: '同页审阅验收', summary: '初始说明', requirements: '观察进位。',
      assessment: '', objectives: [], checklist: ['保留观察', '原解释', '删除旧步骤'].map((text, index) =>
        ({ itemId: checklistIds[index], text })), publicMaterials: [], helpPolicy: { version: 1, scope: 'course', questions: 'allowed' } },
  } }, teacherHeaders)).body
  reviewFixture = { draftId: created.draftId, revision: created.revision, checklistIds }
  await page.goto(device)
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await page.getByRole('button', { name: /数字逻辑/ }).click()
  await useFixtureTeacherModel(page)
  await page.getByRole('tab', { name: '任务设计' }).click()
  await page.getByRole('button', { name: /同页审阅验收/ }).click()
  await page.getByRole('button', { name: '和 Agent 讨论' }).click()
  await send(page, '验收同页预填，帮我修改当前任务的内容和要求')
  const summary = page.getByRole('group', { name: '任务内容第 1 处改动' })
  const requirements = page.getByRole('group', { name: '任务要求第 1 处改动' })
  await expect(summary).toContainText('新增实验任务说明', { timeout: 30_000 })
  await expect(requirements.locator('del')).toContainText('观察进位。')
  const prep = page.getByRole('tabpanel', { name: '备课助手' })
  const prepHeader = page.locator('.t-designer-rail-tabs')
  await expect(prepHeader.locator('.msg-rail-compact summary')).toBeVisible()
  await expect(prep.locator('.msg-rail-compact')).toHaveCount(0)
  const positions = await prepHeader.locator('.t-design-rail-actions').evaluate(node =>
    Array.from(node.querySelectorAll('.t-design-history-slot summary, .t-design-rail-icon')).map(item => item.getBoundingClientRect().y))
  expect(positions).toHaveLength(2)
  expect(Math.abs(positions[0]! - positions[1]!)).toBeLessThan(2)
  await expect.poll(() => prepHeader.locator('.ui-tab-label').evaluateAll(labels =>
    labels.every(label => label.scrollWidth <= label.clientWidth + 1))).toBe(true)
  await expect.poll(() => prep.getByRole('textbox', { name: '向教师 Agent 提问' }).evaluate(el => getComputedStyle(el).fontSize)).toBe('13px')
  await expect.poll(() => prep.locator('.astryx-markdown').last().evaluate(el => getComputedStyle(el).fontSize)).toBe('13px')
  const checklist = page.getByRole('region', { name: '学习清单的 Agent 建议' })
  await expect(checklist.locator('[data-checklist-row] .t-objective-index')).toHaveText(['1', '2', '3', '4'])
  await expect(checklist.locator('[data-checklist-row] del')).toHaveText(['删除原解释', '删除删除旧步骤'])
  if (evidenceDirectory()) {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.evaluate(() => { document.documentElement.style.zoom = '1.25' })
    await checklist.scrollIntoViewIfNeeded()
    await page.screenshot({ path: evidencePath('prep-checklist-dark-125.png') })
    await page.evaluate(() => { document.documentElement.style.zoom = '' })
    await page.emulateMedia({ colorScheme: 'light' })
  }
  await expect(page.getByRole('button', { name: '定位到改动' })).toBeVisible()
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('inline-review-auto.png') })
  await summary.getByRole('button', { name: '保留' }).click()
  await composer(page).fill('右侧还在写的文字')
  await requirements.locator('summary').click()
  const comment = page.getByRole('textbox', { name: '任务要求第 1 处的批注' })
  await comment.fill('不要让学生看到学习文件')
  await comment.press('Shift+Enter')
  await comment.pressSequentially('只保留观察要求')
  await expect(comment).toHaveValue('不要让学生看到学习文件\n只保留观察要求')
  if (evidenceDirectory()) {
    await requirements.getByRole('button', { name: '发送批注' }).scrollIntoViewIfNeeded()
    await requirements.screenshot({ path: evidencePath('inline-review-comment.png') })
  }
  const inputs = /\/agent-sessions\/[^/]+\/inputs$/
  let rejectedId: string | undefined
  let requestId: string | undefined
  await page.route(inputs, async route => {
    const input = route.request().postDataJSON()
    if (!input.context?.teacherReviewFeedback) return route.continue()
    if (!rejectedId) {
      rejectedId = input.requestId
      return route.fulfill({ status: 400, json: { error: 'invalid' } })
    }
    expect(input.requestId).not.toBe(rejectedId)
    if (requestId) { expect(input.requestId).toBe(requestId); return route.continue() }
    requestId = input.requestId
    expect(input.context.teacherReviewFeedback).toMatchObject({ field: 'requirements', before: '观察进位。', after: '' })
    await route.abort('connectionreset')
  })
  await comment.evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
  expect(rejectedId).toBeUndefined()
  await comment.press('Enter')
  await expect(requirements.getByRole('alert')).toContainText('当前服务版本无法发送批注')
  await expect(comment).toBeEditable()
  await comment.press('Enter')
  await expect(requirements.getByRole('alert')).toBeVisible()
  await expect(comment).toHaveValue('不要让学生看到学习文件\n只保留观察要求')
  await requirements.getByRole('button', { name: '核对并重试批注' }).click()
  await expect(requirements).toContainText('说明进位并提交观察记录。', { timeout: 30_000 })
  await expect(page.getByRole('textbox', { name: '任务内容' })).toHaveValue('新增实验任务说明')
  // 保留的「当前任务」标签在值里是不可见标记，比较可见正文。
  await expect.poll(() => composerText(page)).toBe('右侧还在写的文字')
  await page.getByRole('button', { name: '任务要求 · 第 1 处改动' }).click()
  await expect(requirements.getByRole('button', { name: '保留' })).toBeFocused()
  await page.getByRole('button', { name: '保存草稿' }).click()
  await expect(page.getByText('草稿已保存', { exact: true })).toBeVisible()
  await expect(requirements).toContainText('说明进位并提交观察记录。')
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('inline-review-feedback-result.png') })
})

test('任务设计插件创建和更新正式草稿，并在原窗口确认发布', async ({ page }) => {
  await page.goto(device)
  await page.getByRole('button', { name: '设置与帮助', exact: true }).click()
  await page.getByRole('button', { name: '智能体', exact: true }).click()
  await page.getByRole('button', { name: '插件', exact: true }).click()
  const settings = page.locator('div.personal-extensions-pane:not([hidden])')
  await settings.getByLabel('选择插件目录').setInputFiles(resolve('../../plugins/teacher-task-design'))
  await page.getByRole('dialog', { name: '任务设计' }).getByRole('button', { name: '确认安装' }).click()
  await expect(settings.getByRole('switch', { name: '启用 任务设计' })).toBeChecked()
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await page.getByRole('button', { name: /数字逻辑/ }).click()
  await useFixtureTeacherModel(page)
  await send(page, '验收任务设计插件，先确认普通聊天')
  await expect(page.getByText('本条未装配任务写入工具。', { exact: true })).toBeVisible()
  const addPlugin = async () => {
    await page.getByRole('button', { name: '添加', exact: true }).click()
    await page.getByRole('menuitemcheckbox', { name: '任务设计', exact: true }).click()
  }
  await addPlugin()
  await composer(page).pressSequentially('验收任务设计插件，新建并保存')
  await expect(page.locator('.prompt-inline-token[data-kind="plugin"]')).toContainText('任务设计')
  await send(page)
  await page.getByRole('button', { name: '打开任务草稿', exact: true }).click({ timeout: 30_000 })
  await expect(page.getByRole('textbox', { name: /任务标题/ })).toHaveValue('插件验收：进位观察')
  const drafts = (await api(device, 'teacher-task-design', { courseId: firstCourse, command: { action: 'list' } }, teacherHeaders)).body
  const saved = drafts.find((item: { fields: { title: string } }) => item.fields.title === '插件验收：进位观察')
  expect(saved.fields.checklist[0].text).toBe('先预测再验证')
  taskDesignTarget = { draftId: saved.draftId, revision: saved.revision }
  const { body: oldPreview } = await api(device, 'teacher-task-design', { courseId: firstCourse,
    command: { action: 'preview', ...taskDesignTarget, scope: 'course', requestId: id() } }, teacherHeaders)
  await page.getByRole('button', { name: '和 Agent 讨论', exact: true }).click()
  const boundTask = page.locator('.prompt-input').getByRole('button', { name: /当前任务 · 插件验收/ })
  await expect(boundTask).toBeVisible()
  await expect(page.getByRole('tab', { name: '任务设计', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: '添加到对话 · 学习清单', exact: true }).click()
  const composerReferences = page.locator('.prompt-input')
  const checklistReference = composerReferences.getByRole('button', { name: /^学习清单/ })
  const checklistPreview = page.getByRole('region', { name: /^学习清单/ })
  await checklistReference.hover()
  await expect(checklistPreview).toContainText('先预测再验证')
  await checklistPreview.getByRole('button', { name: /^移除学习清单/ }).hover()
  await expect(checklistPreview).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(checklistPreview).toBeHidden()
  await page.getByRole('tabpanel', { name: '备课助手' }).getByRole('button', { name: '添加', exact: true }).click()
  await page.getByRole('menuitemcheckbox', { name: /ALU 设计/ }).click()
  const taskReference = composerReferences.getByRole('button', { name: /参考任务 · ALU 设计/ })
  await expect(taskReference).toBeVisible()
  if (evidenceDirectory()) await page.getByRole('tabpanel', { name: '备课助手' }).locator('.prompt-input').screenshot({ path: evidencePath('teacher-assistant-composer.png') })
  await composer(page).fill('初始正文')
  await composer(page).selectText()
  await composer(page).pressSequentially('确认收到这份学习清单')
  await expect(checklistReference).toBeVisible()
  await expect(taskReference).toBeVisible()
  await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled()
  const sentFields = page.waitForResponse(response => /\/agent-sessions\/(?:start|[^/]+\/inputs)$/.test(response.url()) &&
    response.request().method() === 'POST', { timeout: 15_000 })
  await send(page)
  const fieldResponse = await sentFields
  const fieldPayload = fieldResponse.request().postDataJSON()
  expect((fieldPayload.input ?? fieldPayload).context).toMatchObject({
    teacherTarget: { kind: 'draft', ...taskDesignTarget },
    teacherTaskReferences: [{ target: { kind: 'release', taskId, releaseId }, title: 'ALU 设计' }],
    teacherFields: [{ field: 'checklist', text: expect.stringContaining('先预测再验证') }],
  })
  expect(fieldResponse.ok(), await fieldResponse.text()).toBe(true)
  const sessions = (await api(device, 'agent-sessions?courseId=' + firstCourse, undefined,
    { ...teacherHeaders, 'x-xj-agent-contract': '3' })).body
  expect(sessions.items).toContainEqual(expect.objectContaining({ sessionId: (fieldPayload.input ?? fieldPayload).sessionId,
    teacherTaskId: saved.draftId }))
  await expect(page.getByText('确认代号琥珀。', { exact: true })).toBeVisible()
  await expect(boundTask).toBeVisible()
  const sentMessage = page.locator('.chat-message.user').filter({ hasText: '确认收到这份学习清单' })
  const sentReferences = sentMessage.locator('.conversation-inline-references')
  await expect.poll(() => sentReferences.evaluate(group => {
    const bounds = group.getBoundingClientRect()
    return Array.from(group.querySelectorAll('button')).every(button => {
      const box = button.getBoundingClientRect()
      return box.left >= bounds.left - 1 && box.right <= bounds.right + 1
    })
  })).toBe(true)
  const historyChecklist = sentReferences.getByRole('button', { name: /^学习清单/ })
  await historyChecklist.hover()
  const historyReferences = page.getByRole('region', { name: '学习清单' })
  await expect(historyReferences).toContainText('学习清单')
  await expect(historyReferences.getByText('先预测再验证', { exact: true })).toBeVisible()
  const compact = page.getByRole('tabpanel', { name: '备课助手' })
  await expect(compact.locator('.msg-rail-nav')).toHaveCount(0)
  expect(await compact.locator('.chat-wrap').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('teacher-sidebar-references.png') })
  await page.keyboard.press('Escape')
  await expect(historyReferences).toBeHidden()
  await historyChecklist.press('Enter')
  await expect(historyReferences).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(historyChecklist).toBeFocused()
  const messageHistory = page.locator('.t-design-history-slot .msg-rail-compact summary')
  await expect(messageHistory).toBeVisible()
  await messageHistory.press('Enter')
  const index = page.locator('.t-design-history-slot').getByRole('navigation', { name: '跳到消息' })
  await expect(index).toBeVisible()
  // 导航按消息开头命名，带引用的消息开头是 chip 文案，正文不在标签开头。
  await index.getByRole('button', { name: /^当前任务 · 插件验收：进位观察/ }).click()
  await expect(index).toBeHidden()
  await expect(compact.locator('.chat-message.user').filter({ hasText: '确认收到这份学习清单' })).toBeFocused()
  const railTabs = page.getByRole('tablist', { name: '任务侧栏' })
  const assistantTab = railTabs.getByRole('tab', { name: '备课助手' })
  await expect(assistantTab).toHaveAttribute('aria-selected', 'true')
  await expect(assistantTab.locator('svg').first()).toBeVisible()
  const sideComposer = page.getByRole('tabpanel', { name: '备课助手' }).locator('.prompt-input')
  await expect.poll(() => sideComposer.evaluate(element => {
    const selectors = ['.prompt-attach', '.prompt-model .prompt-model-btn', '.prompt-effort .prompt-model-btn', '.ctx-ring', '.prompt-send']
    const boxes = selectors.map(selector => element.querySelector(selector)?.getBoundingClientRect())
    return boxes.every(box => box && Math.abs(box.y + box.height / 2 - (boxes[0]!.y + boxes[0]!.height / 2)) < 3)
  })).toBe(true)
  if (evidenceDirectory()) await page.locator('.t-designer-rail-tabs').screenshot({ path: evidencePath('teacher-assistant-rail.png') })
  if (evidenceDirectory()) await sideComposer.screenshot({ path: evidencePath('teacher-assistant-toolbar.png') })
  await composer(page).fill('同一任务的待发输入')
  await page.getByRole('button', { name: '在工作区展开', exact: true }).click()
  await expect.poll(() => composerText(page)).toBe('同一任务的待发输入')
  const historyTrigger = page.getByRole('button', { name: /^课程对话历史/ })
  await expect(historyTrigger).toBeFocused()
  await historyTrigger.click()
  const history = page.getByRole('region', { name: '课程对话历史' })
  await expect(history.getByRole('button', { name: '全部会话' })).toHaveAttribute('aria-pressed', 'true')
  await history.getByRole('button', { name: '任务会话', exact: true }).click()
  await expect(history.getByRole('button', { name: /插件验收/ })).toHaveAttribute('aria-current', 'true')
  if (evidenceDirectory()) await history.screenshot({ path: evidencePath('teacher-agent-history-filter.png') })
  await page.keyboard.press('Escape')
  await expect(historyTrigger).toBeFocused()
  await expect(historyTrigger).toHaveAccessibleName(/仅任务/)
  if (evidenceDirectory()) await page.locator('.t-agent-course-history').screenshot({ path: evidencePath('teacher-agent-history-closed.png') })
  await expect.poll(() => composerText(page)).toBe('同一任务的待发输入')
  await composer(page).fill('')
  await expect(page.locator('.prompt-inline-token[data-kind="plugin"]')).toHaveCount(0)
  await addPlugin()
  await composer(page).pressSequentially('验收任务设计插件，更新任务并保存，然后预览')
  await expect(page.locator('.prompt-inline-token[data-kind="plugin"]')).toContainText('任务设计')
  await send(page)
  await expect(page.getByRole('button', { name: '打开发布窗口', exact: true })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('tab', { name: '任务设计', exact: true }).click()
  await expect(page.getByRole('textbox', { name: /任务内容/ })).toHaveValue('由 Agent 保存的新版任务内容。')
  await page.getByRole('tab', { name: '数字逻辑 · 教师 Agent' }).click()
  await page.getByRole('button', { name: '打开发布窗口', exact: true }).click({ timeout: 30_000 })
  const publication = page.getByRole('dialog', { name: '发布任务', exact: true })
  await expect(publication.getByText('由 Agent 保存的新版任务内容。', { exact: true })).toBeVisible()
  await api(device, 'teacher-task-design', { courseId: firstCourse,
    command: { action: 'confirm', requestId: oldPreview.requestId, previewId: oldPreview.previewId } }, teacherHeaders, 409)
  await publication.getByRole('button', { name: '确认发布', exact: true }).click()
  await expect(page.getByText('任务已发布', { exact: true })).toBeVisible()
  await expect.poll(async () => (await readFile(join(roots[1]!.root, 'logs/runtime.log'), 'utf8')).split('\n')
    .filter(line => line.includes('"pluginId":"teacher-task-design"') && line.includes('"event":"PostToolUse"')
      && line.includes('"tool":"save_task_design"') && line.includes('"status":"success"')).length).toBe(2)
})

test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus && roots[1]) {
    const log = await readFile(join(roots[1].root, 'logs/runtime.log'), 'utf8').catch(() => '')
    const diagnosis = log.split('\n').filter(line => line.includes('agent-model-segment-prepare-failed')).slice(-5)
    if (diagnosis.length) console.warn(diagnosis.join('\n'))
  }
  // 每个用例自己的运行环境用完就停：攒到文件末尾会让最后几个用例在十几个库进程里抢资源。
  await Promise.all(roots.splice(sharedRoots).reverse().map(stopRuntime))
})

test.afterAll(async () => {
  provider?.closeAllConnections()
  await Promise.all(roots.splice(0).map(stopRuntime))
  if (provider?.listening) await new Promise<void>(resolve => provider.close(() => resolve()))
})

async function stopRuntime({ root, runtime }: { root: string; runtime: ReturnType<typeof openProductRuntime> }) {
  // 有在途工作时运行时拒绝停止（409），等这轮落地再停。
  try {
    for (let attempt = 1; ; attempt++) {
      try { await runtime.stop(); break } catch (error) {
        if (attempt >= 20 || !/Runtime control returned 409/.test(String(error))) throw error
        await new Promise(resolve => setTimeout(resolve, 250))
      }
    }
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }) }
}

const composer = (page: Page) => page.getByRole('textbox', { name: '向教师 Agent 提问' })


const composerText = async (page: Page) => stripPromptTokens(await composer(page).inputValue())


const send = async (page: Page, text?: string) => {
  if (text) await composer(page).fill(text)
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
}

test('真实课程只展示任课教师名册中的提交和原始文件名', async ({ page }) => {
  const students = []
  for (const loginName of ['review-assigned', 'review-other']) {
    const password = id()
    const member = (await api(school, 'manage/members', { requestId: id(), loginName, password }, schoolAdmin)).body
    await api(school, 'manage/course-access', { requestId: id(), courseId: firstCourse, principalId: member.principalId, active: true }, schoolAdmin)
    const cookie = (await api(school, 'login', { loginName, password })).cookie!
    const activity = (await api(school, 'course-activities', { requestId: id(), releaseId }, { cookie })).body
    await api(school, 'submissions/' + activity.activityId, { requestId: id(), works: [{ name: loginName + '.txt',
      kind: 'text', mediaType: 'text/plain', encoding: 'utf8', value: '作业', contentId: id(), objectId: id() }] }, { cookie })
    students.push(member.principalId)
  }
  await api(school, 'manage/course-teaching-roster', { requestId: id(), courseId: firstCourse,
    teacherId: teacherIdentity.principalId, studentIds: [students[0]], active: true }, schoolAdmin)
  const { body } = await api(device, 'teacher-task-design', { courseId: firstCourse, command: { action: 'courseReview' } }, teacherHeaders)
  expect(body.students.map((student: { principalId: string }) => student.principalId)).toEqual([students[0]])
  expect(body.receipts).toMatchObject([{ studentId: students[0], taskId, releaseId, files: [{ name: 'review-assigned.txt', bytes: 6 }] }])
  await page.goto(device)
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await page.getByRole('button', { name: /数字逻辑/ }).click()
  await page.getByRole('tab', { name: /审阅/ }).click()
  await expect(page.getByText('review-assigned.txt', { exact: true })).toBeVisible()
  await expect(page.getByText('review-other.txt', { exact: true })).toHaveCount(0)
})

test('教师任务设计保持一项任务一行并可回看只读发布历史', async ({ page }) => {
  await page.goto(device)
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await page.getByRole('button', { name: /数字逻辑/ }).click()
  await expect(page).toHaveURL(new RegExp(firstCourse))
  await page.getByRole('tab', { name: '任务设计' }).click()
  await expect(page.getByRole('button', { name: '打开任务：ALU 设计' })).toHaveCount(1)
  await page.getByRole('button', { name: '打开任务：ALU 设计' }).click()
  await expect(page.getByRole('button', { name: '已发布', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '发布历史' }).click()
  const historyPanel = page.getByRole('dialog', { name: '发布历史' })
  await expect(historyPanel.getByText('当前发布')).toBeVisible()
  await historyPanel.locator('.t-history-list button').click()
  await expect(page.getByText('当前发布 · 只读')).toBeVisible()
  const reader = page.locator('.t-history-reader')
  await expect(reader.getByRole('button', { name: '返回当前设计' })).toBeVisible()
  await expect(reader.getByRole('button', { name: /保存草稿|更新|发布任务/ })).toHaveCount(0)
})

test('教师工作台使用未登录时配置的本机模型和本机技能', async ({ page }) => {
  await api(device, 'agent-sessions?courseId=' + firstCourse, undefined, { ...teacherHeaders, 'x-xj-agent-contract': '3' })
  await page.goto(device)
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await page.getByRole('button', { name: /数字逻辑/ }).click()
  await expect(page).toHaveURL(new RegExp(firstCourse))
  // 同文件前面用例会在同一门课里留下对话，这里从一条新对话开始。
  await page.getByRole('button', { name: /^课程对话历史/ }).click()
  await page.getByRole('button', { name: '新建课程对话', exact: true }).click()
  await expect(page.getByText('今天想探讨什么？')).toBeVisible()
  await expect(composer(page)).toBeInViewport()
  await page.getByRole('button', { name: '切换模型', exact: true }).click()
  await page.getByRole('menuitemradio', { name: /teacher-local-model/ }).click()
  let releaseInput!: () => void
  const pendingResponse = new Promise<void>(resolve => { releaseInput = resolve })
  await page.route('**/agent-sessions/start', async route => {
    await pendingResponse
    await route.continue()
  }, { times: 1 })
  try {
    const firstMessage = '我们把这次讨论的代号定为琥珀，请确认。'
    const request = page.waitForRequest('**/agent-sessions/start')
    await send(page, firstMessage)
    expect((await request).postDataJSON().input.text).toBe(firstMessage)
    await expect(page.locator('.chat-message.user .bubble')).toHaveText(firstMessage)
    await expect(composer(page)).toHaveValue('')
    await expect(page.getByText(/正在发送…|正在准备附件…|原问题已保留。/)).toHaveCount(0)
  } finally { releaseInput() }
  await expect(page.getByText('确认代号琥珀。', { exact: true })).toBeVisible()
  await expect(page.locator('.chat-message.user .bubble')).toHaveCount(1)
  await expect.poll(() => page.locator('.chat-wrap').evaluate(scroll => {
    const main = scroll.closest('.main')!
    return Math.round(main.getBoundingClientRect().right - scroll.getBoundingClientRect().right
      - parseFloat(getComputedStyle(main).borderRightWidth))
  })).toBe(0)
  await send(page, '刚才的代号是什么？')
  await expect(page.getByText('刚才的代号是琥珀。', { exact: true })).toBeVisible()
  await send(page, '停止验证')
  await expect(page.locator('[data-state=streaming]').getByText(/停止前已经生成/)).toBeVisible()
  await page.getByRole('button', { name: '停止生成', exact: true }).click()
  await expect(page.locator('[data-state=stopped]').getByText(/停止前已经生成/)).toBeVisible()
  await page.reload()
  await expect(page.getByText('刚才的代号是琥珀。', { exact: true })).toHaveCount(1)
  await expect(page.getByText('停止后不应出现。', { exact: true })).toHaveCount(0)

  await page.getByRole('tab', { name: '任务设计' }).click()
  await page.getByRole('button', { name: '打开任务：ALU 设计', exact: true }).click()
  await page.getByRole('button', { name: '和 Agent 讨论', exact: true }).click()
  await expect(page.locator('.prompt-input').getByRole('button', { name: '当前任务 · ALU 设计' })).toBeVisible()
  await composer(page).fill('请用所选技能核对这项任务的目标、要求和公开材料。')
  await page.getByRole('button', { name: '添加', exact: true }).click()
  await page.getByRole('menuitemcheckbox', { name: /项目式备课/ }).click()
  const received = page.waitForRequest(request => /\/agent-sessions\/(?:start|[^/]+\/inputs)$/.test(request.url()) && request.method() === 'POST')
  await send(page)
  const toolRequest = await received
  const payload = toolRequest.postDataJSON()
  expect((payload.input ?? payload).context).toMatchObject({
    teacherTarget: { kind: 'release', taskId, releaseId }, teacherSkills: [{ skillId: skill.skillId, version: skill.version }],
  })
  const answer = await (await toolRequest.response())!.json()
  const receipt = answer.receipt ?? answer
  const session = { sessionId: answer.session?.sessionId ?? payload.create?.sessionId
    ?? new URL(toolRequest.url()).pathname.split('/').at(-2)! }
  const readHistory = async () => (await api(device, `agent-sessions/${session.sessionId}/conversation`, undefined, {
    ...teacherHeaders, 'x-xj-agent-contract': '3',
  })).body
  await expect.poll(async () => {
    const turn = (await readHistory()).turns.find((item: { turnId: string }) => item.turnId === receipt.turnId)
    return turn?.state === 'failed' ? 'failed: ' + turn.reason : turn?.state
  }, { timeout: 25_000 }).toBe('completed')
  const history = await readHistory()
  const tools = Object.fromEntries(history.tools.map((tool: { name: string; result: { data?: unknown; outcome?: string } }) => [tool.name, tool.result]))
  for (const name of ['skill_load', 'skill_read', 'read_course_task', 'read_design_material'])
    expect(tools[name]?.outcome, name + ' · ' + [...toolInvocations].join(', ')).toBe('success')
  expect(tools.read_design_material.data.text).toContain('无符号溢出')
  expect(history.citations).toHaveLength(1)
  await expect(page.getByText('五项读取完成，讲义讨论进位。', { exact: true })).toBeVisible()
  const trace = page.getByRole('button', { name: /思考与执行/ }).last()
  if (await trace.getAttribute('aria-expanded') === 'false') await trace.click()
  await expect(page.getByText('阅读公开材料 · ALU 公开讲义', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /讲义讨论进位/ }).click()
  await expect(page.getByRole('region', { name: 'ALU 公开讲义' }).getByText(/无符号溢出/)).toBeVisible()
  await page.getByRole('button', { name: '返回对话' }).click()
  const taskResults = page.getByRole('region', { name: '课程任务查询结果' })
  await expect(taskResults.getByText(/发布时间/)).toHaveCount(1)
  await taskResults.getByRole('button', { name: '加载更多' }).click()
  await expect(taskResults.getByText(/发布时间/)).toHaveCount(2)
  await send(page, '先继续讨论，再回看这项任务。')
  const laterMessage = page.locator('.chat-message.user').filter({ hasText: '先继续讨论，再回看这项任务。' })
  await expect(laterMessage).toBeVisible()
  await expect.poll(async () => (await readHistory()).turns.at(-1)?.state).toBe('completed')
  await page.route('**/api/learning/teacher-task-design', route =>
    route.fulfill({ status: 403, json: { error: 'forbidden' } }), { times: 1 })
  await taskResults.getByRole('button', { name: '查看任务：ALU 设计' }).click()
  const taskDetail = taskResults.getByRole('region', { name: 'ALU 设计' })
  await expect(taskDetail.getByRole('alert')).toHaveText('暂时无法读取该任务。')
  await taskDetail.getByRole('button', { name: '重试读取' }).click()
  await expect(taskDetail.getByText('设计并验证算术逻辑单元。')).toBeVisible()
  await expect(taskDetail.getByText('允许学生向 Agent 提问。')).toBeVisible()
  const collapseTask = taskResults.getByRole('button', { name: '收起详情：ALU 设计' })
  await expect(collapseTask).toBeInViewport()
  expect(await laterMessage.evaluate(element =>
    !!(document.querySelector('.msg-task-detail')!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)
  const evidence = process.env.XUNJIE_TEACHER_EVIDENCE
  if (evidence) await page.screenshot({ path: join(evidence, 'teacher-task.png') })
  await collapseTask.click()
  await expect(taskDetail).toHaveCount(0)
  // 任务会话按任务挂载：刷新后工作台回到课程会话，回到任务里才恢复这次对话。
  const reopenTaskConversation = async () => {
    await page.getByRole('tab', { name: '任务设计' }).click()
    await page.getByRole('button', { name: '打开任务：ALU 设计', exact: true }).click()
    await page.getByRole('button', { name: '和 Agent 讨论', exact: true }).click()
  }
  await page.reload()
  await reopenTaskConversation()
  await expect(taskResults.getByRole('button', { name: '加载更多' })).toBeVisible()

  const submit = page.getByRole('button', { name: '发送消息', exact: true })
  let releaseUpload!: () => void
  const uploadGate = new Promise<void>(resolve => { releaseUpload = resolve })
  await page.route('**/agent-sessions/*/materials', async route => {
    if (route.request().method() === 'POST') await uploadGate
    await route.continue()
  })
  try {
    await composer(page).fill('请读取这两个附件')
    await page.locator('.product-agent input[type=file]').setInputFiles([
      { name: '讲义甲.txt', mimeType: 'text/plain', buffer: Buffer.from('甲：先预测进位。') },
      { name: '讲义乙.txt', mimeType: 'text/plain', buffer: Buffer.from('乙：观察进位输出。') },
    ])
    await expect(page.getByText('讲义甲.txt', { exact: true })).toBeVisible()
    await expect(submit).toBeDisabled()
  } finally { releaseUpload() }
  await expect(submit).toBeEnabled()
  await composer(page).fill('')
  await expect(submit).toBeDisabled()
  await composer(page).fill('请读取这两个附件')
  const outgoingAttachmentMessage = page.locator('.chat-message.user').filter({ hasText: '请读取这两个附件' })
  const sentFiles = page.locator('.chat-message.user').filter({ hasText: '请读取这两个附件' }).getByRole('group', { name: '本条消息的附件' })
  const expectSentFiles = async () => {
    await expect(sentFiles.locator('.chat-attachment-card')).toHaveCount(2)
    await expect(sentFiles.getByText('讲义甲.txt', { exact: true })).toBeVisible()
    await expect(sentFiles.getByText('讲义乙.txt', { exact: true })).toBeVisible()
  }
  const screenshot = process.env.XUNJIE_TEACHER_UI_SCREENSHOT
  if (screenshot) await page.screenshot({ path: screenshot })
  let rejectSend!: () => void
  const sendGate = new Promise<void>(resolve => { rejectSend = resolve })
  await page.route('**/agent-sessions/*/inputs', async route => {
    await sendGate
    await route.fulfill({ status: 400, json: { error: 'invalid' } })
  }, { times: 1 })
  try {
    await send(page)
    await expect(outgoingAttachmentMessage).toBeVisible()
    await expectSentFiles()
    await expect.poll(() => composerText(page)).toBe('')
    await expect(page.getByRole('button', { name: '移除附件 讲义甲.txt' })).toHaveCount(0)
    if (evidence) {
      await sentFiles.scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(evidence, 'teacher-attachment.png') })
    }
  } finally { rejectSend() }
  await expect.poll(() => composerText(page)).toBe('请读取这两个附件')
  await expect(outgoingAttachmentMessage).toHaveCount(0)
  await expect(page.getByRole('button', { name: '移除附件 讲义甲.txt' })).toBeVisible()
  const attached = page.waitForRequest(request => request.url().endsWith('/inputs') && request.method() === 'POST')
  await send(page)
  expect((await attached).postDataJSON().context.materials).toHaveLength(2)
  await expect(page.getByRole('button', { name: '移除附件 讲义甲.txt' })).toHaveCount(0)
  await expect(composer(page)).toHaveValue('')
  await expect.poll(async () => (await readHistory()).turns.at(-1)?.state, { timeout: 15000 }).toBe('completed')
  await page.reload()
  await reopenTaskConversation()
  await expectSentFiles()
  const plain = page.waitForRequest(request => request.url().endsWith('/inputs') && request.method() === 'POST', { timeout: 15000 })
  await send(page, '下一条普通消息')
  expect((await plain).postDataJSON().context.materials).toBeUndefined()
  await expect(page.getByRole('log', { name: '对话记录' }).getByText('普通消息已回复。', { exact: true })).toBeVisible()
  await expect(page.locator('.chat-message.user').filter({ hasText: '下一条普通消息' })
    .getByRole('group', { name: '本条消息的附件' })).toHaveCount(0)
  // 设置页启用的技能在会话内始终可读，普通消息只能按"这一轮有没有真的调用"判断。
  const plainHistory = await readHistory()
  const plainTurn = plainHistory.turns.at(-1)?.turnId
  expect(plainHistory.tools.filter((tool: { turnId?: string }) => tool.turnId === plainTurn)
    .map((tool: { name: string }) => tool.name)).not.toContain('skill_load')

  // Drop the response after the school commits the input. Reload must query the original receipt.
  const inputRoute = /\/agent-sessions\/[^/]+\/inputs$/
  await page.route(inputRoute, async route => {
    expect((await route.fetch()).status()).toBe(200)
    await route.abort()
  }, { times: 1 })
  const disconnected = page.waitForEvent('requestfailed', request => inputRoute.test(request.url()))
  await send(page, '核对丢失回执')
  await disconnected
  await page.reload()
  await reopenTaskConversation()
  await expect(page.locator('.chat-message.user').filter({ hasText: '核对丢失回执' })).toHaveCount(1)
  await expect(composer(page)).toHaveValue('')
  expect((await readHistory()).inputs.filter((input: { text: string }) => input.text === '核对丢失回执')).toHaveLength(1)
  // 任务设计还挂着未保存内容时，切课会被设计器的退出闸门拦下，刷新后再切。
  await page.reload()

  const switchTrigger = page.getByRole('button', { name: '切换课程，当前数字逻辑' })
  await switchTrigger.click()
  await expect(switchTrigger).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('menuitemradio', { name: /计算机组成/ }).click()
  await expect(page.getByRole('tab', { name: /计算机组成 · 教师 Agent/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText('刚才的代号是琥珀。', { exact: true })).toHaveCount(0)
  await api(device, 'agent-sessions?courseId=' + forbiddenCourse, undefined,
    { ...teacherHeaders, 'x-xj-agent-contract': '3' }, 403)
  await api(device, 'teacher-course-query', { courseId: forbiddenCourse, offset: 0, limit: 1 }, teacherHeaders, 403)
  const switchBack = page.getByRole('button', { name: '切换课程，当前计算机组成' })
  await switchBack.click()
  await expect(switchBack).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('menuitemradio', { name: /数字逻辑/ }).click()
  await expect(page.getByText('刚才的代号是琥珀。', { exact: true })).toBeVisible()

  const { 'x-xj-teacher-agent': _teacher, ...studentHeaders } = teacherHeaders
  const studentSelection = (await api(device, 'models/selection', undefined, studentHeaders)).body
  await page.getByRole('button', { name: '切换模型', exact: true }).click()
  await page.getByRole('menuitemradio', { name: /teacher-personal-model/ }).click()
  // Both connections are personal. Wait for the selected model before mutating
  // the saved connection, otherwise the prior provider-managed route can be read.
  await expect.poll(async () => (await api(device, 'models/teacher-selection', undefined, teacherHeaders)).body.selected)
    .toMatchObject({ kind: 'personal', connection: { modelId: 'teacher-personal-model' } })
  expect((await api(device, 'models/selection', undefined, studentHeaders)).body).toEqual(studentSelection)
  const saved = (await api(device, 'models/teacher-selection', undefined, teacherHeaders)).body.selected.connection
  await api(device, 'models/connections', { ...modelConfig, requestId: id(), connectionId: saved.connectionId,
    expectedVersion: saved.version, enabled: false, name: saved.name, modelId: saved.modelId,
    credential: { action: 'keep' },
  }, teacherHeaders)
  await page.reload()
  await expect(page.getByText('当前教师模型不可用。')).toBeVisible()
  await expect(page.getByText('刚才的代号是琥珀。', { exact: true })).toBeVisible()
  await composer(page).fill('保留这条草稿')
  await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled()
  await api(school, 'manage/member-permissions', { requestId: id(), principalId: teacherIdentity.principalId,
    permission: 'course.manage', enabled: false }, schoolAdmin)
  await api(device, 'agent-sessions?courseId=' + firstCourse, undefined,
    { ...teacherHeaders, 'x-xj-agent-contract': '3' }, 403)
  // 这个用例动的是共享教师账号：先还权限再还模型连接，顺序反了会被 403 挡住。
  await api(school, 'manage/member-permissions', { requestId: id(), principalId: teacherIdentity.principalId,
    permission: 'course.manage', enabled: true }, schoolAdmin)
  await api(device, 'models/connections', { ...modelConfig, requestId: id(), connectionId: saved.connectionId,
    expectedVersion: saved.version + 1, enabled: true, name: saved.name, modelId: saved.modelId,
    credential: { action: 'keep' },
  }, teacherHeaders)
})

test('一体化学校运行时使用教师本人的已选模型生成回答', async () => {
  const { root, endpoint } = await startRuntime('local')
  const admin = { authorization: 'Bearer ' + await resolveCredential(root, 'control') }
  const password = id(), loginName = 'teacher-personal-model'
  const identity = (await api(endpoint, 'manage/members', { requestId: id(), loginName, password }, admin)).body
  await api(endpoint, 'manage/member-permissions', { requestId: id(), principalId: identity.principalId,
    permission: 'course.manage', enabled: true }, admin)
  const cookie = (await api(endpoint, 'login', { loginName, password })).cookie!
  const courseId = id()
  await api(endpoint, 'manage/course-import', { formatVersion: 1, requestId: id(), course: { courseId, name: '模型联调课程' },
    task: { taskId: id(), title: '验证模型', summary: '' },
    release: { releaseId: id(), objectives: ['解释课堂示例'], requirements: '完成课堂示例。',
      materials: [], starterWorks: [], capabilities: [], helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } },
    resources: [],
  }, admin)
  await writeFile(join(root, 'teacher-chat.json'), JSON.stringify({
    grants: [{ spaceId: identity.spaceId, principalId: identity.principalId, courseId }],
    budget: { maxSteps: 8, maxToolCalls: 8, maxInputTokens: 96000, maxOutputTokens: 8000, maxCallMs: 25000, hardDeadlineMs: 60000 },
  }), { mode: 0o600 })
  const headers = { cookie, 'x-xj-space': 'school', 'x-xj-agent-contract': '3', 'x-xj-teacher-agent': '1' }
  const connectionId = id(), modelId = 'teacher-personal-fixture'
  await api(endpoint, 'models/connections', { ...modelConfig, requestId: id(), connectionId, modelId }, headers)
  await api(endpoint, 'models/teacher-selection', {
    requestId: id(), expectedVersion: 0, source: { kind: 'personal', owner: 'self', connectionId },
  }, headers)
  const sessionId = id()
  await api(endpoint, 'agent-sessions', { requestId: id(), sessionId, scenario: 'teacher-assistant', courseId }, headers)
  await api(endpoint, `agent-sessions/${sessionId}/inputs`, { requestId: id(), sessionId, text: '验证本人模型', context: {} }, headers)
  await expect.poll(async () => {
    const result = (await api(endpoint, `agent-sessions/${sessionId}/conversation`, undefined, headers)).body
    return result.messages.find((message: { role: string; state: string }) => message.role === 'assistant' && message.state === 'settled')?.text
  }).toBe(`本人模型已回复：${modelId}。`)
})

test('跨账号及解绑后共用本机供应商并各自保存模型选择', async () => {
  const bound = (await api(device, 'context')).body.account.key as string
  await api(device, 'connections/revoke', { connectionId: bound.slice('school:'.length) }, { 'x-xj-space': bound })
  expect((await api(device, 'context')).body.account).toBeNull()
  const unbound = (await api(device, 'models/providers', undefined, personalHeaders)).body
  expect(unbound.map((provider: { name: string }) => provider.name)).toContain('教师备用连接')

  const loginName = 'shared-model-second-account', password = id()
  await api(school, 'manage/members', { requestId: id(), loginName, password }, schoolAdmin)
  const cookie = (await api(school, 'login', { loginName, password })).cookie!
  const pending = (await api(device, 'client/start', { requestId: id(), schoolEndpoint: school })).body
  await api(school, 'connections/approve', { requestId: pending.requestId }, { cookie })
  await api(device, 'client/complete', { requestId: pending.requestId })
  const headers = { 'x-xj-space': (await api(device, 'context')).body.account.key }
  expect((await api(device, 'models/providers', undefined, headers)).body).toEqual(unbound)
  const ownSelection = (await api(device, 'models/selection', undefined, personalHeaders)).body

  const edited = (await api(device, 'models/providers', { ...sharedProviderInput, requestId: id(),
    expectedVersion: 1, name: '从第二个账号编辑的本机供应商', credential: { action: 'keep' },
    models: [{ ...(sharedProviderInput.models as Record<string, unknown>[])[0], expectedVersion: 1 }],
  }, headers)).body
  expect(edited).toMatchObject({ providerId: sharedProviderId, version: 2, hasCredential: true })
  expect((await api(device, 'models/providers', undefined, personalHeaders)).body).toContainEqual(edited)
  const choice = (await api(device, 'models/selection', {
    requestId: id(), expectedVersion: 0, source: { kind: 'personal', owner: 'self', connectionId: modelConfig.connectionId },
  }, headers)).body
  expect(choice.selected.connection.connectionId).toBe(modelConfig.connectionId)
  const personalAfter = (await api(device, 'models/selection', undefined, personalHeaders)).body
  expect(personalAfter).toMatchObject({ version: ownSelection.version, selected: ownSelection.selected })
  const attemptId = id()
  await api(device, 'models/checks', { attemptId, purpose: 'connection-check',
    source: { connectionId: modelConfig.connectionId, version: edited.models[0].version },
    limits: { maxOutputTokens: 64, timeoutMs: 10000 },
  }, headers)
  await api(device, 'models/checks/' + attemptId + '/dispatch', {}, headers)
  await expect.poll(async () => (await api(device, 'models/checks/' + attemptId, undefined, headers)).body.state).toBe('completed')
  await reconnectTeacher()
})

test('学生对话发送文本附件后只清空待发送选择，刷新和下一条消息均不重带', async ({ page }) => {
  const endpoint = device
  const bound = (await api(endpoint, 'context')).body.account?.key as string | undefined
  if (bound) await api(endpoint, 'connections/revoke', { connectionId: bound.slice('school:'.length) }, { 'x-xj-space': bound })
  const selection = (await api(endpoint, 'models/selection', undefined, personalHeaders)).body
  await api(endpoint, 'models/selection', { requestId: id(), expectedVersion: selection.version,
    source: { kind: 'personal', owner: 'self', connectionId: modelConfig.connectionId } }, personalHeaders)
  await page.goto(endpoint)
  await page.getByRole('button', { name: '先在本机学习', exact: true }).click()
  await page.goto(endpoint + '/?space=personal&view=agent')
  await page.getByRole('button', { name: '跳过引导', exact: true }).click()
  const input = page.getByRole('textbox', { name: '向 Agent 提问', exact: true })
  const submit = page.getByRole('button', { name: '发送消息', exact: true })
  await expect(input).toBeEnabled()
  await page.getByRole('button', { name: '添加', exact: true }).click()
  const fileChooser = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: '附件', exact: true }).click()
  await (await fileChooser).setFiles({
    name: '学生笔记.txt', mimeType: 'text/plain', buffer: Buffer.from('学生先预测，再比较结果。'),
  })
  await expect(page.getByRole('button', { name: '移除附件 学生笔记.txt' })).toBeVisible()
  await expect(submit).toBeDisabled()
  await input.fill('请查看这份学生笔记')
  await expect(submit).toBeEnabled()
  const attached = page.waitForRequest(request => request.url().endsWith('/inputs') && request.method() === 'POST')
  await submit.click()
  expect((await attached).postDataJSON().context.materials).toHaveLength(1)
  const studentFiles = page.locator('.chat-message.user').filter({ hasText: '请查看这份学生笔记' }).getByRole('group', { name: '本条消息的附件' })
  await expect(studentFiles.getByText('学生笔记.txt')).toBeVisible()
  await expect(page.getByText('确认代号琥珀。', { exact: true })).toBeVisible()
  await page.reload()
  await expect(studentFiles.getByText('学生笔记.txt')).toBeVisible()
  await expect(page.getByRole('button', { name: '移除附件 学生笔记.txt' })).toHaveCount(0)
  await input.fill('下一条普通消息')
  const plain = page.waitForRequest(request => request.url().endsWith('/inputs') && request.method() === 'POST')
  await submit.click()
  expect((await plain).postDataJSON().context.materials).toEqual([])
  await expect(page.getByText('普通消息已回复。', { exact: true })).toBeVisible()

  const image = { name: '学生截图.png', mimeType: 'image/png', buffer: await page.screenshot({ clip: { x: 0, y: 0, width: 12, height: 12 } }) }
  const picker = page.locator('.product-agent input[type=file]')
  await picker.setInputFiles(image)
  await expect(page.getByRole('img', { name: '学生截图.png' })).toBeVisible()
  await input.fill('请查看图片')
  const imageSent = page.waitForRequest(request => request.url().endsWith('/inputs') && request.method() === 'POST')
  await submit.click()
  expect((await imageSent).postDataJSON().context.messageImages).toHaveLength(1)
  const sentImage = page.locator('.chat-message.user').filter({ hasText: '请查看图片' }).getByRole('img', { name: '学生截图.png' })
  await expect(sentImage).toBeVisible()
  await page.reload()
  await expect(sentImage).toBeVisible()
  await expect(input).toBeEnabled()
  await expect(page.getByRole('button', { name: '移除附件 学生截图.png' })).toHaveCount(0)
  await picker.setInputFiles(image)
  await expect(page.getByRole('button', { name: '移除附件 学生截图.png' })).toBeVisible()
  await reconnectTeacher()
})

test('教师通过独立插件栏选用一次，并在消息中保留版本', async ({ page }) => {
  const manifest = { schemaVersion: 1, id: 'alu-round', version: '1.0.0', name: 'ALU 单轮插件',
    description: '仅在本次编辑使用。', scenarios: ['teacher-assistant'], skills: ['alu-notes'] }
  const files = [
    { path: 'plugin.json', text: JSON.stringify(manifest) },
    { path: 'skills/alu-notes/SKILL.md', text: '---\nname: alu-notes\ndescription: ALU lecture notes.\n---\nUse evidence.' },
  ]
  const directory = join(roots.at(-1)!.root, 'test-plugin')
  await mkdir(join(directory, 'skills', 'alu-notes'), { recursive: true })
  for (const file of files) await writeFile(join(directory, file.path), file.text)
  await page.goto(device + '/?teacher=workbench')
  await page.getByRole('button', { name: '设置与帮助', exact: true }).click()
  await page.getByRole('button', { name: '智能体', exact: true }).click()
  await page.getByRole('button', { name: '插件', exact: true }).click()
  const settings = page.locator('div.personal-extensions-pane:not([hidden])')
  await expect(settings.getByRole('switch', { name: `启用 ${manifest.name}`, exact: true })).toHaveCount(0)
  if (evidenceDirectory()) await settings.screenshot({ path: evidencePath('plugin-settings-before-install.png') })
  await settings.getByLabel('选择插件目录').setInputFiles(directory)
  const preview = page.getByRole('dialog', { name: manifest.name })
  await expect(preview.getByText(manifest.description, { exact: true })).toBeVisible()
  await preview.getByRole('button', { name: '确认安装' }).click()
  await expect(settings.getByRole('switch', { name: `启用 ${manifest.name}` })).toBeChecked()
  if (evidenceDirectory()) await settings.screenshot({ path: evidencePath('plugin-settings-after-install.png') })
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await page.getByRole('button', { name: /数字逻辑/ }).click()
  await expect(composer(page)).toBeVisible()
  await page.getByRole('button', { name: '切换模型', exact: true }).click()
  await page.getByRole('menuitemradio', { name: /teacher-local-model/ }).click()
  await page.getByRole('button', { name: '添加', exact: true }).click()
  const additions = page.getByRole('menu', { name: '添加', exact: true })
  await expect(additions.getByRole('group', { name: /插件/ })).toBeVisible()
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('plugin-plus-menu.png') })
  await additions.getByRole('menuitemcheckbox', { name: manifest.name }).click()
  await expect(page.locator('.prompt-inline-token[data-kind="plugin"]')).toContainText(manifest.name)
  await page.getByRole('button', { name: '添加', exact: true }).click()
  await additions.getByRole('menuitemcheckbox', { name: manifest.name }).click()
  await expect(page.locator('.prompt-inline-token[data-kind="plugin"]')).toHaveCount(0)
  await composer(page).pressSequentially('/')
  const menu = page.getByRole('listbox', { name: '选择技能或插件' })
  await expect(menu.getByRole('group', { name: /插件/ })).toBeVisible()
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('plugin-picker.png') })
  await menu.getByRole('option', { name: manifest.name }).click()
  await composer(page).pressSequentially('插件单轮验证')
  await page.locator('.product-agent input[type=file]').setInputFiles({
    name: '插件草稿联调.txt', mimeType: 'text/plain', buffer: Buffer.from('练习资料'),
  })
  await expect(page.locator('.prompt-inline-token[data-kind="plugin"]')).toContainText(manifest.name)
  await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled()
  await page.reload()
  await expect(page.locator('.prompt-inline-token[data-kind="plugin"]')).toContainText(manifest.name)
  const submitted = page.waitForRequest(request => /\/agent-sessions\/[^/]+\/inputs$/.test(request.url()) && request.method() === 'POST')
  await send(page)
  expect((await submitted).postDataJSON()).toMatchObject({
    text: '插件单轮验证', context: { pluginRefs: [{ pluginId: manifest.id, version: '1.0.0' }] },
  })
  await expect(page.getByText('本轮已装配插件技能。', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.prompt-inline-token[data-kind="plugin"]')).toHaveCount(0)
  const pluginReferences = page.locator('.chat-message.user .conversation-inline-references').filter({ hasText: 'alu-round' })
  const pluginMessage = page.locator('[data-message-id]').filter({ has: pluginReferences })
  await expect(pluginReferences).toContainText('alu-round · 1.0.0')
  if (evidenceDirectory()) await page.screenshot({ path: evidencePath('plugin-message.png') })
  const updated = { files: [
    { path: 'plugin.json', text: JSON.stringify({ ...manifest, version: '2.0.0' }) },
    files[1]!,
  ] }
  const { body: candidate } = await api(device, 'plugins/preview', updated, teacherHeaders)
  await api(device, 'plugins/install', { ...updated, digest: candidate.digest }, teacherHeaders)
  await pluginMessage.getByRole('button', { name: '编辑这条消息', exact: true }).click()
  const editing = page.getByRole('textbox', { name: '修改这条消息' })
  await editing.fill('插件单轮验证，重新执行')
  await editing.press('Control+Enter')
  await expect(pluginReferences).toContainText('alu-round · 2.0.0')
  await expect(page.getByText('本轮已装配插件技能。', { exact: true })).toBeVisible()
  // 启用中的插件技能对本会话始终可读；未选用插件的消息只保证不携带插件引用。
  const referencedRounds = await page.locator('.chat-message.user .conversation-inline-references').filter({ hasText: 'alu-round' }).count()
  await send(page, '插件单轮验证，下一条')
  await expect(page.locator('.chat-message.user .conversation-inline-references').filter({ hasText: 'alu-round' }))
    .toHaveCount(referencedRounds)
  await page.reload()
  await expect(pluginReferences).toHaveCount(1)
})
