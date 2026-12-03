// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TaskDesignPane } from './TaskDesignPane'
import { requestDesignExit } from './design-exit'
import { emptyDraftFields } from './task-design'
import type { SessionSubject } from '../product/agent-sessions'

const subject = { identity: { environmentId: 'env', spaceId: 'school', principalId: 'teacher' },
  spaceKey: 'key', namespace: 'ns' } as SessionSubject
const settle = async () => { for (let index = 0; index < 6; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const wait = async (ms: number) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) }) }
const button = (name: string) => Array.from(document.querySelectorAll('button'))
  .find(item => item.textContent?.trim() === name || item.getAttribute('aria-label') === name)!
const typeTitle = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  })
}
let courseSeq = 0
const nextCourseId = () => `course-${++courseSeq}`

it('reads a school draft and previews publication for selected students', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fields = { ...emptyDraftFields(), title: '实验', summary: '完成实验', requirements: '提交结果' }
  const draft = { draftId: 'draft', courseId: 'course', revision: 1, updatedAt: '2026-01-01', fields }
  const commands: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    commands.push(command)
    const result = command.action === 'list' ? [draft] : command.action === 'read' ? draft
      : command.action === 'roster' ? [{ principalId: 'student', name: '小明' }]
      : command.action === 'preview' ? { previewId: 'preview', requestId: 'receipt', candidateReleaseId: 'release', blocking: [], fields, scope: 'selected', studentIds: ['student'] } : null
    return new Response(JSON.stringify(result), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const props = { course: { courseId: nextCourseId(), name: '课程', tasks: [] }, subject, onOpen: vi.fn(), onPublished: vi.fn(), onDiscuss: vi.fn() }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId={null} />); await settle() })
    expect(host.textContent).toContain('实验')
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />); await settle() })
    await act(async () => { button('发布任务').click(); await settle() })
    const selected = Array.from(document.querySelectorAll('input[type=radio]'))[1] as HTMLInputElement
    await act(async () => { selected.click(); await settle() })
    const student = Array.from(document.querySelectorAll('input[type=checkbox]'))[0] as HTMLInputElement
    await act(async () => { student.click(); button('预览发布').click(); await settle() })
    expect(commands.find(command => command.action === 'preview')).toMatchObject({ draftId: 'draft', revision: 1, scope: 'selected', studentIds: ['student'] })
    expect(document.body.textContent).toContain('学生将看到')
  } finally {
    await act(async () => { root.unmount(); await settle() })
    host.remove(); vi.unstubAllGlobals()
  }
})

it('recovers an unconfirmed local publication after reopening the draft', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fields = { ...emptyDraftFields(), title: '待恢复任务', summary: '发布响应已丢失', requirements: '继续确认' }
  const draft = { draftId: '00000000-0000-4000-8000-000000000201', courseId: 'course', revision: 1,
    updatedAt: '2026-11-30T00:00:00.000Z', fields }
  const preview = {
    draftId: draft.draftId, revision: 1, previewId: '00000000-0000-4000-8000-000000000202',
    requestId: '00000000-0000-4000-8000-000000000203',
    candidateReleaseId: '00000000-0000-4000-8000-000000000204', blocking: [],
    fields, scope: 'course',
  }
  const publication = { taskId: '00000000-0000-4000-8000-000000000205',
    releaseId: '00000000-0000-4000-8000-000000000206', publishedAt: '2026-11-30T00:00:00.000Z' }
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    const value = command.action === 'list' ? [draft]
      : command.action === 'read' ? draft
        : command.action === 'publicationForDraft' ? { preview, result: null }
          : command.action === 'confirm' ? publication : null
    return new Response(JSON.stringify(value), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const onPublished = vi.fn()
  const props = { course: { courseId: nextCourseId(), name: '课程', tasks: [] }, subject,
    onOpen: vi.fn(), onPublished, onDiscuss: vi.fn() }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId={null} />); await settle() })
    await act(async () => { root.render(<TaskDesignPane {...props} openId={draft.draftId} />); await settle() })
    expect(document.body.textContent).toContain('已恢复未完成的发布')
    expect(document.body.textContent).toContain('学生将看到')
    await act(async () => { button('确认发布').click(); await settle() })
    expect(onPublished.mock.calls[0]?.[0]).toMatchObject({
      taskId: publication.taskId,
      title: fields.title,
      releases: expect.arrayContaining([expect.objectContaining({ releaseId: publication.releaseId })]),
    })
    expect(onPublished).toHaveBeenCalledTimes(1)
  } finally {
    await act(async () => { root.unmount(); await settle() })
    document.body.replaceChildren(); vi.unstubAllGlobals()
  }
})

