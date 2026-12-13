import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { operationId } from '@xunjie/storage/identity';
import { sessionQuestionPresentationSchema, teachingStudentAskInputSchema, teachingStudentAnswerSchema } from '@xunjie/contracts/student-questions';
import { personalProjectContentSchema } from '@xunjie/contracts/student-learning';
import type { AgentToolResult } from '@xunjie/contracts/agent-runtime';
import type { AgentTool, Facts, ToolCall, ToolContext } from '@xunjie/agent-runtime';
import { completed, json } from '../tool-support.js';

const definition = { name: 'student_ask',
  description: '向学生提出一个明确问题并等待真实回答。呈现或关闭页面不算回应；跳过、关闭或到期都不是同意。创建个人项目前必须用 purpose=create_personal_project 附 proposalKey 与 personalProjectContent 征求确认。',
  inputSchema: { type: 'object', properties: {
    question: { type: 'string', minLength: 1, maxLength: 1000 },
    source: { type: 'string', minLength: 1, maxLength: 500 },
    options: { type: 'array', maxItems: 8, items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['id', 'label'], additionalProperties: false } },
    allowText: { type: 'boolean' }, skippable: { type: 'boolean' },
    purpose: { type: 'string', enum: ['create_personal_project'] },
    proposalKey: { type: 'string', minLength: 1, maxLength: 200 },
    personalProjectContent: { type: 'object' } },
    required: ['question', 'source', 'options', 'allowText', 'skippable'], additionalProperties: false } };

/** A real foreground question. The kernel stores the Question and awaits the answer; no prepare/dispatch/reconcile. */
export function createUserQuestions(): AgentTool {
  return { definition, supportsBackground: false, timeoutPolicy: 'business',
    async execute(call: ToolCall, ctx: ToolContext): Promise<AgentToolResult> {
      let question = teachingStudentAskInputSchema.parse(call.input);
      if (question.purpose === 'create_personal_project') {
        // The tool, not the model, fixes the consent presentation; a reversed or custom label can never authorize.
        const content = personalProjectContentSchema.parse(question.personalProjectContent);
        question = { ...question, question: `确认创建个人项目「${content.title}」？`,
          options: [{ id: 'confirm', label: '同意创建' }, { id: 'decline', label: '暂不创建' }],
          allowText: true, skippable: true, personalProjectContent: content };
      }
      // The kernel derives the same questionId from the toolCallId; pre-place it for the presentation.
      const questionId = operationId('agent-question:' + ctx.toolCallId);
      // A later Step has no newly adopted input; the stable originating user request remains the real source.
      const sourceInputId = ctx.originInputId ?? ctx.inputIds.at(-1);
      const presentation = json({ ...question, questionId, ...(sourceInputId ? { sourceInputId } : {}) });
      const deadline = new Date(Math.min(Date.now() + 86_400_000,
        ctx.deadline ? Date.parse(ctx.deadline) : Number.POSITIVE_INFINITY)).toISOString();
      const outcome = await ctx.ask({ presentation, deadline });
      if (outcome.kind === 'answered') {
        const answer = teachingStudentAnswerSchema.parse(outcome.answer);
        return completed(JSON.stringify({ questionId, answerState: 'answered', answer }),
          json({ questionId, answerState: 'answered', version: outcome.version, answer }));
      }
      const label = outcome.kind === 'skipped' ? '学生跳过了问题，未给出同意' : outcome.kind === 'closed' ? '问题已关闭，没有真实回答' : '问题已到期，没有真实回答';
      return completed(JSON.stringify({ questionId, answerState: outcome.kind, note: label }),
        json({ questionId, answerState: outcome.kind, consent: false }));
    } };
}

const confirmTeacherSendPresentationSchema = z
  .object({
    question: z.string().trim().min(1).max(16000),
    options: teachingStudentAskInputSchema.shape.options,
    allowText: z.boolean(),
    skippable: z.boolean(),
    purpose: z.literal('confirm_teacher_send'),
    proposalKey: z.string().min(1).max(200),
  })
  .strict();

/** Validates a real answer against the fixed presentation: choice id, text and skip legality. */
export function validateTeachingAnswer(presentation: Facts, value: Facts): void {
  const answer = teachingStudentAnswerSchema.parse(value);
  const { questionId: _question, sourceInputId: _input, ...raw } = presentation;
  const question =
    raw.purpose === 'confirm_teacher_send'
      ? confirmTeacherSendPresentationSchema.parse(raw)
      : sessionQuestionPresentationSchema.parse(raw);
  if (
    (answer.kind === 'choice' && !question.options.some(option => option.id === answer.optionId)) ||
    (answer.kind === 'text' && !question.allowText) ||
    (answer.kind === 'skip' && !question.skippable)
  ) {
    throw new StorageError('invalid');
  }
}
