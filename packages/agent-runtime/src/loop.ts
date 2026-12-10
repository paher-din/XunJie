import { observeWork, traced, type TraceSpan } from './tracing.js';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { modelContextPressurePolicy } from '@xunjie/contracts/model-connections';
import type { AgentTurn, AgentStep, AgentToolCall, AgentNotification, AgentRuntimeSession } from '@xunjie/contracts/agent-runtime';
import type { ModelToolResult } from '@xunjie/contracts/model-connections';
import type { AgentStore, AgentSessionInput } from './store.js';
import type { ModelGatewaySource } from './model.js';
import type { AgentScenario, AgentTool, ContextMaterial, HistoryEntry, ModelPort, ToolContext, AskInput, AskOutcome,
  Facts, ScenarioInput, Json, ToolEffectReference } from './ports.js';
import { buildContext, toolMaterial, type TaskFactsPort } from './context.js';
import { hasFixedReadback, stepReadbackScope } from './readback.js';
import { createToolRegistry, executeTools } from './tools.js';
import { appendHistory, conversationHistory, historyDigest, toolFeedback } from './history.js';
import { budgetExhausted } from './budgets.js';
import { AgentError, ContextCapacityError, ContextPressureError } from './errors.js';
import { createCitationTool } from './citations.js';
import { ensureTurnRuntime } from './runtime-config.js';
import { z } from 'zod';

/** Identity and metadata for one Agent Turn boundary, independent of any tracing backend. */
export interface TraceTurnInput {
  turnId: string;
  sessionId: string;
  identity: AgentRuntimeSession['identity'];
  trigger: AgentTurn['trigger'];
  scenario: { id: string; version: number };
}
/** Optional host hook: wrap the whole Turn so every model call and tool step stays inside it. */
export type TraceTurn = (input: TraceTurnInput, run: () => Promise<void>) => Promise<void>;
export interface LoopDependencies {
  store: AgentStore; model: ModelPort; gateway: ModelGatewaySource; scenario: AgentScenario;
  traceTurn?: TraceTurn;
  traceSpan?: TraceSpan | undefined;
  taskFacts?: TaskFactsPort | undefined;
  isActive(turnId: string): Promise<boolean>;
  signalFor(turnId: string): AbortSignal;
  /** A Turn's frozen deadline aborts the model/tool signal; expiry is recorded for the failure reason. */
  armTurn(turnId: string, deadline: string | null): void;
  disarmTurn(turnId: string): void;
  deadlineReached(turnId: string): boolean;
  ask(turnId: string, stepId: string, toolCallId: string, input: AskInput): Promise<AskOutcome>;
  onLateAcceptance?(turnId: string): void;
  onCallTimeout?(turnId: string, call: AgentToolCall, reference: ToolEffectReference): Promise<void>;
  onProgress(sessionId: string, turnId: string, stepId: string, attemptId: string, progress: { revision: number; text: string; thinking?: string; tools?: readonly Json[] | undefined }): Promise<void>;
}
const MAX_TOOLS_PER_RESPONSE = 8;
const asJson = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json;

