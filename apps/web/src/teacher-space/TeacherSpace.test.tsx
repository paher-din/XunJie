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
const courseId = '00000000-0000-4000-8000-000000000100'
const taskIds = [1, 2, 3, 4].map(index => `00000000-0000-4000-8000-${String(100 + index).padStart(12, '0')}`)
const releaseIds = [1, 2, 3, 4].map(index => `00000000-0000-4000-8000-${String(200 + index).padStart(12, '0')}`)
const taskCourse = {
  courseId, name: '任务课程', tasks: ['一', '二', '三', '四'].map((suffix, index) => ({
    taskId: taskIds[index], title: `任务${suffix}`, summary: '',
    releases: [{ releaseId: releaseIds[index], publishedAt: '2026-11-20T00:00:00.000Z', objectives: ['目标'] }],
  })),
}

const libraryItem = (index: number, overrides: Record<string, unknown> = {}) => ({
  itemId: `00000000-0000-4000-8000-${String(300 + index).padStart(12, '0')}`,
  courseId, taskId: taskIds[index], taskTitle: taskCourse.tasks[index]!.title,
  taskIds: [taskIds[index]], taskTitles: [taskCourse.tasks[index]!.title],
  title: `material-${releaseIds[index]}.md`, version: 1, kind: 'file', mediaType: 'text/markdown',
  byteLength: 128, sha256: 'a'.repeat(64), source: 'release', editable: false,
  groupKey: `release-${index}`, createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z', ...overrides,
})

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
  expect(host.textContent).toContain('页面没有加载出来')
  expect(host.textContent).toContain('读取账号或课程目录时出错了')
  expect(host.textContent).not.toContain('甲的课程')
  expect(sessionStorage.getItem('xj.teacher-space.v1')).toBeNull()
  const retry = [...host.querySelectorAll('button')].find(item => item.textContent === '重新加载')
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
  history.replaceState(null, '', `/?teacher=workbench&course=${courseId}`)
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
    if (url === '/api/learning/teacher-library') return new Response(JSON.stringify({
      items: taskCourse.tasks.map((_, index) => libraryItem(index)), tasks: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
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
  expect(host.textContent).toContain(`material-${releaseIds[3]}.md`)
  expect(localStorage.getItem(`xj.teacher-task-recents.v1:${courseId}`)).toBe(JSON.stringify([taskIds[3], taskIds[0], taskIds[1]]))
  expect(host.querySelector('.t-task-more-menu.on')).toBeNull()
})

it('filters library materials and adds a local upload to the chosen task', async () => {
  history.replaceState(null, '', `/?teacher=workbench&course=${courseId}`)
  const items: ReturnType<typeof libraryItem>[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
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
    if (url === '/api/learning/teacher-library') {
      const body = JSON.parse(String(init?.body)) as { command: Record<string, unknown> }
      if (body.command.action === 'list') return new Response(JSON.stringify({ items, tasks: [] }),
        { status: 200, headers: { 'content-type': 'application/json' } })
      if (body.command.action === 'uploadChunk') {
        const bytes = Uint8Array.from(atob(String(body.command.contentBase64)), char => char.charCodeAt(0))
        const item = body.command.complete ? libraryItem(1, {
          itemId: '00000000-0000-4000-8000-000000000399', taskId: taskIds[1], taskTitle: '任务二',
          taskIds: [taskIds[1]], taskTitles: ['任务二'], title: '现场材料.md', kind: 'file',
          mediaType: 'text/markdown', byteLength: 12, sha256: 'b'.repeat(64), source: 'manual', editable: true,
          groupKey: 'manual-created', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        }) : undefined
        if (item) items.unshift(item)
        return new Response(JSON.stringify({ offset: Number(body.command.offset) + bytes.length,
          ...(item ? { item } : {}) }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error('Unexpected library command ' + String(body.command.action))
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
  expect([...panel.querySelectorAll('.t-material-kind')].map(item => item.textContent?.trim())).toEqual(['文本', '链接'])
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
  Object.defineProperty(file, 'slice', { value: () => ({ arrayBuffer: async () => new TextEncoder().encode('现场材料').buffer }) })
  const input = panel.querySelector<HTMLInputElement>('.t-upload-input')!
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); await settle() })
  expect(panel.textContent).toContain('现场材料.md')
  // 文件落下就开始分片上传；等这一行传完再点提交。
  for (let turn = 0; turn < 20 && panel.querySelector('[role="progressbar"]'); turn++) await wait(10)
  expect(panel.querySelector('[role="progressbar"]')).toBeNull()
  const commit = [...panel.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '全部添加')!
  await act(async () => {
    commit.click()
    await new Promise(resolve => setTimeout(resolve, 25))
    await settle()
  })
  expect(panel.isConnected).toBe(false)
  expect(host.querySelectorAll('.t-library-row').length).toBe(1)
  expect(host.textContent).toContain('现场材料.md')

  await act(async () => { uploadButton.click(); await settle() })
  const reopened = document.querySelector<HTMLElement>('#t-library-upload-panel')!
  const reopenedDestination = reopened.querySelector<HTMLButtonElement>('[aria-label="归属任务"]')!
  await act(async () => { reopenedDestination.click(); await settle() })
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
  history.replaceState(null, '', `/?teacher=workbench&course=${courseId}`)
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
    if (url === '/api/learning/teacher-library') return new Response(JSON.stringify({ items: [], tasks: [] }),
      { status: 200, headers: { 'content-type': 'application/json' } })
    throw new Error('Unexpected ' + url)
  }))
  await act(async () => { root.render(<TeacherSpace />); await settle() })
  const libraryTab = host.querySelector<HTMLButtonElement>('#t-tab-library')
  await act(async () => { libraryTab!.click(); await settle(); await settle() })

  expect([...host.querySelectorAll('.t-task-filter-tab')].map(item => item.textContent)).toEqual(['任务一', '任务二', '任务三'])
  expect(host.querySelector('.t-task-more-trigger')).toBeNull()
})

