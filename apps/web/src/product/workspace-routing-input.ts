import { workspaceRoutingText } from '@xunjie/contracts/workspace-routing'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import type { QuestionDraftView } from '@xunjie/contracts/question-drafts'
import type { AgentConversation } from '@xunjie/contracts/agent-service'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'

/** Inputs already available to the workspace composer, immediately before sending a question. */
type RoutingWorkspace = {
  activity: LearningActivity
  draft: Pick<QuestionDraftView, 'question' | 'references'>
  session?: Pick<AgentSession, 'sessionId' | 'workspace' | 'identity'>
  conversation?: Pick<AgentConversation, 'sessionId' | 'messages'>
}

/** A single bounded, local-only view. The route never sees answer keys or attached file contents. */
export function workspaceRoutingInput({ activity, draft, session, conversation }: RoutingWorkspace) {
  const sameSession = session?.workspace?.activityId === activity.activityId
    && session.identity.environmentId === activity.identity.environmentId
    && session.identity.spaceId === activity.identity.spaceId
    && session.identity.principalId === activity.identity.principalId
    && session.sessionId === conversation?.sessionId
  const messages = sameSession ? conversation?.messages : undefined
  let previous: AgentConversation['messages'][number] | undefined
  for (let index = (messages?.length ?? 0) - 1; messages && index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === 'user' && message.state === 'settled' && message.text.trim()) {
      previous = message
      break
    }
  }
  return workspaceRoutingText(draft.question, activity.course?.taskTitle || activity.goal,
    draft.references.map(reference => reference.sourceName), previous?.text)
}
