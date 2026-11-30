// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TeacherSpace } from './TeacherSpace'
import { resetTeacherContext } from './teacher-startup'

vi.mock('../components/ProductShell', () => ({
  ProductShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}))

const accountA = { key: 'school:a', accountName: '教师甲', schoolName: '学校甲' }
const accountB = { key: 'school:b', accountName: '教师乙', schoolName: '学校乙' }
const catalogA = { available: true, courses: [{ courseId: 'a', name: '甲的课程', tasks: [] }] }
const catalogB = { available: true, courses: [{ courseId: 'b', name: '乙的课程', tasks: [] }] }
const taskCourse = {
  courseId: 'course-tasks', name: '任务课程', tasks: ['一', '二', '三', '四'].map((suffix, index) => ({
    taskId: `task-${index + 1}`, title: `任务${suffix}`, summary: '',
    releases: [{ releaseId: `release-${index + 1}`, publishedAt: '2026-11-20T00:00:00.000Z', objectives: ['目标'] }],
  })),
}

let root: Root, host: HTMLDivElement
let catalogStatus: number, namespace: string
const settle = async () => { for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setTimeout(resolve, 0)) }
const wait = async (ms: number) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) }) }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  resetTeacherContext()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
  })
  Element.prototype.scrollIntoView ??= vi.fn()
  history.replaceState(null, '', '/?teacher=overview')
  sessionStorage.clear()
  localStorage.clear()
  catalogStatus = 200
  namespace = 'namespace-b'
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/learning/context') return new Response(JSON.stringify({
      clientNamespace: namespace, account: accountB, identities: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/learning/manage/course-catalog') {
      return catalogStatus === 403 ? new Response('{}', { status: 403 })
        : new Response(JSON.stringify({ courses: catalogB.courses }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error('Unexpected ' + url)
  }))
})

afterEach(async () => {
  await act(async () => { root.unmount(); await settle() })
  host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('never leaves a previous account catalog on screen after the live context names another account', async () => {
  sessionStorage.setItem('xj.teacher-space.v1', JSON.stringify({
    context: { clientNamespace: 'namespace-a', account: accountA }, catalog: catalogA, savedAt: Date.now(),
  }))
  await act(async () => { root.render(<TeacherSpace />); await settle() })
  expect(host.textContent).toContain('乙的课程')
  expect(host.textContent).not.toContain('甲的课程')
  expect(host.textContent).not.toContain('教师甲')
  const saved = JSON.parse(sessionStorage.getItem('xj.teacher-space.v1')!) as { context: { account: { key: string } }; catalog: { courses: { name: string }[] } }
  expect(saved.context.account.key).toBe('school:b')
  expect(saved.catalog.courses[0]?.name).toBe('乙的课程')
})

it('does not paint the old workspace when the live context read fails, and retries cleanly', async () => {
  let fail = true
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/learning/context') {
      if (fail) { fail = false; return new Response('{}', { status: 503 }) }
      return new Response(JSON.stringify({ clientNamespace: 'namespace-b', account: accountB, identities: [] }),
        { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ courses: catalogB.courses }), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  sessionStorage.setItem('xj.teacher-space.v1', JSON.stringify({
    context: { clientNamespace: 'namespace-a', account: accountA }, catalog: catalogA, savedAt: Date.now(),
  }))
  await act(async () => { root.render(<TeacherSpace />); await settle() })
  expect(host.textContent).toContain('教学空间暂时无法连接')
  expect(host.textContent).not.toContain('甲的课程')
  expect(sessionStorage.getItem('xj.teacher-space.v1')).toBeNull()
  const retry = [...host.querySelectorAll('button')].find(item => item.textContent === '重试')
  expect(retry).toBeDefined()
  await act(async () => { retry!.click(); await settle() })
  expect(host.textContent).toContain('乙的课程')
})

it('paints a labelled shell without visible loading copy before the context arrives', async () => {
  let resolveContext!: (response: Response) => void
  const pendingContext = new Promise<Response>(resolve => { resolveContext = resolve })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/learning/context') return pendingContext
    if (url === '/api/learning/manage/course-catalog') return new Response(JSON.stringify({ courses: catalogB.courses }),
      { status: 200, headers: { 'content-type': 'application/json' } })
    throw new Error('Unexpected ' + url)
  }))

  await act(async () => { root.render(<TeacherSpace />); await settle() })
  expect(host.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('正在打开教学空间')
  expect(host.textContent).not.toContain('正在打开')

  await act(async () => {
    resolveContext(new Response(JSON.stringify({ clientNamespace: 'namespace-b', account: accountB, identities: [] }),
      { status: 200, headers: { 'content-type': 'application/json' } }))
    await settle()
  })
  expect(host.textContent).toContain('乙的课程')
})

