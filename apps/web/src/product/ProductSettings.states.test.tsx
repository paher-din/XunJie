// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from '@xunjie/ui/feedback'
import { ProductSettings, type ProductSettingsProps } from './ProductSettings'
import { LocalModelSettings } from './LocalModelSettings'

let root: Root, host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const render = async (props: Partial<ProductSettingsProps> = {}) => act(async () => {
  root.render(<ProductSettings accountName="示例同学" schoolControls={null} modelSettings={null} {...props} />)
})
const wait = async (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
const click = async (label: string) => act(async () => {
  const button = [...host.querySelectorAll('button')].find(item => item.textContent === label)
  expect(button).toBeDefined()
  button!.click()
})

it('keeps local models behind the top model switcher and refreshes the install deficit after a new disk reading', async () => {
  const minimum = 6_900_000_000
  const probe = (freeDiskBytes: number) => Response.json({
    status: 'detected', cpu: 'Sample CPU', graphics: [], memoryBytes: 16_000_000_000, freeMemoryBytes: 5_000_000_000, freeDiskBytes,
    recommendation: { model: 'Sample', backend: 'CPU', reason: '隐藏的推荐说明', downloadBytes: 5_700_000_000, requiredDiskBytes: minimum },
  })
  const fetchProbe = vi.fn().mockResolvedValueOnce(probe(minimum - 1)).mockResolvedValueOnce(probe(minimum))
  let phase = 'idle'
  const commands: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/status')) return new Response(null, { status: 404 })
    if (!url.endsWith('/install')) return fetchProbe()
    if (init.method === 'POST') {
      const action = JSON.parse(String(init.body)).action
      commands.push(action)
      phase = action === 'cancel' ? 'idle' : action === 'pause' ? 'paused' : 'downloading'
    }
    return Response.json({ phase, downloadedBytes: 2_000_000_000, totalBytes: 5_700_000_000 })
  })
  await render({ initialTab: 'models', modelSettings: <div className="product-personal-model">云端供应商列表</div>,
    localModelSettings: <LocalModelSettings namespace="sample"
      identity={{ kind: 'personal', name: '示例', environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID() }} /> })

  const cloudTab = host.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!
  expect(cloudTab.textContent).toBe('云端模型')
  const cloudPanel = host.querySelector<HTMLElement>('.product-settings-cloud-panel')!
  const localPanel = host.querySelector<HTMLElement>('.product-settings-local-panel')!
  expect(cloudPanel.hidden).toBe(false)
  expect(localPanel.hidden).toBe(true)
  expect(localPanel.hasAttribute('inert')).toBe(true)

  // Keyboard ArrowRight switches to local tab, ArrowLeft switches back
  await act(async () => {
    cloudTab.focus()
    cloudTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  })
  expect(document.activeElement?.textContent).toBe('本地模型')
  expect(cloudPanel.hidden).toBe(true)
  expect(cloudPanel.hasAttribute('inert')).toBe(true)
  expect(localPanel.hidden).toBe(false)
  expect(localPanel.hasAttribute('inert')).toBe(false)
  expect(localPanel.querySelector('.st-section-title')).toBeNull()

  await click('配置本地模型')
  expect(host.textContent).not.toContain('隐藏的推荐说明')
  expect([...host.querySelectorAll('button')].some(item => item.textContent === '收起')).toBe(false)
  const details = host.querySelector<HTMLDetailsElement>('details.st-on-device-details')!
  expect(details.open).toBe(false)
  await act(async () => details.querySelector('summary')!.click())
  expect(details.open).toBe(true)
  expect(host.textContent).toContain('安装盘还差 0.01 GB')
  expect(host.textContent).toContain('默认安装盘可用 6.89 GB')
  const shortInstallBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '还差 0.01 GB')!
  expect(shortInstallBtn.disabled).toBe(true)

  await click('重新检测')
  expect(host.textContent).toContain('充足')
  expect(host.textContent).not.toContain('还差')
  expect(document.activeElement?.textContent).toBe('重新检测')
  expect(fetchProbe).toHaveBeenCalledTimes(2)

  await click('下载并配置')
  expect(fetchProbe).toHaveBeenCalledTimes(2)
  expect(host.textContent).toContain('2.00 GB / 5.70 GB')
  expect(host.querySelector('[role="progressbar"]')).not.toBeNull()
  await click('暂停')
  expect(host.textContent).toContain('已暂停下载')
  await click('继续下载')
  expect(host.textContent).toContain('2.00 GB / 5.70 GB')
  await click('取消')
  expect(commands).toEqual(['start', 'pause', 'resume', 'cancel'])
  expect(host.querySelector('[role="progressbar"]')).toBeNull()
  expect([...host.querySelectorAll('button')].some(item => item.textContent === '下载并配置')).toBe(true)

  // Switching back to cloud models keeps local detection state mounted
  await click('云端模型')
  expect(cloudPanel.hidden).toBe(false)
  expect(localPanel.hidden).toBe(true)
  await click('本地模型')
  expect(localPanel.hidden).toBe(false)
  expect(host.textContent).toContain('充足')
})