it('merges a working update into its task row and shows the latest publication', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const taskId = 'task'
  const fields = { ...emptyDraftFields(), title: '实验草稿', summary: '草稿内容', requirements: '提交结果',
    checklist: [{ itemId: 'item', text: '核对结果' }] }
  const draft = { draftId: 'draft', courseId: 'course', taskId, baseReleaseId: 'release', revision: 2,
    updatedAt: '2026-11-30T08:30:00.000Z', fields }
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([draft]), { status: 200 })))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const props = {
    course: { courseId: nextCourseId(), name: '课程', tasks: [{
      taskId, title: '实验', summary: '已发布内容',
      releases: [{ releaseId: 'release', publishedAt: '2026-11-29T01:00:00.000Z', objectives: ['核对结果'] }],
    }] },
    subject, onOpen: vi.fn(), onPublished: vi.fn(), onDiscuss: vi.fn(),
  }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId={null} />); await settle() })
    expect(host.querySelectorAll('.t-project-row')).toHaveLength(1)
    expect(host.textContent).toContain('草稿')
    expect(host.querySelector('.t-recent-release')?.textContent).toContain('最近发布')
  } finally {
    await act(async () => { root.unmount(); await settle() })
    document.body.replaceChildren(); vi.unstubAllGlobals()
  }
})

it('opens a published task and its history without creating an update draft', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const taskId = 'task'
  const releaseId = 'release'
  const fields = { ...emptyDraftFields(), title: '实验', summary: '已发布内容', requirements: '提交结果',
    checklist: [{ itemId: 'item', text: '核对结果' }] }
  const result = {
    taskId, currentReleaseId: releaseId,
    versions: [{ releaseId, publishedAt: '2026-11-29T01:00:00.000Z', title: '实验', isCurrent: true }],
    selected: { taskId, releaseId, publishedAt: '2026-11-29T01:00:00.000Z', isCurrent: true,
      fields, settings: { scope: 'course', studentIds: [] } },
    draft: null,
  }
  const commands: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    commands.push(command)
    const value = command.action === 'list' ? []
      : command.action === 'releaseDesign' ? result
        : command.action === 'roster' ? [] : null
    return new Response(JSON.stringify(value), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const props = {
    course: { courseId: nextCourseId(), name: '课程', tasks: [{
      taskId, title: '实验', summary: '已发布内容',
      releases: [{ releaseId, publishedAt: '2026-11-29T01:00:00.000Z', objectives: ['核对结果'] }],
    }] },
    subject, onOpen: vi.fn(), onPublished: vi.fn(), onDiscuss: vi.fn(),
  }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId={taskId} />); await settle() })
    expect(button('已发布')).toBeTruthy()
    expect(commands.some(command => command.action === 'revise')).toBe(false)
    const title = document.getElementById(`t-draft-title-${taskId}`) as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, '未保存标题')
      title.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    })
    await act(async () => {
      root.render(<TaskDesignPane {...props} course={{ ...props.course, tasks: props.course.tasks.map(task => ({
        ...task, releases: task.releases.map(release => ({ ...release })),
      })) }} openId={taskId} />)
      await settle()
    })
    expect((document.getElementById(`t-draft-title-${taskId}`) as HTMLInputElement).value).toBe('未保存标题')
    await act(async () => { button('发布历史').click(); await settle() })
    expect(document.body.textContent).toContain('当前发布')
    await act(async () => {
      ;(document.querySelector('.t-history-list button') as HTMLButtonElement).click()
      await settle()
    })
    expect(document.body.textContent).toContain('当前发布 · 只读')
    const readerButtons = Array.from(document.querySelector('.t-history-reader')!.querySelectorAll('button'))
      .map(item => item.textContent?.trim() || item.getAttribute('aria-label'))
    expect(readerButtons).toEqual(['返回当前设计'])
    expect(commands.some(command => command.action === 'releaseDesign' && command.releaseId === releaseId)).toBe(true)
    await act(async () => { button('返回当前设计').click(); await settle() })
    expect((document.getElementById(`t-draft-title-${taskId}`) as HTMLInputElement).value).toBe('未保存标题')
  } finally {
    await act(async () => { root.unmount(); await settle() })
    document.body.replaceChildren(); vi.unstubAllGlobals()
  }
})

