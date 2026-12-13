// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import type { AgentConversation } from '@xunjie/contracts/agent-service'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Toaster } from '@xunjie/ui/feedback'
import { ProductAgent } from './ProductAgent'
import SessionTraceDetails from './SessionTraceDetails'
import { SessionConversation } from './SessionConversation'
import type { AgentSessionController } from './useAgentSession'
import { TeacherComponentHomeAgent } from '../teacher-space/TeacherComponentHomeAgent'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import type { ModelSelectionController } from './ModelSelection'

const id = () => crypto.randomUUID()
const identity: SpaceIdentity = { kind: 'school', environmentId: id(), spaceId: id(), principalId: id(), name: '学校' }
const sessionId = id()
const noop = () => {}
const selection = {
  selection: { version: 0, selected: null, options: [] }, stale: false, busy: false, error: '',
  choose: async () => {}, reload: async () => {},
} as unknown as ModelSelectionController
const conversation = (): AgentConversation => {
  const turnId = id(), now = new Date().toISOString()
  return { sessionId, lastSeq: 1, messages: [{ messageId: id(), turnId, role: 'assistant', text: '历史回答', state: 'settled', createdAt: now }],
    turns: [{ turnId, sessionId, requestId: id(), trigger: 'user', originNotificationId: null, state: 'completed', reason: '',
      ownerInstanceId: 'test', createdAt: now, updatedAt: now, completedAt: now }],
    inputs: [], questions: [], tools: [], workspaces: [] }
}

let root: Root, host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  // 首帧落位必须由布局阶段完成；这里关掉 rAF，任何靠下一帧补滚的实现都过不了断言。
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  localStorage.clear()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove(); vi.unstubAllGlobals()
})

it('组件制作只在执行中显示实收字符、等待和重试，结束后恢复耗时', async () => {
  const run = conversation().turns[0]!
  const base = { turnId: run.turnId, attemptId: id(), updatedAt: new Date().toISOString() }
  const render = async (progress: AgentConversation['componentProgress'], active = true) => {
    await act(async () => root.render(<SessionTraceDetails run={run} runId={run.turnId} progress={progress} active={active}
      thinking={[]} commentary={[]} tools={[]} assistants={[]} questionsByTool={new Map()} />))
  }
  await render({ ...base, receiving: { stage: 'build', characters: 2304 } })
  expect(host.textContent).toContain('制作组件 · 已接收 2304 字符')
  await render({ ...base, updatedAt: new Date(Date.now() - 45000).toISOString() })
  expect(host.textContent).toContain('等待模型更新')
  await render({ ...base, retry: 'network' })
  expect(host.textContent).toContain('连接中断，正在重试')
  await render(undefined, false)
  expect(host.textContent).toContain('已执行')
  expect(host.textContent).not.toContain('正在重试')
})

it('续跑没有聊天气泡也能立即打开已保存的最新草稿，保留不同作品和真实失败', async () => {
  const data = conversation()
  const run = data.turns[0]!
  data.messages = []
  run.trigger = 'continue'
  const save = (sequence: number, draftId: string) => ({
    turnId: run.turnId, toolCallId: id(), stepId: id(), name: 'build_course_component', arguments: {}, state: 'closed' as const,
    sequence, stepNo: sequence, createdAt: run.createdAt, result: { kind: 'completed', outcome: 'success', summary: '已保存',
      data: { libraryDraft: { componentId: draftId, draftId }, bundle: { manifest: {} } } },
  })
  const draft = id()
  data.tools = [save(1, draft), save(2, id()), save(3, draft)]
  const render = async (state: typeof run.state, tools = data.tools) => {
    const controller = { busy: state === 'active', sessionId, conversation: { ...data, tools,
      turns: [{ ...run, state, reason: 'upstream-timeout-unknown' }] } } as AgentSessionController
    await act(async () => root.render(<SessionConversation controller={controller} readOnly
      renderReplyTools={items => items.map(item => <span key={item.toolCallId}>预览第{item.sequence}版</span>)} />))
  }
  await render('active')
  expect(host.textContent).not.toContain('预览第1版')
  expect(host.textContent).toContain('预览第2版')
  expect(host.textContent).toContain('预览第3版')
  await render('failed')
  expect(host.textContent).toContain('组件草稿已保存')
  expect(host.textContent).toContain('upstream-timeout-unknown')
  expect(host.querySelector('.session-failure')).toBeNull()
  await render('failed', [...data.tools, { ...save(4, draft), result: { kind: 'completed', outcome: 'error', summary: '修改失败' } }])
  expect(host.querySelector('.session-failure')).not.toBeNull()
  await render('failed', [])
  expect(host.textContent).not.toContain('组件草稿已保存')
  expect(host.querySelector('.session-failure')).not.toBeNull()
  const prior = { ...run, trigger: 'user' as const, turnId: id(), state: 'failed' as const, reason: 'missing-terminal' }
  const continued = { ...data, turns: [prior, run], messages: [{ ...conversation().messages[0]!, turnId: prior.turnId }] }
  await act(async () => root.render(<SessionConversation readOnly renderReplyTools={() => null}
    controller={{ sessionId, conversation: continued } as AgentSessionController} />))
  expect(host.textContent).toContain('继续后已生成组件草稿')
  expect(host.querySelector('.session-failure')).toBeNull()
})