it('asks before leaving the course while the design tab has unsaved edits', async () => {
  const draftId = '00000000-0000-4000-8000-000000000900'
  const draft = {
    draftId, courseId, revision: 1, updatedAt: '2026-11-30T01:00:00.000Z',
    fields: { title: '草稿任务', summary: '任务内容', requirements: '任务要求', objectives: [], checklist: [],
      publicMaterials: [], assessment: '',
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course', workspaceOps: 'allowed', answers: 'full' } },
  }
  const json = (value: unknown) => new Response(JSON.stringify(value),
    { status: 200, headers: { 'content-type': 'application/json' } })
  history.replaceState(null, '', `/?teacher=workbench&course=${courseId}`)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/learning/context') return json({
      clientNamespace: 'namespace-design', account: accountB,
      identities: [{ key: accountB.key, identity: {
        environmentId: '00000000-0000-4000-8000-000000000001', spaceId: '00000000-0000-4000-8000-000000000002',
        principalId: '00000000-0000-4000-8000-000000000003', kind: 'school', name: accountB.schoolName,
      } }],
    })
    if (url === '/api/learning/manage/course-catalog') return json({ courses: [taskCourse] })
    if (url === '/api/learning/teacher-library') return json({ items: [], tasks: [] })
    if (url === '/api/learning/teacher-task-design') {
      const { command } = JSON.parse(init!.body as string)
      return json(command.action === 'list' ? [draft] : draft)
    }
    throw new Error('Unexpected ' + url)
  }))
  await act(async () => { root.render(<TeacherSpace />); await settle() })
  await act(async () => { host.querySelector<HTMLButtonElement>('#t-tab-design')!.click(); await settle() })
  const openButton = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find(item => item.getAttribute('aria-label')?.startsWith('继续设计'))!
  await act(async () => { openButton.click(); await settle() })
  const title = host.querySelector<HTMLInputElement>(`#t-draft-title-${draftId}`)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, '改过的标题')
    title.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  })
  await act(async () => { host.querySelector<HTMLButtonElement>('.t-tabbar-back')!.click(); await settle() })
  expect(document.body.textContent).toContain('保存这次修改？')
  expect(host.querySelector(`#t-draft-title-${draftId}`)).not.toBeNull()
})
