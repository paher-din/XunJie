import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import { actionInputSchema, type ActionInput } from '@xunjie/contracts/action-intents';
import { activitySchema, type LearningActivity } from '@xunjie/contracts/learning-data';
import type { AgentTool, Facts, ScenarioInput, ToolCall, ToolContext } from '@xunjie/agent-runtime';
import type { TeachingToolScope } from '../../capabilities/tool-discovery/tool-types.js';
import { errored } from '../../capabilities/tool-support.js';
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
  executionOrigin?: ToolHostOptions['executionOrigin'];
  device?: ToolHostOptions['device'];
  environment?: ToolHostOptions['environment'];
}
export const workspaceFacts = (value: unknown): Facts => z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(value)));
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
  'read_teaching_artifact', 'generate_teaching_artifact']);
/** Stable names of the fixed workspace tool family; hosts use it for Skill allowed-tools consistency. */
export const workspaceToolNames: readonly string[] = [...workspaceTools];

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
  return definitions.map(definition => ({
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
}
