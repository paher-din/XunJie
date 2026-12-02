// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import type { AgentConversation } from '@xunjie/contracts/agent-service'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Toaster } from '@xunjie/ui/feedback'
import { ProductAgent } from './ProductAgent'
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
