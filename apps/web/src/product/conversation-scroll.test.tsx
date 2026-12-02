// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useConversationScroll, type ConversationScrollPosition } from './conversation-scroll'

let host: HTMLDivElement, root: Root
let restore: (position: ConversationScrollPosition) => void

function Probe() {
  const scroll = useConversationScroll()
  restore = scroll.restore
  return <div className="scroller" ref={scroll.scroller} onScroll={scroll.onScroll}>
    <span>{scroll.atBottom ? '贴底' : '离底'}</span>
  </div>
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove(); vi.unstubAllGlobals()
})

it('滑回上次自动落底的同一位置时收回回到底部挡位', async () => {
  await act(async () => root.render(<Probe />))
  const element = host.querySelector<HTMLDivElement>('.scroller')!
  Object.defineProperty(element, 'scrollHeight', { value: 1000, configurable: true })
  Object.defineProperty(element, 'clientHeight', { value: 400, configurable: true })
  Object.defineProperty(element, 'scrollTop', { value: 0, writable: true, configurable: true })
  await act(async () => restore({ sessionId: 'session', top: 0, atBottom: true }))
  expect(host.textContent).toContain('贴底')

  await act(async () => { element.scrollTop = 300; element.dispatchEvent(new Event('scroll', { bubbles: true })) })
  expect(host.textContent).toContain('离底')

  await act(async () => { element.scrollTop = 600; element.dispatchEvent(new Event('scroll', { bubbles: true })) })
  expect(host.textContent).toContain('贴底')
})
