import type { ActionInput } from '@xunjie/contracts/action-intents';
import type { ComponentBinding } from '@xunjie/contracts/components';
import { componentStateName } from '@xunjie/contracts/components';
import type { LearningActivity, WorkFile } from '@xunjie/contracts/learning-data';
import { predictionResultsHidden } from '@xunjie/contracts/course-help';
import { aluCaseDraftSchema, aluCaseFromAction, aluResultAllowedBeforeSubmission, sameAluInputs } from '@xunjie/contracts/alu-learning';
import { anyExecutionActionSchema } from '@xunjie/contracts/execution';
import type { ExecutionRecord } from '@xunjie/contracts/execution-records';
import { z } from 'zod';

export type PredictionPhase = 'not-required' | 'free-observation' | 'pending' | 'submitted';

function aluBindings(activity: LearningActivity): ComponentBinding[] {
  return (activity.course?.components ?? []).filter(binding => binding.definition.manifest.formatVersion === 3
    && binding.definition.manifest.runtime.adapterId === 'icarus-alu');
}

function v4PredictionBindings(activity: LearningActivity): ComponentBinding[] {
  return (activity.course?.components ?? []).filter(binding => {
    const manifest = binding.definition.manifest;
    return manifest.formatVersion === 4 && Boolean(manifest.execution || manifest.agentInterface?.stateViews?.some(view => view.redactInPredictionGate));
  });
}

function fixedState(files: readonly WorkFile[], binding: ComponentBinding): WorkFile | undefined {
  const name = componentStateName(binding.key);
  return files.find(file => file.name === name && file.kind === 'state' && file.encoding === 'json');
}

/**
 * Stage is derived from the fixed action's own files, never from a mutable browser head.
 * A live policy means the student is doing free experimentation; a held case without a
 * fixed request id is still an unsubmitted prediction.
 */
export function predictionPhase(activity: LearningActivity, input: ActionInput): PredictionPhase {
  if (!predictionResultsHidden(activity.course?.helpPolicy)) return 'not-required';
  const alu = aluBindings(activity);
  const v4 = v4PredictionBindings(activity);
  if (!alu.length && !v4.length) return 'not-required';
  const files = [...input.works, ...input.draft.bases];
  for (const binding of alu) {
    const file = fixedState(files, binding);
    if (!file) continue;
    try {
      const state = JSON.parse(file.value) as { content?: Record<string, unknown> };
      const content = state.content ?? {};
      if (content.feedbackPolicy === 'live') return 'free-observation';
      if (content.feedbackPolicy === 'hold' && typeof content.caseRequestId === 'string' && content.caseRequestId)
        return 'submitted';
    } catch {
      // A damaged state is not evidence that a prediction was submitted.
    }
  }
  for (const binding of v4) {
    const file = fixedState(files, binding);
    if (!file) continue;
    try {
      const state = JSON.parse(file.value) as { content?: Record<string, unknown> };
      const content = state.content ?? {};
      if (content.predictionSubmitted === true) return 'submitted';
    } catch {
      // Damaged component state leaves prediction unsubmitted.
    }
  }
  return 'pending';
}

export function resultsHidden(phase: PredictionPhase): boolean {
  return phase === 'pending';
}

export async function capturedPrediction(activity: LearningActivity, input: ActionInput,
  read: (requestId: string) => Promise<ExecutionRecord | null>) {
  for (const binding of aluBindings(activity)) {
    const file = fixedState(input.works, binding);
    if (!file) continue;
    try {
      const content = JSON.parse(file.value).content;
      if (content?.feedbackPolicy !== 'hold') continue;
      const requestId = z.uuid().parse(content.caseRequestId);
      const record = await read(requestId);
      if (!record || record.requestId !== requestId) continue;
      const action = anyExecutionActionSchema.parse(JSON.parse(record.actionText));
      if (action.protocolVersion !== 3 || action.requestId !== requestId || action.scope.activityId !== activity.activityId
        || action.scope.environmentId !== activity.identity.environmentId || action.scope.spaceId !== activity.identity.spaceId
        || action.scope.principalId !== activity.identity.principalId || action.execution.instance.key !== binding.key
        || action.execution.instance.definitionDigest !== binding.definition.digest) continue;
      const capture = aluCaseFromAction(action);
      const controls = Object.fromEntries(['A', 'B', 'M', 'S', 'Cin'].map(key => [key, content[key]]));
      if (!capture || !sameAluInputs(controls, capture.inputs)
        || JSON.stringify(capture.draft) !== JSON.stringify(aluCaseDraftSchema.parse(JSON.parse(content.caseDraft)))) continue;
      return { record, action, capture };
    } catch { continue; }
  }
  return null;
}

export async function authorizedPredictionPhase(activity: LearningActivity, input: ActionInput,
  read?: (requestId: string) => Promise<ExecutionRecord | null>): Promise<PredictionPhase> {
  const inferred = predictionPhase(activity, input);
  if (inferred !== 'submitted') return inferred;
  if (v4PredictionBindings(activity).some(binding => {
    const file = fixedState([...input.works, ...input.draft.bases], binding);
    try { return file && JSON.parse(file.value)?.content?.predictionSubmitted === true; } catch { return false; }
  })) return inferred;
  if (!aluBindings(activity).length) return 'pending';
  return read && await capturedPrediction(activity, input, read) ? inferred : 'pending';
}

/** Result visibility is also bounded by the original command's stage. */
export async function allowsExecutionResult(activity: LearningActivity, requestId: string,
  read?: (requestId: string) => Promise<ExecutionRecord | null>): Promise<boolean> {
  if (!predictionResultsHidden(activity.course?.helpPolicy)) return true;
  const alu = aluBindings(activity);
  const v4 = v4PredictionBindings(activity);
  if (!alu.length && !v4.length) return true;
  if (!read) return false;
  try {
    const record = await read(requestId);
    if (!record || record.requestId !== requestId) return false;
    const action = anyExecutionActionSchema.parse(JSON.parse(record.actionText));
    if (action.requestId !== requestId || action.scope.activityId !== activity.activityId) return false;
    const binding = v4.find(item => item.key === action.execution.instance.key);
    if (!binding) return action.protocolVersion === 3 && alu.some(item => item.key === action.execution.instance.key)
      && aluResultAllowedBeforeSubmission(action, activity.course?.helpPolicy);
    if (action.execution.instance.definitionDigest !== binding.definition.digest) return false;
    const stateFile = action.execution.basis.works.find(w => w.name === componentStateName(binding.key));
    if (!stateFile) return false;
    const parsed = JSON.parse(stateFile.value) as { content?: Record<string, unknown> };
    const content = parsed.content ?? {};
    return content.predictionSubmitted === true || (action.protocolVersion === 3 && !!aluCaseFromAction(action));
  } catch { return false; }
}
