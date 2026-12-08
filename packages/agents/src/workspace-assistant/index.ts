import { searchReceiptSchema } from '../capabilities/documents/index.js';
import { studentFactsReadInputSchema } from '@xunjie/contracts/student-facts';
import { draftMaterialSelection } from './tools/tool-data.js';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import { componentStateName, matchesComponentState } from '@xunjie/contracts/components';
import type { AgentScenario, AgentTool, Facts, MessageImages, ScenarioInput } from '@xunjie/agent-runtime';
import { activitySchema } from '@xunjie/contracts/learning-data';
import { workspaceOperationsAllowed } from '@xunjie/contracts/course-help';
import { actionInputSchema, type ActionInput } from '@xunjie/contracts/action-intents';
import { questionReferenceSourceSchema } from '@xunjie/contracts/question-drafts';
import { personalProjectSchema, type PersonalProject } from '@xunjie/contracts/student-learning';
import { materialSourceRefSchema } from '@xunjie/contracts/personal-materials';
import { sameAgentSubject } from '@xunjie/contracts/agent-service';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { createUserQuestions, validateTeachingAnswer } from '../capabilities/user-questions/index.js';
import { createConversationCompaction, type CompactionOptions } from '../capabilities/context-compaction/conversation.js';
import { workspaceContextSources } from './context.js';
import { teachingExplanationRules, workspaceOperationToolNames } from './help-policy.js';
import { authorizedWorkspace, createWorkspaceTools, formatIndexExcerpt, resolveWorkspace, workspaceFacts, type WorkspaceToolOptions } from './tools/module.js';
import { ruleVersions, SCENE_RULES_VERSION, workspaceSystem } from '../rules.js';
import { allowsExecutionResult, authorizedPredictionPhase, capturedPrediction, predictionPhase, resultsHidden } from '../teaching-stage.js';
import { createWorkspaceProfileTools, requestedStudentProfileMaterials, studentProfileAvailableIn, studentProfileGuidance,
  type StudentProfileReader } from './tools/student-profile.js';
import {
  projectComponentObservationViews,
  projectComponentStateViews,
  resolveComponentAgentPolicy,
  simulateComponentAgentRun,
} from './tools/component-agent-interface.js';

export { simulateComponentAgentRun };
export { createWorkspaceTools, resolveWorkspace, authorizedWorkspace, workspaceFacts, workspaceToolNames } from './tools/module.js';
export type { WorkspaceToolOptions } from './tools/module.js';
export { profileToolNames } from './tools/student-profile.js';
export interface WorkspaceAssistantOptions extends WorkspaceToolOptions {
  project?(identity: SpaceIdentity, activityId: string): Promise<PersonalProject | null>;
  /** A dependency host supplies the Step's tool set from the data owner; questions come with it. */
  tools?(input: ScenarioInput): Promise<readonly AgentTool[]>;
  documents?: readonly AgentTool[];
  skills?: readonly AgentTool[];
  /** Host-owned authorized context for this Step, such as explicit session Skill instructions. */
  contextExtension?(input: ScenarioInput): Promise<string | undefined>;
  studentProfileMaterials?: StudentProfileReader;
  compaction?: CompactionOptions | false;
}

