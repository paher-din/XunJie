import { teacherMessageFieldReferenceSchema, teacherReviewFeedbackSchema } from './teacher-agent.js';
import { z } from 'zod';
import { pluginReferencesSchema } from './agent-plugins.js';
import { teachingSkillLoadedSchema } from './agent-skills.js';
import { agentCitationSchema } from './agent-citations.js';
import { modelMessageImagesSchema, modelProgressSchema } from './model-connections.js';
import { conversationAttachmentNamesSchema } from './session-materials.js';
import { scheduledTaskSourceSchema } from './scheduled-tasks.js';
import { spaceIdentitySchema, type SpaceIdentity } from './spaces.js';
import { agentInputSchema, agentRuntimeSessionSchema, agentTurnSchema, agentEventSchema, agentInputReceiptSchema,
  agentQuestionSchema, agentQuestionResponseSchema, agentQuestionReceiptSchema, agentToolCallSchema, agentStepSchema,
  agentNotificationSchema, agentTurnBudgetSchema, agentDispatchPermitSchema, agentAttemptSchema,
  type AgentInput, type AgentRuntimeSession, type AgentTurn, type AgentEvent, type AgentInputReceipt,
  type AgentQuestionResponse, type AgentQuestionReceipt, type AgentDispatchPermit } from './agent-runtime.js';

export const agentSessionsCapability = 'agent.sessions.v3' as const;
export const agentSessionOperationSchema = z.enum([
  'initialize', 'submit', 'answerQuestion', 'stop', 'continueSession', 'turn', 'events', 'conversation',
  'sessionSnapshot', 'request', 'inputControl', 'registerNotification', 'recordProgress', 'assertDispatch',
]);
const facts = z.record(z.string(), z.json());
const inputControlBase = { requestId: z.uuid(), expectedVersion: z.number().int().positive() };
export const agentInputControlSchema = z.discriminatedUnion('operation', [
  z.object({ ...inputControlBase, operation: z.literal('edit'), text: agentInputSchema.shape.text.optional(),
    context: facts.optional() }).strict().refine(value => value.text !== undefined || value.context !== undefined),
  z.object({ ...inputControlBase, operation: z.literal('remove') }).strict(),
]);
export type AgentInputControl = z.infer<typeof agentInputControlSchema>;
export const agentSessionInputSchema = z.object({
  inputId: z.uuid(), turnId: z.uuid(), version: z.number().int().positive(),
  state: z.enum(['pending', 'adopted', 'removed', 'deferred']), input: agentInputSchema, createdAt: z.iso.datetime(),
}).strict();
export type AgentSessionInput = z.infer<typeof agentSessionInputSchema>;
export const agentInputControlReceiptSchema = z.object({ requestId: z.uuid(), input: agentSessionInputSchema }).strict();
export type AgentInputControlReceipt = z.infer<typeof agentInputControlReceiptSchema>;
export const agentSessionSnapshotSchema = z.object({ session: agentRuntimeSessionSchema, automaticWakeBlocked: z.string().nullable(),
  turns: z.array(agentTurnSchema), inputs: z.array(agentSessionInputSchema), steps: z.array(agentStepSchema),
  attempts: z.array(agentAttemptSchema), toolCalls: z.array(agentToolCallSchema), questions: z.array(agentQuestionSchema),
  notifications: z.array(agentNotificationSchema) }).strict();
export type AgentSessionSnapshot = z.infer<typeof agentSessionSnapshotSchema>;
export interface AgentSessionReadPort {
  sessionSnapshot(identity: SpaceIdentity, sessionId: string): Promise<AgentSessionSnapshot>;
}
const envelope = z.object({ version: z.literal(3), identity: spaceIdentitySchema, sessionId: z.uuid() }).strict();
const turnArgs = z.object({ turnId: z.uuid() }).strict();
const controlArgs = turnArgs.extend({ requestId: z.uuid() }).strict();
export const taskTerminalFactSchema = z.object({ taskId: z.string().min(1).max(200), taskVersion: z.string().min(1).max(200),
  terminalStatus: z.enum(['success', 'failed', 'cancelled']), summary: z.string().max(2000), resultRef: z.string().max(300).nullable() }).strict();
