import type { AgentConversation } from '@xunjie/contracts/agent-service';
import type { AgentSession } from '@xunjie/contracts/agent-sessions';
import type { LearningActivity } from '@xunjie/contracts/learning-data';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { LearningEvent, StudentProfiles } from '@xunjie/learning-space/learning-data';

export async function recordProfileConversation(store: StudentProfiles, session: AgentSession, conversation: AgentConversation,
  activity: LearningActivity | undefined, personal: SpaceIdentity | null) {
  if (session.scenario === 'teacher-assistant' || session.sessionId !== conversation.sessionId || activity?.purpose === 'preview') return;
  const base = `session/${session.sessionId}`;
  const messages = conversation.messages.filter(message => message.state !== 'streaming' && message.text.length > 0)
    .map(message => ({ key: `${base}/message/${message.messageId}${message.editedAt ? `/${message.editedAt}` : ''}`,
      source: `${base}/message/${message.messageId}`, at: message.editedAt ?? message.createdAt,
      role: message.role === 'user' ? 'student' as const : 'assistant' as const, text: message.text, state: message.state }));
  if (activity?.course) {
    const events: LearningEvent[] = messages.map(({ key, source, at, role, text, state }) => ({ key, at,
      kind: role === 'student' ? '学生发送消息' : 'Agent 可见回复', fields: { role, text, state }, sources: [source] }));
    for (const question of conversation.questions) {
      const source = `${base}/question/${question.questionId}`;
      events.push({ key: `${source}/opened`, at: question.createdAt, kind: 'Agent 问题卡',
        fields: { presentation: question.presentation }, sources: [source] });
      if (question.state !== 'pending') events.push({ key: `${source}/${question.version}`, at: question.updatedAt,
        kind: '问题卡回应或状态', fields: { question: source, state: question.state, response: question.answer }, sources: [source] });
    }
    events.sort((a, b) => a.at.localeCompare(b.at));
    await store.append(activity, events);
  }
  if (personal) await store.recordVisible(personal, messages.map(({ key, role, text }) => ({ key, role, text })));
}
