// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as Dialog from '@radix-ui/react-dialog'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MaterialAddPanel, type StagedMaterial } from './MaterialAddPanel'
import type { DraftUpload } from './task-design'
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

const commitButton = () => [...document.querySelectorAll<HTMLButtonElement>('button')]
  .find(button => button.textContent === '全部添加')!
const library = { list: vi.fn() } as unknown as TeacherLibraryClient

it('uploads a file as soon as it lands in the tray, then commits the finished row', async () => {
  const file = new File(['hello'], '讲义.txt', { type: 'text/plain' })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const material = { assetId: '00000000-0000-4000-8000-000000000010', title: file.name,
    mediaType: file.type, byteLength: file.size, sha256: 'a'.repeat(64) }
  const onUpload = vi.fn(async (_input: { upload: DraftUpload }, report: (offset: number) => void) => {
    report(file.size / 2)
    await gate
    return { material }
  })
  const onCommit = vi.fn(async (_entry: StagedMaterial) => null)
  const onClose = vi.fn()

  await act(async () => {
    root.render(<Dialog.Root open><MaterialAddPanel id="upload-panel" title="上传资料" disabled={false}
      initialFiles={[file]} library={library} onUpload={onUpload} onCommit={onCommit} onClose={onClose} /></Dialog.Root>)
    await settle()
  })

  // 文件落下就开始传，不用点任何按钮；传的过程中不能当成可提交项。
  expect(onUpload).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[role="progressbar"]')).not.toBeNull()
  expect(commitButton().disabled).toBe(true)

  await act(async () => { release(); await settle() })
  expect(document.querySelector('[role="progressbar"]')).toBeNull()
  expect(commitButton().disabled).toBe(false)

  await act(async () => { commitButton().click(); await settle() })
  expect(onCommit).toHaveBeenCalledTimes(1)
  expect(onCommit.mock.calls[0]![0].input).toEqual({ material })
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('keeps a duplicate row staged until the teacher confirms, then commits it', async () => {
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
  const onUpload = vi.fn(async (input: { upload: DraftUpload }) => ({ upload: input.upload }))
  let calls = 0
  const onCommit = vi.fn(async (_entry: StagedMaterial) => (++calls === 1 ? duplicate : null))
  const onClose = vi.fn()

  await act(async () => {
    root.render(<Dialog.Root open><MaterialAddPanel id="duplicate-panel" title="上传资料" disabled={false}
      initialFiles={[file]} library={library} onUpload={onUpload} onCommit={onCommit} onClose={onClose} /></Dialog.Root>)
    await settle()
  })

  await act(async () => { commitButton().click(); await settle() })
  expect(document.body.textContent).toContain('添加相同资料？')

  const cancel = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === '取消')!
  await act(async () => { cancel.click(); await settle() })
  expect(document.body.textContent).not.toContain('添加相同资料？')
  // 取消确认不等于丢掉这一行；它还留在待添加里，下次提交从头再传。
  expect(document.body.textContent).toContain('讲义.txt')

  await act(async () => { commitButton().click(); await settle() })
  expect(onCommit).toHaveBeenCalledTimes(2)
  const retried = onCommit.mock.calls[1]![0]
  expect('upload' in retried.input && retried.input.upload.offset).toBe(0)
  expect(onClose).toHaveBeenCalledTimes(1)
})
