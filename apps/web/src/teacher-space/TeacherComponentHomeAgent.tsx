import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from 'react'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import type { SessionSubject } from '../product/agent-sessions'
import type { ConversationScrollPosition } from '../product/conversation-scroll'
import type { ModelSelectionController } from '../product/ModelSelection'
import { ProductAgent, type AcceptedFirstMessage, type ComponentDesignContext } from '../product/ProductAgent'
import { useAgentSessionHistory } from '../product/useAgentSession'
import {
  clearTeacherCourseSession,
  readTeacherCourseSession,
  writeTeacherCourseSession,
} from './teacher-course-session'

const ready = (item: AgentSession) => item.state === 'ready' && !item.deleted && !item.archived

const newest = (items: readonly AgentSession[]) =>
  [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.sessionId.localeCompare(a.sessionId))

export function TeacherComponentHomeAgent({
  subject,
  selection,
  readOnly,
  componentDesign,
  onSettings,
  onOpenComponentDesigner,
  onOpenSource,
  scrollMemory,
}: {
  subject: SessionSubject
  selection: ModelSelectionController
  readOnly: boolean
  componentDesign: ComponentDesignContext
  onSettings(): void
  onOpenComponentDesigner?(componentId: string): void
  onOpenSource?(target: { courseId: string; taskId?: string; submissionId?: string }): void
  scrollMemory?: MutableRefObject<ConversationScrollPosition | null>
}) {
  const homeSubject = useMemo(() => ({ ...subject, teacherHome: true as const }), [subject])
  const pointerScope = useMemo(
    () =>
      JSON.stringify([
        subject.namespace,
        subject.spaceKey,
        subject.identity.kind,
        subject.identity.environmentId,
        subject.identity.spaceId,
        subject.identity.principalId,
        'home-component',
        componentDesign.sessionKey,
      ]),
    [
      subject.namespace,
      subject.spaceKey,
      subject.identity.kind,
      subject.identity.environmentId,
      subject.identity.spaceId,
      subject.identity.principalId,
      componentDesign.sessionKey,
    ],
  )
  const history = useAgentSessionHistory(homeSubject)
  const [cached, setCached] = useState<AgentSession | undefined>(() => readTeacherCourseSession(pointerScope))
  const [activeId, setActiveId] = useState<string | undefined>(() => cached?.sessionId)
  const [switchEpoch, setSwitchEpoch] = useState(0)
  const [acceptedFirstMessage, setAcceptedFirstMessage] = useState<AcceptedFirstMessage>()

  useEffect(() => {
    const next = readTeacherCourseSession(pointerScope)
    setCached(next)
    setActiveId(next?.sessionId)
    setSwitchEpoch(0)
    setAcceptedFirstMessage(undefined)
  }, [pointerScope])

  const readySessions = useMemo(() => newest(history.items.filter(ready)), [history.items])

  useEffect(() => {
    if (!history.ready || !activeId) return
    const match = readySessions.find(item => item.sessionId === activeId)
    if (match) {
      writeTeacherCourseSession(pointerScope, match)
      setCached(match)
      return
    }
    clearTeacherCourseSession(pointerScope)
    setCached(undefined)
    setActiveId(undefined)
  }, [history.ready, activeId, readySessions, pointerScope])

  const active = useMemo(() => {
    if (!activeId) return undefined
    return readySessions.find(item => item.sessionId === activeId) ?? (cached?.sessionId === activeId ? cached : undefined)
  }, [activeId, readySessions, cached])

  const onSession = useCallback(
    (session: AgentSession, firstMessage?: AcceptedFirstMessage) => {
      setAcceptedFirstMessage(firstMessage)
      writeTeacherCourseSession(pointerScope, session)
      setCached(session)
      setActiveId(session.sessionId)
      history.upsert(session)
    },
    [pointerScope, history],
  )

  const handleSelectSession = useCallback(
    (nextId: string) => {
      setAcceptedFirstMessage(undefined)
      if (!nextId) {
        clearTeacherCourseSession(pointerScope)
        setCached(undefined)
        setActiveId(undefined)
        setSwitchEpoch(value => value + 1)
        return
      }
      const selected = readySessions.find(item => item.sessionId === nextId)
      if (selected) {
        writeTeacherCourseSession(pointerScope, selected)
        setCached(selected)
      }
      setActiveId(nextId)
      setSwitchEpoch(value => value + 1)
    },
    [pointerScope, readySessions],
  )

  const startNew = useCallback(() => {
    setAcceptedFirstMessage(undefined)
    clearTeacherCourseSession(pointerScope)
    setCached(undefined)
    setActiveId(undefined)
    setSwitchEpoch(value => value + 1)
  }, [pointerScope])

  return (
    <div className="cd-home-agent-wrap">
      {readySessions.length > 0 && (
        <div className="cd-agent-session-bar">
          <span className="cd-agent-session-label">对话</span>
          <select
            className="cd-session-select"
            aria-label="主页会话"
            value={activeId ?? ''}
            onChange={event => handleSelectSession(event.target.value)}
          >
            <option value="">新对话（当前组件独立）</option>
            {readySessions.map(item => (
              <option key={item.sessionId} value={item.sessionId}>
                {item.title?.trim() || '未命名主页对话'}
              </option>
            ))}
          </select>
          {activeId && (
            <button type="button" className="cd-quiet-btn" onClick={startNew}>
              新对话
            </button>
          )}
        </div>
      )}
      <ProductAgent
        key={`${pointerScope}:${switchEpoch}`}
        identity={subject.identity}
        spaceKey={subject.spaceKey}
        namespace={subject.namespace}
        sessionId={active?.sessionId}
        session={active}
        acceptedFirstMessage={acceptedFirstMessage}
        selection={selection}
        readOnly={readOnly}
        onSettings={onSettings}
        onSession={onSession}
        teacherHome
        componentDesign={componentDesign}
        onOpenComponentDesigner={onOpenComponentDesigner}
        onOpenTeacherSource={onOpenSource}
        onNewConversation={startNew}
        directoryPending={!!activeId && !active && !history.ready && !!history.client}
        directoryError={history.ready || !history.error ? undefined : history.error}
        onRetryDirectory={() => void history.retry()}
        scrollMemory={scrollMemory}
      />
    </div>
  )
}