it('paints the workbench shape, not the overview shape, before the workbench route loads', async () => {
  history.replaceState(null, '', '/?teacher=workbench')
  let resolveContext!: (response: Response) => void
  const pendingContext = new Promise<Response>(resolve => { resolveContext = resolve })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/learning/context') return pendingContext
    if (url === '/api/learning/manage/course-catalog') return new Response(JSON.stringify({ courses: catalogB.courses }),
      { status: 200, headers: { 'content-type': 'application/json' } })
    throw new Error('Unexpected ' + url)
  }))

  await act(async () => { root.render(<TeacherSpace />); await settle() })
  expect(host.querySelector('.teacher-entry--workbench')).not.toBeNull()
  expect(host.querySelector('.teacher-entry-content--workbench')).toBeNull()
  expect(host.querySelectorAll('.teacher-entry-nav-item')[1]?.classList.contains('is-active')).toBe(true)
  expect(host.textContent).not.toContain('正在打开')

  await wait(320)
  expect(host.querySelector('.teacher-entry-content--workbench')).not.toBeNull()
  expect(host.querySelector('.teacher-entry-panel-inbox')).toBeNull()
  expect(host.querySelectorAll('.teacher-entry-tile').length).toBe(3)

  await act(async () => {
    resolveContext(new Response(JSON.stringify({ clientNamespace: 'namespace-b', account: accountB, identities: [] }),
      { status: 200, headers: { 'content-type': 'application/json' } }))
    await settle()
  })
  await wait(520)
  expect(host.textContent).toContain('乙的课程')
})

it('keeps the workbench shape while the catalog is still loading', async () => {
  history.replaceState(null, '', '/?teacher=workbench')
  let resolveCatalog!: (response: Response) => void
  const pendingCatalog = new Promise<Response>(resolve => { resolveCatalog = resolve })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/learning/context') return new Response(JSON.stringify({
      clientNamespace: 'namespace-pending-catalog', account: accountB, identities: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/learning/manage/course-catalog') return pendingCatalog
    throw new Error('Unexpected ' + url)
  }))

  await act(async () => { root.render(<TeacherSpace />); await settle() })
  expect(host.querySelector('.teacher-entry--workbench')).not.toBeNull()
  expect(host.querySelector('.teacher-entry-content--workbench')).toBeNull()
  expect(host.textContent).not.toContain('正在打开')

  await wait(320)
  expect(host.querySelector('.teacher-entry-content--workbench')).not.toBeNull()
  expect(host.querySelector('.teacher-entry-panel-inbox')).toBeNull()
  expect(host.querySelector('.teacher-entry-tile')).not.toBeNull()

  await act(async () => {
    resolveCatalog(new Response(JSON.stringify({ courses: catalogB.courses }),
      { status: 200, headers: { 'content-type': 'application/json' } }))
    await settle()
  })
  await wait(520)
  expect(host.textContent).toContain('乙的课程')
})

it('shows the student-surface fallback when the catalog refuses a non-teacher account', async () => {
  catalogStatus = 403
  namespace = 'namespace-c'
  await act(async () => { root.render(<TeacherSpace />); await settle() })
  const entryStatus = host.querySelector('[role="status"]')
  expect(entryStatus?.getAttribute('aria-label')).toBe('正在返回学生端')
  expect(host.textContent).not.toContain('正在返回学生端')
})

