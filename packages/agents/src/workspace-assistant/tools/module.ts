import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import { actionInputSchema, type ActionInput } from '@xunjie/contracts/action-intents';
import { activitySchema, type LearningActivity } from '@xunjie/contracts/learning-data';
import type { AgentTool, Facts, ScenarioInput, ToolCall, ToolContext } from '@xunjie/agent-runtime';
import type { TeachingToolScope } from '../../capabilities/tool-discovery/tool-types.js';
import { completed, errored } from '../../capabilities/tool-support.js';
import { workspaceIndexQuerySchema, type IndexPassage, type WorkspaceIndexResult } from '@xunjie/contracts/workspace-material-index';
import type { MaterialSourceRef } from '@xunjie/contracts/personal-materials';
import { createTeachingTools } from './tools.js';
import type { TeachingToolData } from './tool-data.js';
import { workspaceOperationsAllowed } from '@xunjie/contracts/course-help';
import { teachingPublicArguments, workspaceOperationToolNames } from '../help-policy.js';

type ToolHostOptions = Parameters<typeof createTeachingTools>[0];
export interface WorkspaceToolOptions {
  /** The host resolves and authorizes the session's actual fixed workspace. */
  workspace(sessionId: string): Promise<LearningActivity>;
  learning: TeachingToolData;
  courses: ToolHostOptions['courses'];
  models?: ToolHostOptions['models'];
  studentFacts?: ToolHostOptions['studentFacts'];
  materialIndex?: {
    search(who: ScenarioInput['identity'], id: string, args: { query: string }, signal?: AbortSignal): Promise<WorkspaceIndexResult>;
    canRead(who: ScenarioInput['identity'], id: string, ref: MaterialSourceRef): Promise<boolean>;
  };
  executionOrigin?: ToolHostOptions['executionOrigin'];
  device?: ToolHostOptions['device'];
  environment?: ToolHostOptions['environment'];
}
export const workspaceFacts = (value: unknown): Facts => z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(value)));

/** Put each citation next to its evidence while keeping the original passage intact in the tool record. */
export function formatIndexExcerpt({ text, locator }: IndexPassage): string {
  if (locator.page) return `【第 ${locator.page} 页】${text}`;
  if (locator.slide) return `【第 ${locator.slide} 张幻灯片】${text}`;
  const first = locator.line ?? locator.paragraph;
  if (first === undefined) return text;
  const unit = locator.line !== undefined ? '行' : '段';
  const rows = text.replace(/\r?\n$/u, '').split(/\r?\n/u);
  // Group dense passages so that location labels leave room for all three hits in the tool feedback.
  const groupSize = Math.ceil(rows.length / 16);
  const excerpts: string[] = [];
  for (let index = 0; index < rows.length; index += groupSize) {
    const end = Math.min(index + groupSize, rows.length);
    const body = rows.slice(index, end).join('\n');
    if (!body.trim()) continue;
    const range = end === index + 1 ? String(first + index) : `${first + index}–${first + end - 1}`;
    excerpts.push(`【第 ${range} ${unit}】${body}`);
  }
  return excerpts.join('\n');
}

const subject = (value: LearningActivity['identity']) => canonicalDigest({ kind: value.kind,
  environmentId: value.environmentId, spaceId: value.spaceId, principalId: value.principalId });

export async function authorizedWorkspace(options: WorkspaceToolOptions, sessionId: string, identity: ScenarioInput['identity']) {
  const authorized = activitySchema.parse(await options.workspace(sessionId));
  if (subject(authorized.identity) !== subject(identity)) throw new StorageError('forbidden');
  const activity = await options.learning.open(identity, authorized.activityId);
  if (subject(activity.identity) !== subject(identity)
    || canonicalDigest(activity.course ?? null) !== canonicalDigest(authorized.course ?? null)) throw new StorageError('identity-conflict');
  if (activity.status !== 'open' || activity.course?.helpPolicy?.questions === 'disabled') throw new StorageError('forbidden');
  return activity;
}

