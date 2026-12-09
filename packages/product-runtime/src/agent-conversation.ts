import { z } from 'zod';
import { teachingSkillLoadedSchema } from '@xunjie/contracts/agent-skills';
import { pluginReferencesSchema } from '@xunjie/contracts/agent-plugins';
import { agentConversationSchema, type AgentConversation, type AgentSessionPort } from '@xunjie/contracts/agent-service';
import { scheduledTaskSourceSchema } from '@xunjie/contracts/scheduled-tasks';
import { agentCitationSchema, parseCitationText } from '@xunjie/contracts/agent-citations';
import { operationId } from '@xunjie/storage/identity';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { modelMessageImagesSchema, type ModelMessageImage } from '@xunjie/contracts/model-connections';
import { questionReferenceSourceSchema } from '@xunjie/contracts/question-drafts';
import { sessionMessageAttachmentNames } from '@xunjie/contracts/session-materials';
import { teacherCourseChatInputContextSchema, teacherMessageFields, teacherMessageReferenceLabels } from '@xunjie/contracts/teacher-agent';
import { importedAgentConversation } from './legacy-agent-history.js';
import { workspaceMessageCitations } from './workspace-message-citations.js';

type Message = AgentConversation['messages'][number];
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const uuid = z.uuid();

function inputImages(context: Record<string, unknown>): ModelMessageImage[] {
  const references = record(record(context.action).draft).references;
  if (!Array.isArray(references)) return modelMessageImagesSchema.safeParse(context.messageImages).data ?? [];
  const images = references.flatMap(reference => {
    const source = record(record(reference).source);
    if (source.kind !== 'image') return [];
    const parsed = questionReferenceSourceSchema.safeParse(source);
    return parsed.data?.kind === 'image' ? [parsed.data.image] : [];
  });
  return modelMessageImagesSchema.safeParse(images).data ?? [];
}