/** The single readable main loop: runTurn → runStep → generate → executeTools. */
export async function runTurn(deps: LoopDependencies, turnId: string): Promise<void> {
  const { store } = deps;
  deps.armTurn(turnId, (await store.budgetOf(turnId)).budget.deadline ?? null);
  try {
    const execute = () => runTurnLoop(deps, turnId);
    if (deps.traceTurn) {
      const sessionId = await turnSession(store, turnId);
      const session = await store.session(sessionId);
      const turn = await store.turn(sessionId, turnId);
      await observeWork(run => deps.traceTurn!({ turnId, sessionId, identity: session.identity, trigger: turn.trigger,
        scenario: { id: deps.scenario.id, version: deps.scenario.version } }, async () => {
        await run();
        // The loop records expected failures instead of throwing; signal them only to
        // the observer, without changing the business result or exposing the reason.
        const outcome = await store.turn(sessionId, turnId).catch(() => undefined);
        if (outcome?.state === 'failed') throw new Error('turn-failed');
      }), execute);
    } else {
      await execute();
    }
  } catch (error) {
    if (error instanceof AgentError && error.code === 'cancelled') return;
    const sessionId = await turnSession(store, turnId).catch(() => null);
    if (sessionId) {
      const turn = await store.turn(sessionId, turnId).catch(() => null);
      if (turn?.state === 'active') {
        const reason = error instanceof AgentError ? error.code : 'internal-error';
        await store.finishTurn(turnId, 'failed', reason).catch(() => {});
      }
    }
    if (error instanceof AgentError) return;
    throw error;
  } finally { deps.disarmTurn(turnId); }
}
async function runTurnLoop(deps: LoopDependencies, turnId: string): Promise<void> {
  const { store } = deps;
  let force = true;
  while (await deps.isActive(turnId)) {
    const turn = await store.turn(await turnSession(store, turnId), turnId);
    const { budget, usage, counts } = await store.budgetOf(turnId);
    const exhausted = budgetExhausted(budget, usage, counts, Date.now());
    if (exhausted) { await store.finishTurn(turnId, 'failed', exhausted); return; }
    let opened;
    try { opened = await store.openStep(turnId, { budgetBasis: asJson(budget) }, force); }
    catch (error) {
      if (error instanceof AgentError && error.code === 'step-budget-exhausted') { await store.finishTurn(turnId, 'failed', 'step-budget-exhausted'); return; }
      throw error;
    }
    if (opened.kind === 'none') { await store.finishTurn(turnId, 'completed', ''); return; }
    let hadTools: boolean;
    try {
      const { step, inputs, notifications } = opened;
      hadTools = await traced(deps.traceSpan, 'xunjie.step', { 'step.id': step.stepId, 'xunjie.step.number': step.stepNo },
        () => runStep(deps, turn, step, inputs, notifications));
    }
    catch (error) {
      // A failed Step must also surrender any model ticket it still owns. Without
      // this, a Turn that dies while waiting in admission leaves an accepted
      // attempt in the queue and that Session's next message inherits the block.
      await cancelOpenAttempts(deps, store, turn, opened.step.stepId).catch(() => {});
      // A Turn deadline is a real failure; a student Stop already closed the Turn.
      if (deps.deadlineReached(turnId)) { await store.finishTurn(turnId, 'failed', 'deadline-exceeded'); return; }
      if (error instanceof AgentError && error.code === 'cancelled') return;
      const reason = error instanceof AgentError ? error.code : 'internal-error';
      // Keep the exact budget dimension: the student UI and operators need to know
      // whether the Turn stopped on Steps, tools, input or output.
      await store.finishTurn(turnId, 'failed', reason);
      return;
    }
    if (hadTools) { force = true; continue; }
    force = false;
    if (await store.finishTurn(turnId, 'completed', '')) return;
    force = true; // new input arrived during the natural-end check
  }
}
/** A Turn that can no longer execute must release model attempts it never settled. */
async function cancelOpenAttempts(deps: LoopDependencies, store: AgentStore, turn: AgentTurn, stepId: string): Promise<void> {
  // Only Attempts still pending are unsettled; a model failure/interrupt already
  // cancelled its own upstream and settled the row, so cancelling again is a duplicate.
  const attempts = (await store.attemptsOf(stepId)).filter(attempt => attempt.state === 'pending');
  if (!attempts.length) return;
  const session = await store.session(turn.sessionId);
  // Pending rows are the ones whose model owner may still hold an accepted
  // admission after this Step recorded its own failure.
  await Promise.all(attempts.map(attempt => deps.model.cancel(session.identity, attempt.attemptId).catch(() => {})));
}
async function turnSession(store: AgentStore, turnId: string): Promise<string> {
  const { rows } = await store.storage.read('SELECT session_id FROM agent_turns WHERE turn_id=$1', [turnId]);
  return String(rows[0]!.session_id);
}
async function runStep(deps: LoopDependencies, turn: AgentTurn, step: AgentStep, inputs: AgentSessionInput[], notifications: AgentNotification[]): Promise<boolean> {
  const { store, model, scenario } = deps;
  const sessionId = turn.sessionId;
  const signal = deps.signalFor(turn.turnId);
  const session = await store.session(sessionId);
  const persisted = await store.sessionState(sessionId);
  // Workspace actions are a durable Session basis: later Steps, answers, steering and notification Turns
  // reuse the last validated action while new action-bearing inputs update it.
  const workspaceInputs = await store.workspaceInputs(sessionId);
  const origin = await store.turnOriginInput(turn.turnId);
  const resumed = !origin && turn.trigger === 'continue' ? await store.turnResumedInput(sessionId, turn.turnId) : null;
  const originInputId = origin?.inputId ?? null;
  const visibleAnswerInputIds = (Array.isArray(persisted.answerInbox) ? persisted.answerInbox as Facts[] : [])
    .map(item => item.inputId).filter((id): id is string => typeof id === 'string');
  const scenarioInput: ScenarioInput = { identity: session.identity, sessionId, turnId: turn.turnId, stepId: step.stepId,
    inputIds: inputs.map(i => i.inputId),
    inputs: inputs.map(input => ({ inputId: input.inputId, requestId: input.input.requestId,
      text: input.input.text, context: input.input.context as Facts })),
    ...(origin ? { originInput: { inputId: origin.inputId, requestId: origin.input.requestId,
      text: origin.input.text, context: origin.input.context as Facts,
      ...(origin.hostContext ? { hostContext: origin.hostContext } : {}) } } : {}),
    ...(resumed ? { resumedInput: { inputId: resumed.inputId, text: resumed.input.text, context: resumed.input.context, hostContext: resumed.hostContext } } : {}),
    sessionState: { ...persisted, workspaceInputs: asJson(workspaceInputs) } };
  if (step.stepNo === 1) {
    try { await ensureTurnRuntime(store, { scenario, gateway: deps.gateway }, scenarioInput, signal); }
    catch (error) {
      // Imported Turns may only need to assemble history. Generation enforces a missing selection.
      if (!(error instanceof AgentError) || error.code !== 'model-not-selected') throw error;
    }
  }
  const { budget, usage, counts } = await store.budgetOf(turn.turnId);
  let plan = await buildContext({ store, gateway: deps.gateway, scenario, traceSpan: deps.traceSpan, taskFacts: deps.taskFacts, budget, spent: usage, signal }, scenarioInput, { inputs, notifications });
  // Each Attempt and its eventual dispatch use the same Step tool definitions.
  const generate = async (options: { smallerThanBytes?: number; allowPressureCompaction?: boolean; enforcePressure?: boolean } = {}) => {
    await store.recordStepContext(step.stepId, {
      ruleVersions: asJson(plan.ruleVersions), materials: asJson(plan.materials.map(materialMetadata)),
      rebuildMaterials: asJson(plan.rebuildMaterials.map(materialMetadata)),
      systemDigest: canonicalDigest(plan.system), historyDigest: historyDigest(plan.history),
      historySources: asJson(plan.history.flatMap(entry => entry.sources ?? [])),
      segmentEpoch: plan.segmentEpoch, compacted: plan.compacted,
      toolNames: plan.toolDefinitions.map(tool => tool.name),
    });
    return model.generate({
      identity: session.identity, sessionId, turnId: turn.turnId, stepId: step.stepId,
      system: plan.system, tools: plan.toolDefinitions, history: plan.history,
      text: plan.text, rebuildText: plan.rebuildText, images: plan.images, toolResults: [], budget, spent: usage, signal,
      ...(scenario.messageImages ? { messageImages: {
        resolve: route => inputs.length || (resumed && step.stepNo === 1)
          ? scenario.messageImages!(scenarioInput, inputs.length ? inputs.map(item => item.input.context) : [resumed!.input.context], route)
          : Promise.resolve(undefined),
        async restore(route) {
          const ids = plan.history.flatMap(entry => entry.role === 'user' && (!entry.kind || entry.kind === 'message') && z.uuid().safeParse(entry.id).success
            ? [entry.id] : []);
          const visible = new Map(plan.history.map(entry => [entry.id, entry.version]));
          const adopted = (await store.adoptedInputs(sessionId, ids)).filter(entry => visible.get(entry.inputId) === entry.version);
          if (!adopted.length) return undefined;
          const previous = adopted.map(item => ({ inputId: item.inputId, requestId: item.input.requestId,
            text: item.input.text, context: item.input.context as Facts }));
          return scenario.messageImages!({ ...scenarioInput, inputIds: previous.map(item => item.inputId), inputs: previous },
            previous.map(item => item.context), route);
        },
        async assertActive() {
          if (signal.aborted || !await deps.isActive(turn.turnId)) throw new AgentError('cancelled');
        },
      } } : {}),
      historySources: materialsAsHistorySources(plan.materials),
      rebuildHistorySources: materialsAsHistorySources(plan.rebuildMaterials),
      factsDigest: plan.factsDigest,
      historyScope: plan.historyScope,
      segmentEpoch: plan.segmentEpoch,
      ...(scenario.authorizeHistory ? { async verifyContext({ rebuilt }) {
        const current = await store.sessionState(sessionId);
        const sources = Array.isArray(current.nativeHistorySources)
          ? current.nativeHistorySources as unknown as NonNullable<HistoryEntry['sources']> : [];
        const nativeEntries = sources.map((source, index): HistoryEntry => ({
          id: 'dispatch-native:' + index, version: 1, role: 'user', text: '', sources: [source],
        }));
        // The final request may inline `rebuildMaterials` on a fresh segment or keep the
        // current `materials` reference-only view on a continued native segment. Check both
        // the content-bearing receipts and the recorded native sources at dispatch time.
        const materialEntries = materialsAsHistorySources(rebuilt ? plan.rebuildMaterials : plan.materials)
          .map((source, index): HistoryEntry => ({
            id: 'dispatch-material:' + index, version: 1, role: 'user', text: '', sources: [source],
          }));
        const entries = [...plan.history, ...nativeEntries, ...materialEntries];
        if (historyDigest(await scenario.authorizeHistory!(scenarioInput, entries)) !== historyDigest(entries))
          throw new AgentError('context-changed');
      } } : {}),
      ...(plan.adoptCompaction ? { adoptContext: plan.adoptCompaction } : {}),
      ...(options.smallerThanBytes !== undefined ? { smallerThanBytes: options.smallerThanBytes } : {}),
      ...(options.enforcePressure ? { enforcePressure: true } : {}),
      allowPressureCompaction: options.allowPressureCompaction ?? !plan.compacted,
      onProgress: progress => deps.onProgress(sessionId, turn.turnId, step.stepId, progress.attemptId, progress),
    });
  };
  let response;
  let revocationRetry = false;
  let compactionsUsed = 0;
  try { response = await generate();
  } catch (error) {
    if (error instanceof AgentError && error.code === 'context-changed') {
      if (revocationRetry) throw error;
      revocationRetry = true;
      // The context assembled earlier in this Step can become stale before dispatch. Rebuild
      // once from current owner authorization; only the rebuilt, rechecked payload may send.
      plan = await buildContext({ store, gateway: deps.gateway, scenario, traceSpan: deps.traceSpan, taskFacts: deps.taskFacts,
        budget, spent: usage, signal }, scenarioInput, { inputs, notifications });
      response = await generate({ allowPressureCompaction: false });
    } else if (error instanceof ContextPressureError) {
      // DeepSeek Harness-style bounded retry: one initial compaction and at most one retry.
      const maxCompactions = 1 + modelContextPressurePolicy.compactionRetries;
      let pressureError = error;
      if (plan.rebuildMaterials.some(material => material.kind === 'student-work' && material.content)) {
        const reduced = await buildContext({ store, gateway: deps.gateway, scenario, traceSpan: deps.traceSpan, taskFacts: deps.taskFacts,
          budget, spent: usage, signal, compactionBasis: error.capacity, reduceMaterialsOnly: true }, scenarioInput,
          { inputs, notifications });
        if (reduced.text.length < plan.text.length || reduced.rebuildText.length < plan.rebuildText.length) {
          plan = reduced;
          try { response = await generate({ smallerThanBytes: error.capacity.bytes }); }
          catch (reducedError) {
            if (reducedError instanceof ContextPressureError) pressureError = reducedError;
            else if (!(reducedError instanceof ContextCapacityError) || reducedError.sent) throw reducedError;
          }
        }
      }
      while (!response) {
        if (compactionsUsed >= maxCompactions) throw new AgentError('context-capacity-gap');
        compactionsUsed += 1;
        plan = await buildContext({ store, gateway: deps.gateway, scenario, traceSpan: deps.traceSpan, taskFacts: deps.taskFacts,
          budget, spent: usage, signal, compactionBasis: pressureError.capacity }, scenarioInput, { inputs, notifications });
        if (!plan.compacted) {
          // No safe closed interval or summary failed: retain the original context. It may still
          // dispatch when the original payload is physically admissible.
          response = await generate({ allowPressureCompaction: false });
          break;
        }
        const retryPermitted = compactionsUsed < maxCompactions;
        try {
          response = await generate({ allowPressureCompaction: retryPermitted, enforcePressure: !retryPermitted,
            smallerThanBytes: pressureError.capacity.bytes });
          break;
        } catch (candidateError) {
          if (candidateError instanceof ContextPressureError) { pressureError = candidateError; continue; }
          if (!retryPermitted && candidateError instanceof ContextCapacityError)
            throw new AgentError('context-capacity-gap');
          if (!plan.compacted || !(candidateError instanceof ContextCapacityError) || candidateError.sent) throw candidateError;
          plan = await buildContext({ store, gateway: deps.gateway, scenario, traceSpan: deps.traceSpan, taskFacts: deps.taskFacts,
            budget, spent: usage, signal }, scenarioInput, { inputs, notifications });
          response = await generate({ allowPressureCompaction: false });
          break;
        }
      }
    } else {
      if (!(error instanceof AgentError) || !['context-capacity-exceeded', 'context-capacity-preflight'].includes(error.code)) throw error;
      const rejectedCandidate = plan.compacted && error.code === 'context-capacity-preflight';
      if (plan.compacted && !rejectedCandidate) throw error;
      // One bounded retry, only after a real synchronous reduction. The provider never repeats the same payload.
      plan = await buildContext({ store, gateway: deps.gateway, scenario, traceSpan: deps.traceSpan, taskFacts: deps.taskFacts,
        budget, spent: usage, signal,
        ...(!rejectedCandidate && error instanceof ContextCapacityError && error.capacity ? { compactionBasis: error.capacity } : {}),
      }, scenarioInput, { inputs, notifications });
      if (!rejectedCandidate && !plan.compacted) {
        await store.recordStepContext(step.stepId, {
          ruleVersions: plan.ruleVersions as never[], materials: plan.materials.map(materialMetadata) as never[],
          systemDigest: canonicalDigest(plan.system), historyDigest: historyDigest(plan.history),
          segmentEpoch: plan.segmentEpoch, failure: 'context-capacity-exceeded',
        } as Facts).catch(() => {});
        throw error;
      }
      response = await generate({ ...(!rejectedCandidate && error instanceof ContextCapacityError ? { smallerThanBytes: error.bytes } : {}),
        allowPressureCompaction: !plan.compacted });
    }
  }
  const dispatchedMaterials = response.rebuilt ? plan.rebuildMaterials : plan.materials;
  const plannedTools = plan.toolDefinitions.length ? [...plan.tools, createCitationTool(dispatchedMaterials)] : [];
  const readbackScope = stepReadbackScope(plannedTools.map(tool => tool.definition), plan.ruleVersions);
  const registry = createToolRegistry(plannedTools);
  const historySources = materialsAsHistorySources(dispatchedMaterials);
  const responseSources = [...new Map([...plan.history.flatMap(entry => entry.sources ?? []), ...historySources]
    .map(source => [canonicalDigest(source), source])).values()];
  const normalized = normalizeInlineCitations(response.text, dispatchedMaterials);
  const text = normalized.text;
  const intents = response.toolIntents;
  if (intents.length > MAX_TOOLS_PER_RESPONSE) {
    await store.saveResponse(step.stepId, response.attemptId, { text, toolIntents: [], resultRef: response.responseRef, ...(response.contextUsage ? { contextUsage: response.contextUsage } : {}) }, []);
    throw new AgentError('protocol-error'); // whole response rejected; zero dispatch
  }
  const toolCalls: { toolCallId: string; nativeCallId: string; name: string; input: Facts; executionMode: 'foreground' | 'background' }[] = [];
  for (const intent of intents) {
    const tool = registry.get(intent.name);
    const args = intent.arguments as Facts;
    const mode = (args.executionMode as string) === 'background' ? 'background' : 'foreground';
    const input = { ...args }; delete (input as Facts).executionMode;
    toolCalls.push({ toolCallId: operationId('agent-tool:' + response.attemptId + ':' + intent.callId),
      nativeCallId: intent.callId, name: intent.name, input, executionMode: mode });
  }
  if (budget.maxToolCalls !== undefined && counts.toolCalls + toolCalls.length > budget.maxToolCalls) {
    await store.saveResponse(step.stepId, response.attemptId, { text, toolIntents: asJson(intents) as never, resultRef: response.responseRef, ...(response.contextUsage ? { contextUsage: response.contextUsage } : {}) }, toolCalls);
    for (const call of toolCalls) await store.saveToolResult(call.toolCallId, { kind: 'not_started', reason: 'budget_exhausted' }, null);
    await store.completeStep(step.stepId);
    throw new AgentError('tool-budget-exhausted');
  }
  await store.saveResponse(step.stepId, response.attemptId, { text, toolIntents: asJson(intents) as never, resultRef: response.responseRef, ...(response.contextUsage ? { contextUsage: response.contextUsage } : {}) }, toolCalls);
  if (normalized.citations.length) await store.appendEvent(sessionId, 'inline-citations', {
    turnId: turn.turnId, stepId: step.stepId, attemptId: response.attemptId, citations: normalized.citations });
  const state = await store.sessionState(sessionId);
  const emptyFinal = toolCalls.length === 0 && !text.trim();
  const history = appendHistory(conversationHistory(state), [
    ...inputs.map(i => ({ id: i.inputId, version: i.version, role: 'user' as const, text: i.input.text, turnId: turn.turnId })),
    ...(!emptyFinal ? [{ id: response.attemptId, version: 1, role: 'assistant' as const, text, turnId: turn.turnId,
      ...(response.responseRef ? { resultRef: response.responseRef } : {}),
      ...(responseSources.length ? { sources: responseSources } : {}) }] : []),
  ]);
  await store.setSessionState(sessionId, {
    ...state,
    ...(emptyFinal ? { segmentEpoch: (typeof state.segmentEpoch === 'number' ? state.segmentEpoch : 0) + 1 } : {}),
    history: asJson(history) as Facts,
  }, turn.turnId);
  if (emptyFinal) {
    await store.completeStep(step.stepId);
    throw new AgentError('empty-visible-output');
  }

  const savedCalls = await store.toolCallsOf(step.stepId);
  if (savedCalls.length) {
    await executeTools({ calls: savedCalls, registry, store, signal, budget, traceSpan: deps.traceSpan,
      isActive: () => deps.isActive(turn.turnId),
      ...(deps.onLateAcceptance ? { onLateAcceptance: () => deps.onLateAcceptance!(turn.turnId) } : {}),
      ...(deps.onCallTimeout ? { onCallTimeout: (call: AgentToolCall, reference: ToolEffectReference) => deps.onCallTimeout!(turn.turnId, call, reference) } : {}),
      contextFor: call => toolContext(deps, session.identity, turn, step, call, response.segmentId, plan.inputIds, originInputId, visibleAnswerInputIds) })
      .then(outcome => { if (outcome === 'stopped') throw new AgentError('cancelled'); });
    const results = await store.toolCallsOf(step.stepId);
    const feedback: ModelToolResult[] = results.map(call => ({ callId: call.nativeCallId, ...toolFeedback(call.result, call.name) }));
    const settled = await model.settleTools(session.identity, response.segmentId, response.segmentSequence, feedback);
    const after = await store.sessionState(sessionId);
    const toolHistory = results.map(call => {
      const toolSources = materialsAsHistorySources(toolMaterial(call));
      const feedback = toolFeedback(call.result, call.name);
      return { id: call.toolCallId, version: 1, role: 'user' as const, turnId: turn.turnId, stepId: step.stepId,
        kind: 'tool-result' as const,
        attemptId: response.attemptId,
        nativeCallId: call.nativeCallId,
        toolName: call.name,
        toolOutcome: feedback.outcome,
        readback: toolSources.some(source => hasFixedReadback(source.source, readbackScope, source.range)),
        // Exactly the text the model saw at the tool boundary; never a second, age-based summary.
        text: feedback.text,
        ...(call.result?.kind === 'completed' && call.result.images?.length ? { images: call.result.images } : {}),
        sources: [...historySources, ...toolSources] };
    });
    await store.setSessionState(sessionId, { ...after, segment: { segmentId: settled.segmentId, sequence: settled.sequence, closed: false },
      history: asJson(appendHistory(conversationHistory(after), toolHistory)) as Facts }, turn.turnId);
  }
  await store.completeStep(step.stepId);
  return savedCalls.length > 0;
}
function materialMetadata(material: ContextMaterial) {
  const { content, ...rest } = material;
  return { ...rest, contentBytes: Buffer.byteLength(content ?? '', 'utf8'),
    contentDigest: content === null ? null : canonicalDigest(content) };
}
/**
 * Some models render the internal citation tool as an XML-like marker in prose. Keep only
 * markers that name a material actually sent in this Step, retain their claim and material
 * identity as structured evidence, and remove every marker from the visible conversation.
 */
