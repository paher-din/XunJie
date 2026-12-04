// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LibraryPane } from './LibraryPane'
import type { SessionSubject } from '../product/agent-sessions'
import type { TeacherCourse } from './data'

const identity = {
  environmentId: '00000000-0000-4000-8000-000000000001',
  spaceId: '00000000-0000-4000-8000-000000000002',
  principalId: '00000000-0000-4000-8000-000000000003',
  kind: 'school' as const, name: '学校空间',
}
const subject: SessionSubject = { identity, spaceKey: 'school:test', namespace: 'xunjie.test' }
const settle = async () => { for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setTimeout(resolve, 0)) }
const wait = async (ms: number) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) }) }
/* 文本预览先挂起再异步取正文，断言要等到正文出现，不能赌一次固定时长。 */
const until = async (check: () => boolean, ms = 3000) => {
  for (const deadline = Date.now() + ms; !check() && Date.now() < deadline;) await wait(20)
}
const courseOf = (courseId: string, taskId: string): TeacherCourse => ({
  courseId, name: '课程', tasks: [{ taskId, title: '任务一', summary: '', releases: [] }],
})
const listOf = (courseId: string, taskId: string) => ({
  items: [{
    itemId: '00000000-0000-4000-8000-000000000301', courseId, taskId, taskTitle: '任务一',
    taskIds: [taskId], taskTitles: ['任务一'], title: '讲义.md', version: 1, kind: 'file',
    mediaType: 'text/markdown', byteLength: 128, sha256: 'a'.repeat(64), source: 'release',
    editable: false, groupKey: 'release-1', createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  }],
  tasks: [],
})
const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

// jsdom 的 Blob 还没有 arrayBuffer，文本预览靠它取正文。
Blob.prototype.arrayBuffer ??= function readArrayBuffer(this: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(this)
  })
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