/** Product projection over kernel facts: inputs, turns, tool calls and streamed assistant text. */
export function createAgentConversationProjection(runtime: Pick<AgentSessionPort, 'events' | 'sessionSnapshot'>) {
  return {
    async conversation(identity: SpaceIdentity, sessionId: string, after = 0): Promise<AgentConversation> {
      const events = await runtime.events(identity, sessionId, after);
      while (events.length && events.length % 1000 === 0) {
        const page = await runtime.events(identity, sessionId, events.at(-1)!.seq);
        if (!page.length) break;
        events.push(...page);
        if (page.length < 1000) break;
      }
      if (after && events.some(event => event.kind === 'input-edited' && Array.isArray(event.body.retiredTurnIds)))
        return this.conversation(identity, sessionId);
      const snapshot = await runtime.sessionSnapshot(identity, sessionId);
      const turns = new Map(snapshot.turns.map(turn => [turn.turnId, turn]));
      const steps = new Map(snapshot.steps.map(step => [step.stepId, step]));
      // The final completed response of each Step is the only answer its citations may attach to.
      const finalAttempts = new Map<string, string>();
      for (const attempt of snapshot.attempts)
        if (attempt.state === 'completed' && attempt.responseRef) finalAttempts.set(attempt.stepId, attempt.attemptId);
      const messages = new Map<string, Message>();
      const rawAnswers = new Map<string, string>();
      const thinking = new Map<string, NonNullable<AgentConversation['thinking']>[number]>();
      const commentary = new Map<string, NonNullable<AgentConversation['commentary']>[number]>();
      // A Step that dispatches tools uses its text as process narration, never as the reply.
      const toolSteps = new Set(snapshot.toolCalls.map(call => call.stepId));
      const latestAttemptNo = new Map<string, number>();
      for (const attempt of snapshot.attempts)
        latestAttemptNo.set(attempt.stepId, Math.max(latestAttemptNo.get(attempt.stepId) ?? 0, attempt.attemptNo));
      const retracted = new Set<string>();
      const archiveEvent = events.find(event => event.kind === 'history-imported');
      const archive = archiveEvent ? importedAgentConversation(sessionId, archiveEvent.body) : undefined;
      for (const message of archive?.messages ?? []) messages.set(message.messageId, message.role === 'assistant'
        ? { ...message, text: parseCitationText(message.text).text } : message);
      for (const item of archive?.thinking ?? []) thinking.set(item.messageId, { ...item, text: parseCitationText(item.text).text });
      const received = new Map(events.filter(event => event.kind === 'input-received').map(event => [String(event.body.inputId), event.seq]));
      const retired = new Map(events.filter(event => event.kind === 'input-edited' && Array.isArray(event.body.retiredTurnIds))
        .flatMap(event => (event.body.retiredTurnIds as string[]).map(turnId => [turnId, received.get(String(event.body.inputId)) ?? 0] as const)));
      const edited = new Map(events.filter(event => event.kind === 'input-edited').map(event => [String(event.body.inputId), event.createdAt]));
      const inputTimes = new Map<string, string>();
      const turnInputs = new Map<string, typeof snapshot.inputs>();
      let editableInput: string | undefined;
      for (const input of snapshot.inputs) {
        inputTimes.set(input.inputId, input.createdAt);
        if (input.state !== 'removed' && !('questionId' in input.input.context)) editableInput = input.inputId;
        // Answers are represented by their bound Question record. Keep its plan card and
        // trace attached to the visible request across scenarios, even after several answers.
        if (typeof input.input.context.questionId === 'string') continue;
        const group = turnInputs.get(input.turnId);
        if (group) group.push(input);
        else turnInputs.set(input.turnId, [input]);
      }
      const retiredAfter = new Map(events.filter(event => event.kind === 'input-edited' && Array.isArray(event.body.retiredTurnIds))
        .flatMap(event => (event.body.retiredTurnIds as string[]).map(turnId => [turnId, inputTimes.get(String(event.body.inputId)) ?? event.createdAt] as const)));
      const inputAt = (turnId: string, at: string) => {
        const group = turnInputs.get(turnId);
        if (!group) return;
        for (let i = group.length - 1; i >= 0; i--) {
          const input = group[i]!;
          if (input.createdAt <= at) return input.inputId;
        }
      };
      let contextUsage: AgentConversation['contextUsage'] = archive?.contextUsage;
      for (const input of snapshot.inputs) {
        if (input.state === 'removed') continue;
        // A deferred input belongs to the Turn that will open next, not to the Turn it was attached to
        // while running. It surfaces as the queued notice until that Turn adopts it.
        if (input.state === 'deferred') continue;
        // Answers are already represented by their bound Question record. Showing the synthetic
        // answer input as a chat bubble duplicates the question interaction and cannot be edited.
        if (typeof input.input.context.questionId === 'string') continue;
        const messageId = 'input:' + input.inputId;
        messages.set(messageId, { messageId, turnId: input.turnId, inputId: input.inputId, role: 'user',
          text: input.input.text, createdAt: input.createdAt, state: 'settled', ...(edited.has(input.inputId) ? { editedAt: edited.get(input.inputId) } : {}) });
      }
      const savedResponses = new Map<string, boolean>();
      const answersByTurn = new Map<string, typeof snapshot.steps>();
      const changedTools = new Set(events.filter(event => event.kind === 'tool-result').map(event => event.body.toolCallId));
      for (const event of events) {
        if (!['assistant', 'model-progress'].includes(event.kind)) continue;
        const body = event.body;
        const measured = agentConversationSchema.shape.contextUsage.safeParse(body.contextUsage);
        if (measured.success && measured.data) contextUsage = measured.data;
        const eventTurnId = String(body.turnId);
        if (retired.has(eventTurnId) && event.seq >= retired.get(eventTurnId)!) continue;
        const operation = String(body.attemptId);
        const priorThinking = thinking.get(operation);
        const step = steps.get(String(body.stepId));
        const stepHasTools = !!step && toolSteps.has(step.stepId);
        if (event.kind === 'assistant' && step && finalAttempts.get(step.stepId) === operation && typeof body.text === 'string') {
          // 过程发言是这一轮的旁白，不是回答；它不再进入消息流，也不参与引用的回答绑定。
          // 但引用绑定仍按「这一步自己有没有正文」判断：带工具的正文是旁白，却仍是本次
          // cite_source 的回执归属，不能把它推给后面的回答。
          const hasText = !!body.text.trim();
          savedResponses.set(step.stepId, hasText);
          if (hasText && !stepHasTools) {
            const answers = answersByTurn.get(step.turnId) ?? [];
            answers.push(step);
            answersByTurn.set(step.turnId, answers);
          }
        }
        const inputId = inputAt(eventTurnId, step?.createdAt ?? event.createdAt);
        // 先落进消息流的流式草稿，在这一步确认要调工具后撤回：它属于过程，不属于回复。
        const draftId = 'assistant:' + operation;
        const draft = messages.get(draftId);
        if (event.kind === 'assistant' && stepHasTools) {
          messages.delete(draftId);
          retracted.add(draftId);
        }
        const thinkingStepId = step?.stepId ?? priorThinking?.stepId;
        const thinkingStepNo = step?.stepNo ?? priorThinking?.stepNo;
        if (typeof body.thinking === 'string' && body.thinking || priorThinking) thinking.set(operation, {
          messageId: 'thinking:' + operation, turnId: eventTurnId, ...(inputId ? { inputId } : {}),
          ...(thinkingStepId ? { stepId: thinkingStepId } : {}), ...(thinkingStepNo ? { stepNo: thinkingStepNo } : {}),
          text: typeof body.thinking === 'string' ? parseCitationText(body.thinking, event.kind === 'model-progress').text : priorThinking!.text,
          createdAt: priorThinking?.createdAt ?? event.createdAt,
          active: event.kind === 'model-progress' && !body.text && turns.get(eventTurnId)?.state === 'active',
        });
        const usage = record(body.usage), model = record(body.model);
        if (typeof usage.inputTokens === 'number' && typeof model.connectionId === 'string' && typeof model.version === 'number')
          contextUsage = { model: { connectionId: model.connectionId, version: model.version }, tokens: usage.inputTokens, lowerBound: usage.state !== 'final' };
        if (typeof body.text !== 'string' || !body.text) continue;
        const turnId = uuid.parse(String(body.turnId));
        const attemptId = uuid.parse(String(body.attemptId));
        const turn = turns.get(turnId);
        if (event.kind === 'assistant' && step && stepHasTools) {
          const messageId = 'commentary:' + attemptId;
          commentary.set(messageId, { messageId, turnId, ...(inputId ? { inputId } : {}), stepId: step.stepId,
            ...(step.stepNo ? { stepNo: step.stepNo } : {}), attemptId,
            text: parseCitationText(body.text, false).text, createdAt: draft?.createdAt ?? event.createdAt });
          continue;
        }
        const messageId = 'assistant:' + attemptId;
        const prior = messages.get(messageId);
        const state = turn?.state === 'stopped' ? 'stopped' : turn?.state === 'failed' ? 'failed'
          : event.kind === 'model-progress' && turn?.state === 'active' ? 'streaming' : 'settled';
        if (event.kind === 'assistant') rawAnswers.set(attemptId, body.text);
        messages.set(messageId, { messageId, turnId, ...(step ? { stepId: step.stepId } : {}), ...(inputId ? { inputId } : {}), attemptId,
          role: 'assistant', text: parseCitationText(body.text, event.kind === 'model-progress').text, createdAt: prior?.createdAt ?? event.createdAt, state });
      }
      // 同一 Step 重试后，旧尝试留下的草稿是废弃分支：从消息流撤回，不让它挂成第二条「回复」。
      for (const attempt of snapshot.attempts) {
        const latest = latestAttemptNo.get(attempt.stepId);
        if (latest === undefined || attempt.attemptNo >= latest) continue;
        const supersededId = 'assistant:' + attempt.attemptId;
        messages.delete(supersededId);
        if (after) retracted.add(supersededId);
        const supersededCommentary = 'commentary:' + attempt.attemptId;
        if (commentary.delete(supersededCommentary) && after) retracted.add(supersededCommentary);
      }
      // 思考的落定时刻：同一 Step 在思考之后派发的工具调用、本 Step 回答落地、回合结束，取最早的一个。
      // 三者都还没有，说明这一轮仍在思考，completedAt 留空，界面按逐秒推进。
      const earliest = (candidates: Array<string | undefined>) =>
        candidates.filter((value): value is string => typeof value === 'string').sort()[0];
      for (const [messageId, item] of thinking) {
        if (item.completedAt) continue;
        const toolAt = earliest(snapshot.toolCalls
          .filter(call => call.stepId === item.stepId && call.createdAt >= item.createdAt).map(call => call.createdAt));
        const answerAt = earliest([
          ...[...messages.values()]
            .filter(message => message.role === 'assistant' && message.turnId === item.turnId
              && (!item.stepId || message.stepId === item.stepId) && message.createdAt >= item.createdAt),
          ...[...commentary.values()]
            .filter(entry => entry.turnId === item.turnId && (!item.stepId || entry.stepId === item.stepId)
              && entry.createdAt >= item.createdAt),
        ].map(entry => entry.createdAt));
        const completedAt = earliest([toolAt, answerAt, turns.get(item.turnId)?.completedAt ?? undefined]);
        if (completedAt) thinking.set(messageId, { ...item, completedAt });
      }
      const tools: AgentConversation['tools'] = [...archive?.tools ?? []];
      const workspaces: AgentConversation['workspaces'] = [...archive?.workspaces ?? []];
      const citations: NonNullable<AgentConversation['citations']> = [];
      const historySearches = new Map<string, unknown>();
      for (const call of snapshot.toolCalls) {
        const step = steps.get(call.stepId);
        if (!step) continue;
        if (retiredAfter.has(step.turnId) && step.createdAt >= retiredAfter.get(step.turnId)!) continue;
        const inputId = inputAt(step.turnId, step.createdAt);
        const loaded = teachingSkillLoadedSchema.safeParse(record(record(call.result).data).loaded);
        const cited = agentCitationSchema.safeParse(record(record(call.result).data).citation);
        if (call.name === 'cite_source') {
          if (!cited.success) continue;
          if (cited.data.source.toolName === 'search_workspace_history') continue; // A result list has no single message to open.
          // An incremental read may start after the citation Step or its answer. Refresh the
          // projection when either changes so both the saved text and its attachment are visible.
          if (after && (answersByTurn.has(step.turnId) || changedTools.has(call.toolCallId)))
            return this.conversation(identity, sessionId);
          // A tool-only model response can cite evidence for its following answer. Keep the
          // original ToolCall, and bind its card to the first saved answer to the same input.
          const reply = savedResponses.get(step.stepId) === false ? answersByTurn.get(step.turnId)?.find(candidate =>
            candidate.stepNo > step.stepNo && inputAt(candidate.turnId, candidate.createdAt) === inputId) : undefined;
          const stepId = reply?.stepId ?? step.stepId;
          const attemptId = finalAttempts.get(stepId);
          citations.push({ citation: cited.data, toolCallId: call.toolCallId, turnId: step.turnId, stepId,
            ...(attemptId ? { attemptId } : {}), ...(inputId ? { inputId } : {}) });
          continue;
        }
        if (call.name === 'search_workspace_history' && call.state === 'closed'
          && call.result?.kind === 'completed' && call.result.outcome === 'success')
          historySearches.set(call.toolCallId, record(call.result.data).items);
        tools.push({ toolCallId: call.toolCallId, turnId: step.turnId, stepId: call.stepId,
          name: call.name, arguments: call.input, state: call.state, result: call.result,
          stepNo: step.stepNo, createdAt: call.createdAt,
          ...(inputId ? { inputId } : {}), ...(loaded.success ? { skill: loaded.data } : {}) });
        const workspace = record(record(call.result).data).workspace;
        const fixed = record(workspace);
        if (Object.keys(fixed).length) workspaces.push({ toolCallId: call.toolCallId, turnId: step.turnId,
          workspace: z.record(z.string(), z.json()).parse(fixed) });
      }
      for (const event of events.filter(event => event.kind === 'inline-citations')) {
        const body = record(event.body), step = steps.get(String(body.stepId));
        if (!step || String(body.turnId) !== step.turnId) continue;
        // Retired Turns drop every citation kind together: tool, inline and experiment-derived.
        if (retiredAfter.has(step.turnId) && step.createdAt >= retiredAfter.get(step.turnId)!) continue;
        const attemptId = uuid.safeParse(body.attemptId).success ? String(body.attemptId) : undefined;
        const materials = Array.isArray(record(step.snapshot.context).materials)
          ? (record(step.snapshot.context).materials as unknown[]).map(record) : [];
        for (const value of Array.isArray(body.citations) ? body.citations.map(record) : []) {
          const materialId = typeof value.materialId === 'string' ? value.materialId : '';
          const claim = typeof value.claim === 'string' ? value.claim : '';
          const material = materials.find(item => item.materialId === materialId);
          if (!material || !claim || material.readState !== 'included' || material.citationAllowed !== true) continue;
          const citation = agentCitationSchema.safeParse({ citationId: operationId('agent-inline-citation:' + event.seq + ':' + materialId),
            claim, label: material.label, materialId, source: material.source, range: material.range,
            version: material.version, digest: material.digest });
          if (!citation.success) continue;
          if (citation.data.source.toolName === 'search_workspace_history') continue;
          const inputId = inputAt(step.turnId, step.createdAt);
          citations.push({ citation: citation.data, turnId: step.turnId, stepId: step.stepId,
            ...(attemptId ? { attemptId } : {}), ...(inputId ? { inputId } : {}) });
        }
      }
      if (snapshot.session.scenario === 'student-assistant') {
        const experimentKey = (turnId: string, source: Record<string, unknown>) =>
          source.kind === 'experiment-reference' ? turnId + ':' + String(source.executionRef) : null;
        const cited = new Set(citations.map(item => experimentKey(item.turnId, item.citation.source)));
        for (const attempt of snapshot.attempts) {
          const step = steps.get(attempt.stepId);
          if (!step || attempt.state !== 'completed' || !attempt.responseRef) continue;
          if (retiredAfter.has(step.turnId) && step.createdAt >= retiredAfter.get(step.turnId)!) continue;
          const assembly = record(record(step.snapshot.attemptContexts)[attempt.attemptId]);
          if (!Array.isArray(assembly.materials)) continue;
          const answer = messages.get('assistant:' + attempt.attemptId), raw = rawAnswers.get(attempt.attemptId);
          if (answer && raw && historySearches.size && finalAttempts.get(step.stepId) === attempt.attemptId) {
            const cited = workspaceMessageCitations(answer, raw, assembly.materials, historySearches);
            messages.set(answer.messageId, { ...answer, text: cited.text });
            citations.push(...cited.citations);
          }
          if (step.state !== 'completed' || turns.get(step.turnId)?.state !== 'completed') continue;
          for (const material of assembly.materials.map(record)) {
            const source = record(material.source), key = experimentKey(step.turnId, source);
            if (!key || cited.has(key) || material.readState !== 'included' || material.citationAllowed !== true
              || material.kind !== 'system-observation' || source.statusOnly !== false) continue;
            const citation = agentCitationSchema.safeParse({ citationId: operationId('agent-experiment-evidence:' + key),
              claim: '本轮读取的固定实验记录', label: material.label, materialId: material.materialId,
              source, range: material.range, version: material.version, digest: material.digest });
            if (!citation.success) continue;
            const inputId = inputAt(step.turnId, step.createdAt);
            citations.push({ citation: citation.data, turnId: step.turnId, stepId: step.stepId,
              attemptId: attempt.attemptId, ...(inputId ? { inputId } : {}) });
            cited.add(key);
          }
        }
      }
      const projectedCitations = after ? citations.filter(item => !item.toolCallId) : citations;
      return agentConversationSchema.parse({ sessionId, lastSeq: events.at(-1)?.seq ?? after,
        messages: [...messages.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.messageId.localeCompare(b.messageId)),
        turns: [...archive?.turns ?? [], ...snapshot.turns],
        inputs: [...archive?.inputs ?? [], ...snapshot.inputs.map(input => {
          const images = input.state === 'removed' ? [] : inputImages(input.input.context);
          const attachmentNames = input.state === 'removed' ? [] : sessionMessageAttachmentNames(input.input.context, sessionId);
          const pluginRefs = input.state === 'removed' ? [] : pluginReferencesSchema.safeParse(input.input.context.pluginRefs).data ?? [];
          const teacherReferenceLabels = input.state === 'removed' ? [] : teacherMessageReferenceLabels(input.input.context);
          const teacherFields = input.state === 'removed' ? [] : teacherMessageFields(input.input.context);
          const feedback = input.state === 'removed' ? undefined : teacherCourseChatInputContextSchema.safeParse(input.input.context).data?.teacherReviewFeedback;
          const source = input.state === 'removed' ? null : scheduledTaskSourceSchema.safeParse(input.input.context.scheduledTask).data;
          return { inputId: input.inputId, turnId: input.turnId, version: input.version, state: input.state,
            text: input.input.text, createdAt: input.createdAt, canEdit: input.inputId === editableInput,
            ...(images.length ? { images } : {}), ...(attachmentNames.length ? { attachmentNames } : {}),
            ...(teacherReferenceLabels.length ? { teacherReferenceLabels } : {}),
            ...(feedback ? { teacherReviewFeedback: { prefillId: feedback.prefillId, changeId: feedback.changeId,
              field: feedback.field, label: feedback.label } } : {}),
            ...(teacherFields.length ? { teacherMessageFields: teacherFields } : {}),
            ...(pluginRefs.length ? { pluginRefs } : {}), ...(source ? { source } : {}) };
        })],
        questions: snapshot.questions.filter(question => !retired.has(question.turnId)), tools, workspaces,
        thinking: [...thinking.values()],
        ...(commentary.size ? { commentary: [...commentary.values()]
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.messageId.localeCompare(b.messageId)) } : {}),
        ...(after && retracted.size ? { retractedMessageIds: [...retracted] } : {}),
        ...(projectedCitations.length ? { citations: projectedCitations } : {}),
        ...(contextUsage ? { contextUsage } : {}), ...(after === 0 ? { reset: true } : {}) });
    },
  };
}
