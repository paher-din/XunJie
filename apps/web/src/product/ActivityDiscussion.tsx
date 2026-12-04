import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import type { WorkspaceMessageLocation } from '@xunjie/contracts/student-learning'
import { ChatViewport, type CitationRecord } from '@xunjie/ui/chat'
import { Button } from '@xunjie/ui/foundation'
import type { TeachingArtifactsController } from '../teaching-artifacts/useTeachingArtifacts'
import type { TeachingToolLocator } from './TeachingToolRecords'
import type { ModelSelectionController } from './ModelSelection'
import { ActivityActions } from './ActivityActions'
import { ActivityConversation } from './ActivityConversation'
import { ActivityPromptComposer } from './ActivityPromptComposer'
import { useActivitySession } from './ActivitySession'
import { ProductComposerDock } from './ProductPromptInput'
import { useClosingQuestion } from './useClosingQuestion'
import { SessionQuestionBox } from './SessionQuestion'
import { useConversationScroll } from './conversation-scroll'
import { ConversationSkeleton } from './ConversationSkeleton'
import { SkeletonSwap } from '../components/SkeletonGate'

export default function ActivityDiscussion({ activity, spaceKey, namespace, authorized, readOnly, open, ask,
  selection, onModels, requestedMessage, focusQuestionId, onFocusHandled, artifacts, locateTool, openCitation, openArtifact }: {
  activity: LearningActivity; spaceKey: string; namespace: string; authorized: boolean; readOnly?: boolean; open: boolean
  ask: RefObject<HTMLButtonElement | null>; selection: ModelSelectionController; onModels?: () => void
  focusQuestionId: string | null; onFocusHandled: (id: null) => void
  requestedMessage?: WorkspaceMessageLocation | undefined
  artifacts: TeachingArtifactsController; locateTool: TeachingToolLocator; openCitation: (item: CitationRecord) => Promise<void>
  openArtifact: (id: string) => Promise<void>
}) {
  const { agent, agentSessionError, retryAgentSession, viewActive = true } = useActivitySession()
  const client = agent?.client, sessionId = agent?.sessionId
  const visit = useRef<{ client: typeof client; sessionId: string } | null>(null)
  useEffect(() => {
    if (!open || !viewActive || !authorized || readOnly || !client || !sessionId) return
    visit.current = { client, sessionId }
    let left = false
    const leave = () => {
      if (!left) void client.leaveWorkspace(sessionId).catch(() => {})
      left = true
    }
    const restore = () => { left = false }
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', restore)
    return () => {
      visit.current = null
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', restore)
      queueMicrotask(() => {
        if (visit.current?.client !== client || visit.current.sessionId !== sessionId) leave()
      })
    }
  }, [open, viewActive, authorized, readOnly, client, sessionId])
  const pendingQuestion = agent?.conversation?.questions.find(question => question.state === 'pending')
  const closingQuestion = useClosingQuestion(pendingQuestion)
  const conversationActive = !!agent?.active
  const conversationPending = !!agent && !agent?.conversation && !agentSessionError && !artifacts.entries.length
  const conversationScroll = useConversationScroll(open && viewActive)
  const located = useRef<WorkspaceMessageLocation | null>(null)
  const projection = agent?.conversation, fixed = requestedMessage?.source
  const expectedSession = !!fixed && sessionId === fixed.reference.objectId && projection?.sessionId === sessionId
  const original = expectedSession && projection?.messages.find(message => message.messageId === fixed.messageId
    && message.role === fixed.role && message.text.slice(fixed.offset, fixed.offset + fixed.quote.length) === fixed.quote)
  const earlier = !!requestedMessage && expectedSession && requestedMessage.position < (projection?.earlierRoles?.length ?? 0)
  const loadEarlier = agent?.loadEarlier
  useEffect(() => {
    if (open && earlier && requestedMessage && !original) void loadEarlier?.(requestedMessage.position).catch(() => {})
  }, [open, earlier, requestedMessage, original, loadEarlier])
  const { scroller, onJump } = conversationScroll
  useLayoutEffect(() => {
    if (!open || !viewActive || !original || !requestedMessage || located.current === requestedMessage) return
    const frame = requestAnimationFrame(() => {
      const row = scroller.current?.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(original.messageId) + '"] .chat-message')
      if (!row) return
      located.current = requestedMessage
      row.tabIndex = -1
      row.dataset.citedMessage = ''
      row.focus({ preventScroll: true })
      onJump(row, false)
    })
    return () => cancelAnimationFrame(frame)
  }, [open, viewActive, original, requestedMessage, scroller, onJump])
  const sending = useRef<Promise<void> | null>(null)
  const questionBox = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (!open || !focusQuestionId) return
    if (focusQuestionId === pendingQuestion?.questionId) questionBox.current?.focus({ preventScroll: true })
    onFocusHandled(null)
  }, [open, focusQuestionId, pendingQuestion?.questionId, onFocusHandled])
  return <>
    <ActivityActions activity={activity} />
    <ChatViewport scrollerRef={conversationScroll.scroller} onScroll={conversationScroll.onScroll} onJump={conversationScroll.onJump} readingHistory={!conversationScroll.atBottom}
      busy={conversationActive} phase={conversationActive ? 'streaming' : undefined} padSuggestions={false} queued={false}>
      {requestedMessage && projection && !earlier && !original && <p role="alert" className="learning-error">这条原消息在当前工作区已不可用。</p>}
      <SkeletonSwap loading={conversationPending} label="正在准备工作区对话"
        skeleton={<ConversationSkeleton label="正在准备任务对话" />}
        onReveal={requestedMessage ? undefined : conversationScroll.backToBottom}>
        <ActivityConversation activity={activity} onLocateTool={locateTool} onOpenCitation={openCitation} revealMessageId={original ? original.messageId : undefined}
          visible={open} artifacts={artifacts} onOpenArtifact={openArtifact} />
      </SkeletonSwap>
      {agentSessionError && <p role="alert" className="learning-error product-discussion-error">
        {agentSessionError}<Button type="button" variant="outline" onClick={retryAgentSession}>重新打开对话</Button>
      </p>}
    </ChatViewport>
    <ProductComposerDock atBottom={conversationScroll.atBottom} onBackToBottom={conversationScroll.backToBottom}>
      {agent && closingQuestion && open
        ? <SessionQuestionBox key={closingQuestion.value.questionId + ':' + closingQuestion.value.version} focusRef={questionBox}
          closing={closingQuestion.closing} question={closingQuestion.value} controller={agent} readOnly={readOnly || !authorized || activity.status !== 'open'} />
        : <ActivityPromptComposer activity={activity} spaceKey={spaceKey} namespace={namespace} authorized={authorized}
          selection={selection} onModels={onModels} active={conversationActive}
          sending={sending} closeFocusRef={ask} onSend={conversationScroll.backToBottom} />}
    </ProductComposerDock>
  </>
}
