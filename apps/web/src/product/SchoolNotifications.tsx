import { useEffect, useRef, useState } from 'react'
import type { InboxNotice } from '@xunjie/contracts/course-inbox'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { toast } from '@xunjie/ui/feedback'
import { EmptyState } from '@xunjie/ui/empty'
import './school-notifications.css'

export type SchoolNotice = InboxNotice

/** The bell is the quick look; the sidebar inbox is the full surface, and both read one poll. */
export function SchoolNotifications({ notices, ready, error, open, onOpenChange, onRefresh, onRead, onOpen }: {
  notices: SchoolNotice[]; ready: boolean; error: string; open: boolean; onOpenChange: (open: boolean) => void
  onRefresh: () => void; onRead: (ids: string[]) => Promise<void>; onOpen: (notice: SchoolNotice) => Promise<void>
}) {
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const [openedFeedback, setOpenedFeedback] = useState<string | null>(null)
  const unread = notices.filter(notice => !notice.read)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onOpenChange(false) }
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { onOpenChange(false); trigger.current?.focus() }
    }
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', keydown)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', keydown) }
  }, [open, onOpenChange])
  async function perform(operation: () => Promise<void>) {
    if (pendingRef.current) return
    pendingRef.current = true; setPending(true)
    try { await operation() } catch (cause) { toast.error(cause instanceof Error ? cause.message : '通知操作未完成，请重试。') }
    finally { pendingRef.current = false; setPending(false) }
  }
  return <div className="school-notifications" ref={root}>
    <Button ref={trigger} variant="outline" aria-expanded={open} aria-controls="school-notification-list"
      onClick={() => onOpenChange(!open)}>学校通知{unread.length ? ` · ${unread.length} 条未读` : ''}</Button>
    {open && <section id="school-notification-list" className="school-notification-panel" aria-label="学校通知" aria-busy={pending}>
      <div className="school-notification-heading"><h2>学校通知</h2>
        {unread.length > 0 && <Button variant="outline" disabled={pending} onClick={() => void perform(() => onRead(unread.map(item => item.noticeId)))}>全部已读</Button>}</div>
      {error && <EmptyState scale="row" tone="danger" role="alert" icon={<Icon name="danger-triangle" size={16} />}
        title="通知没有读出来" description="连接还在就可以重试；学校连接已断开时，先去设置重连。"
        actions={<Button variant="outline" disabled={pending} onClick={onRefresh}>重试</Button>} />}
      {!ready && !error && !notices.length && <p role="status">正在读取通知…</p>}
      {ready && !notices.length && <EmptyState scale="menu" title="没有新通知" description="任务发布、更新和教师反馈会在这里提醒。" />}
      <ul>{[...notices].sort((a, b) => b.at.localeCompare(a.at)).map(notice => <li key={notice.noticeId}>
        <button type="button" className="school-notification-open" disabled={pending}
          aria-expanded={notice.kind === 'feedback' ? openedFeedback === notice.noticeId : undefined}
          onClick={() => void perform(async () => {
            if (notice.kind !== 'feedback') return onOpen(notice)
            setOpenedFeedback(current => current === notice.noticeId ? null : notice.noticeId)
            if (!notice.read) await onRead([notice.noticeId])
          })}>
          <span>{notice.title}</span><span className="school-notification-meta">{notice.kind === 'feedback' ? '教师反馈' : notice.kind === 'new' ? '新任务' : '任务已更新'} · {notice.read ? '已读' : '未读'}
            <time dateTime={notice.at}>{new Date(notice.at).toLocaleString('zh-CN')}</time></span>
        </button>
        {!notice.read && <Button variant="outline" disabled={pending} onClick={() => void perform(() => onRead([notice.noticeId]))}>标为已读</Button>}
        {notice.feedback && openedFeedback === notice.noticeId && <div className="school-notification-feedback" role="region" aria-label="教师反馈">
          {notice.feedback.revisionRequested ? <strong>请修订后再提交</strong> : notice.feedback.state === 'done' && <strong>已完成审阅</strong>}
          <p className="preserve-lines">{notice.feedback.text}</p>
        </div>}
      </li>)}</ul>
    </section>}
  </div>
}
