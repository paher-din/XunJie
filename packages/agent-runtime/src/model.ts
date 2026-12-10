import { traced, type TraceSpan } from './tracing.js';
import { StorageError } from '@xunjie/storage';
import { ZodError } from 'zod';
import { setTimeout as sleep } from 'node:timers/promises';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { modelAllowsImages, modelLearningInputSchema, modelSegmentInputSchema, settleModelToolsSchema, MODEL_MESSAGE_IMAGE_LIMIT,
  type ModelAttempt, type ModelSessionAuthority, type ModelToolResult } from '@xunjie/contracts/model-connections';
import type { LearningModelPort } from '@xunjie/model-gateway/service';
import type { AgentStore } from './store.js';
import type { GenerateInput, GeneratedResponse, ModelPort, Json } from './ports.js';
import { portableHistory, toolFeedback } from './history.js';
import { AgentError, ContextCapacityError, ContextPressureError, ModelAdmissionError } from './errors.js';
import { measureAttemptCapacity } from './capacity.js';
import { resolveMessageImages } from './message-images.js';

async function delay(ms: number, signal: AbortSignal) {
  try { await sleep(ms, undefined, { signal }); }
  catch (error) { if (signal.aborted) throw new AgentError('cancelled'); throw error; }
}
/** Stop waiting on an in-flight Gateway RPC as soon as the Turn signal aborts. */
export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void promise.catch(() => {}); return Promise.reject(new AgentError('cancelled')); }
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => { onAbort = () => reject(new AgentError('cancelled')); signal.addEventListener('abort', onAbort, { once: true }); });
  void promise.catch(() => {});
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', onAbort));
}
export interface ModelAdapterOptions { traceSpan?: TraceSpan | undefined; maxAttempts?: number | undefined; retryBackoffMs?: readonly number[] | undefined; pollMs?: number | undefined; }
const capacityWaits = new Set(['learning-session-concurrency', 'learning-principal-concurrency', 'learning-fee-source-concurrency',
  'learning-physical-capacity', 'learning-fair-queue']);

/** The same queued attempt owns its place and permit until dispatch or cancellation. */
export async function dispatchWhenAvailable(gateway: LearningModelPort, identity: GenerateInput['identity'], attemptId: string,
  authority: ModelSessionAuthority, signal: AbortSignal, deadline: number, verify: () => Promise<void> | void) {
  let waitMs = 250;
  for (;;) {
    if (signal.aborted) throw new AgentError('cancelled');
    try {
      await verify();
      if (signal.aborted) throw new AgentError('cancelled');
      if (Date.now() >= deadline) throw new ModelAdmissionError('learning-admission-timeout');
    } catch (error) {
      if (!(error instanceof AgentError && error.code === 'cancelled')) await gateway.checks.cancel(identity, attemptId);
      throw error;
    }
    const fact = await raceAbort(gateway.checks.dispatch(identity, attemptId, authority), signal);
    if (fact.state !== 'accepted') return fact;
    if (!capacityWaits.has(fact.reason)) {
      if (fact.reason === 'learning-fee-budget' || fact.reason === 'learning-request-exceeds-budget') {
        await gateway.checks.cancel(identity, attemptId);
        throw new ModelAdmissionError(fact.reason);
      }
      return fact;
    }
    await delay(Math.max(0, Math.min(waitMs, deadline - Date.now())), signal);
    waitMs = Math.min(1000, waitMs * 2);
  }
}
const retryable = (code: string) => ['unavailable', 'rate-limited', 'timeout', 'model-transport', 'dispatch-unconfirmed', 'upstream-http'].includes(code);

/** A host serving one identity passes one port; a host serving many resolves per session (dependencies). */
export type ModelGatewaySource = LearningModelPort | ((identity: GenerateInput['identity'], sessionId: string) =>
  LearningModelPort | Promise<LearningModelPort>);
export const resolveGateway = async (source: ModelGatewaySource, identity: GenerateInput['identity'], sessionId: string): Promise<LearningModelPort> =>
  typeof source === 'function' ? source(identity, sessionId) : source;

