import type { OwnedStorage } from '@xunjie/storage';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import type { AgentRuntimeOptions, AgentScenario, AgentTool, ContextCapabilityGroup, Facts, HistoryEntry, ModelGatewaySource, ScenarioInput, ToolContext } from '@xunjie/agent-runtime';
import { conversationHistory } from '@xunjie/agent-runtime';
import { resolveGateway } from '@xunjie/agent-runtime';
import type { AgentSession } from '@xunjie/contracts/agent-sessions';
import { sameAgentSubject, type AgentSessionPort } from '@xunjie/contracts/agent-service';
import type { TeachingSkillReference } from '@xunjie/contracts/agent-skills';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { PersonalProject } from '@xunjie/contracts/student-learning';
import { createStudentAssistant, type StudentAssistantOptions } from '@xunjie/agents/student-assistant/index';
import { createTeacherAssistant, teacherRequestsDraftSave } from '@xunjie/agents/teacher-assistant/index';
import { validateTeachingAnswer } from '@xunjie/agents';
import type { LearningToolsHost } from '@xunjie/agents/student-assistant/tools/learning-tools';
import { createWorkspaceAssistant, type WorkspaceAssistantOptions, type WorkspaceToolOptions } from '@xunjie/agents/workspace-assistant/index';
import type { AgentSessionApplicationHost, AgentSessionDirectory } from './agent-sessions.js';
import { createSessionRuntimeHost } from './session-runtime.js';
import { createWorkspaceAgentTasks, type WorkspaceTaskOwner } from './workspace-agent-tasks.js';
import { toolMaterial } from '@xunjie/agent-runtime/context';
import { type AgentPluginStore } from './agent-plugins.js';
import { activatePluginToolName, prepareAutomaticPlugins, type AutomaticPluginAssembly } from './automatic-plugins.js';
import { hostCommandTool } from './command-host.js';
import type { CommandSkillFile } from './command-directory.js';
import { pluginReferencesSchema } from '@xunjie/contracts/agent-plugins';
import { supportsComponentContracts } from '@xunjie/contracts/course-component-design';
import { actionInputSchema } from '@xunjie/contracts/action-intents';
import { sessionMessageMaterialSchema } from '@xunjie/contracts/session-materials';

