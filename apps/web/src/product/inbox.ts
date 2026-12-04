import { useEffect, useRef, useState } from 'react'
import {
  courseInboxSchema, inboxContactsSchema, inboxSendResultSchema, inboxThreadViewSchema,
  type CourseInbox, type InboxContact, type InboxMessage, type InboxNotice, type InboxThread,
} from '@xunjie/contracts/course-inbox'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { toast } from '@xunjie/ui/feedback'
import { learningSubjectRequest } from './learningTransport'
import { useViewPolling } from './useViewPolling'

export type { InboxContact, InboxMessage, InboxNotice, InboxThread }

const cacheSchema = courseInboxSchema
const EMPTY: CourseInbox = { role: 'student', notices: [], threads: [] }

function stored(storageKey: string): CourseInbox | null {
  try { return cacheSchema.parse(JSON.parse(localStorage.getItem(storageKey) ?? 'null')) } catch { return null }
}

function unreadOf(inbox: CourseInbox | null) {
  if (!inbox) return 0
  return inbox.notices.filter(notice => !notice.read).length + inbox.threads.reduce((sum, thread) => sum + thread.unread, 0)
}

/**
 * One poll feeds the bell, the sidebar badge and the inbox page, so the three can never disagree
 * about what is unread. The teacher variant reads submissions instead of publication notices.
 */
