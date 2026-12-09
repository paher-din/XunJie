import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import type { TeacherDesignPrefill, TeacherReviewFeedback } from '@xunjie/contracts/teacher-agent'
import { AgentSessionsClient, SessionOutbox, type SessionSubject } from '../product/agent-sessions'
import type { ModelSelectionController } from '../product/ModelSelection'
import { ProductAgent, type ComponentDesignContext, type TeacherAgentSeed, type TeacherDesignLink, type TeacherReviewOrigin, type TeacherReviewSender } from '../product/ProductAgent'
import { FilterRail } from '@xunjie/ui/foundation'
import { WorkspacePopover } from '@xunjie/ui/workspace'
import { Icon } from '@xunjie/ui/icons'
import { sessionError } from '../product/useAgentSession'
import type { ConversationScrollPosition } from '../product/conversation-scroll'
import { clearTeacherCourseSession, readTeacherCourseSession, writeTeacherCourseSession } from './teacher-course-session'
import type { TeacherDraftTarget } from '../product/session-drafts'

type Directory = { client: AgentSessionsClient; session?: AgentSession; pending: boolean; error?: string }
const ready = (item: AgentSession) => item.state === 'ready' && !item.deleted && !item.archived
const newest = (items: AgentSession[]) => items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.sessionId.localeCompare(a.sessionId))[0]