/** One logical generate over the existing Gateway: segment boundary, Attempts, native pairing. No second loop. */
export function createModelAdapter(source: ModelGatewaySource, store: AgentStore, options: ModelAdapterOptions = {}): ModelPort {
  const maxAttempts = options.maxAttempts ?? 3;
  const backoff = options.retryBackoffMs ?? [1000, 2000];
  const pollMs = options.pollMs ?? 50;
  const segmentPorts = new Map<string, LearningModelPort>();
  const attemptPorts = new Map<string, LearningModelPort>();
  const single = (): LearningModelPort | undefined => typeof source === 'function' ? undefined : source;

  /** Settle a recovered native batch exactly once from persisted closed facts before reusing/abandoning it. */
  type Segment = NonNullable<Awaited<ReturnType<LearningModelPort['segments']['read']>>>;
  async function settleRecovered(gateway: LearningModelPort, input: GenerateInput,
    actual: Pick<Segment, 'segmentId' | 'sequence' | 'pendingTools'>): Promise<Segment> {
    const pending = (actual.pendingTools ?? []).map(item => item.callId);
    if (!pending.length) return actual as Segment;
    const results = await store.toolResultsByNative(input.sessionId, pending);
    const feedback = pending.map(callId => {
      const result = results.get(callId) ?? null;
      if (!result) return { callId, outcome: 'error' as const, text: '宿主重启，副作用结果未知', images: [] };
      return { callId, ...toolFeedback(result) };
    });
    return await gateway.segments.settle(input.identity, actual.segmentId, settleModelToolsSchema.parse({
      requestId: operationId('agent-settle-recovered:' + actual.segmentId + ':' + actual.sequence),
      expectedSequence: actual.sequence, results: feedback }));
  }
  async function ensureSegment(input: GenerateInput, prefixDigest: string, gateway: LearningModelPort, round = 0): Promise<{
    segment: Awaited<ReturnType<LearningModelPort['segments']['create']>>; fresh: boolean }> {
    const runtime = await store.turnRuntime(input.turnId);
    if (!runtime) throw new AgentError('turn-runtime-missing');
    const state = await store.sessionState(input.sessionId);
    const saved = state.segment as { segmentId: string; sequence: number; closed?: boolean } | undefined;
    let actual: Segment | undefined = saved ? await gateway.segments.read(input.identity, saved.segmentId) : undefined;
    // A recovered segment may still owe one settlement per original native call, even when the new Turn
    // starts at a different prefix boundary. Settle before either reusing or closing it.
    if (actual && !actual.closed && actual.pendingTools?.length) actual = await settleRecovered(gateway, input, actual);
    if (actual && !actual.closed && state.prefixDigest === prefixDigest) {
      // Backfill identity used by material deduplication when reopening a segment
      // created before these fields existed. The matching prefix proves the basis.
      if (state.segmentSystemDigest !== canonicalDigest(input.system)
        || state.segmentToolsDigest !== canonicalDigest(input.tools)
        || state.segmentConnectionId !== runtime?.model.connection.connectionId
        || state.segmentConnectionVersion !== runtime?.model.connection.version
        || (state.segmentHistoryScope ?? null) !== (input.historyScope ?? null)
        || state.segmentEpoch !== input.segmentEpoch) {
        await store.setSessionState(input.sessionId, { ...state,
          segmentSystemDigest: canonicalDigest(input.system), segmentToolsDigest: canonicalDigest(input.tools),
          segmentConnectionId: runtime.model.connection.connectionId,
          segmentConnectionVersion: runtime.model.connection.version, segmentHistoryScope: input.historyScope ?? null,
          segmentEpoch: input.segmentEpoch }, input.turnId);
      }
      return { segment: actual, fresh: false };
    }
    // A pressure preflight can close a segment created by this same Step.
    // Include the predecessor so a replacement has its own creation receipt.
    const requestId = operationId('agent-segment:' + input.stepId + ':' + round + ':'
      + canonicalDigest({ prefixDigest, previousSegmentId: actual?.segmentId ?? null }));
    if (actual && !actual.closed) {
      await gateway.segments.close(input.identity, actual.segmentId, { requestId: operationId('agent-segment-close:' + requestId), expectedSequence: actual.sequence });
    }
    const segment = await gateway.segments.create(input.identity, modelSegmentInputSchema.parse({
      requestId, segmentId: operationId('agent-model-segment:' + requestId), sessionId: input.sessionId,
      source: { selected: true, selectionVersion: runtime.model.selectionVersion, pinId: runtime.model.pinId }, purpose: 'learning',
      prefix: { system: input.system, tools: input.tools }, portable: portableHistory(input.history),
      ...(actual ? { previousSegmentId: actual.segmentId } : {}),
    }));
    const current = await store.sessionState(input.sessionId);
    await store.setSessionState(input.sessionId, { ...current,
      segment: { segmentId: segment.segmentId, sequence: segment.sequence, closed: false },
      nativeHistorySources: [],
      prefixDigest, segmentSystemDigest: canonicalDigest(input.system), segmentToolsDigest: canonicalDigest(input.tools),
      segmentConnectionId: runtime.model.connection.connectionId, segmentHistoryScope: input.historyScope ?? null,
      segmentConnectionVersion: runtime.model.connection.version, segmentEpoch: input.segmentEpoch }, input.turnId);
    return { segment, fresh: true };
  }

  async function generate(input: GenerateInput): Promise<GeneratedResponse> {
    const gateway = await resolveGateway(source, input.identity, input.sessionId);
    // Images already authorized in visible history stay attached when a retry/segment boundary replaces the native payload.
    const seenImages = new Set<string>();
    const historyImages = input.history.flatMap(entry => entry.images ?? []);
    const images = [...input.images, ...historyImages].filter(image => {
      const key = image.imageId + ':' + image.version;
      if (seenImages.has(key)) return false; seenImages.add(key); return true;
    });
    const runtime = await store.turnRuntime(input.turnId);
    if (!runtime) throw new AgentError('turn-runtime-missing');
    const connection = runtime.model.connection;
    if (!connection.enabled || !connection.hasCredential || connection.adapterState !== 'ready')
      throw new AgentError('model-unavailable');
    if (!connection.maxOutputTokens) throw new AgentError('max-output-missing');
    const prefixDigest = canonicalDigest({ system: input.system, tools: input.tools,
      route: connection.routeId, version: connection.version, segmentEpoch: input.segmentEpoch,
      ...(input.historyScope ? { historyScope: input.historyScope } : {}) });
    const prepareSegment = (round: number) => ensureSegment(input, prefixDigest, gateway, round).catch((error: unknown) => {
      if (error instanceof AgentError) throw error;
      console.warn(JSON.stringify({ kind: 'agent-model-segment-prepare-failed',
        sessionId: input.sessionId, turnId: input.turnId, stepId: input.stepId,
        reason: error instanceof StorageError ? error.code : error instanceof ZodError ? 'invalid-segment-input' : 'unexpected',
        toolCount: input.tools.length, toolBytes: Buffer.byteLength(JSON.stringify(input.tools)),
      }));
      throw new AgentError('model-segment-prepare-failed');
    });
    let ensured = await prepareSegment(0);
    let segment = ensured.segment;
    segmentPorts.set(segment.segmentId, gateway);

    let lastError = 'model-failed';
    for (let attemptNo = 1; attemptNo <= maxAttempts; attemptNo++) {
      if (input.signal.aborted) throw new AgentError('cancelled');
      // Re-read the live ledger before every real dispatch; earlier Attempts may already have consumed it.
      const live = await store.budgetOf(input.turnId);
      const remainingInput = live.budget.maxInputTokens === undefined
        ? Number.MAX_SAFE_INTEGER : live.budget.maxInputTokens - live.usage.inputTokens;
      if (remainingInput < 1) throw new AgentError('input-budget-exhausted');
      const estimate = Math.ceil(Buffer.byteLength(JSON.stringify({ system: input.system, tools: input.tools,
        history: input.history, text: input.text, images: input.images }), 'utf8') / 3) + 4096;
      const attemptInputReserve = Math.max(1, Math.min(estimate, remainingInput));
      const remainingOutput = live.budget.maxOutputTokens === undefined
        ? Number.MAX_SAFE_INTEGER : live.budget.maxOutputTokens - live.usage.outputTokens;
      const attemptMaxOutput = Math.min(connection.maxOutputTokens, remainingOutput);
      if (attemptMaxOutput < 1) throw new AgentError('output-budget-exhausted');
      // A failed publish may close the old segment; every retry starts from a fresh legal boundary.
      // The first attempt already resolved the segment before entering this loop; re-resolving it
      // would lose the `fresh` flag that decides whether fixed material must be inlined again.
      if (attemptNo > 1) {
        ensured = await prepareSegment(attemptNo);
        segment = ensured.segment;
        segmentPorts.set(segment.segmentId, gateway);
      }
      const rebuilt = ensured.fresh || segment.sequence === 0;
      const allImages = input.messageImages
        ? await resolveMessageImages(input.identity, input.messageImages, segment.segmentId, modelAllowsImages(segment.connection), gateway, images, rebuilt)
        : images;
      const attemptNoActual = (await store.attemptsOf(input.stepId)).length + 1;
      const attemptId = operationId('agent-attempt:' + input.stepId + ':' + attemptNoActual);
      attemptPorts.set(attemptId, gateway);
      await store.saveAttempt(input.stepId, { attemptId, attemptNo: attemptNoActual, requestRef: null,
        reserved: { inputTokens: attemptInputReserve, outputTokens: attemptMaxOutput } });
      const permit = { sessionId: input.sessionId, runId: input.turnId, stepId: input.stepId, operationId: attemptId, generation: 1 };
      const turnDeadline = live.budget.deadline ? Date.parse(live.budget.deadline) : Number.POSITIVE_INFINITY;
      const timeoutMs = live.budget.maxCallMs ?? (Number.isFinite(turnDeadline) ? Math.max(250, turnDeadline - Date.now()) : undefined);
      const admissionDeadline = timeoutMs === undefined ? Number.POSITIVE_INFINITY : Date.now() + timeoutMs;
      const text = rebuilt ? input.rebuildText ?? input.text : input.text;
      const historySources = rebuilt ? input.rebuildHistorySources ?? input.historySources : input.historySources;
      let fact: ModelAttempt;
      let measured: Awaited<ReturnType<typeof measureAttemptCapacity>> | undefined;
      try {
        fact = await traced(options.traceSpan, 'xunjie.attempt', { 'xunjie.attempt.id': attemptId,
          'xunjie.generation.purpose': 'main', 'xunjie.segment.mode': rebuilt ? 'rebuilt' : 'continued' }, async () => {
          let fact = await raceAbort(gateway.checks.receive(input.identity, modelLearningInputSchema.parse({
            attemptId, purpose: 'learning', segmentId: segment.segmentId, expectedSequence: segment.sequence,
            input: { text,
              images: allImages, toolResults: input.toolResults, observations: [] },
            limits: { maxOutputTokens: attemptMaxOutput, ...(timeoutMs === undefined ? {} : { timeoutMs }) }, authority: { formatVersion: 1, permit },
          })), input.signal);
          if (fact.state === 'accepted') {
            const capacity = await raceAbort(measureAttemptCapacity(gateway, { ...input, text, images: allImages }, connection, attemptId,
              attemptMaxOutput, remainingInput), input.signal);
            measured = capacity;
            const notSmaller = input.smallerThanBytes !== undefined && capacity.bytes >= input.smallerThanBytes;
            const pressureRejection = capacity.pressureState === 'compact' && (input.allowPressureCompaction || input.enforcePressure);
            await traced(options.traceSpan, 'xunjie.capacity', { 'xunjie.attempt.id': attemptId, 'xunjie.generation.purpose': 'main',
              'xunjie.segment.mode': rebuilt ? 'rebuilt' : 'continued', 'xunjie.capacity.bytes': capacity.bytes,
              'xunjie.capacity.decision': pressureRejection ? 'context-pressure' : notSmaller ? 'request-not-smaller' : capacity.reason },
              () => store.recordRequestCapacity(input.stepId, attemptId, capacity, fact.requestRef, rebuilt));
            // Pressure is a planning signal and is handled before hard admission: the budget may
            // still be physically dispatchable but must first use its bounded compaction retries.
            if (capacity.pressureState === 'compact' && input.allowPressureCompaction) {
              await gateway.checks.cancel(input.identity, attemptId);
              await store.finishAttempt(input.stepId, attemptId, { state: 'failed',
                usage: { state: 'final', inputTokens: 0, outputTokens: 0 },
                responseRef: null, error: 'context-pressure' });
              throw new ContextPressureError(capacity);
            }
            if (!capacity.dispatchable || notSmaller || (capacity.pressureState === 'compact' && input.enforcePressure)) {
              const reason = notSmaller ? 'request-not-smaller' : capacity.pressureState === 'compact' && input.enforcePressure
                ? 'context-pressure' : capacity.reason;
              await gateway.checks.cancel(input.identity, attemptId);
              await store.finishAttempt(input.stepId, attemptId, { state: 'failed',
                usage: { state: 'final', inputTokens: 0, outputTokens: 0 },
                responseRef: null, error: reason });
              throw new ContextCapacityError(capacity.bytes, false, reason, capacity);
            }
            await input.verifyContext?.({ rebuilt });
            await input.adoptContext?.();
            // Persist the source bindings before dispatch, including requests whose reply is lost.
            if (historySources?.length || input.factsDigest) {
              const state = await store.sessionState(input.sessionId);
              const prior = (state.nativeHistorySources ?? []) as unknown as NonNullable<GenerateInput['historySources']>;
              const sources = [...new Map([...prior, ...(historySources ?? [])]
                .map(source => [canonicalDigest(source), source])).values()];
              await store.setSessionState(input.sessionId, { ...state,
                nativeHistorySources: JSON.parse(JSON.stringify(sources)),
                ...(input.factsDigest ? { nativeFactsDigest: input.factsDigest } : {}) }, input.turnId);
            }
            // Recheck after the durable source binding and immediately before the
            // irreversible gateway dispatch. The earlier check covers assembly,
            // while this check closes the intervening persistence window.
            fact = await dispatchWhenAvailable(gateway, input.identity, attemptId, { formatVersion: 1, permit }, input.signal,
              admissionDeadline, () => input.verifyContext?.({ rebuilt }));
          }
          const deadline = admissionDeadline;
          let progressRevision = 0;
          const syncProgress = async () => {
            if (!input.onProgress) return;
            const progress = await raceAbort(gateway.checks.progress(input.identity, attemptId), input.signal);
            if (progress && progress.revision > progressRevision) {
              await input.onProgress({
                attemptId,
                text: progress.text,
                revision: progress.revision,
                ...(progress.thinking ? { thinking: progress.thinking } : {}),
                ...(progress.tools ? { tools: progress.tools as unknown as Json[] } : {}),
              });
              progressRevision = progress.revision;
            }
          };
          while (!fact.physicalRequestEnded && fact.state !== 'accepted' && fact.state !== 'unknown' && Date.now() < deadline) {
            // 取消统一由下方 catch 处理，避免轮询起点观察到 abort 后又重复取消上游。
            if (input.signal.aborted) throw new AgentError('cancelled');
            await syncProgress();
            await delay(pollMs, input.signal);
            fact = await raceAbort(gateway.checks.read(input.identity, attemptId), input.signal);
          }
          if (fact.physicalRequestEnded && !input.signal.aborted) {
            await syncProgress().catch(error => {
              if (error instanceof AgentError && error.code === 'cancelled') throw error;
            });
          }
          return fact;
        });
      } catch (error) {
        if (error instanceof AgentError && (error.code === 'context-capacity-preflight' || error.code === 'context-pressure')) throw error;
        if (error instanceof ModelAdmissionError) {
          await store.finishAttempt(input.stepId, attemptId, { state: 'failed',
            usage: { state: 'final', inputTokens: 0, outputTokens: 0 }, responseRef: null, error: error.code });
          throw error;
        }
        if (error instanceof AgentError && error.code === 'context-changed') {
          await gateway.checks.cancel(input.identity, attemptId);
          await store.finishAttempt(input.stepId, attemptId, { state: 'failed',
            usage: { state: 'final', inputTokens: 0, outputTokens: 0 }, responseRef: null, error: error.code });
          throw error;
        }
        if (input.signal.aborted || error instanceof AgentError && error.code === 'cancelled') {
          // Stop/deadline may land during receive, dispatch or a poll delay; cancel the real upstream exactly
          // through the same idempotent path, then settle the Attempt as interrupted.
          await gateway.checks.cancel(input.identity, attemptId).catch(() => {});
          await store.finishAttempt(input.stepId, attemptId, { state: 'interrupted', usage: { state: 'unknown' }, responseRef: null, error: 'cancelled' }).catch(() => {});
          throw new AgentError('cancelled');
        }
        await store.finishAttempt(input.stepId, attemptId, { state: 'failed', usage: { state: 'unknown' }, responseRef: null,
          error: error instanceof AgentError || error instanceof StorageError ? error.code : 'model-transport' });
        lastError = error instanceof StorageError ? error.code : error instanceof AgentError ? error.code : 'model-transport';
        if (attemptNo < maxAttempts && retryable(lastError)) { await delay(backoff[attemptNo - 1] ?? 2000, input.signal); continue; }
        throw new AgentError(lastError);
      }
      if (fact.state === 'unknown' || !fact.physicalRequestEnded) {
        await store.finishAttempt(input.stepId, attemptId, { state: 'failed', usage: fact.usage, responseRef: fact.resultRef, error: 'result-unknown' });
        throw new AgentError('result-unknown');
      }
      if (fact.state === 'completed') {
        await store.finishAttempt(input.stepId, attemptId, { state: 'completed', usage: fact.usage, responseRef: fact.resultRef, error: null });
        const current = await gateway.segments.read(input.identity, segment.segmentId);
        await store.setSessionState(input.sessionId, { ...(await store.sessionState(input.sessionId)), segment: { segmentId: current.segmentId, sequence: current.sequence, closed: current.closed } }, input.turnId);
        return { attemptId, requestRef: fact.requestRef, responseRef: fact.resultRef, text: fact.text,
          toolIntents: fact.toolIntents ?? [], usage: fact.usage, segmentId: segment.segmentId, segmentSequence: current.sequence, rebuilt,
          ...(connection.connectionId && fact.usage.inputTokens !== undefined ? { contextUsage: {
            model: { connectionId: connection.connectionId, version: connection.version }, tokens: fact.usage.inputTokens,
            lowerBound: fact.usage.state !== 'final',
          } } : {}) };
      }
      await store.finishAttempt(input.stepId, attemptId, { state: 'failed', usage: fact.usage, responseRef: fact.resultRef, error: fact.reason || fact.state });
      lastError = fact.reason || fact.state;
      if (lastError === 'context-capacity-exceeded') throw new ContextCapacityError(measured?.bytes ?? 0, true, lastError, measured);
      if (attemptNo < maxAttempts && retryable(lastError)) { await delay(backoff[attemptNo - 1] ?? 2000, input.signal); continue; }
      throw new AgentError('model-failed');
    }
    throw new AgentError(lastError);
  }
  function portFor(identity: GenerateInput['identity'], key: string, cache: Map<string, LearningModelPort>): LearningModelPort {
    const found = cache.get(key);
    if (found) { cache.delete(key); return found; }
    const one = single();
    if (!one) throw new AgentError('model-not-selected');
    return one;
  }
  async function settleTools(identity: GenerateInput['identity'], segmentId: string, expectedSequence: number, results: readonly ModelToolResult[]) {
    const gateway = portFor(identity, segmentId, segmentPorts);
    const segment = await gateway.segments.settle(identity, segmentId, settleModelToolsSchema.parse({
      requestId: operationId('agent-settle:' + segmentId + ':' + expectedSequence), expectedSequence, results }));
    return { segmentId: segment.segmentId, sequence: segment.sequence };
  }
  async function cancel(identity: GenerateInput['identity'], attemptId: string) {
    const gateway = portFor(identity, attemptId, attemptPorts);
    try { await gateway.checks.cancel(identity, attemptId); }
    catch (error) { if (!(error instanceof StorageError) || error.code !== 'missing') throw error; }
  }
  return { generate, settleTools, cancel };
}
