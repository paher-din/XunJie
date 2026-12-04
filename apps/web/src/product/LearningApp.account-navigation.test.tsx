// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { transferableAbortController } from 'node:util'
import { act, useImperativeHandle, type ReactNode, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import type { ActivityWorkspaceHandle } from './ActivityWorkspace'
import { LearningApp } from './LearningApp'
import { toast } from '@xunjie/ui/feedback'

vi.mock('../lib/theme', () => ({ THEME_OPTIONS: [{ value: 'system', label: '跟随系统' }],
  setThemePreference: vi.fn(), useTheme: () => ({ preference: 'system', resolved: 'light' }) }))
vi.mock('./PersonalModelSettings', () => ({ PersonalModelSettings: () => null }))
vi.mock('./ModelSelection', () => ({ useModelSelection: () => ({}) }))
vi.mock('./ActivityReferences', () => ({ ActivityReferences: ({ children }: { children: ReactNode }) => children,
  CourseMaterialReferences: () => null, CourseRequirementsReference: () => null }))
function Workspace({ activity, workspaceRef }: { activity: LearningActivity; workspaceRef: RefObject<ActivityWorkspaceHandle | null> }) {
  useImperativeHandle(workspaceRef, () => ({ leave: async () => { if (rejectLeave) throw new Error('保护失败') } }))
  return <h1 data-testid="workspace" data-status={activity.status}>{activity.course?.taskTitle ?? activity.question}</h1>
}
vi.mock('./ActivityPage', () => ({ ActivityPage: (props: Parameters<typeof Workspace>[0]) => <Workspace {...props} /> }))

const personal: SpaceIdentity = { environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID(), kind: 'personal', name: '个人学习空间' }
const school: SpaceIdentity = { environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID(), kind: 'school', name: '学校学习空间' }
const courseId = crypto.randomUUID(), schoolKey = 'school:connection'
const activity = (identity: SpaceIdentity, question: string): LearningActivity => ({ activityId: crypto.randomUUID(), identity,
  target: { environmentId: identity.environmentId, serviceId: crypto.randomUUID(), version: 1 }, question, goal: '', references: [], status: 'open', createdAt: '2026-01-01T00:00:00.000Z' })
const personalActivity = activity(personal, '个人自主学习')
const schoolActivity: LearningActivity = { ...activity(school, '课程提问'), course: { associationId: crypto.randomUUID(), courseId,
  courseName: '学校课程', taskId: crypto.randomUUID(), taskTitle: '学校任务', releaseId: crypto.randomUUID(), contentDigest: 'a'.repeat(64),
  objectives: ['学习目标'], requirements: '任务要求', materials: [], starterWorks: [], capabilities: [], helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } } }
const session = (title: string): AgentSession => ({ sessionId: crypto.randomUUID(), requestId: crypto.randomUUID(), identity: personal, scenario: 'student-assistant', title,
  owner: { version: 1, connectionId: crypto.randomUUID(), installationId: crypto.randomUUID(), target: { environmentId: personal.environmentId, serviceId: crypto.randomUUID(), endpoint: 'https://agent.example.test', unit: 'teaching-agent', protocolVersion: 1, capabilities: ['agent.sessions.v2'] } },
  state: 'ready', pinned: false, archived: false, deleted: false, createdAt: '2026-11-13T00:00:00.000Z', updatedAt: '2026-11-13T00:00:00.000Z', readyAt: '2026-11-13T00:00:00.000Z' })
