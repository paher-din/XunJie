import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { submissionFeedbackSchema } from '@xunjie/contracts/school-deliveries'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { toast } from '@xunjie/ui/feedback'
import { learningSubjectRequest } from './learningTransport'
import { useViewPolling } from './useViewPolling'
import { EmptyState } from '@xunjie/ui/empty'
import './school-notifications.css'

const noticesSchema = z.object({ notices: z.array(z.object({
  noticeId: z.string(), courseId: z.string(), taskId: z.string(), releaseId: z.string(),
  kind: z.enum(['new', 'updated', 'feedback']), title: z.string(), updatedAt: z.string(), read: z.boolean(),
  feedback: submissionFeedbackSchema.optional(),
})) })
export type SchoolNotice = z.infer<typeof noticesSchema>['notices'][number]

function storedNotices(storageKey: string) {
  try { return noticesSchema.parse(JSON.parse(localStorage.getItem(storageKey) ?? 'null')).notices }
  catch { return [] }
}

export function useSchoolNotifications({ identity, spaceKey, namespace, enabled, refreshCatalog, onShow }: {
  identity?: SpaceIdentity; spaceKey?: string; namespace: string; enabled: boolean
  refreshCatalog: () => Promise<unknown>; onShow: () => void
}) {
  const scope = JSON.stringify([namespace, identity?.environmentId, identity?.spaceId, identity?.principalId])
  const storageKey = 'xj.school-notices.' + scope
  const [state, setState] = useState<{ scope: string; notices: SchoolNotice[]; ready: boolean; error: string }>(
    () => ({ scope, notices: storedNotices(storageKey), ready: false, error: '' }))
  const current = useRef({ scope, enabled }); current.current = { scope, enabled }
  const readRevision = useRef(0)
  const controllers = useRef(new Set<AbortController>())
  const toastIds = useRef(new Set<string | number>())
  useEffect(() => {
    setState({ scope, notices: storedNotices(storageKey), ready: false, error: '' })
    return () => {
      controllers.current.forEach(controller => controller.abort()); controllers.current.clear()
      toastIds.current.forEach(id => toast.dismiss(id)); toastIds.current.clear()
    }
  }, [scope, enabled])
  const applies = () => current.current.scope === scope && current.current.enabled
  function publish(notices: SchoolNotice[]) {
    if (!applies()) return
    setState({ scope, notices, ready: true, error: '' })
    try { localStorage.setItem(storageKey, JSON.stringify({ notices })) } catch { /* School keeps read state. */ }
  }
  async function request(body?: { noticeIds: string[] }) {
    if (!identity || !spaceKey || !enabled) throw new Error('请重新连接学校后重试。')
    const controller = new AbortController(); controllers.current.add(controller)
    try { return noticesSchema.parse(await learningSubjectRequest(identity, spaceKey, namespace,
      'course-notifications', body, 30000, controller.signal)).notices }
    finally { controllers.current.delete(controller) }
  }
  async function refresh() {
    const revision = readRevision.current
    await Promise.allSettled([refreshCatalog(), (async () => {
      try {
        const notices = await request()
        if (!applies() || revision !== readRevision.current) return
        publish(notices)
        let seen: string[] = []
        try { seen = JSON.parse(localStorage.getItem(storageKey + '.seen') ?? '[]') } catch { /* Optional toast history. */ }
        if (!Array.isArray(seen)) seen = []
        const seenIds = new Set(seen)
        const incoming = notices.filter(notice => !notice.read && !seenIds.has(notice.noticeId))
        notices.forEach(notice => seenIds.add(notice.noticeId))
        try { localStorage.setItem(storageKey + '.seen', JSON.stringify([...seenIds].slice(-2000))) } catch { /* Optional. */ }
        if (incoming.length) {
          const title = incoming.length === 1
            ? `「${incoming[0].title}」${incoming[0].kind === 'feedback' ? '收到教师反馈' : incoming[0].kind === 'new' ? '已发布' : '已更新'}`
            : `收到 ${incoming.length} 条课程通知`
          toastIds.current.add(toast.info(title, { action: { label: '查看通知', onClick: onShow } }))
        }
      } catch {
        if (applies()) setState(previous => ({ ...previous, scope, error: '学校通知暂时无法刷新，请重试。' }))
      }
    })()])
  }
  useViewPolling(refresh, scope + ':' + spaceKey, 30000, enabled && !!identity && !!spaceKey)
  async function markRead(noticeIds: string[]) {
    ++readRevision.current
    try {
      const notices = await request({ noticeIds })
      if (applies()) { ++readRevision.current; publish(notices) }
    } catch {
      if (applies()) setState(previous => ({ ...previous, error: '未能保存已读状态，请重试。' }))
      throw new Error('未能保存已读状态，请重试。')
    }
  }
  return { ...(state.scope === scope ? state : { notices: [], ready: false, error: '' }), refresh, markRead }
}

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
      <ul>{[...notices].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(notice => <li key={notice.noticeId}>
        <button type="button" className="school-notification-open" disabled={pending}
          aria-expanded={notice.kind === 'feedback' ? openedFeedback === notice.noticeId : undefined}
          onClick={() => void perform(async () => {
            if (notice.kind !== 'feedback') return onOpen(notice)
            setOpenedFeedback(current => current === notice.noticeId ? null : notice.noticeId)
            if (!notice.read) await onRead([notice.noticeId])
          })}>
          <span>{notice.title}</span><span className="school-notification-meta">{notice.kind === 'feedback' ? '教师反馈' : notice.kind === 'new' ? '新任务' : '任务已更新'} · {notice.read ? '已读' : '未读'}
            <time dateTime={notice.updatedAt}>{new Date(notice.updatedAt).toLocaleString('zh-CN')}</time></span>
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
