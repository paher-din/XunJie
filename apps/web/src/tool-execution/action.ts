import { acceptsState, matchesComponentState, componentStateSchema, componentStateName, manifestAlgorithm, manifestAlgorithmOperations,
  type ComponentBinding, type ComponentAnyManifest } from '@xunjie/contracts/components'
import { executionActionSchema, defaultExecutionLimits, type ExecutionAction, type ExecutionLimits, type ExecutionPlan, type CourseExecutionPlan } from '@xunjie/contracts/execution'
import { operationPlacement, teacherExecutionLimits, verifyTeacherExecutionPlan, type ExecutionPlacement } from './placement'
import type { ReliableWorkspace } from '../reliable-workspace'
import { actionScopeFromWorkspaceKey } from '../reliable-workspace/actions'

export const componentStateMediaType = 'application/vnd.xunjie.component-state+json'
export { canonical, digestOf } from './identity'
import { digestOf } from './identity'
const inputActivityId = (instanceId: string, key: string) => instanceId.slice(0, -(key.length + 1))
/** The instance state file is the only mutable input a run may cite; it is read, never guessed. */export function readComponentState(workspace: ReliableWorkspace, binding: ComponentBinding, instanceId: string) {
  const manifest = binding.definition.manifest
  const selected = workspace.snapshot().files.find(item => item.name === componentStateName(binding.key))
  const file = selected && structuredClone(selected)
  if (!file) return { file: undefined, contentId: null, content: manifest.initialState }
  const value = componentStateSchema.parse(JSON.parse(file.value))
  if (!matchesComponentState(binding, inputActivityId(instanceId, binding.key), file)) throw new Error('invalid-input')
  return { file, contentId: file.contentId, content: value.content }
}
/**
 * The one browser plan and limit set this adapter really honours. The component is told this and
 * the accepted command carries it, so what a view is promised cannot drift from what is enforced.
 */
export async function browserPlan(manifest: ComponentAnyManifest, operationId: string): Promise<ExecutionPlan> {
  return { planId: 'browser-job', planVersion: 1, location: 'browser', kind: 'job',
    planDigest: await digestOf({ planId: 'browser-job', planVersion: 1, componentId: manifest.componentId,
      componentVersion: manifest.version, operationId }) }
}
/** Declared ceiling, not a looser per-run guess: 5 s, 16 MiB algorithm memory, 1 MiB in/out,
 *  2 concurrent (queue 4). These are algorithm limits, not Chrome's total. */
export function browserLimits(manifest: ComponentAnyManifest,
  operation: { budgets: { timeMs: number; outputBytes: number } }): ExecutionLimits {
  const algorithm = manifestAlgorithm(manifest)
  if (!algorithm) throw new Error('capability-unavailable')
  return { timeMs: operation.budgets.timeMs, memoryPages: algorithm.memoryPages,
    inputBytes: defaultExecutionLimits.inputBytes, outputBytes: operation.budgets.outputBytes,
    concurrentJobs: defaultExecutionLimits.concurrentJobs, queuedJobs: defaultExecutionLimits.queuedJobs }
}

export function browserExecutionLimits(binding: ComponentBinding,
  operation: { operationId: string; budgets: { timeMs: number; outputBytes: number } }, plan?: CourseExecutionPlan) {
  const manifest = binding.definition.manifest
  if (!manifestAlgorithm(manifest)) throw new Error('capability-unavailable')
  return teacherExecutionLimits(browserLimits(manifest, operation), binding, operation.operationId, plan)
}

/**
 * One assembly for every legitimate run entry: the view and the workspace panel both cite the same
 * fixed basis, plan and limits. The component never supplies the basis it is being judged by.
 */
export async function executionAction(input: {
  workspace: ReliableWorkspace; binding: ComponentBinding; instanceId: string
  receiver: ExecutionAction['receiver']; operationId: string; parameters: unknown
  expectedContentId: string | null; requestId: string; placement?: ExecutionPlacement
}): Promise<ExecutionAction> {
  input = { ...input, binding: structuredClone(input.binding), receiver: structuredClone(input.receiver), parameters: structuredClone(input.parameters),
    placement: input.placement && structuredClone(input.placement) }
  const manifest = input.binding.definition.manifest
  const algorithm = manifestAlgorithm(manifest)
  const operations = manifestAlgorithmOperations(manifest)
  if (!operations || !algorithm) throw new Error('capability-unavailable')
  const operation = operations.find(item => item.operationId === input.operationId)
  if (!operation) throw new Error('capability-unavailable')
  if (!acceptsState(operation.parameters, input.parameters)) throw new Error('invalid-input')
  if (input.placement) {
    const decision = operationPlacement(input.binding, operation.operationId, 'job', input.placement)
    if (decision.location !== 'browser' || decision.owner !== 'device') throw new Error('capability-unavailable')
  }
  const state = readComponentState(input.workspace, input.binding, input.instanceId)
  if (state.contentId !== input.expectedContentId) throw new Error('conflict')
  const resources = [{ kind: 'entry' as const, resourceId: manifest.entry.resourceId, sha256: manifest.entry.sha256,
    byteLength: manifest.entry.byteLength, mediaType: manifest.entry.mediaType },
    { kind: 'algorithm' as const, resourceId: algorithm.resource.resourceId,
      sha256: algorithm.resource.sha256, byteLength: algorithm.resource.byteLength,
      mediaType: algorithm.resource.mediaType }]
  const scope = actionScopeFromWorkspaceKey(input.workspace.key)
  const limits = browserExecutionLimits(input.binding, operation, input.placement?.plan)
  await verifyTeacherExecutionPlan(input.binding, operation.operationId, 'browser', input.placement?.plan)
  return executionActionSchema.parse({ protocolVersion: 2, kind: 'execution', requestId: input.requestId, scope,
    receiver: input.receiver,
    execution: {
      instance: { instanceId: input.instanceId, key: input.binding.key, componentId: manifest.componentId,
        componentVersion: manifest.version, definitionDigest: input.binding.definition.digest, hostApiVersion: 1,
        stateVersion: manifest.stateVersion },
      operation: { operationId: operation.operationId, effect: operation.effect },
      parameters: input.parameters,
      basis: { works: state.file ? [state.file] : [], state: state.file ? { name: componentStateName(input.binding.key), contentId: state.file.contentId,
        sha256: await digestOf(JSON.parse(state.file.value)) } : null,
        expected: { stateContentId: input.expectedContentId }, resources },
      limits,
      plan: await browserPlan(manifest, operation.operationId),
      initiator: { kind: 'student', principalId: scope.principalId } } })
}