let sessionItems: AgentSession[]
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
let host: HTMLDivElement, root: Root, connected: boolean, offline: boolean, schoolOffline: boolean, rejectLeave: boolean
let legacyContext: boolean, explicitUnbound: boolean, currentSchoolKey: string
let reads: Array<{ route: string; space?: string }>, creates: string[], holdSchool: Promise<void> | undefined, finishSchool: (() => void) | undefined
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const click = async (text: string) => act(async () => {
  const item = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text)
  expect(item, text).toBeDefined(); item!.click(); await settle()
})
const clickSelector = async (selector: string) => act(async () => { host.querySelector<HTMLButtonElement>(selector)!.click(); await settle() })
const mount = async () => act(async () => { root.render(<LearningApp />); await settle(); await settle() })
const remount = async () => { await act(async () => root.unmount()); root = createRoot(host); await mount() }
const accountLabel = () => host.querySelector('.account-pill .account-name')?.textContent
const fill = async (text: string) => {
  let input: HTMLTextAreaElement | null = null
  for (let attempt = 0; attempt < 40; attempt++) {
    await act(settle)
    input = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="向 Agent 提问"]')
    if (input) break
  }
  expect(input).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
    input!.dispatchEvent(new Event('input', { bubbles: true })); await settle()
  })
  for (let attempt = 0; attempt < 40; attempt++) {
    const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="向 Agent 提问"]')
    const send = host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')
    if (field?.value === text && send && !send.disabled) return
    await act(settle)
  }
  expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="向 Agent 提问"]')?.value).toBe(text)
  expect(host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(false)
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  const abort = transferableAbortController()
  vi.stubGlobal('AbortController', abort.constructor); vi.stubGlobal('AbortSignal', abort.signal.constructor)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('Image', class { src = ''; decode() { return Promise.resolve() } })
  vi.spyOn(window, 'open').mockReturnValue(null)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  localStorage.clear(); sessionStorage.clear(); history.replaceState(null, '', '/?space=personal')
  connected = true; currentSchoolKey = schoolKey; offline = false; schoolOffline = false; rejectLeave = false; legacyContext = false; explicitUnbound = false
  sessionItems = [session('个人普通对话')]; reads = []; creates = []; holdSchool = undefined; finishSchool = undefined
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit = {}) => {
    const route = url.replace('/api/learning/', ''), space = (options.headers as Record<string, string>)?.['x-xj-space']
    reads.push({ route, space })
    if (offline) throw new TypeError('offline')
    if (route === 'context') return response({ clientNamespace: 'account-navigation', profile: 'local',
      ...(!legacyContext ? { account: connected && !explicitUnbound ? { key: currentSchoolKey, accountName: 'Robert', schoolName: '示例大学' } : null } : {}),
      identities: [{ key: 'personal', identity: personal }, ...(connected ? [{ key: currentSchoolKey, identity: school }] : [])] })
    if (route === 'member-permissions') return response({ canManageCourses: false })
    if (space === currentSchoolKey) {
      if (schoolOffline) return response({ error: 'unavailable' }, 503)
      await holdSchool
    }
    if (route === 'agent-sessions/start' && options.method === 'POST') {
      creates.push(space!)
      const { create, input } = JSON.parse(String(options.body))
      const value = { ...session(create.title), ...create }
      sessionItems.push(value)
      return response({ session: value, receipt: { sessionId: create.sessionId, requestId: input.requestId,
        inputId: crypto.randomUUID(), turnId: crypto.randomUUID(), inputDigest: 'a'.repeat(64) } })
    }
    if (route === 'agent-sessions') return response({ items: sessionItems })
    if (route.startsWith('agent-sessions/')) {
      const [, sessionId, suffix] = route.split('/')
      if (suffix?.startsWith('conversation')) return response({ sessionId, lastSeq: 0, messages: [], inputs: [], runs: [], waits: [], tools: [], workspaces: [] })
      if (suffix === 'materials' || suffix === 'pdf') return response([])
      if (suffix === 'requests') return response(null)
      if (suffix === 'inputs') return response({ sessionId, requestId: JSON.parse(String(options.body)).requestId, inputId: crypto.randomUUID(), runId: crypto.randomUUID(), inputDigest: 'a'.repeat(64) })
      return response(sessionItems.find(item => item.sessionId === sessionId) ?? { error: 'missing' }, sessionItems.some(item => item.sessionId === sessionId) ? 200 : 404)
    }
    if (route === 'skills') return response({ skills: [] })
    if (route === 'activities' && options.method === 'POST') {
      creates.push(space!); return response({ ...personalActivity, question: JSON.parse(options.body as string).question })
    }
    if (route === 'activities?view=home') return response({ activities: [personalActivity], projectTitles: { [personalActivity.activityId]: '自主学习项目标题' } })
    if (route === 'activities') return response(space === currentSchoolKey ? [schoolActivity] : [personalActivity])
    if (route === 'activities/' + schoolActivity.activityId) return response(schoolActivity)
    if (route === 'activities/' + personalActivity.activityId) return response(personalActivity)
    if (route.startsWith('receipts/')) return response(null)
    if (route === 'courses') return response({ courses: [{ courseId, name: '学校课程', tasks: [] }] })
    if (route === 'client/start') { expect(connected).toBe(false); return response({ requestId: crypto.randomUUID(), authorizationUrl: 'https://school.example.edu/authorize' }) }
    if (route === 'client/connect') { expect(connected).toBe(false); connected = true; currentSchoolKey = 'school:reconnected'; return response({ connectionId: 'reconnected' }) }
    if (route === 'client/complete') { connected = true; currentSchoolKey = 'school:reconnected'; return response({ connectionId: 'reconnected' }) }
    if (route === 'connections/revoke') { connected = false; return response({}) }
    throw new Error('Unexpected route ' + route)
  }))
})
afterEach(async () => {
  await act(async () => { finishSchool?.(); await settle(); root.unmount() })
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  toast.dismiss(); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('updates the school workspace when the reopen receipt arrives after entering from a course', async () => {
  const fetchMock = vi.mocked(fetch)
  const originalFetch = fetchMock.getMockImplementation()!
  const closed = { ...schoolActivity, status: 'closed' }
  const binding = schoolActivity.course!
  const course = { courseId, name: binding.courseName, tasks: [{
    taskId: binding.taskId, title: binding.taskTitle, summary: '',
    releases: [{ releaseId: binding.releaseId, contentDigest: binding.contentDigest,
      objectives: binding.objectives, publishedAt: schoolActivity.createdAt }],
  }] }
  let acknowledge!: () => void
  const pendingReceipt = new Promise<void>(resolve => { acknowledge = resolve })
  const writes: Array<{ space?: string; activityId: string; status: string }> = []
  fetchMock.mockImplementation(async (...args) => {
    const route = String(args[0]), options = args[1]
    const space = (options?.headers as Record<string, string>)?.['x-xj-space']
    if (route === '/api/learning/activity-status') {
      const { activityId, status } = JSON.parse(String(options?.body))
      writes.push({ space, activityId, status })
      await pendingReceipt
      return response(schoolActivity)
    }
    if (space === schoolKey && route === '/api/learning/activities') return response([closed])
    if (space === schoolKey && route === '/api/learning/activities/' + schoolActivity.activityId) return response(closed)
    if (space === schoolKey && route === '/api/learning/courses') return response({ courses: [course] })
    return originalFetch(...args)
  })
  const choose = (label: string) => act(async () => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(element => element.textContent === label)
    expect(item, label).toBeDefined()
    item!.click()
    await settle()
  })
  try {
    history.replaceState(null, '', '/?space=' + schoolKey + '&course=' + courseId)
    await mount()
    await act(() => vi.dynamicImportSettled())
    await clickSelector('[aria-label="管理活动：学校任务"]')
    await choose('重新开始活动')
    expect(new URLSearchParams(location.search).get('course')).toBe(courseId)
    expect(writes).toEqual([{ space: schoolKey, activityId: schoolActivity.activityId, status: 'open' }])
    await clickSelector('[aria-label="管理活动：学校任务"]')
    await choose('打开活动')
    expect(new URLSearchParams(location.search).get('course')).toBe(courseId)
    expect(host.querySelector('[data-testid="workspace"]')?.getAttribute('data-status')).toBe('closed')
    await act(async () => { acknowledge(); await settle() })
    expect(host.querySelector('[data-testid="workspace"]')?.getAttribute('data-status')).toBe('open')
  } finally {
    acknowledge()
  }
})

it('keeps the bound account across filtering, school entry, personal Agent, settings, profile, refresh and offline reopening', async () => {
  await mount()
  expect(accountLabel()).toBe('Robert')
  expect(host.textContent).toContain('学校课程')
  const search = location.search, beforeFilter = reads.length
  await click('个人')
  expect(host.querySelector('[data-activity-id="' + personalActivity.activityId + '"]')).not.toBeNull()
  expect(location.search).toBe(search); expect(reads).toHaveLength(beforeFilter)
  await click('学校')
  await clickSelector('[data-course-id="' + courseId + '"]')
  expect(new URLSearchParams(location.search).get('space')).toBe(schoolKey)
  expect(new URLSearchParams(location.search).get('course')).toBe(courseId)
  expect(accountLabel()).toBe('Robert')
  await click('Agent 对话')
  expect(new URLSearchParams(location.search).get('space')).toBe('personal')
  expect(host.querySelector('[data-conversation-id]')?.textContent).toContain('个人普通对话')
  expect(accountLabel()).toBe('Robert')
  await remount(); expect(accountLabel()).toBe('Robert')
  await clickSelector('button[aria-label="设置与帮助"]')
  expect(host.querySelector('.product-settings-current')?.textContent).toContain('Robert')
  expect(host.querySelector('.product-settings-current')?.textContent).toContain('示例大学')
  expect(host.textContent).not.toContain('切换到个人空间')
  await click('首页')
  await clickSelector('.account-pill'); await click('个人资料')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Robert')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('示例大学')
  await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle() })
  offline = true
  await remount(); expect(accountLabel()).toBe('Robert')
})