const workspaceInputSchema = z.object({ inputId: z.uuid(), action: z.unknown() }).strict();
/** Scene data always comes from the authorized owner and the retained inputs the kernel selected for this Step. */
export async function resolveWorkspace(options: WorkspaceToolOptions, input: ScenarioInput) {
  const activity = await authorizedWorkspace(options, input.sessionId, input.identity);
  const stored = (input.sessionState.workspaceInputs ?? []) as unknown[];
  const selected = z.array(workspaceInputSchema).parse(stored);
  // Inputs without an action (answers, steering, continue, notification) are legitimate model-visible inputs;
  // the workspace basis stays the last validated action rather than being dropped or reconstructed per Step.
  if (!selected.length) throw new StorageError('invalid');
  const actions = selected.map(item => {
    const parsed = actionInputSchema.safeParse(item.action);
    if (!parsed.success) throw new StorageError('invalid');
    const action = parsed.data;
    const expected = { environmentId: input.identity.environmentId, spaceId: input.identity.spaceId,
      principalId: input.identity.principalId, activityId: activity.activityId };
    if (canonicalDigest(action.scope) !== canonicalDigest(expected) || action.receiver.kind !== 'question') throw new StorageError('forbidden');
    return { inputId: item.inputId, action };
  });
  const fixed = actions.at(-1)!;
  const unavailable = new Set<string>();
  for (const file of [...fixed.action.works, ...fixed.action.draft.bases]) {
    try {
      const storedFile = await options.learning.works.content(input.identity, activity.activityId, file.contentId);
      if (storedFile.objectId !== file.objectId || storedFile.value !== file.value || storedFile.encoding !== file.encoding
        || storedFile.kind !== file.kind || storedFile.mediaType !== file.mediaType) throw new StorageError('corrupt');
    } catch (error) {
      if (!(error instanceof StorageError) || !['missing', 'forbidden', 'unavailable', 'resource-gone'].includes(error.code)) throw error;
      unavailable.add(file.contentId);
    }
  }
  const unavailableReferences = new Set<string>();
  for (const reference of fixed.action.draft.references) {
    try {
      await options.learning.drafts.verifyReferences(input.identity, activity.activityId, {
        references: [reference], bases: fixed.action.draft.bases.filter(file =>
          'contentId' in reference.source && file.contentId === reference.source.contentId && !unavailable.has(file.contentId)),
      });
    } catch (error) {
      if (!(error instanceof StorageError) || !['missing', 'forbidden', 'unavailable', 'resource-gone'].includes(error.code)) throw error;
      unavailableReferences.add(reference.referenceId);
    }
  }
  const action = { ...fixed.action, works: fixed.action.works.filter(file => !unavailable.has(file.contentId)),
    draft: { ...fixed.action.draft, bases: fixed.action.draft.bases.filter(file => !unavailable.has(file.contentId)),
      references: fixed.action.draft.references.filter(ref => !unavailableReferences.has(ref.referenceId)) } };
  // A Session may have accepted v7 before the student submits a later v8 question.
  // Keep the earlier fixed work versions available for read-only re-authorization.
  const acceptedWorkActions = actions.map(entry => entry.action);
  return { activity, action, inputId: fixed.inputId, actions, acceptedWorkActions, unavailable, unavailableReferences };
}

function toolScope(ctx: ToolContext, workspace: { activity: LearningActivity; action: ActionInput;
  acceptedWorkActions?: readonly ActionInput[] }): TeachingToolScope {
  return { identity: ctx.identity, sessionId: ctx.sessionId, activity: workspace.activity, input: workspace.action,
    ...(workspace.acceptedWorkActions ? { acceptedWorkActions: workspace.acceptedWorkActions } : {}),
    runId: ctx.turnId, stepId: ctx.stepId, snapshotId: ctx.stepId, attemptId: ctx.toolCallId,
    ...(ctx.segmentId ? { segmentId: ctx.segmentId } : {}),
    assertDispatch: async () => { await ctx.assertActive(); } };
}
const workspaceTools = new Set(['read_work', 'read_reference', 'read_material', 'search_materials',
  'read_student_facts', 'read_result', 'execution_query', 'execution_stop', 'course_operation',
  'read_teaching_artifact', 'generate_teaching_artifact', 'read_pdf', 'read_pdf_text', 'find_pdf']);
