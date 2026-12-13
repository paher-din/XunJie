import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentConversation } from '@xunjie/contracts/agent-service'
import { openProductRuntime } from '@xunjie/product-runtime'
import { resolvePostgresBin, resolvePostgresVersion } from './postgres'
import { useReturningStudent } from './support/product-ui'

async function startModelConversation(page: Page, endpoint: string, connectionId: string) {
  const api = endpoint + '/api/learning/'
  const context = await (await page.request.get(api + 'context')).json()
  const headers = { 'x-xj-space': 'personal', 'x-xj-namespace': context.clientNamespace, 'x-xj-agent-contract': '3' }
  const { version } = await (await page.request.get(api + 'models/selection', { headers })).json()
  const selected = await page.request.post(api + 'models/selection', { headers, data: {
    requestId: randomUUID(), expectedVersion: version, source: { kind: 'personal', owner: 'self', connectionId },
  } })
  expect(selected.ok()).toBe(true)
  const sessionId = randomUUID()
  const accepted = await page.request.post(api + 'agent-sessions/start', { headers, data: {
    create: { requestId: randomUUID(), sessionId, scenario: 'student-assistant', title: '保留本地模型对话' },
    input: { requestId: randomUUID(), sessionId, text: '请确认检查结果。', context: {} },
  } })
  expect(accepted.ok()).toBe(true)
  const read = async (): Promise<AgentConversation> => {
    const reply = await page.request.get(endpoint + '/api/learning/agent-sessions/' + sessionId + '/conversation', { headers })
    expect(reply.ok()).toBe(true)
    return reply.json()
  }
  await expect.poll(async () => (await read()).turns.at(-1)?.state).toBe('completed')
  const { messages } = await read()
  expect(messages.map(message => message.text)).toContain('检查正常')
  return { read, messages }
}

async function checkOcrSetup(page: Page) {
  const panel = page.getByRole('tabpanel', { name: '本地模型' })
  const status = panel.locator('.product-ocr-status')
  await expect(status.getByRole('button', { name: '导入离线包' })).toBeVisible()
  const copy = await status.getByRole('status').boundingBox()
  const actions = await status.locator('.st-status-action').boundingBox()
  expect(Math.abs((copy!.y + copy!.height / 2) - (actions!.y + actions!.height / 2))).toBeLessThanOrEqual(1)

  const help = panel.getByRole('button', { name: '扫描资料文字识别用途说明' })
  await expect(help.locator('svg')).toHaveAttribute('data-icon', 'question-circle')
  const tooltip = page.getByRole('tooltip')
  await help.hover()
  await expect(tooltip).toContainText('按关键词搜索学习资料')
  await panel.getByRole('heading', { name: '扫描资料文字识别' }).hover()
  await expect(tooltip).toBeHidden()
  await help.focus()
  await expect(help).toHaveAccessibleDescription(/扫描版 PDF/)
  await help.press('Escape')
  await expect(tooltip).toBeHidden()
}

