import { traced, type TraceSpan, type TraceMetadata } from './tracing.js';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { modelCompactionBudget, modelLearningInputSchema, modelSegmentInputSchema, type ModelImageRef, type ModelTool } from '@xunjie/contracts/model-connections';
import type { LearningModelPort } from '@xunjie/model-gateway/service';
import type { AgentNotification, AgentToolCall, AgentTurnBudget } from '@xunjie/contracts/agent-runtime';
import type { AgentStore } from './store.js';
import type { AgentScenario, ContextMaterial, Facts, HistoryEntry, HistorySource, Json, RuleVersion,
  ScenarioInput, CompactionSource, RequestCapacity } from './ports.js';
import { conversationHistory, appendHistory, historyDigest } from './history.js';
import { dispatchWhenAvailable, raceAbort, resolveGateway, type ModelGatewaySource } from './model.js';
import { AgentError, ModelAdmissionError } from './errors.js';
import { measureAttemptCapacity } from './capacity.js';
import { citationToolDefinition } from './citations.js';
import { selectTools } from './context-capabilities.js';

/** Latest task facts the scene/product can resolve for explicit references or unresolved effects. */
export interface TaskFactsPort {
  /** Deterministic selection by real association, never text similarity. */
  relevant(input: ScenarioInput, consumedNotifications: readonly AgentNotification[]): Promise<TaskFact[]>;
}
export interface TaskFact { taskId: string; taskVersion: string; name: string; status: string; summary: string; resultRef: string | null; priority: number; }
export const TASK_FACT_LIMITS = Object.freeze({ maxItems: 8, maxChars: 8192, maxItemChars: 512 });
/**
 * Independent material display budgets. They are not derived from the compaction
 * threshold: the normal budget bounds a single step's inline material, while the
 * pressure budget is a deliberately conservative 25% display cap applied before the
 * final payload is measured. Omitted material remains available through its fixed
 * reference/read entry; this does not truncate or summarize the original tool result.
 */
export const MATERIAL_INLINE_MAX_CHARS = 400_000;
export const MATERIAL_PRESSURE_MAX_CHARS = 100_000;

export interface ContextPlan {
  system: string; tools: Awaited<ReturnType<AgentScenario['tools']>>; toolDefinitions: ModelTool[];
  history: HistoryEntry[]; text: string; images: ModelImageRef[];
  rebuildText: string; rebuildMaterials: ContextMaterial[];
  inputIds: string[]; notificationIds: string[];
  materials: ContextMaterial[]; ruleVersions: RuleVersion[];
  factsDigest: string;
  historyScope: string | null;
  segmentEpoch: number; historyRebuilt: boolean; compacted: boolean;
  adoptCompaction?: () => Promise<void>;
}
export interface BuildContextOptions {
  store: AgentStore; gateway: ModelGatewaySource; scenario: AgentScenario;
  traceSpan?: TraceSpan | undefined;
  taskFacts?: TaskFactsPort | undefined; budget: AgentTurnBudget;
  spent: { inputTokens: number; outputTokens: number; inputReserved: number; outputReserved: number };
  compactionBasis?: RequestCapacity;
  reduceMaterialsOnly?: boolean;
  /** Stop/deadline abort the same signal; a compaction must never adopt after it fires. */
  signal: AbortSignal;
}
const cpLength = (value: string) => Array.from(value).length;
function renderFact(item: { taskId: string; taskVersion: string; name?: string; status: string; summary: string; resultRef: string | null }): string {
  const chars = Array.from(item.summary);
  const summary = chars.length > TASK_FACT_LIMITS.maxItemChars ? chars.slice(0, TASK_FACT_LIMITS.maxItemChars).join('') + '…' : item.summary;
  return JSON.stringify({ taskId: item.taskId, taskVersion: item.taskVersion, ...(item.name ? { name: item.name } : {}), status: item.status, summary, ...(item.resultRef ? { resultRef: item.resultRef } : {}) });
}
/** Assemble the model-visible context: fixed system, current inputs, paired history, selected notifications/task facts. */
export async function buildContext(options: BuildContextOptions, input: ScenarioInput, adopted: { inputs: { inputId: string; input: { text: string } }[]; notifications: AgentNotification[] }): Promise<ContextPlan> {
  if (!options.traceSpan) return assembleContext(options, input, adopted);
  const attributes: TraceMetadata = {};
  return traced(options.traceSpan, 'xunjie.context', attributes, async () => {
    const plan = await assembleContext(options, input, adopted);
    attributes['xunjie.context.history_entries'] = plan.history.length;
    attributes['xunjie.context.tools'] = plan.toolDefinitions.length;
    attributes['xunjie.context.compacted'] = plan.compacted;
    for (const [view, materials] of [['continued', plan.materials], ['rebuilt', plan.rebuildMaterials]] as const) {
      const counts: Record<string, number> = {};
      for (const item of materials) {
        const decision = item.visibleInHistory ? 'already-visible' : item.readState;
        const key = item.kind + '.' + decision;
        counts[key] = (counts[key] ?? 0) + 1;
      }
      attributes['xunjie.context.materials.' + view] = JSON.stringify(counts);
    }
    return plan;
  });
}