it('adds the task scope to the library and keeps three recent shortcuts', async () => {
  history.replaceState(null, '', '/?teacher=workbench&course=course-tasks')
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/learning/context') return new Response(JSON.stringify({
      clientNamespace: 'namespace-tasks', account: accountB,
      identities: [{ key: accountB.key, identity: {
        environmentId: '00000000-0000-4000-8000-000000000001', spaceId: '00000000-0000-4000-8000-000000000002',
        principalId: '00000000-0000-4000-8000-000000000003', kind: 'school', name: accountB.schoolName,
      } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/learning/manage/course-catalog') return new Response(JSON.stringify({ courses: [taskCourse] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
    if (url === '/api/learning/manage/teacher-course-read') return new Response('{}', { status: 403 })
    if (url.startsWith('/api/learning/releases/')) {
      const releaseId = url.split('/').pop()!
      return new Response(JSON.stringify({ materials: [
        { materialId: `material-${releaseId}`, title: `${releaseId}.md`, mediaType: 'text/plain', byteLength: 128 },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error('Unexpected ' + url)
  }))
  await act(async () => { root.render(<TeacherSpace />); await settle() })
  const libraryTab = host.querySelector<HTMLButtonElement>('#t-tab-library')
  expect(libraryTab).not.toBeNull()
  await act(async () => { libraryTab!.click(); await settle(); await settle() })

  expect(host.querySelectorAll('.t-library h3').length).toBe(0)
  expect(host.querySelectorAll('.t-library-row').length).toBe(4)
  const quickLabels = () => [...host.querySelectorAll('.t-task-filter-tab')].map(item => item.textContent)
  expect(quickLabels()).toEqual(['任务一', '任务二', '任务三'])
  const more = host.querySelector<HTMLButtonElement>('.t-task-more-trigger')!
  await act(async () => { more.click(); await settle() })
  const menu = host.querySelector('.t-task-more-menu.on')
  expect(menu?.textContent).toContain('任务四')
  expect(menu?.textContent).not.toContain('任务一')
  const fourth = [...menu!.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
    .find(item => item.textContent === '任务四')!
  await act(async () => { fourth.click(); await settle() })

  expect(quickLabels()).toEqual(['任务四', '任务一', '任务二'])
  expect(host.querySelectorAll('.t-library-row').length).toBe(1)
  expect(host.textContent).toContain('release-4.md')
  expect(localStorage.getItem('xj.teacher-task-recents.v1:course-tasks')).toBe(JSON.stringify(['task-4', 'task-1', 'task-2']))
  expect(host.querySelector('.t-task-more-menu.on')).toBeNull()
})

it('filters library materials and adds a local upload to the chosen task', async () => {
  history.replaceState(null, '', '/?teacher=workbench&course=course-tasks')
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/learning/context') return new Response(JSON.stringify({
      clientNamespace: 'namespace-library', account: accountB,
      identities: [{ key: accountB.key, identity: {
        environmentId: '00000000-0000-4000-8000-000000000001', spaceId: '00000000-0000-4000-8000-000000000002',
        principalId: '00000000-0000-4000-8000-000000000003', kind: 'school', name: accountB.schoolName,
      } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/learning/manage/course-catalog') return new Response(JSON.stringify({ courses: [taskCourse] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
    if (url === '/api/learning/manage/teacher-course-read') return new Response('{}', { status: 403 })
    if (url.startsWith('/api/learning/releases/')) {
      const releaseId = url.split('/').pop()!
      return new Response(JSON.stringify({ materials: [
        { materialId: `material-${releaseId}`, title: `${releaseId}.md`, mediaType: 'text/plain', byteLength: 128 },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error('Unexpected ' + url)
  }))
  await act(async () => { root.render(<TeacherSpace />); await settle() })
  const libraryTab = host.querySelector<HTMLButtonElement>('#t-tab-library')
  await act(async () => { libraryTab!.click(); await settle(); await settle() })

  const toolbar = host.querySelector('.t-library-toolbar')!
  expect(toolbar).not.toBeNull()
  expect(toolbar.querySelector('.t-list-search input')).not.toBeNull()
  expect(toolbar.querySelector('.t-library-upload-button')?.textContent).toContain('上传资料')

  const uploadButton = toolbar.querySelector<HTMLButtonElement>('.t-library-upload-button')!
  await act(async () => { uploadButton.click(); await settle() })
  const panel = document.querySelector<HTMLElement>('#t-library-upload-panel')!
  expect(panel.getAttribute('role')).toBe('dialog')
  expect(panel.querySelector('.t-upload-zone-hint')?.textContent?.trim()).toBe('单个文件不超过 50 MB')
  const destination = panel.querySelector<HTMLButtonElement>('[aria-label="归属任务"]')!
  expect(destination.textContent?.trim()).toBe('课程通用材料')

  await act(async () => { destination.click(); await settle() })
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  expect(options[0]?.textContent?.trim()).toBe('课程通用材料')
  expect(options.some(item => item.textContent?.includes('任务二'))).toBe(true)
  const taskOption = options.find(item => item.textContent?.includes('任务二'))!
  await act(async () => {
    taskOption.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    taskOption.click()
    await settle()
  })
  expect(destination.textContent).toContain('任务二')

  const file = new File(['现场材料'], '现场材料.md', { type: 'text/markdown' })
  const input = panel.querySelector<HTMLInputElement>('.t-upload-input')!
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); await settle() })
  expect(host.querySelectorAll('.t-library-row-local').length).toBe(1)
  expect(host.textContent).toContain('现场材料.md')
  expect(panel.textContent).toContain('已加入「任务二」')

  await act(async () => { destination.click(); await settle() })
  expect(document.querySelector('.ui-select-popup:not([data-closed])')).not.toBeNull()
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await settle()
  })
  expect(document.querySelector('#t-library-upload-panel')).not.toBeNull()
  expect(document.querySelector('.ui-select-popup:not([data-closed])')).toBeNull()
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await settle()
  })
  expect(document.querySelector('#t-library-upload-panel')).toBeNull()

  const search = toolbar.querySelector<HTMLInputElement>('.t-list-search input')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setValue.call(search, '现场')
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  })
  expect(host.querySelectorAll('.t-library-row').length).toBe(1)
  expect(host.textContent).toContain('现场材料.md')
})