it('骨架交班时内容直接落在底部，不等下一帧再补滚', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/conversation')) {
      // 让骨架先出现并占住滚动区，再交班；这段窗口正是原问题发生的地方。
      await new Promise(resolve => setTimeout(resolve, 700))
      return new Response(JSON.stringify(conversation()), { headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { headers: { 'content-type': 'application/json' } })
  }))
  await act(async () => {
    root.render(<><Toaster /><ProductAgent identity={identity} spaceKey="school" namespace="test" sessionId={sessionId}
      onSession={noop} onWorkspace={noop} onWorkspaceCreated={noop} onSettings={noop}
      selection={selection} readOnly={false} teacher={{ courseId: id(), seed: null, onSeedApplied: noop }} /></>)
  })
  const wrap = host.querySelector<HTMLElement>('.chat-wrap')!
  expect(wrap).not.toBeNull()

  // jsdom 没有布局：按真实骨架/正文的高度差给出几何，滚动位置按浏览器规则夹在 [0, max]。
  let top = 0
  const max = () => 700
  Object.defineProperty(wrap, 'clientHeight', { configurable: true, get: () => 500 })
  Object.defineProperty(wrap, 'scrollHeight', { configurable: true, get: () => wrap.querySelector('.conversation-skeleton') ? 500 : 1200 })
  Object.defineProperty(wrap, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => { top = Math.max(0, Math.min(max(), value)) },
  })

  // 等骨架出现，确认交班前它确实占着滚动区。
  for (let attempt = 0; attempt < 100 && !wrap.querySelector('.conversation-skeleton'); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  }
  expect(wrap.querySelector('.conversation-skeleton')).not.toBeNull()
  expect(top).toBe(0)

  // 等正文接管：无论骨架保留多久，这一提交结束后就必须已经在底部。
  for (let attempt = 0; attempt < 100 && !wrap.querySelector('.chat-message'); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  }
  expect(wrap.querySelector('.chat-message')).not.toBeNull()
  expect(top).toBe(700)
})

