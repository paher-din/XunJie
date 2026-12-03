import type { LearningActivity } from '@xunjie/contracts/learning-data'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { teachingSkillImportFailureSchema } from '@xunjie/contracts/agent-skills'

export function workspaceScope(namespace: string, activity: Pick<LearningActivity, 'identity' | 'activityId'>) {
  const { environmentId, spaceId, principalId } = activity.identity
  return JSON.stringify([namespace, environmentId, spaceId, principalId, activity.activityId])
}

/** Same-origin production endpoint; the server derives identity and checks the expected subject. */
export async function learningRequest(activity: LearningActivity, spaceKey: string, namespace: string,
  route: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
  return learningSubjectRequest(activity.identity, spaceKey, namespace, route, body, 30000, signal)
}
export function learningSubjectHeaders(identity: SpaceIdentity, spaceKey: string, namespace: string, teacher = false) {
  return { 'x-xj-space': spaceKey, 'x-xj-namespace': namespace, ...(teacher ? { 'x-xj-teacher-agent': '1' } : {}),
    'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.') }
}
export async function learningSubjectRequest(identity: SpaceIdentity, spaceKey: string, namespace: string,
  route: string, body?: unknown, timeoutMs = 30000, signal?: AbortSignal, teacher = false): Promise<unknown> {
  const response = await fetch('/api/learning/' + route, { method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'content-type': 'application/json', ...learningSubjectHeaders(identity, spaceKey, namespace, teacher) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) })
  let value: unknown
  try { value = await response.json() }
  catch { throw Object.assign(new Error('原服务返回了不完整响应。'), { code: response.ok ? 'corrupt' : 'unavailable' }) }
  if (!response.ok) {
    const failure = value as { error?: string }
    const skillFailure = teachingSkillImportFailureSchema.safeParse(value)
    throw Object.assign(new Error(failure?.error ?? 'unavailable'), { code: failure?.error ?? 'unavailable',
      ...(skillFailure.success ? { reason: skillFailure.data.reason } : {}) })
  }
  return value
}
