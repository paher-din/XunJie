import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createProductLearningApplication, createProductRuntimeHost, openProductRuntime } from '@xunjie/product-runtime'
import { answer } from '../../../packages/product-runtime/test/support/installed-agent-v2.mjs'
import type { WorkspaceHistoryMatches } from '@xunjie/contracts/student-learning'

test('leaving workspace chats indexes their messages for the home Agent', async ({ page }) => {
  const postgresBin = process.env.XUNJIE_PRODUCT_POSTGRES_BIN
  test.skip(!postgresBin, 'Requires native PostgreSQL 18.6')
  test.setTimeout(180_000)
  const root = await mkdtemp(join(tmpdir(), 'xj-workspace-history-'))
  const runtime = openProductRuntime({ root, resources: { nodePath: process.execPath, nodeVersion: '24.21.0',
    postgresBin, postgresVersion: '18.6', webRoot: fileURLToPath(new URL('../dist-runtime', import.meta.url)),
    windowsPrerequisitePath: fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)) } })
  let host: Awaited<ReturnType<typeof createProductRuntimeHost>> | undefined
  const topics = [
    { title: '数据结构实验', question: '队列按先进先出的顺序移除元素。', reply: '排在最前面的元素先出队。' },
    { title: '数码摄影实践', question: '延长快门时间后，夜景的照片会更亮。', reply: '曝光时长会改变传感器接收的光量。' },
  ]
  const query = '按抵达先后来处理等待者的是哪种容器？'
  const embedded: string[] = [], credential = randomUUID()
  let workspaceReply = '', matches: WorkspaceHistoryMatches | undefined, failure: unknown
  const supplier = createServer(async (request, response) => {
    try {
      const parts = []
      for await (const part of request) parts.push(part)
      const payload = JSON.parse(Buffer.concat(parts).toString())
      if (request.url === '/v1/xunjie/embed') {
        expect(request.headers.authorization).toBe('Bearer ' + credential)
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
        answer(response, '', { name: 'search_workspace_history', arguments: { query, limit: 1 } })
      } else {
        matches = JSON.parse(result.content)
        const item = matches!.items[0]
        answer(response, item ? item.title + '里记录了「' + item.excerpt + '」' : '没有取得历史片段。')
      }
    } catch (error) { failure = error; response.writeHead(500).end() }
  })
  try {
    await new Promise<void>(resolve => supplier.listen(0, '127.0.0.1', resolve))
    const origin = 'http://127.0.0.1:' + (supplier.address() as { port: number }).port
    await runtime.install({ profile: 'local' })
    host = await createProductRuntimeHost({ root, createApplication: createProductLearningApplication })
    const { endpoint } = host
    const context = await (await page.request.get(endpoint + '/api/learning/context')).json()
    const headers = { 'x-xj-space': 'personal', 'x-xj-namespace': context.clientNamespace, 'x-xj-agent-contract': '3' }
    const post = async (route: string, data: object) => {
      const result = await page.request.post(endpoint + '/api/learning/' + route, { headers, data })
      expect(result.status(), route).toBe(200)
      return result.json()
    }
    const chatId = randomUUID()
    for (const [modelId, baseUrl, connectionId] of [
      ['fixture-chat', origin + '/v1', chatId], ['wepocketmodel-4b', origin + '/v1/xunjie', randomUUID()],
    ]) await post('models/connections', { requestId: randomUUID(), connectionId, expectedVersion: 0, name: modelId, modelId,
      protocol: 'chat-completions', baseUrl, path: '/chat/completions', dialect: 'standard', parameterMode: 'plain',
      enabled: true, contextWindow: 128000, maxOutputTokens: 1024, credential: { action: 'replace', value: credential } })
    await post('models/selection', { requestId: randomUUID(), expectedVersion: 0,
      source: { kind: 'personal', connectionId: chatId, owner: 'self' } })

    const activityIds = []
    for (const [i, topic] of topics.entries()) {
      const activity = await post('activities', { requestId: randomUUID(), goal: topic.title, question: '', references: [] })
      activityIds.push(activity.activityId)
      workspaceReply = topic.reply
      await page.goto(endpoint + '/?space=personal&activity=' + activity.activityId)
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
    await expect.poll(() => { if (failure) throw failure; return matches?.items[0]?.activityId }, { timeout: 30000 }).toBe(activityIds[0])
    const hit = matches!.items[0]!
    expect([topics[0]!.question, topics[0]!.reply]).toContain(hit.excerpt)
    expect(hit.reference.kind).toBe('conversation')
    expect(embedded.filter(text => text === query)).toHaveLength(1)
    await expect(page.locator('.chat-message.agent').last()).toContainText(hit.title + '里记录了「' + hit.excerpt + '」')
  } finally {
    await host?.stop()
    await runtime.stop()
    supplier.closeAllConnections()
    await new Promise<void>(resolve => supplier.close(() => resolve()))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
})