/** A workspace scene supplies domain context and fixed tools to the shared kernel loop. */
export function createWorkspaceAssistant(options: WorkspaceAssistantOptions): AgentScenario {
  const questions = createUserQuestions();
  const compaction = options.compaction === false ? undefined : createConversationCompaction(options.compaction ?? {});
  return {
    id: 'workspace-assistant', version: SCENE_RULES_VERSION,
    async messageImages(input, contexts) {
      const hasImages = contexts.some(context => actionInputSchema.safeParse(context.action).data?.draft.references.some(reference =>
        reference.source.kind === 'image' || reference.source.kind === 'pdf-region'));
      if (!hasImages) return undefined;
      const { activity, actions } = await resolveWorkspace(options, input);
      const references = actions.filter(item => input.inputIds.includes(item.inputId)).flatMap(({ action }) => action.draft.references);
      const images = references.flatMap(reference => reference.source.kind === 'image' || reference.source.kind === 'pdf-region'
        ? [reference.source.image] : []);
      return { scope: { kind: 'workspace' as const, activityId: activity.activityId }, images };
    },
    modelFacts(facts) {
      const activity = activitySchema.parse(facts.workspace);
      const course = activity.course;
      return { ...facts, workspace: workspaceFacts({
        activityId: activity.activityId, goal: activity.goal, status: activity.status,
        ...(course ? { course: {
          courseName: course.courseName, taskTitle: course.taskTitle, releaseId: course.releaseId,
          contentDigest: course.contentDigest, objectives: course.objectives, requirements: course.requirements,
          taskContent: course.taskContent, checklist: course.checklist, deadlineAt: course.deadlineAt,
          materials: course.materials.map(({ materialId, title, mediaType }) => ({ materialId, title, mediaType })),
          helpPolicy: course.helpPolicy,
          components: course.components?.map(item => ({ key: item.key, title: item.configuration.title,
            version: item.definition.manifest.version, digest: item.definition.digest })),
        } } : {}),
      }) };
    },
    async context(input) {
      const workspace = await resolveWorkspace(options, input);
      const current = options.project ? await options.project(input.identity, workspace.activity.activityId) : null;
      const parsed = current === null ? null : personalProjectSchema.safeParse(current);
      if (parsed && !parsed.success) throw new StorageError('corrupt');
      const project = parsed?.success ? parsed.data : null;
      if (project && (project.activityId !== workspace.activity.activityId || !sameAgentSubject(project.identity, input.identity)
        || canonicalDigest(project.target) !== canonicalDigest(workspace.activity.target))) throw new StorageError('forbidden');
      const selectedSkills = await options.contextExtension?.(input);
      const records = options.learning.executionRecords;
      const readRecord = records ? (requestId: string) => records.read(input.identity, workspace.activity.activityId, requestId) : undefined;
      const phase = await authorizedPredictionPhase(workspace.activity, workspace.action, readRecord);
      const prediction = phase === 'submitted' && readRecord ? await capturedPrediction(workspace.activity, workspace.action, readRecord) : null;
      const profileReader = options.studentProfileMaterials;
      const allowProfiles = profileReader && studentProfileAvailableIn(workspace.activity) && !resultsHidden(phase);
      const profileMaterials = allowProfiles ? await requestedStudentProfileMaterials(input, () => profileReader(workspace.activity)) : [];
      const allowedResults = new Map<string, boolean>();
      const adoptedIds = new Set(input.inputIds);
      const pastInputs = workspace.actions.filter(item => item.inputId !== workspace.inputId && adoptedIds.has(item.inputId));
      const additional = await Promise.all(pastInputs.map(item => resolveWorkspace(options, {
        ...input, sessionState: { ...input.sessionState, workspaceInputs: workspaceFacts({ items: [item] }).items! },
      })));
      for (const reference of [...additional, workspace].flatMap(item => item.action.draft.references)) {
        const source = reference.source;
        if (source.kind !== 'component' || source.origin !== 'execution-result' || !source.requestId) continue;
        allowedResults.set(source.requestId, !resultsHidden(phase) && await allowsExecutionResult(workspace.activity,
          source.requestId, records ? requestId => records.read(input.identity, workspace.activity.activityId, requestId) : undefined));
      }
      const executionMaterials = await fixedExecutionMaterials(options, input, workspace.activity, workspace.action, allowedResults);
      // WePocketModel's chat route accepts text only. The same authorized search supplies bounded evidence for its answer.
      const question = (input.originInput?.text ?? workspace.action.draft.question).trim().slice(0, 500);
      const retrieved = input.textOnlyModel && question && options.materialIndex && workspace.activity.purpose !== 'preview'
        ? await options.materialIndex.search(input.identity, workspace.activity.activityId, { query: question }).catch(() => undefined) : undefined;
      const indexedMaterials = (retrieved?.hits ?? []).slice(0, 2).map(hit => {
        const key = canonicalDigest([hit.source, hit.locator]);
        const content = formatIndexExcerpt(hit);
        return { inputId: workspace.inputId, materialId: 'M-' + key.slice(0, 24), sourceId: 'workspace-index:' + key,
          kind: 'tool-result' as const, author: 'tool' as const, label: hit.source.label!, version: hit.source.version,
          range: workspaceFacts(hit.locator), digest: canonicalDigest(content), content, readState: 'included' as const,
          source: workspaceFacts({ kind: 'workspace-index', activityId: workspace.activity.activityId, references: [hit.source] }), citationAllowed: true };
      });
      if (prediction && phase !== 'pending') {
        const { record, action, capture } = prediction;
        const { instance, basis } = action.execution;
        const sourceId = 'execution:' + record.requestId;
        const output = record.query.statusKnowledge === 'confirmed' ? record.query.output : null;
        const content = JSON.stringify({ inputs: capture.inputs, studentPrediction: capture.draft,
          state: record.query.state, statusKnowledge: record.query.statusKnowledge, actualResult: output?.output ?? null,
          works: basis.works.filter(file => file.kind === 'code').map(({ name, contentId }) => ({ name, contentId })) });
        if (!executionMaterials.some(item => item.sourceId === sourceId)) executionMaterials.push({
          materialId: 'M-' + canonicalDigest(sourceId).slice(0, 24), sourceId, kind: 'system-observation', author: 'system',
          label: '提交预测后的固定实验', version: record.executionRef, range: { kind: 'execution-status', requestId: record.requestId },
          digest: canonicalDigest(content), content, readState: 'included', citationAllowed: !!output,
          source: { kind: 'component', origin: 'execution-result', ...action.scope,
            instanceId: instance.instanceId, componentId: instance.componentId, componentVersion: instance.componentVersion,
            definitionDigest: instance.definitionDigest, bindingKey: instance.key, formatVersion: 1,
            objectId: record.requestId, contentId: output?.contentId ?? null, requestId: record.requestId, executionRef: record.executionRef },
        });
      }
      const teachingBoundary = teachingExplanationRules(workspace.activity);
      const system = profileReader && !input.textOnlyModel && studentProfileAvailableIn(workspace.activity)
        ? workspaceSystem + '\n\n' + studentProfileGuidance('workspace') : workspaceSystem;
      return { system,
        facts: workspaceFacts({ workspace: workspace.activity,
          ...(project ? { project: { projectId: project.projectId, ...project.content } } : {}),
          ...(selectedSkills ? { selectedSkills } : {}),
          ...(teachingBoundary ? { teachingBoundary } : {}),
          ...(retrieved ? { materialIndex: { status: retrieved.status, sources: retrieved.sources, indexed: retrieved.indexed } } : {}),
          ...(workspace.action.evidence.length ? { unreadEvidence: workspace.action.evidence } : {}),
          teachingPhase: phase }),
        sources: [...workspaceContextSources(workspace.activity, workspace.action).map(source => workspaceFacts(source)), ...(project ? [
          workspaceFacts({ kind: 'personal-project', projectId: project.projectId, activityId: project.activityId,
            identity: project.identity, owner: project.target, version: canonicalDigest(project.content), role: 'source-data' }),
          ...project.content.materialRefs.map(reference => workspaceFacts({ kind: 'project-material-reference', projectId: project.projectId,
            reference, readState: 'unread', role: 'source-data' })),
        ] : []), ...workspace.actions.flatMap(({ action }) => [
          ...[...action.works, ...action.draft.bases].map(file => workspaceFacts({ kind: 'work', activityId: workspace.activity.activityId,
            objectId: file.objectId, contentId: file.contentId, label: file.name })),
          ...action.draft.references.map(reference => workspaceFacts({ kind: 'reference', referenceId: reference.referenceId,
            source: reference.source, label: reference.sourceName })),
        ])], materials: [...additional, workspace].flatMap(item => workspaceMaterials(item, allowedResults))
          .concat(v4StateViewMaterials(workspace), executionMaterials, indexedMaterials, profileMaterials),
        ruleVersions: ruleVersions(workspace.activity, 'workspace-assistant') };
    },
    async tools(input) {
      if (options.tools) {
        // Remote owner tools never include kernel-local questions or capabilities; merge by name,
        // preserving the owner's order and never letting a remote duplicate shadow local ownership.
        const remote = await options.tools(input);
        const current = await options.workspace(input.sessionId);
        const permitted = workspaceOperationsAllowed(current.course?.helpPolicy) ? remote
          : remote.filter(tool => !workspaceOperationToolNames.includes(tool.definition.name));
        const owned = [questions, ...(options.documents ?? []), ...(options.skills ?? [])];
        return [...permitted, ...owned.filter(tool => !permitted.some(item => item.definition.name === tool.definition.name))];
      }
      const workspaceTools = await createWorkspaceTools(options, input);
      if (options.studentProfileMaterials && studentProfileAvailableIn(await options.workspace(input.sessionId)))
        workspaceTools.push(...createWorkspaceProfileTools(options, input, options.studentProfileMaterials));
      const names = new Set(workspaceTools.map(tool => tool.definition.name));
      return [...workspaceTools, questions, ...(options.documents ?? []).filter(tool => !names.has(tool.definition.name)), ...(options.skills ?? [])];
    },
    async authorizeHistory(input, history) {
      return authorizeWorkspaceHistory(options, input, history);
    },
    async validateAnswer(presentation, answer) { validateTeachingAnswer(presentation, answer); },
    ...(compaction ? { compaction } : {}),
  };
}

