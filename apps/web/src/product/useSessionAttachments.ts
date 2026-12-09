import { useEffect, useRef, useState } from 'react'
import type { AgentInput } from '@xunjie/contracts/agent-runtime'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import { MODEL_MESSAGE_IMAGE_LIMIT, modelMessageImagesSchema, type ModelMessageImage } from '@xunjie/contracts/model-connections'
import type { AgentSessionsClient } from './agent-sessions'
import { useViewPolling } from './useViewPolling'
import { sessionError } from './useAgentSession'
import { clearStoredComposerDraft, migrateComposerDraft, teacherTargetKey, type useSessionDraft } from './session-drafts'
import { sessionDraftSkillsKey, type useSessionDraftSkills } from './session-draft-skills'
import { learningSubjectRequest } from './learningTransport'
import { isAgentImage, uploadAgentImage, useAgentImagePreviews, type AgentImageSource } from '../reliable-workspace/agent-images'
import { protectSessionUpload, deliverSessionUpload, sessionUploads, readySessionMaterial, sessionMaterialVersion,
  type SessionMaterialUpload } from './session-materials'
import type { PromptFiles } from './ProductPromptInput'

const imageDraftKey = (scope: string, sessionId: string) => 'xj.agent-image-draft.' + JSON.stringify([scope, sessionId])
function readImageDraft(scope: string, sessionId?: string): ModelMessageImage[] {
  if (!sessionId) return []
  try { return modelMessageImagesSchema.parse(JSON.parse(localStorage.getItem(imageDraftKey(scope, sessionId)) ?? '[]')) }
  catch { return [] }
}
function writeImageDraft(scope: string, sessionId: string, images: ModelMessageImage[]) {
  const key = imageDraftKey(scope, sessionId)
  if (images.length) localStorage.setItem(key, JSON.stringify(images))
  else localStorage.removeItem(key)
}

const materialDraftKey = (scope: string, sessionId: string) => 'xj.agent-material-draft.' + JSON.stringify([scope, sessionId])
function readMaterialDraft(scope: string, sessionId?: string): string[] {
  if (!sessionId) return []
  try {
    const value: unknown = JSON.parse(localStorage.getItem(materialDraftKey(scope, sessionId)) ?? '[]')
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []
  } catch { return [] }
}

function materialReference(item: SessionMaterialUpload, sessionId: string) {
  const kind = item.kind === 'pdf' ? 'pdf' : 'personal-material'
  const fixed = sessionMaterialVersion(item)
  return { kind, scope: { kind: 'session' as const, sessionId }, objectId: item.input.documentId ?? item.input.materialId,
    requestId: item.input.requestId, ...(fixed ? { version: fixed.version, sha256: fixed.sha256 } : {}) }
}

