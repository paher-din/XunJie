import type { SessionSubject } from '../product/agent-sessions'
import type { PreviewFile, RelativePreviewAsset } from '../product/file-preview/file-kind'
import { LearningReadCache } from '../product/learning-read-cache'
import { TeacherLibraryClient, type TeacherLibraryItem, type TeacherLibraryList } from './teacher-library'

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

export type LibraryFileSnapshot = { file: PreviewFile; assets: RelativePreviewAsset[] }

/**
 * 文件 blob 按 itemId + version 单独缓存：版本号变了就是另一份内容，旧键自然失效。
 * 列表缓存不存 blob；这里也不把 50MB 上限的文件无限留在内存里，按总字节数和条数双重淘汰。
 */
const FILE_BUDGET_BYTES = 64 * 1024 * 1024
const FILE_LIMIT = 8
const fileCache = new Map<string, LibraryFileSnapshot & { key: string; scope: string; bytes: number }>()
const fileKeyOf = (subject: SessionSubject, courseId: string, item: Pick<TeacherLibraryItem, 'itemId' | 'version'>) =>
  JSON.stringify([scopeOf(subject, courseId), 'file', item.itemId, item.version])
const bytesOf = (snapshot: LibraryFileSnapshot) =>
  snapshot.file.blob.size + snapshot.assets.reduce((total, asset) => total + asset.blob.size, 0)

export function peekLibraryFile(subject: SessionSubject, courseId: string, item: Pick<TeacherLibraryItem, 'itemId' | 'version'>) {
  const key = fileKeyOf(subject, courseId, item)
  const entry = fileCache.get(key)
  if (!entry) return undefined
  fileCache.delete(key); fileCache.set(key, entry)
  return { file: entry.file, assets: entry.assets }
}

export function storeLibraryFile(subject: SessionSubject, courseId: string, item: Pick<TeacherLibraryItem, 'itemId' | 'version'>,
  snapshot: LibraryFileSnapshot) {
  const key = fileKeyOf(subject, courseId, item)
  fileCache.delete(key)
  fileCache.set(key, { ...snapshot, key, scope: scopeOf(subject, courseId), bytes: bytesOf(snapshot) })
  let total = [...fileCache.values()].reduce((sum, entry) => sum + entry.bytes, 0)
  while (fileCache.size > FILE_LIMIT || total > FILE_BUDGET_BYTES) {
    const oldest = fileCache.keys().next().value
    if (!oldest) break
    const entry = fileCache.get(oldest)
    fileCache.delete(oldest)
    total -= entry?.bytes ?? 0
  }
}

export function forgetLibraryFiles(subject: SessionSubject, courseId: string) {
  const scope = scopeOf(subject, courseId)
  for (const [key, entry] of fileCache) {
    // 只清理同一学校身份 + 课程的文件，不影响另一个课程刚读过的预览。
    if (entry.scope === scope) fileCache.delete(key)
  }
}

/** 课程打开或页签悬停时预热；失败静默，错误留给页签自己展示。 */
export function warmLibraryList(subject: SessionSubject, courseId: string) {
  return readLibraryList(subject, courseId, new TeacherLibraryClient(subject, courseId)).catch(() => undefined)
}