export type TaskTerminalFact = z.infer<typeof taskTerminalFactSchema>;

/** Names are presentation; these four fields fix the authenticated subject. */
export function sameAgentSubject(a: SpaceIdentity, b: SpaceIdentity): boolean {
  return a.environmentId === b.environmentId && a.spaceId === b.spaceId
    && a.principalId === b.principalId && a.kind === b.kind;
}

export const agentSessionCallSchema = z.discriminatedUnion('operation', [
  envelope.extend({ operation: z.literal('initialize'), args: z.object({ session: agentRuntimeSessionSchema }).strict() }),
  envelope.extend({ operation: z.literal('submit'), args: z.object({ input: agentInputSchema }).strict() }),
  envelope.extend({ operation: z.literal('answerQuestion'), args: z.object({ response: agentQuestionResponseSchema }).strict() }),
  envelope.extend({ operation: z.literal('stop'), args: controlArgs }),
  envelope.extend({ operation: z.literal('continueSession'), args: z.object({ requestId: z.uuid(), expectedTurnId: z.uuid().optional() }).strict() }),
  envelope.extend({ operation: z.literal('turn'), args: turnArgs }),
  envelope.extend({ operation: z.literal('conversation'), args: z.object({ after: z.number().int().nonnegative().default(0) }).strict() }),
  envelope.extend({ operation: z.literal('events'), args: z.object({ after: z.number().int().nonnegative().default(0) }).strict() }),
  envelope.extend({ operation: z.literal('sessionSnapshot'), args: z.object({}).strict() }),
  envelope.extend({ operation: z.literal('request'), args: z.object({ requestId: z.uuid() }).strict() }),
  envelope.extend({ operation: z.literal('inputControl'), args: z.object({ inputId: z.uuid(), control: agentInputControlSchema }).strict() }),
  envelope.extend({ operation: z.literal('registerNotification'), args: z.object({ originTurnId: z.uuid(), fact: taskTerminalFactSchema }).strict() }),
  envelope.extend({ operation: z.literal('recordProgress'), args: z.object({ attemptId: z.uuid(), progress: modelProgressSchema.extend({
    tools: z.array(z.json()).max(128).optional(),
  }) }).strict() }),
  envelope.extend({ operation: z.literal('assertDispatch'), args: z.object({ permit: agentDispatchPermitSchema }).strict() }),
]).superRefine((call, context) => {
  if (call.operation === 'submit' && call.args.input.sessionId !== call.sessionId)
    context.addIssue({ code: 'custom', path: ['args', 'input', 'sessionId'], message: 'Input belongs to another session.' });
  if (call.operation === 'assertDispatch' && call.args.permit.sessionId !== call.sessionId)
    context.addIssue({ code: 'custom', path: ['args', 'permit', 'sessionId'], message: 'Permit belongs to another session.' });
  if (call.operation === 'initialize' && (call.args.session.sessionId !== call.sessionId || !sameAgentSubject(call.args.session.identity, call.identity)))
    context.addIssue({ code: 'custom', path: ['args', 'session'], message: 'Initialization must preserve the authenticated session scope.' });
});
export type AgentSessionCall = z.infer<typeof agentSessionCallSchema>;
export type BrowserAgentSessionCall = Exclude<AgentSessionCall, { operation: 'initialize' | 'registerNotification' | 'recordProgress' | 'assertDispatch' }>;

export const agentAcceptedRequestSchema = z.object({ receipt: agentInputReceiptSchema, input: agentInputSchema }).strict()
  .refine(value => value.receipt.sessionId === value.input.sessionId && value.receipt.requestId === value.input.requestId);