/** Concrete scene ports per session: the product host builds real owner tools, not the kernel. */
export interface ProductAgentScene {
  selectTurnModel?: AgentScenario['selectTurnModel'];
  student?: LearningToolsHost;
  workspace?: WorkspaceToolOptions;
  /** A dependency host supplies the Step's tool set from the data owner. */
  tools?(input: ScenarioInput): Promise<readonly AgentTool[]>;
  pluginTools?: AgentScenario['pluginTools'];
  documents?: readonly AgentTool[];
  documentsForInput?(input: ScenarioInput): readonly AgentTool[];
  materialSearchOwner?: StudentAssistantOptions['materialSearchOwner'];
  skills?: readonly AgentTool[];
  contextExtension?(input: ScenarioInput): Promise<string | undefined>;
  studentProfileMaterials?: WorkspaceAssistantOptions['studentProfileMaterials'];
  homeStudentProfiles?: StudentAssistantOptions['studentProfiles'];
  experimentMaterials?(input: ScenarioInput): Promise<readonly import('@xunjie/agent-runtime').ContextMaterial[]>;
  project?(identity: SpaceIdentity, activityId: string): Promise<PersonalProject | null>;
}
/** Fixed target facts the host permission hook needs before any inspected data is returned. */
export interface ProductAgentInspectionTarget {
  session: AgentSession;
  /** The exact Attempt/Turn/Step selected from the persisted snapshot, never a client claim. */
  attempt: { attemptId: string; stepId: string; turnId: string };
  /** Course activities proven by this Attempt's accepted materials, history and tool receipts. */
  activityIds: readonly string[];
  /** Course-level sources that have no activity link (for example a course material citation). */
  courseIds: readonly string[];
}
const recordOf = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
function collectInspectionSource(scope: { activityIds: Set<string>; courseIds: Set<string> }, value: unknown) {
  const source = recordOf(value);
  if (!source) return;
  if (typeof source.activityId === 'string') scope.activityIds.add(source.activityId);
  if (typeof source.courseId === 'string') scope.courseIds.add(source.courseId);
  const nestedScope = recordOf(source.scope);
  if (nestedScope && typeof nestedScope.activityId === 'string') scope.activityIds.add(nestedScope.activityId);
  // Tool receipts wrap the original fixed source under `source`; material lists carry
  // individual fixed references whose activity/course identity is equally enforceable.
  if (source.kind === 'tool-call') collectInspectionSource(scope, source.source);
  for (const key of ['references', 'items']) for (const value of Array.isArray(source[key]) ? source[key] as unknown[] : []) {
    const item = recordOf(value);
    collectInspectionSource(scope, item?.source ?? value);
  }
}
function collectInspectionSources(scope: { activityIds: Set<string>; courseIds: Set<string> }, values: unknown) {
  for (const value of Array.isArray(values) ? values : []) {
    const item = recordOf(value);
    collectInspectionSource(scope, item?.source ?? value);
  }
}
function collectInspectionMaterials(scope: { activityIds: Set<string>; courseIds: Set<string> }, values: unknown) {
  for (const value of Array.isArray(values) ? values : []) {
    const item = recordOf(value);
    // A failed/denied material can echo a client-provided activity id without proving access.
    if (!item || !['included', 'reference-only'].includes(String(item.readState))) continue;
    collectInspectionSource(scope, item.source);
  }
}
function inspectionScope(session: AgentSession, snapshot: Awaited<ReturnType<AgentSessionPort['sessionSnapshot']>>,
  step: { stepId: string; turnId: string; snapshot: Record<string, unknown> }, attemptId: string) {
  const scope = { activityIds: new Set<string>(), courseIds: new Set<string>() };
  // A workspace Session is itself fixed to one course activity. A home Session must prove
  // its link from the exact Attempt's accepted materials/history, never from raw client input
  // activity ids or the whole Session's unrelated Turns.
  if (session.workspace) scope.activityIds.add(session.workspace.activityId);
  const attemptContexts = recordOf(step.snapshot.attemptContexts);
  const assembly = recordOf(attemptContexts?.[attemptId]) ?? recordOf(step.snapshot.context);
  collectInspectionMaterials(scope, assembly?.materials);
  collectInspectionSources(scope, assembly?.historySources);
  for (const call of snapshot.toolCalls) {
    if (call.stepId !== step.stepId || call.attemptId !== attemptId) continue;
    collectInspectionSources(scope, toolMaterial(call).map(material => material.source));
  }
  return { activityIds: [...scope.activityIds].sort(), courseIds: [...scope.courseIds].sort() };
}
/** A prior Turn may be replayed inside the native request; it must fit the same approved scope. */
function priorTurnsWithinScope(session: AgentSession, snapshot: Awaited<ReturnType<AgentSessionPort['sessionSnapshot']>>,
  targetStepId: string, targetScope: { activityIds: readonly string[]; courseIds: readonly string[] }) {
  const targetIndex = snapshot.steps.findIndex(step => step.stepId === targetStepId);
  if (targetIndex < 0) return false;
  const activityIds = new Set(targetScope.activityIds), courseIds = new Set(targetScope.courseIds);
  for (const step of snapshot.steps.slice(0, targetIndex)) {
    const attempts = snapshot.attempts.filter(item => item.stepId === step.stepId);
    if (!attempts.length) return false;
    for (const attempt of attempts) {
      const scope = inspectionScope(session, snapshot, step, attempt.attemptId);
      if (!scope.activityIds.length && !scope.courseIds.length) return false;
      if (scope.activityIds.some(activityId => !activityIds.has(activityId))
        || scope.courseIds.some(courseId => !courseIds.has(courseId))) return false;
    }
  }
  return true;
}
export interface ProductAgentOptions {
  plugins?: AgentPluginStore;
  storage: OwnedStorage;
  directory: AgentSessionDirectory;
  models: ModelGatewaySource;
  validateTeacherMaterials?: Parameters<typeof createSessionRuntimeHost>[0]['validateTeacherMaterials'];
  teacherScene?(session: AgentSession): AgentScenario | Promise<AgentScenario>;
  budgetForSession?: AgentRuntimeOptions['budgetForSession'];
  authorize(identity: SpaceIdentity): Promise<void>;
  /** The trusted host checks the actor and this exact target; the kernel never weakens it. */
  authorizeInspection?(identity: SpaceIdentity, target: ProductAgentInspectionTarget): Promise<void>;
  /** Host-only trusted directory read; absent for standalone hosts that do not own the data. */
  inspectSession?(sessionId: string): Promise<AgentSession>;
  scene(session: AgentSession): Promise<ProductAgentScene>;
  taskOwner?: WorkspaceTaskOwner;
  /** The host's own observation cadence for terminal task facts; foreground only uses observe. */
  taskPollMs?: number;
  remote?(session: AgentSession): Promise<AgentSessionPort>;
  deleted?(session: AgentSession): Promise<void>;
  readOnly?: boolean;
  workspaceRequest?: AgentSessionApplicationHost['workspaceRequest'];
  /** Data root for this host's command directories. The tool is omitted where no sandbox exists. */
  commandRoot?: string;
  /** Resolves an authorized, fixed Skill for the calling Step. */
  commandSkillFiles?(request: { input: ScenarioInput; context: ToolContext; skill: TeachingSkillReference;
    toolNames: string[] }): Promise<readonly CommandSkillFile[]>;
}

