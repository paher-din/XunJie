import type { AgentConversation, AgentSessionPort } from '@xunjie/contracts/agent-service';
import type { AgentQuestion } from '@xunjie/contracts/agent-runtime';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { questionPrompt } from './question.js';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Wait for the answer that belongs to one input, not merely the newest message.
 * Queued channel inputs and task inputs both land behind an active turn, so the
 * input-to-turn link is the only reliable join.
 */
export async function waitForAssistantReply(port: AgentSessionPort, identity: SpaceIdentity,
  sessionId: string, inputId: string, timeoutMs = 10 * 60_000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  let latest = '';
  while (Date.now() < deadline) {
    const conversation: AgentConversation = await port.conversation(identity, sessionId);
    const input = conversation.inputs.find(item => item.inputId === inputId);
    if (input?.state === 'removed') return null;
    const userMessage = conversation.messages.find(item => item.inputId === inputId && item.role === 'user');
    if (userMessage) {
      const assistants = conversation.messages.filter(item => item.turnId === userMessage.turnId
        && item.role === 'assistant' && item.state === 'settled');
      if (assistants.length) latest = assistants.at(-1)!.text;
      const turn = conversation.turns.find(item => item.turnId === userMessage.turnId);
      if (turn && turn.state !== 'active') return assistants.at(-1)?.text ?? latest ?? null;
    }
    await sleep(1000);
  }
  return latest || null;
}

/**
 * A question answer does not create a new input; it wakes the turn that asked.
 * Wait on that turn so a phone answer can still receive the assistant's reply.
 */
export async function waitForTurnReply(port: AgentSessionPort, identity: SpaceIdentity,
  sessionId: string, turnId: string, timeoutMs = 10 * 60_000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  let latest = '';
  while (Date.now() < deadline) {
    const conversation: AgentConversation = await port.conversation(identity, sessionId);
    const assistants = conversation.messages.filter(item => item.turnId === turnId
      && item.role === 'assistant' && item.state === 'settled');
    if (assistants.length) latest = assistants.at(-1)!.text;
    const turn = conversation.turns.find(item => item.turnId === turnId);
    if (turn && turn.state !== 'active') return assistants.at(-1)?.text ?? latest ?? null;
    await sleep(1000);
  }
  return latest || null;
}

export type ChannelReplyEvent =
  | { kind: 'question'; question: AgentQuestion; text: string }
  | { kind: 'text'; text: string };

/**
 * A channel reply can be a normal answer or a question the assistant is waiting
 * on. Return the question as text so the phone can answer it with an option.
 * Already-announced questions are skipped to avoid repeating the prompt.
 */
export async function waitForChannelReply(port: AgentSessionPort, identity: SpaceIdentity,
  sessionId: string, inputId: string, announcedQuestionIds: ReadonlySet<string> = new Set(),
  timeoutMs = 10 * 60_000): Promise<ChannelReplyEvent | null> {
  const { questionPrompt } = await import('./question.js');
  const deadline = Date.now() + timeoutMs;
  let latest = '';
  while (Date.now() < deadline) {
    const conversation: AgentConversation = await port.conversation(identity, sessionId);
    const input = conversation.inputs.find(item => item.inputId === inputId);
    if (input?.state === 'removed') return null;
    const userMessage = conversation.messages.find(item => item.inputId === inputId && item.role === 'user');
    if (userMessage) {
      const turnId = userMessage.turnId;
      const assistants = conversation.messages.filter(item => item.turnId === turnId
        && item.role === 'assistant' && item.state === 'settled');
      if (assistants.length) latest = assistants.at(-1)!.text;
      const pending = conversation.questions
        .filter(question => question.turnId === turnId && question.state === 'pending'
          && !announcedQuestionIds.has(question.questionId))
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
      if (pending) {
        const prompt = questionPrompt(pending);
        if (prompt) return { kind: 'question', question: pending, text: [latest, prompt].filter(Boolean).join('\n\n') };
      }
      const turn = conversation.turns.find(item => item.turnId === turnId);
      if (turn && turn.state !== 'active') return latest ? { kind: 'text', text: latest } : null;
    }
    await sleep(1000);
  }
  return latest ? { kind: 'text', text: latest } : null;
}
