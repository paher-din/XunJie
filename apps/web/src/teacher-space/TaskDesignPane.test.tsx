// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TaskDesignPane } from './TaskDesignPane'
import { emptyDraftFields } from './task-design'
import type { SessionSubject } from '../product/agent-sessions'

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
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
  const subject = { identity: { environmentId: 'env', spaceId: 'school', principalId: 'teacher' }, spaceKey: 'key', namespace: 'ns' } as SessionSubject
  const props = { course: { courseId: 'course', name: '课程', tasks: [] }, subject, onOpen: vi.fn(), onPublished: vi.fn(), onDiscuss: vi.fn() }
  try {
    await act(async () => { root.render(<TaskDesignPane {...props} openId={null} />); await settle() })
    expect(host.textContent).toContain('实验')
    await act(async () => { root.render(<TaskDesignPane {...props} openId="draft" />); await settle() })
    const button = (name: string) => Array.from(document.querySelectorAll('button')).find(item => item.textContent?.trim() === name)!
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
