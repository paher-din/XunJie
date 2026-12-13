import { Fragment, lazy, memo, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { AgentConversation } from '@xunjie/contracts/agent-service'
import { parseCitationText } from '@xunjie/contracts/agent-citations'
import { AgentMessage, UserMessage, MessageRailHistoryContext, MessageTaskCard, StopLine, WaitTail } from '@xunjie/ui/chat'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { workspaceCard } from './agent-sessions'
import type { AgentSessionController } from './useAgentSession'
import type { SessionProjection } from './personal-history'
import { savedPreviewKey, toolFailed, toolResultData } from './workspace-conversation'
import { useSessionDraft } from './session-drafts'
import { ConversationUserMessage } from './ConversationUserMessage'
export { ConversationUserMessage } from './ConversationUserMessage'
import { loadAgentImagePreview } from '../reliable-workspace/agent-images'
import { MessageCitations, type CitationRecord } from '@xunjie/ui/chat'

const SessionTraceDetails = lazy(() => import('./SessionTraceDetails'))
/**
 * 轨迹明细是每个会话第一轮就会用到的东西：等用户看到第一条工具行再按需加载，
 * 那一拍会先闪一句「正在读取执行记录…」占在思考行的位置上。挂载即预热，首帧就不必等。
 */
export function preloadSessionTrace() { void import('./SessionTraceDetails') }

type SessionProps = {
  renderTool?: (tool: AgentConversation['tools'][number]) => ReactNode
  renderReplyTools?: (tools: AgentConversation['tools']) => ReactNode
  controller: AgentSessionController; readOnly?: boolean; onOpenWorkspace?: (activityId: string) => void; onWorkspaceCreated?: () => void
  onOpenCitation?: (citation: CitationRecord) => void | Promise<void>
  onOpenScheduledTask?: (taskId: string) => void
  onHistoryReady?: (sessionId: string) => void
  progressiveHistory?: boolean
  revealMessageId?: string
  pendingMessages?: ReactNode
  /** 先用缓存/线索打开时，会话路径尚未校准，不把暂态失败当成可见错误。 */
  showError?: boolean
  /** 该请求的发送接力还在进行：目标消息先隐藏，交给固定层落位。 */
  sendFlightInputId?: string
}

export function SessionConversation({ controller, readOnly = false, onOpenWorkspace, onWorkspaceCreated, renderTool, renderReplyTools, onOpenCitation, onOpenScheduledTask, onHistoryReady, pendingMessages, sendFlightInputId, progressiveHistory = true, revealMessageId, showError = true }: SessionProps) {
  const { conversation, busy, error } = controller
  const visibleError = showError ? error : ''
  const cardsSeen = useRef(new Set<string>())
  const actions = useRef({ controller, onOpenCitation, onOpenWorkspace })
  useLayoutEffect(() => { actions.current = { controller, onOpenCitation, onOpenWorkspace } })
  const currentController = useCallback(() => actions.current.controller, [])
  useEffect(preloadSessionTrace, [])
  useLayoutEffect(() => {
    if (conversation) onHistoryReady?.(conversation.sessionId)
  }, [conversation?.sessionId, onHistoryReady])
  const openCitation = useCallback((citation: CitationRecord) => actions.current.onOpenCitation?.(citation), [])
  const openWorkspace = useCallback((id: string) => actions.current.onOpenWorkspace?.(id), [])
  useEffect(() => {
    const created = conversation?.workspaces.filter(item => !cardsSeen.current.has(item.toolCallId) && workspaceCard(item.workspace)) ?? []
    if (created.length) { for (const item of created) cardsSeen.current.add(item.toolCallId); onWorkspaceCreated?.() }
  }, [conversation?.workspaces, onWorkspaceCreated])
  if (!conversation) return <section aria-label="与 Agent 的对话" className="session-conversation">{pendingMessages}
    {visibleError ? <p role="alert">{visibleError}<Button variant="outline" onClick={() => void controller.refresh()}>重新读取</Button></p>
      : !pendingMessages && <p role="status" aria-label="正在读取对话" />}</section>
  return <section aria-label="与 Agent 的对话" className={'session-conversation' + (progressiveHistory && (conversation.earlierRoles !== undefined || conversation.messages.length > RECENT_MESSAGES) ? ' progressive-history' : '')}>
    <SessionMessages key={conversation.sessionId} conversation={conversation} client={controller.client} sessionId={controller.sessionId}
      currentController={currentController} busy={busy} readOnly={readOnly} onOpenWorkspace={openWorkspace} progressiveHistory={progressiveHistory}
      sendFlightInputId={sendFlightInputId}
      renderTool={renderTool} renderReplyTools={renderReplyTools} onOpenCitation={onOpenCitation ? openCitation : undefined}
      onOpenScheduledTask={onOpenScheduledTask} revealMessageId={revealMessageId} />
    {pendingMessages}
    {visibleError && <p role="alert" className="learning-error">{visibleError} <button type="button" onClick={() => void (readOnly ? controller.refresh() : controller.replay())}>{readOnly ? '重新读取' : '核对并重试'}</button></p>}
  </section>
}

function byTurn<T extends { turnId: string }>(items: readonly T[]) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = groups.get(item.turnId)
    if (group) group.push(item)
    else groups.set(item.turnId, [item])
  }
  return groups
}

