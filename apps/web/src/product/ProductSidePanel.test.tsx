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

it('resizes the right conversation panel from its left edge', async () => {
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
  expect(handle.parentElement).toBe(shell)
  expect(handle.closest('.product-task-details')).toBeNull()
  expect(handle.getAttribute('aria-label')).toBe('调整对话宽度')
  expect(handle.textContent).toBe('')
  expect(handle.querySelector('.product-details-resize-pill')?.getAttribute('aria-hidden')).toBe('true')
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

const mouseMove = (target: EventTarget, x: number) => {
  const event = new MouseEvent('pointermove', { bubbles: true, clientX: x })
  Object.defineProperty(event, 'pointerType', { value: 'mouse' })
  target.dispatchEvent(event)
}

const rect = (left: number, right: number) => ({
  width: right - left, height: 800, top: 0, left, right, bottom: 800, x: left, y: 0, toJSON: () => ({}),
})

it('peeks from the window edge even when the pointer never crosses the trigger strip', async () => {
  Object.defineProperty(host, 'getBoundingClientRect', { value: () => rect(1, 1199) })
  const onPeek = vi.fn(), onPeekClose = vi.fn(), onPeekCancel = vi.fn()
  await act(async () => {
    root.render(<ProductSidePanel side="left" mode="closed" pinned={false} open={false} id="details" label="目标与要求"
      onPin={() => {}} onPeek={onPeek} onPeekClose={onPeekClose} onPeekCancel={onPeekCancel} onPeekDismiss={() => {}}>
      <div>任务内容</div>
    </ProductSidePanel>)
  })
  // 左侧窗口边缘：工作区从 1px 边框内开始，指针落在 0 时仍在 12px 命中带内。
  await act(async () => { mouseMove(window, 0) })
  expect(onPeek).toHaveBeenCalledTimes(1)
  expect(onPeekCancel).not.toHaveBeenCalled()

  // 离开边缘进入工作区，收起；重新贴边时再触发。
  await act(async () => { mouseMove(window, 200) })
  expect(onPeekClose).toHaveBeenCalledTimes(1)
  await act(async () => { mouseMove(window, 1) })
  expect(onPeek).toHaveBeenCalledTimes(2)

  // 指针进入面板后不收起，避免从边缘滑进面板时被边缘判定误关。
  const panel = host.querySelector<HTMLElement>('.product-task-details')!
  await act(async () => { mouseMove(panel, 160) })
  expect(onPeekClose).toHaveBeenCalledTimes(1)
})

it('peeks the right panel from the window edge beyond the workspace gutter', async () => {
  Object.defineProperty(host, 'getBoundingClientRect', { value: () => rect(0, 1190) })
  const onPeek = vi.fn()
  await act(async () => {
    root.render(<ProductSidePanel side="right" mode="closed" pinned={false} open={false} id="discussion" label="问题与引用"
      onPin={() => {}} onPeek={onPeek} onPeekClose={() => {}} onPeekCancel={() => {}} onPeekDismiss={() => {}}>
      <div>对话内容</div>
    </ProductSidePanel>)
  })
  // 非沉浸态主卡右侧还有 10px 外边距，窗口最右缘距工作区 11px，仍在命中带内。
  await act(async () => { mouseMove(window, 1200) })
  expect(onPeek).toHaveBeenCalledTimes(1)
})