/** Stable names of the fixed workspace tool family; hosts use it for Skill allowed-tools consistency. */
export const workspaceToolNames: readonly string[] = [...workspaceTools, 'search_workspace_index'];

/** Fixed workspace tools consumed by the kernel serial loop, with teaching permission and help-policy guards. */
export async function createWorkspaceTools(options: WorkspaceToolOptions, input: ScenarioInput): Promise<AgentTool[]> {
  const workspace = await resolveWorkspace(options, input);
  const host = createTeachingTools({ learning: () => options.learning, courses: options.courses,
    ...(options.models ? { models: options.models } : {}),
    ...(options.studentFacts ? { studentFacts: options.studentFacts } : {}),
    ...(options.executionOrigin ? { executionOrigin: options.executionOrigin } : {}),
    ...(options.device ? { device: options.device } : {}),
    ...(options.environment ? { environment: options.environment } : {}) });
  const scope = toolScope({ identity: input.identity, sessionId: input.sessionId, turnId: input.turnId, stepId: input.stepId,
    toolCallId: input.stepId, signal: new AbortController().signal, inputIds: input.inputIds, originInputId: null, visibleAnswerInputIds: [], assertActive: async () => {}, ask: async () => { throw new StorageError('forbidden'); } }, workspace);
  const definitions = host.definitions(scope).filter(definition => workspaceTools.has(definition.name)
    && (definition.name !== 'read_student_facts' || options.studentFacts)
    && (workspaceOperationsAllowed(workspace.activity.course?.helpPolicy)
      || !workspaceOperationToolNames.includes(definition.name)));
  const tools: AgentTool[] = definitions.map(definition => ({
    definition: definition.name !== 'read_student_facts' ? definition : { ...definition,
      inputSchema: { ...definition.inputSchema, required: ['scope'], properties: {
        ...(definition.inputSchema.properties as Record<string, unknown>),
        scope: { type: 'string', enum: ['current-activity', 'same-course'] } } } },
    supportsBackground: definition.name === 'course_operation',
    timeoutPolicy: definition.name === 'course_operation' ? 'business' : 'call',
    async execute(call: ToolCall, ctx: ToolContext) {
      // Ownership is re-checked at the actual call; origin Turn is tracking only, never a fence (PLAN 9).
      const current = await authorizedWorkspace(options, ctx.sessionId, ctx.identity);
      if (current.activityId !== workspace.activity.activityId || canonicalDigest(current.course ?? null) !== canonicalDigest(workspace.activity.course ?? null))
        throw new StorageError('identity-conflict');
      if (teachingPublicArguments(workspace.activity, call.input).rejectedByHelpPolicy)
        return errored('该工具参数违反课程帮助策略。');
      return host.execute(toolScope(ctx, workspace), call, ctx);
    },
  }));
  if (options.materialIndex) tools.push({
    definition: { name: 'search_workspace_index',
      description: '按含义检索当前工作区的课程资料和个人资料。查讲义、扫描 PDF、Word、幻灯片里的事实时使用。返回候选摘录、来源、位置和索引覆盖情况。',
      inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 500 } },
        required: ['query'], additionalProperties: false } },
    supportsBackground: false,
    async execute(call, ctx) {
      const current = await authorizedWorkspace(options, ctx.sessionId, ctx.identity);
      if (current.activityId !== workspace.activity.activityId) throw new StorageError('forbidden');
      await ctx.assertActive();
      const result = await options.materialIndex!.search(ctx.identity, current.activityId, workspaceIndexQuerySchema.parse(call.input), ctx.signal);
      const { hits, ...coverage } = result;
      const summary = { ...coverage, hits: hits.map(hit => ({ name: hit.source.label, method: hit.method, text: formatIndexExcerpt(hit) })) };
      return completed(JSON.stringify(summary), workspaceFacts({ ...result,
        source: { kind: 'workspace-index', activityId: current.activityId, references: hits.map(hit => hit.source) } }));
    },
  });
  return tools;
}