it('keeps co-creation messages visible through a slow first receipt and history handoff', async () => {
  const text = '制作带步骤回放的图算法实验台'
  const turnId = id(), inputId = id(), now = new Date().toISOString()
  const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
  const latch = () => {
    let release!: () => void
    const promise = new Promise<void>(resolve => { release = resolve })
    return { promise, release }
  }
  const receiptGate = latch(), historyGate = latch()
  let started = false, reading = false, made: AgentSession | undefined
  let sendRequestId: string | undefined
  const catalog = [{ manifest: { schemaVersion: 1, id: 'teacher-component-design', version: '6.3.0',
    name: '课程组件设计', description: '测试共创', scenarios: ['teacher-home-assistant'], tools: ['design_course_component'] },
    digest: 'a'.repeat(64), enabled: true }]
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url.includes('/plugins')) return response(catalog)
    if (url.endsWith('?home=1')) return response({ items: made ? [made] : [] })
    if (url.endsWith('/start')) {
      started = true
      const { create, input } = JSON.parse(String(options?.body))
      sendRequestId = input.requestId
      await receiptGate.promise
      made = { ...create, identity, pinned: false, archived: false, deleted: false, state: 'ready',
        createdAt: now, updatedAt: now, readyAt: now, owner: {
          version: 1, connectionId: id(), installationId: id(), target: { environmentId: identity.environmentId,
            serviceId: id(), endpoint: 'http://127.0.0.1:1', unit: 'teaching-agent', protocolVersion: 1,
            capabilities: ['agent.sessions.v3'] },
        } }
      return response({ session: made, receipt: { requestId: input.requestId, sessionId: create.sessionId,
        inputId, turnId, inputDigest: 'a'.repeat(64), state: 'adopted' } })
    }
    if (url.includes('/conversation')) {
      reading = true
      await historyGate.promise
      return response({ sessionId: made!.sessionId, lastSeq: 2,
        messages: [{ messageId: inputId, turnId, role: 'user', inputId, text, state: 'settled', createdAt: now }],
        inputs: [{ inputId, turnId, text, version: 1, state: 'adopted', createdAt: now }],
        turns: [{ turnId, sessionId: made!.sessionId, requestId: sendRequestId, trigger: 'user',
          originNotificationId: null, state: 'completed', reason: '', ownerInstanceId: 'test',
          createdAt: now, updatedAt: now, completedAt: now }],
        questions: [], tools: [], workspaces: [] })
    }
    return response(url.includes('/skills') ? { skills: [] } : {})
  }))
  const until = async (assert: () => void) => {
    let failure: unknown
    for (let i = 0; i < 80; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
      try { assert(); return } catch (cause) { failure = cause }
    }
    throw failure
  }
  const modelSelection = { ...selection, selection: { version: 1, options: [], selected: {
    kind: 'school', connection: { connectionId: id(), modelId: '测试模型', baseUrl: 'https://synthetic.invalid',
      path: '/v1/chat/completions', protocol: 'chat-completions', dialect: 'standard', parameterMode: 'plain',
      capabilities: { text: 'unknown', images: 'unknown', tools: 'unknown', strictSchema: 'unknown' } },
  } } } as unknown as ModelSelectionController
  const visibleRows = () => [...host.querySelectorAll('.chat-message.user')]
    .filter(row => row.querySelector('.bubble')?.textContent === text)
  const checkHandoff = (optimistic: boolean) => {
    expect(visibleRows()).toHaveLength(1)
    const row = visibleRows()[0]!
    expect(row.getAttribute('data-request-id')).toBe(optimistic ? sendRequestId : inputId)
    expect(row.classList.contains('is-send-flight')).toBe(false)
    expect(host.querySelector('.conversation-skeleton')).toBeNull()
    expect(document.querySelector('.send-flight-layer')).toBeNull()
  }
  try {
    await act(async () => {
      root.render(<><Toaster /><TeacherComponentHomeAgent
        subject={{ identity, spaceKey: 'school', namespace: 'component-send-test' }}
        selection={modelSelection} readOnly={false} onSettings={noop}
        componentDesign={{ sessionKey: id(), workspace: { mode: 'new' } }} /></>)
    })
    const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="向教师 Agent 提问"]')!
    expect(field).toBeTruthy()
    await until(() => expect(field.readOnly).toBe(false))
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const send = () => host.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')
    await until(() => expect(send()?.disabled, host.textContent?.slice(0, 450) + ' / ' + field.value).toBe(false))
    await act(async () => { send()!.click() })
    await until(() => { expect(started).toBe(true); checkHandoff(true) })
    expect(visibleRows()[0]!.getAttribute('data-send-state')).toBe('sending')
    await act(async () => { receiptGate.release() })
    await until(() => { expect(reading).toBe(true); checkHandoff(true) })
    expect(visibleRows()[0]!.hasAttribute('data-send-state')).toBe(false)
    await act(async () => { historyGate.release() })
    await until(() => checkHandoff(false))
  } finally { receiptGate.release(); historyGate.release() }
})
