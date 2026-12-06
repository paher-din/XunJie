import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Button, FilterRail, SelectField } from '@xunjie/ui/foundation'
import { Icon, type IconName } from '@xunjie/ui/icons'
import { EmptyArt } from '@xunjie/ui/empty'
import type { CourseInbox, InboxContact, InboxMessage, InboxNotice, InboxThread, InboxThreadView } from '@xunjie/contracts/course-inbox'
import { useDelayedFlag } from '../lib/useDelayedFlag'
import { personMark, personTone, type InboxTone } from './inbox-people'
import './inbox.css'

type Selection = { kind: 'notice'; id: string } | { kind: 'thread'; id: string } | { kind: 'compose' } | null
type Filter = 'all' | 'notices' | 'threads'
type Tone = InboxTone

const NOTICE_VISUAL: Record<InboxNotice['kind'], { icon: IconName; tone: Tone; label: string }> = {
  new: { icon: 'inbox-release', tone: 'blue', label: '任务发布' },
  updated: { icon: 'inbox-updated', tone: 'amber', label: '任务更新' },
  feedback: { icon: 'inbox-feedback', tone: 'green', label: '教师反馈' },
  submitted: { icon: 'inbox-submitted', tone: 'violet', label: '学生提交' },
}

/** 搜索框接受类型全名，也接受日常短词；短词只在整段查询命中时作为类型筛选。 */
const NOTICE_SEARCH_ALIASES: Record<InboxNotice['kind'], string[]> = {
  new: ['发布', '新任务', '已发布'],
  updated: ['更新', '已更新'],
  feedback: ['反馈', '已反馈', '老师反馈'],
  submitted: ['提交', '已提交', '作业'],
}

function noticeKindForQuery(value: string): InboxNotice['kind'] | null {
  const needle = value.trim().toLowerCase()
  if (!needle) return null
  return (Object.keys(NOTICE_VISUAL) as InboxNotice['kind'][]).find(kind =>
    [NOTICE_VISUAL[kind].label, ...NOTICE_SEARCH_ALIASES[kind]].some(alias => alias.toLowerCase() === needle)
  ) ?? null
}