export type AgentAcceptedRequest = z.infer<typeof agentAcceptedRequestSchema>;

export const agentConversationMessageSchema = z.object({
  messageId: z.string().min(1).max(300), turnId: z.uuid(), inputId: z.uuid().optional(),
  /** Assistant messages keep the Step/Attempt that produced this exact answer, never a Turn aggregate. */
  stepId: z.uuid().optional(), attemptId: z.uuid().optional(),
  /** Event sequence that first opened this message: wall-clock timestamps can tie across a poll. */
  sequence: z.number().int().nonnegative().optional(),
  role: z.enum(['user', 'assistant']), text: z.string(), createdAt: z.iso.datetime(), editedAt: z.iso.datetime().optional(),
  /** Present on a user message a scheduled task sent, so the feed can point back at that task. */
  source: scheduledTaskSourceSchema.optional(),
  state: z.enum(['streaming', 'settled', 'failed', 'stopped']),
}).strict();
export const agentConversationInputSchema = z.object({
  canEdit: z.boolean().optional(),
  inputId: z.uuid(), turnId: z.uuid(), version: z.number().int().positive(),
  state: z.enum(['pending', 'adopted', 'removed', 'deferred']), text: z.string(), createdAt: z.iso.datetime(),
  images: modelMessageImagesSchema.optional(),
  attachmentNames: conversationAttachmentNamesSchema.optional(),
  teacherMessageFields: z.array(teacherMessageFieldReferenceSchema).max(4).optional(),
  teacherReviewFeedback: teacherReviewFeedbackSchema.omit({ before: true, after: true }).optional(),
  teacherReferenceLabels: z.array(z.string().max(360)).max(9).optional(),
  pluginRefs: pluginReferencesSchema.optional(),
  /** A user input a scheduled task sent; the feed links back to that task. */
  source: scheduledTaskSourceSchema.optional(),
}).strict();
export const agentConversationToolSchema = z.object({
  toolCallId: z.uuid(), turnId: z.uuid(), stepId: z.uuid(), name: z.string().min(1).max(200),
  /** The exact model-authored arguments, shown in the owner's execution trace. */
  arguments: z.record(z.string(), z.json()).nullable().optional(),
  state: z.enum(['pending', 'started', 'closed']), result: z.json().nullable(),
  stepNo: z.number().int().positive().optional(), createdAt: z.iso.datetime().optional(),
  sequence: z.number().int().nonnegative().optional(),
  inputId: z.uuid().optional(), skill: teachingSkillLoadedSchema.optional(),
}).strict();
/**
 * 模型在工具调用之前说的话：属于这一轮的执行过程，不是一条回复。
 * 它和 thinking、tools 一起按 Step 时间线渲染，不带复制与时间戳。
 */