it('omits the model switcher bar when local model settings are unavailable', async () => {
  await render({ initialTab: 'models', modelSettings: <div className="product-personal-model">云端供应商列表</div> })
  expect(host.querySelector('[role="tablist"]')).toBeNull()
  expect(host.querySelector<HTMLElement>('.product-settings-cloud-panel')?.hidden).toBe(false)
})

it('uses the selected disk capacity and starts only after confirming the folder and clicking download', async () => {
  const initial = 'C:\\循阶', destination = 'D:\\课程模型'
  let path = initial, phase = 'idle'
  const commands: { action: string; path: string }[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body ?? '{}'))
    if (url.endsWith('/status')) return new Response(null, { status: 404 })
    if (url.endsWith('/probe')) return Response.json({ status: 'detected', cpu: '测试', graphics: [],
      memoryBytes: 16e9, freeMemoryBytes: 8e9, freeDiskBytes: 2e9,
      recommendation: { model: '示例', backend: 'CPU', reason: '测试', downloadBytes: 4e9, requiredDiskBytes: 8e9 } })
    if (url.endsWith('/folders')) {
      const current = input.path ?? path
      return Response.json({ path: current, parent: current.slice(0, 3), drives: ['C:\\', 'D:\\'],
        folders: current === initial ? ['课件'] : [], more: false, exists: true, freeBytes: current.startsWith('C:') ? 2e9 : 20e9 })
    }
    if (init.method === 'POST') {
      commands.push(input)
      if (input.action === 'location') path = input.path
      if (input.action === 'start') phase = 'downloading'
    }
    return Response.json({ phase, downloadedBytes: 0, totalBytes: 4e9, location: { path, freeBytes: path === initial ? 2e9 : 20e9 } })
  })
  await render({ initialTab: 'models', localModelSettings: <LocalModelSettings namespace="sample"
    identity={{ kind: 'personal', name: '测试', environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID() }} /> })
  await click('本地模型')
  await click('配置本地模型')
  expect(host.textContent).toContain('还差 6.00 GB')
  await click('更改位置')
  await click('课件')
  await click('取消选择')
  expect(commands).toEqual([])
  await click('更改位置')
  await act(async () => {
    const field = host.querySelector<HTMLLabelElement>('[aria-label="选择下载位置"] label')!.control!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, destination)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('打开')
  await click('使用此位置')
  expect(commands).toEqual([{ action: 'location', path: destination }])
  expect(host.querySelector('[aria-label="选择下载位置"]')).toBeNull()
  expect(host.textContent).toContain(destination)
  expect(host.textContent).toContain('可用 20.00 GB')
  await click('下载并配置')
  expect(commands.at(-1)).toEqual({ action: 'start', path: destination })
  expect(host.textContent).not.toContain('更改位置')
})

it('shows the connected local runtime and its actual limits when a hardware recommendation differs', async () => {
  vi.stubGlobal('fetch', async (url: string) => url.endsWith('/install') ? new Response(null, { status: 404 }) : Response.json(url.endsWith('/status')
    ? { modelId: 'wepocketmodel-4b', ready: true, backend: 'cuda', contextWindow: 4096, maxInputTokens: 3072, maxOutputTokens: 384, loadMs: 1080 }
    : { status: 'detected', cpu: 'Sample CPU', graphics: [], memoryBytes: 16000000000, freeMemoryBytes: 4000000000, freeDiskBytes: 10000000000,
      recommendation: { model: 'Other candidate', backend: 'CPU', reason: '样机', downloadBytes: 3000000000, requiredDiskBytes: 4000000000 } }))
  await render({ initialTab: 'models', localModelSettings: <LocalModelSettings namespace="sample"
    identity={{ kind: 'personal', name: '示例', environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID() }} /> })
  await click('本地模型')
  await click('配置本地模型')
  expect(host.textContent).toContain('WePocketModel 1.0 4B')
  expect(host.textContent).toContain('正在运行')
  expect(host.textContent).toContain('4,096 token')
  expect(host.textContent).not.toContain('Other candidate')
  expect(host.textContent).not.toContain('下载并配置')
})

