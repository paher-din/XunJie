import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import type { TeacherDesignPrefill } from '@xunjie/contracts/teacher-agent'
import { AgentSessionsClient, SessionOutbox, type SessionSubject } from '../product/agent-sessions'
import type { ModelSelectionController } from '../product/ModelSelection'
import { ProductAgent, type TeacherAgentSeed, type TeacherDesignLink } from '../product/ProductAgent'
import { SelectField } from '@xunjie/ui/foundation'
import { sessionError } from '../product/useAgentSession'
import type { ConversationScrollPosition } from '../product/conversation-scroll'
import { clearTeacherCourseSession, readTeacherCourseSession, writeTeacherCourseSession } from './teacher-course-session'
import type { TeacherDraftTarget } from '../product/session-drafts'

type Directory = { client: AgentSessionsClient; session?: AgentSession; pending: boolean; error?: string }
const ready = (item: AgentSession) => item.state === 'ready' && !item.deleted && !item.archived
const newest = (items: AgentSession[]) => items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.sessionId.localeCompare(a.sessionId))[0]

export function TeacherCourseAgent({ subject, courseId, taskKey, target, tasks, viewActive, wide, onOpenHistoryTask, selection, readOnly, onSettings, seed, onSeedApplied, scrollMemory, onOpenDesign, onOpenPrefill, onUndoDesign, onDesignSaved }: {
  subject: SessionSubject; courseId: string; selection: ModelSelectionController; readOnly: boolean
  taskKey?: string; target?: TeacherDraftTarget; viewActive?: boolean
  tasks?: TeacherDraftTarget[]
  wide?: boolean; onOpenHistoryTask?(task?: TeacherDraftTarget, session?: AgentSession): void
  onSettings(): void; seed: TeacherAgentSeed | null
  onSeedApplied(): void
  onOpenDesign?(link: TeacherDesignLink): void
  onOpenPrefill?(result: TeacherDesignPrefill): void
  onUndoDesign?(link: TeacherDesignLink, id: string): Promise<void>
  onDesignSaved?(link: TeacherDesignLink, toolCallId: string): void
  scrollMemory?: MutableRefObject<ConversationScrollPosition | null>
}) {
  const scope = JSON.stringify([subject.namespace, subject.spaceKey, subject.identity.kind, subject.identity.environmentId,
    subject.identity.spaceId, subject.identity.principalId, courseId, taskKey])
  const client = useMemo(() => new AgentSessionsClient({ ...subject, teacherCourseId: courseId, teacherTaskKey: taskKey }), [scope])
  // 有未完成的首问时必须走新会话恢复，不能先把旧会话挂上来。
  const pendingStart = useMemo(() => new SessionOutbox(client).start(), [client])
  const cached = useMemo(() => pendingStart ? undefined : readTeacherCourseSession(client.scope, !!taskKey), [client, pendingStart, taskKey])
  const [directory, setDirectory] = useState<Directory>({ client, session: cached, pending: !cached })
  const [history, setHistory] = useState<AgentSession[]>([])
  const selected = useRef<'cache' | 'user'>('cache')
  const [attempt, setAttempt] = useState(0)
  // subject 在页面初次装配后可能换成最终身份；client 变了就按新课程重读指针，不能沿用旧 client 的 pending。
  useEffect(() => {
    const pending = new SessionOutbox(client).start()
    const session = pending ? undefined : readTeacherCourseSession(client.scope, !!taskKey)
    selected.current = 'cache'
    setDirectory({ client, session, pending: !session })
  }, [client, taskKey])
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
    void client.listTeacherCourse(courseId).then(items => {
      if (!live) return
      const available = items.filter(ready)
      setHistory(available)
      setDirectory(current => {
        if (current.client !== client) return current
        const pending = new SessionOutbox(client).start()
        const previous = current.session
        const keep = previous && available.find(item => item.sessionId === previous.sessionId)
        const next = pending ? undefined : selected.current === 'user' ? previous : keep ?? (taskKey ? undefined : newest(available))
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
  }, [client, courseId, taskKey, attempt])
  const scopedHistory = new Map((tasks ?? []).flatMap(item => {
    const itemKey = item.kind === 'draft' ? item.draftId : item.taskId
    const itemScope = new AgentSessionsClient({ ...subject, teacherCourseId: courseId, teacherTaskKey: itemKey }).scope
    const session = readTeacherCourseSession(itemScope, true)
    return session ? [[session.sessionId, item] as const] : []
  }))
  const [taskOnly, setTaskOnly] = useState(false)
  return <>
    {wide && <div className="t-agent-course-history">
      <SelectField label="课程对话历史" value={directory.session?.sessionId ?? 'new'}
        options={[{ value: 'new', label: '新建课程对话' }, ...history
          .filter(item => !taskOnly || scopedHistory.has(item.sessionId)).map(item => ({
            value: item.sessionId, label: scopedHistory.get(item.sessionId)?.title ?? item.title ?? '未命名会话',
          }))]} onChange={id => {
            if (id === 'new') {
              if (taskKey) onOpenHistoryTask?.()
              else startNew(true)
              return
            }
            const task = scopedHistory.get(id)
            if (task) onOpenHistoryTask?.(task)
            else if (taskKey) onOpenHistoryTask?.(undefined, history.find(item => item.sessionId === id))
            else {
              const match = history.find(item => item.sessionId === id)
              if (match) onSession(match)
            }
          }} />
      <label><input type="checkbox" checked={taskOnly} onChange={event => setTaskOnly(event.target.checked)} /> 只看任务会话</label>
    </div>}
    <ProductAgent key={client.scope} {...subject} sessionId={directory.session?.sessionId} session={directory.session}
    selection={selection} readOnly={readOnly} viewActive={viewActive} onSession={onSession} onSettings={onSettings}
    teacher={{ courseId, taskKey, target, tasks, seed, onSeedApplied, onOpenDesign, onOpenPrefill, onUndoDesign, onDesignSaved }} directoryPending={directory.pending} directoryError={directory.error}
    onRetryDirectory={retry} onNewConversation={startNew} scrollMemory={scrollMemory} />
  </>
}
