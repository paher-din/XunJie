import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, FilterRail, SelectField } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { EmptyArt, EmptyState } from '@xunjie/ui/empty'
import { toast } from '@xunjie/ui/feedback'
import type { CourseInbox, InboxContact, InboxMessage, InboxNotice, InboxThread, InboxThreadView } from '@xunjie/contracts/course-inbox'
import './inbox.css'

type Selection = { kind: 'notice'; id: string } | { kind: 'thread'; id: string } | { kind: 'compose' } | null
type Filter = 'all' | 'notices' | 'threads'

const stamp = (value: string) => {
  const at = new Date(value)
  const now = new Date()
  const sameDay = at.toDateString() === now.toDateString()
  return sameDay ? at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : at.getFullYear() === now.getFullYear() ? at.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
      : at.toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' })
}

const moment = (value: string) => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function noticeLine(notice: InboxNotice, role: 'student' | 'teacher') {
  if (role === 'teacher')
    return [notice.studentName ?? '学生', notice.courseName, notice.attempt && notice.attempt > 1 ? `第 ${notice.attempt} 次提交` : '首次提交']
      .filter(Boolean).join(' · ')
  if (notice.kind === 'feedback') return [notice.courseName, '教师反馈'].join(' · ')
  return [notice.courseName, notice.kind === 'updated' ? '任务已更新' : '新任务发布'].join(' · ')
}

/**
 * One inbox for both sides of a course. The list is the right rail so the reading pane keeps the
 * width; a notice opens the task, a conversation opens here and is marked read by opening it.
 */
