import type { TeacherDraftFields } from './task-design-types'
import { teacherMaterialFileLimit, teacherMaterialChunkBytes } from '@xunjie/contracts/teacher-library'
import { teacherDesignCommandSchema, teacherDesignEditorSignature, teacherDesignFieldsSignature } from '@xunjie/contracts/teacher-agent'
import type { SessionSubject } from '../product/agent-sessions'
import { learningSubjectRequest } from '../product/learningTransport'

export type { TeacherDraftFields, PublicMaterial } from './task-design-types'
export { teacherDesignEditorSignature, teacherDesignFieldsSignature }
export interface TaskDraft {
  draftId: string; revision: number; courseId: string; updatedAt: string
  taskId?: string; baseReleaseId?: string; fields: TeacherDraftFields
  requiresChecklistUpgrade?: boolean
}
export interface ReleaseSettings { scope: 'course' | 'selected'; studentIds?: string[]; deadlineAt?: string }
export interface ReleaseVersion {
  releaseId: string; publishedAt: string; title: string; isCurrent: boolean
}
export interface PublishedDesign {
  taskId: string; releaseId: string; publishedAt: string; isCurrent: boolean
  fields: TeacherDraftFields; settings: ReleaseSettings
}
export interface ReleaseDesignResult {
  taskId: string; currentReleaseId: string; versions: ReleaseVersion[]
  selected: PublishedDesign; draft: TaskDraft | null
}
export interface ReleasePreview extends ReleaseSettings {
  draftId: string; revision: number
  previewId: string; requestId: string; candidateReleaseId: string; blocking: string[]
  fields: TeacherDraftFields; visibleMaterialTitles?: string[]
  componentPreparation?: { state: string; detail: string }[]
}
export interface Publication { taskId: string; releaseId: string; publishedAt: string }
export interface DraftPublicationState { preview: ReleasePreview; result: Publication | null }
export interface RosterStudent { principalId: string; name: string }
export const emptyDraftFields = (): TeacherDraftFields => ({ title: '', summary: '', requirements: '', objectives: [],
  checklist: [], publicMaterials: [], assessment: '',
  helpPolicy: { version: 1, questions: 'allowed', scope: 'course', workspaceOps: 'allowed', answers: 'full' } })

export function normalizeFields(fields: TeacherDraftFields): TeacherDraftFields {
  const checklist = fields.checklist ?? fields.objectives.filter(text => text.trim())
    .map(text => ({ itemId: crypto.randomUUID(), text }))
  return { ...fields, objectives: checklist.map(item => item.text), checklist, publicMaterials: fields.publicMaterials ?? [] }
}
export function normalizeDraft(draft: TaskDraft): TaskDraft {
  return { ...draft, requiresChecklistUpgrade: draft.fields.checklist === undefined,
    fields: { ...normalizeFields(draft.fields), helpPolicy: { ...draft.fields.helpPolicy,
      scope: 'course',
      workspaceOps: draft.fields.helpPolicy.workspaceOps ?? 'allowed',
      answers: draft.fields.helpPolicy.answers ?? 'full' } } }
}
export function designError(reason: unknown) {
  const code = (reason as { code?: string })?.code
  if (code === 'conflict') return '草稿或发布状态已变化，请返回任务列表重新读取；当前输入仍保留。'
  if (code === 'forbidden') return '当前账号没有此课程的管理权限。'
  if (code === 'incompatible') return '当前学校服务版本与任务设计不兼容，请更新服务后重试。'
  if (code === 'invalid') return '内容或发布设置不符合要求，请检查后重试。'
  return '操作尚未确认，请重试。当前输入仍保留。'
}

export class TaskDesignClient {
  private pending = new Map<string, string>()
  constructor(readonly subject: SessionSubject, readonly courseId: string) {}
  async request<T>(command: object): Promise<T> {
    const { identity, spaceKey, namespace } = this.subject
    try {
      return await learningSubjectRequest(identity, spaceKey, namespace, 'teacher-task-design', { courseId: this.courseId, command },
        30000, undefined, true) as T
    } catch (reason) {
      if ((reason as { code?: string }).code === 'invalid') {
        const action = (command as { action?: string }).action
        if (action === 'releaseDesign') {
          throw Object.assign(new Error('任务发布读取协议不兼容。'), { code: 'incompatible', cause: reason })
        }
        if (action === 'sendFeedback' && teacherDesignCommandSchema.safeParse(command).success) {
          throw Object.assign(new Error('学校未接受当前版本的作业反馈。'), { code: 'incompatible', cause: reason })
        }
      }
      throw reason
    }
  }
  /** A failed response must reuse its request ID, including when the mutation already reached the school. */
  async mutate<T>(command: object): Promise<T> {
    const key = JSON.stringify(command)
    const requestId = this.pending.get(key) ?? crypto.randomUUID()
    this.pending.set(key, requestId)
    const value = await this.request<T>({ ...command, requestId })
    this.pending.delete(key)
    return value
  }
}

export const UPLOAD_CHUNK_SIZE = teacherMaterialChunkBytes
export interface DraftUpload {
  file: File; uploadId: string; offset: number; requestId: string
}
export function draftUpload(file: File): DraftUpload {
  return { file, uploadId: crypto.randomUUID(), offset: 0, requestId: crypto.randomUUID() }
}

export async function encodeUploadPart(file: File, offset: number, end: number) {
  const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer())
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(binary)
}

/** At most one chunk is in flight. Offset and requestId advance only after an acknowledged write. */
export async function uploadDraftFile(client: TaskDesignClient, draftId: string, upload: DraftUpload,
  onProgress: (offset: number) => void) {
  if (!upload.file.size || upload.file.size > teacherMaterialFileLimit) throw new Error('文件大小不符合要求。')
  do {
    const end = Math.min(upload.offset + UPLOAD_CHUNK_SIZE, upload.file.size)
    const complete = end === upload.file.size
    const result = await client.request<{ offset: number; material?: import('./task-design-types').PublicMaterial }>({
      action: 'uploadChunk', requestId: upload.requestId, draftId, uploadId: upload.uploadId,
      title: upload.file.name, mediaType: upload.file.type || 'application/octet-stream',
      offset: upload.offset, contentBase64: await encodeUploadPart(upload.file, upload.offset, end), complete,
    })
    if (result.offset !== end || (complete && !result.material)) throw new Error('Invalid upload acknowledgement')
    upload.offset = end
    upload.requestId = crypto.randomUUID()
    onProgress(end)
    if (complete) return result.material!
  } while (upload.offset < upload.file.size)
  throw new Error('Incomplete upload')
}