const pad = (value: number) => String(value).padStart(2, '0')
const timeOfDay = (value: string) => {
  const at = new Date(value)
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`
}
const dayKey = (value: string) => {
  const at = new Date(value)
  return `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`
}
const dayLabel = (value: string) => {
  const at = new Date(value)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const day = new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()
  const diff = Math.round((today - day) / 86_400_000)
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  return at.getFullYear() === now.getFullYear()
    ? `${at.getMonth() + 1}月${at.getDate()}日`
    : `${at.getFullYear()}年${at.getMonth() + 1}月${at.getDate()}日`
}
const moment = (value: string) => {
  const at = new Date(value)
  const date = at.getFullYear() === new Date().getFullYear()
    ? `${at.getMonth() + 1}月${at.getDate()}日`
    : `${at.getFullYear()}年${at.getMonth() + 1}月${at.getDate()}日`
  return `${date} ${timeOfDay(value)}`
}

function noticeTitle(notice: InboxNotice, role: 'student' | 'teacher') {
  // 教师收到提交时，学生是这条通知的主语；任务名留在详情标题里，不在这里重复。
  if (role === 'teacher' && notice.kind === 'submitted') return notice.studentName || notice.title
  return notice.title
}

function noticeLine(notice: InboxNotice, role: 'student' | 'teacher') {
  // 类型由同一行的文字标记承担，这里只留来源与次数，避免第二行同时说两遍类型。
  if (role === 'teacher' && notice.kind !== 'submitted')
    return [notice.studentName || '学生', notice.courseName].filter(Boolean).join(' · ')
  if (role === 'teacher')
    return [notice.attempt && notice.attempt > 1 ? `第 ${notice.attempt} 次` : '首次', notice.courseName].filter(Boolean).join(' · ')
  return notice.courseName
}

function feedbackStatus(feedback: NonNullable<InboxNotice['feedback']>) {
  if (feedback.revisionRequested) return '请修订后再提交'
  return feedback.state === 'done' ? '已完成审阅' : ''
}

type Entry =
  | { kind: 'notice'; at: string; notice: InboxNotice }
  | { kind: 'thread'; at: string; thread: InboxThread }

function NoticeDetail({ notice, role, onOpen }: {
  notice: InboxNotice
  role: 'student' | 'teacher'
  onOpen: () => void
}) {
  const visual = NOTICE_VISUAL[notice.kind]
  const status = notice.feedback ? feedbackStatus(notice.feedback) : ''
  const revision = notice.feedback ? `第 ${notice.feedback.revision} 轮` : ''
  const reviewedAt = notice.feedback?.reviewedAt ? moment(notice.feedback.reviewedAt) : ''
  const noticeAt = moment(notice.at)
  const showReviewedAt = reviewedAt !== '' && reviewedAt !== noticeAt
  const sectionId = `inbox-notice-section-${notice.noticeId}`
  const studentName = notice.studentName || '学生'
  const attempt = notice.attempt && notice.attempt > 1 ? `第 ${notice.attempt} 次提交` : '首次提交'
  const actionLabel = role === 'teacher' ? '去批阅' : '打开任务'
  const actionIcon: IconName = role === 'teacher' ? 'checklist' : 'arrow-right'

  return <article className="inbox-notice">
    <header className="inbox-notice-head">
      {notice.late && <div className="inbox-notice-kicker"><span className="inbox-flag">逾期提交</span></div>}
      <h1>{visual.label}</h1>
      <p className="inbox-meta">
        <span>{notice.courseName}</span>
        <span className="inbox-meta-dot" aria-hidden="true" />
        <time dateTime={notice.at}>{noticeAt}</time>
        <span className={'inbox-status' + (notice.read ? '' : ' is-unread')}>{notice.read ? '已读' : '未读'}</span>
      </p>
    </header>

    <div className="inbox-notice-grid">
      <div className="inbox-notice-main">
        {notice.kind === 'submitted' ? <section className="inbox-section" aria-labelledby={sectionId}>
          <div className="inbox-section-head"><h2 id={sectionId}>提交记录</h2></div>
          <div className="inbox-submission">
            <div className="inbox-submission-person">
              <span className="inbox-avatar inbox-avatar--lg" data-tone={personTone(notice.studentId || studentName)} aria-hidden="true">
                {personMark(studentName)}
              </span>
              <div>
                <strong>{studentName}</strong>
                <span>学生</span>
              </div>
            </div>
            <p className="inbox-submission-task">提交了本次任务</p>
          </div>
          <p className="inbox-copy">这次提交已进入收件箱，打开提交可以核对作品与提交内容。</p>
        </section> : notice.feedback ? <section className="inbox-section" aria-labelledby={sectionId}>
          <div className="inbox-section-head"><h2 id={sectionId}>反馈内容</h2></div>
          <div className={'inbox-feedback' + (notice.feedback.revisionRequested ? ' is-revision' : '')}>
            <p className="preserve-lines">{notice.feedback.text}</p>
          </div>
        </section> : <section className="inbox-section" aria-labelledby={sectionId}>
          <div className="inbox-section-head"><h2 id={sectionId}>任务动态</h2></div>
          <div className="inbox-update">
            <span className="inbox-update-mark" data-tone={visual.tone} aria-hidden="true"><Icon name={visual.icon} size={22} tone="neutral" /></span>
            <div>
              <p>{notice.kind === 'new' ? `「${notice.courseName}」发布了新的任务。` : '任务内容有更新。'}</p>
              <span>打开任务查看最新的要求与材料。</span>
            </div>
          </div>
        </section>}
      </div>

      <aside className="inbox-notice-aside inbox-task-rail">
        <section className="inbox-task-context" aria-label="所属任务">
          <div className="inbox-task-head">
            <span className="inbox-task-mark" aria-hidden="true"><Icon name="checklist" size={17} tone="neutral" /></span>
            <div>
              <span className="inbox-task-label">任务</span>
              <p className="inbox-task-title">{notice.title}</p>
            </div>
          </div>
        </section>

        {notice.feedback && <section className="inbox-task-state" aria-label="反馈状态">
          <span className="inbox-task-label">反馈</span>
          <strong className="inbox-task-value">{revision}</strong>
          {status && <span className="inbox-task-note">{status}</span>}
          {showReviewedAt && <span className="inbox-task-note">审阅于 {reviewedAt}</span>}
        </section>}

        {notice.kind === 'submitted' && <section className="inbox-task-state" aria-label="提交状态">
          <span className="inbox-task-label">提交</span>
          <strong className="inbox-task-value">{attempt}</strong>
        </section>}

        <div className="inbox-task-action">
          <Button onClick={onOpen}><Icon name={actionIcon} size={13} tone="neutral" />{actionLabel}</Button>
        </div>
      </aside>
    </div>
  </article>
}

function ThreadLoading() {
  return <div className="inbox-thread-loading" role="status" aria-label="正在读取对话">
    <span className="inbox-thread-loading-line is-short" />
    <span className="inbox-thread-loading-line is-long" />
    <span className="inbox-thread-loading-line is-mine" />
  </div>
}

/**
 * One inbox for both sides of a course. The list is the left tray so the reading pane keeps the
 * width; a notice opens the task, a conversation opens here and is marked read by opening it.
 */
export function InboxWorkspace({ role, inbox, ready, error, onRefresh, contacts, onReadNotices, onOpenThread, onSend, onOpenNotice, focus }: {
  role: 'student' | 'teacher'
  inbox: CourseInbox
  ready: boolean
  error: string
  onRefresh: () => void
  contacts: () => Promise<InboxContact[]>
  onReadNotices: (ids: string[]) => Promise<void>
  onOpenThread: (id: string) => Promise<InboxThreadView>
  onSend: (input: { courseId: string; personId: string; body: string }) => Promise<{ thread: InboxThread }>
  onOpenNotice: (notice: InboxNotice) => void
  /** Opening a notification card lands on its conversation, not just the list. */
  focus?: { threadId: string; nonce: number } | null
}) {
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState<Selection>(null)
  const [messages, setMessages] = useState<InboxMessage[]>([])
  const [compose, setCompose] = useState<{ options: InboxContact[] } | null>(null)
  const [contactKey, setContactKey] = useState('')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState('')
  const [threadError, setThreadError] = useState('')
  const [threadReload, setThreadReload] = useState(0)
  const [noticeError, setNoticeError] = useState('')
  const [composeError, setComposeError] = useState('')
  const [sendError, setSendError] = useState('')
  const [railError, setRailError] = useState('')
  const [marking, setMarking] = useState('')
  const [markingAll, setMarkingAll] = useState(false)
  const [sentThread, setSentThread] = useState<InboxThread | null>(null)
  const threadLoad = useRef('')
  const threadScroll = useRef<HTMLOListElement>(null)
  const detailRef = useRef<HTMLElement>(null)

  const kindQuery = noticeKindForQuery(query)
  const notices = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return [...inbox.notices]
      .sort((a, b) => b.at.localeCompare(a.at))
      .filter(notice => {
        if (!needle) return true
        if (kindQuery) return notice.kind === kindQuery
        return [notice.title, notice.courseName, notice.studentName ?? '', NOTICE_VISUAL[notice.kind].label, ...NOTICE_SEARCH_ALIASES[notice.kind]]
          .some(value => value.toLowerCase().includes(needle))
      })
  }, [inbox.notices, query, kindQuery])
  const threads = useMemo(() => {
    if (kindQuery) return []
    const needle = query.trim().toLowerCase()
    return [...inbox.threads]
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      .filter(thread => !needle || [thread.personName, thread.courseName, thread.preview].some(value => value.toLowerCase().includes(needle)))
  }, [inbox.threads, query, kindQuery])
  const unreadNotices = inbox.notices.filter(notice => !notice.read).length
  const unread = unreadNotices + inbox.threads.reduce((sum, thread) => sum + thread.unread, 0)
  const selectedThread = selection?.kind === 'thread'
    ? inbox.threads.find(thread => thread.threadId === selection.id) ?? (sentThread?.threadId === selection.id ? sentThread : null)
    : null
  const selectedNotice = selection?.kind === 'notice' ? inbox.notices.find(notice => notice.noticeId === selection.id) ?? null : null
  const recipient = compose?.options.find(option => `${option.courseId}|${option.personId}` === contactKey)

  const entries = useMemo(() => {
    const list: Entry[] = []
    if (filter !== 'threads') list.push(...notices.map(notice => ({ kind: 'notice' as const, at: notice.at, notice })))
    if (filter !== 'notices') list.push(...threads.map(thread => ({ kind: 'thread' as const, at: thread.lastAt, thread })))
    return list.sort((a, b) => b.at.localeCompare(a.at))
  }, [filter, notices, threads])
  const groups = useMemo(() => {
    const result: { key: string; label: string; entries: Entry[] }[] = []
    for (const entry of entries) {
      const key = dayKey(entry.at)
      const last = result[result.length - 1]
      if (last?.key === key) last.entries.push(entry)
      else result.push({ key, label: dayLabel(entry.at), entries: [entry] })
    }
    return result
  }, [entries])

  const selectionKey = selection
    ? selection.kind === 'compose' ? 'compose' : `${selection.kind}:${selection.id}`
    : 'blank'

  /** 阅读区是同一块画布：换一条内容不重挂整棵树，也不播入场位移。 */
  useLayoutEffect(() => {
    const detail = detailRef.current
    if (detail) detail.scrollTop = 0
  }, [selectionKey])

  /** 300ms 内读完的对话不闪骨架；骨架一旦出现至少留 500ms。 */
  const threadOpening = Boolean(selectedThread) && opening === selectedThread?.threadId && !messages.length && !threadError
  const showThreadSkeleton = useDelayedFlag(threadOpening)

  /** Below the split breakpoint the detail sits under the list, so opening something brings it into view. */
  useEffect(() => {
    if (selectionKey === 'blank' || typeof window.matchMedia !== 'function') return
    if (!window.matchMedia('(max-width: 820px)').matches) return
    /** Wait for the pane's own content; scrolling before contacts or messages arrive stops at a shorter height. */
    if (selection?.kind === 'compose' && !compose) return
    if (selection?.kind === 'thread' && opening) return
    const detail = detailRef.current
    if (!detail || typeof detail.scrollIntoView !== 'function') return
    detail.scrollIntoView({
      block: 'start',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    })
  }, [selectionKey, compose, opening])

  /** The caller hands over a new function on every render; reading it through a ref keeps one fetch per open. */
  const openThreadRef = useRef(onOpenThread)
  openThreadRef.current = onOpenThread
  useEffect(() => {
    if (focus?.threadId) setSelection({ kind: 'thread', id: focus.threadId })
  }, [focus?.threadId, focus?.nonce])
  useEffect(() => {
    if (selection?.kind !== 'thread') {
      threadLoad.current = ''
      setMessages([])
      setThreadError('')
      return
    }
    const id = selection.id
    threadLoad.current = id
    setOpening(id)
    setThreadError('')
    setMessages([])
    void openThreadRef.current(id).then(view => {
      if (threadLoad.current === id) setMessages(view.messages)
    }).catch((cause: unknown) => {
      if (threadLoad.current === id) setThreadError(cause instanceof Error ? cause.message : '对话没有读出来，请重试。')
    }).finally(() => { if (threadLoad.current === id) setOpening('') })
  }, [selection, threadReload])
  /** A conversation should open at its newest message, not at the top of history; settle it before paint. */
  useLayoutEffect(() => {
    const list = threadScroll.current
    if (!list || selection?.kind !== 'thread' || opening || showThreadSkeleton) return
    list.scrollTop = list.scrollHeight
  }, [messages, opening, selection, showThreadSkeleton])

  async function startCompose() {
    setSelection({ kind: 'compose' }); setContactKey(''); setDraft(''); setCompose(null)
    setComposeError(''); setSendError(''); setRailError('')
    try {
      const options = await contacts()
      setCompose({ options })
      setContactKey(options[0] ? `${options[0].courseId}|${options[0].personId}` : '')
    } catch (cause) {
      setCompose({ options: [] })
      setComposeError(cause instanceof Error ? cause.message : '联系人没有读出来，请重试。')
    }
  }
  async function submit() {
    if (busy || !draft.trim()) return
    const [courseId, personId] = contactKey.split('|')
    if (!courseId || !personId) return
    setBusy(true); setSendError('')
    try {
      const result = await onSend({ courseId, personId, body: draft.trim() })
      setSentThread(result.thread)
      setDraft(''); setSelection({ kind: 'thread', id: result.thread.threadId })
    } catch (cause) {
      setSendError(cause instanceof Error ? cause.message : '消息没有发出去，请重试。')
    } finally { setBusy(false) }
  }
  async function markRead(notice: InboxNotice) {
    setNoticeError(''); setMarking(notice.noticeId)
    try { await onReadNotices([notice.noticeId]) } catch (cause) {
      setNoticeError(cause instanceof Error ? cause.message : '未能保存已读状态，请重试。')
    } finally { setMarking('') }
  }
  async function markAllRead() {
    const ids = inbox.notices.filter(notice => !notice.read).map(notice => notice.noticeId)
    if (!ids.length) return
    setMarkingAll(true); setRailError('')
    await onReadNotices(ids).catch(() => setRailError('未能保存已读状态，请重试。')).finally(() => setMarkingAll(false))
  }
  /** Selecting shows the notice on the left; opening the task is a separate, explicit step. */
  function openNotice(notice: InboxNotice) {
    setNoticeError('')
    setSelection({ kind: 'notice', id: notice.noticeId })
    if (!notice.read) void markRead(notice)
  }
  function moveRowFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.inbox-row'))
    const index = rows.indexOf(document.activeElement as HTMLButtonElement)
    if (index < 0) return
    event.preventDefault()
    const target = event.key === 'Home' ? 0
      : event.key === 'End' ? rows.length - 1
        : event.key === 'ArrowDown' ? Math.min(rows.length - 1, index + 1) : Math.max(0, index - 1)
    rows[target]?.focus()
  }

  const nothing = entries.length === 0
  /** Cached rows stay usable while a refresh fails, so the failure only takes over an empty list. */
  const hasAny = inbox.notices.length > 0 || inbox.threads.length > 0
  /** 冷读不足 300ms 不闪骨架；骨架出现后至少留 500ms，期间不叠真实行。 */
  const showRailSkeleton = useDelayedFlag(!ready && !error && !hasAny)
  const emptyAll = ready && !hasAny && !error
  const emptyFilter = ready && hasAny && nothing && !error
  const searched = query.trim()
  const emptyFilterTitle = searched ? `没有匹配「${searched}」的结果`
    : filter === 'notices' ? '还没有通知' : '还没有消息'
  const emptyFilterNote = searched
    ? (kindQuery
      ? (filter === 'threads' ? '类型筛选只作用于通知，切到「通知」查看。' : '当前收件箱没有这类通知，换个类型或清除搜索看全部。')
      : (filter === 'all' ? '试试更短的关键词，或清除搜索看全部。' : '换个关键词试试，也可以查看全部内容。'))
    : filter === 'notices'
      ? (role === 'teacher' ? '学生提交作业、课程更新时会出现在这里。' : '课程发布、任务更新和教师反馈会出现在这里。')
      : (role === 'teacher' ? '学生给你写消息时会出现在这里。' : '老师给你写的消息会出现在这里。')
  const clearFilter = () => { setQuery(''); setFilter('all') }

  const failed = Boolean(error) && !hasAny
  // 写信是独立阅读态：即使收件箱为空、搜索无结果或读失败，也不能把阅读区藏掉。
  const composing = selection?.kind === 'compose'
  const emptyLayout = emptyAll && !composing
  const noResultLayout = emptyFilter && !composing
  const failedLayout = failed && !composing

  return <div className={'inbox-workspace' + (emptyLayout ? ' is-empty' : '') + (noResultLayout ? ' is-noresult' : '') + (failedLayout ? ' is-error' : '')}>
    <section className="inbox-detail" aria-label="收件箱详情" ref={detailRef}>
      {noticeError && selection?.kind === 'notice' && <p className="inbox-alert" role="alert">
        <Icon name="danger-triangle" size={14} tone="neutral" />{noticeError}
        {selectedNotice && !selectedNotice.read
          ? <button type="button" className="inbox-link" disabled={Boolean(marking)} onClick={() => void markRead(selectedNotice)}>重试</button>
          : <button type="button" className="inbox-link" onClick={() => setNoticeError('')}>知道了</button>}
      </p>}
      <div className={'inbox-detail-body' + (selectedThread ? ' is-thread' : '') + (selection?.kind === 'compose' ? ' is-compose' : '')}>
        {selectedNotice ? <NoticeDetail notice={selectedNotice} role={role} onOpen={() => onOpenNotice(selectedNotice)} />
          : selectedThread ? <div className="inbox-thread">
            <header className="inbox-thread-head">
              <span className="inbox-avatar inbox-avatar--lg" data-tone={personTone(selectedThread.personId)} aria-hidden="true">
                {personMark(selectedThread.personName)}
              </span>
              <div className="inbox-thread-id">
                <h1>{selectedThread.personName}</h1>
                <p>
                  <span>{selectedThread.courseName}</span>
                  <span className="inbox-meta-dot" aria-hidden="true" />
                  <span>课程对话</span>
                </p>
              </div>
              {messages.length > 0 && <span className="inbox-thread-count">{messages.length} 条消息</span>}
            </header>
            <ol className={'inbox-messages' + (!messages.length && !opening && !threadError ? ' is-empty' : '')}
              ref={threadScroll} aria-live="polite" aria-busy={opening === selectedThread.threadId}>
              {showThreadSkeleton ? <li className="inbox-message-state"><ThreadLoading /></li> : <>
                {!opening && threadError && !messages.length && <li className="inbox-message-state">
                  <div className="inbox-thread-error" role="alert">
                    <Icon name="danger-triangle" size={15} tone="neutral" />
                    <span>{threadError}</span>
                    <button type="button" className="inbox-link" onClick={() => setThreadReload(value => value + 1)}>重试</button>
                  </div>
                </li>}
                {!opening && !threadError && !messages.length && <li className="inbox-thread-empty">
                  <span className="inbox-avatar inbox-avatar--lg" data-tone={personTone(selectedThread.personId)} aria-hidden="true">
                    {personMark(selectedThread.personName)}
                  </span>
                  <b>还没有消息</b>
                  <p>从下方输入框，给{selectedThread.personName}写第一条消息。</p>
                </li>}
                {messages.map((message, index) => {
                  const mine = message.authorRole === role
                  const previous = messages[index - 1]
                  const newDay = !previous || dayKey(previous.createdAt) !== dayKey(message.createdAt)
                  return <Fragment key={message.messageId}>
                    {newDay && <li className="inbox-message-day"><time dateTime={message.createdAt}>{dayLabel(message.createdAt)}</time></li>}
                    <li className={'inbox-message' + (mine ? ' is-mine' : '') + (previous && previous.authorRole === message.authorRole && !newDay ? ' is-continued' : '')}>
                      {!mine && <span className="inbox-avatar inbox-avatar--sm inbox-message-avatar" data-tone={personTone(selectedThread.personId)} aria-hidden="true">
                        {personMark(selectedThread.personName)}
                      </span>}
                      <div className="inbox-message-bubble">
                        <p>{message.body}</p>
                        <time dateTime={message.createdAt}>{timeOfDay(message.createdAt)}</time>
                      </div>
                    </li>
                  </Fragment>
                })}
              </>}
            </ol>
            {sendError && <p className="inbox-alert" role="alert">
              <Icon name="danger-triangle" size={14} tone="neutral" />{sendError}
              <button type="button" className="inbox-link" onClick={() => void submit()}>重试</button>
            </p>}
            <form className="inbox-composer inbox-composer--thread" onSubmit={event => { event.preventDefault(); void submit() }}>
              <textarea value={draft} rows={2} aria-label={`回复${selectedThread.personName}`}
                placeholder={`回复 ${selectedThread.personName}…`}
                onChange={event => setDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit() }
                }} />
              <div className="inbox-composer-foot">
                <span>Enter 发送 · Shift + Enter 换行</span>
                <Button type="submit" busy={busy} disabled={!draft.trim()}><Icon name="send" size={13} tone="neutral" />发送</Button>
              </div>
            </form>
          </div> : selection?.kind === 'compose' ? <div className="inbox-compose-pane">
            <header className="inbox-compose-head">
              <div>
                <h1>写消息</h1>
                <p>{role === 'teacher' ? '选择学生，写下要说的事。' : '选择老师，写下要说的事。'}</p>
              </div>
              <button type="button" className="inbox-compose-cancel" onClick={() => setSelection(null)}>
                <Icon name="close" size={12} />取消
              </button>
            </header>
            {composeError && <p className="inbox-alert" role="alert">
              <Icon name="danger-triangle" size={14} tone="neutral" />{composeError}
              <button type="button" className="inbox-link" onClick={() => void startCompose()}>重试</button>
            </p>}
            {!composeError && compose && !compose.options.length && <div className="inbox-compose-empty">
              <span className="inbox-blank-mark" data-tone="blue" aria-hidden="true"><Icon name="inbox-tray" size={28} tone="neutral" /></span>
              <h2>还没有可联系的人</h2>
              <p>{role === 'teacher' ? '课程名单里出现学生后，就能在这里发起对话。' : '加入课程并领取任务后，就能给任课老师写消息。'}</p>
              <Button variant="outline" onClick={() => setSelection(null)}>返回收件箱</Button>
            </div>}
            {/* 表单结构先出：联系人晚到只补收件人，不把整块版式再换一次。 */}
            {!composeError && (!compose || compose.options.length > 0) && <div className="inbox-compose-layout">
              <form className="inbox-compose-form" onSubmit={event => { event.preventDefault(); void submit() }}>
                <div className="inbox-field">
                  <label className="inbox-field-label" htmlFor="inbox-recipient">收件人</label>
                  <SelectField id="inbox-recipient" label="收件人" value={contactKey} options={(compose?.options ?? []).map(option => ({
                    value: `${option.courseId}|${option.personId}`,
                    label: option.personName,
                    description: option.courseName,
                  }))} onChange={setContactKey} />
                  <p className="inbox-field-note">{recipient ? recipient.courseName : ''}</p>
                </div>
                {sendError && <p className="inbox-alert" role="alert">
                  <Icon name="danger-triangle" size={14} tone="neutral" />{sendError}
                  <button type="button" className="inbox-link" onClick={() => void submit()}>重试</button>
                </p>}
                <div className="inbox-compose-message">
                  <label className="inbox-field-label" htmlFor="inbox-message-body">消息</label>
                  <div className="inbox-composer inbox-composer--compose">
                    <textarea id="inbox-message-body" value={draft} rows={7} aria-label="消息内容"
                      placeholder="写下要说的事…" onChange={event => setDraft(event.target.value)}
                      onKeyDown={event => {
                        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit() }
                      }} />
                    <div className="inbox-composer-foot">
                      <span>Enter 发送 · Shift + Enter 换行</span>
                      <Button type="submit" busy={busy} disabled={!draft.trim() || !contactKey}><Icon name="send" size={13} tone="neutral" />发送</Button>
                    </div>
                  </div>
                </div>
              </form>
              {recipient && <aside className="inbox-compose-aside" aria-label="发送对象与说明">
                <div className="inbox-recipient">
                  <span className="inbox-avatar inbox-avatar--xl" data-tone={personTone(recipient.personId)} aria-hidden="true">
                    {personMark(recipient.personName)}
                  </span>
                  <h2>{recipient.personName}</h2>
                  <p>{role === 'teacher' ? '学生' : '老师'} · {recipient.courseName}</p>
                </div>
                <section className="inbox-aside-section">
                  <h2 className="inbox-aside-title">发送说明</h2>
                  <p className="inbox-aside-copy">消息会出现在对方的收件箱，并保留在这段课程对话里。</p>
                </section>
              </aside>}
            </div>}
          </div> : !ready && !hasAny && !error ? null : failed ? <div className="inbox-blank">
            <div className="inbox-blank-state">
              <span className="inbox-error-mark" aria-hidden="true"><Icon name="danger-triangle" size={22} tone="neutral" /></span>
              <h2>收件箱没有读出来</h2>
              <p>{error || '连接超时，请稍后重试。'}</p>
              <Button variant="outline" onClick={onRefresh}>重试</Button>
            </div>
          </div> : emptyAll ? <div className="inbox-blank">
            <div className="inbox-blank-state">
              <EmptyArt name="inbox" width={132} className="inbox-blank-art" />
              <h2>收件箱还是空的</h2>
              <p>{role === 'teacher'
                ? '学生提交作业或给你写消息时，会出现在这里。'
                : '课程有新发布、任务更新，或老师给你写消息时，会出现在这里。'}</p>
              <Button variant="outline" onClick={() => void startCompose()}>写消息</Button>
            </div>
          </div> : <div className="inbox-blank">
            <div className="inbox-blank-hint">
              <span className="inbox-blank-mark" data-tone="blue" aria-hidden="true"><Icon name="inbox-tray" size={28} tone="neutral" /></span>
              <h2>选一条通知或一段对话</h2>
              <p>打开任意一条，内容会显示在这里。</p>
            </div>
          </div>}
      </div>
    </section>

    <aside className="inbox-rail" aria-label="收件箱清单">
      <div className="inbox-rail-head">
        <Button variant="outline" className="inbox-compose" onClick={() => void startCompose()}>
          <Icon name="pen" size={13} />写消息
        </Button>
        <div className="inbox-rail-end">
          {unread > 0 && <span className="inbox-unread" aria-label={`${unread} 条未读`}>{unread > 99 ? '99+' : unread}</span>}
          {unreadNotices > 0 && <button type="button" className="inbox-mark" disabled={markingAll} onClick={() => void markAllRead()}>
            {markingAll ? '标记中…' : '全部已读'}
          </button>}
        </div>
      </div>
      <div className="inbox-tools">
        <FilterRail className="inbox-filters" ariaLabel="筛选收件箱" value={filter} onChange={setFilter}
          items={[
            { id: 'all', label: '全部', count: ready && !showRailSkeleton ? notices.length + threads.length : undefined },
            { id: 'notices', label: '通知', count: ready && !showRailSkeleton ? notices.length : undefined },
            { id: 'threads', label: '消息', count: ready && !showRailSkeleton ? threads.length : undefined },
          ]} />
        <div className="inbox-search" role="search">
          <Icon name="minimalistic-magnifier" size={15} />
          <input value={query} aria-label="搜索收件箱，支持按通知类型筛选" placeholder={role === 'teacher' ? '搜索学生、课程、类型或标题' : '搜索课程、老师、类型或标题'}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape' && query) { event.preventDefault(); setQuery('') } }} />
          {query && <button type="button" className="inbox-search-clear" aria-label="清除搜索" onClick={() => setQuery('')}>
            <Icon name="close" size={11} />
          </button>}
        </div>
      </div>
      {railError && <p className="inbox-alert inbox-alert--rail" role="alert">
        <Icon name="danger-triangle" size={14} tone="neutral" />{railError}
        <button type="button" className="inbox-link" onClick={() => void markAllRead()}>重试</button>
      </p>}
      <div className={'inbox-scroll' + (emptyFilter || emptyAll || failed ? ' is-blank' : '')} onKeyDown={moveRowFocus}>
        {!showRailSkeleton && error && !hasAny && <div className="inbox-error-block">
          <span className="inbox-error-mark" aria-hidden="true"><Icon name="danger-triangle" size={20} tone="neutral" /></span>
          <b>收件箱没有读出来</b>
          <small>登录状态还在就可以重试；需要重新登录时，先去设置。</small>
          <Button variant="outline" onClick={onRefresh}>重试</Button>
        </div>}
        {error && hasAny && <div className="inbox-error-inline" role="status">
          <Icon name="danger-triangle" size={14} tone="neutral" />
          <span>{error}</span>
          <button type="button" className="inbox-link" onClick={onRefresh}>重试</button>
        </div>}
        {showRailSkeleton && <div className="inbox-skeleton" role="status" aria-label="正在读取收件箱">
          {Array.from({ length: 8 }, (_, index) => <div className="inbox-skeleton-row" key={index} style={{ animationDelay: `${index * 40}ms` }}>
            <span className="inbox-skeleton-copy"><i /><i /></span>
          </div>)}
        </div>}
        {!showRailSkeleton && emptyAll && <div className="inbox-rail-empty">
          <span className="inbox-rail-empty-mark" data-tone="blue" aria-hidden="true"><Icon name="inbox-tray" size={24} tone="neutral" /></span>
          <b>收件箱是空的</b>
          <small>课程发布、任务更新和师生消息会出现在这里。</small>
        </div>}
        {!showRailSkeleton && emptyFilter && <div className="inbox-noresult" role="status">
          <span className="inbox-noresult-icon" data-tone="blue" aria-hidden="true">
            <Icon name="minimalistic-magnifier" size={22} />
          </span>
          <b>{emptyFilterTitle}</b>
          <small>{emptyFilterNote}</small>
          <Button variant="outline" onClick={clearFilter}>{searched && filter === 'all' ? '清除搜索' : '查看全部'}</Button>
        </div>}
        {!showRailSkeleton && groups.map(group => <section className="inbox-daygroup" key={group.key}>
          <h3 className="inbox-day"><span>{group.label}</span><i aria-hidden="true" /></h3>
          <ul className="inbox-list">
            {group.entries.map(entry => entry.kind === 'notice' ? (() => {
              const notice = entry.notice
              const visual = NOTICE_VISUAL[notice.kind]
              const on = selection?.kind === 'notice' && selection.id === notice.noticeId
              const title = noticeTitle(notice, role)
              return <li key={notice.noticeId}>
                <button type="button" className={'inbox-row inbox-row--notice' + (notice.read ? '' : ' is-unread') + (on ? ' is-on' : '')}
                  aria-current={on ? 'true' : undefined}
                  aria-label={`${visual.label}，${title}，${noticeLine(notice, role)}，${moment(notice.at)}${notice.read ? '' : '，未读'}`}
                  onClick={() => openNotice(notice)}>
                  <span className="inbox-row-copy">
                    <span className="inbox-row-top">
                      <span className="inbox-row-title">{title}</span>
                      <time dateTime={notice.at}>{timeOfDay(notice.at)}</time>
                      {/* 已读后保留占位：行内宽度不因未读点消失而重排，标题不会忽然换行。 */}
                      <i className={'inbox-unread-dot' + (notice.read ? ' is-hidden' : '')} aria-hidden="true" />
                    </span>
                    <span className="inbox-row-meta">
                      <span className="inbox-kind">{visual.label}</span>
                      <span className="inbox-row-line">{noticeLine(notice, role)}</span>
                      {notice.late && <span className="inbox-late">逾期</span>}
                    </span>
                  </span>
                </button>
              </li>
            })() : (() => {
              const thread = entry.thread
              const on = selection?.kind === 'thread' && selection.id === thread.threadId
              return <li key={thread.threadId}>
                <button type="button" className={'inbox-row inbox-row--thread' + (thread.unread ? ' is-unread' : '') + (on ? ' is-on' : '')}
                  aria-current={on ? 'true' : undefined}
                  aria-label={`${thread.personName}，${thread.courseName}，${thread.preview}，${moment(thread.lastAt)}${thread.unread ? `，${thread.unread} 条未读` : ''}`}
                  onClick={() => setSelection({ kind: 'thread', id: thread.threadId })}>
                  <span className="inbox-avatar" data-tone={personTone(thread.personId)} aria-hidden="true">
                    {personMark(thread.personName)}
                    {thread.unread > 0 && <span className="inbox-avatar-badge">{thread.unread > 9 ? '9+' : thread.unread}</span>}
                  </span>
                  <span className="inbox-row-copy">
                    <span className="inbox-row-top">
                      <span className="inbox-row-title">{thread.personName}</span>
                      <time dateTime={thread.lastAt}>{timeOfDay(thread.lastAt)}</time>
                    </span>
                    <span className="inbox-row-meta">{thread.courseName} · {thread.preview}</span>
                  </span>
                </button>
              </li>
            })())}
          </ul>
        </section>)}
        {filter === 'notices' && role === 'teacher' && notices.length > 0 &&
          <p className="inbox-foot">仅显示近 30 天的提交，更早在课程工作台查看。</p>}
      </div>
    </aside>
  </div>
}
