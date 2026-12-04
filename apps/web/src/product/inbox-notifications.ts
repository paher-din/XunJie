import type { NotificationItem } from '@xunjie/ui/feedback'
import type { InboxEvent, InboxNotice, InboxThread } from './inbox'
import { personMark, personTone } from './inbox-people'

/** The stack is an attention route, not the record: more than this belongs in the inbox. */
const MAX_CARDS = 3

const pad = (value: number) => String(value).padStart(2, '0')

/** Arrival stamp: precise enough to judge "new", short enough for a 40px corner. */
function stamp(value: string) {
  const at = new Date(value)
  const diff = Date.now() - at.getTime()
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`
  const now = new Date()
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate()
  if (sameDay) return `${pad(at.getHours())}:${pad(at.getMinutes())}`
  return at.getFullYear() === now.getFullYear()
    ? `${at.getMonth() + 1}月${at.getDate()}日`
    : `${at.getFullYear()}年${at.getMonth() + 1}月${at.getDate()}日`
}

function noticeCopy(notice: InboxNotice, role: 'student' | 'teacher') {
  // 课程是来源，事件是正文：标题保持一行可读，长任务名在正文里换行不产生孤字。
  const course = notice.courseName
  if (role === 'teacher' || notice.kind === 'submitted') {
    const attempt = notice.attempt && notice.attempt > 1 ? `（第 ${notice.attempt} 次）` : ''
    return {
      title: course,
      body: `${notice.studentName ?? '学生'}提交了「${notice.title}」${attempt}${notice.late ? '，已逾期' : ''}。`,
      action: '去批阅',
    }
  }
  if (notice.kind === 'feedback') {
    const feedback = notice.feedback
    const status = feedback?.revisionRequested ? '需要修订：' : ''
    return {
      title: course,
      body: `「${notice.title}」收到教师反馈。${feedback?.text ? `${status}${feedback.text}` : '打开查看反馈。'}`,
      action: '查看反馈',
    }
  }
  if (notice.kind === 'updated') return {
    title: course,
    body: `「${notice.title}」有更新，任务要求或材料已调整。`,
    action: '查看更新',
  }
  return {
    title: course,
    body: `新任务「${notice.title}」已发布，打开查看要求与材料。`,
    action: '打开任务',
  }
}

const NOTICE_VISUAL: Record<InboxNotice['kind'], { icon: NotificationItem['icon']; tone: NotificationItem['tone'] }> = {
  new: { icon: 'inbox-release', tone: 'blue' },
  updated: { icon: 'inbox-updated', tone: 'amber' },
  feedback: { icon: 'inbox-feedback', tone: 'green' },
  submitted: { icon: 'inbox-submitted', tone: 'violet' },
}

/** Ids cross the boundary as strings so a card can be removed without knowing its batch. */
export function inboxEventId(event: InboxEvent) {
  return event.kind === 'message' ? threadId(event.thread) : noticeId(event.notice)
}

export function dismissInboxEvents(events: InboxEvent[], cardId: string) {
  if (cardId.startsWith('more:')) {
    const covered = new Set(cardId.slice(5).split('|'))
    return events.filter(event => !covered.has(inboxEventId(event)))
  }
  return events.filter(event => inboxEventId(event) !== cardId)
}

export interface InboxNotificationHandlers {
  openNotice: (notice: InboxNotice) => void
  openThread: (thread: InboxThread) => void
  openInbox: () => void
}

const noticeId = (notice: InboxNotice) => `notice:${notice.noticeId}`
const threadId = (thread: InboxThread) => `thread:${thread.threadId}:${thread.lastAt}`

function noticeCard(notice: InboxNotice, role: 'student' | 'teacher', handlers: InboxNotificationHandlers): NotificationItem {
  const copy = noticeCopy(notice, role)
  const visual = NOTICE_VISUAL[notice.kind]
  return {
    id: noticeId(notice),
    title: copy.title,
    body: copy.body,
    time: stamp(notice.at),
    icon: visual.icon,
    tone: visual.tone,
    actions: [{ label: copy.action, primary: true, onClick: () => handlers.openNotice(notice) }],
    announcement: copy.title,
  }
}

function threadCard(thread: InboxThread, handlers: InboxNotificationHandlers): NotificationItem {
  return {
    id: threadId(thread),
    title: thread.personName,
    body: thread.preview,
    time: stamp(thread.lastAt),
    mark: personMark(thread.personName),
    tone: personTone(thread.personId),
    actions: [{ label: '回复', primary: true, onClick: () => handlers.openThread(thread) }],
    announcement: `${thread.personName} 给你发来消息`,
  }
}

/**
 * One poll becomes at most three cards. People first, then course news, newest first;
 * anything past that is one card that opens the record instead of flooding the corner.
 */
export function buildInboxNotifications(events: InboxEvent[], role: 'student' | 'teacher', handlers: InboxNotificationHandlers): NotificationItem[] {
  if (!events.length) return []
  const ordered = [...events].sort((a, b) => {
    const weight = (event: InboxEvent) => event.kind === 'message' ? 1 : 0
    const order = weight(b) - weight(a)
    if (order) return order
    return (b.kind === 'message' ? b.thread.lastAt : b.notice.at)
      .localeCompare(a.kind === 'message' ? a.thread.lastAt : a.notice.at)
  })
  const cards = ordered.map(event => event.kind === 'message'
    ? threadCard(event.thread, handlers)
    : noticeCard(event.notice, role, handlers))
  if (cards.length <= MAX_CARDS) return cards

  const rest = cards.length - (MAX_CARDS - 1)
  return [
    ...cards.slice(0, MAX_CARDS - 1),
    {
      id: `more:${ordered.map(event => event.kind === 'message' ? threadId(event.thread) : noticeId(event.notice)).join('|')}`,
      title: `另有 ${rest} 条新动态`,
      body: '收件箱里还有未读的课程通知与消息。',
      time: '刚刚',
      icon: 'inbox-tray',
      tone: 'blue',
      actions: [{ label: '打开收件箱', primary: true, onClick: handlers.openInbox }],
      announcement: `另有 ${rest} 条新动态，可在收件箱查看。`,
    },
  ]
}
