import { createCourseActivitySchema } from '@xunjie/contracts/courses'

export type PendingCourseRequest = { requestId: string; releaseId: string }

function read(key: string): PendingCourseRequest | null {
  const saved = localStorage.getItem(key)
  return saved ? createCourseActivitySchema.parse(JSON.parse(saved)) : null
}

export function courseRequest(scope: string, releaseId: string) {
  const current = read(scope + '.' + releaseId)
  if (current?.releaseId === releaseId) return current
  const legacy = read(scope)
  return legacy?.releaseId === releaseId ? legacy : null
}

export function pendingCourseRequests(scope: string) {
  const requests = new Map<string, PendingCourseRequest>()
  const legacy = read(scope)
  if (legacy) requests.set(legacy.releaseId, legacy)
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index)
    if (!key?.startsWith(scope + '.')) continue
    const request = read(key)
    if (request && key === scope + '.' + request.releaseId) requests.set(request.releaseId, request)
  }
  return [...requests.values()]
}

export function saveCourseRequest(scope: string, request: PendingCourseRequest) {
  localStorage.setItem(scope + '.' + request.releaseId, JSON.stringify(request))
}

export function removeCourseRequest(scope: string, request: PendingCourseRequest) {
  for (const key of [scope + '.' + request.releaseId, scope]) {
    if (read(key)?.requestId === request.requestId) localStorage.removeItem(key)
  }
}