export function useCourseInbox({ identity, spaceKey, namespace, enabled, teacher = false, refreshCatalog, onShow }: {
  identity?: SpaceIdentity; spaceKey?: string; namespace: string; enabled: boolean; teacher?: boolean
  refreshCatalog?: () => Promise<unknown>; onShow: () => void
}) {
  const scope = JSON.stringify([namespace, identity?.environmentId, identity?.spaceId, identity?.principalId, teacher ? 'teacher' : 'student'])
  const storageKey = 'xj.course-inbox.' + scope
  const [state, setState] = useState<{ scope: string; inbox: CourseInbox; ready: boolean; error: string }>(
    () => ({ scope, inbox: stored(storageKey) ?? EMPTY, ready: false, error: '' }))
  const current = useRef({ scope, enabled }); current.current = { scope, enabled }
  const readRevision = useRef(0)
  const controllers = useRef(new Set<AbortController>())
  const toastIds = useRef(new Set<string | number>())
  useEffect(() => {
    setState({ scope, inbox: stored(storageKey) ?? EMPTY, ready: false, error: '' })
    return () => {
      controllers.current.forEach(controller => controller.abort()); controllers.current.clear()
      toastIds.current.forEach(id => toast.dismiss(id)); toastIds.current.clear()
    }
  }, [scope, enabled])
  const applies = () => current.current.scope === scope && current.current.enabled
  function keep(seenKey: string, keys: string[]) {
    let seen: string[] = []
    try { seen = JSON.parse(localStorage.getItem(seenKey) ?? '[]') } catch { /* Toast history is optional. */ }
    if (!Array.isArray(seen)) seen = []
    try { localStorage.setItem(seenKey, JSON.stringify([...new Set([...seen.filter(key => typeof key === 'string'), ...keys])].slice(-2000))) } catch { /* Optional. */ }
    return new Set(seen)
  }
  function publish(inbox: CourseInbox) {
    if (!applies()) return
    setState({ scope, inbox, ready: true, error: '' })
    try { localStorage.setItem(storageKey, JSON.stringify(inbox)) } catch { /* The school keeps read state. */ }
  }
  async function request(route: string, body?: unknown) {
    if (!identity || !spaceKey || !enabled) throw new Error('请重新连接学校后重试。')
    const controller = new AbortController(); controllers.current.add(controller)
    try {
      return await learningSubjectRequest(identity, spaceKey, namespace, route, body, 30000, controller.signal, teacher)
    } finally { controllers.current.delete(controller) }
  }
  function announce(inbox: CourseInbox) {
    const noticeSeen = keep(storageKey + '.notices-seen', inbox.notices.map(notice => notice.noticeId))
    const notices = inbox.notices.filter(notice => !notice.read && !noticeSeen.has(notice.noticeId))
    if (notices.length) {
      const first = notices[0]!
      const title = notices.length === 1
        ? teacher ? `「${first.studentName ?? '学生'}」提交了${first.attempt && first.attempt > 1 ? '新版本' : '作业'}`
          : first.kind === 'feedback' ? `「${first.title}」收到教师反馈`
            : `「${first.title}」${first.kind === 'updated' ? '已更新' : '已发布'}`
        : teacher ? `收到 ${notices.length} 份新提交` : `收到 ${notices.length} 条课程通知`
      toastIds.current.add(toast.info(title, { action: { label: '查看收件箱', onClick: onShow } }))
    }
    const messageKey = (thread: InboxThread) => `${thread.threadId}|${thread.lastAt}`
    const unread = inbox.threads.filter(thread => thread.unread > 0)
    const messageSeen = keep(storageKey + '.messages-seen', unread.map(messageKey))
    const messages = unread.filter(thread => !messageSeen.has(messageKey(thread)))
    if (messages.length) {
      const first = messages[0]!
      toastIds.current.add(toast.info(messages.length === 1
        ? `「${first.personName}」给你发来消息` : `收到 ${messages.length} 条新消息`,
      { action: { label: '查看收件箱', onClick: onShow } }))
    }
  }
  async function refresh() {
    const revision = readRevision.current
    const catalog = refreshCatalog ? refreshCatalog() : Promise.resolve()
    await Promise.allSettled([catalog, (async () => {
      try {
        const inbox = courseInboxSchema.parse(await request('course-inbox'))
        if (!applies() || revision !== readRevision.current) return
        announce(inbox)
        publish(inbox)
      } catch {
        if (applies()) setState(previous => ({ ...previous, scope, error: '收件箱暂时无法刷新，请重试。' }))
      }
    })()])
  }
  useViewPolling(refresh, scope + ':' + spaceKey, 30000, enabled && !!identity && !!spaceKey)
  /** The server answers with codes; only a human message is worth showing word for word. */
  function readable(cause: unknown, fallback: string) {
    const message = cause instanceof Error ? cause.message : ''
    return message && !/^[a-z][a-z-]*$/.test(message) ? message : fallback
  }
  async function attempt<T>(operation: () => Promise<T>, fallback: string): Promise<T> {
    try { return await operation() }
    catch (cause) { throw new Error(readable(cause, fallback)) }
  }
  async function markNoticesRead(noticeIds: string[]) {
    if (!noticeIds.length) return
    try {
      const inbox = courseInboxSchema.parse(await request('course-inbox', { action: 'readNotices', noticeIds }))
      if (applies()) {
        readRevision.current++
        publish(inbox)
      }
    } catch {
      // A read mark that fails is retried with the next poll; it must not replace the list with an error.
      throw new Error('未能保存已读状态，请重试。')
    }
  }
  /** Opening is also what marks a conversation read, so the badge drops as the messages appear. */
  async function openThread(threadId: string) {
    const view = await attempt(async () =>
      inboxThreadViewSchema.parse(await request('course-inbox', { action: 'openThread', threadId })), '对话没有读出来，请重试。')
    if (applies()) setState(previous => ({ ...previous, scope,
      inbox: { ...previous.inbox, threads: previous.inbox.threads.map(thread =>
        thread.threadId === threadId ? view.thread : thread) } }))
    return view
  }
  async function send(input: { courseId: string; personId: string; body: string }) {
    const result = await attempt(async () => inboxSendResultSchema.parse(await request('course-inbox',
      { action: 'send', requestId: crypto.randomUUID(), ...input })), '消息没有发出去，请重试。')
    if (applies()) setState(previous => ({ ...previous, scope, inbox: { ...previous.inbox,
      threads: [result.thread, ...previous.inbox.threads.filter(thread => thread.threadId !== result.thread.threadId)]
        .sort((a, b) => b.lastAt.localeCompare(a.lastAt)) } }))
    return result
  }
  async function contacts(): Promise<InboxContact[]> {
    return attempt(async () => inboxContactsSchema.parse(await request('course-inbox/contacts')).contacts, '联系人没有读出来，请重试。')
  }
  const visible = state.scope === scope ? state : { inbox: EMPTY, ready: false, error: '' }
  return { ...visible, unread: unreadOf(visible.inbox), markNoticesRead, openThread, send, contacts, refresh }
}
