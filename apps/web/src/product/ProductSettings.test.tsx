// @vitest-environment jsdom
import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { composeStudentProfileDocument } from '@xunjie/contracts/learning-data'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ProductSettings, type ProductSettingsProps } from './ProductSettings'
import { ProductProfile } from './ProductProfile'
import { StudentProfileSettings } from './StudentProfileSettings'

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
  vi.unstubAllGlobals()
})

const click = async (label: string) => act(async () => {
  const button = [...host.querySelectorAll('button')].find(item => item.textContent === label)
  expect(button).toBeDefined()
  button!.click()
})
const renderSettings = async (props: Partial<ProductSettingsProps> = {}) => act(async () => {
  root.render(<ProductSettings accountName="未登录" schoolControls={null} modelSettings={null} {...props} />)
})

it('shows only student-visible profile content on first load and after refresh', async () => {
  const identity = { environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID(), name: '测试学生' }
  const courseId = crypto.randomUUID()
  const programmingId = crypto.randomUUID()
  const versionedView = (version: number) => {
    const metadata = { courseName: '数字逻辑', version, submissionLabel: '本机001' }
    const agent = '## 代码实现\n\n专业版专用内容。'
    const platform = `## 学生平台画像总览\n\n平台观察 ${version} [数字逻辑 本机001/L008]。\n\n## 能力主题 ${version}\n\n平台详情 ${version} [本机001/L009]。`
    const course = `# 课程学习总览\n\n课程观察 ${version} [本机001/L010]。\n\n## 实践主题 ${version}\n\n课程详情 ${version} [本机001/L011、L012]。`
    const withProfessional = (student: string) => version === 1
      ? `${student}\n\n<!-- XUNJIE_AGENT_PROFILE_START -->\n\n${agent}`
      : composeStudentProfileDocument({ agent, student })
    return {
      platform: { ...metadata, markdown: withProfessional(platform) },
      courses: [{ ...metadata, courseId, markdown: withProfessional(course) },
        ...(version === 1 ? [] : [{ ...metadata, courseId: programmingId, courseName: '程序设计', markdown: '# 课程学习总览\n\n能用测试验证边界条件。' }])],
    }
  }
  let view = versionedView(1)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/learning/student-profiles') return Response.json(view)
    if (url === '/api/learning/student-profile-settings') return Response.json(null)
    if (url === '/api/learning/models/connections') return Response.json([])
    throw new Error(`Unexpected request: ${url}`)
  }))
  await renderSettings({ initialTab: 'portrait', portraitSettings: <StudentProfileSettings
    personal={{ ...identity, kind: 'personal' }} school={{ key: 'school:' + crypto.randomUUID(), identity: { ...identity, kind: 'school' } }}
    namespace="portrait-test" onOpenModels={() => {}} /> })

  expect(host.textContent).toContain('平台观察 1。')
  expect(host.textContent).not.toContain('从课程提交中回看你的学习方式')
  const platformToggle = host.querySelector<HTMLButtonElement>('button[aria-label="平台画像分点"]')!
  expect(platformToggle.textContent).toBe('')
  expect(platformToggle.getAttribute('aria-expanded')).toBe('false')
  await act(async () => platformToggle.click())
  expect(platformToggle.getAttribute('aria-expanded')).toBe('true')
  const cards = host.querySelector<HTMLUListElement>('[aria-label="有画像的课程"]')!
  expect(cards.querySelectorAll('button')).toHaveLength(1)
  expect(host.textContent).not.toContain('课程观察 1')
  await click('数字逻辑')
  expect(cards.hidden).toBe(true)
  expect(document.activeElement?.textContent).toBe('数字逻辑')
  expect(host.textContent).toContain('课程观察 1。')
  const courseToggle = host.querySelector<HTMLButtonElement>('button[aria-label="课程画像分点"]')!
  expect(courseToggle.textContent).toBe('')
  expect(courseToggle.getAttribute('aria-expanded')).toBe('false')
  expect(host.textContent).not.toContain('代码实现')
  view = versionedView(2)
  await click('刷新画像')
  expect(host.textContent).toContain('平台观察 2。')
  expect(host.textContent).toContain('课程观察 2。')
  expect(host.textContent).not.toMatch(/观察 1|详情 2|专业版|学生可见版|代码实现|本机001\/L|第\s*\d+\s*版|自动生成画像|将本次学习日志和相关历史材料发送给所选模型/)
  expect(host.querySelector('[role="combobox"][aria-label="画像分析模型"]')).not.toBeNull()
  await act(async () => courseToggle.click())
  expect(courseToggle.getAttribute('aria-expanded')).toBe('true')
  await click('实践主题 2')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('课程详情 2。')
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('本机001/L011')
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('专业版专用内容')
  expect(view.courses[0]?.markdown).toContain('[本机001/L011、L012]')
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="关闭画像详情"]')!.click())
  await act(async () => courseToggle.click())
  expect(courseToggle.getAttribute('aria-expanded')).toBe('false')
  await click('返回课程列表')
  expect(cards.hidden).toBe(false)
  expect(cards.querySelectorAll('button')).toHaveLength(2)
  expect(document.activeElement?.textContent).toBe('数字逻辑')
  expect(host.textContent).not.toContain('课程观察 2')
  await click('程序设计')
  expect(host.textContent).toContain('能用测试验证边界条件。')
  expect(host.textContent).not.toContain('课程观察 2')
})

