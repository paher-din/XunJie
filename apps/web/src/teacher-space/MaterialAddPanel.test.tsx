// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as Dialog from '@radix-ui/react-dialog'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MaterialAddPanel, type StagedMaterial } from './MaterialAddPanel'
import type { TeacherLibraryClient, TeacherLibraryItem } from './teacher-library'

const settle = async () => {
  for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setTimeout(resolve, 0))
}

let root: Root, host: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  Element.prototype.scrollIntoView ??= vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount(); await settle() })
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('restarts a completed file upload after the teacher cancels duplicate confirmation', async () => {
  const file = new File(['same'], '讲义.txt', { type: 'text/plain' })
  const duplicate = {
    itemId: '00000000-0000-4000-8000-000000000001',
    courseId: '00000000-0000-4000-8000-000000000002',
    taskId: null, title: file.name, version: 1, kind: 'file', mediaType: file.type,
    byteLength: file.size, sha256: 'a'.repeat(64), source: 'manual', editable: true,
    groupKey: 'library-source:00000000-0000-4000-8000-000000000001:1',
    taskIds: [], taskTitles: [], createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
  } satisfies TeacherLibraryItem
  const offsets: number[] = []
  const commit = vi.fn(async (entry: StagedMaterial) => {
    if (!('upload' in entry.input)) return null
    offsets.push(entry.input.upload.offset)
    entry.input.upload.offset = entry.input.upload.file.size
    return offsets.length === 1 ? duplicate : null
  })
  const library = { list: vi.fn() } as unknown as TeacherLibraryClient

  await act(async () => {
    root.render(<Dialog.Root open><MaterialAddPanel id="duplicate-panel" title="上传资料" disabled={false}
      initialFiles={[file]} library={library} onCommit={commit} onClose={() => {}} /></Dialog.Root>)
    await settle()
  })

  const commitButton = () => [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === '全部添加')!
  await act(async () => { commitButton().click(); await settle() })
  expect(document.body.textContent).toContain('添加相同资料？')

  const cancel = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === '取消')!
  await act(async () => { cancel.click(); await settle() })
  expect(document.body.textContent).not.toContain('添加相同资料？')

  await act(async () => { commitButton().click(); await settle() })
  expect(offsets).toEqual([0, 0])
  expect(commit).toHaveBeenCalledTimes(2)
})