function indexConversation(conversation: AgentConversation, sendFlightInputId?: string) {
  const inputs = new Map(conversation.inputs.map(input => [input.inputId, input]))
  const visibleUserInputs = new Set(
    conversation.messages.flatMap(message => (message.role === 'user' && message.inputId ? [message.inputId] : [])),
  )
  const latestInputs = new Map<string, string>()
  let lastInput: AgentConversation['inputs'][number] | undefined
  // A deferred input belongs to the Turn that will open next, and synthetic question answers
  // have no user bubble: neither may overwrite `latestInputs` or hide the visible request trace.
  for (const input of conversation.inputs) if (input.state !== 'removed' && input.state !== 'deferred' && visibleUserInputs.has(input.inputId)) {
    latestInputs.set(input.turnId, input.inputId)
    lastInput = input
  }
  // 发送接力期间真实消息先不进 DOM：乐观气泡是唯一落点，真实节点提前插进来会把落点顶走。
  const messages = conversation.messages.filter(message => {
    if (sendFlightInputId && message.role === 'user' && message.inputId === sendFlightInputId) return false
    return message.role === 'assistant' || !message.inputId || inputs.get(message.inputId)?.state !== 'removed'
  })
  // 接力的真实消息被暂时移出 DOM 后，不能让它所属 Turn 的等待状态跑到乐观气泡上方；否则输入区不动、落点也会被顶下去。
  const flightTurnId = sendFlightInputId
    ? conversation.messages.find(message => message.role === 'user' && message.inputId === sendFlightInputId)?.turnId
    : undefined
  const firstAssistants = new Map<string, string>(), lastAssistants = new Map<string, string>()
  const userTurns = new Map<string, string>()
  for (const message of messages) {
    if (message.role === 'user') userTurns.set(message.turnId, message.messageId)
    else {
      if (!firstAssistants.has(message.turnId)) firstAssistants.set(message.turnId, message.messageId)
      lastAssistants.set(message.turnId, message.messageId)
    }
  }
  const workspaces = new Map<string, AgentConversation['workspaces'][number]>()
  for (const item of conversation.workspaces) {
    if (!workspaces.has(item.toolCallId) && workspaceCard(item.workspace)) workspaces.set(item.toolCallId, item)
  }
  // 旧会话的 commentary 没有 stepNo：从同一 Step 的工具补回来，保证它插在工具之前。
  const stepNos = new Map(conversation.tools.map(tool => [tool.stepId, tool.stepNo]))
  const commentary = (conversation.commentary ?? []).map(item => item.stepNo ? item : { ...item, stepNo: stepNos.get(item.stepId) })
  return { inputs, latestInputs, lastInput, messages, flightTurnId, userTurns, firstAssistants, lastAssistants,
    componentProgress: conversation.componentProgress,
    turns: new Map(conversation.turns.map(run => [run.turnId, run])),
    toolsById: new Map(conversation.tools.map(tool => [tool.toolCallId, tool])),
    questionsByTool: new Map(conversation.questions.map(question => [question.toolCallId, question])),
    pendingQuestionTurns: new Set(conversation.questions.filter(q => q.state === 'pending').map(q => q.turnId)),
    assistants: byTurn(conversation.messages.filter(item => item.role === 'assistant')),
    commentary: byTurn(commentary), thinking: byTurn(conversation.thinking ?? []), tools: byTurn(conversation.tools),
    workspaces: byTurn([...workspaces.values()]), citations: byTurn(conversation.citations ?? []) }
}

type SessionMessage = AgentConversation['messages'][number]
const RECENT_MESSAGES = 40
const HISTORY_BATCH = 8

const HistoryRow = memo(function HistoryRow({ message, render }: { message: SessionMessage; render: (message: SessionMessage) => ReactNode }) {
  return render(message)
})

