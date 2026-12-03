import {
  teacherLibraryContentSchema, teacherLibraryListSchema, teacherLibraryMutationSchema,
  teacherLibrarySelectionSchema, teacherLibraryUploadReplySchema, teacherMaterialChunkBytes,
  teacherMaterialFileLimit, type TeacherLibraryCommand, type TeacherLibraryItem,
} from '@xunjie/contracts/teacher-library'
import type { SessionSubject } from '../product/agent-sessions'
import { learningSubjectRequest } from '../product/learningTransport'
import { encodeUploadPart, type DraftUpload } from './task-design'

export type { TeacherLibraryItem, TeacherLibraryList } from '@xunjie/contracts/teacher-library'
type Version = Pick<TeacherLibraryItem, 'itemId' | 'version'>
type Update = Pick<Extract<TeacherLibraryCommand, { action: 'update' }>, 'title' | 'targetTaskId' | 'text' | 'url'>

export function libraryError(reason: unknown) {
  switch ((reason as { code?: string })?.code) {
    case 'forbidden': return '当前账号没有此课程的资料管理权限。'
    case 'conflict': return '资料版本或归属已变化，请重新读取后再操作。'
    case 'missing': return '未找到这份资料，请重新读取资料库。'
    case 'corrupt': return '资料校验失败，请重新读取。'
    case 'invalid': return '资料内容或归属无效，请检查后重试。'
    default: return '课程资料暂时无法读取，请检查连接后重试。'
  }
}

const corrupt = () => Object.assign(new Error('Invalid library response'), { code: 'corrupt' })
export const itemVersion = ({ itemId, version }: Version) => ({ itemId, version })

