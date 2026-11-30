import type { SessionSubject } from '../product/agent-sessions'
import { LearningReadCache } from '../product/learning-read-cache'
import { TeacherLibraryClient, type TeacherLibraryList } from './teacher-library'

/**
 * 资料库的读缓存按「学校身份 + 课程」隔离。列表先给内存快照，网络只负责随后校准；
 * 上传、编辑、手动刷新会丢弃快照并强制校准，避免下一次打开又回到一句“正在读取”。
 */
const cache = new LearningReadCache(16)
const LIST = 'list'
const scopeOf = (subject: SessionSubject, courseId: string) => JSON.stringify([subject.namespace, subject.spaceKey,
  subject.identity.environmentId, subject.identity.spaceId, subject.identity.principalId, courseId])

export const peekLibraryList = (subject: SessionSubject, courseId: string) =>
  cache.peek<TeacherLibraryList>(scopeOf(subject, courseId), LIST)

export function readLibraryList(subject: SessionSubject, courseId: string, client: TeacherLibraryClient, maxAgeMs = 20000) {
  return cache.read(scopeOf(subject, courseId), LIST, () => client.list(), { maxAgeMs })
}

export function storeLibraryList(subject: SessionSubject, courseId: string, list: TeacherLibraryList) {
  cache.set(scopeOf(subject, courseId), LIST, list)
}

export function forgetLibraryList(subject: SessionSubject, courseId: string) {
  cache.drop(scopeOf(subject, courseId), LIST)
}

/** 课程打开或页签悬停时预热；失败静默，错误留给页签自己展示。 */
export function warmLibraryList(subject: SessionSubject, courseId: string) {
  return readLibraryList(subject, courseId, new TeacherLibraryClient(subject, courseId)).catch(() => undefined)
}