export function TeacherCourseAgent({ subject, courseId, taskKey, target, initialSession, tasks, viewActive, wide, compactHistoryHost, historyFilter, onHistoryFilterChange, onOpenHistoryTask, selection, readOnly, onSettings, seed, onSeedApplied, scrollMemory, onOpenDesign, onOpenTask, onOpenPrefill, onLivePrefill, annotationSender, visibleReviewIds, onUndoDesign, onDesignSaved, onOpenComponentDesigner, componentDesign }: {
  subject: SessionSubject; courseId: string; selection: ModelSelectionController; readOnly: boolean
  componentDesign?: ComponentDesignContext
  taskKey?: string; target?: TeacherDraftTarget; viewActive?: boolean
  initialSession?: AgentSession | null
  tasks?: TeacherDraftTarget[]
  compactHistoryHost?: HTMLElement | null
  wide?: boolean; onOpenHistoryTask?(task?: TeacherDraftTarget, session?: AgentSession): void
  historyFilter?: 'all' | 'task'
  onHistoryFilterChange?(value: 'all' | 'task'): void
  onSettings(): void; seed?: TeacherAgentSeed | null
  onSeedApplied?(): void
  onOpenDesign?(link: TeacherDesignLink): void
  onOpenTask?(target: TeacherDraftTarget): void
  onOpenPrefill?(result: TeacherDesignPrefill, changeId?: string, origin?: TeacherReviewOrigin): void
  onLivePrefill?(result: TeacherDesignPrefill, origin: TeacherReviewOrigin, feedback?: TeacherReviewFeedback): boolean
  annotationSender?: MutableRefObject<TeacherReviewSender | null>
  visibleReviewIds?: ReadonlySet<string>
  onUndoDesign?(link: TeacherDesignLink, id: string): Promise<void>
  onDesignSaved?(link: TeacherDesignLink, toolCallId: string): void
  onOpenComponentDesigner?(componentId: string): void
  scrollMemory?: MutableRefObject<ConversationScrollPosition | null>
}) {
  const scope = JSON.stringify([subject.namespace, subject.spaceKey, subject.identity.kind, subject.identity.environmentId,
    subject.identity.spaceId, subject.identity.principalId, courseId, taskKey, componentDesign?.sessionKey])
  const client = useMemo(() => new AgentSessionsClient({ ...subject, teacherCourseId: courseId, teacherTaskKey: taskKey, componentSessionKey: componentDesign?.sessionKey }), [scope])
  // 有未完成的首问时必须走新会话恢复，不能先把旧会话挂上来。
  const pendingStart = useMemo(() => new SessionOutbox(client).start(), [client])
  const [directory, setDirectory] = useState<Directory>(() => {
    const session = initialSession === undefined
      ? pendingStart ? undefined : readTeacherCourseSession(client.scope, !!taskKey) : initialSession ?? undefined
    return { client, session, pending: initialSession === undefined && !session }
  })
  const [history, setHistory] = useState<AgentSession[]>([])
  const selected = useRef<'cache' | 'user'>(initialSession === undefined ? 'cache' : 'user')
  const [attempt, setAttempt] = useState(0)
  // subject 在页面初次装配后可能换成最终身份；client 变了就按新课程重读指针，不能沿用旧 client 的 pending。
  useEffect(() => {
    if (initialSession !== undefined) {
      selected.current = 'user'
      if (initialSession) writeTeacherCourseSession(client.scope, initialSession, !!taskKey)
      else clearTeacherCourseSession(client.scope, !!taskKey)
      setDirectory({ client, session: initialSession ?? undefined, pending: false })
      return
    }
    const pending = new SessionOutbox(client).start()
    const session = pending ? undefined : readTeacherCourseSession(client.scope, !!taskKey)
    selected.current = 'cache'
    setDirectory({ client, session, pending: !session })
  }, [client, taskKey, initialSession])
  const retry = useCallback(() => {
    setDirectory(current => current.client === client ? { ...current, pending: !current.session, error: '' } : current)
    setAttempt(value => value + 1)
  }, [client])
  const onSession = useCallback((session: AgentSession) => {
    selected.current = 'user'
    writeTeacherCourseSession(client.scope, session, !!taskKey)
    setHistory(items => [session, ...items.filter(item => item.sessionId !== session.sessionId)])
    setDirectory({ client, session, pending: false, error: undefined })
  }, [client, taskKey])
  // 用户已经在输入框里动手时，列表返回也不能把这段新对话换成旧会话。
  const startNew = useCallback((force = false) => {
    if (!force && selected.current === 'user') return
    selected.current = 'user'
    clearTeacherCourseSession(client.scope, !!taskKey)
    setDirectory(current => current.client === client ? { ...current, session: undefined, pending: false, error: undefined } : current)
  }, [client, taskKey])
  useEffect(() => {
    let live = true
    void client.listTeacherCourse(courseId).then(async items => {
      if (!live) return
      const available = items.filter(ready)
      const legacy = taskKey && readTeacherCourseSession(client.scope, true)
      const index = legacy ? available.findIndex(item => item.sessionId === legacy.sessionId && !item.teacherTaskId) : -1
      if (taskKey && index >= 0) {
        const migrated = await client.update({ requestId: crypto.randomUUID(), sessionId: available[index]!.sessionId,
          teacherTaskId: taskKey }).catch(() => undefined)
        if (migrated) available[index] = migrated
      }
      if (!live) return
      setHistory(available)
      setDirectory(current => {
        if (current.client !== client) return current
        const pending = new SessionOutbox(client).start()
        const previous = current.session
        const keep = previous && available.find(item => item.sessionId === previous.sessionId &&
          (item.teacherTaskId === taskKey || taskKey && !item.teacherTaskId))
        const next = selected.current === 'user' ? previous : pending ? undefined
          : keep ?? (componentDesign ? undefined : newest(available.filter(item => item.teacherTaskId === taskKey)))
        if (next) writeTeacherCourseSession(client.scope, next, !!taskKey)
        else if (!pending) clearTeacherCourseSession(client.scope, !!taskKey)
        return { client, session: next, pending: false }
      })
    }).catch(cause => {
      if (!live) return
      // 列表失败不清掉已缓存的会话，先让页面可用；错误放在内联提示里，可单独重试。
      setDirectory(current => current.client === client ? { ...current, pending: false, error: sessionError(cause) } : current)
    })
    return () => { live = false }
  }, [client, courseId, taskKey, componentDesign, attempt])
  const scopedHistory = new Map((tasks ?? []).flatMap(item => {
    const itemKey = item.kind === 'draft' ? item.draftId : item.taskId
    const itemScope = new AgentSessionsClient({ ...subject, teacherCourseId: courseId, teacherTaskKey: itemKey }).scope
    const session = readTeacherCourseSession(itemScope, true)
    return [...history.filter(candidate => candidate.teacherTaskId === itemKey).map(candidate => [candidate.sessionId, item] as const),
      ...(session ? [[session.sessionId, item] as const] : [])]
  }))
  const currentId = directory.session?.sessionId
  const currentTitle = directory.session?.title ?? (currentId ? scopedHistory.get(currentId)?.title : undefined)
    ?? target?.title ?? '未命名会话'
  const taskOnly = historyFilter === 'task'
  const visibleHistory = taskOnly ? history.filter(item => scopedHistory.has(item.sessionId)) : history
  const openHistory = (item: AgentSession) => {
    if (item.sessionId === currentId) return
    const task = scopedHistory.get(item.sessionId)
    const key = task ? task.kind === 'draft' ? task.draftId : task.taskId : item.teacherTaskId
    if (key === taskKey) onSession(item)
    else onOpenHistoryTask?.(task, item)
  }
  return <>
    {wide && <div className="t-agent-course-history">
      <WorkspacePopover label="课程对话历史" align="start" closeOnAction triggerClassName="t-agent-history-trigger"
        accessibleLabel={`课程对话历史，当前：${currentTitle}${taskOnly ? '，仅任务' : ''}`}
        triggerContent={<><span className="t-agent-history-title" title={currentTitle}>{currentTitle}</span>
          {taskOnly && <span className="t-agent-history-scope">仅任务</span>}</>}>
        <div className="t-agent-history-filter" data-ws-popover-keep-open="">
          <FilterRail ariaLabel="会话范围" value={historyFilter ?? 'all'} onChange={onHistoryFilterChange ?? (() => {})}
            items={[{ id: 'all', label: '全部会话' }, { id: 'task', label: '任务会话' }]} />
        </div>
        <div className="t-agent-history-list" role="group" aria-label="会话列表">
          {visibleHistory.map(item => {
            const task = scopedHistory.get(item.sessionId)
            const title = item.title ?? task?.title ?? '未命名会话'
            const label = task && task.title !== title ? `${title} · ${task.title}` : title
            return <button key={item.sessionId} type="button" className="t-agent-history-row" title={label} aria-label={label}
              aria-current={item.sessionId === currentId ? 'true' : undefined} onClick={() => openHistory(item)}>
              <span>{title}</span>{task && <small>任务</small>}
              {item.sessionId === currentId && <Icon name="check-circle" size={14} />}
            </button>
          })}
          {directory.pending && !visibleHistory.length && <p role="status">正在读取会话…</p>}
          {directory.error && <div data-ws-popover-keep-open="">
            <p role="alert">{directory.error}</p>
            <button type="button" className="t-agent-history-row" onClick={retry}>重试</button>
          </div>}
          {!directory.pending && !directory.error && !visibleHistory.length && <div data-ws-popover-keep-open="">
            <p>{taskOnly ? '暂无任务会话' : '暂无课程会话'}</p>
            {taskOnly && <button type="button" className="t-agent-history-row" onClick={() => onHistoryFilterChange?.('all')}>查看全部会话</button>}
          </div>}
        </div>
        <button type="button" className="t-agent-history-row t-agent-history-new"
          onClick={() => { if (taskKey) onOpenHistoryTask?.(); else startNew(true) }}>新建课程对话</button>
      </WorkspacePopover>
    </div>}
    <ProductAgent key={client.scope} {...subject} sessionId={directory.session?.sessionId} session={directory.session}
    selection={selection} readOnly={readOnly} viewActive={viewActive} onSession={onSession} onSettings={onSettings}
    teacher={{ compact: !wide && !componentDesign, componentDesign, onOpenComponentDesigner, compactHistoryHost, courseId, taskKey, target, tasks, seed: seed ?? null, onSeedApplied: onSeedApplied ?? (() => {}), onOpenDesign, onOpenTask, onOpenPrefill, onLivePrefill, annotationSender, visibleReviewIds, onUndoDesign, onDesignSaved }} directoryPending={directory.pending} directoryError={directory.error}
    onRetryDirectory={retry} onNewConversation={startNew} scrollMemory={scrollMemory} />
  </>
}