it('keeps model drafts and pending operations mounted through category switches and parent updates', async () => {
  let mounts = 0, unmounts = 0, finish: () => void = () => {}
  const completion = new Promise<void>(resolve => { finish = resolve })
  function Models() {
    const [status, setStatus] = useState('等待检查')
    useEffect(() => { mounts++; return () => { unmounts++ } }, [])
    return <><input aria-label="模型草稿" defaultValue="" />
      <button type="button" onClick={() => { void completion.then(() => setStatus('检查已完成')) }}>检查</button>
      <output>{status}</output></>
  }
  await renderSettings({ initialTab: 'models', modelSettings: <Models /> })
  const draft = host.querySelector<HTMLInputElement>('[aria-label="模型草稿"]')!
  draft.value = '未保存的模型地址'
  await click('检查')
  await click('账户')
  const models = draft.closest<HTMLElement>('.product-settings-pane')!
  expect(models.hidden).toBe(true)
  expect(models.hasAttribute('inert')).toBe(true)
  await act(async () => { finish(); await completion })
  await renderSettings({ initialTab: 'models', accountName: '已核对的身份', modelSettings: <Models /> })
  expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('账户')
  await click('模型')
  expect(host.querySelector('[aria-label="模型草稿"]')).toBe(draft)
  expect(draft.value).toBe('未保存的模型地址')
  expect(models.hidden).toBe(false)
  expect(models.hasAttribute('inert')).toBe(false)
  expect(models.textContent).toContain('检查已完成')
  expect({ mounts, unmounts }).toEqual({ mounts: 1, unmounts: 0 })
})

it('supports school sign-in without an identity or models, preserving the supplied form and callbacks', async () => {
  const login = vi.fn()
  await renderSettings({ initialTab: 'account',
    schoolControls: <form onSubmit={event => { event.preventDefault(); login(new FormData(event.currentTarget).get('account')) }}>
      <label>学校账号<input name="account" /></label><button type="submit">登录此学校</button>
    </form> })
  const account = host.querySelector<HTMLInputElement>('[name="account"]')!
  account.value = 'school-user'
  await click('模型')
  expect(host.querySelector('.product-settings-model')?.textContent).toContain('个人设置暂不可用')
  await click('账户')
  expect(host.querySelector('[name="account"]')).toBe(account)
  await click('登录此学校')
  expect(login).toHaveBeenCalledWith('school-user')
})

it('shows only the supplied profile identity and restores focus after Escape', async () => {
  const trigger = document.createElement('button')
  document.body.append(trigger)
  trigger.focus()
  const onClose = vi.fn(() => root.render(null))
  await act(async () => root.render(<ProductProfile accountName="真实身份" schoolName="真实学校" onClose={onClose} onSettings={() => {}} />))
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.textContent).toContain('真实身份')
  expect(dialog.querySelector('dl')?.textContent).toBe('学校真实学校')
  expect(dialog.textContent).toContain('暂无画像信息')
  expect(dialog.textContent).not.toMatch(/学习进度|编辑资料|学号|学期/)
  expect(dialog.contains(document.activeElement)).toBe(true)
  await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(onClose).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(trigger)
  trigger.remove()
})