const pdfContinuation = { id: 'pdf-continuation', description: '继续读取或定位 PDF 的文字与页面',
  toolNames: ['read_pdf_text', 'read_pdf_images', 'find_pdf'], afterTools: ['read_pdf'] };
const historySearch = { id: 'workspace-history', description: '查找学生自己的工作区对话原文',
  toolNames: ['search_workspace_history'] };
const capabilityGroups = {
  'student-assistant': [historySearch],
  'workspace-assistant': [pdfContinuation],
  'teacher-assistant': [pdfContinuation],
  'teacher-home-assistant': [pdfContinuation],
} satisfies Record<AgentSession['scenario'], readonly ContextCapabilityGroup[]>;

function hasFixedPdf(input: ScenarioInput) {
  const context = (input.originInput ?? input.resumedInput)?.context;
  if (!context) return false;
  if (Array.isArray(context.materials) && context.materials.some(value => sessionMessageMaterialSchema.safeParse(value).data?.kind === 'pdf'))
    return true;
  const action = actionInputSchema.safeParse(context.action).data;
  return action?.draft.references.some(({ source }) => source.kind === 'pdf-region' || source.kind === 'pdf-text') ?? false;
}

/** Both product hosts assemble scenes here and inject concrete tools into the shared kernel loop. */
export function createProductAgent(options: ProductAgentOptions) {
  const lazyCapabilities = process.env['XUNJIE_CONTEXT_LAZY_CAPABILITIES'] === '1';
  const scenes = new Map<string, Promise<AgentScenario>>();
  const factories = {
    async 'teacher-assistant'(session: AgentSession) {
      return options.teacherScene?.(session) ?? createTeacherAssistant();
    },
    async 'teacher-home-assistant'(session: AgentSession) {
      if (!options.teacherScene) throw new Error('missing-teacher-home-scene');
      return options.teacherScene(session);
    },
    async 'student-assistant'(session: AgentSession) {
      const parts = await options.scene(session);
      if (!parts.student && !parts.tools) throw new Error('missing-student-scene');
      const scene = createStudentAssistant({ ...(parts.student ? { learning: parts.student } : {}),
        ...(parts.tools ? { tools: parts.tools } : {}),
        ...(parts.documents ? { documents: parts.documents } : {}), ...(parts.skills ? { skills: parts.skills } : {}),
        ...(parts.documentsForInput ? { documentsForInput: parts.documentsForInput } : {}),
        ...(parts.materialSearchOwner ? { materialSearchOwner: parts.materialSearchOwner } : {}),
        ...(parts.experimentMaterials ? { experimentMaterials: parts.experimentMaterials } : {}),
        ...(parts.homeStudentProfiles ? { studentProfiles: parts.homeStudentProfiles } : {}),
        ...(parts.contextExtension ? { contextExtension: parts.contextExtension } : {}) });
      return { ...scene, ...(parts.pluginTools ? { pluginTools: parts.pluginTools.bind(parts) } : {}) };
    },
    async 'workspace-assistant'(session: AgentSession) {
      const parts = await options.scene(session);
      if (!parts.workspace) throw new Error('missing-workspace-scene');
      const scene = createWorkspaceAssistant({ ...parts.workspace, ...(parts.tools ? { tools: parts.tools } : {}),
        ...(parts.documents ? { documents: parts.documents } : {}), ...(parts.skills ? { skills: parts.skills } : {}),
        ...(parts.contextExtension ? { contextExtension: parts.contextExtension } : {}),
        ...(parts.studentProfileMaterials ? { studentProfileMaterials: parts.studentProfileMaterials } : {}),
        ...(parts.project ? { project: parts.project } : {}) });
      return { ...scene, ...(parts.selectTurnModel ? { selectTurnModel: parts.selectTurnModel } : {}),
        ...(parts.pluginTools ? { pluginTools: parts.pluginTools.bind(parts) } : {}) };
    },
  } satisfies Record<AgentSession['scenario'], (session: AgentSession) => Promise<AgentScenario>>;
  function build(session: AgentSession): Promise<AgentScenario> {
    let pending = scenes.get(session.sessionId);
    if (!pending) {
      pending = factories[session.scenario](session);
      scenes.set(session.sessionId, pending);
      void pending.catch(() => { if (scenes.get(session.sessionId) === pending) scenes.delete(session.sessionId); });
    }
    return pending;
  }
  async function sceneFor(identity: SpaceIdentity, sessionId: string) {
    return build(await options.directory.read(identity, sessionId));
  }
  const stepTools = new WeakMap<ScenarioInput, ReturnType<typeof prepareTools>>();
  async function prepareTools(input: ScenarioInput): Promise<AutomaticPluginAssembly> {
    const session = await options.directory.read(input.identity, input.sessionId);
    const scene = await build(session);
    const tools = [...await scene.tools(input)];
    const origin = input.originInput ?? input.resumedInput;
    if (!input.textOnlyModel && options.commandRoot) {
      const { commandSkillFiles } = options;
      const component = (session.scenario === 'teacher-home-assistant' || session.scenario === 'teacher-assistant')
        && origin?.context.componentWorkspace && pluginReferencesSchema.safeParse(origin.context.pluginRefs).data
          ?.some(ref => ref.pluginId === 'teacher-component-design' && supportsComponentContracts(ref.version))
        ? { inputId: origin.inputId, history: conversationHistory(input.sessionState) } : undefined;
      const command = hostCommandTool(options.commandRoot, commandSkillFiles && (async (context, skill) => {
        if (context.sessionId !== input.sessionId || context.turnId !== input.turnId || context.stepId !== input.stepId
          || !sameAgentSubject(context.identity, input.identity)) throw new StorageError('forbidden');
        const toolNames = (await toolsFor(input)).tools.map(tool => tool.definition.name);
        return commandSkillFiles({ input, context, skill, toolNames });
      }), component);
      if (command) tools.push(command);
    }
    if (!options.plugins || input.textOnlyModel) return { tools, plugins: [], skillOnly: [] };
    const refs = origin?.context.pluginRefs;
    const provide = scene.pluginTools?.bind(scene, input);
    const taskTools = session.scenario === 'teacher-assistant' && session.courseId && provide
      ? [teacherRequestsDraftSave(origin?.text ?? '') ? 'save_task_design' : 'prefill_task_design'] : [];
    const plugins = Array.isArray(refs) && refs.length ? await options.plugins.resolve(session.identity, refs, session.scenario,
      origin?.hostContext?.pluginDigests) : [];
    const scoped = plugins.map(entry => {
      const item = entry.item;
      if (!item || !item.manifest.tools.includes('save_task_design') || session.scenario !== 'teacher-assistant') return entry;
      const keys = [...item.manifest.tools.filter(key => key !== 'save_task_design'), ...taskTools];
      return { ...entry, item: { ...item, manifest: { ...item.manifest, tools: keys,
        hooks: item.manifest.hooks.filter(hook => keys.includes(hook.tool)) } } };
    });
    const skillOnly = (await options.plugins.enabled(session.identity, session.scenario))
      .filter(item => item.manifest.skills.length > 0
        && !scoped.some(({ item: selected }) => selected?.manifest.id === item.manifest.id));
    return prepareAutomaticPlugins(tools, input, session.scenario, options.plugins,
      async () => { await options.directory.read(input.identity, input.sessionId); }, { keys: taskTools, provide }, scoped, skillOnly);
  }
  function toolsFor(input: ScenarioInput) {
    let pending = stepTools.get(input);
    if (!pending) {
      pending = prepareTools(input);
      stepTools.set(input, pending);
    }
    return pending;
  }
  const dispatcher: AgentScenario = { id: 'product', version: 1,
    async selectTurnModel(input, selection, signal) {
      const scene = await sceneFor(input.identity, input.sessionId);
      return scene.selectTurnModel?.(input, selection, signal);
    },
    async context(input) {
      const session = await options.directory.read(input.identity, input.sessionId);
      const scene = await build(session);
      const prepared = await scene.context(input);
      const origin = input.originInput ?? input.resumedInput;
      const assembly = origin ? await toolsFor(input) : undefined;
      const candidates = assembly?.candidates;
      const selected = input.textOnlyModel ? [] : assembly?.plugins ?? [];
      const declared = selected.map(({ ref, item, missingTools }) => ({ ...ref,
        available: !!item && (!missingTools.length || !!item.manifest.skills.length),
        ...(item ? { name: item.manifest.name, skills: item.manifest.skills, tools: item.manifest.tools, missingTools,
          ...(missingTools.length ? { mode: 'skills' } : {}) } : {}) }));
      const skillOnly = input.textOnlyModel ? [] : assembly?.skillOnly ?? [];
      const plugins = input.textOnlyModel && origin?.context.pluginRefs
        ? pluginReferencesSchema.parse(origin.context.pluginRefs).map(ref => ({ ...ref, available: false }))
        : [...declared, ...skillOnly.filter(item => !declared.some(entry => entry.pluginId === item.manifest.id))
          .map(item => ({ pluginId: item.manifest.id, version: item.manifest.version, name: item.manifest.name,
            skills: item.manifest.skills, available: true, mode: 'skills' as const }))];
      const facts: Facts = { ...(scene.modelFacts ? scene.modelFacts(prepared.facts) : prepared.facts) };
      if (plugins.length) facts.plugins = plugins;
      if (candidates) facts.pluginCandidates = candidates;
      const pluginToolNames = new Set(selected.flatMap(({ item, missingTools }) => item && !missingTools.length
        ? item.manifest.tools : []));
      return { ...prepared, facts,
        ...(origin && plugins.length ? { historyScope: canonicalDigest({ scene: prepared.historyScope ?? null, inputId: origin.inputId, plugins }) } : {}),
        ...(candidates?.length ? { system: prepared.system + '\n工具和插件目录是能力摘要。按需用 activate_plugin 启用相关候选，再读取插件 Skill。' } : {}),
        ...(lazyCapabilities ? { capabilityGroups: capabilityGroups[session.scenario].map(group => ({ ...group,
          eager: (group.id === pdfContinuation.id && hasFixedPdf(input)) || group.toolNames.some(name => pluginToolNames.has(name)) })) } : {}) };
    },
    async tools(input) { return (await toolsFor(input)).tools; },
    async messageImages(input, contexts, route) {
      return (await sceneFor(input.identity, input.sessionId)).messageImages?.(input, contexts, route);
    },
    async authorizeHistory(input, history) {
      const scene = await sceneFor(input.identity, input.sessionId);
      const origin = input.originInput ?? input.resumedInput;
      const pluginStore = options.plugins;
      const isPluginTool = (name: unknown) => name === 'plugin_skill_read' || name === activatePluginToolName;
      const usesPlugin = history.some(entry => isPluginTool(entry.toolName) || entry.sources?.some(({ source }) =>
        source.kind === 'tool-call' && isPluginTool(source.toolName)));
      const preparedTools = pluginStore && usesPlugin && origin ? await toolsFor(input) : undefined;
      const canRead = preparedTools?.canReadAutomatic ?? pluginStore?.canRead;
      const active = (await Promise.all([
        ...(preparedTools?.plugins ?? []).map(async entry => entry.item && await canRead?.(input.identity, entry.item).catch(() => false)
          ? [entry.item] : []),
        ...(preparedTools?.skillOnly ?? []).map(async item => await canRead?.(input.identity, item).catch(() => false)
          ? [item] : []),
      ])).flat();
      const scoped = history.flatMap(entry => {
        if (entry.toolName === activatePluginToolName && (entry.turnId !== input.turnId || !active.length)) return [];
        const sources = entry.sources?.filter(({ source }) => {
          if (source.kind !== 'tool-call' ||
            (source.toolName !== 'plugin_skill_read' && source.toolName !== activatePluginToolName)) return true;
          const detail = recordOf(source.source);
          const kind = source.toolName === activatePluginToolName ? 'plugin-activation' : 'plugin-skill';
          return detail?.kind === kind && detail.inputId === origin?.inputId
            && active.some(item => item.manifest.id === detail.pluginId && item.manifest.version === detail.version);
        });
        if (entry.toolName === 'plugin_skill_read' && (entry.turnId !== input.turnId
          || !active.length || (entry.toolOutcome === 'success' && !sources?.some(({ source }) =>
            source.kind === 'tool-call' && source.toolName === 'plugin_skill_read')))) return [];
        // Derived replies and summaries may contain the restricted text too.
        return sources?.length === entry.sources?.length ? [entry] : [];
      });
      if (!scene.authorizeHistory) return scoped;
      return [...await scene.authorizeHistory(input, scoped)];
    },
    async validateAnswer(presentation, answer) {
      if (presentation.source === '任务设计插件') return validateTeachingAnswer(presentation, answer);
      // Student and workspace scenes validate teaching answers identically; any built scene suffices.
      for (const pending of scenes.values()) { const scene = await pending.catch(() => null); if (scene?.validateAnswer) return scene.validateAnswer(presentation, answer); }
    },
    async compactionFor(input) { return (await sceneFor(input.identity, input.sessionId)).compaction; },
  };
  let tasks: ReturnType<typeof createWorkspaceAgentTasks> | undefined;
  const host = createSessionRuntimeHost({ storage: options.storage, directory: options.directory,
    prepareInputContext: session => async context => {
      const refs = pluginReferencesSchema.parse(context.pluginRefs ?? []);
      if (!options.plugins || !refs.length) return session.scenario === 'teacher-assistant' ? { hostContext: {} as Facts } : undefined;
      const pluginDigests = await options.plugins.pin(session.identity, refs, session.scenario);
      return { hostContext: { pluginDigests }, overrides: { pluginRefs: refs.map(ref =>
        Object.hasOwn(pluginDigests, ref.pluginId) ? { ...ref, version: pluginDigests[ref.pluginId]!.version } : ref) } };
    },
    ...(options.validateTeacherMaterials ? { validateTeacherMaterials: options.validateTeacherMaterials } : {}),
    authorize: options.authorize, scenario: dispatcher, gateway: options.models, budgetForSession: options.budgetForSession,
    ...(options.readOnly ? { readOnly: options.readOnly } : {}),
    ...(options.remote ? { remote: options.remote } : {}), ...(options.deleted ? { deleted: options.deleted } : {}),
    ...(options.workspaceRequest ? { workspaceRequest: options.workspaceRequest } : {}),
    ...(options.taskOwner ? {
      taskFacts: { relevant: (input, consumed) => tasks!.taskFacts.relevant(input, consumed) },
      taskCancellation: { listNonTerminal: (s, t) => tasks!.taskCancellation.listNonTerminal(s, t),
        cancel: (s, t) => tasks!.taskCancellation.cancel(s, t),
        cancelCall: (s, t, c, r) => tasks!.taskCancellation.cancelCall!(s, t, c, r) },
    } : {}) });
  if (options.taskOwner) tasks = createWorkspaceAgentTasks({ storage: options.storage, owner: options.taskOwner,
    ...(options.taskPollMs ? { pollMs: options.taskPollMs } : {}),
    registerNotification: (identity, sessionId, originTurnId, fact) =>
      host.runtime.registerNotification(identity, sessionId, originTurnId, fact) });
  async function inspect(identity: SpaceIdentity, sessionId: string, target: { attemptId?: string; turnId?: string; stepId?: string }) {
    if (!options.authorizeInspection || !options.inspectSession) throw new StorageError('forbidden');
    // Trusted metadata lookup happens before any actor-scoped directory read. A regular student
    // route can never reach this method: the host exposes it only through the inspection port.
    const session = await options.inspectSession(sessionId);
    if (session.deleted) throw new StorageError('forbidden');
    if (session.owner.target.environmentId !== options.storage.owner.environmentId
      || session.owner.target.serviceId !== options.storage.owner.serviceId) throw new StorageError('forbidden');
    // Read the fixed runtime facts with the target's own identity, never the inspector's. This is
    // the same immutable snapshot a normal read would use and performs no model or tool action.
    const snapshot = await host.local.sessionSnapshot(session.identity, sessionId);
    const attempt = snapshot.attempts.filter(item => (!target.attemptId || item.attemptId === target.attemptId)
      && (!target.stepId || item.stepId === target.stepId)
      && (!target.turnId || snapshot.steps.find(step => step.stepId === item.stepId)?.turnId === target.turnId)).at(-1);
    // Do not distinguish a non-existent target from a private one before the host hook runs.
    if (!attempt) throw new StorageError('forbidden');
    const step = snapshot.steps.find(item => item.stepId === attempt.stepId);
    if (!step) throw new StorageError('corrupt');
    // The host-level permission hook receives the exact Attempt identity and evidence drawn
    // only from that Turn/Attempt. A whole-Session activity can never authorize a private one.
    const scope = inspectionScope(session, snapshot, step, attempt.attemptId);
    if (!scope.activityIds.length && !scope.courseIds.length) throw new StorageError('forbidden');
    await options.authorizeInspection(identity, { session,
      attempt: { attemptId: attempt.attemptId, stepId: step.stepId, turnId: step.turnId }, ...scope });
    await options.authorize(identity);
    const attemptContexts = step.snapshot.attemptContexts as Record<string, unknown> | undefined;
    const assembly = attemptContexts?.[attempt.attemptId] as {
      materials?: { sourceId: string; label: string; source: Facts; readState: string }[];
      historySources?: HistoryEntry['sources'];
    } | undefined;
    if (!assembly?.materials || !assembly.historySources) throw new StorageError('unavailable');
    const calls = 'purpose' in assembly && assembly.purpose === 'compaction'
      ? [] : snapshot.toolCalls.filter(call => call.stepId === step.stepId && call.attemptId === attempt.attemptId);
    const receipts: HistoryEntry[] = [...assembly.historySources, ...assembly.materials.filter(material =>
      material.readState === 'included' || material.readState === 'reference-only'), ...calls.flatMap(toolMaterial)]
      .map((source, index) => ({ id: 'inspection:' + index, version: 1, role: 'user', text: '', sources: [source] }));
    const workspaceInputs = snapshot.inputs.flatMap(item => {
      const action = item.input.context.action;
      return item.state === 'adopted' && action ? [{ inputId: item.inputId, action }] : [];
    });
    if (receipts.length) {
      // Current course withdrawal, prediction gates and home-session isolation are rechecked
      // under the target's own fixed identity; the inspector's authority is never substituted.
      const allowed = await dispatcher.authorizeHistory!({ identity: session.identity, sessionId, turnId: step.turnId,
        stepId: step.stepId, inputIds: [], sessionState: { workspaceInputs } }, receipts);
      const surviving = new Set(allowed.map(entry => entry.id));
      if (!receipts.every(entry => surviving.has(entry.id))) throw new StorageError('forbidden');
    }
    const requestInScope = priorTurnsWithinScope(session, snapshot, step.stepId, scope);
    const gateway = await resolveGateway(options.models, session.identity, sessionId);
    if (!gateway.checks.readRecorded) throw new StorageError('unavailable');
    const modelResult = requestInScope && attempt.requestRef
      ? await gateway.checks.readRecorded(session.identity, attempt.attemptId) : null;
    const request = modelResult ? await gateway.checks.requestPayload(session.identity, attempt.attemptId) : null;
    const capacities = step.snapshot.attemptCapacities as Record<string, unknown> | undefined;
    return { version: 1 as const, sessionId, turnId: step.turnId, stepId: step.stepId, attemptId: attempt.attemptId,
      assembly: requestInScope ? assembly : null, attempt, capacity: capacities?.[attempt.attemptId] ?? null,
      request: requestInScope ? request : null, result: requestInScope ? modelResult : null,
      ...(!requestInScope ? { redaction: { assembly: 'mixed-session-history', request: 'mixed-session-history',
        result: 'mixed-session-history', tools: 'mixed-session-history', citations: 'mixed-session-history' }, tools: [], citations: [] } : {
        tools: calls.map(call => ({ toolCallId: call.toolCallId, name: call.name, state: call.state, result: call.result })),
        citations: calls.filter(call => call.name === 'cite_source').flatMap(call => {
        const value = call.result?.kind === 'completed' && call.result.data && typeof call.result.data === 'object'
          && !Array.isArray(call.result.data) ? call.result.data.citation as Record<string, unknown> | undefined : undefined;
        return value ? [value] : [];
        }) }) };
  }
  return { ...host,
    inspect,
    observe: () => tasks?.observe() ?? Promise.resolve(),
    materials: async (identity: SpaceIdentity, sessionId: string) => {
      const session = await options.directory.read(identity, sessionId);
      const parts = await options.scene(session);
      if (!parts.student) throw new Error('missing-student-scene');
      return parts.student;
    } };
}