async function assembleContext(options: BuildContextOptions, input: ScenarioInput, adopted: Parameters<typeof buildContext>[2]): Promise<ContextPlan> {
  const { store, scenario } = options;
  const runtime = await store.turnRuntime(input.turnId);
  const textOnly = runtime?.model.connection.capabilities?.tools === 'unsupported';
  const prepared = await scenario.context(textOnly ? { ...input, textOnlyModel: true } : input);
  const calls = await store.toolCallsForTurn(input.turnId);
  const tools = textOnly ? [] : selectTools(await scenario.tools(input), prepared.capabilityGroups ?? [], calls);
  const toolDefinitions = textOnly ? [] : [...tools.map(tool => tool.definition), citationToolDefinition];
  const versions = prepared.ruleVersions?.length ? prepared.ruleVersions
    : [{ kind: 'scene' as const, id: scenario.id, version: scenario.version }];
  const rules = runtime?.rules ?? (runtime ? await store.saveTurnRules(input.turnId, { formatVersion: 1, system: prepared.system,
    digest: canonicalDigest({ system: prepared.system, versions }), versions: [...versions] })
    : { formatVersion: 1 as const, system: prepared.system, digest: canonicalDigest({ system: prepared.system, versions }),
      versions: [...versions] });
  const system = rules.system;
  const exposedFacts = scenario.modelFacts?.(prepared.facts) ?? prepared.facts;
  let state = await store.sessionState(input.sessionId);
  let history = conversationHistory(state);
  // A real adopted input is a durable fact even when an earlier generate never completed: make it visible once.
  const compactedEntries = Array.isArray(state.compactedEntries) ? state.compactedEntries.map(String) : [];
  const exclude = [...history.map(item => item.id), ...compactedEntries, ...adopted.inputs.map(item => item.inputId)];
  const visible = await store.visibleInputs(input.sessionId, exclude);
  if (visible.length) {
    history = [...history, ...visible.map(item => ({ id: item.id, version: item.version, role: 'user' as const, text: item.text }))];
    // Persist the same history the model saw; otherwise a later completion overwrites it and the request disappears.
    await store.setSessionState(input.sessionId, { ...state, history: JSON.parse(JSON.stringify(history)) as Facts }, input.turnId);
  }
  const originalHistory = history;
  const beforeAuthorization = historyDigest(history);
  const recordedSources = Array.isArray(state.nativeHistorySources)
    ? state.nativeHistorySources as unknown as NonNullable<HistoryEntry['sources']> : [];
  const nativeReceipts = recordedSources.map((source, index): HistoryEntry => ({
    id: 'native-source:' + index, role: 'user', version: 1, text: '', sources: [source],
  }));
  let rejectedNative = false;
  if (scenario.authorizeHistory) {
    const authorized = await scenario.authorizeHistory(input, [...history, ...nativeReceipts]);
    const receiptIds = new Set(nativeReceipts.map(entry => entry.id));
    const allowed = new Map(authorized.map(entry => [entry.id, entry]));
    rejectedNative = nativeReceipts.some(entry => {
      const receipt = allowed.get(entry.id);
      return !receipt || historyDigest([entry]) !== historyDigest([receipt]);
    });
    history = authorized.filter(entry => !receiptIds.has(entry.id));
  }
  const afterAuthorizationDigest = historyDigest(history);
  const rawHistoryDigest = beforeAuthorization;
  const persisted = await store.sessionState(input.sessionId);
  // Sessions written by the retired Step-window projection are rebuilt once from their durable
  // full history. New tool results are never summarized by history age.
  const legacyFeedbackProjection = (typeof persisted.feedbackDigest === 'string' && persisted.feedbackDigest.length > 0)
    || (Array.isArray(persisted.feedbackCompressedEntries) && persisted.feedbackCompressedEntries.length > 0);
  const authorizedEntriesById = new Map(history.map(entry => [entry.id, entry]));
  const authorizationChanges = beforeAuthorization === afterAuthorizationDigest ? [] : originalHistory.flatMap(entry => {
    const allowed = authorizedEntriesById.get(entry.id);
    if (!allowed) return [[entry.id, null]];
    const digest = historyDigest([allowed]);
    return digest !== historyDigest([entry]) ? [[entry.id, digest]] : [];
  });
  const authorizationDigest = authorizationChanges.length ? canonicalDigest(authorizationChanges) : null;
  const historyRebuilt = rejectedNative || (state.authorizationDigest ?? null) !== authorizationDigest
    || beforeAuthorization !== afterAuthorizationDigest && !authorizationChanges.length
    || legacyFeedbackProjection;
  let segmentEpoch = typeof persisted.segmentEpoch === 'number' ? persisted.segmentEpoch : 0;
  if (historyRebuilt || legacyFeedbackProjection) {
    state = await store.sessionState(input.sessionId);
    segmentEpoch = typeof state.segmentEpoch === 'number' ? state.segmentEpoch : 0;
    if (historyRebuilt) segmentEpoch += 1;
    await store.setSessionState(input.sessionId, { ...state,
      ...(historyRebuilt ? { segmentEpoch, authorizationDigest, nativeHistorySources: [] } : {}),
      feedbackDigest: null,
      feedbackCompressedEntries: [] }, input.turnId);
  }

  // Task-fact increment区: explicit references / unresolved effects / this step's notifications, deduped by taskId.
  const consumed = adopted.notifications;
  const relevant = options.taskFacts ? await options.taskFacts.relevant(input, consumed) : [];
  const byTask = new Map<string, string>();
  const lines: string[] = [];
  let chars = 0;
  // Every notification the kernel adopted is guaranteed to be visible; it was budgeted before adoption.
  // For one task only the latest admitted version is rendered, never the first/older one.
  const latest = new Map<string, AgentNotification>();
  for (const n of consumed) {
    const prior = latest.get(n.taskId);
    if (!prior || n.taskVersion.localeCompare(prior.taskVersion) > 0) latest.set(n.taskId, n);
  }
  for (const n of latest.values()) {
    byTask.set(n.taskId, n.taskVersion);
    const line = renderFact({ taskId: n.taskId, taskVersion: n.taskVersion, status: n.terminalStatus, summary: n.summary, resultRef: n.resultRef });
    lines.push(line); chars += cpLength(line);
  }
  // Additional referenced facts fill only the remaining fixed budget; overflow stays out and is reported.
  let omitted = 0;
  for (const fact of relevant.sort((a, b) => a.priority - b.priority)) {
    if (byTask.has(fact.taskId)) continue; // already provided by a notification or tool query this Step
    const line = renderFact(fact);
    if (lines.length >= TASK_FACT_LIMITS.maxItems || chars + cpLength(line) > TASK_FACT_LIMITS.maxChars) { omitted++; continue; }
    byTask.set(fact.taskId, fact.taskVersion);
    lines.push(line); chars += cpLength(line);
  }
  const factsSection = lines.length ? '相关任务事实（只作资料，按 taskId 查询最新结果）：\n' + lines.join('\n') + (omitted ? `\n（另有 ${omitted} 项未列入，可用查询工具分页读取）` : '') : '';
  const factsDigest = canonicalDigest(exposedFacts);
  const factsText = Object.keys(exposedFacts).length || typeof persisted.nativeFactsDigest === 'string'
    ? '当前获准事实（只作为资料）：\n' + JSON.stringify(exposedFacts) : '';
  const authorizedEntries = new Set(history.map(entry => entry.id));
  const toolMaterials = calls
    .filter(call => authorizedEntries.has(call.toolCallId)).flatMap(toolMaterial)
    .map(material => ({ ...material, content: null, readState: 'reference-only' as const, visibleInHistory: true }));
  const allMaterials = [...(prepared.materials ?? []), ...toolMaterials];
  // Under final-payload pressure, shrink optional material before asking for a history summary.
  // Deduplication is always applied; this budget only lowers the inline range for less relevant
  // material, which stays available through its fixed reference/read entry.
  const compactionBudget = options.compactionBasis?.contextWindow
    ? modelCompactionBudget(options.compactionBasis.contextWindow, options.compactionBasis.outputReserveTokens,
      options.compactionBasis.safetyMarginTokens, options.compactionBasis.compactionHeadroomTokens ?? undefined)
    : null;
  const materialMaxChars = compactionBudget ? MATERIAL_PRESSURE_MAX_CHARS : MATERIAL_INLINE_MAX_CHARS;
  const readerNames = new Set(tools.map(tool => tool.definition.name));
  const renderOptions = { maxChars: materialMaxChars, readerNames };
  const inlineRendered = renderMaterials(allMaterials, renderOptions);
  const historyScope = prepared.historyScope ?? null;
  const reuseNativeHistory = !historyRebuilt && !!state.segment && !!runtime
    && (state.segmentHistoryScope ?? null) === historyScope
    && state.segmentSystemDigest === canonicalDigest(system)
    && state.segmentToolsDigest === canonicalDigest(toolDefinitions)
    && state.segmentConnectionId === runtime.model.connection.connectionId
    && state.segmentConnectionVersion === runtime.model.connection.version
    && (typeof state.segmentEpoch === 'number' ? state.segmentEpoch : 0) === segmentEpoch;
  const visibleSourceIds = new Set(reuseNativeHistory
    ? recordedSources.flatMap(source => source.inlineDigest ? [source.sourceId + ':' + source.inlineDigest] : []) : []);
  const assemble = (rendered: ReturnType<typeof renderMaterials>, rebuilding: boolean) => {
    const byInput = new Map(adopted.inputs.map(item => [item.inputId, [] as string[]]));
    const ungrouped: string[] = [];
    for (const { inputId, text } of rendered.lines) (byInput.get(inputId ?? '') ?? ungrouped).push(text);
    const section = (items: string[]) => items.length
      ? '附带资料（保留原作者与出处）：\n' + items.join('\n\n') : '';
    return [
      rebuilding ? factsText : '',
      ...adopted.inputs.flatMap(item => [item.input.text, section(byInput.get(item.inputId)!)]),
      section(ungrouped),
      rebuilding || persisted.nativeFactsDigest === factsDigest ? '' : factsText,
      factsSection,
    ].filter(Boolean).join('\n\n');
  };
  let rendered = reuseNativeHistory && (visibleSourceIds.size || toolMaterials.length)
    ? renderMaterials(allMaterials, { ...renderOptions, visibleSourceIds, nativeToolResults: true }) : inlineRendered;

  const compaction = options.compactionBasis && !options.reduceMaterialsOnly
    && (scenario.compactionFor ? await scenario.compactionFor(input) : scenario.compaction);
  let compacted = false;
  let adoptCompaction: ContextPlan['adoptCompaction'];
  if (runtime && compaction && options.compactionBasis) {
    const { bytes } = options.compactionBasis;
    const recentTokens = options.compactionBasis.retainTokens ?? compactionBudget?.retainTokens ?? 0;
    const retainedContext = {
      ruleVersions: rules.versions,
      factsDigest,
      materialIds: rendered.materials.map(({ materialId }) => materialId),
    } as unknown as Facts;
    const source = compaction.select(history, [{ id: 'context', content: retainedContext }],
      recentTokens > 0 ? { recentTokens, currentInputTokens: Math.ceil(bytes / 3) } : undefined);
    if (source && !source.messages.some(entry => entry.turnId === input.turnId)) {
      const beforeBytes = Buffer.byteLength(JSON.stringify(history), 'utf8');
      const summary = await traced(options.traceSpan, 'xunjie.compaction', { 'xunjie.generation.purpose': 'compaction',
        'xunjie.compaction.source_entries': source.messages.length },
        () => runCompaction(options, input, source, compaction, segmentEpoch + 1, rawHistoryDigest));
      if (summary && Buffer.byteLength(JSON.stringify(summary.history), 'utf8') < beforeBytes) {
        history = summary.history;
        adoptCompaction = summary.adopt;
        compacted = true;
        segmentEpoch += 1;
      }
    }
  }
  if (compacted) rendered = inlineRendered;
  return { system, tools, toolDefinitions, history, text: assemble(rendered, false), rebuildText: assemble(inlineRendered, true),
    rebuildMaterials: inlineRendered.materials, images: [], inputIds: adopted.inputs.map(i => i.inputId),
    notificationIds: consumed.map(n => n.notificationId), materials: rendered.materials,
    ruleVersions: rules.versions, factsDigest, historyScope, segmentEpoch, historyRebuilt, compacted,
    ...(adoptCompaction ? { adoptCompaction } : {}) };
}