function v4StateViewMaterials(
  workspace: Awaited<ReturnType<typeof resolveWorkspace>>,
): import('@xunjie/agent-runtime').ContextMaterial[] {
  const original = workspace.actions.at(-1)!.action;
  const files = [...original.works, ...original.draft.bases];
  const materials: import('@xunjie/agent-runtime').ContextMaterial[] = [];
  for (const binding of workspace.activity.course?.components ?? []) {
    const manifest = binding.definition.manifest;
    if (manifest.formatVersion !== 4 || !manifest.agentInterface?.stateViews?.length) continue;
    const stateFile = files.find(item => item.name === componentStateName(binding.key) && item.kind === 'state');
    let state: unknown = manifest.initialState;
    if (stateFile) {
      if (!matchesComponentState(binding, workspace.activity.activityId, stateFile)) continue;
      try {
        state = JSON.parse(stateFile.value)?.content ?? manifest.initialState;
      } catch {
        continue;
      }
    }
    const submitted = Boolean(stateFile && state && typeof state === 'object' && 'predictionSubmitted' in state && state.predictionSubmitted === true);
    const policy = resolveComponentAgentPolicy(manifest, workspace.activity.course?.helpPolicy, submitted);
    const views = projectComponentStateViews(manifest, state, policy);
    for (const view of views) {
      const sourceId = `component-state-view:${binding.key}:${view.viewId}`;
      const body = view.redacted ? null : JSON.stringify(view);
      materials.push({
        materialId: 'M-' + canonicalDigest(sourceId).slice(0, 24),
        inputId: workspace.inputId,
        sourceId,
        kind: 'system-observation',
        author: 'system',
        label: `组件状态视图 · ${binding.configuration.title} · ${view.viewId}`,
        version: stateFile?.contentId ?? null,
        range: { kind: 'component-state-view', viewId: view.viewId },
        digest: canonicalDigest(view),
        content: body,
        readState: view.redacted ? 'denied' : 'included',
        ...(view.redacted ? { readReason: view.reason ?? '课程要求先提交预测，预测提交前隐藏该状态视图。' } : {}),
        source: workspaceFacts({
          kind: 'component',
          origin: 'state',
          bindingKey: binding.key,
          componentId: manifest.componentId,
          componentVersion: manifest.version,
          definitionDigest: binding.definition.digest,
          viewId: view.viewId,
          objectId: stateFile?.objectId ?? binding.key,
          ...(stateFile ? { contentId: stateFile.contentId } : {}),
        }),
        citationAllowed: !view.redacted,
      });
    }
  }
  return materials;
}