it('keeps the task shortcuts free of a more trigger when the course has three tasks', async () => {
  const threeTaskCourse = { ...taskCourse, tasks: taskCourse.tasks.slice(0, 3) }
  history.replaceState(null, '', '/?teacher=workbench&course=course-tasks')
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/learning/context') return new Response(JSON.stringify({
      clientNamespace: 'namespace-three', account: accountB,
      identities: [{ key: accountB.key, identity: {
        environmentId: '00000000-0000-4000-8000-000000000001', spaceId: '00000000-0000-4000-8000-000000000002',
        principalId: '00000000-0000-4000-8000-000000000003', kind: 'school', name: accountB.schoolName,
      } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/learning/manage/course-catalog') return new Response(JSON.stringify({ courses: [threeTaskCourse] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
    if (url === '/api/learning/manage/teacher-course-read') return new Response('{}', { status: 403 })
    if (url.startsWith('/api/learning/releases/')) {
      const releaseId = url.split('/').pop()!
      return new Response(JSON.stringify({ materials: [
        { materialId: `material-${releaseId}`, title: `${releaseId}.md`, mediaType: 'text/plain', byteLength: 128 },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error('Unexpected ' + url)
  }))
  await act(async () => { root.render(<TeacherSpace />); await settle() })
  const libraryTab = host.querySelector<HTMLButtonElement>('#t-tab-library')
  await act(async () => { libraryTab!.click(); await settle(); await settle() })

  expect([...host.querySelectorAll('.t-task-filter-tab')].map(item => item.textContent)).toEqual(['任务一', '任务二', '任务三'])
  expect(host.querySelector('.t-task-more-trigger')).toBeNull()
})
