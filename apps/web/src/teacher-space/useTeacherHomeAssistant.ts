import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import { useAgentSessionHistory } from '../product/useAgentSession'
import type { SessionSubject } from '../product/agent-sessions'

const readySession = (item: AgentSession) => item.state === 'ready' && !item.deleted && !item.archived
const newest = (items: readonly AgentSession[]) => [...items].sort((a, b) =>
  b.updatedAt.localeCompare(a.updatedAt) || b.sessionId.localeCompare(a.sessionId))[0]

/**
 * 教师助手的会话目录与当前会话由教学空间外壳持有：展开侧栏、收起轨道面板和对话页读同一份状态，
 * 三处切换会话时不会各存一份 activeId。
 */
export function useTeacherHomeAssistant(subject: SessionSubject | undefined, enabled: boolean, requestedSessionId?: string) {
  const homeSubject = useMemo(() => subject ? { ...subject, teacherHome: true as const } : undefined, [subject])
  const history = useAgentSessionHistory(homeSubject, enabled)
  const [activeId, setActiveId] = useState<string>()
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [query, setQuery] = useState('')
  const userPicked = useRef(false)
  const active = activeId ? history.items.find(item => item.sessionId === activeId) : undefined

  useEffect(() => {
    if (!history.ready) return
    if (activeId && history.items.some(item => item.sessionId === activeId)) return
    if (userPicked.current) { setActiveId(undefined); return }
    const next = newest(history.items.filter(readySession))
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
    // 新对话也是一次明确选择：不再自动挑回最近一段，否则点完立刻又被旧会话顶回来。
    userPicked.current = true
    setArchiveOpen(false)
    setActiveId(undefined)
  }, [])
  const onSession = useCallback((session: AgentSession) => {
    userPicked.current = true
    setActiveId(session.sessionId)
    history.upsert(session)
  }, [history])
  /** 删掉当前会话后回到空态，但不自动挑一条旧会话顶上。 */
  const forget = useCallback((id: string) => {
    setActiveId(current => current === id ? undefined : current)
  }, [])
  return { history, activeId, active, archiveOpen, setArchiveOpen,
    query, setQuery, open, startNew, onSession, forget }
}