export function workspaceMaterials(workspace: Awaited<ReturnType<typeof resolveWorkspace>>,
  allowedResults: ReadonlyMap<string, boolean>) {
  const materials = new Map<string, import('@xunjie/agent-runtime').ContextMaterial>();
  const original = workspace.actions.at(-1)!.action;
  const question = original.draft.question;
  const fullWorkRequested = !/(?:不要|不用|无需|不必).{0,12}(?:全文|通读|整份|整个文件)/.test(question)
    && /(?:阅读全文|通读|整个文件|整份(?:作品|代码|文件)|附上完整(?:文件|正文|作品|代码))/.test(question);
  const workReferences = original.draft.references.filter(reference => reference.source.kind === 'work');
  for (const reference of original.draft.references) {
    const sourceId = 'reference:' + canonicalDigest({ source: reference.source, range: reference.range });
    const hidden = reference.source.kind === 'component' && reference.source.origin === 'execution-result'
      && allowedResults.get(reference.source.requestId ?? '') !== true;
    const failed = workspace.unavailableReferences.has(reference.referenceId);
    materials.set(sourceId, { materialId: 'M-' + sourceId.replace(/[^a-zA-Z0-9]/g, '').slice(-24), inputId: workspace.inputId,
      sourceId, kind: 'student-reference', author: 'student', label: reference.sourceName,
      version: reference.source.kind === 'work' ? reference.source.contentId
        : reference.source.kind === 'personal-material' ? String(reference.source.version)
          : reference.source.kind === 'component' ? reference.source.contentId
            : reference.source.kind === 'course-material' ? reference.source.contentDigest
              : reference.source.kind === 'pdf-region' ? reference.source.image.sha256 : null,
      range: reference.range as unknown as Facts, digest: canonicalDigest(reference.copy),
      content: hidden || failed ? null : reference.copy, readState: hidden ? 'denied' : failed ? 'failed' : 'included',
      ...(hidden ? { readReason: '课程要求先提交预测，实际结果在提交前不可读取。' } : {}),
      ...(failed ? { readReason: '所选引用的原件目前不可访问或无法核实。' } : {}),
      source: reference.source as unknown as Facts, citationAllowed: !hidden && !failed });
  }
  for (const file of [...original.works, ...original.draft.bases]) {
    const sourceId = 'work:' + file.objectId + ':' + file.contentId;
    if (materials.has(sourceId)) continue;
    if (file.kind === 'state') continue;
    const selected = workReferences.some(reference => reference.source.kind === 'work'
      && reference.source.objectId === file.objectId && reference.source.contentId === file.contentId);
    const full = fullWorkRequested && (question.includes(file.name) || selected
      || !workReferences.length && original.works.filter(item => item.kind !== 'state').length === 1);
    if (selected && !full) continue;
    const failed = workspace.unavailable.has(file.contentId);
    materials.set(sourceId, { materialId: 'M-' + file.contentId.replaceAll('-', '').slice(0, 24), sourceId, inputId: workspace.inputId,
      kind: 'student-work', author: 'student', label: file.name, version: file.contentId,
      range: { kind: 'work-file' }, digest: canonicalDigest(file.value),
      content: failed || !full || file.encoding === 'base64' ? null : file.value,
      readState: failed ? 'failed' : !full || file.encoding === 'base64' ? 'reference-only' : 'included',
      ...(file.encoding === 'base64' ? { readReason: '二进制作品仅提供固定引用，需按支持的工具读取。' } : {}),
      ...(failed ? { readReason: '固定作品版本当前无法核实。' } : {}),
      source: { kind: 'work', objectId: file.objectId, contentId: file.contentId }, citationAllowed: !failed });
  }
  return [...materials.values()];
}

