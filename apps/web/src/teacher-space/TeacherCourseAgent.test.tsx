// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import type { SessionSubject } from '../product/agent-sessions'
import type { ModelSelectionController } from '../product/ModelSelection'
import { TeacherCourseAgent } from './TeacherCourseAgent'

const list = vi.hoisted(() => vi.fn<() => Promise<AgentSession[]>>())
vi.mock('../product/agent-sessions', () => ({
  AgentSessionsClient: class {
    scope: string
    constructor(subject: { teacherTaskKey?: string }) { this.scope = subject.teacherTaskKey ?? 'course' }
    listTeacherCourse = list
  },
  SessionOutbox: class { start() { return undefined } },
}))
vi.mock('../product/ProductAgent', () => ({
  ProductAgent: ({ sessionId }: { sessionId?: string }) => <output>{sessionId ?? 'new conversation'}</output>,
}))
vi.mock('@xunjie/ui/workspace', () => ({ WorkspacePopover: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('@xunjie/ui/foundation', () => ({ FilterRail: () => null }))
vi.mock('@xunjie/ui/icons', () => ({ Icon: () => null }))

it('opens the chosen session for the same task and keeps a new course conversation empty', async () => {
  const taskKey = crypto.randomUUID(), courseId = crypto.randomUUID()
  const subject: SessionSubject = { namespace: 'test', spaceKey: 'test', identity: { kind: 'school', name: '测试教师',
    environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID() } }
  const recent = { sessionId: crypto.randomUUID(), teacherTaskId: taskKey, title: '最新任务对话',
    state: 'ready', updatedAt: '2026-12-09T20:00:00Z' } as AgentSession
  const older = { ...recent, sessionId: crypto.randomUUID(), title: '旧任务对话', updatedAt: '2026-12-09T19:00:00Z' }
  const existingCourse = { ...recent, sessionId: crypto.randomUUID(), teacherTaskId: undefined, title: '已有课程对话' }
  list.mockResolvedValue([recent, older, existingCourse])
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const onOpenHistoryTask = vi.fn()
  const shared = { subject, courseId, selection: {} as ModelSelectionController, readOnly: false, wide: true,
    onSettings() {}, onOpenHistoryTask }
  const button = (title: string) => Array.from(container.querySelectorAll('button')).find(node => node.textContent === title)!
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    await act(async () => root.render(<TeacherCourseAgent key="task" {...shared} taskKey={taskKey} initialSession={recent} />))
    expect(container.querySelector('output')?.textContent).toBe(recent.sessionId)
    await act(async () => button(older.title!).click())
    expect(container.querySelector('output')?.textContent).toBe(older.sessionId)
    expect(onOpenHistoryTask).not.toHaveBeenCalled()
    await act(async () => button('新建课程对话').click())
    expect(onOpenHistoryTask).toHaveBeenCalledExactlyOnceWith()
    await act(async () => root.render(<TeacherCourseAgent key="course" {...shared} initialSession={null} />))
    expect(container.querySelector('output')?.textContent).toBe('new conversation')
  } finally {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})