function ProgressiveHistory({ messages, initial, render, earlierRoles = '', currentController, revealMessageId }: {
  messages: SessionMessage[]; initial: ReadonlyMap<string, number>; render: (message: SessionMessage) => ReactNode
  earlierRoles?: string; currentController(): AgentSessionController
  revealMessageId?: string
}) {
  const [recentBoundary, setBoundary] = useState(() => Math.max(0, earlierRoles.length + initial.size - RECENT_MESSAGES))
  const boundary = Math.min(recentBoundary, revealMessageId ? initial.get(revealMessageId) ?? Infinity : Infinity)
  const [failedPage, setFailedPage] = useState<number | 'earlier' | null>(null)
  const fetching = useRef(false)
  const marker = useRef<HTMLSpanElement>(null)
  const anchor = useRef<{ row: Element; top: number; scroller: HTMLElement } | null>(null)
  const register = useContext(MessageRailHistoryContext)
  // Use the original message positions so streamed appends and removed inputs never hide an already mounted row.
  const first = useMemo(() => {
    if (!boundary) return 0
    const at = messages.findIndex(message => (initial.get(message.messageId) ?? Infinity) >= boundary)
    return at < 0 ? Math.max(0, messages.length - RECENT_MESSAGES) : at
  }, [messages, initial, boundary])
  const rememberPosition = useCallback(() => {
    const row = marker.current?.nextElementSibling
    const scroller = row?.closest<HTMLElement>('.chat-wrap')
    if (row && scroller) anchor.current = { row, top: row.getBoundingClientRect().top, scroller }
  }, [])
  const showEarlier = useCallback((next: number) => {
    rememberPosition()
    setFailedPage(null)
    setBoundary(next)
  }, [rememberPosition])
  const recordFailure = useCallback((page: number | 'earlier') => {
    if (!marker.current || page === failedPage) return
    rememberPosition()
    setFailedPage(page)
  }, [failedPage, rememberPosition])
  const loadEarlier = useCallback(async () => {
    if ((!first && !earlierRoles.length) || fetching.current || anchor.current) return
    if (first) {
      showEarlier(initial.get(messages[Math.max(0, first - HISTORY_BATCH)]!.messageId) ?? earlierRoles.length)
      return
    }
    const target = Math.max(0, earlierRoles.length - HISTORY_BATCH)
    fetching.current = true
    try {
      const value = await currentController().loadEarlier(target)
      if (value && marker.current) showEarlier(target)
    } catch { recordFailure('earlier') }
    finally { fetching.current = false }
  }, [messages, initial, earlierRoles, currentController, first, showEarlier, recordFailure])
  useLayoutEffect(() => {
    const before = anchor.current
    if (before?.row.isConnected) before.scroller.scrollTop += before.row.getBoundingClientRect().top - before.top
    anchor.current = null
    const row = marker.current?.nextElementSibling
    const scroller = row?.closest<HTMLElement>('.chat-wrap')
    if (failedPage !== null || (!first && !earlierRoles.length) || !row || !scroller || typeof IntersectionObserver === 'undefined') return
    let near = false
    const check = () => {
      if (near && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 64) void loadEarlier()
    }
    const observer = new IntersectionObserver(([entry]) => {
      near = entry?.isIntersecting === true
      check()
    }, { root: scroller, rootMargin: '180% 0px 0px' })
    observer.observe(row)
    scroller.addEventListener('scroll', check, { passive: true })
    return () => { observer.disconnect(); scroller.removeEventListener('scroll', check) }
  }, [earlierRoles, first, loadEarlier, failedPage])
  const reveal = useCallback((id: string) => {
    const root = marker.current?.parentElement
    if (!root) return null
    const selector = '[data-message-id="' + CSS.escape(id) + '"]'
    if (!root.querySelector(selector)) {
      anchor.current = null
      flushSync(() => setBoundary(current => Math.min(current, initial.get(id) ?? 0)))
    }
    return root.querySelector<HTMLElement>(selector + ' .chat-message')
  }, [initial])
  const revealUnloaded = useCallback(async (position: number) => {
    try {
      const value = await currentController().loadEarlier(position)
      const root = marker.current?.parentElement
      if (!value || !root) return null
      const id = value.messages[position - (value.earlierRoles?.length ?? 0)]?.messageId
      if (!id) return null
      anchor.current = null
      flushSync(() => { setFailedPage(null); setBoundary(current => Math.min(current, position)) })
      return root.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(id) + '"] .chat-message')
    } catch { recordFailure(position); return null }
  }, [currentController, recordFailure])
  const preview = useCallback(async (position: number) => currentController().historyReader?.preview(position), [currentController])
  useLayoutEffect(() => {
    register?.({ messages, reveal, unloaded: earlierRoles ? { roles: earlierRoles, reveal: revealUnloaded, preview } : undefined })
    return () => register?.(null)
  }, [register, messages, reveal, earlierRoles, revealUnloaded, preview])
  return <>
    {failedPage !== null && <p role="alert" className="learning-error">更早的消息暂时无法读取。</p>}
    {(first > 0 || earlierRoles.length > 0) && <Button type="button" variant="outline" onClick={() => {
      if (typeof failedPage === 'number') void revealUnloaded(failedPage).then(row => row?.scrollIntoView({ block: 'center' }))
      else void loadEarlier()
    }}>{typeof failedPage === 'number' ? '重试跳到第 ' + (failedPage + 1) + ' 条消息' : failedPage ? '重新载入更早的消息' : '载入更早的消息'}</Button>}
    <span hidden ref={marker} />
    {messages.slice(first).map(message => <HistoryRow key={message.messageId} message={message} render={render} />)}
  </>
}