it('checks the install state without probing hardware until configure is clicked on macOS', async () => {
  const requestedUrls: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    requestedUrls.push(url)
    if (url.endsWith('/install')) return new Response(null, { status: 404 })
    return Response.json({ status: 'unsupported', platform: 'darwin' })
  })
  const infoSpy = vi.spyOn(toast, 'info')
  await render({ initialTab: 'models', localModelSettings: <LocalModelSettings namespace="sample"
    identity={{ kind: 'personal', name: '示例', environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID() }} /> })
  await click('本地模型')
  await click('配置本地模型')
  expect(requestedUrls).toEqual(['/api/learning/models/on-device/install', '/api/learning/models/on-device/probe'])
  const status = host.querySelector('.product-settings-local-panel .st-on-device [role="status"]')
  expect(status?.textContent).toContain('暂不支持本地模型')
  expect(status?.textContent).toContain('Mac 端暂不支持配置本地模型')
  expect(infoSpy).toHaveBeenCalledTimes(1)
  expect(infoSpy).toHaveBeenCalledWith('Mac 端暂不支持配置本地模型', { id: 'on-device-model-unsupported' })
  expect([...host.querySelectorAll('button')].some(item => item.textContent === '下载并配置' || item.textContent === '配置本地模型')).toBe(false)
})

it('distinguishes account loading, failure and ready states', async () => {
  await render({ accountState: { status: 'loading' } })
  expect(host.textContent).toContain('正在读取当前学习空间')
  expect(host.querySelector('.product-settings-school')).toBeNull()

  const retry = vi.fn()
  await render({ accountState: { status: 'error', message: '学习服务暂时不可用。', onRetry: retry } })
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('账号信息暂时无法读取')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('学习服务暂时不可用。')
  await click('重新读取账号')
  expect(retry).toHaveBeenCalledOnce()

  await render({ accountState: { status: 'ready' }, schoolName: '示例学校',
    schoolControls: <button type="button">登录学校</button> })
  expect(host.textContent).toContain('当前学习空间')
  expect(host.textContent).toContain('示例学校')
  expect(host.textContent).toContain('登录学校')
})

it('keeps the account recovery action explainable while a retry is in flight', async () => {
  await render({ accountState: { status: 'error', message: '学习服务暂时不可用。', busy: true, onRetry: vi.fn() } })
  const retry = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '正在重新读取…')!
  expect(retry.disabled).toBe(true)
  expect(retry.getAttribute('aria-busy')).toBe('true')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('账号信息暂时无法读取')
})

it('gives Agent and model panes a shape to hold while the account is still arriving', async () => {
  await render({ accountState: { status: 'loading' } })
  await click('Agent 个性化')
  expect(host.textContent).not.toContain('正在读取个人设置')
  expect(host.querySelector('.settings-skeleton--agent')).toBeNull()
  await wait(320)
  expect(host.querySelector('.settings-skeleton--agent')).not.toBeNull()
  await click('模型')
  expect(host.textContent).not.toContain('正在读取个人设置')
  expect(host.querySelector('.settings-skeleton--models')).not.toBeNull()
})

it('gives the IM channel bindings their own tab after Agent personalization', async () => {
  await render({ channelsSettings: <div className="sample-channel-settings">通道绑定</div> })
  const nav = host.querySelector('nav[aria-label="设置导航"]')!
  expect([...nav.querySelectorAll('.st-nav-item')].map(item => item.textContent))
    .toEqual(['账户', '学生画像', 'Agent 个性化', 'IM 通道', '模型', '关于'])
  const tab = [...nav.querySelectorAll<HTMLButtonElement>('.st-nav-item')].find(item => item.textContent === 'IM 通道')!
  const pane = host.querySelector<HTMLElement>('#' + tab.getAttribute('aria-controls'))!
  expect(pane.hidden).toBe(true)
  expect(host.querySelector<HTMLElement>('[aria-labelledby$="-account-nav"]')?.textContent).not.toContain('通道绑定')

  await click('IM 通道')
  expect(host.querySelector('.product-settings-heading h1')?.textContent).toBe('IM 通道')
  expect(pane.hidden).toBe(false)
  expect(pane.textContent).toContain('通道绑定')

  await render({})
  expect(host.querySelector('nav[aria-label="设置导航"]')?.textContent).not.toContain('IM 通道')
  expect(host.querySelector('.product-settings-heading h1')?.textContent).toBe('账户')
})

