import type { MutableRefObject } from 'react'
import { ProductAgent } from '../product/ProductAgent'
import type { SessionSubject } from '../product/agent-sessions'
import type { ModelSelectionController } from '../product/ModelSelection'
import type { ConversationScrollPosition } from '../product/conversation-scroll'
import type { useTeacherHomeAssistant } from './useTeacherHomeAssistant'
import './teacher-home.css'

/** 会话目录在侧栏，这里只画对话本身。 */
export function TeacherHomeAgent({ subject, assistant, selection, readOnly, onSettings, onOpenSource, onOpenComponentDesigner, scrollMemory }: {
  subject: SessionSubject; assistant: ReturnType<typeof useTeacherHomeAssistant>
  selection: ModelSelectionController; readOnly: boolean
  onSettings(): void; onOpenSource?(target: { courseId: string; taskId?: string; submissionId?: string }): void
  onOpenComponentDesigner?(componentId: string): void
  scrollMemory?: MutableRefObject<ConversationScrollPosition | null>
}) {
  const history = assistant.history
  return <div className="teacher-home">
    <section className="teacher-home-chat" aria-label="教师助手对话">
      <ProductAgent identity={subject.identity} spaceKey={subject.spaceKey} namespace={subject.namespace}
        sessionId={assistant.active?.sessionId} session={assistant.active} selection={selection} readOnly={readOnly}
        onSettings={onSettings} onSession={assistant.onSession} teacherHome onOpenTeacherSource={onOpenSource}
        onOpenComponentDesigner={onOpenComponentDesigner}
        onNewConversation={assistant.startNew} directoryPending={!history.ready && !!history.client}
        directoryError={history.ready || !history.error ? undefined : history.error}
        onRetryDirectory={() => void history.retry()} scrollMemory={scrollMemory} />
    </section>
  </div>
}