type MessageActions = Pick<AgentSessionController, 'client' | 'sessionId' | 'busy'> & { currentController(): AgentSessionController }
const SessionMessages = memo(function SessionMessages({ conversation, client, sessionId, currentController, busy, readOnly, onOpenWorkspace,
  onOpenCitation, onOpenScheduledTask, renderTool, renderReplyTools, progressiveHistory, revealMessageId, sendFlightInputId }: MessageActions &
    Pick<SessionProps, 'renderTool' | 'renderReplyTools' | 'onOpenCitation' | 'onOpenScheduledTask' | 'progressiveHistory' | 'revealMessageId' | 'sendFlightInputId'> & {
    conversation: SessionProjection; readOnly: boolean; onOpenWorkspace(id: string): void
  }) {
  const index = useMemo(() => indexConversation(conversation, sendFlightInputId), [conversation, sendFlightInputId])
  const [original] = useState(() => new Map(index.messages.map((message, i) => [message.messageId, i])))
  const [originalLength] = useState(() => (conversation.earlierRoles?.length ?? 0) + index.messages.length)
  const offset = conversation.earlierRoles?.length
  const initial = useMemo(() => offset === undefined ? original : new Map(index.messages.slice(0, Math.max(0, originalLength - offset))
    .map((message, i) => [message.messageId, offset + i])), [original, originalLength, offset, index.messages])
  const replyTools = new Map<string, AgentConversation['tools']>()
  const standalone = new Map<string, AgentConversation['tools']>()
  const delivery = new Map<string, 'saved' | 'continued'>()
  if (renderReplyTools) {
    // The trace retains every attempt. Only collapse successful saves of the same draft and input.
    const latest = new Map<string, string>()
    const tools = conversation.tools.map(tool => ({ tool, key: savedPreviewKey(tool) }))
    for (const { tool, key } of tools) {
      if (key) {
        latest.set(key, tool.toolCallId)
        if (!tool.inputId || !index.latestInputs.has(tool.turnId) || index.latestInputs.get(tool.turnId) === tool.inputId)
          delivery.set(tool.turnId, 'saved')
      } else if (delivery.has(tool.turnId) && (tool.name !== 'build_course_component'
        || (tool.arguments as { mode?: string } | null)?.mode !== 'read' || toolFailed(tool))) {
        delivery.delete(tool.turnId)
      }
    }
    // Selecting a design after a break creates a new user turn. Mark only
    // failures linked by the saved build's actual repair chain as recovered.
    const visited = new Set<string>()
    for (const { tool, key } of tools) {
      if (!key || !delivery.has(tool.turnId)) continue
      let current: typeof tool | undefined = tool
      while (current?.name === 'build_course_component' && !visited.has(current.toolCallId)) {
        visited.add(current.toolCallId)
        if (!delivery.has(current.turnId) && index.turns.get(current.turnId)?.state === 'failed')
          delivery.set(current.turnId, 'continued')
        const source: unknown = toolResultData(current)?.sourceDraftId
        current = typeof source === 'string' ? index.toolsById.get(source) : undefined
      }
    }
    // Continue resumes the immediately preceding turn unless it adopted new input.
    for (let i = conversation.turns.length - 1; i > 0; i--) {
      const next = conversation.turns[i]!, prior = conversation.turns[i - 1]!
      if (next.trigger === 'continue' && !index.userTurns.has(next.turnId) && delivery.has(next.turnId)
        && prior.state === 'failed' && !delivery.has(prior.turnId)) delivery.set(prior.turnId, 'continued')
    }
    for (let i = 1; i < conversation.turns.length; i++) {
      const next = conversation.turns[i]!, prior = conversation.turns[i - 1]!
      if (delivery.get(prior.turnId) === 'continued' && next.trigger === 'continue' && next.state === 'failed'
        && !index.userTurns.has(next.turnId) && !delivery.has(next.turnId)) delivery.set(next.turnId, 'continued')
    }
    for (const { tool, key } of tools) {
      if (key && latest.get(key) !== tool.toolCallId) continue
      const replies = (index.assistants.get(tool.turnId) ?? []).filter(message =>
        !tool.inputId || !message.inputId || tool.inputId === message.inputId)
      let match = replies.filter(message => message.stepId === tool.stepId).at(-1) ??
        (tool.createdAt ? replies.find(message => tool.createdAt && message.createdAt >= tool.createdAt) : replies.at(-1))
      // A tool can save a design before the run exhausts its budget. Preserve
      // access to that record even if no subsequent assistant message was written.
      if (!match && (key || index.turns.get(tool.turnId)?.state === 'failed')) {
        match = index.messages.filter(message => message.turnId === tool.turnId && message.role === 'user'
          && (!tool.inputId || message.inputId === tool.inputId)).at(-1)
      }
      if (key && !match) {
        // A Continue turn can lack both a user bubble and a final model response.
        match = index.messages.filter(message => message.turnId === tool.turnId).at(-1)
        if (!match) {
          const saved = standalone.get(tool.turnId) ?? []
          saved.push(tool)
          standalone.set(tool.turnId, saved)
        }
      }
      if (match) {
        const tools = replyTools.get(match.messageId) ?? []
        tools.push(tool)
        replyTools.set(match.messageId, tools)
      }
    }
  }
  // Citations belong to the exact assistant response that produced them. Fall back to the
  // message's Step only for older projections that predate attempt identity.
  const citationsFor = (message: AgentConversation['messages'][number]) => {
    if (message.role !== 'assistant') return []
    const attemptId = message.attemptId
      ?? (message.messageId.startsWith('assistant:') ? message.messageId.slice('assistant:'.length) : undefined)
    return (index.citations.get(message.turnId) ?? []).filter(item => (item.attemptId ? item.attemptId === attemptId : item.stepId === message.stepId)
      && (!item.inputId || !message.inputId || item.inputId === message.inputId)).map(item => {
      const source = item.citation.source
      if (source.kind !== 'tool-call' || !['read_course_task', 'list_design_materials', 'read_design_material'].includes(String(source.toolName))) return item
      const tool = typeof source.toolCallId === 'string' ? index.toolsById.get(source.toolCallId) : undefined
      const result = tool && toolResultData(tool)
      const title = result?.title ?? result?.taskTitle
      return { ...item, citation: { ...item.citation, label: typeof title === 'string' ? title : '公开材料列表' } }
    })
  }
  const cards = (runId: string) => index.workspaces.get(runId)?.map(item => {
    const card = workspaceCard(item.workspace); if (!card) return null
    return <MessageTaskCard key={item.toolCallId} status="进行中" title={card.title} metadata={card.goal ? [card.goal] : []} onOpen={() => onOpenWorkspace?.(card.activityId)} />
  })
  const renderMessage = (message: SessionMessage) => {
      const input = message.inputId ? index.inputs.get(message.inputId) : undefined
      const lastAssistant = index.lastAssistants.get(message.turnId) === message.messageId
      const messageCitations = citationsFor(message)
      // 失败说明跟在这一轮最后一屏内容后面：先让读者看到 Agent 已经写出了什么，再说它停在哪。
      const failure = failureCopyOf(index.turns.get(message.turnId))
      const noAssistantYet = !(index.assistants.get(message.turnId)?.length)
      // A restored turn may only have a deferred bubble. Anchor its status once,
      // without letting a later queued input replace a visible adopted request.
      const latest = index.latestInputs.get(message.turnId)
      const showStatus = latest ? latest === message.inputId : index.userTurns.get(message.turnId) === message.messageId
      return <div key={message.messageId} className={initial.has(message.messageId) ? 'message-history' : undefined} data-message-id={message.messageId} data-turn-id={message.turnId} data-state={message.state}>
        {message.role === 'user' ? <>
          {input ? <SessionUserMessage input={input} at={message.editedAt ?? message.createdAt} currentController={currentController}
              client={client} sessionId={sessionId} busy={busy} editable={!readOnly && (input.canEdit ?? input === index.lastInput)}
              onOpenScheduledTask={onOpenScheduledTask} sendFlight={sendFlightInputId === input.inputId} />
            : <UserMessage text={message.text} at={message.editedAt ?? message.createdAt} busy={busy || readOnly} />}
          {showStatus
            && <SessionTrace index={index} runId={message.turnId} inputId={input?.inputId} renderTool={renderTool} />}
          {failure && noAssistantYet && showStatus
            && <SessionFailure failure={failure} delivery={delivery.get(message.turnId)} />}
          {/* 一个字都没出就被叫停：这一轮没有助手消息可挂停止行，补一条同样的收尾，否则只剩半截轨迹。 */}
          {noAssistantYet && index.turns.get(message.turnId)?.state === 'stopped' && <StopLine empty />}
          {replyTools.has(message.messageId) && renderReplyTools?.(replyTools.get(message.messageId)!)}
        </> : <>
          {!index.userTurns.has(message.turnId) && index.firstAssistants.get(message.turnId) === message.messageId
            && <SessionTrace index={index} runId={message.turnId} renderTool={renderTool} />}
          <AgentMessage reveal={!initial.has(message.messageId)} message={{ role: 'agent', text: parseCitationText(message.text, message.state === 'streaming').text, at: message.createdAt, phase: message.state }}
            inlineCitations={messageCitations.flatMap(item => item.citation.source.kind === 'workspace-message'
              && typeof item.citation.range?.answerOffset === 'number' && onOpenCitation ? [{
                offset: item.citation.range.answerOffset, text: item.citation.claim, label: item.citation.label, open: () => void onOpenCitation(item),
              }] : [])} markdownVariant="astryx">
            {lastAssistant ? cards(message.turnId) : null}
            {renderReplyTools?.(replyTools.get(message.messageId) ?? [])}
            {messageCitations.length ? <MessageCitations citations={messageCitations} onOpen={onOpenCitation} /> : null}
          </AgentMessage>
          {failure && lastAssistant && <SessionFailure failure={failure} delivery={delivery.get(message.turnId)} />}
        </>}
      </div>
  }
  return <>
    {progressiveHistory && (offset !== undefined || initial.size > RECENT_MESSAGES)
      ? <ProgressiveHistory messages={index.messages} initial={initial} render={renderMessage} earlierRoles={conversation.earlierRoles} currentController={currentController} revealMessageId={revealMessageId} />
      : index.messages.map(renderMessage)}
    {conversation.turns.filter(run => run.turnId !== index.flightTurnId && !index.userTurns.has(run.turnId) && !index.firstAssistants.has(run.turnId))
      .map(run => {
        const failed = failureCopyOf(run)
        return <Fragment key={run.turnId}>
          <SessionTrace index={index} runId={run.turnId} renderTool={renderTool} />
          {standalone.has(run.turnId) && renderReplyTools?.(standalone.get(run.turnId)!)}
          {failed && <SessionFailure failure={failed} delivery={delivery.get(run.turnId)} />}
          {!failed && run.state === 'stopped' && <StopLine empty />}
        </Fragment>
      })}
    {[...index.workspaces.keys()].filter(turnId => !index.lastAssistants.has(turnId)).map(turnId => <div key={turnId}>{cards(turnId)}</div>)}
  </>
})
function DraftProtectionFeedback({ error, retry }: { error: string; retry: () => Promise<void> }) {
  return error ? <p role="alert" className="learning-error">{error} <button type="button" onClick={() => void retry().catch(() => {})}>重试保留输入</button></p> : null
}
const SessionUserMessage = memo(function SessionUserMessage({ input, at, client, sessionId, currentController, busy, editable, sendFlight, onOpenScheduledTask }:
  MessageActions & { input: AgentConversation['inputs'][number]; at: string; editable: boolean; sendFlight: boolean
    onOpenScheduledTask?: (taskId: string) => void }) {
  const draft = useSessionDraft(client.scope, sessionId, 'input:' + input.inputId,
    { text: input.text, editing: false, expectedVersion: input.version })
  const [stopping, setStopping] = useState(false), [error, setError] = useState('')
  const imageLoader = useCallback((image: Parameters<typeof loadAgentImagePreview>[3]) => sessionId
    ? loadAgentImagePreview(client.scope, client.subject, sessionId, image) : Promise.resolve(''), [client, sessionId])
  const stopForEdit = async () => {
    const controller = currentController()
    const activeRuns = controller.conversation?.turns.filter(run => run.state === 'active') ?? []
    if (!activeRuns.length) return
    setStopping(true); setError('')
    try {
      for (const run of activeRuns) await controller.control(run.turnId, 'stop')
      for (let attempt = 0; attempt < 150; attempt++) {
        const current = await controller.client.conversation(controller.sessionId!)
        if (activeRuns.every(original => current.turns.some(run => run.turnId === original.turnId && ['completed', 'failed', 'stopped', 'interrupted'].includes(run.state)))) { await controller.refresh(); return }
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      throw new Error('正在停止原回答，请稍后重试编辑。')
    } catch (cause) { setError(cause instanceof Error ? cause.message : '停止尚未确认。'); throw cause }
    finally { setStopping(false) }
  }
  return <>{input.source && <div className="conversation-task-source">
    <button type="button" onClick={() => onOpenScheduledTask?.(input.source!.taskId)}
      aria-label={`打开定时任务：${input.source.name}`}>
      <Icon name="clock-circle" size={12} /><span>定时任务</span>
      <strong>{input.source.name}</strong><Icon name="arrow-right" size={12} /></button>
  </div>}<ConversationUserMessage scope={client.scope} text={input.text} at={at}
    sendId={input.inputId} sendFlight={sendFlight}
    sendState={input.state === 'pending' ? 'sending' : undefined}
    imageReferences={input.images} imageLoader={imageLoader} attachmentNames={input.attachmentNames} pluginRefs={input.pluginRefs}
    teacherReferenceLabels={input.teacherReferenceLabels} teacherMessageFields={input.teacherMessageFields} teacherReviewFeedback={input.teacherReviewFeedback} busy={busy || stopping || !draft.ready}
    editDraft={draft.value} onRequestEdit={stopForEdit} onEditDraftChange={value => {
      void draft.change({ ...value, expectedVersion: value.editing && !draft.value.editing ? input.version : draft.value.expectedVersion }).catch(() => {})
    }} onEdit={editable ? async text => {
      const controller = currentController()
      await draft.protect()
      await controller.inputControl(input.inputId, draft.value.expectedVersion, 'edit', { text })
    } : undefined} />
    {error && <p role="alert" className="learning-error">{error}</p>}
    <DraftProtectionFeedback error={draft.error} retry={draft.protect} /></>
})
function SessionTrace({ index, runId, inputId, renderTool }: Pick<SessionProps, 'renderTool'> & {
  index: ReturnType<typeof indexConversation>; runId: string; inputId?: string
}) {
  const run = index.turns.get(runId)
  const shared = !inputId || index.latestInputs.get(runId) === inputId
  const assistants = index.assistants.get(runId) ?? []
  const thinking = (index.thinking.get(runId) ?? []).filter(item => shared || !item.inputId || item.inputId === inputId)
  const commentary = (index.commentary.get(runId) ?? []).filter(item => shared || !item.inputId || item.inputId === inputId)
  const { questionsByTool } = index
  const tools = (index.tools.get(runId) ?? []).filter(item => (shared || !item.inputId || item.inputId === inputId)
    && questionsByTool.get(item.toolCallId)?.state !== 'pending')
  const active = shared && run?.state === 'active'
  const progress = active && index.componentProgress?.turnId === runId ? index.componentProgress : undefined
  const waitingForReply = active && !progress && !thinking.length && !commentary.length && !tools.length
    && !index.pendingQuestionTurns.has(runId)
    && !assistants.some(message => !inputId || !message.inputId || message.inputId === inputId)
  if (waitingForReply) return <div className="turn-status turn-waiting" role="status">
    <WaitTail since={run?.createdAt} />
  </div>
  if (!progress && !thinking.length && !commentary.length && !tools.length) return null
  return <Suspense fallback={<div className="agent-trace" aria-hidden="true" />}>
    <SessionTraceDetails active={active} progress={progress} runId={runId} run={run} inputId={inputId} assistants={assistants}
      thinking={thinking} commentary={commentary} tools={tools} questionsByTool={questionsByTool} renderTool={renderTool} />
  </Suspense>
}

/**
 * 回合失败原因 → 两句话：出了什么事、现在该做什么。
 * 失败码有五十来个，逐个写文案既写不完也对不上；按「谁能修」归族：用户自己能修的（网络、模型选择、材料太多）
 * 直接给动作，只有服务端能修的（引擎、派发、超时）明确说清不是用户的问题，剩下的留一个可反馈的错误码。
 * 错误码原样显示，学生反馈时抄得下来，排查时也对得上日志。
 */
export interface SessionFailureCopy { title: string; desc: string; code: string }

/** 一族失败：同一句话覆盖的失败码、给人看的族名，和两层文案。 */
export interface SessionFailureFamily { label: string; codes: readonly string[]; title: string; desc: string }

/**
 * 分族表是唯一来源：判定、文案、开发预览页的失败剧本都读它，
 * 新加失败码只改这里，不会出现「线上归了族、预览页还漏着」的偏差。
 */
export const SESSION_FAILURE_FAMILIES: readonly SessionFailureFamily[] = [
  { label: '图片数量超限', codes: ['image-continuation-capacity'], title: '当时的模型网关限制了图片数量',
    desc: '已保存当前进度。可在当前对话点「继续生成」。' },
  { label: '请求校验失败', codes: ['invalid'], title: '请求未通过校验',
    desc: '已保存当前进度。可在当前对话点「继续生成」。' },
  { label: '模型连接验证失败', codes: ['upstream-tls'],
    title: '无法建立安全的模型连接', desc: '请检查模型服务地址和证书信任设置，修复后再点「继续生成」。' },
  { label: '模型连接中断', codes: ['upstream-network', 'upstream-dns'],
    title: '与模型服务的连接中断', desc: '这一步未收到完整回答。可在当前对话点「继续生成」，接着已有进度处理。' },
  { label: '模型回复过长', codes: ['response-limit'],
    title: '模型回复超过接收上限', desc: '可在当前对话分段制作或缩小本次修改范围。' },
  { label: '模型响应格式异常', codes: ['invalid-native-result', 'malformed-response', 'invalid-structured-output', 'tool-choice-not-honored'],
    title: '模型返回的内容无法解析', desc: '可在当前对话继续；反复出现时，请检查模型与工具调用的兼容性。' },
  { label: '模型连接配置', codes: ['authentication', 'upstream-unsupported'],
    title: '模型服务拒绝了请求', desc: '请在模型设置中检查凭据、模型名称及连接配置。' },
  { label: '模型限流', codes: ['rate-limited'],
    title: '模型服务暂时限流', desc: '稍后可在当前对话继续。' },
  { label: '网络断开', codes: ['network', 'transport-ended-without-result'],
    title: '连接在回答途中断开', desc: '网络恢复后把这个问法重新发一次；已经写出的部分保留在上面。' },
  { label: '响应超时', codes: ['timeout', 'upstream-timeout', 'deadline-exceeded'],
    title: '等待模型响应超时', desc: '这一步没能及时返回。可点「继续生成」，接着已保存的进度处理。' },
  { label: '超时后结果未知', codes: ['upstream-timeout-unknown'], title: '等待模型响应超时',
    desc: '模型服务可能已收到请求，循阶没有自动重发。可点「继续生成」，接着已保存的进度处理。' },
  { label: '模型请求结果未知', codes: ['result-unknown'], title: '未能确认模型是否完成了这一步',
    desc: '为避免重复调用，循阶没有自动重发。可点「继续生成」，接着已保存的进度处理。' },
  { label: '服务端没跑完', codes: ['upstream-http', 'upstream-stream-error', 'upstream-stream', 'engine-error', 'host-restart', 'host-interrupted', 'host_shutdown',
    'worker-restarted-after-dispatch', 'dispatch-unconfirmed', 'dispatch-not-started', 'native-dispatch-unconfirmed', 'missing-terminal'],
    title: '服务端这次没跑完', desc: '不是你这边的问题，重新发送即可。反复出现时把下面的错误码一起反馈。' },
  { label: '课程模型没就绪', codes: ['teacher-model-unavailable'],
    title: '这个 Agent 的模型没有就绪', desc: '它绑定的模型当前不可用。到课程设置里确认模型连接，或先换成可用的模型。' },
  { label: '所选模型不可用', codes: ['model-unavailable'],
    title: '所选模型当前不可用', desc: '到设置里确认模型连接已启用、凭据有效，或换个模型再问。' },
  { label: '工具参数未通过校验', codes: ['tool-arguments-invalid'], title: '模型未能修正工具参数', desc: '已保存的进度可从当前会话继续。' },
  { label: '正文为空', codes: ['empty-visible-output'],
    title: '模型结束了回答，但正文是空的', desc: '重新发送一次；连续出现就换个模型。' },
  { label: '用量上限', codes: ['budget_exhausted', 'budget-exhausted', 'quota', 'step-budget-exhausted', 'tool-budget-exhausted',
    'input-budget-exhausted', 'output-budget-exhausted', 'max_output_tokens', 'length',
    'learning-fee-budget', 'learning-request-exceeds-budget'],
    title: '这次回答超出用量上限', desc: '单回合有步数与用量上限。把问题拆小、少带一些材料再问；已经写出的部分保留在上面。' },
  // High reasoning effort can spend the provider's whole output ceiling on thinking and emit
  // nothing. That is not a size problem, so the advice names the setting that actually causes it.
  { label: '思考占满输出', codes: ['reasoning-exhausted'],
    title: '模型把输出额度全用在了思考上', desc: '这一轮没有产出可见内容。可在模型设置里把思考强度调低一档，或把任务拆成更小的一步再试。' },
  { label: '材料超出上下文', codes: ['context-capacity-exceeded', 'context-capacity-preflight'],
    title: '材料太多，模型装不下', desc: '这次引用的内容超出了上下文长度。少选几个文件，或只引用需要的段落。' },
  { label: '权限或课程策略', codes: ['authorization-expired', 'membership_revoked', 'recovery-key-required', 'blocked',
    'course-policy', 'skill-required', 'required_capability_unavailable'],
    title: '当前没有执行这次操作的权利', desc: '课程或账号权限发生了变化。刷新页面再试；仍然不行就联系任课老师。' },
  { label: '提问已结束', codes: ['question-closed', 'replaced_by_new_question'],
    title: '这个问题已经结束', desc: '原来的提问被关闭或替换了。直接在输入框提新的问题。' },
]

/** 没归到任何一族的失败码：保留通用句，但把错误码交回给用户。 */
const UNKNOWN_FAILURE = { title: '这次回答没有跑完', desc: '原因没有归到已知类型。重新发送试一次；反复出现时把下面的错误码一起反馈。' }

export function failureCopyOf(run: { state?: string; reason?: string } | undefined): SessionFailureCopy | null {
  if (run?.state !== 'failed') return null
  const reason = (run.reason ?? '').trim()
  const family = SESSION_FAILURE_FAMILIES.find(item => item.codes.includes(reason))
  return { ...(family ?? UNKNOWN_FAILURE), code: reason || 'unknown' }
}

/**
 * 回合失败是系统状态，不是 Agent 说的话：单独一行、带图标、与正文区分开，
 * 不然「这次回答未能完成」读起来像是回答本身的一部分。
 * 标题说事、正文说怎么办、错误码留给反馈，三层都在同一行块里，扫一眼就能判断要不要自己动手。
 */
function SessionFailure({ failure, delivery }: { failure: SessionFailureCopy; delivery?: 'saved' | 'continued' }) {
  if (delivery && ['upstream-timeout-unknown', 'result-unknown', 'upstream-timeout', 'missing-terminal',
    'upstream-network', 'context-capacity-preflight', 'context-capacity-exceeded'].includes(failure.code)) {
    if (delivery === 'continued') return <p role="status" className="turn-status">这一步曾中断，继续后已生成组件草稿。（{failure.code}）</p>
    return <p role="status" className="turn-status">组件草稿已保存，可以预览。后续回复中断，发布前请完成检查。（{failure.code}）</p>
  }
  return <div role="status" className="learning-error session-failure">
    <Icon name="info-circle" tone="neutral" aria-hidden="true" />
    <span className="session-failure-body">
      <span className="session-failure-title">{failure.title}</span>
      <span className="session-failure-desc">{failure.desc}</span>
      <span className="session-failure-code">错误码 {failure.code}</span>
    </span>
  </div>
}