it('keeps category headings concise and gives the portrait an empty state', async () => {
  await render()
  for (const label of ['账户', '学生画像', 'Agent 个性化', '模型', '关于']) {
    await click(label)
    expect(host.querySelector('.product-settings-heading h1')?.textContent).toBe(label)
    expect(host.querySelector('.product-settings-heading p')).toBeNull()
  }
  await click('学生画像')
  expect(host.textContent).toContain('还没有形成学生画像')
})

it('lets a non-student surface name its account space', async () => {
  await render({ accountState: { status: 'ready' }, spaceLabel: '教学空间',
    schoolName: '学校教学空间', schoolControls: <button type="button">学校登录</button> })
  expect(host.textContent).toContain('当前教学空间')
  expect(host.textContent).toContain('学校教学空间')
  expect(host.textContent).not.toContain('当前学习空间')
})

it('keeps school controls visible but inert in a read-only space', async () => {
  await render({ accountState: { status: 'ready' }, readOnly: true, isLocal: true,
    schoolControls: <button type="button">登录学校</button> })
  expect(host.textContent).toContain('当前学习空间为只读')
  const controls = host.querySelector<HTMLFieldSetElement>('.product-settings-school-controls')!
  expect(controls.disabled).toBe(true)
  expect(controls.hasAttribute('inert')).toBe(true)
  expect(host.querySelector<HTMLButtonElement>('.product-settings-school-controls button')?.matches(':disabled')).toBe(true)
})

it('hides the entire setup for a ready install, exposes a failed install retry, and returns setup after uninstall', async () => {
  let phase = 'ready'
  const actions: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/status')) return new Response(null, { status: 404 })
    if (url.endsWith('/probe')) return Response.json({ status: 'detected', cpu: 'CPU', graphics: [], memoryBytes: 100,
      freeMemoryBytes: 50, freeDiskBytes: 100, recommendation: null })
    if (init.method === 'POST') { actions.push(JSON.parse(String(init.body)).action); phase = 'ready' }
    return Response.json({ phase, downloadedBytes: 10, totalBytes: 10, ...(phase === 'failed' ? { error: '模型启动失败' } : {}) })
  })
  await act(async () => root.render(<LocalModelSettings namespace="visibility" identity={{ kind: 'personal', name: '示例',
    environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID() }} />))
  expect(host.querySelector('.st-on-device')).toBeNull()
  const refresh = () => act(async () => { window.dispatchEvent(new Event('xj:local-model-install-changed')) })
  phase = 'failed'
  await refresh()
  expect(host.textContent).toContain('模型启动失败')
  await click('重试下载')
  expect(actions).toEqual(['start'])
  expect(host.querySelector('.st-on-device')).toBeNull()
  phase = 'idle'
  await refresh()
  expect(host.textContent).toContain('配置本地模型')
})

it('asks before clearing retained model files and offers a retry if their disk was unavailable', async () => {
  const connectionId = crypto.randomUUID(), commands: unknown[] = []
  let phase = 'retained'
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/probe')) return Response.json({ status: 'detected', cpu: 'CPU', graphics: [], memoryBytes: 100, freeMemoryBytes: 50,
      freeDiskBytes: 100, recommendation: null })
    if (url.endsWith('/status')) return new Response(null, { status: 503 })
    if (init.method === 'POST') {
      const input = JSON.parse(String(init.body))
      commands.push(input)
      if (input.action === 'remove-retained-files') { phase = 'removing'; return new Response(null, { status: 503 }) }
      phase = 'idle'
    }
    return Response.json({ phase, totalBytes: 10, downloadedBytes: 10, ...(phase === 'retained' ? { retainedConnectionId: connectionId }
      : phase === 'removing' ? { error: '请连接原安装磁盘。' } : {}) })
  })
  await act(async () => root.render(<LocalModelSettings namespace="cleanup" identity={{ kind: 'personal', name: '示例',
    environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID() }} />))
  const confirm = (label: string) => act(async () => {
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('历史对话会保留')
    const button = [...dialog.querySelectorAll('button')].find(item => item.textContent === label)!
    button.click()
  })
  await click('删除模型文件'); await confirm('取消')
  expect(commands).toEqual([])
  await click('删除模型文件'); await confirm('删除')
  expect(host.textContent).toContain('请连接原安装磁盘')
  await click('重试删除')
  expect(commands).toEqual([{ action: 'remove-retained-files', connectionId }, { action: 'retry-removal' }])
  expect(host.textContent).not.toContain('重试删除')
})