it('keeps the first frame free of loading copy, then reveals a same-shape skeleton', async () => {
  const courseId = '00000000-0000-4000-8000-000000000041'
  const taskId = '00000000-0000-4000-8000-000000000141'
  let release!: () => void
  const response = new Promise<Response>(resolve => { release = () => resolve(reply(listOf(courseId, taskId))) })
  const fetchMock = vi.fn(() => response)
  vi.stubGlobal('fetch', fetchMock)

  await act(async () => {
    root.render(<LibraryPane course={courseOf(courseId, taskId)} subject={subject} revision={0} readOnly={false} />)
    await settle()
  })
  expect(host.textContent).not.toContain('正在读取课程资料')
  expect(host.querySelectorAll('.t-library-row').length).toBe(0)
  expect(host.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('正在读取课程资料')

  await wait(340)
  expect(host.querySelectorAll('.t-library-row--skeleton').length).toBe(2)
  expect(host.textContent).not.toContain('正在读取课程资料')
  expect(host.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('正在读取课程资料')

  release()
  await wait(520)
  expect(host.querySelectorAll('.t-library-row--skeleton').length).toBe(0)
  expect(host.querySelectorAll('.t-library-row').length).toBe(1)
  expect(host.textContent).toContain('讲义.md')
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('re-enters from the read cache without a request or a skeleton', async () => {
  const courseId = '00000000-0000-4000-8000-000000000042'
  const taskId = '00000000-0000-4000-8000-000000000142'
  const fetchMock = vi.fn(async () => reply(listOf(courseId, taskId)))
  vi.stubGlobal('fetch', fetchMock)

  await act(async () => {
    root.render(<LibraryPane course={courseOf(courseId, taskId)} subject={subject} revision={0} readOnly={false} />)
    await settle(); await settle()
  })
  expect(host.querySelectorAll('.t-library-row').length).toBe(1)

  await act(async () => { root.unmount(); await settle() })
  root = createRoot(host)
  await act(async () => {
    root.render(<LibraryPane course={courseOf(courseId, taskId)} subject={subject} revision={0} readOnly={false} />)
    await settle()
  })
  expect(host.querySelectorAll('.t-library-row--skeleton').length).toBe(0)
  expect(host.querySelectorAll('.t-library-row').length).toBe(1)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('splits course-general material from task material and tints only the task one', async () => {
  const courseId = '00000000-0000-4000-8000-000000000043'
  const taskId = '00000000-0000-4000-8000-000000000143'
  const stamp = '2026-11-20T00:00:00.000Z'
  const general = {
    itemId: '00000000-0000-4000-8000-000000000303', courseId, taskId: null, taskIds: [], taskTitles: [],
    title: '课程须知.md', version: 1, kind: 'file', mediaType: 'text/markdown', byteLength: 64,
    source: 'manual', editable: true, groupKey: 'manual-303', createdAt: stamp, updatedAt: stamp,
  }
  const fetchMock = vi.fn(async () => reply({ items: [{ ...listOf(courseId, taskId).items[0] }, general], tasks: [] }))
  vi.stubGlobal('fetch', fetchMock)

  await act(async () => {
    root.render(<LibraryPane course={courseOf(courseId, taskId)} subject={subject} revision={0} readOnly={false} />)
    await settle(); await settle()
  })
  expect(host.querySelectorAll('.t-library-row').length).toBe(2)
  const tags = [...host.querySelectorAll('.t-library-row-tag')]
  expect(tags.map(tag => tag.textContent)).toEqual(['任务一', '课程通用材料'])
  expect(tags[0]!.hasAttribute('data-tone')).toBe(true)
  expect(tags[1]!.hasAttribute('data-tone')).toBe(false)

  const click = async (label: string) => {
    const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!
    await act(async () => { button.click(); await settle() })
  }
  await click('课程通用')
  expect(host.querySelectorAll('.t-library-row').length).toBe(1)
  expect(host.textContent).toContain('课程须知.md')
  expect(host.querySelector('.t-library-row--flat')).toBeTruthy()

  await click('任务一')
  expect(host.querySelectorAll('.t-library-row').length).toBe(1)
  expect(host.textContent).toContain('讲义.md')

  await click('全部')
  expect(host.querySelectorAll('.t-library-row').length).toBe(2)
})

it('opens text and link rows in the A dialog without reading a blob', async () => {
  const courseId = '00000000-0000-4000-8000-000000000044'
  const taskId = '00000000-0000-4000-8000-000000000144'
  const stamp = '2026-11-20T00:00:00.000Z'
  const items = [
    {
      itemId: '00000000-0000-4000-8000-000000000304', courseId, taskId: null, taskIds: [], taskTitles: [],
      title: '课堂记录', version: 1, kind: 'text', mediaType: 'text/plain', byteLength: 12,
      text: '第一行\n第二行', source: 'manual', editable: true, groupKey: 'manual-304', createdAt: stamp, updatedAt: stamp,
    },
    {
      itemId: '00000000-0000-4000-8000-000000000305', courseId, taskId: null, taskIds: [], taskTitles: [],
      title: '参考链接', version: 1, kind: 'link', mediaType: 'text/uri-list', byteLength: 31,
      url: 'https://example.org/xunjie', source: 'manual', editable: true, groupKey: 'manual-305', createdAt: stamp, updatedAt: stamp,
    },
  ]
  const fetchMock = vi.fn(async () => reply({ items, tasks: [] }))
  vi.stubGlobal('fetch', fetchMock)

  await act(async () => {
    root.render(<LibraryPane course={courseOf(courseId, taskId)} subject={subject} revision={0} readOnly={false} />)
    await settle(); await settle()
  })
  const click = async (label: string) => {
    const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
    await act(async () => { button.click(); await settle() })
  }

  await click('查看资料：课堂记录')
  await until(() => !!document.querySelector('[role="dialog"]')?.textContent?.includes('第一行'))
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('第一行')
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)

  await click('查看资料：参考链接')
  const open = document.querySelector<HTMLAnchorElement>('.t-peek-link-open')
  expect(open?.getAttribute('href')).toBe('https://example.org/xunjie')
  expect(open?.getAttribute('target')).toBe('_blank')
  expect(document.querySelector('.t-library-preview iframe')).toBeNull()
  expect(document.querySelector('.t-peek-link-host')?.textContent).toBe('example.org')
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('loads the bytes behind a published text row instead of reporting no body', async () => {
  const courseId = '00000000-0000-4000-8000-000000000046'
  const taskId = '00000000-0000-4000-8000-000000000146'
  const stamp = '2026-11-20T00:00:00.000Z'
  const body = '确认重复后仍可加入。'
  const bytes = new TextEncoder().encode(body)
  const item = {
    itemId: '00000000-0000-4000-8000-000000000307', courseId, taskId, taskTitle: '任务一',
    taskIds: [taskId], taskTitles: ['任务一'], title: 'alu.sv', version: 1, kind: 'text',
    mediaType: 'text/plain', byteLength: bytes.byteLength, source: 'release', editable: false,
    groupKey: 'release-307', createdAt: stamp, updatedAt: stamp,
  }
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== '/api/learning/teacher-library') throw new Error('Unexpected ' + url)
    const { command } = JSON.parse(String(init?.body)) as { command: Record<string, unknown> }
    if (command.action === 'read') {
      return reply({ itemId: item.itemId, version: 1, title: item.title, mediaType: item.mediaType, offset: 0,
        nextOffset: null, byteLength: bytes.byteLength, contentBase64: btoa(String.fromCharCode(...bytes)) })
    }
    return reply({ items: [item], tasks: [] })
  })
  vi.stubGlobal('fetch', fetchMock)

  await act(async () => {
    root.render(<LibraryPane course={courseOf(courseId, taskId)} subject={subject} revision={0} readOnly={false} />)
    await settle(); await settle()
  })
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="查看资料：alu.sv"]')!
  await act(async () => { trigger.click(); await settle() })
  expect(fetchMock.mock.calls.some(([, init]) => JSON.parse(String(init?.body)).command.action === 'read')).toBe(true)

  await until(() => !!document.querySelector('[role="dialog"]')?.textContent?.includes(body))
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).not.toContain('没有正文')
  expect(dialog.textContent).toContain(body)
})