it('reserves the workspace layout while a deep-linked activity is still loading', async () => {
  holdSchool = new Promise(resolve => { finishSchool = resolve })
  history.replaceState(null, '', '/?space=' + schoolKey + '&activity=' + schoolActivity.activityId)
  await mount()
  expect(host.querySelector('.product-shell')?.classList.contains('immersive')).toBe(true)
  expect(host.querySelector('[data-testid="workspace"]')).toBeNull()
  await act(async () => { finishSchool?.(); await settle(); await settle() })
  expect(host.querySelector('[data-testid="workspace"]')).not.toBeNull()
  expect(host.querySelector('.product-shell')?.classList.contains('immersive')).toBe(true)
})

it('shares initial list reads and shows loaded content immediately across home and Agent navigation', async () => {
  await mount()
  const listReads = () => reads.filter(item => ['activities', 'activities?view=home', 'courses'].includes(item.route))
  expect(listReads().filter(item => item.route === 'activities?view=home' && item.space === 'personal')).toHaveLength(1)
  expect(listReads().filter(item => item.route === 'activities' && item.space === schoolKey)).toHaveLength(1)
  expect(listReads().filter(item => item.route === 'courses')).toHaveLength(1)
  const count = listReads().length
  expect(reads.filter(item => item.route === 'member-permissions')).toHaveLength(1)
  expect(reads.filter(item => item.route === 'manage/course-catalog')).toHaveLength(0)
  expect(reads.some(item => item.route === 'agent-sessions' || item.route.endsWith('/project'))).toBe(false)
  await click('个人')
  expect(host.textContent).toContain('自主学习项目标题')
  await click('Agent 对话')
  expect(host.querySelector('[data-conversation-id]')?.textContent).toContain('个人普通对话')
  await click('首页')
  expect(host.textContent).toContain('学校课程')
  expect(host.textContent).not.toContain('正在读取学校课程')
  expect(listReads()).toHaveLength(count)
})