it('saves current inputs before opening the setting-only publication flow', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const taskId = 'task'
  const releaseId = 'release'
  const publishedFields = { ...emptyDraftFields(), title: '实验', summary: '已发布内容', requirements: '提交结果',
    checklist: [{ itemId: 'item', text: '核对结果' }] }
  const staleDraftFields = { ...publishedFields, title: '旧草稿标题' }
  const draft = { draftId: 'draft', courseId: 'course', taskId, baseReleaseId: releaseId, revision: 2,
    updatedAt: '2026-11-30T01:00:00.000Z', fields: staleDraftFields }
  const result = {
    taskId, currentReleaseId: releaseId,
    versions: [{ releaseId, publishedAt: '2026-11-29T01:00:00.000Z', title: '实验', isCurrent: true }],
    selected: { taskId, releaseId, publishedAt: '2026-11-29T01:00:00.000Z', isCurrent: true,
      fields: publishedFields, settings: { scope: 'course', studentIds: [] } },
    draft,
  }
  const commands: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    commands.push(command)
    const value = command.action === 'list' ? []
      : command.action === 'releaseDesign' ? result
        : command.action === 'roster' ? []
          : command.action === 'save' ? { ...draft, revision: 3, fields: command.fields }
            : command.action === 'preview' ? { previewId: 'preview', requestId: 'receipt',
              candidateReleaseId: 'next-release', blocking: [], fields: publishedFields,
              scope: 'course', deadlineAt: command.deadlineAt } : null
    return new Response(JSON.stringify(value), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const props = {
    course: { courseId: nextCourseId(), name: '课程', tasks: [{
      taskId, title: '实验', summary: '已发布内容',
      releases: [{ releaseId, publishedAt: '2026-11-29T01:00:00.000Z', objectives: ['核对结果'] }],
    }] },
    subject, onOpen: vi.fn(), onPublished: vi.fn(), onDiscuss: vi.fn(),
  }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId={taskId} />); await settle() })
    const title = document.getElementById('t-draft-title-draft') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, '实验')
      title.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    })
    await act(async () => { button('已发布').click(); await settle() })
    await act(async () => { button('调整发布设置').click(); await settle() })
    const deadline = document.querySelector('input[type=datetime-local]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(deadline, '2027-01-01T10:00')
      deadline.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    })
    await act(async () => { button('预览发布').click(); await settle() })
    const saveIndex = commands.findIndex(command => command.action === 'save')
    const previewIndex = commands.findIndex(command => command.action === 'preview')
    expect(saveIndex).toBeGreaterThan(-1)
    expect(previewIndex).toBeGreaterThan(saveIndex)
    expect(commands[saveIndex]).toMatchObject({ fields: { title: '实验' } })
  } finally {
    await act(async () => { root.unmount(); await settle() })
    document.body.replaceChildren(); vi.unstubAllGlobals()
  }
})