export const agentConversationCommentarySchema = z.object({
  messageId: z.string().min(1).max(300), turnId: z.uuid(), inputId: z.uuid().optional(),
  stepId: z.uuid(), stepNo: z.number().int().positive().optional(), attemptId: z.uuid().optional(),
  sequence: z.number().int().nonnegative().optional(),
  text: z.string(), createdAt: z.iso.datetime(),
}).strict();
/** Product projection, independent of debug snapshots and provider SDK response shapes. */
export const agentConversationSchema = z.object({
  reset: z.boolean().optional(),
  /** Transient provider progress, separate from assistant text and completed tool calls. */
  componentProgress: z.strictObject({
    turnId: z.uuid(), attemptId: z.uuid(), updatedAt: z.iso.datetime(),
    retry: z.enum(['network', 'arguments', 'context', 'other']).optional(),
    receiving: z.strictObject({ stage: z.enum(['design', 'build']), characters: z.number().int().positive() }).optional(),
  }).optional(),
  thinking: z.array(z.object({ messageId: z.string(), turnId: z.uuid(), inputId: z.uuid().optional(),
    stepId: z.uuid().optional(), stepNo: z.number().int().positive().optional(),
    sequence: z.number().int().nonnegative().optional(),
    text: z.string(), createdAt: z.iso.datetime(), completedAt: z.iso.datetime().optional(), active: z.boolean() })).optional(),
  commentary: z.array(agentConversationCommentarySchema).optional(),
  /** Delta-only: messages the client must drop because the Step turned out to be process narration. */
  retractedMessageIds: z.array(z.string().min(1).max(300)).optional(),
  contextUsage: z.object({ model: z.object({ connectionId: z.uuid(), version: z.number().int().positive() }), tokens: z.number().int().nonnegative(), lowerBound: z.boolean() }).optional(),
  sessionId: z.uuid(), lastSeq: z.number().int().nonnegative(), messages: z.array(agentConversationMessageSchema),
  turns: z.array(agentTurnSchema), inputs: z.array(agentConversationInputSchema), questions: z.array(agentQuestionSchema),
  tools: z.array(agentConversationToolSchema),
  workspaces: z.array(z.object({ toolCallId: z.uuid(), turnId: z.uuid(), workspace: facts }).strict()),
  citations: z.array(z.object({ citation: agentCitationSchema, toolCallId: z.uuid().optional(), turnId: z.uuid(),
    stepId: z.uuid(), attemptId: z.uuid().optional(), inputId: z.uuid().optional() }).strict()).optional(),
}).strict();
export type AgentConversation = z.infer<typeof agentConversationSchema>;

