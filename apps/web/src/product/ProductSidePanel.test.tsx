// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ProductSidePanel } from './ProductSidePanel'

let root: Root, host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove(); vi.unstubAllGlobals()
})

const pointer = (type: string, x: number) => {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x })
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
  return event
}

it('resizes the right conversation panel from its left edge without a visible handle', async () => {
  Object.defineProperty(host, 'getBoundingClientRect', { value: () => ({
    width: 1200, height: 800, top: 0, left: 0, right: 1200, bottom: 800, x: 0, y: 0, toJSON: () => ({}),
  }) })
  await act(async () => {
    root.render(<ProductSidePanel side="right" mode="pinned" pinned open id="discussion" label="问题与引用" resizable
      onPin={() => {}} onPeek={() => {}} onPeekClose={() => {}} onPeekCancel={() => {}} onPeekDismiss={() => {}}>
      <div>对话内容</div>
    </ProductSidePanel>)
  })
  const shell = host.querySelector<HTMLElement>('.product-task-details-shell')!
  const panel = host.querySelector<HTMLElement>('.product-task-details')!
  const handle = host.querySelector<HTMLElement>('.product-details-resize')!
  expect(handle).not.toBeNull()
  expect(handle.getAttribute('aria-label')).toBe('调整对话宽度')
  expect(handle.textContent).toBe('')
  expect(host.querySelector('.sidebar-resize-pill')).toBeNull()
  Object.defineProperties(panel, { getBoundingClientRect: { value: () => ({
    width: 320, height: 600, top: 0, left: 100, right: 420, bottom: 600, x: 100, y: 0, toJSON: () => ({}),
  }) } })
  Object.assign(handle, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(), hasPointerCapture: vi.fn(() => true) })

  await act(async () => { handle.dispatchEvent(pointer('pointerdown', 500)) })
  await act(async () => { handle.dispatchEvent(pointer('pointermove', 400)) })
  expect(shell.style.getPropertyValue('--details-w')).toBe('420px')
  await act(async () => { handle.dispatchEvent(pointer('pointerup', 400)) })
  expect(shell.style.getPropertyValue('--details-w')).toBe('420px')
})