it('creates an update draft only after a published task is changed and saved', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const taskId = 'task'
  const releaseId = 'release'
  const fields = { ...emptyDraftFields(), title: '实验', summary: '已发布内容', requirements: '提交结果',
    checklist: [{ itemId: 'item', text: '核对结果' }] }
  const result = {
    taskId, currentReleaseId: releaseId,
    versions: [{ releaseId, publishedAt: '2026-11-29T01:00:00.000Z', title: '实验', isCurrent: true }],
    selected: { taskId, releaseId, publishedAt: '2026-11-29T01:00:00.000Z', isCurrent: true,
      fields, settings: { scope: 'course', studentIds: [] } },
    draft: null,
  }
  const commands: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    commands.push(command)
    const created = { draftId: 'draft', courseId: 'course', taskId, baseReleaseId: releaseId,
      revision: 1, updatedAt: '2026-11-30T01:00:00.000Z', fields }
    const value = command.action === 'list' ? []
      : command.action === 'releaseDesign' ? result
        : command.action === 'revise' ? created
          : command.action === 'save' ? { ...created, revision: 2, fields: command.fields }
            : null
    return new Response(JSON.stringify(value), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const props = {
    course: { courseId: nextCourseId(), name: '课程', tasks: [{
      taskId, title: '实验', summary: '已发布内容',
      releases: [{ releaseId, publishedAt: '2026-11-29T01:00:00.000Z', objectives: ['核对结果'] }],
    }] },
    subject, onOpen: vi.fn(), onPublished: vi.fn(), onDiscuss: vi.fn(),
  }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId={taskId} />); await settle() })
    expect(commands.some(command => command.action === 'revise')).toBe(false)
    const title = document.getElementById(`t-draft-title-${taskId}`) as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, '修订任务')
      title.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    })
    expect(button('更新')).toBeTruthy()
    await act(async () => { button('保存草稿').click(); await settle() })
    expect(commands.map(command => command.action)).toEqual(expect.arrayContaining(['revise', 'save']))
    expect(commands.find(command => command.action === 'save')).toMatchObject({ fields: { title: '修订任务' } })
  } finally {
    await act(async () => { root.unmount(); await settle() })
    document.body.replaceChildren(); vi.unstubAllGlobals()
  }
})

it('holds the first list paint with structure instead of loading copy', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let release: (() => void) | undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.stubGlobal('fetch', vi.fn(async () => { await gate; return new Response(JSON.stringify([]), { status: 200 }) }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const props = { course: { courseId: nextCourseId(), name: '课程', tasks: [] }, subject,
    onOpen: vi.fn(), onPublished: vi.fn(), onDiscuss: vi.fn() }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId={null} />); await settle() })
    expect(host.querySelectorAll('.t-project-row--skeleton')).toHaveLength(0)
    expect(host.querySelector('[role=status]')?.getAttribute('aria-label')).toBe('正在读取任务')
    expect(host.textContent).not.toContain('正在读取任务')
    await wait(320)
    expect(host.querySelectorAll('.t-project-row--skeleton')).toHaveLength(2)
    await act(async () => { release?.(); await settle() })
    await wait(520)
    expect(host.querySelectorAll('.t-project-row--skeleton')).toHaveLength(0)
    expect(host.textContent).toContain('任务写清要求并发布后')
  } finally {
    await act(async () => { root.unmount(); await settle() })
    host.remove(); vi.unstubAllGlobals()
  }
})

it('reopens a just-read draft straight from cache', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fields = { ...emptyDraftFields(), title: '实验', summary: '完成实验', requirements: '提交结果' }
  const draft = { draftId: 'draft', courseId: 'course', revision: 1, updatedAt: '2026-01-01', fields }
  const commands: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    commands.push(command)
    return new Response(JSON.stringify(command.action === 'list' ? [draft] : draft), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const props = { course: { courseId: nextCourseId(), name: '课程', tasks: [] }, subject,
    onOpen: vi.fn(), onPublished: vi.fn(), onDiscuss: vi.fn() }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId={null} />); await settle() })
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />); await settle() })
    await act(async () => { root.render(<TaskDesignPane {...props} openId={null} />); await settle() })
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />) })
    expect(host.querySelector('.t-designer--skeleton')).toBeNull()
    expect(host.querySelector('.t-designer')).toBeTruthy()
    expect(commands.filter(command => command.action === 'read')).toHaveLength(1)
  } finally {
    await act(async () => { root.unmount(); await settle() })
    host.remove(); vi.unstubAllGlobals()
  }
})

