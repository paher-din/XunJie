// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDelayedFlag } from './useDelayedFlag'

function Probe({ active }: { active: boolean }) {
  const visible = useDelayedFlag(active)
  return <span data-visible={visible ? 'true' : 'false'} />
}

let root: Root, host: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const render = (active: boolean) => act(() => root.render(<Probe active={active} />))
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const visible = () => host.firstElementChild?.getAttribute('data-visible')

it('waits the full delay before showing', async () => {
  await render(true)
  expect(visible()).toBe('false')
  await advance(299)
  expect(visible()).toBe('false')
  await advance(1)
  expect(visible()).toBe('true')
})

it('never shows when the wait ends before the delay', async () => {
  await render(true)
  await advance(200)
  await render(false)
  await advance(1000)
  expect(visible()).toBe('false')
})

it('keeps the indicator for at least 500ms once shown', async () => {
  await render(true)
  await advance(400)
  expect(visible()).toBe('true')
  await render(false)
  await advance(399)
  expect(visible()).toBe('true')
  await advance(1)
  expect(visible()).toBe('false')
})
