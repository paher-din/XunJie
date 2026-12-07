// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { CourseInbox, InboxNotice } from '@xunjie/contracts/course-inbox'
import { InboxWorkspace } from './ProductInbox'

const id = () => crypto.randomUUID()
const at = '2026-12-07T07:00:00Z'

function notice(overrides: Partial<InboxNotice> = {}): InboxNotice {
  return { noticeId: id(), kind: 'new', title: '实验一', courseId: id(), courseName: '数电实验',
    taskId: id(), releaseId: id(), at, read: false, ...overrides }
}

const thread = { threadId: id(), courseId: id(), courseName: '数电实验', personId: id(),
  personName: '教师甲', lastAt: at, preview: '请带上作业', unread: 1 }

async function checkInbox(inbox: CourseInbox, verify: (query: (q: string) => Promise<string>) => Promise<void>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const onReadNotices = vi.fn(), onOpenNotice = vi.fn(), onOpenThread = vi.fn()
  try {
    await act(async () => root.render(<InboxWorkspace role={inbox.role} inbox={inbox} ready error=""
      onRefresh={vi.fn()} contacts={vi.fn()} onReadNotices={onReadNotices} onOpenThread={onOpenThread}
      onSend={vi.fn()} onOpenNotice={onOpenNotice} />))
    const input = host.querySelector('input[aria-label^="搜索收件箱"]') as HTMLInputElement
    expect(input).not.toBeNull()
    await verify(async q => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, q)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      return host.textContent ?? ''
    })
    expect(onReadNotices).not.toHaveBeenCalled()
    expect(onOpenNotice).not.toHaveBeenCalled()
    expect(onOpenThread).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
}

it('finds student task notifications and literal matches without marking anything read', async () => {
  await checkInbox({ role: 'student', notices: [notice(), notice({ kind: 'updated', title: '实验二' }),
    notice({ kind: 'feedback', title: '作业批注' }), notice({ kind: 'feedback', title: '其他反馈' })], threads: [thread] },
  async query => {
    const homework = await query(' 作业 ')
    for (const title of ['实验一', '实验二', '作业批注', '请带上作业']) expect(homework).toContain(title)
    expect(homework).not.toContain('其他反馈')
    const published = await query('任务发布')
    expect(published).toContain('实验一')
    expect(published).not.toContain('实验二')
    expect(await query('学生提交')).toContain('没有匹配')
    expect(await query('作业批注')).toContain('作业批注')
  })
})

it('retains the teacher homework alias for student submissions', async () => {
  await checkInbox({ role: 'teacher', notices: [notice({ kind: 'submitted', title: '学生答卷',
    submissionId: id(), studentId: id(), studentName: '学生甲', attempt: 1, late: false })], threads: [thread] },
  async query => {
    const homework = await query('作业')
    expect(homework).toContain('学生甲')
    expect(homework).toContain('学生提交')
    expect(homework).not.toContain('请带上作业')
  })
})