it('lights the save action for a trailing space and normalizes it back', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fields = { ...emptyDraftFields(), title: '实验', summary: '完成实验', requirements: '提交结果' }
  const draft = { draftId: 'draft', courseId: 'course', revision: 1, updatedAt: '2026-01-01', fields }
  const commands: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    commands.push(command)
    return new Response(JSON.stringify(command.action === 'list' ? [draft] : draft), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const props = { course: { courseId: nextCourseId(), name: '课程', tasks: [] }, subject,
    onOpen: vi.fn(), onPublished: vi.fn(), onDiscuss: vi.fn() }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />); await settle() })
    expect(button('保存草稿').disabled).toBe(true)
    await typeTitle(document.getElementById('t-draft-title-draft') as HTMLInputElement, '实验 ')
    expect(button('保存草稿').disabled).toBe(false)
    expect(document.querySelector('.t-designer-save-state')?.textContent).toBe('有未保存的修改')
    await act(async () => { button('保存草稿').click(); await settle() })
    expect(commands.some(command => command.action === 'save')).toBe(false)
    expect((document.getElementById('t-draft-title-draft') as HTMLInputElement).value).toBe('实验')
    expect(button('保存草稿').disabled).toBe(true)
    expect(document.querySelector('.t-designer-save-state')?.textContent).toBe('草稿已保存')
  } finally {
    await act(async () => { root.unmount(); await settle() })
    document.body.replaceChildren(); vi.unstubAllGlobals()
  }
})

it('asks before leaving unsaved edits and restores the saved version on discard', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fields = { ...emptyDraftFields(), title: '实验', summary: '完成实验', requirements: '提交结果' }
  const draft = { draftId: 'draft', courseId: 'course', revision: 1, updatedAt: '2026-01-01', fields }
  const commands: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    commands.push(command)
    return new Response(JSON.stringify(command.action === 'list' ? [draft] : draft), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const onOpen = vi.fn()
  const props = { course: { courseId: nextCourseId(), name: '课程', tasks: [] }, subject,
    onOpen, onPublished: vi.fn(), onDiscuss: vi.fn() }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />); await settle() })
    await typeTitle(document.getElementById('t-draft-title-draft') as HTMLInputElement, '新标题')
    await act(async () => { button('返回任务列表').click(); await settle() })
    expect(document.body.textContent).toContain('保存这次修改？')
    expect(document.body.textContent).toContain('「新标题」还有未保存的修改')
    expect(onOpen).not.toHaveBeenCalled()
    await act(async () => { button('直接退出').click(); await settle() })
    expect(onOpen).toHaveBeenCalledWith(null)
    expect(commands.some(command => command.action === 'save')).toBe(false)
    expect((document.getElementById('t-draft-title-draft') as HTMLInputElement).value).toBe('实验')
    await act(async () => { root.render(<TaskDesignPane {...props} openId={null} />); await settle() })
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />); await settle() })
    expect((document.getElementById('t-draft-title-draft') as HTMLInputElement).value).toBe('实验')
  } finally {
    await act(async () => { root.unmount(); await settle() })
    document.body.replaceChildren(); vi.unstubAllGlobals()
  }
})

