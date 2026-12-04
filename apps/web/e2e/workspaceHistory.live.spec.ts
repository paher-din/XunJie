import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createProductLearningApplication, createProductRuntimeHost, openProductRuntime, resolveCredential } from '@xunjie/product-runtime'
import { createFileBackend, openStorage, type OwnedStorage } from '@xunjie/storage'
import { learningMigrations } from '@xunjie/learning-space/learning-data'
import { modelMigrations } from '@xunjie/model-gateway'
import type { AgentConversation, AgentSessionSnapshot } from '@xunjie/contracts/agent-service'
import { workspaceMessageSourceSchema, type WorkspaceHistoryMatches } from '@xunjie/contracts/student-learning'

const quote = '蓝夹子先到，黄夹子后到，我就先拿蓝夹子。'
const question = '上次那个先来先处理的例子，我们最后说用什么结构来着？我好像拿了两件小东西打比方，是在哪个工作区说的？我想把自己那句原话抄回笔记。'
const workspaces = [
  { title: '数据结构实验', message: '我这样记队列的先进先出对吗？“' + quote + '”' },
  { title: '操作系统实验', message: '打印任务有长有短。如果总让后来提交的短作业插队，长作业会不会一直等下去？' },
]

// Run explicitly with a live DeepSeek credential and the local WePocketModel sidecar.
test('a real home Agent chooses its own tool and quotes the original student message', async ({ page }) => {
  test.skip(process.env.XUNJIE_LIVE_HISTORY !== '1', 'Opt-in real-provider acceptance')
  test.setTimeout(300_000)
  const { XUNJIE_PRODUCT_POSTGRES_BIN: postgresBin, XUNJIE_HISTORY_DEEPSEEK_KEY: key,
    XJ_ON_DEVICE_MODEL_PORT: port, XJ_ON_DEVICE_MODEL_TOKEN: token } = process.env
  if (!postgresBin || !key || !port || !token) throw new Error('Live history requires PostgreSQL, DeepSeek and WePocketModel')
  const chatModel = process.env.XUNJIE_HISTORY_CHAT_MODEL ?? 'deepseek-v4-pro'
  const root = await mkdtemp(join(tmpdir(), 'xj-live-workspace-history-'))
  const runtime = openProductRuntime({ root, resources: { nodePath: process.execPath, nodeVersion: '24.21.0',
    postgresBin, postgresVersion: '18.6', webRoot: fileURLToPath(new URL('../dist-runtime', import.meta.url)),
    windowsPrerequisitePath: fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)) } })
  let host: Awaited<ReturnType<typeof createProductRuntimeHost>> | undefined
  const stores: OwnedStorage[] = []
  try {
    await runtime.install({ profile: 'local' })
    host = await createProductRuntimeHost({ root, createApplication: createProductLearningApplication })
    const { endpoint } = host
    const status = await (await fetch(endpoint + '/runtime/status')).json()
    async function openOwner(unit: 'learning-data' | 'model-connection') {
      const service = status.environment.services.find((entry: { unit: string }) => entry.unit === unit)
      const store = await openStorage({ binding: JSON.parse(await resolveCredential(root, 'storage-' + service.serviceId)),
        migrations: unit === 'learning-data' ? learningMigrations : modelMigrations,
        backend: createFileBackend({ id: unit, root: join(root, 'learning-resources', unit) }) })
      stores.push(store)
      return store
    }
    const learning = await openOwner('learning-data'), model = await openOwner('model-connection')
    const context = await (await fetch(endpoint + '/api/learning/context')).json()
    const headers = { 'x-xj-space': 'personal', 'x-xj-namespace': context.clientNamespace, 'x-xj-agent-contract': '3', 'content-type': 'application/json' }
    async function api(route: string, data?: object) {
      const response = await fetch(endpoint + '/api/learning/' + route, { headers,
        ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}) })
      expect(response.status, route).toBe(200)
      return response.json()
    }
    const chatId = randomUUID()
    await api('models/connections', { requestId: randomUUID(), connectionId: chatId, expectedVersion: 0,
      name: '真实聊天', modelId: chatModel, protocol: 'messages', baseUrl: 'https://api.deepseek.com/anthropic', path: '/v1/messages',
      dialect: 'deepseek', parameterMode: 'plain', enabled: true, contextWindow: 128000, maxOutputTokens: 2048,
      credential: { action: 'replace', value: key } })
    await api('models/connections', { requestId: randomUUID(), connectionId: randomUUID(), expectedVersion: 0,
      name: '本机向量', modelId: 'wepocketmodel-4b', protocol: 'chat-completions', baseUrl: 'http://127.0.0.1:' + port + '/v1/xunjie',
      path: '/chat/completions', dialect: 'standard', parameterMode: 'plain', enabled: true, contextWindow: 4096,
      maxOutputTokens: 384, credential: { action: 'replace', value: token } })
    await api('models/selection', { requestId: randomUUID(), expectedVersion: 0, source: { kind: 'personal', connectionId: chatId, owner: 'self' } })
    await page.goto(endpoint)
    await page.getByRole('button', { name: '先在本机学习' }).click()
    await page.getByRole('button', { name: '跳过引导' }).click()

    async function completed(sessionId: string, turnId: string): Promise<AgentConversation> {
      let state: string
      await expect.poll(async () => {
        state = (await api('agent-sessions/' + sessionId + '/runs/' + turnId)).state
        return state
      }, { timeout: 90_000, intervals: [250, 500, 1000] }).not.toBe('active')
      const conversation: AgentConversation = await api('agent-sessions/' + sessionId + '/conversation')
      const turn = conversation.turns.find(item => item.turnId === turnId)
      if (turn?.state !== 'completed') {
        const { rows } = await model.read("SELECT state, body->>'reason' AS reason, body->'upstream'->>'status' AS http FROM model_attempts ORDER BY created_at")
        throw new Error('Turn ' + turn?.state + ' ' + turn?.reason + ', provider attempts ' + JSON.stringify(rows))
      }
      return conversation
    }
    let sourceActivity = '', sourceSession = '', sourceMessage = ''
    for (const [i, item] of workspaces.entries()) {
      const activity = await api('activities', { requestId: randomUUID(), goal: item.title, question: '', references: [] })
      await page.goto(endpoint + '/?space=personal&activity=' + activity.activityId)
      await expect(page.locator('#activity-title')).toHaveText(item.title)
      const open = page.getByRole('button', { name: '打开对话', exact: true })
      if (await open.isVisible()) await open.click()
      const panel = page.locator('.product-discussion')
      await panel.getByRole('textbox', { name: '你的问题' }).fill(item.message)
      const submitted = page.waitForResponse(r => r.request().method() === 'POST' && /\/agent-sessions\/[^/]+\/inputs$/.test(r.url()))
      await panel.getByRole('button', { name: '发送消息', exact: true }).click()
      const { sessionId, turnId } = await (await submitted).json()
      const conversation = await completed(sessionId, turnId)
      expect(conversation.messages.some(m => m.role === 'assistant' && m.text.trim())).toBe(true)
      if (i === 0) {
        sourceActivity = activity.activityId
        sourceSession = sessionId
        sourceMessage = conversation.messages.find(m => m.role === 'user' && m.text === item.message)!.messageId
      }
      await page.getByRole('button', { name: '收起对话' }).click()
      await expect.poll(async () => (await learning.read('SELECT count(*)::int AS n FROM workspace_history_heads WHERE indexed_ticket IS NOT NULL')).rows[0]?.n,
        { timeout: 45_000 }).toBe(i + 1)
    }

    await page.goto(endpoint)
    await page.evaluate(() => {
      const body = document.body
      const observer = new MutationObserver(() => {
        if ([...body.querySelectorAll('.chat-message.agent .turn-body')].some(node => /\[citation\s*[:：]/iu.test(node.textContent ?? '')))
          body.dataset.exposedCitation = 'true'
      })
      observer.observe(body, { childList: true, subtree: true, characterData: true })
    })
    await page.getByRole('button', { name: '唤起 Agent 输入框' }).click()
    const composer = page.getByRole('textbox', { name: '向 Agent 提问' })
    await composer.fill(question)
    const started = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/agent-sessions/start'))
    await composer.press('Enter')
    const { receipt } = await (await started).json()
    const home = await completed(receipt.sessionId, receipt.turnId)
    const answer = home.messages.filter(m => m.role === 'assistant' && m.turnId === receipt.turnId).at(-1)?.text ?? ''
    const calls = home.tools.filter(call => call.turnId === receipt.turnId)
    console.info(JSON.stringify({ model: chatModel, question, tools: calls.map(call => call.name), answer }))
    expect(calls.some(call => call.name === 'search_workspace_history' && call.state === 'closed')).toBe(true)
    await expect(page.locator('.chat-message.agent').last()).toContainText(quote)
    expect(answer).toContain(workspaces[0]!.title)
    expect(answer).toContain('队列')
    expect(answer).toContain(quote)
    expect(answer).not.toMatch(/\[citation\s*[:：]/iu)
    const citation = home.citations?.find(item => item.turnId === receipt.turnId && item.citation.source.messageId === sourceMessage
      && item.citation.claim.includes(quote))
    expect(citation, 'the quoted student passage has an opening source').toBeDefined()
    const source = workspaceMessageSourceSchema.parse(citation!.citation.source)
    expect(source).toMatchObject({ activityId: sourceActivity, messageId: sourceMessage, role: 'user', reference: { objectId: sourceSession } })
    expect(citation!.citation.claim).toBe(workspaces[0]!.message.slice(source.offset, source.offset + source.quote.length))

    // Reconstruct the requests the product already dispatched. The test never supplies a tool or a model reply.
    const snapshot: AgentSessionSnapshot = await api('agent-sessions/' + receipt.sessionId + '/snapshots/' + receipt.turnId)
    const ordered = snapshot.steps.filter(s => s.turnId === receipt.turnId).sort((a, b) => a.stepNo - b.stepNo)
    type Block = { type: string; id?: string; name?: string; input?: { query?: string }; tool_use_id?: string; content?: { text: string }[] }
    let found = false
    for (const [i, step] of ordered.entries()) {
      const attempt = snapshot.attempts.find(a => a.stepId === step.stepId && a.state === 'completed')!
      const { rows: [fact] } = await model.read<{ ref: string; sent: boolean }>("SELECT body->>'requestRef' AS ref, (body->>'dispatched')::boolean AS sent FROM model_attempts WHERE id=$1", [attempt.attemptId])
      expect(fact?.sent).toBe(true)
      const wire = JSON.parse(Buffer.from(await model.readResource(fact!.ref)).toString())
      expect(wire.model).toBe(chatModel)
      expect(wire.tool_choice).toEqual({ type: 'auto' })
      if (i === 0) {
        expect(wire.tools.length).toBeGreaterThan(1)
        expect(JSON.stringify(wire)).not.toContain(quote)
      }
      const blocks: Block[] = wire.messages.flatMap((m: { content: Block[] | string }) => Array.isArray(m.content) ? m.content : [])
      for (const call of blocks.filter(b => b.type === 'tool_use' && b.name === 'search_workspace_history')) {
        const result = blocks.find(b => b.type === 'tool_result' && b.tool_use_id === call.id)
        if (!result?.content?.[0]) continue
        const matches: WorkspaceHistoryMatches = JSON.parse(result.content[0].text)
        const hit = matches.items.find(h => h.activityId === sourceActivity && h.reference.objectId === sourceSession
          && h.messageId === sourceMessage && h.role === 'user' && h.excerpt.includes(quote))
        if (hit) {
          found = true
          console.info(JSON.stringify({ search: call.input?.query, workspace: hit.title, original: hit.excerpt, rank: matches.items.indexOf(hit) + 1 }))
        }
      }
    }
    expect(found, 'tool result fed back to the model includes the original student message').toBe(true)
    const inline = page.getByTitle('查看原消息 · ' + citation!.citation.label, { exact: true }).filter({ hasText: quote })
    await expect(page.getByRole('region', { name: '回答依据' })).toBeVisible()
    await expect(inline).toHaveCount(1)
    await expect(page.locator('body')).not.toHaveAttribute('data-exposed-citation', 'true')
    await inline.click()
    await expect(page.locator('#activity-title')).toHaveText(workspaces[0]!.title)
    await expect(page).toHaveURL(new RegExp('activity=' + sourceActivity))
    const original = page.locator('.product-discussion [data-message-id="' + sourceMessage + '"] .chat-message')
    await expect(original).toBeFocused()
    await expect(original).toBeInViewport()
    await expect(original).toContainText(workspaces[0]!.message)
    console.info(JSON.stringify({ clicked: citation!.citation.claim, workspace: workspaces[0]!.title, originalMessageFocused: true }))
  } finally {
    await Promise.all(stores.map(store => store.close()))
    await host?.stop()
    await runtime.stop()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
})