it('opens an activity without waiting for its slower activity list', async () => {
  history.replaceState(null, '', '/?space=personal&view=agent&activity=' + personalActivity.activityId)
  const original = vi.mocked(fetch).getMockImplementation()!
  let finish!: () => void
  const held = new Promise<void>(resolve => { finish = resolve })
  vi.mocked(fetch).mockImplementation(async (...args) => {
    if (String(args[0]).startsWith('/api/learning/activities?')) await held
    return original(...args)
  })
  try {
    await mount()
    expect(host.querySelector('[data-testid="workspace"]')?.textContent).toBe('个人自主学习')
  } finally { await act(async () => { finish(); await settle() }) }
})

it('refreshes session history on a later visit when another window has added a conversation', async () => {
  await mount()
  sessionItems.push(session('其他窗口新增的对话'))
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000)
  await click('Agent 对话')
  expect(host.textContent).toContain('其他窗口新增的对话')
})

it('defers a hidden activity when entering settings directly', async () => {
  history.replaceState(null, '', '/?space=personal&view=agent&activity=' + personalActivity.activityId + '&settings=models')
  await mount()
  expect(reads.some(item => item.route === 'activities/' + personalActivity.activityId)).toBe(false)
  expect(host.querySelector('[data-testid="workspace"]')).toBeNull()
  await click('首页')
  expect(new URLSearchParams(location.search).get('settings')).toBeNull()
})