async function fixedExecutionMaterials(options: WorkspaceToolOptions, input: ScenarioInput,
  activity: Awaited<ReturnType<typeof authorizedWorkspace>>, action: ActionInput,
  allowedResults: ReadonlyMap<string, boolean>) {
  const refs = new Map<string, Extract<ActionInput['draft']['references'][number]['source'], { kind: 'component' }>>();
  for (const reference of action.draft.references) if (reference.source.kind === 'component' && reference.source.requestId)
    refs.set(reference.source.requestId, reference.source);
  const materials: import('@xunjie/agent-runtime').ContextMaterial[] = [];
  for (const [requestId, source] of refs) {
    if (source.origin !== 'execution-result') continue;
    let query: unknown = null;
    try { query = (await options.learning.executionRecords?.read(input.identity, activity.activityId, requestId))?.query
      ?? await options.learning.executions.read(input.identity, activity.activityId, requestId); }
    catch { /* The fixed reference still says which execution was intended. */ }
    const record = query && typeof query === 'object' && !Array.isArray(query) ? query as Record<string, unknown> : null;
    const expected = source as unknown as Record<string, unknown>;
    const matches = !!record && record.requestId === requestId
      && (typeof expected.executionRef !== 'string' || record.executionRef === expected.executionRef)
      && (typeof expected.inputDigest !== 'string' || record.inputDigest === expected.inputDigest);
    const hidden = allowedResults.get(requestId) !== true;
    const binding = activity.course?.components?.find(item => item.key === source.bindingKey);
    const v4Observation = matches && binding?.definition.manifest.formatVersion === 4
      && binding.definition.manifest.agentInterface?.observationViews?.length
      ? (() => {
        const policy = resolveComponentAgentPolicy(binding.definition.manifest, activity.course?.helpPolicy, !hidden);
        const opId = typeof expected.operationId === 'string'
          ? expected.operationId
          : (binding.definition.manifest.execution?.kind === 'wasm-algorithm'
            ? binding.definition.manifest.execution.operations[0]?.operationId
            : binding.definition.manifest.execution?.kind === 'browser-runtime'
              ? binding.definition.manifest.execution.runtime.operations[0]?.operationId
              : binding.definition.manifest.execution?.session.operation.operationId) ?? '';
        const output = (record!.output && typeof record!.output === 'object' ? record!.output : {}) as Record<string, unknown>;
        return projectComponentObservationViews(
          binding.definition.manifest,
          [{ operationId: opId, initiator: 'student', status: String(record!.state ?? 'confirmed'), output, diagnostics: [] }],
          { ...policy, predictionHidden: hidden },
        )[0] ?? null;
      })()
      : null;
    const content = matches ? JSON.stringify({ executionRef: record!.executionRef, state: record!.state,
      statusKnowledge: record!.statusKnowledge, stopRequested: record!.stopRequested,
      ...(v4Observation ? { observationView: v4Observation } : {}),
      ...(hidden ? { resultWithheld: 'prediction-required' } : { output: record!.output,
        session: record!.session && typeof record!.session === 'object' ? {
          appliedSeq: (record!.session as Record<string, unknown>).appliedSeq,
          observation: (record!.session as Record<string, unknown>).observation } : null }) })
      : record ? '固定执行引用与当前执行记录不一致；固定请求引用仍保留。'
        : '原执行状态当前无法读取；固定请求引用仍保留。';
    materials.push({ materialId: 'M-' + canonicalDigest('execution:' + requestId).slice(0, 24),
      sourceId: 'execution:' + requestId, kind: 'system-observation', author: 'system',
      label: '实验状态 · ' + source.bindingKey, version: source.executionRef ?? requestId,
      range: { kind: 'execution-status', requestId }, digest: canonicalDigest(content), content,
      readState: matches ? 'included' : 'failed', ...(matches ? {} : {
        readReason: record ? '固定执行引用与当前执行记录不一致。' : '固定执行请求暂时无法核实。' }),
      source: { ...(source as unknown as Facts), ...(hidden ? { statusOnly: true } : {}) }, citationAllowed: matches && !hidden });
  }
  return materials;
}