/** Reconstruct the owner's projection from a live cursor, including settled streams and edited inputs. */
export function applyAgentConversationDelta(previous: AgentConversation | null, next: AgentConversation): AgentConversation {
  if (!previous || previous.sessionId !== next.sessionId) return next
  if (next.reset) return next
  if (previous.lastSeq > next.lastSeq) return previous
  /**
   * Event sequence is the durable order; createdAt is only the fallback for imported/legacy
   * records. Sorting by time alone lets two records created in the same millisecond, or a
   * delta that carries an update without its first event, jump ahead of something older.
   */
  const chronological = <T extends { createdAt?: string | undefined; sequence?: number | undefined; stepNo?: number | undefined }>(left: T, right: T) => {
    const leftSeq = left.sequence
    const rightSeq = right.sequence
    if (leftSeq !== undefined && rightSeq !== undefined && leftSeq !== rightSeq) return leftSeq - rightSeq
    const time = (left.createdAt ?? '').localeCompare(right.createdAt ?? '')
    if (time) return time
    // Equal timestamps without event sequence retain insertion order. A random message id
    // must never reorder an otherwise unchanged projection, or every merge reparses history.
    if (left.stepNo !== undefined && right.stepNo !== undefined && left.stepNo !== right.stepNo) return left.stepNo - right.stepNo
    return 0
  }
  const merged = <T,>(before: T[], incoming: T[], key: (item: T) => string) => {
    if (!incoming.length) return before
    const values = new Map(before.map(item => [key(item), item]))
    for (const item of incoming) values.set(key(item), item)
    return [...values.values()]
  }
  const turns = merged(previous.turns, next.turns, item => item.turnId)
  const turnMap = new Map(turns.map(turn => [turn.turnId, turn]))
  const tools = (() => {
    const values = new Map(previous.tools.map(tool => [tool.toolCallId, tool]))
    for (const tool of next.tools) {
      const before = values.get(tool.toolCallId)
      values.set(tool.toolCallId, before ? { ...tool,
        createdAt: tool.createdAt ?? before.createdAt,
        ...(before.sequence !== undefined || tool.sequence !== undefined
          ? { sequence: before.sequence ?? tool.sequence } : {}),
      } : tool)
    }
    return [...values.values()].sort(chronological)
  })()
  const retracted = new Set(next.retractedMessageIds ?? [])
  const commentary = (() => {
    const values = new Map((previous.commentary ?? []).map(item => [item.messageId, item]))
    for (const item of next.commentary ?? []) {
      const before = values.get(item.messageId)
      values.set(item.messageId, before ? { ...item,
        createdAt: before.createdAt,
        ...(before.sequence !== undefined || item.sequence !== undefined
          ? { sequence: before.sequence ?? item.sequence } : {}),
      } : item)
    }
    return [...values.values()].filter(item => !retracted.has(item.messageId)).sort(chronological)
  })()
  const mergeMessages = () => {
    const base = retracted.size ? previous.messages.filter(message => !retracted.has(message.messageId)) : previous.messages
    if (!next.messages.length && !retracted.size && !next.turns.some(turn => turn.state !== 'active')) return base
    const messages = new Map(base.map(message => [message.messageId, message]))
    for (const message of next.messages) {
      const before = messages.get(message.messageId)
      messages.set(message.messageId, before ? { ...message, createdAt: before.createdAt,
        ...(before.sequence !== undefined || message.sequence !== undefined
          ? { sequence: before.sequence ?? message.sequence } : {}),
        ...(message.editedAt ?? before.editedAt ? { editedAt: message.editedAt ?? before.editedAt } : {}) } : message)
    }
    for (const [id, message] of messages) {
      if (message.state !== 'streaming') continue
      const turn = turnMap.get(message.turnId)
      if (!turn || !['completed', 'stopped', 'interrupted', 'failed'].includes(turn.state)) continue
      messages.set(id, { ...message, state: turn.state === 'stopped' ? 'stopped' : turn.state === 'failed' ? 'failed' : 'settled' })
    }
    return [...messages.values()].sort(chronological)
  }
  const messages = mergeMessages()
  const mergeThinking = () => {
    const incoming = next.thinking ?? []
    const items = new Map((previous.thinking ?? []).map(item => [item.messageId, item]))
    for (const item of incoming) {
      const before = items.get(item.messageId)
      const completedAt = item.active ? item.completedAt : item.completedAt ?? before?.completedAt
      items.set(item.messageId, before ? {
        ...item,
        createdAt: before.createdAt,
        ...(before.sequence !== undefined || item.sequence !== undefined
          ? { sequence: before.sequence ?? item.sequence } : {}),
        // An active update is newer truth. Drop a completion inferred by an older
        // projection instead of letting it keep the thought collapsed forever.
        ...(completedAt ? { completedAt } : {}),
      } : item)
    }
    const earliest = (candidates: Array<string | undefined>) =>
      candidates.filter((value): value is string => typeof value === 'string').sort()[0]
    const afterRecord = (candidate: { sequence?: number | undefined; createdAt?: string | undefined }, reference: { sequence?: number | undefined; createdAt?: string | undefined }) =>
      candidate.sequence !== undefined && reference.sequence !== undefined
        ? candidate.sequence > reference.sequence
        : (candidate.createdAt ?? '') >= (reference.createdAt ?? '')
    for (const [id, item] of items) {
      if (!item.active && item.completedAt) continue
      const turn = turnMap.get(item.turnId)
      const toolAt = earliest(tools
        .filter(tool => tool.stepId === item.stepId && afterRecord(tool, item))
        .map(tool => tool.createdAt))
      const answerAt = earliest([...messages, ...commentary]
        .filter(entry => entry.turnId === item.turnId && (!item.stepId || entry.stepId === item.stepId)
          && afterRecord(entry, item))
        .map(entry => entry.createdAt))
      // A newer thinking item means this thought has already handed over to the next
      // process row even when no tool or answer has landed yet.
      const nextThinkingAt = earliest([...items.values()]
        .filter(other => other.messageId !== item.messageId && other.turnId === item.turnId
          && afterRecord(other, item))
        .map(other => other.createdAt))
      const completedAt = item.completedAt ?? earliest([toolAt, answerAt, nextThinkingAt, turn?.completedAt ?? undefined])
      const settled = !!completedAt || (!!turn && turn.state !== 'active')
      if (settled) {
        items.set(id, {
          ...item,
          active: false,
          ...(completedAt ? { completedAt } : {}),
        })
      }
    }
    return [...items.values()].sort(chronological)
  }
  const live = next.componentProgress, prior = previous.componentProgress;
  // An empty poll knows when the attempt started but has no new event.
  // Never move the last-observed time backwards or carry it into a retry.
  const keepProgress = live && prior && live.attemptId === prior.attemptId &&
    (live.updatedAt < prior.updatedAt || (live.updatedAt === prior.updatedAt && !live.receiving && prior.receiving));
  return { ...next, messages, ...(commentary.length ? { commentary } : {}),
    ...(keepProgress ? { componentProgress: prior } : {}),
    thinking: mergeThinking(), contextUsage: next.contextUsage ?? previous.contextUsage,
    turns, inputs: merged(previous.inputs, next.inputs, item => item.inputId),
    questions: merged(previous.questions, next.questions, item => item.questionId), tools,
    workspaces: merged(previous.workspaces, next.workspaces, item => item.toolCallId),
    citations: merged(previous.citations ?? [], next.citations ?? [], item => item.citation.citationId) }
}

