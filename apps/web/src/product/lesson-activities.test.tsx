// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { LessonActivities, type LessonActivityItem } from '@xunjie/ui/workspace'

it('keeps the same student controls when switching companions or leaving and returning to a step', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div'), root = createRoot(host)
  const items: LessonActivityItem[] = [
    { key: 'trial', title: '尝试', placement: 'step', body: <input aria-label="第一次尝试" /> },
    { key: 'note', title: '观察', placement: 'companion', body: <textarea /> },
    { key: 'explain', title: '解释', placement: 'step', body: <input /> },
  ]
  const open = (key: string) => act(() => root.render(<LessonActivities items={items} selected={key} onSelect={() => {}} />))
  try {
    await open('trial')
    const first = host.querySelector<HTMLInputElement>('[aria-label="第一次尝试"]')!
    first.value = '校样 A'
    await open('note')
    expect(host.querySelector('textarea')?.closest('[hidden]')).toBeNull()
    await open('explain')
    expect(first.closest('[hidden]')).toBeTruthy()
    await open('trial')
    expect(host.querySelector('[aria-label="第一次尝试"]')).toBe(first)
    expect(first.value).toBe('校样 A')
  } finally { await act(() => root.unmount()); vi.unstubAllGlobals() }
})