it('saves before leaving and reopens with the saved title', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fields = { ...emptyDraftFields(), title: '实验', summary: '完成实验', requirements: '提交结果' }
  const draft = { draftId: 'draft', courseId: 'course', revision: 1, updatedAt: '2026-01-01', fields }
  let stored = draft
  const commands: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    commands.push(command)
    if (command.action === 'save') stored = { ...draft, revision: 2, fields: command.fields }
    return new Response(JSON.stringify(command.action === 'list' ? [stored] : stored), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const onOpen = vi.fn()
  const props = { course: { courseId: nextCourseId(), name: '课程', tasks: [] }, subject,
    onOpen, onPublished: vi.fn(), onDiscuss: vi.fn() }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />); await settle() })
    await typeTitle(document.getElementById('t-draft-title-draft') as HTMLInputElement, '新标题')
    await act(async () => { button('返回任务列表').click(); await settle() })
    await act(async () => { button('保存后退出').click(); await settle() })
    expect(commands.find(command => command.action === 'save')).toMatchObject({ fields: { title: '新标题' } })
    expect(onOpen).toHaveBeenCalledWith(null)
    await act(async () => { root.render(<TaskDesignPane {...props} openId={null} />); await settle() })
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />); await settle() })
    expect((document.getElementById('t-draft-title-draft') as HTMLInputElement).value).toBe('新标题')
  } finally {
    await act(async () => { root.unmount(); await settle() })
    document.body.replaceChildren(); vi.unstubAllGlobals()
  }
})

it('keeps the dialog open with the failure when saving before exit fails', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fields = { ...emptyDraftFields(), title: '实验', summary: '完成实验', requirements: '提交结果' }
  const draft = { draftId: 'draft', courseId: 'course', revision: 1, updatedAt: '2026-01-01', fields }
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    if (command.action === 'save') return new Response(JSON.stringify({ error: 'unavailable' }), { status: 500 })
    return new Response(JSON.stringify(command.action === 'list' ? [draft] : draft), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const onOpen = vi.fn()
  const props = { course: { courseId: nextCourseId(), name: '课程', tasks: [] }, subject,
    onOpen, onPublished: vi.fn(), onDiscuss: vi.fn() }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />); await settle() })
    await typeTitle(document.getElementById('t-draft-title-draft') as HTMLInputElement, '新标题')
    await act(async () => { button('返回任务列表').click(); await settle() })
    await act(async () => { button('保存后退出').click(); await settle() })
    expect(onOpen).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('保存这次修改？')
    expect(document.body.textContent).toContain('操作尚未确认，请重试。当前输入仍保留。')
  } finally {
    await act(async () => { root.unmount(); await settle() })
    document.body.replaceChildren(); vi.unstubAllGlobals()
  }
})

it('guards external navigation through the registered exit request', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fields = { ...emptyDraftFields(), title: '实验', summary: '完成实验', requirements: '提交结果' }
  const draft = { draftId: 'draft', courseId: 'course', revision: 1, updatedAt: '2026-01-01', fields }
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { command } = JSON.parse(init.body as string)
    return new Response(JSON.stringify(command.action === 'list' ? [draft] : draft), { status: 200 })
  }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const props = { course: { courseId: nextCourseId(), name: '课程', tasks: [] }, subject,
    onOpen: vi.fn(), onPublished: vi.fn(), onDiscuss: vi.fn() }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />); await settle() })
    const cleanProceed = vi.fn()
    await act(async () => { requestDesignExit(cleanProceed); await settle() })
    expect(cleanProceed).toHaveBeenCalledTimes(1)
    await typeTitle(document.getElementById('t-draft-title-draft') as HTMLInputElement, '新标题')
    const proceed = vi.fn()
    await act(async () => { requestDesignExit(proceed); await settle() })
    expect(proceed).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('保存这次修改？')
    await act(async () => { button('直接退出').click(); await settle() })
    expect(proceed).toHaveBeenCalledTimes(1)
    expect((document.getElementById('t-draft-title-draft') as HTMLInputElement).value).toBe('实验')
  } finally {
    await act(async () => { root.unmount(); await settle() })
    document.body.replaceChildren(); vi.unstubAllGlobals()
  }
})