export function InboxWorkspace({ role, inbox, ready, error, onRefresh, contacts, onReadNotices, onOpenThread, onSend, onOpenNotice }: {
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
  const [noticeError, setNoticeError] = useState('')
  const threadLoad = useRef('')

  const notices = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return [...inbox.notices]
      .sort((a, b) => b.at.localeCompare(a.at))
      .filter(notice => !needle || [notice.title, notice.courseName, notice.studentName ?? ''].some(value => value.toLowerCase().includes(needle)))
  }, [inbox.notices, query])
  const threads = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return [...inbox.threads]
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      .filter(thread => !needle || [thread.personName, thread.courseName, thread.preview].some(value => value.toLowerCase().includes(needle)))
  }, [inbox.threads, query])
  const unread = inbox.notices.filter(notice => !notice.read).length + inbox.threads.reduce((sum, thread) => sum + thread.unread, 0)
  const selectedThread = selection?.kind === 'thread' ? inbox.threads.find(thread => thread.threadId === selection.id) ?? null : null
  const selectedNotice = selection?.kind === 'notice' ? inbox.notices.find(notice => notice.noticeId === selection.id) ?? null : null

  /** The caller hands over a new function on every render; reading it through a ref keeps one fetch per open. */
  const openThreadRef = useRef(onOpenThread)
  openThreadRef.current = onOpenThread
  useEffect(() => {
    if (selection?.kind !== 'thread') { threadLoad.current = ''; setMessages([]); return }
    threadLoad.current = selection.id
    setOpening(selection.id)
    void openThreadRef.current(selection.id).then(view => {
      if (threadLoad.current === selection.id) setMessages(view.messages)
    }).catch((cause: unknown) => {
      if (threadLoad.current === selection.id) toast.error(cause instanceof Error ? cause.message : '对话没有读出来，请重试。')
    }).finally(() => { if (threadLoad.current === selection.id) setOpening('') })
  }, [selection])

  async function startCompose() {
    setSelection({ kind: 'compose' }); setContactKey(''); setDraft(''); setCompose(null)
    try {
      const options = await contacts()
      setCompose({ options })
      setContactKey(options[0] ? `${options[0].courseId}|${options[0].personId}` : '')
    } catch (cause) {
      setCompose({ options: [] })
      toast.error(cause instanceof Error ? cause.message : '联系人没有读出来，请重试。')
    }
  }
  async function submit() {
    if (busy || !draft.trim()) return
    const [courseId, personId] = contactKey.split('|')
    if (!courseId || !personId) return
    setBusy(true)
    try {
      const result = await onSend({ courseId, personId, body: draft.trim() })
      setDraft(''); setSelection({ kind: 'thread', id: result.thread.threadId })
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '消息没有发出去，请重试。')
    } finally { setBusy(false) }
  }
  async function markRead(notice: InboxNotice) {
    setNoticeError('')
    try { await onReadNotices([notice.noticeId]) } catch (cause) {
      setNoticeError(cause instanceof Error ? cause.message : '未能保存已读状态，请重试。')
    }
  }
  async function markAllRead() {
    const ids = inbox.notices.filter(notice => !notice.read).map(notice => notice.noticeId)
    if (ids.length) await onReadNotices(ids).catch(() => toast.error('未能保存已读状态，请重试。'))
  }
  /** Selecting shows the notice on the left; opening the task is a separate, explicit step. */
  function openNotice(notice: InboxNotice) {
    setSelection({ kind: 'notice', id: notice.noticeId })
    if (!notice.read) void markRead(notice)
  }

  const showNotices = filter !== 'threads' && notices.length > 0
  const showThreads = filter !== 'notices' && threads.length > 0
  const nothing = (filter === 'notices' ? !notices.length : filter === 'threads' ? !threads.length : !notices.length && !threads.length)
  /** Cached rows stay usable while a refresh fails, so the failure only takes over an empty list. */
  const hasAny = inbox.notices.length > 0 || inbox.threads.length > 0
  const emptyAll = ready && !hasAny && !error
  const emptyFilter = ready && hasAny && nothing && !error
  const searched = query.trim()
  const emptyFilterTitle = searched ? `没有匹配「${searched}」的结果`
    : filter === 'notices' ? '还没有通知' : '还没有消息'
  const emptyFilterNote = searched
    ? (filter === 'all' ? '试试更短的关键词，或清除搜索看全部。' : '换个关键词试试，也可以查看全部内容。')
    : filter === 'notices'
      ? (role === 'teacher' ? '学生提交作业、课程更新时会出现在这里。' : '课程发布、任务更新和教师反馈会出现在这里。')
      : (role === 'teacher' ? '学生给你写消息时会出现在这里。' : '老师给你写的消息会出现在这里。')
  const clearFilter = () => { setQuery(''); setFilter('all') }

  return <div className={'inbox-workspace' + (emptyAll ? ' is-empty' : '') + (emptyFilter ? ' is-noresult' : '')}>
    <section className="inbox-detail" aria-label={role === 'teacher' ? '收件箱详情' : '收件箱详情'}>
      {noticeError && <p className="inbox-alert" role="alert">{noticeError}</p>}
      {selectedNotice ? <article className="inbox-notice">
        <p className="inbox-kicker">{noticeLine(selectedNotice, role)}</p>
        <h1>{selectedNotice.title}</h1>
        <p className="inbox-meta"><span>{selectedNotice.courseName}</span><time dateTime={selectedNotice.at}>{moment(selectedNotice.at)}</time>
          {selectedNotice.late && <span className="inbox-flag">逾期提交</span>}</p>
        {selectedNotice.studentName && <p className="inbox-body">学生 <strong>{selectedNotice.studentName}</strong> 提交了「{selectedNotice.title}」。
          {selectedNotice.attempt && selectedNotice.attempt > 1 ? `这是第 ${selectedNotice.attempt} 次提交。` : ''}</p>}
        {selectedNotice.feedback && <section aria-label="教师反馈">
          {selectedNotice.feedback.revisionRequested ? <strong>请修订后再提交</strong>
            : selectedNotice.feedback.state === 'done' && <strong>已完成审阅</strong>}
          <p className="inbox-body preserve-lines">{selectedNotice.feedback.text}</p>
        </section>}
        <div className="inbox-actions">
          <Button onClick={() => onOpenNotice(selectedNotice)}>{role === 'teacher' ? '去批阅' : '打开任务'}</Button>
          {!selectedNotice.read && <Button variant="outline" onClick={() => void markRead(selectedNotice)}>标为已读</Button>}
        </div>
      </article> : selectedThread ? <div className="inbox-thread">
        <header className="inbox-thread-head">
          <h1>{selectedThread.personName}</h1>
          <p>{selectedThread.courseName}</p>
        </header>
        <ol className="inbox-messages" aria-live="polite">
          {opening === selectedThread.threadId && !messages.length && <li className="inbox-message is-pending">正在读取对话…</li>}
          {messages.map(message => <li key={message.messageId}
            className={'inbox-message' + (message.authorRole === role ? ' is-mine' : '')}>
            <p>{message.body}</p>
            <time dateTime={message.createdAt}>{moment(message.createdAt)}</time>
          </li>)}
        </ol>
        <form className="inbox-composer" onSubmit={event => { event.preventDefault(); void submit() }}>
          <textarea value={draft} rows={3} placeholder={`给${selectedThread.personName}写消息`}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit() }
            }} />
          <div className="inbox-composer-foot">
            <span>Enter 发送，Shift + Enter 换行</span>
            <Button type="submit" busy={busy} disabled={!draft.trim()}>发送</Button>
          </div>
        </form>
      </div> : selection?.kind === 'compose' ? <div className="inbox-thread">
        <header className="inbox-thread-head"><h1>写消息</h1>
          <p>{role === 'teacher' ? '选择一门课的学生' : '选择课程与老师'}</p></header>
        {!compose && <p className="inbox-meta" role="status">正在读取联系人…</p>}
        {compose && !compose.options.length && <EmptyState scale="menu" title="还没有可联系的人"
          description={role === 'teacher' ? '课程名单里出现学生后，就能在这里发起对话。' : '加入课程并领取任务后，就能给任课老师写消息。'} />}
        {compose && compose.options.length > 0 && <>
          <div className="inbox-field">
            <SelectField label={role === 'teacher' ? '学生' : '老师'} value={contactKey} options={compose.options.map(option => ({
              value: `${option.courseId}|${option.personId}`,
              label: option.personName,
              description: option.courseName,
            }))} onChange={setContactKey} />
          </div>
          <form className="inbox-composer" onSubmit={event => { event.preventDefault(); void submit() }}>
            <textarea value={draft} rows={6} placeholder="写点什么…" onChange={event => setDraft(event.target.value)} />
            <div className="inbox-composer-foot">
              <span>{compose.options.length} 个联系人</span>
              <Button type="submit" busy={busy} disabled={!draft.trim() || !contactKey}>发送</Button>
            </div>
          </form>
        </>}
      </div> : !ready && !hasAny && !error ? <div className="inbox-blank" role="status">
        <span className="inbox-blank-loading">正在读取收件箱…</span>
      </div> : error && !hasAny ? null : emptyAll ? <div className="inbox-blank">
        <div className="inbox-blank-state">
          <EmptyArt name="inbox" width={140} className="inbox-blank-art" />
          <h2>收件箱还是空的</h2>
          <p>{role === 'teacher'
            ? '学生提交作业或给你写消息时，会出现在这里。'
            : '课程有新发布、任务更新，或老师给你写消息时，会出现在这里。'}</p>
        </div>
      </div> : <div className="inbox-blank">
        <div className="inbox-blank-hint">
          <span className="inbox-blank-hint-icon" aria-hidden="true"><Icon name="chat-square-line" size={24} /></span>
          <b>选一条通知或一段对话</b>
          <small>打开任意一条，内容会显示在这里。</small>
        </div>
      </div>}
    </section>

    <aside className="inbox-rail" aria-label="收件箱清单">
      <div className="inbox-rail-head">
        <h2>收件箱</h2>
        <div className="inbox-rail-end">
          {unread > 0 && <span className="inbox-count" aria-label={`${unread} 条未读`}>{unread}</span>}
          <Button variant="outline" onClick={() => void startCompose()}>写消息</Button>
        </div>
      </div>
      <div className="inbox-tools">
        <FilterRail className="inbox-filters" ariaLabel="筛选收件箱" value={filter} onChange={setFilter}
          items={[{ id: 'all', label: '全部' }, { id: 'notices', label: '通知' }, { id: 'threads', label: '消息' }] as const} />
        <label className="inbox-search">
          <Icon name="minimalistic-magnifier" size={16} />
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder={role === 'teacher' ? '搜索学生、课程' : '搜索课程、老师'} />
        </label>
      </div>
      <div className={'inbox-scroll' + (emptyFilter ? ' is-blank' : '')}>
        {error && !hasAny && <EmptyState scale="row" tone="danger" icon={<Icon name="danger-triangle" size={16} />} title="收件箱没有读出来"
          description="登录状态还在就可以重试；需要重新登录时，先去设置。"
          actions={<Button variant="outline" onClick={onRefresh}>重试</Button>} />}
        {error && hasAny && <p className="inbox-meta" role="status">
          <Icon name="danger-triangle" size={14} />{error}
          <button type="button" className="inbox-link" onClick={onRefresh}>重试</button>
        </p>}
        {!ready && !error && !inbox.notices.length && !inbox.threads.length && <p className="inbox-rail-blank" role="status">正在读取收件箱…</p>}
        {emptyAll && <p className="inbox-rail-blank">
          <EmptyArt name="inbox" width={104} className="inbox-rail-blank-art" /><b>还没有消息</b>
          <small>{role === 'teacher' ? '学生提交作业或给你写消息时，会出现在这里。' : '课程有新发布、任务更新，或老师给你写消息时，会出现在这里。'}</small></p>}
        {emptyFilter && <div className="inbox-noresult" role="status">
          <span className="inbox-noresult-icon" aria-hidden="true">
            <Icon name={searched ? 'minimalistic-magnifier' : 'inbox'} size={24} />
          </span>
          <b>{emptyFilterTitle}</b>
          <small>{emptyFilterNote}</small>
          <Button variant="outline" onClick={clearFilter}>{searched && filter === 'all' ? '清除搜索' : '查看全部'}</Button>
        </div>}
        {showNotices && <>
          <div className="inbox-group">
            <h3>通知</h3>
            {inbox.notices.some(notice => !notice.read) && <button type="button" className="inbox-link" onClick={() => void markAllRead()}>全部已读</button>}
          </div>
          <ul className="inbox-list">
            {notices.map(notice => <li key={notice.noticeId}>
              <button type="button" className={'inbox-row' + (notice.read ? '' : ' is-unread')
                + (selection?.kind === 'notice' && selection.id === notice.noticeId ? ' is-on' : '')}
              onClick={() => openNotice(notice)}>
                <span className="inbox-row-top"><span className="inbox-row-title">{notice.title}</span>
                  <time dateTime={notice.at}>{stamp(notice.at)}</time></span>
                <span className="inbox-row-meta">{noticeLine(notice, role)}</span>
                {!notice.read && <span className="inbox-dot" aria-hidden="true" />}
              </button>
            </li>)}
          </ul>
        </>}
        {showThreads && <>
          <div className="inbox-group"><h3>消息</h3></div>
          <ul className="inbox-list">
            {threads.map(thread => <li key={thread.threadId}>
              <button type="button" className={'inbox-row' + (thread.unread ? ' is-unread' : '')
                + (selection?.kind === 'thread' && selection.id === thread.threadId ? ' is-on' : '')}
              onClick={() => setSelection({ kind: 'thread', id: thread.threadId })}>
                <span className="inbox-row-top"><span className="inbox-row-title">{thread.personName}</span>
                  <time dateTime={thread.lastAt}>{stamp(thread.lastAt)}</time></span>
                <span className="inbox-row-meta">{thread.courseName} · {thread.preview}</span>
                {thread.unread > 0 && <span className="inbox-dot" aria-hidden="true" />}
              </button>
            </li>)}
          </ul>
        </>}
        {filter === 'notices' && role === 'teacher' && notices.length > 0 &&
          <p className="inbox-foot">仅显示近 30 天的提交，更早在课程工作台查看。</p>}
      </div>
    </aside>
  </div>
}