/** Browser reads over an authorized personal session. The service-to-service projection stays complete. */
export const conversationPageSize = 40;
const pageTag = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export const conversationHistoryHeadSchema = z.object({
  conversation: agentConversationSchema, roles: z.string().regex(/^[ua]+$/), tags: z.array(pageTag),
}).strict().refine(head => head.roles.length > conversationPageSize
  && head.conversation.messages.length === conversationPageSize
  && head.tags.length === Math.ceil(head.roles.length / conversationPageSize)
  && head.roles.endsWith(head.conversation.messages.map(m => m.role === 'user' ? 'u' : 'a').join('')));
export const conversationHistoryPageSchema = z.object({
  conversation: agentConversationSchema, page: z.number().int().nonnegative(), tag: pageTag,
}).strict();
export const conversationHistoryUnchangedSchema = z.object({
  unchanged: z.literal(true), sessionId: z.uuid(), lastSeq: z.number().int().nonnegative(),
}).strict();
export type ConversationHistoryHead = z.infer<typeof conversationHistoryHeadSchema>;

/** Public wire port, independent of the core implementation and Node host types. */
export interface AgentSessionPort {
  initialize(session: AgentRuntimeSession): Promise<AgentRuntimeSession>;
  submit(identity: SpaceIdentity, input: AgentInput): Promise<AgentInputReceipt>;
  answerQuestion(identity: SpaceIdentity, sessionId: string, response: AgentQuestionResponse): Promise<AgentQuestionReceipt>;
  stop(identity: SpaceIdentity, sessionId: string, turnId: string, requestId: string): Promise<AgentTurn>;
  continueSession(identity: SpaceIdentity, sessionId: string, requestId: string, expectedTurnId?: string): Promise<AgentTurn>;
  turn(identity: SpaceIdentity, sessionId: string, turnId: string): Promise<AgentTurn>;
  conversation(identity: SpaceIdentity, sessionId: string, after?: number): Promise<AgentConversation>;
  events(identity: SpaceIdentity, sessionId: string, after?: number): Promise<AgentEvent[]>;
  sessionSnapshot(identity: SpaceIdentity, sessionId: string): Promise<AgentSessionSnapshot>;
  request(identity: SpaceIdentity, sessionId: string, requestId: string): Promise<AgentAcceptedRequest | null>;
  inputControl(identity: SpaceIdentity, sessionId: string, inputId: string, control: AgentInputControl): Promise<AgentInputControlReceipt>;
  registerNotification(identity: SpaceIdentity, sessionId: string, originTurnId: string, fact: TaskTerminalFact): Promise<{ notificationId: string; turnId: string | null }>;
  recordProgress(identity: SpaceIdentity, sessionId: string, attemptId: string, progress: { revision: number; text: string; thinking?: string; tools?: readonly unknown[] }): Promise<boolean>;
  /** Live-Step check for a cross-machine adapter; not a loop phase and not a browser operation. */
  assertDispatch(identity: SpaceIdentity, permit: AgentDispatchPermit): Promise<null>;
}
export type AgentSessionBackend = Omit<AgentSessionPort, 'request' | 'conversation' | 'inputControl' | 'assertDispatch'>
  & Partial<Pick<AgentSessionPort, 'request' | 'conversation' | 'inputControl' | 'assertDispatch'>>;