async function authorizeWorkspaceHistory(options: WorkspaceAssistantOptions, input: ScenarioInput,
  history: readonly import('@xunjie/agent-runtime').HistoryEntry[]) {
  if (!history.some(entry => entry.sources?.length)) return [...history];
  const activity = await authorizedWorkspace(options, input.sessionId, input.identity);
  const current = await resolveWorkspace(options, input).catch(() => null);
  const records = options.learning.executionRecords;
  const phase = current ? await authorizedPredictionPhase(activity, current.action,
    records ? requestId => records.read(input.identity, activity.activityId, requestId) : undefined) : 'pending';
  const checked = new Map<string, Promise<boolean>>();
  const authorize = (source: Facts): Promise<boolean> => {
    const key = canonicalDigest(source);
    let pending = checked.get(key);
    if (!pending) {
      pending = reauthorizeHistorySource(options, input, activity, source, phase, current).catch(() => false);
      checked.set(key, pending);
    }
    return pending;
  };
  const kept: import('@xunjie/agent-runtime').HistoryEntry[] = [];
  const dropped: string[] = [];
  for (const entry of history) {
    const sources = entry.sources ?? [];
    if (entry.id.startsWith('native-source:') && sources.some(({ source }) => source.kind === 'student-profile'
      && source.turnId !== input.turnId)) continue;
    let allowed = true;
    for (const { source } of sources) if (!await authorize(source)) { allowed = false; break; }
    if (allowed) kept.push(entry); else dropped.push(entry.id);
  }
  if (!dropped.length) return kept;
  const noticeId = 'authorization-notice:' + canonicalDigest([...dropped].sort());
  kept.push({ id: noticeId, version: 1, role: 'user',
    text: `前文有 ${dropped.length} 条记录因原来源当前不可访问或无法核验，已从本轮模型上下文移除。`
      + '不得推断其正文、结果或学生表现；如问题依赖这些记录，请说明缺口并从其余获准材料继续。' });
  return kept;
}