test('removing an installed local model clears its files and preserves its conversation', async ({ page }) => {
  test.setTimeout(120_000)
  const postgresBin = resolvePostgresBin()
  if (!postgresBin) {
    test.skip(process.env.XUNJIE_E2E_REQUIRE !== '1', 'Requires native PostgreSQL')
    throw new Error('产品验收需要原生 PostgreSQL。')
  }
  await useReturningStudent(page)
  const runtimeRoot = await mkdtemp(join(tmpdir(), 'xj-model-uninstall-'))
  const runtime = openProductRuntime({ root: runtimeRoot, resources: {
    nodePath: process.execPath, nodeVersion: '24.21.0', postgresBin, postgresVersion: resolvePostgresVersion(postgresBin),
    webRoot: process.env.XUNJIE_PRODUCT_WEB_ROOT ?? fileURLToPath(new URL('../dist-runtime', import.meta.url)),
    windowsPrerequisitePath: fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)),
  } })
  const upstream = createServer((request, response) => {
    request.resume()
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '检查正常' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  })
  try {
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (!address || typeof address === 'string') throw new Error('Missing test model port')
    const baseUrl = 'http://127.0.0.1:' + address.port + '/v1'
    await runtime.install({ profile: 'local' })
    let endpoint = (await runtime.start()).endpoint!
    const modelId = 'wepocketmodel-4b'
    const localId = randomUUID()
    for (const [name, url] of [['WePocketModel 4B · 本机', baseUrl + '/xunjie'], ['同型号的远程服务', 'https://models.example.invalid/v1']]) {
      const saved = await page.request.post(endpoint + '/api/learning/models/connections', {
        headers: { 'x-xj-space': 'personal' },
        data: { requestId: randomUUID(), connectionId: url === baseUrl + '/xunjie' ? localId : randomUUID(), expectedVersion: 0, name, modelId,
          protocol: 'chat-completions', baseUrl: url, path: '/chat/completions', dialect: 'standard', parameterMode: 'plain',
          enabled: true, contextWindow: 32768, maxOutputTokens: 2048, credential: { action: 'replace', value: randomUUID() } },
      })
      expect(saved.status()).toBe(200)
    }
    const managedInstall = process.platform === 'win32' && process.arch === 'x64' && !process.env.XJ_ON_DEVICE_MODEL_PORT
    const installation = join(runtimeRoot, 'on-device-model')
    const digest = 'd'.repeat(64)
    const weights = join(installation, digest, 'weights')
    const weightFile = join(weights, 'model.gguf')
    const context = await (await page.request.get(endpoint + '/api/learning/context')).json()
    if (context.deviceOcr) {
      await page.route('**/api/learning/ocr/status', route => route.fulfill({ json: {
        phase: 'idle', targetVersion: '0.1.1', activeVersion: null, receivedBytes: 0, totalBytes: 100,
      } }))
    }
    await page.goto(endpoint + '/?settings=models')
    await page.getByRole('tab', { name: '本地模型' }).click()
    const localPanel = page.getByRole('tabpanel', { name: '本地模型' })
    await expect(localPanel.getByRole('heading', { name: 'WePocketModel 4B · 本机' })).toBeVisible()
    await expect(localPanel.locator('.st-on-device')).toHaveCount(0)
    if (context.deviceOcr) await checkOcrSetup(page)
    if (managedInstall) {
      const personal = context.identities.find((item: { key: string }) => item.key === 'personal')
      await runtime.stop()
      await mkdir(weights, { recursive: true })
      const payload = Buffer.alloc(2 * 1024 * 1024, 37)
      await writeFile(weightFile, payload)
      await writeFile(join(installation, 'install.json'), JSON.stringify({ identity: personal.identity, connectionId: localId,
        phase: 'failed', error: '模型启动失败', selectionVersion: null, port: 0, pack: { backend: 'gguf', sha256: digest, bytes: payload.length, unpackedBytes: payload.length } }))
      endpoint = (await runtime.start()).endpoint!
      const stale = await page.request.post(endpoint + '/api/learning/models/providers/' + localId + '/delete', {
        headers: { 'x-xj-space': 'personal' }, data: { requestId: randomUUID(), expectedVersion: 99 },
      })
      expect(stale.status()).toBe(409)
      expect((await stat(weightFile)).size).toBe(payload.length)
    }
    const history = await startModelConversation(page, endpoint, localId)
    await page.goto(endpoint + '/?settings=models')
    const cloud = page.getByRole('tabpanel', { name: '云端模型' })
    const remoteCard = cloud.locator('.st-provider').filter({ hasText: '同型号的远程服务' })
    await expect(remoteCard.getByRole('button', { name: '编辑', exact: true })).toBeEnabled()
    await expect(remoteCard.getByRole('button', { name: '连接测试', exact: true })).toBeEnabled()
    await expect(cloud.getByRole('heading', { name: 'WePocketModel 4B · 本机' })).toHaveCount(0)

    await expect(page.getByRole('heading', { name: '扫描资料文字识别' })).toBeHidden()
    const localTab = page.getByRole('tab', { name: '本地模型' })
    await localTab.click()
    const local = page.getByRole('tabpanel', { name: '本地模型' })
    if (context.deviceOcr) await expect(local.getByRole('heading', { name: '扫描资料文字识别' })).toBeVisible()
    const card = local.locator('.st-provider').filter({ hasText: 'WePocketModel 4B · 本机' })
    await expect(local.getByRole('heading', { name: '同型号的远程服务' })).toHaveCount(0)
    await expect(card.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
    await expect(card.getByRole('button', { name: '连接测试', exact: true })).toHaveCount(0)
    await expect(card.getByRole('button', { name: '添加模型', exact: true })).toHaveCount(0)
    await expect(card.getByRole('button', { name: '模型测试', exact: true })).toBeEnabled()
    const modelSwitch = card.getByRole('switch', { name: '启用模型 ' + modelId })
    await modelSwitch.click()
    await expect(modelSwitch).not.toBeChecked()
    await page.reload()
    await localTab.click()
    await expect(modelSwitch).not.toBeChecked()
    const configure = local.getByRole('button', { name: '配置本地模型' })
    if (managedInstall) await expect(local.getByRole('button', { name: '重试下载' })).toBeVisible()
    else await expect(local.locator('.st-on-device')).toHaveCount(0)
    await modelSwitch.click()
    await expect(modelSwitch).toBeChecked()
    const remove = card.getByRole('button', { name: (managedInstall ? '删除本地模型' : '删除模型连接') + ' WePocketModel 4B · 本机', exact: true })
    await remove.click()
    const confirmation = page.getByRole('dialog', { name: '删除「WePocketModel 4B · 本机」？' })
    await expect(confirmation).toHaveAccessibleDescription(managedInstall
      ? '将删除此模型的全部连接配置和循阶下载的模型文件，释放磁盘空间。历史对话会保留。'
      : '将移除这个供应商及其模型配置，历史对话保留。')
    await confirmation.getByRole('button', { name: '取消', exact: true }).click()
    await expect(remove).toBeFocused()
    if (managedInstall) expect((await stat(weightFile)).isFile()).toBe(true)
    await remove.click()
    await confirmation.getByRole('button', { name: '删除', exact: true }).click()
    await expect(confirmation).toBeHidden()
    await expect(card).toHaveCount(0)
    await expect(configure).toBeVisible()
    if (managedInstall) {
      await expect(stat(join(installation, digest))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(stat(join(installation, 'install.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    await page.reload()
    await expect(remoteCard).toBeVisible()
    await localTab.click()
    await expect(card).toHaveCount(0)
    await expect(configure).toBeVisible()
    expect((await history.read()).messages).toEqual(history.messages)
  } finally {
    await runtime.stop()
    upstream.closeAllConnections()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
})