export function useSessionAttachments({ client, sessionId, scope, viewActive, writable, busy, setBusy, setError, composer, skills, onSession }: {
  client: AgentSessionsClient
  sessionId: string | undefined
  scope: string
  viewActive: boolean
  writable: boolean
  busy: boolean
  setBusy(value: boolean): void
  setError(value: string): void
  composer: ReturnType<typeof useSessionDraft>
  skills: ReturnType<typeof useSessionDraftSkills>
  onSession(session: AgentSession): void
}) {
  const { identity, spaceKey, namespace, teacherCourseId, teacherHome } = client.subject
  const viewKey = scope + ':' + sessionId
  const route = useRef(viewKey); route.current = viewKey
  const lastSession = useRef(sessionId)
  const alive = useRef(true)
  const attaching = useRef(false)
  const [uploads, setUploads] = useState<SessionMaterialUpload[]>([])
  const [materialDraft, setMaterialDraft] = useState(() => ({ sessionId, ids: readMaterialDraft(client.scope, sessionId) }))
  const selectedMaterials = materialDraft.sessionId === sessionId ? materialDraft.ids : []
  const [localFiles, setLocalFiles] = useState<{ id: string; sessionId: string | undefined; file: AgentImageSource; failed: boolean }[]>([])
  const pendingFiles = localFiles.filter(item => item.sessionId === sessionId)
  const [imageDraft, setImageDraft] = useState(() => ({ sessionId, images: readImageDraft(client.scope, sessionId) }))
  const images = imageDraft.sessionId === sessionId ? imageDraft.images : []
  const imagePreviews = useAgentImagePreviews(client.scope, images)
  /** A local upload keeps its UUID for its whole life. Server keys change before the upload is ready. */
  const uploadStableIds = useRef(new Map<string, string>())
  const imageStableIds = useRef(new Map<string, string>())
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({})
  /** Invalidates async list snapshots that started before a newer local upload state existed. */
  const uploadRevision = useRef(0)
  /** 附件在输入框里的顺序；本地上传与落位后的服务端记录共用同一个稳定 id。 */
  const itemOrder = useRef(new Map<string, number>())
  const nextOrder = useRef(0)
  const ensureOrder = (id: string) => {
    const current = itemOrder.current.get(id)
    if (current !== undefined) return current
    const order = nextOrder.current++
    itemOrder.current.set(id, order)
    return order
  }
  const forgetProgress = (id: string) => setUploadProgress(previous => {
    if (previous[id] === undefined) return previous
    const next = { ...previous }
    delete next[id]
    return next
  })
  function updateMaterialDraft(id: string, update: (ids: string[]) => string[]) {
    const ids = update(readMaterialDraft(client.scope, id))
    const key = materialDraftKey(client.scope, id)
    if (ids.length) localStorage.setItem(key, JSON.stringify(ids))
    else localStorage.removeItem(key)
    if (alive.current && route.current === viewKey && id === sessionId) setMaterialDraft({ sessionId: id, ids })
  }
  function clearSentAttachments(id: string, context: AgentInput['context']) {
    const materials = Array.isArray(context.materials) ? context.materials : []
    const sent = new Set(materials.flatMap(item => item && typeof item === 'object' && 'requestId' in item &&
      typeof item.requestId === 'string' ? [item.requestId] : []))
    if (sent.size) updateMaterialDraft(id, ids => ids.filter(key => !sent.has(key)))
    const parsed = modelMessageImagesSchema.safeParse(context.messageImages ?? [])
    if (!parsed.data?.length) return
    const imageIds = new Set(parsed.data.map(image => image.imageId))
    const remaining = readImageDraft(client.scope, id).filter(image => !imageIds.has(image.imageId))
    writeImageDraft(client.scope, id, remaining)
    if (alive.current && route.current === viewKey && id === sessionId) setImageDraft({ sessionId: id, images: remaining })
  }
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    const previous = lastSession.current
    lastSession.current = sessionId
    uploadRevision.current += 1
    // 首条消息从「无会话」进入新会话时，刚保护成功的上传不应被这次切换清空；
    // 只有真正换到另一个会话（或回到新对话）才丢弃上一会话的记录。
    if (previous && previous !== sessionId) setUploads([])
    setUploadProgress({})
    setMaterialDraft({ sessionId, ids: readMaterialDraft(client.scope, sessionId) })
    setImageDraft({ sessionId, images: readImageDraft(client.scope, sessionId) })
  }, [client, sessionId])
  useViewPolling(async () => {
    if (!sessionId) return
    const revision = uploadRevision.current
    try {
      const items = await sessionUploads(client, sessionId)
      if (alive.current && route.current === viewKey && revision === uploadRevision.current) {
        // A poll can start after protect but before the server list contains the optimistic record.
        // Never let that older snapshot remove an upload that is still becoming ready.
        setUploads(current => {
          const keys = new Set(items.map(item => item.key))
          const optimistic = current.filter(item => !readySessionMaterial(item) && !keys.has(item.key))
          return optimistic.length ? [...items, ...optimistic] : items
        })
      }
    } catch (cause) { if (alive.current && route.current === viewKey) setError(sessionError(cause)) }
  }, viewKey + ':materials', 10000, !!sessionId && viewActive)
  async function ensureSession() {
    if (sessionId) return sessionId
    const key = 'xj.agent-material-session.' + scope
    const raw = localStorage.getItem(key), input = raw ? JSON.parse(raw) : { requestId: crypto.randomUUID(), sessionId: crypto.randomUUID(),
      ...(teacherCourseId ? { scenario: 'teacher-assistant', courseId: teacherCourseId, teacherTaskId: client.subject.teacherTaskKey }
        : teacherHome ? { scenario: 'teacher-home-assistant' } : { scenario: 'student-assistant' }) }
    localStorage.setItem(key, JSON.stringify(input))
    let value: AgentSession
    try { value = await client.read(input.sessionId) } catch (cause) { if ((cause as { code?: string }).code !== 'missing') throw cause; value = await client.create(input) }
    if (value.state !== 'ready') value = await client.create(input)
    return value.sessionId
  }
  async function uploadMaterial(id: string, record: SessionMaterialUpload, stableId: string) {
    const remote = await deliverSessionUpload(client, id, record, percent => {
      if (!alive.current || route.current !== viewKey) return
      setUploadProgress(previous => ({
        ...previous, [stableId]: Math.max(previous[stableId] ?? 4, Math.min(99, percent)),
      }))
    })
    if (!alive.current || route.current !== viewKey) return
    uploadRevision.current += 1
    setUploads(items => items.map(item => item.key === record.key ? { ...item, remote, confirmed: true } : item))
  }
  const addFiles = async (files: AgentImageSource[]) => {
    if (!writable || busy || attaching.current || !files.length || !composer.ready) return
    const imageFiles = files.filter(file => 'dataBase64' in file || isAgentImage(file))
    if (images.length + imageFiles.length > MODEL_MESSAGE_IMAGE_LIMIT) {
      setError(`每条消息最多附带 ${MODEL_MESSAGE_IMAGE_LIMIT} 张图片。`); return
    }
    attaching.current = true
    setBusy(true); setError('')
    const firstDraft = sessionId ? undefined : composer.latest()
    const batch = files.map(file => ({ id: crypto.randomUUID(), sessionId, file, failed: false }))
    for (const item of batch) itemOrder.current.set(item.id, nextOrder.current++)
    setLocalFiles(items => [...items, ...batch])
    const setFileState = (key: string, failed: boolean) => {
      if (!alive.current) return
      setLocalFiles(items => failed ? items.map(item => item.id === key ? { ...item, failed: true } : item)
        : items.filter(item => item.id !== key))
    }
    // 浏览器拿不到服务端处理阶段的进度；在真实字节进度之外补一条按时间推进的估算，
    // 两者取大值，直到服务端回执把瓦片切成 ready。
    const startProgress = (id: string) => {
      const started = performance.now()
      setUploadProgress(previous => ({ ...previous, [id]: 4 }))
      const timer = window.setInterval(() => {
        if (!alive.current || route.current !== viewKey) { window.clearInterval(timer); return }
        const estimate = Math.min(92, 4 + (performance.now() - started) / 12)
        setUploadProgress(previous => {
          const current = previous[id] ?? 4
          const next = Math.max(current, Math.round(estimate))
          return next === current ? previous : { ...previous, [id]: next }
        })
      }, 80)
      return timer
    }
    let failed = false
    try {
      const id = await ensureSession()
      const migrated = firstDraft && await migrateComposerDraft(client.scope, id, firstDraft)
      const draftImages = readImageDraft(client.scope, id)
      for (const item of batch) {
        const { file } = item
        const timer = startProgress(item.id)
        try {
          if ('dataBase64' in file || isAgentImage(file)) {
            const image = await uploadAgentImage(client.scope, { kind: 'session', sessionId: id }, file,
              body => learningSubjectRequest(identity, spaceKey, namespace, 'models/images', body, 30000, undefined,
                !!teacherCourseId || teacherHome === true))
            imageStableIds.current.set(image.imageId, item.id)
            if (!draftImages.some(saved => saved.sha256 === image.sha256 && saved.name === image.name)) {
              draftImages.push(image)
              writeImageDraft(client.scope, id, draftImages)
            }
            if (alive.current && route.current === viewKey && sessionId) setImageDraft({ sessionId, images: [...draftImages] })
            setFileState(item.id, false)
          } else {
            const record = await protectSessionUpload(client, id, file)
            uploadStableIds.current.set(record.key, item.id)
            updateMaterialDraft(id, ids => [...new Set([...ids, record.input.requestId])])
            uploadRevision.current += 1
            if (alive.current && route.current === viewKey) setUploads(items => [...items.filter(saved => saved.key !== record.key), record])
            setFileState(item.id, false)
            try {
              await uploadMaterial(id, record, item.id)
            } catch { failed = true }
          }
        } catch {
          failed = true
          setFileState(item.id, true)
          forgetProgress(item.id)
        } finally {
          window.clearInterval(timer)
          forgetProgress(item.id)
        }
      }
      if (firstDraft) {
        if (migrated) {
          const skillsKey = sessionDraftSkillsKey(identity, spaceKey, namespace, id)
          if (localStorage.getItem(skillsKey) === null) localStorage.setItem(skillsKey, JSON.stringify(skills.selected))
          const target = teacherTargetKey(firstDraft.teacherTarget)
          if (alive.current && route.current === viewKey)
            await composer.clearIfMatches(firstDraft.text, target, firstDraft.pluginRefs)
          else await clearStoredComposerDraft(client.scope, undefined, firstDraft.text, target, firstDraft.pluginRefs)
        }
        if (alive.current && route.current === viewKey) {
          setLocalFiles(current => current.map(item => item.sessionId === undefined ? { ...item, sessionId: id } : item))
          const session = await client.read(id)
          if (alive.current && route.current === viewKey) onSession(session)
        }
      }
      localStorage.removeItem('xj.agent-material-session.' + scope)
      const items = await sessionUploads(client, id)
      if (alive.current && route.current === viewKey) {
        uploadRevision.current += 1
        setUploads(current => {
          const keys = new Set(items.map(item => item.key))
          const optimistic = current.filter(item => !keys.has(item.key)
            && (uploadStableIds.current.has(item.key) || !readySessionMaterial(item)))
          return optimistic.length ? [...items, ...optimistic] : items
        })
        setUploadProgress(previous => {
          const next = { ...previous }
          for (const item of batch) {
            const active = items.find(record => uploadStableIds.current.get(record.key) === item.id)
            if (!active || readySessionMaterial(active)) delete next[item.id]
          }
          return next
        })
        if (failed) setError('有附件未上传成功，请重试或移除。')
      }
    } catch (cause) {
      for (const item of batch) setFileState(item.id, true)
      if (alive.current && route.current === viewKey)
        setError(cause instanceof Error && !('code' in cause) ? cause.message : sessionError(cause))
    }
    finally { attaching.current = false; if (alive.current && route.current === viewKey) setBusy(false) }
  }
  const activeUploads = uploads.filter(item => selectedMaterials.includes(item.input.requestId))
  const notReady = activeUploads.filter(item => !readySessionMaterial(item))
  const failedUploads = notReady.filter(item => uploadProgress[uploadStableIds.current.get(item.key) ?? item.key] === undefined)
  const uploadsPending = pendingFiles.length > 0 || selectedMaterials.some(id => !activeUploads.some(item =>
    item.input.requestId === id && readySessionMaterial(item)))
  const pendingItems: PromptFiles['items'] = pendingFiles.map(item => ({
    id: item.id, name: item.file.name, pending: !item.failed,
    ...(uploadProgress[item.id] !== undefined ? { progress: uploadProgress[item.id] } : {}),
    ...(item.failed ? { failed: true } : {}),
  }))
  const activeItems: PromptFiles['items'] = activeUploads.map(item => {
    const stableId = uploadStableIds.current.get(item.key) ?? item.key
    ensureOrder(stableId)
    const progress = uploadProgress[stableId]
    const ready = readySessionMaterial(item)
    return { id: stableId, name: item.input.name, failed: !ready && progress === undefined,
      ...(progress !== undefined && !ready ? { progress } : {}),
      size: sessionMaterialVersion(item)?.byteLength ?? Math.floor(item.input.dataBase64.length * 3 / 4) }
  })
  const imageItems: PromptFiles['items'] = images.map(image => {
    const stableId = imageStableIds.current.get(image.imageId) ?? image.imageId
    ensureOrder(stableId)
    return { id: stableId, name: image.name, attachmentKind: 'image' as const, src: imagePreviews[image.imageId] }
  })
  for (const item of [...pendingItems, ...activeItems, ...imageItems]) ensureOrder(item.id)
  const uniqueItems = new Map<string, PromptFiles['items'][number]>()
  for (const item of [...pendingItems, ...activeItems, ...imageItems]) uniqueItems.set(item.id, item)
  const orderedItems = [...uniqueItems.values()].sort((left, right) => ensureOrder(left.id) - ensureOrder(right.id))
  const files: PromptFiles = { items: orderedItems, busy: attaching.current, error: '',
    add: addFiles, remove: (id: string) => {
      if (pendingFiles.some(item => item.id === id)) {
        setLocalFiles(items => items.filter(item => item.id !== id))
        itemOrder.current.delete(id)
        forgetProgress(id)
        return
      }
      if (!sessionId) return
      const image = images.find(image => (imageStableIds.current.get(image.imageId) ?? image.imageId) === id)
      if (image) {
        const remaining = readImageDraft(client.scope, sessionId).filter(saved => saved.imageId !== image.imageId)
        writeImageDraft(client.scope, sessionId, remaining)
        setImageDraft({ sessionId, images: remaining })
        imageStableIds.current.delete(image.imageId)
        itemOrder.current.delete(id)
        forgetProgress(id)
        return
      }
      const item = uploads.find(upload => (uploadStableIds.current.get(upload.key) ?? upload.key) === id)
      if (item) {
        updateMaterialDraft(sessionId, ids => ids.filter(key => key !== item.input.requestId))
        uploadStableIds.current.delete(item.key)
        itemOrder.current.delete(id)
        forgetProgress(id)
      }
    } }
  return {
    uploads, images, files, uploadsPending, attaching, clearSentAttachments, addFiles,
    references: sessionId ? [...activeUploads]
      .sort((left, right) => ensureOrder(uploadStableIds.current.get(left.key) ?? left.key)
        - ensureOrder(uploadStableIds.current.get(right.key) ?? right.key))
      .map(item => materialReference(item, sessionId)) : [],
    attachmentNames: [...activeUploads]
      .sort((left, right) => ensureOrder(uploadStableIds.current.get(left.key) ?? left.key)
        - ensureOrder(uploadStableIds.current.get(right.key) ?? right.key))
      .map(item => ({ requestId: item.input.requestId, name: item.input.name })),
    failedFiles: [
      ...pendingFiles.filter(item => item.failed).map(item => ({ id: item.id, name: item.file.name })),
      ...failedUploads.map(item => ({ id: uploadStableIds.current.get(item.key) ?? item.key, name: item.input.name })),
    ],
    hasUnreadablePdf: notReady.some(item => item.remote && 'state' in item.remote && !['received', 'ready'].includes(item.remote.state)),
    async retryFile(id: string) {
      if (busy || !writable || attaching.current) return
      const item = pendingFiles.find(file => file.id === id && file.failed)
      if (item) {
        setLocalFiles(items => items.filter(file => file.id !== id))
        await addFiles([item.file])
        return
      }
      const record = failedUploads.find(upload => (uploadStableIds.current.get(upload.key) ?? upload.key) === id)
      if (!record || !sessionId) return
      attaching.current = true
      setBusy(true); setError(''); setUploadProgress(previous => ({ ...previous, [id]: 4 }))
      try { await uploadMaterial(sessionId, record, id) }
      catch (cause) {
        if (alive.current && route.current === viewKey) setError(sessionError(cause))
      } finally {
        attaching.current = false
        if (alive.current && route.current === viewKey) { forgetProgress(id); setBusy(false) }
      }
    },
  }
}
