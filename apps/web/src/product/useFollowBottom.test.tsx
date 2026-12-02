// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useFollowBottom } from '@xunjie/ui/chat'

let frames: FrameRequestCallback[] = []
const raf = (callback: FrameRequestCallback) => { frames.push(callback); return frames.length }

function Probe() {
  const scroller = useRef<HTMLDivElement>(null), stick = useRef(true), ours = useRef(-1)
  useFollowBottom({ scroller, stick, ours })
  return <div ref={scroller} className="probe" />
}

let root: Root, host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', vi.fn(raf))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  frames = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('首次有内容时直接摆到底，之后的长高才逐帧缓动', async () => {
  await act(async () => root.render(<Probe />))
  const element = host.querySelector<HTMLElement>('.probe')!
  let height = 1200, top = 0
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => 500 })
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => height })
  Object.defineProperty(element, 'scrollTop', {
    configurable: true, get: () => top,
    set: (value: number) => { top = Math.max(0, Math.min(height - 500, value)) },
  })
  const startedAt = performance.now()

  // 第一帧就是第一次上屏：必须一次到位，不能从 0 缓动（原来的 0 → 700 整页下滑）。
  await act(async () => { frames.shift()!(startedAt + 16) })
  expect(top).toBe(700)

  // 之后内容继续长高：保留跟读缓动，一帧只走一段，不是瞬移。
  height = 1500
  element.append(document.createElement('span'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  await act(async () => { frames.shift()!(startedAt + 32) })
  expect(top).toBeGreaterThan(700)
  expect(top).toBeLessThan(1000)

  for (let frame = 3; frame < 200 && top < 1000; frame++) {
    await act(async () => { frames.shift()!(startedAt + frame * 16) })
  }
  expect(top).toBe(1000)
})