async function reauthorizeHistorySource(options: WorkspaceAssistantOptions, input: ScenarioInput,
  activity: Awaited<ReturnType<typeof authorizedWorkspace>>, source: Facts,
  phase: ReturnType<typeof predictionPhase>, current: Awaited<ReturnType<typeof resolveWorkspace>> | null): Promise<boolean> {
  const activityId = activity.activityId;
  const string = (key: string) => typeof source[key] === 'string' ? source[key] as string : null;
  const kind = string('kind');
  if (kind === 'student-profile') {
    const courseId = activity.course?.courseId;
    return !!(options.studentProfileMaterials && current && studentProfileAvailableIn(activity)
      && !resultsHidden(phase) && source.activityId === activityId
      && source.courseId === courseId && (source.profileKey === courseId || source.profileKey === 'platform'));
  }
  if (kind === 'material-search') {
    const receipt = searchReceiptSchema.safeParse(source).data;
    if (!current || !receipt || receipt.turnId !== input.turnId || receipt.scope.kind !== 'workspace'
      || receipt.scope.activityId !== activityId || receipt.selection) return false;
    const result = await options.learning.search.search(input.identity, activityId, receipt.input, draftMaterialSelection(current.action.draft));
    return canonicalDigest(result) === receipt.digest;
  }
  if (kind === 'student-facts') {
    if (!current || !options.studentFacts || source.turnId !== input.turnId || source.activityId !== activityId) return false;
    const args = studentFactsReadInputSchema.parse(source.input);
    return canonicalDigest(await options.studentFacts.read(input.identity, activityId, args)) === source.digest;
  }
  if (kind === 'student-answer') return true;
  if (kind === 'workspace-index') {
    if (source.activityId !== activityId || !options.materialIndex || !Array.isArray(source.references) || source.references.length > 3) return false;
    for (const value of source.references)
      if (!await options.materialIndex.canRead(input.identity, activityId, materialSourceRefSchema.parse(value))) return false;
    return true;
  }
  if (kind === 'image' || kind === 'pdf-region') {
    const reference = questionReferenceSourceSchema.parse(source);
    if (reference.kind !== kind || reference.activityId !== activityId || !options.models) return false;
    const { imageId, version, sha256 } = reference.image;
    const fixed = await options.models.images.readAttachment(input.identity, { imageId, version }, { kind: 'workspace', activityId });
    return fixed.sha256 === sha256;
  }
  if (kind === 'pdf-text') {
    const reference = questionReferenceSourceSchema.parse(source);
    return reference.kind === 'pdf-text' && reference.activityId === activityId;
  }
  if (kind === 'work') {
    const objectId = string('objectId'), contentId = string('contentId');
    if (!objectId || !contentId) return false;
    const version = await options.learning.works.inspectVersion(input.identity, activityId, { objectId, contentId });
    return version.retained;
  }
  if (kind === 'course-material') {
    await options.courses.referenceText(input.identity, source as never);
    return true;
  }
  if (kind === 'course-field') {
    return string('field') === 'requirements'
      && !!(await options.courses.referenceText(input.identity, source as never));
  }
  if (kind === 'component') {
    const bindingKey = string('bindingKey'), definitionDigest = string('definitionDigest');
    if (bindingKey && !activity.course?.components?.some(item => item.key === bindingKey)) return false;
    const binding = activity.course?.components?.find(item => item.key === bindingKey);
    if (binding && binding.definition.digest !== definitionDigest) return false;
    const requestId = string('requestId');
    if (source.origin === 'execution-result' || requestId && !bindingKey) {
      if (phase === 'pending' && source.statusOnly !== true) return false;
      if (!requestId) return false;
      if (string('activityId') && string('activityId') !== activityId) return false;
      const records = options.learning.executionRecords;
      const record = await records?.read(input.identity, activityId, requestId);
      if (source.statusOnly !== true && !await allowsExecutionResult(activity, requestId,
        () => Promise.resolve(record ?? null))) return false;
      const query = record?.query
        ?? await options.learning.executions.read(input.identity, activityId, requestId);
      return !!query && query.requestId === requestId
        && (!string('executionRef') || query.executionRef === string('executionRef'))
        && (!string('inputDigest') || query.inputDigest === string('inputDigest'));
    }
    if (!binding) return false;
    const objectId = string('objectId'), contentId = string('contentId');
    if (!objectId || !contentId) return false;
    return (await options.learning.works.inspectVersion(input.identity, activityId, { objectId, contentId })).retained;
  }
  if (kind === 'experiment-reference') {
    if (phase === 'pending' || string('activityId') !== activityId) return false;
    const requestId = string('requestId');
    if (!requestId) return false;
    const records = options.learning.executionRecords;
    const record = await records?.read(input.identity, activityId, requestId);
    const query = record?.query ?? await options.learning.executions.read(input.identity, activityId, requestId);
    if (source.statusOnly !== true && !await allowsExecutionResult(activity, requestId,
      () => Promise.resolve(record ?? null))) return false;
    return !!query && query.requestId === requestId
      && (!string('executionRef') || query.executionRef === string('executionRef'))
      && (!string('inputDigest') || query.inputDigest === string('inputDigest'));
  }
  if (kind === 'pdf') {
    const readingId = string('readingId');
    if (!readingId) return false;
    return !!(await options.learning.pdf.reading(input.identity, activityId, readingId));
  }
  if (kind === 'personal-material') {
    const materialId = string('materialId'), sha256 = string('sha256');
    const version = Number(source.version);
    if (!materialId || !sha256 || !Number.isInteger(version) || version < 1) return false;
    const read = await options.learning.materials.readRange(input.identity, activityId, materialId, version, { start: 0, length: 1 });
    return read.materialId === materialId && read.version === version && read.sha256 === sha256;
  }
  if (kind === 'tool-evidence') return true;
  if (kind === 'tool-call') {
    const nested = source.source;
    if (nested && typeof nested === 'object' && !Array.isArray(nested))
      return reauthorizeHistorySource(options, input, activity, nested as Facts, phase, current);
    return false;
  }
  return false;
}