export class TeacherLibraryClient {
  constructor(readonly subject: SessionSubject, readonly courseId: string) {}
  private send(command: TeacherLibraryCommand, signal?: AbortSignal) {
    const { identity, spaceKey, namespace } = this.subject
    return learningSubjectRequest(identity, spaceKey, namespace, 'teacher-library', { courseId: this.courseId, command },
      30000, signal, true)
  }
  async list(signal?: AbortSignal) {
    return teacherLibraryListSchema.parse(await this.send({ action: 'list' }, signal))
  }
  async read(item: TeacherLibraryItem, signal?: AbortSignal, onProgress?: (loaded: number) => void) {
    const parts: Uint8Array<ArrayBuffer>[] = []
    let offset = 0
    onProgress?.(0)
    do {
      const part = teacherLibraryContentSchema.parse(await this.send({ action: 'read', ...itemVersion(item), offset }, signal))
      const bytes = Uint8Array.from(atob(part.contentBase64), ch => ch.charCodeAt(0))
      const end = offset + bytes.length
      if (part.itemId !== item.itemId || part.version !== item.version || part.offset !== offset ||
        part.byteLength !== item.byteLength || end > item.byteLength ||
        (part.nextOffset === null ? end !== item.byteLength : !bytes.length || end >= item.byteLength || part.nextOffset !== end)) throw corrupt()
      parts.push(bytes)
      onProgress?.(end)
      if (part.nextOffset === null) break
      offset = part.nextOffset
    } while (true)
    const blob = new Blob(parts, { type: item.mediaType })
    if (item.sha256) {
      const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
      if (Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('') !== item.sha256) throw corrupt()
    }
    return blob
  }
  async add(material: { title: string; text: string } | { title: string; url: string }, targetTaskId: string | null,
    requestId: string, confirmDuplicate = false) {
    const options = { targetTaskId, requestId, confirmDuplicate }
    return teacherLibraryMutationSchema.parse(await this.send('text' in material
      ? { action: 'addText', ...material, ...options } : { action: 'addLink', ...material, ...options }))
  }
  /** 只把分片传上去，最后一片也不收尾；提交时由 upload() 补一个空分片落成资料。 */
  async stage(upload: DraftUpload, targetTaskId: string | null, onProgress: (offset: number) => void) {
    const { file } = upload
    if (!file.size || file.size > teacherMaterialFileLimit) throw Object.assign(new Error('File size'), { code: 'invalid' })
    while (upload.offset < file.size) {
      const end = Math.min(upload.offset + teacherMaterialChunkBytes, file.size)
      const result = teacherLibraryUploadReplySchema.parse(await this.send({
        action: 'uploadChunk', requestId: upload.requestId, uploadId: upload.uploadId, offset: upload.offset,
        targetTaskId, title: file.name, mediaType: file.type || 'application/octet-stream',
        contentBase64: await encodeUploadPart(file, upload.offset, end), complete: false, confirmDuplicate: false,
      }))
      if (result.offset !== end || result.item || result.duplicate) throw corrupt()
      upload.offset = end
      upload.requestId = crypto.randomUUID()
      onProgress(end)
    }
  }
  async upload(upload: DraftUpload, targetTaskId: string | null, onProgress: (offset: number) => void,
    confirmDuplicate = false, replace?: Version & { title: string }) {
    const { file } = upload
    if (!file.size || file.size > teacherMaterialFileLimit) throw Object.assign(new Error('File size'), { code: 'invalid' })
    while (upload.offset < file.size) {
      const end = Math.min(upload.offset + teacherMaterialChunkBytes, file.size)
      const complete = end === file.size
      const result = teacherLibraryUploadReplySchema.parse(await this.send({
        action: 'uploadChunk', requestId: upload.requestId, uploadId: upload.uploadId, offset: upload.offset,
        targetTaskId, title: replace?.title ?? file.name, mediaType: file.type || 'application/octet-stream',
        contentBase64: await encodeUploadPart(file, upload.offset, end), complete, confirmDuplicate,
        ...(replace ? itemVersion(replace) : {}),
      }))
      if (result.offset !== end || complete !== !!(result.item || result.duplicate)) throw corrupt()
      if (result.duplicate) return result
      upload.offset = end
      onProgress(end)
      if (complete) return result
      upload.requestId = crypto.randomUUID()
    }
    // 分片已经在暂存阶段传完：补一个空分片收尾，服务端拼装并落成资料。
    const result = teacherLibraryUploadReplySchema.parse(await this.send({
      action: 'uploadChunk', requestId: upload.requestId, uploadId: upload.uploadId, offset: file.size,
      targetTaskId, title: replace?.title ?? file.name, mediaType: file.type || 'application/octet-stream',
      contentBase64: '', complete: true, confirmDuplicate,
      ...(replace ? itemVersion(replace) : {}),
    }))
    if (result.offset !== file.size || !(result.item || result.duplicate)) throw corrupt()
    return result
  }
  async update(item: Version, changes: Update, requestId: string) {
    return teacherLibraryMutationSchema.parse(await this.send({ action: 'update', ...itemVersion(item), ...changes, requestId }))
  }
  move(item: Version, targetTaskId: string | null, requestId: string) {
    return this.update(item, { targetTaskId }, requestId)
  }
  async remove(item: Version, requestId: string) {
    return teacherLibraryMutationSchema.parse(await this.send({ action: 'delete', ...itemVersion(item), requestId }))
  }
  async select(item: TeacherLibraryItem, targetTaskId: string, requestId: string) {
    const selected = teacherLibrarySelectionSchema.parse(await this.send({
      action: 'select', ...itemVersion(item), targetTaskId, requestId,
    }))
    if (selected.itemId !== item.itemId || selected.version !== item.version || selected.material.title !== item.title) throw corrupt()
    const material = selected.material
    if ('assetId' in material) {
      if (material.byteLength !== item.byteLength || (item.sha256 && material.sha256 !== item.sha256) ||
        (material.sourceLibraryItemId && (material.sourceLibraryItemId !== item.itemId || material.sourceLibraryVersion !== item.version))) throw corrupt()
      // Earlier file snapshots carried their source only in the selection envelope.
      return { ...material, sourceLibraryItemId: selected.itemId, sourceLibraryVersion: selected.version }
    }
    return material
  }
}
