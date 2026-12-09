import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import { ProductAgent } from '../product/ProductAgent'
import { ProductChannelRail } from '../product/ProductChannelRail'
import { ProductConversationHistory } from '../product/ProductConversationHistory'
import type { ChannelsTasksClient } from '../product/channels-tasks'
import { useAgentSessionHistory } from '../product/useAgentSession'
import type { SessionSubject } from '../product/agent-sessions'
import type { ModelSelectionController } from '../product/ModelSelection'
import type { ConversationScrollPosition } from '../product/conversation-scroll'
import './teacher-home.css'

const ready = (item: AgentSession) => item.state === 'ready' && !item.deleted && !item.archived
const newest = (items: readonly AgentSession[]) => [...items].sort((a, b) =>
  b.updatedAt.localeCompare(a.updatedAt) || b.sessionId.localeCompare(a.sessionId))[0]

export function TeacherHomeAgent({ subject, selection, readOnly, onSettings, onOpenSource, onOpenComponentDesigner, scrollMemory, channelClient, requestedSessionId }: {
  subject: SessionSubject; selection: ModelSelectionController; readOnly: boolean
  onSettings(): void; onOpenSource?(target: { courseId: string; taskId?: string; submissionId?: string }): void
  onOpenComponentDesigner?(componentId: string): void
  scrollMemory?: MutableRefObject<ConversationScrollPosition | null>
  channelClient?: ChannelsTasksClient | null
  requestedSessionId?: string
}) {
  const homeSubject = useMemo(() => ({ ...subject, teacherHome: true as const }), [subject])
  const history = useAgentSessionHistory(homeSubject)
  const [activeId, setActiveId] = useState<string>()
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [query, setQuery] = useState('')
  const userPicked = useRef(false)
  const active = activeId ? history.items.find(item => item.sessionId === activeId) : undefined

  useEffect(() => {
    if (!history.ready) return
    if (activeId && history.items.some(item => item.sessionId === activeId)) return
    if (userPicked.current) { setActiveId(undefined); return }
    const next = newest(history.items.filter(ready))
    if (next) setActiveId(next.sessionId)
  }, [history.ready, history.items, activeId])

  const open = useCallback((id: string) => {
    userPicked.current = true
    setArchiveOpen(false)
    setActiveId(id)
  }, [])
  useEffect(() => {
    if (!requestedSessionId) return
    open(requestedSessionId)
  }, [requestedSessionId, open])
  const startNew = useCallback(() => {
    userPicked.current = false
    setArchiveOpen(false)
    setActiveId(undefined)
  }, [])
  const onSession = useCallback((session: AgentSession) => {
    userPicked.current = true
    setActiveId(session.sessionId)
    history.upsert(session)
  }, [history])
  const visible = !!activeId && !!active

  return <div className="teacher-home">
    <aside className="teacher-home-history" aria-label="教师助手会话">
      <ProductConversationHistory sessions={history.items} activeId={activeId} archiveOpen={archiveOpen}
        query={query} error={history.error} ready={history.ready} busy={history.busy}
        scopeKey={history.client?.scope ?? ''} readOnly={readOnly}
        onNew={startNew} onOpen={open} onArchiveOpenChange={setArchiveOpen} onQueryChange={setQuery}
        onArchive={id => history.setArchived(id, true)} onRestore={id => history.setArchived(id, false)}
        onRename={history.rename} onPin={history.setPinned} onDelete={async id => {
          const done = await history.remove(id)
          if (done && id === activeId) setActiveId(undefined)
          return done
        }} onRetry={() => void history.retry()}
        channelRail={channelClient ? <ProductChannelRail client={channelClient} scopeKey={subject.spaceKey}
          enabled={!readOnly} readOnly={readOnly} onOpenSession={open} /> : undefined} />
    </aside>
    <section className="teacher-home-chat" aria-label="教师助手对话">
      {history.ready && !visible && history.items.length > 0 && !activeId && <div className="teacher-home-new" role="status">
        <p>开始一段新对话。</p>
        <button type="button" className="outline" onClick={() => { const next = newest(history.items.filter(ready)); if (next) open(next.sessionId) }}>
          回到最近一段
        </button>
      </div>}
      <ProductAgent identity={subject.identity} spaceKey={subject.spaceKey} namespace={subject.namespace}
        sessionId={active?.sessionId} session={active} selection={selection} readOnly={readOnly}
        onSettings={onSettings} onSession={onSession} teacherHome onOpenTeacherSource={onOpenSource} onOpenComponentDesigner={onOpenComponentDesigner}
        onNewConversation={startNew} directoryPending={!history.ready && !!history.client}
        directoryError={history.ready || !history.error ? undefined : history.error}
        onRetryDirectory={() => void history.retry()} scrollMemory={scrollMemory} />
    </section>
  </div>
}