function normalizeInlineCitations(text: string, materials: readonly ContextMaterial[],
  ): { text: string; citations: { claim: string; materialId: string }[] } {
  const allowed = new Set(materials.filter(material => material.citationAllowed
    && material.readState === 'included').map(material => material.materialId));
  const citations: { claim: string; materialId: string }[] = [];
  const seen = new Set<string>();
  const attributes = (value: string) => Object.fromEntries([...value.matchAll(/([a-zA-Z][a-zA-Z0-9_-]*)="([^"]*)"/g)]
    .map(match => [match[1]!, match[2]!.replaceAll('&quot;', '"').replaceAll('&amp;', '&')
      .replaceAll('&lt;', '<').replaceAll('&gt;', '>')]));
  const clean = text.replace(/<cite_source\b([^>]*)>/gi, (_match, raw: string) => {
    const value = attributes(raw), materialId = value.materialId, claim = value.claim?.trim();
    if (!materialId || !claim || !allowed.has(materialId) || citations.length >= MAX_TOOLS_PER_RESPONSE) return '';
    const key = JSON.stringify({ claim, materialId });
    if (seen.has(key)) return '';
    seen.add(key);
    citations.push({ claim, materialId });
    return '';
  }).split('</cite_source>').join('').replace(/[ \t]+\n/g, '\n').replace(/(?:\n\s*){3,}/g, '\n\n').trim();
  return { text: clean, citations };
}
function materialsAsHistorySources(materials: readonly ContextMaterial[]) {
  const sources = new Map<string, NonNullable<HistoryEntry['sources']>[number]>();
  for (const material of materials) if (material.readState === 'included' || material.readState === 'reference-only') {
    const receipt = { sourceId: material.sourceId, label: material.label, source: material.source,
      ...(material.readState === 'included' && material.content !== null ? { inlineDigest: material.digest } : {}),
      ...(material.range ? { range: material.range } : {}) };
    sources.set(canonicalDigest(receipt), receipt);
  }
  return [...sources.values()];
}
function toolContext(deps: LoopDependencies, identity: ScenarioInput['identity'], turn: AgentTurn, step: AgentStep, call: AgentToolCall,
  segmentId: string, inputIds: string[], originInputId: string | null, visibleAnswerInputIds: readonly string[]): ToolContext {
  const deadline = (step.snapshot.budgetBasis as { deadline?: string } | undefined)?.deadline;
  return { identity, sessionId: turn.sessionId, turnId: turn.turnId, stepId: step.stepId, toolCallId: call.toolCallId, segmentId,
    ...(deadline ? { deadline: String(deadline) } : {}),
    signal: deps.signalFor(turn.turnId),
    async assertActive() {
      if (deps.signalFor(turn.turnId).aborted || !await deps.isActive(turn.turnId)) throw new AgentError('cancelled');
    },
    inputIds, originInputId, visibleAnswerInputIds, ask: input => deps.ask(turn.turnId, step.stepId, call.toolCallId, input) };
}
export type { AgentTool };