it('opens student portrait settings from the platform overview in personal profile', async () => {
  const identity = { environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(),
    principalId: crypto.randomUUID(), name: '测试学生', kind: 'school' as const }
  const profileSource = { identity, key: 'school:' + crypto.randomUUID(), namespace: 'profile-test' }
  const metadata = { courseName: '数字逻辑', version: 2, submissionLabel: '本机002' }
  const request = vi.fn(async () => Response.json({
    platform: { ...metadata, markdown: composeStudentProfileDocument({
      agent: '## 学习观察\n\n专业版内容。',
      student: '## 学生平台画像总览\n\n能结合反馈修正推导 [本机002/L013]。\n\n## 逻辑推理\n\n能力详情。',
    }) },
    courses: [{ ...metadata, courseId: crypto.randomUUID(), markdown: '## 课程学习总览\n\n课程观察。' }],
  }))
  vi.stubGlobal('fetch', request)
  const openPortrait = vi.fn()
  await act(async () => root.render(<ProductProfile accountName="测试学生" profileSource={profileSource}
    onClose={() => {}} onSettings={() => {}} onOpenPortrait={openPortrait} />))

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.textContent).toContain('能结合反馈修正推导。')
  expect(dialog.textContent).not.toMatch(/专业版内容|能力详情|课程观察|L013/)
  expect(request).toHaveBeenCalledWith('/api/learning/student-profiles', expect.anything())
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[aria-label="查看完整学生画像"]')!.click())
  expect(openPortrait).toHaveBeenCalledOnce()
})

it('hides tabs that do not belong to the current surface and falls back to account', async () => {
  await renderSettings({ initialTab: 'portrait', hiddenTabs: ['portrait'] })
  expect(host.querySelector('nav[aria-label="设置导航"]')?.textContent).not.toContain('学生画像')
  expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('账户')
  await click('关于')
  expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('关于')
})

it('opens the guide from its own navigation action without switching panes', async () => {
  const onReplayGuide = vi.fn()
  await renderSettings({ initialTab: 'about', onReplayGuide })
  expect(host.querySelector('nav[aria-label="设置导航"]')?.textContent).toContain('使用引导')
  expect(host.querySelector('nav[aria-label="设置导航"] [aria-current="page"] svg[data-icon="badge-info"]')).not.toBeNull()
  expect(host.querySelector('nav[aria-label="设置导航"] svg[data-icon="sprout"]')).not.toBeNull()
  expect(host.querySelector('.product-settings-guide-tab svg[data-icon="guide-compass"]')).not.toBeNull()
  await click('使用引导')
  expect(onReplayGuide).toHaveBeenCalledOnce()
  expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('关于')
})

const stubDesktopBridge = (bridge: Record<string, unknown>) => {
  Object.assign(window, { xunjieDesktop: bridge })
  return () => { delete (window as { xunjieDesktop?: unknown }).xunjieDesktop }
}

it('shows the desktop version and turns a newer release into a download link', async () => {
  const restore = stubDesktopBridge({
    appInfo: vi.fn(async () => ({ version: '0.1.0' })),
    checkUpdate: vi.fn(async () => ({ status: 'available', currentVersion: '0.1.0', latestVersion: '0.1.1',
      pageUrl: 'https://github.com/paher-din/XunJie/releases/tag/v0.1.1' })),
  })
  try {
    await renderSettings({ initialTab: 'about' })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(host.textContent).toContain('v0.1.0')
    await click('检查更新')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const link = host.querySelector<HTMLAnchorElement>('a[href="https://github.com/paher-din/XunJie/releases/tag/v0.1.1"]')
    expect(link?.textContent).toContain('下载 v0.1.1')
    expect(link?.target).toBe('_blank')
    expect(host.textContent).toContain('有新版本可用')
  } finally { restore() }
})

it('keeps the version section in place while the desktop version is still loading', async () => {
  let resolveInfo: (value: { version: string }) => void = () => {}
  const restore = stubDesktopBridge({
    appInfo: () => new Promise(resolve => { resolveInfo = resolve }),
    checkUpdate: vi.fn(),
  })
  try {
    await renderSettings({ initialTab: 'about' })
    expect(host.querySelector('.product-settings-version-row')).not.toBeNull()
    expect(host.textContent).toContain('当前版本')
    expect(host.textContent).toContain('读取中…')
    await act(async () => {
      resolveInfo({ version: '0.1.0' })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(host.textContent).toContain('v0.1.0')
  } finally { restore() }
})

it('reports that the desktop app is already current', async () => {
  const restore = stubDesktopBridge({
    appInfo: vi.fn(async () => ({ version: '0.1.1' })),
    checkUpdate: vi.fn(async () => ({ status: 'current', currentVersion: '0.1.1', latestVersion: '0.1.1',
      pageUrl: 'https://github.com/paher-din/XunJie/releases/tag/v0.1.1' })),
  })
  try {
    await renderSettings({ initialTab: 'about' })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await click('检查更新')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(host.textContent).toContain('已是最新版本')
    expect(host.querySelector('a.outline')).toBeNull()
  } finally { restore() }
})
