import type { AgentQuestion } from '@xunjie/contracts/agent-runtime';
import { teachingStudentAskInputSchema } from '@xunjie/contracts/student-questions';

export interface MatchedQuestionOption {
  question: AgentQuestion;
  optionId: string;
}

function comparable(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

function presentationOf(question: AgentQuestion) {
  const { questionId: _questionId, sourceInputId: _sourceInputId, ...presentation } = question.presentation;
  return teachingStudentAskInputSchema.safeParse(presentation);
}

/** The phone has no question card; send the same prompt as a short text message. */
export function questionPrompt(question: AgentQuestion): string {
  const parsed = presentationOf(question);
  if (!parsed.success) return '';
  const lines = [parsed.data.question];
  if (parsed.data.options.length) {
    lines.push('', '回复其中一个选项：', ...parsed.data.options.map(option => `· ${option.label}`));
  }
  return lines.join('\n');
}

/**
 * A phone reply is an option only when it names one. Anything else stays a
 * normal message, so a free-form answer never silently chooses the wrong item.
 * The most recently opened pending question wins when a session has more than one.
 */
export function matchQuestionOption(questions: readonly AgentQuestion[], text: string): MatchedQuestionOption | null {
  const value = comparable(text);
  if (!value) return null;
  const pending = questions
    .filter(question => question.state === 'pending')
    .slice()
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  for (let index = pending.length - 1; index >= 0; index -= 1) {
    const question = pending[index]!;
    const parsed = presentationOf(question);
    if (!parsed.success) continue;
    const option = parsed.data.options.find(item =>
      comparable(item.id) === value || comparable(item.label) === value);
    if (option) return { question, optionId: option.id };
  }
  return null;
}