const materialPriority: Record<ContextMaterial['kind'], number> = {
  'student-message': 0, 'student-reference': 1, 'student-work': 2, 'system-observation': 3,
  'tool-result': 4, 'history-summary': 5, 'course-material': 6, 'private-material': 7,
};
function materialSourceKey(source: Facts): string {
  const text = (key: string) => typeof source[key] === 'string' ? String(source[key]) : '';
  if (source.kind === 'work') return `work:${text('objectId')}:${text('contentId')}`;
  if (source.kind === 'component') return `component:${text('activityId')}:${text('bindingKey')}:${text('requestId')}:${text('contentId')}`;
  if (source.kind === 'course-material') return `course-material:${text('releaseId')}:${text('materialId')}:${text('materialSha256')}`;
  if (source.kind === 'pdf') return `pdf:${text('readingId')}:${text('documentSha256')}`;
  if (source.kind === 'personal-material') return `personal-material:${text('materialId')}:${text('version')}:${text('sha256')}`;
  return JSON.stringify(source);
}
function dedupeMaterials(input: readonly ContextMaterial[]): ContextMaterial[] {
  const ordered = [...input].sort((a, b) => materialPriority[a.kind] - materialPriority[b.kind]);
  const seen = new Map<string, ContextMaterial>();
  for (const item of ordered) {
    const key = JSON.stringify([item.inputId, materialSourceKey(item.source), item.version, item.range, item.digest]);
    const prior = seen.get(key);
    if (!prior || readPreference(item) > readPreference(prior)) seen.set(key, item);
  }
  return [...seen.values()];
}
function readPreference(item: ContextMaterial): number {
  return item.readState === 'included' ? 2 : item.readState === 'reference-only' ? 1 : 0;
}
export function toolMaterial(call: AgentToolCall): ContextMaterial[] {
  if (call.name === 'cite_source' || call.state !== 'closed'
    || call.result?.kind !== 'completed' || call.result.outcome !== 'success') return [];
  const data = call.result.kind === 'completed' && call.result.data && typeof call.result.data === 'object'
    && !Array.isArray(call.result.data) ? call.result.data : {};
  const source = toolSource(call, data);
  const reading = data.reading && typeof data.reading === 'object' && !Array.isArray(data.reading) ? data.reading : null;
  const reference = data.reference && typeof data.reference === 'object' && !Array.isArray(data.reference) ? data.reference : null;
  const explicitRange = data.range ?? reference?.range;
  const baseRange = (typeof data.page === 'number'
    ? { page: data.page, ...(typeof data.start === 'number' && typeof data.end === 'number' ? { start: data.start, end: data.end } : {}) }
    : reading && Array.isArray(reading.requestedPages) ? {
      pages: reading.requestedPages,
      ...(reading.region !== undefined ? { region: reading.region } : {}),
      ...(Array.isArray(reading.pages) ? { pageRanges: Object.fromEntries(reading.pages.flatMap(page => {
        if (!page || typeof page !== 'object' || Array.isArray(page) || page.state !== 'ready'
          || typeof page.page !== 'number' || typeof page.text !== 'string') return [];
        return [[page.page, { start: 0, end: page.text.length }]];
      })) } : {}),
    }
    : Array.isArray(data.searchedPages) ? { pages: data.searchedPages }
    : Array.isArray(data.visualPages) ? { pages: data.visualPages }
    : typeof data.start === 'number' && typeof data.end === 'number' ? { start: data.start, end: data.end }
    : typeof data.offset === 'number' && typeof data.length === 'number' ? { offset: data.offset, length: data.length,
      ...(typeof data.total === 'number' ? { total: data.total } : {}),
      ...(typeof data.nextOffset === 'number' || data.nextOffset === null ? { nextOffset: data.nextOffset as Json } : {}) }
    : explicitRange && typeof explicitRange === 'object' && !Array.isArray(explicitRange) ? explicitRange : null) as unknown as Facts | null;
  const range = baseRange && typeof baseRange === 'object' && !Array.isArray(baseRange) ? {
    ...baseRange,
    ...(data.truncated === true || data.textTruncated === true ? { truncated: true } : {}),
    ...(typeof data.nextStart === 'number' || data.nextStart === null ? { nextStart: data.nextStart as Json } : {}),
    ...(data.readMore && typeof data.readMore === 'object' && !Array.isArray(data.readMore) ? { readMore: data.readMore as Json } : {}),
  } : baseRange;
  const content = JSON.stringify({ tool: call.name, kind: call.result.kind,
    summary: 'summary' in call.result ? call.result.summary : '', source });
  return [{ materialId: 'M-' + canonicalDigest('tool:' + call.toolCallId).slice(0, 24),
    sourceId: 'tool:' + call.toolCallId, kind: 'tool-result', author: 'tool', label: call.name,
    version: typeof source.version === 'string' ? source.version
      : typeof source.contentId === 'string' ? source.contentId : call.toolCallId,
    range, digest: canonicalDigest(content), content,
    readState: 'included', source: { kind: 'tool-call', toolCallId: call.toolCallId, nativeCallId: call.nativeCallId,
      toolName: call.name, source }, citationAllowed: data.resultWithheld == null }];
}
function toolSource(call: AgentToolCall, data: Facts): Facts {
  const workspace = data.workspace && typeof data.workspace === 'object' && !Array.isArray(data.workspace) ? data.workspace : null;
  const projectId = workspace?.projectId ?? data.projectId;
  if (call.name === 'create_personal_project' && typeof projectId === 'string') return { kind: 'project-receipt', projectId };
  if (Array.isArray(data.items)) {
    const references = data.items.flatMap(item => item && typeof item === 'object' && !Array.isArray(item)
      && item.reference && typeof item.reference === 'object' && !Array.isArray(item.reference) ? [item.reference] : []);
    if (references.length === data.items.length) return { kind: 'material-list', references };
  }
  const nested = [data.commonSource, data.source, data.reference && typeof data.reference === 'object'
    && !Array.isArray(data.reference) ? (data.reference as Facts).source ?? data.reference : null]
    .find(value => value && typeof value === 'object' && !Array.isArray(value));
  if (nested) return nested as Facts;
  const file = data.file && typeof data.file === 'object' && !Array.isArray(data.file) ? data.file as Facts : null;
  if (typeof file?.objectId === 'string' && typeof file.contentId === 'string')
    return { kind: 'work', objectId: file.objectId, contentId: file.contentId };
  const query = data.query && typeof data.query === 'object' && !Array.isArray(data.query) ? data.query as Facts : null;
  if (typeof query?.requestId === 'string') {
    const scope = query.scope && typeof query.scope === 'object' && !Array.isArray(query.scope) ? query.scope as Facts : null;
    return { kind: 'component', requestId: query.requestId, ...(data.resultWithheld ? { statusOnly: true } : {}),
      ...(typeof scope?.activityId === 'string' ? { activityId: scope.activityId } : {}),
      ...(typeof query.executionRef === 'string' ? { executionRef: query.executionRef } : {}),
      ...(typeof query.inputDigest === 'string' ? { inputDigest: query.inputDigest } : {}) };
  }
  if (call.name === 'student_ask') return { kind: 'student-answer' };
  return { kind: 'tool-evidence', toolCallId: call.toolCallId, toolName: call.name };
}
function renderMaterials(input: readonly ContextMaterial[], options: {
  maxChars: number; readerNames: ReadonlySet<string>; visibleSourceIds?: ReadonlySet<string>; nativeToolResults?: boolean;
}) {
  const ordered = dedupeMaterials(input);
  const materials: ContextMaterial[] = [];
  const lines: { inputId: string | undefined; text: string }[] = [];
  const seenBodies = new Set(options.visibleSourceIds);
  let used = 0;
  for (const item of ordered) {
    // A native continuation already pairs the result with its call. Portable history on
    // a fresh segment loses that pairing, so its provenance card is still rendered.
    if (options.nativeToolResults && item.visibleInHistory && item.source.kind === 'tool-call') {
      materials.push(item);
      continue;
    }
    const workLocator = options.readerNames.has('read_work') && item.source.kind === 'work' && typeof item.source.objectId === 'string'
      && typeof item.source.contentId === 'string';
    const readback = workLocator && item.range?.kind === 'work-file';
    const reader = item.reader ?? (workLocator ? { tool: 'read_work',
      fixedArguments: { objectId: item.source.objectId, contentId: item.source.contentId } } : undefined);
    const header = `${item.materialId}｜${item.label}｜${item.author}`
      + `${item.version ? '｜版本 ' + item.version : ''}${item.range ? '｜范围 ' + JSON.stringify(item.range) : ''}`
      + (reader && options.readerNames.has(reader.tool) && (item.readState === 'included' || item.readState === 'reference-only')
        ? '｜固定读取参数 ' + reader.tool + ' ' + JSON.stringify(reader.fixedArguments) : '');
    const identity = item.sourceId + ':' + item.digest;
    const alreadyVisible = seenBodies.has(identity)
      && (item.readState === 'included' || item.readState === 'reference-only');
    let content = item.content ?? '';
    const room = Math.max(0, options.maxChars - used - header.length - 160);
    if (item.readState !== 'included' && item.readState !== 'reference-only') content = '';
    if (alreadyVisible) {
      const reason = '正文见本会话已读的同一固定版本。';
      materials.push({ ...item, content: null, readState: 'reference-only', visibleInHistory: true, readReason: reason });
      content = '';
      lines.push({ inputId: item.inputId, text: `【${header}｜已见正文】` });
    } else if (readback && content.length > room) {
      materials.push({ ...item, content: null, readState: 'omitted',
        readReason: item.readReason ?? '本步材料预算不足，只保留了可回读入口。', citationAllowed: false });
      content = '';
      lines.push({ inputId: item.inputId, text: `【${header}｜omitted】\n正文未发出：本步材料预算不足，请按固定范围读取。` });
    } else {
      materials.push(item);
      if (item.readState === 'included' && content) seenBodies.add(identity);
      const body = content || item.readReason || (item.visibleInHistory ? '回执见本轮历史。' : '');
      lines.push({ inputId: item.inputId, text: `【${header}｜${item.readState}】${body ? '\n' + body : ''}` });
    }
    used += header.length + content.length + 4;
  }
  return { materials, lines };
}
async function runCompaction(options: BuildContextOptions, input: ScenarioInput, source: CompactionSource,
  compaction: NonNullable<AgentScenario['compaction']>, segmentEpoch: number, rawHistoryDigest: string):
  Promise<{ history: HistoryEntry[]; adopt(): Promise<void> } | null> {
  const { store } = options;
  const gateway = await resolveGateway(options.gateway, input.identity, input.sessionId);
  const runtime = await store.turnRuntime(input.turnId);
  if (!runtime) throw new AgentError('turn-runtime-missing');
  const model = runtime.model.connection;
  const prompt = compaction.provider.prompt(source);
  // A durable per-Turn allowance: invalid summaries still consume a real call and its recorded Attempt.
  const used = await store.compactionCount(input.turnId);
  if (used >= compaction.maxPerTurn) return null;
  const live = await store.budgetOf(input.turnId);
  const remainingInput = live.budget.maxInputTokens === undefined
    ? Number.MAX_SAFE_INTEGER : live.budget.maxInputTokens - live.usage.inputTokens;
  if (remainingInput < 1) throw new AgentError('input-budget-exhausted');
  const inputReserve = Math.max(1, Math.min(remainingInput,
    Math.ceil(Buffer.byteLength(JSON.stringify(prompt) + JSON.stringify(source), 'utf8') / 3) + 4096));
  const remainingOutput = live.budget.maxOutputTokens === undefined
    ? Number.MAX_SAFE_INTEGER : live.budget.maxOutputTokens - live.usage.outputTokens;
  const maxOutputTokens = Math.min(model.maxOutputTokens ?? 2048, source.policy.maxSummaryTokens, remainingOutput);
  if (maxOutputTokens < 1) throw new AgentError('output-budget-exhausted');
  const turnDeadline = live.budget.deadline ? Date.parse(live.budget.deadline) : Number.POSITIVE_INFINITY;
  const timeoutMs = Math.min(live.budget.maxCallMs ?? 60_000, Math.max(250, turnDeadline - Date.now()), 60_000);
  const admissionDeadline = Math.min(turnDeadline, Date.now() + timeoutMs);
  const attemptNo = 100 + used;
  const requestId = operationId('agent-compaction:' + input.stepId + ':' + attemptNo);
  const segmentId = operationId('agent-compaction-segment:' + requestId);
  const attemptId = operationId('agent-compaction-attempt:' + requestId + ':' + attemptNo);
  const permit = { sessionId: input.sessionId, runId: input.turnId, stepId: input.stepId, operationId: attemptId, generation: 1 };
  await store.saveAttempt(input.stepId, { attemptId, attemptNo, requestRef: null, reserved: { inputTokens: inputReserve, outputTokens: maxOutputTokens } });
  const cancelled = () => options.signal.aborted;
  async function stillAuthorized(entries: HistoryEntry[]) {
    const authorize = options.scenario.authorizeHistory;
    return !authorize || historyDigest(await authorize(input, entries)) === historyDigest(entries);
  }
  const fail = async (error: string) => {
    await gateway.checks.cancel(input.identity, attemptId).catch(() => {});
    await store.finishAttempt(input.stepId, attemptId, { state: 'interrupted', usage: { state: 'unknown' }, responseRef: null, error }).catch(() => {});
    throw new AgentError('cancelled');
  };
  try {
    return await traced(options.traceSpan, 'xunjie.attempt', { 'xunjie.attempt.id': attemptId,
      'xunjie.generation.purpose': 'compaction' }, async () => {
      await store.recordStepContext(input.stepId, {
        purpose: 'compaction', systemDigest: canonicalDigest(prompt.system), historyDigest: historyDigest(source.messages),
        materials: [], historySources: JSON.parse(JSON.stringify(source.messages.flatMap(entry => entry.sources ?? []))),
        summaryProvider: { id: compaction.provider.id, version: compaction.provider.version },
        sourceDigest: source.sourceDigest, retainedDigest: source.retainedDigest, segmentEpoch,
      });
      const segment = await gateway.segments.create(input.identity, modelSegmentInputSchema.parse({ requestId, segmentId, sessionId: input.sessionId,
        source: { selected: true, selectionVersion: runtime.model.selectionVersion, pinId: runtime.model.pinId },
        purpose: 'learning', prefix: { system: prompt.system, tools: [] }, portable: [] }));
      let fact = await raceAbort(gateway.checks.receive(input.identity, modelLearningInputSchema.parse({ attemptId, purpose: 'learning', segmentId,
        expectedSequence: segment.sequence, input: { text: prompt.text, images: [], toolResults: [], observations: [] },
        limits: { maxOutputTokens, timeoutMs }, authority: { formatVersion: 1, permit } })), options.signal);
      if (fact.state === 'accepted') {
        const capacity = await raceAbort(measureAttemptCapacity(gateway, { ...input, system: prompt.system,
          tools: [], history: [], text: prompt.text, images: [], toolResults: [], budget: options.budget,
          spent: options.spent, segmentEpoch, signal: options.signal }, model, attemptId, maxOutputTokens, remainingInput), options.signal);
        await traced(options.traceSpan, 'xunjie.capacity', { 'xunjie.attempt.id': attemptId, 'xunjie.capacity.bytes': capacity.bytes,
          'xunjie.capacity.decision': capacity.dispatchable ? 'dispatch' : capacity.reason },
          () => store.recordRequestCapacity(input.stepId, attemptId, capacity, fact.requestRef));
        if (!capacity.dispatchable) {
          await gateway.checks.cancel(input.identity, attemptId);
          await store.finishAttempt(input.stepId, attemptId, { state: 'failed', usage: { state: 'final', inputTokens: 0, outputTokens: 0 },
            responseRef: null, error: capacity.reason });
          return null;
        }
        fact = await dispatchWhenAvailable(gateway, input.identity, attemptId, { formatVersion: 1, permit }, options.signal,
          admissionDeadline, async () => {
            if (!await stillAuthorized(source.messages)) throw new AgentError('context-changed');
          });
      }
      const deadline = admissionDeadline;
      while (!fact.physicalRequestEnded && fact.state !== 'accepted' && fact.state !== 'unknown' && Date.now() < deadline) {
        if (cancelled()) await fail('cancelled');
        await new Promise(resolve => setTimeout(resolve, 50));
        fact = await raceAbort(gateway.checks.read(input.identity, attemptId), options.signal);
      }
      if (fact.state !== 'completed') {
        await store.finishAttempt(input.stepId, attemptId, { state: 'failed', usage: fact.usage, responseRef: fact.resultRef, error: fact.reason || fact.state });
        return null;
      }
      // Finished parsing failures still bill the real call; the original history stays untouched.
      let summary: Awaited<ReturnType<typeof compaction.provider.parse>>;
      try { summary = compaction.provider.parse(fact.text, source); }
      catch (error) {
        await store.finishAttempt(input.stepId, attemptId, { state: 'completed', usage: fact.usage, responseRef: fact.resultRef, error: error instanceof Error ? error.message.slice(0, 500) : 'invalid-summary' });
        return null;
      }
      await store.finishAttempt(input.stepId, attemptId, { state: 'completed', usage: fact.usage, responseRef: fact.resultRef, error: null });
      if (cancelled()) throw new AgentError('cancelled');
      const state = await store.sessionState(input.sessionId);
      // Compare the raw persisted history, not the compacted projection used to build the summary.
      if (historyDigest(conversationHistory(state)) !== rawHistoryDigest) return null;
      if (!await stillAuthorized([...source.messages, ...source.remainder])) return null;
      const retainedImages = source.messages.flatMap(entry => entry.images ?? []);
      const retainedSources = new Map<string, HistorySource>();
      for (const item of source.messages) for (const source of item.sources ?? [])
        retainedSources.set(canonicalDigest(source), source);
      const history: HistoryEntry[] = [{ id: attemptId, version: 1, role: 'user',
        text: '已核对来源的历史摘要（推断和未知仍保持原性质）：' + JSON.stringify(summary),
        ...(retainedImages.length ? { images: retainedImages } : {}),
        ...(retainedSources.size ? { sources: [...retainedSources.values()] } : {}) }, ...source.remainder];
      let adopted = false;
      return { history, async adopt() {
        if (adopted) return;
        if (cancelled()) throw new AgentError('cancelled');
        const current = await store.sessionState(input.sessionId);
        if (historyDigest(conversationHistory(current)) !== rawHistoryDigest) throw new AgentError('context-changed');
        if (!await stillAuthorized([...source.messages, ...source.remainder])) throw new AgentError('context-changed');
        if (cancelled()) throw new AgentError('cancelled');
        const summarized = new Set(source.messages.map(entry => entry.id));
        const summaryEntry = history[0]!;
        const raw = conversationHistory(current);
        const insertion = raw.findIndex(entry => summarized.has(entry.id));
        const durable = insertion < 0 ? [summaryEntry, ...raw]
          : [...raw.slice(0, insertion), summaryEntry, ...raw.slice(insertion).filter(entry => !summarized.has(entry.id))];
        await store.setSessionState(input.sessionId, { ...current, history: JSON.parse(JSON.stringify(durable)) as Facts,
          compactedEntries: [...new Set([...(Array.isArray(current.compactedEntries) ? current.compactedEntries.map(String) : []),
            ...source.messages.map(entry => entry.id)])],
          segmentEpoch, compactionAdoption: { attemptId, resultRef: fact.resultRef, sourceDigest: source.sourceDigest } }, input.turnId);
        adopted = true;
        await store.appendEvent(input.sessionId, 'context-compacted', { turnId: input.turnId, stepId: input.stepId, attemptId,
          resultRef: fact.resultRef, sourceDigest: source.sourceDigest,
          retainedIds: (source.sourceVersions as { retainedIds?: string[] }).retainedIds ?? [] });
      } };
    });
  } catch (error) {
    if (options.signal.aborted || error instanceof AgentError && error.code === 'cancelled') return fail('cancelled');
    if (error instanceof ModelAdmissionError || error instanceof AgentError && error.code === 'context-changed') {
      await store.finishAttempt(input.stepId, attemptId, { state: 'failed', usage: { state: 'final', inputTokens: 0, outputTokens: 0 },
        responseRef: null, error: error.code });
      return null;
    }
    if (error instanceof StorageError && ['maintenance', 'stale-generation', 'missing', 'conflict'].includes(error.code)) throw error;
    await store.finishAttempt(input.stepId, attemptId, { state: 'failed', usage: { state: 'unknown' }, responseRef: null, error: error instanceof Error ? error.message.slice(0, 500) : 'compaction-failed' }).catch(() => {});
    return null;
  }
}

export { appendHistory, historyDigest };