export const agentSessionResultSchemas = {
  initialize: agentRuntimeSessionSchema, submit: agentInputReceiptSchema, answerQuestion: agentQuestionReceiptSchema,
  stop: agentTurnSchema, continueSession: agentTurnSchema, turn: agentTurnSchema,
  conversation: agentConversationSchema, events: z.array(agentEventSchema), sessionSnapshot: agentSessionSnapshotSchema,
  request: agentAcceptedRequestSchema.nullable(), inputControl: agentInputControlReceiptSchema,
  registerNotification: z.object({ notificationId: z.uuid(), turnId: z.uuid().nullable() }).strict(),
  recordProgress: z.boolean(),
  assertDispatch: z.null(),
};
export type AgentSessionResults = { [K in keyof typeof agentSessionResultSchemas]: z.infer<(typeof agentSessionResultSchemas)[K]> };

/** Shape and correlation checks apply equally to local service output and remote client input. */
export function parseAgentSessionResult<C extends AgentSessionCall>(call: C, value: unknown): AgentSessionResults[C['operation']] {
  const result = agentSessionResultSchemas[call.operation].parse(value);
  let matches = true;
  switch (call.operation) {
    case 'initialize': {
      const session = agentRuntimeSessionSchema.parse(result);
      matches = session.sessionId === call.sessionId && sameAgentSubject(session.identity, call.identity); break;
    }
    case 'submit': {
      const receipt = agentInputReceiptSchema.parse(result);
      matches = receipt.sessionId === call.sessionId && receipt.requestId === call.args.input.requestId; break;
    }
    case 'request': {
      const accepted = agentAcceptedRequestSchema.nullable().parse(result);
      matches = accepted === null || accepted.receipt.sessionId === call.sessionId && accepted.receipt.requestId === call.args.requestId; break;
    }
    case 'inputControl': {
      const receipt = agentInputControlReceiptSchema.parse(result);
      matches = receipt.requestId === call.args.control.requestId && receipt.input.inputId === call.args.inputId
        && receipt.input.input.sessionId === call.sessionId && receipt.input.version === call.args.control.expectedVersion + 1; break;
    }
    case 'stop': case 'turn': {
      const turn = agentTurnSchema.parse(result);
      matches = turn.sessionId === call.sessionId && turn.turnId === call.args.turnId; break;
    }
    case 'answerQuestion': {
      const receipt = agentQuestionReceiptSchema.parse(result);
      matches = receipt.questionId === call.args.response.questionId; break;
    }
    case 'assertDispatch': matches = call.args.permit.sessionId === call.sessionId; break;
    case 'conversation': matches = agentConversationSchema.parse(result).sessionId === call.sessionId; break;
    case 'sessionSnapshot': matches = agentSessionSnapshotSchema.parse(result).session.sessionId === call.sessionId; break;
    case 'events': {
      const events = z.array(agentEventSchema).parse(result);
      matches = events.every((event, index) => event.sessionId === call.sessionId && event.seq > (events[index - 1]?.seq ?? call.args.after)); break;
    }
  }
  z.custom<boolean>(value => value === true, 'Result does not match the requested session operation.').parse(matches);
  return result as AgentSessionResults[C['operation']];
}
