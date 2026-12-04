import type { SessionSubject } from '../product/agent-sessions'
import { LearningReadCache } from '../product/learning-read-cache'
import { normalizeDraft, normalizeFields, TaskDesignClient, type PublishedDesign,
  type ReleaseDesignResult, type ReleaseVersion, type TaskDraft } from './task-design'

export type OpenedDesign = { release: PublishedDesign | null; draft: TaskDraft | null; versions: ReleaseVersion[] }
export type CachedDesign = { value: OpenedDesign; updatedAt: number }

/**
 * 任务设计的读缓存按「学校身份 + 课程」隔离。列表与单份设计都先给缓存快照，
 * 网络只负责随后校准；写操作结束后由调用方回写或作废对应条目。
 */
const cache = new LearningReadCache(24)
const LIST = 'list'
const scopeOf = (subject: SessionSubject, courseId: string) => JSON.stringify([subject.namespace, subject.spaceKey,
  subject.identity.environmentId, subject.identity.spaceId, subject.identity.principalId, courseId])
const designPath = (openId: string) => 'design:' + openId
export function invalidateTaskDesign(subject: SessionSubject, courseId: string, draftId: string, taskId?: string) {
  const scope = scopeOf(subject, courseId)
  cache.drop(scope, LIST)
  cache.drop(scope, designPath(draftId))
  if (taskId && taskId !== draftId) cache.drop(scope, designPath(taskId))
}

export const peekTaskList = (subject: SessionSubject, courseId: string) =>
  cache.peek<TaskDraft[]>(scopeOf(subject, courseId), LIST)

export function readTaskList(subject: SessionSubject, courseId: string, client: TaskDesignClient, maxAgeMs = 20000) {
  return cache.read(scopeOf(subject, courseId), LIST,
    () => client.request<TaskDraft[]>({ action: 'list' }).then(items => items.map(normalizeDraft)), { maxAgeMs })
}

/** 课程一打开就预热列表；重复调用复用同一个在途请求。 */
export function warmTaskList(subject: SessionSubject, courseId: string) {
  return readTaskList(subject, courseId, new TaskDesignClient(subject, courseId))
}

export const peekDesign = (subject: SessionSubject, courseId: string, openId: string) =>
  cache.peek<CachedDesign>(scopeOf(subject, courseId), designPath(openId))

export function readDesign(subject: SessionSubject, courseId: string, openId: string, published: boolean,
  client: TaskDesignClient, maxAgeMs = 15000) {
  return cache.read<CachedDesign>(scopeOf(subject, courseId), designPath(openId), async () => {
    const value: OpenedDesign = published
      ? await client.request<ReleaseDesignResult>({ action: 'releaseDesign', taskId: openId }).then(result => ({
        release: { ...result.selected, fields: normalizeFields(result.selected.fields) },
        draft: result.draft ? normalizeDraft(result.draft) : null,
        versions: result.versions,
      }))
      : await client.request<TaskDraft>({ action: 'read', draftId: openId }).then(draft => ({
        release: null, draft: normalizeDraft(draft), versions: [],
      }))
    return { value, updatedAt: Date.now() }
  }, { maxAgeMs })
}

/** 保存成功后让当前打开的设计与列表都反映这次写入，不必再等一次读取。 */
export function storeDesign(subject: SessionSubject, courseId: string, openId: string, value: OpenedDesign) {
  cache.set(scopeOf(subject, courseId), designPath(openId), { value, updatedAt: Date.now() } satisfies CachedDesign)
}

export function storeTaskList(subject: SessionSubject, courseId: string, drafts: TaskDraft[]) {
  cache.set(scopeOf(subject, courseId), LIST, drafts)
}

export function storeDraftInList(subject: SessionSubject, courseId: string, draft: TaskDraft) {
  const scope = scopeOf(subject, courseId)
  const list = cache.peek<TaskDraft[]>(scope, LIST)
  if (!list) return
  cache.set(scope, LIST, [draft, ...list.filter(item => item.draftId !== draft.draftId
    && (!draft.taskId || item.taskId !== draft.taskId))])
}

/** 发布后旧草稿与旧读取都失效；否则再次打开会先画出已经发布过的编辑稿。 */
export function forgetPublishedDraft(subject: SessionSubject, courseId: string, openId: string, taskId: string) {
  const scope = scopeOf(subject, courseId)
  cache.drop(scope, designPath(openId))
  const list = cache.peek<TaskDraft[]>(scope, LIST)
  if (list) cache.set(scope, LIST, list.filter(item => item.draftId !== openId && item.taskId !== taskId))
}