it('reuses recently verified activity metadata when reopening its workspace', async () => {
  history.replaceState(null, '', '/?space=personal&view=agent&activity=' + personalActivity.activityId)
  await mount()
  expect(host.querySelector('[data-testid="workspace"]')?.textContent).toBe('个人自主学习')
  const activityReads = () => reads.filter(item => item.route === 'activities/' + personalActivity.activityId)
  expect(activityReads()).toHaveLength(1)
  await click('首页')
  await click('个人')
  await clickSelector('[data-activity-id="' + personalActivity.activityId + '"]')
  expect(host.querySelector('[data-testid="workspace"]')?.textContent).toBe('个人自主学习')
  expect(activityReads()).toHaveLength(1)
})

it('opens the school activity through its own source and protects it before opening the personal Agent', async () => {
  await mount()
  await clickSelector('.db-continue button')
  expect(host.querySelector('[data-testid="workspace"]')?.textContent).toBe('学校任务')
  expect(new URLSearchParams(location.search).get('space')).toBe(schoolKey)
  rejectLeave = true
  // Immersive workspaces hide navigation but use the same shell callbacks.
  await click('Agent 对话')
  expect(new URLSearchParams(location.search).get('space')).toBe(schoolKey)
  expect(host.querySelector('[data-testid="workspace"]')?.textContent).toBe('学校任务')
  rejectLeave = false
  await click('Agent 对话')
  await fill('个人问题')
  await clickSelector('[aria-label="发送消息"]')
  expect(creates).toEqual(['personal'])
  expect(accountLabel()).toBe('Robert')
})

it('keeps personal learning available when school reads fail and clears late school data on unbinding', async () => {
  schoolOffline = true
  await mount()
  expect(accountLabel()).toBe('Robert')
  await click('个人')
  expect(host.querySelector('[data-activity-id="' + personalActivity.activityId + '"]')).not.toBeNull()
  schoolOffline = false
  holdSchool = new Promise(resolve => { finishSchool = resolve })
  await remount()
  await clickSelector('[aria-label="设置与帮助"]')
  // The revoke itself must complete while the stale list read remains in flight.
  holdSchool = undefined
  await vi.waitFor(() => expect(document.querySelector('[aria-label="学校登录"]')?.textContent).toContain('退出登录'))
  await click('退出登录'); await click('确认退出登录')
  expect(accountLabel()).toBe('本地学习空间')
  await act(async () => { finishSchool!(); await settle() })
  await click('首页')
  expect(host.textContent).not.toContain('学校课程')
  await click('学校')
  expect(host.textContent).toContain('尚未登录学校')
  await click('个人')
  expect(host.textContent).toContain('个人自主学习')
})

it('rejects an old school deep link without selecting a different school account', async () => {
  history.replaceState(null, '', '/?space=school:old&activity=' + schoolActivity.activityId)
  await mount()
  expect(accountLabel()).toBe('Robert')
  expect(host.querySelector('[data-testid="workspace"]')).toBeNull()
  expect(host.textContent).toContain('登录原账号后打开')
  expect(reads.some(item => item.space === 'school:old')).toBe(false)
  expect(reads.some(item => item.route === 'activities/' + schoolActivity.activityId)).toBe(false)
})

