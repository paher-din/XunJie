import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createProductLearningApplication, createProductRuntimeHost, openProductRuntime, resolveCredential } from '@xunjie/product-runtime'
import type { WorkspaceHistoryMatches } from '@xunjie/contracts/student-learning'

function answer(response: ServerResponse, text: string, tool?: { name: string; arguments: Record<string, unknown> }) {
  const delta = tool ? { tool_calls: [{ index: 0, id: 'call-' + randomUUID(), type: 'function',
    function: { name: tool.name, arguments: JSON.stringify(tool.arguments) } }] } : { content: text }
  const frame = { choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 } }
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.end('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n')
}

for (const placement of ['device', 'school'] as const) test('home Agent retrieves workspace history with school data on ' + placement, async ({ page }) => {
  const postgresBin = process.env.XUNJIE_PRODUCT_POSTGRES_BIN
  test.skip(!postgresBin, 'Requires native PostgreSQL 18.6')
  test.setTimeout(180_000)
  const root = await mkdtemp(join(tmpdir(), 'xj-workspace-history-'))
  const resources = { nodePath: process.execPath, nodeVersion: '24.21.0',
    postgresBin, postgresVersion: '18.6', webRoot: fileURLToPath(new URL('../dist-runtime', import.meta.url)),
    windowsPrerequisitePath: fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)) }
  const deviceRoot = join(root, 'device'), schoolRoot = join(root, 'school')
  const runtime = openProductRuntime({ root: deviceRoot, resources }), school = openProductRuntime({ root: schoolRoot, resources })
  let host: Awaited<ReturnType<typeof createProductRuntimeHost>> | undefined, schoolHost: typeof host
  const topics = [
    { title: '数据结构实验', question: '队列按先进先出的顺序移除元素。', reply: '排在最前面的元素先出队。' },
    { title: '数码摄影实践', question: '延长快门时间后，夜景的照片会更亮。', reply: '曝光时长会改变传感器接收的光量。' },
  ]
  const query = '按抵达先后来处理等待者的是哪种容器？'
  const embedded: string[] = [], credential = randomUUID()
  const searches: WorkspaceHistoryMatches[] = []
  let workspaceReply = '', failure: unknown
  const supplier = createServer(async (request, response) => {
    try {
      const parts = []
      for await (const part of request) parts.push(part)
      const payload = JSON.parse(Buffer.concat(parts).toString())
      if (request.url === '/v1/xunjie/embed') {
        expect(request.headers.authorization === 'Bearer ' + credential).toBe(true)
        let result
        if (process.env.XJ_ON_DEVICE_MODEL_PORT && process.env.XJ_ON_DEVICE_MODEL_TOKEN) {
          const live = await fetch('http://127.0.0.1:' + Number(process.env.XJ_ON_DEVICE_MODEL_PORT) + '/v1/xunjie/embed', {
            method: 'POST', redirect: 'error', headers: { authorization: 'Bearer ' + process.env.XJ_ON_DEVICE_MODEL_TOKEN,
              'content-type': 'application/json' }, body: JSON.stringify({ text: payload.text }) })
          expect(live.status).toBe(200)
          result = await live.json()
        } else {
          const vector = Array<number>(1024).fill(0)
          vector[/队|抵达/.test(payload.text) ? 0 : 1] = 1
          result = { modelId: 'wepocketmodel-4b', vector }
        }
        embedded.push(payload.text)
        const body = JSON.stringify(result)
        response.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }).end(body)
        return
      }
      expect(request.url).toBe('/v1/chat/completions')
      if (workspaceReply) { answer(response, workspaceReply); return }
      const result = payload.messages.find((message: { role: string; tool_call_id?: string }) =>
        message.role === 'tool' && message.tool_call_id)
      if (!result) {
        expect(payload.tools.map((tool: { function: { name: string } }) => tool.function.name)).toContain('search_workspace_history')
        answer(response, '', { name: 'search_workspace_history', arguments: { query, limit: 6 } })
      } else {
        const matches: WorkspaceHistoryMatches = JSON.parse(result.content)
        searches.push(matches)
        const item = matches.items[0]
        answer(response, item ? item.title + '里记录了「' + item.excerpt + '」[citation:' + item.messageId + ']' : '没有取得历史片段。')
      }
    } catch (error) { failure = error; response.writeHead(500).end() }
  })
  try {
    await new Promise<void>(resolve => supplier.listen(0, '127.0.0.1', resolve))
    const origin = 'http://127.0.0.1:' + (supplier.address() as { port: number }).port
    await school.install({ profile: 'school', deployment: { formatVersion: 1, modules: placement === 'device' ? ['space-course', 'learning-data']
      : ['space-course', 'learning-data', 'teaching-agent', 'model-connection'], dependencies: {} } })
    await runtime.install({ profile: 'local' })
    schoolHost = await createProductRuntimeHost({ root: schoolRoot, createApplication: createProductLearningApplication })
    host = await createProductRuntimeHost({ root: deviceRoot, createApplication: createProductLearningApplication })
    const { endpoint } = host
    const context = await (await page.request.get(endpoint + '/api/learning/context')).json()
    const headers = { 'x-xj-space': 'personal', 'x-xj-namespace': context.clientNamespace, 'x-xj-agent-contract': '3' }
    const post = async (route: string, data: object, requestHeaders: Record<string, string> = headers, base = endpoint) => {
      const result = await fetch(base + '/api/learning/' + route, { method: 'POST',
        headers: { 'content-type': 'application/json', ...requestHeaders }, body: JSON.stringify(data) })
      expect(result.status, route).toBe(200)
      return result.json()
    }
    const schoolEndpoint = schoolHost.endpoint, admin = { authorization: 'Bearer ' + await resolveCredential(schoolRoot, 'control') }
    const login = { loginName: 'history-student', password: randomUUID() }
    const member = await post('manage/members', { requestId: randomUUID(), ...login }, admin, schoolEndpoint)
    const logged = await fetch(schoolEndpoint + '/api/learning/login', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(login) })
    expect(logged.status).toBe(200)
    const cookie = logged.headers.get('set-cookie')!.split(';')[0]!
    const courseId = randomUUID(), releaseId = randomUUID(), connection = randomUUID()
    const helpPolicy = { version: 1, scope: 'course', questions: 'allowed' }
    await post('manage/course-import', { formatVersion: 1, requestId: randomUUID(), course: { courseId, name: '算法实践' },
      task: { taskId: randomUUID(), title: topics[0]!.title, summary: '' }, release: { releaseId, objectives: [topics[0]!.title],
        requirements: '说明元素的处理顺序。', materials: [], starterWorks: [], capabilities: [], helpPolicy }, resources: [] }, admin, schoolEndpoint)
    await post('manage/course-access', { requestId: randomUUID(), courseId, principalId: member.principalId, active: true }, admin, schoolEndpoint)
    await post('client/start', { requestId: connection, schoolEndpoint })
    await post('connections/approve', { requestId: connection }, { cookie, 'x-xj-space': 'school' }, schoolEndpoint)
    await post('client/complete', { requestId: connection })
    const space = 'school:' + connection
    const connected = await (await page.request.get(endpoint + '/api/learning/context')).json()
    const { identity } = connected.identities.find((item: { key: string }) => item.key === space)
    const schoolHeaders = { ...headers, 'x-xj-space': space,
      'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.') }
    const chatId = randomUUID()
    for (const [modelId, baseUrl, connectionId] of [
      ['fixture-chat', origin + '/v1', chatId], ['wepocketmodel-4b', origin + '/v1/xunjie', randomUUID()],
    ]) await post('models/connections', { requestId: randomUUID(), connectionId, expectedVersion: 0, name: modelId, modelId,
      protocol: 'chat-completions', baseUrl, path: '/chat/completions', dialect: 'standard', parameterMode: 'plain',
      enabled: true, contextWindow: 128000, maxOutputTokens: 1024, credential: { action: 'replace', value: credential } })
    await post('models/selection', { requestId: randomUUID(), expectedVersion: 0,
      source: { kind: 'personal', connectionId: chatId, owner: 'self' } })
    if (placement === 'device') {
      await post('models/selection', { requestId: randomUUID(), expectedVersion: 0,
        source: { kind: 'personal', connectionId: chatId, owner: 'device' } }, schoolHeaders)
    } else {
      const schoolModelId = randomUUID()
      await post('manage/model-default', { requestId: randomUUID(), connectionId: schoolModelId, expectedVersion: 0,
        name: '课程对话', modelId: 'fixture-chat', protocol: 'chat-completions', baseUrl: origin + '/v1',
        path: '/chat/completions', dialect: 'standard', parameterMode: 'plain', enabled: true,
        contextWindow: 128000, maxOutputTokens: 1024, credential: { action: 'replace', value: credential },
        policy: { checksAllowed: true, maxChecksPerHour: 6, maxOutputTokens: 1024, timeoutMs: 30000 } }, admin, schoolEndpoint)
      await post('models/selection', { requestId: randomUUID(), expectedVersion: 0, source: { kind: 'school', connectionId: schoolModelId } },
        { cookie, 'x-xj-space': 'school' }, schoolEndpoint)
    }

    const activityIds: string[] = []
    for (const [i, topic] of topics.entries()) {
      const activity = i === 0 ? await post('course-activities', { requestId: randomUUID(), releaseId }, schoolHeaders)
        : await post('activities', { requestId: randomUUID(), goal: topic.title, question: '', references: [] })
      if (i === 0) expect(activity.target.environmentId === identity.environmentId).toBe(placement === 'school')
      activityIds.push(activity.activityId)
      workspaceReply = topic.reply
      await page.goto(endpoint + '/?space=' + encodeURIComponent(i === 0 ? space : 'personal') + '&activity=' + activity.activityId)
      await expect(page.locator('#activity-title')).toHaveText(topic.title)
      const open = page.getByRole('button', { name: '打开对话', exact: true })
      if (await open.isVisible()) await open.click()
      const discussion = page.locator('.product-discussion')
      await discussion.getByRole('textbox', { name: '你的问题' }).fill(topic.question)
      await discussion.getByRole('button', { name: '发送消息', exact: true }).click()
      await expect(discussion.locator('.chat-message.agent')).toContainText(topic.reply, { timeout: 30000 })
      expect(embedded).not.toContain(topic.question)
      if (i === 0) await page.getByRole('button', { name: '收起对话' }).click()
      else await page.goto(endpoint)
      await expect.poll(() => { if (failure) throw failure; return embedded }, { timeout: 30000 })
        .toEqual(expect.arrayContaining([topic.question, topic.reply]))
    }
    workspaceReply = ''
    await page.getByRole('button', { name: '唤起 Agent 输入框' }).click()
    await page.getByRole('textbox', { name: '向 Agent 提问' }).fill('回忆一下，' + query)
    await page.getByRole('textbox', { name: '向 Agent 提问' }).press('Enter')
    await expect.poll(() => { if (failure) throw failure; return searches[0]?.items[0]?.activityId }, { timeout: 30000 }).toBe(activityIds[0])
    const hit = searches[0]!.items[0]!
    expect([topics[0]!.question, topics[0]!.reply]).toContain(hit.excerpt)
    expect(hit.reference.kind).toBe('conversation')
    expect(hit.reference.identity.principalId).toBe(member.principalId)
    expect(hit.helpPolicy).toMatchObject(helpPolicy)
    expect(embedded.filter(text => text === query)).toHaveLength(1)
    await expect(page.locator('.chat-message.agent').last()).toContainText(hit.title + '里记录了「' + hit.excerpt + '」')
    const homeUrl = page.url()
    // A later turn changes the conversation version, but the same unchanged original should still open.
    workspaceReply = '已经记下新的进度。'
    const later = await post('agent-sessions/' + hit.reference.objectId + '/inputs',
      { requestId: randomUUID(), sessionId: hit.reference.objectId, text: '我做完了下一步练习。', context: {} }, schoolHeaders)
    await expect.poll(async () => (await (await fetch(endpoint + '/api/learning/agent-sessions/' + hit.reference.objectId
      + '/runs/' + later.turnId, { headers: schoolHeaders })).json()).state, { timeout: 30_000 }).toBe('completed')
    workspaceReply = ''
    const changed = await fetch(endpoint + '/api/learning/workspace-message-location', { method: 'POST',
      headers: { ...schoolHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'workspace-message',
        reference: hit.reference, activityId: hit.activityId, messageId: hit.messageId, role: hit.role, offset: hit.offset, quote: '原消息里没有的文字。' }) })
    expect(changed.status).toBe(404)
    const inline = page.locator('.turn-body button').filter({ hasText: hit.excerpt })
    await inline.click()
    await expect(page.locator('#activity-title')).toHaveText(topics[0]!.title)
    expect(new URL(page.url()).searchParams.get('space')).toBe(space)
    const original = page.locator('.product-discussion [data-message-id="' + hit.messageId + '"] .chat-message')
    await expect(original).toBeFocused()
    await expect(original).toBeInViewport()
    await expect(original).toContainText(hit.excerpt)
    await page.goto(homeUrl)
    await expect(inline).toBeVisible()
    await expect(page.locator('.chat-message.agent').last()).not.toContainText('[citation:')

    await post('connections/revoke', { connectionId: connection }, schoolHeaders)
    await inline.click()
    await expect(page.getByText('暂时无法打开这条原消息。', { exact: false })).toBeVisible()
    expect(new URL(page.url()).searchParams.has('activity')).toBe(false)
    const sessionId = randomUUID()
    await post('agent-sessions', { requestId: randomUUID(), sessionId, scenario: 'student-assistant' })
    await post('agent-sessions/' + sessionId + '/inputs', { requestId: randomUUID(), sessionId, text: query, context: {} })
    await expect.poll(() => { if (failure) throw failure; return searches.length }, { timeout: 30000 }).toBe(2)
    expect(searches[1]!.items.every(item => item.activityId === activityIds[1] && item.reference.identity.kind === 'personal')).toBe(true)
    expect(embedded.filter(text => text === query)).toHaveLength(2)
  } finally {
    await Promise.all([host?.stop(), schoolHost?.stop()])
    await Promise.all([runtime.stop(), school.stop()])
    supplier.closeAllConnections()
    await new Promise<void>(resolve => supplier.close(() => resolve()))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
})