it('reopens a known old activity after the same account rebinds, using its current connection', async () => {
  sessionStorage.setItem(`xj.works-activity.account-navigation.school:old.${schoolActivity.activityId}`, JSON.stringify(schoolActivity))
  history.replaceState(null, '', '/?space=school:old&activity=' + schoolActivity.activityId)
  await mount()
  expect(accountLabel()).toBe('Robert')
  expect(host.querySelector('[data-testid="workspace"]')).not.toBeNull()
  expect(reads.some(item => item.space === 'school:old')).toBe(false)
  expect(reads.some(item => item.route === 'activities/' + schoolActivity.activityId && item.space === schoolKey)).toBe(true)
})

it('does not reuse an old activity link for a different school principal', async () => {
  sessionStorage.setItem(`xj.works-activity.account-navigation.school:old.${schoolActivity.activityId}`,
    JSON.stringify({ ...schoolActivity, identity: { ...schoolActivity.identity, principalId: crypto.randomUUID() } }))
  history.replaceState(null, '', '/?space=school:old&activity=' + schoolActivity.activityId)
  await mount()
  expect(host.querySelector('[data-testid="workspace"]')).toBeNull()
  expect(reads.some(item => item.route === 'activities/' + schoolActivity.activityId)).toBe(false)
})

it('keeps a single bound school available for legacy context and falls back to local after disconnecting', async () => {
  legacyContext = true
  await mount(); expect(accountLabel()).toBe('学校学习空间')
  legacyContext = false; explicitUnbound = true; connected = false; reads = []
  await remount(); expect(accountLabel()).toBe('本地学习空间')
  expect(reads.some(item => item.space === schoolKey)).toBe(false)
  await click('学校'); expect(host.textContent).toContain('尚未登录学校')
})

it('logs out from settings and logs in again without losing local drafts', async () => {
  const localDraftKey = `xj.course-activity-request.account-navigation.${school.environmentId}.${school.spaceId}.${school.principalId}`
  const pendingCourse = JSON.stringify({ requestId: crypto.randomUUID(), releaseId: schoolActivity.course!.releaseId })
  localStorage.setItem(localDraftKey, pendingCourse)
  await mount()
  await clickSelector('[aria-label="设置与帮助"]')
  await click('退出登录')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('本机数据会保留')
  await click('确认退出登录')
  expect(accountLabel()).toBe('本地学习空间')
  expect(connected).toBe(false)
  expect(localStorage.getItem(localDraftKey)).toBe(pendingCourse)
  await click('登录学校')
  expect(host.querySelector('#fr-school-endpoint')).not.toBeNull()
  await act(async () => {
    const input = host.querySelector<HTMLInputElement>('#fr-school-endpoint')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'https://school.example.edu')
    input.dispatchEvent(new Event('input', { bubbles: true })); await settle()
  })
  await act(async () => {
    const input = host.querySelector<HTMLInputElement>('#fr-school-account')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'student-one')
    input.dispatchEvent(new Event('input', { bubbles: true })); await settle()
  })
  await act(async () => {
    const input = host.querySelector<HTMLInputElement>('#fr-school-password')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'synthetic-passphrase')
    input.dispatchEvent(new Event('input', { bubbles: true })); await settle()
  })
  await click('登录')
  expect(accountLabel()).toBe('Robert')
  expect(localStorage.getItem(localDraftKey)).toBe(pendingCourse)
  await click('首页')
  expect(host.textContent).toContain('学校课程')
  expect(host.querySelector('.db-continue h3')?.textContent).toBe('学校任务')
  await clickSelector('.db-continue button')
  expect(host.querySelector('[data-testid="workspace"]')?.textContent).toBe('学校任务')
  expect(new URLSearchParams(location.search).get('space')).toBe('school:reconnected')
})

it('unbinds the school from the account menu after confirmation', async () => {
  await mount()
  await clickSelector('.account-pill')
  expect([...host.querySelectorAll('.account-menu button')].map(item => item.textContent?.trim())).toContain('退出登录')
  await click('退出登录')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('退出后，将无法在此访问')
  await click('确认退出登录')
  expect(accountLabel()).toBe('本地学习空间')
  expect(connected).toBe(false)
})
