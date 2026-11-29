import { useEffect, useRef, useState } from 'react'
import type { AgentInput } from '@xunjie/contracts/agent-runtime'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import { MODEL_MESSAGE_IMAGE_LIMIT, modelMessageImagesSchema, type ModelMessageImage } from '@xunjie/contracts/model-connections'
import type { AgentSessionsClient } from './agent-sessions'
import { useViewPolling } from './useViewPolling'
import { sessionError } from './useAgentSession'
import { clearStoredComposerDraft, migrateComposerDraft, type useSessionDraft } from './session-drafts'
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
  const { identity, spaceKey, namespace, teacherCourseId } = client.subject
  const viewKey = scope + ':' + sessionId
  const route = useRef(viewKey); route.current = viewKey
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
    setUploads([])
    setMaterialDraft({ sessionId, ids: readMaterialDraft(client.scope, sessionId) })
    setImageDraft({ sessionId, images: readImageDraft(client.scope, sessionId) })
  }, [client, sessionId])
  useViewPolling(async () => {
    if (!sessionId) return
    try { const items = await sessionUploads(client, sessionId); if (alive.current && route.current === viewKey) setUploads(items) }
    catch (cause) { if (alive.current && route.current === viewKey) setError(sessionError(cause)) }
  }, viewKey + ':materials', 10000, !!sessionId && viewActive)
  async function ensureSession() {
    if (sessionId) return sessionId
    const key = 'xj.agent-material-session.' + scope
    const raw = localStorage.getItem(key), input = raw ? JSON.parse(raw) : { requestId: crypto.randomUUID(), sessionId: crypto.randomUUID(),
      ...(teacherCourseId ? { scenario: 'teacher-assistant', courseId: teacherCourseId } : { scenario: 'student-assistant' }) }
    localStorage.setItem(key, JSON.stringify(input))
    let value: AgentSession
    try { value = await client.read(input.sessionId) } catch (cause) { if ((cause as { code?: string }).code !== 'missing') throw cause; value = await client.create(input) }
    if (value.state !== 'ready') value = await client.create(input)
    return value.sessionId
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
    setLocalFiles(items => [...items, ...batch])
    const setFileState = (key: string, failed: boolean) => {
      if (!alive.current) return
      setLocalFiles(items => failed ? items.map(item => item.id === key ? { ...item, failed: true } : item)
        : items.filter(item => item.id !== key))
    }
    let failed = false
    try {
      const id = await ensureSession()
      const migrated = firstDraft && await migrateComposerDraft(client.scope, id, firstDraft)
      const draftImages = readImageDraft(client.scope, id)
      for (const item of batch) {
        const { file } = item
        try {
          if ('dataBase64' in file || isAgentImage(file)) {
            const image = await uploadAgentImage(client.scope, { kind: 'session', sessionId: id }, file,
              body => learningSubjectRequest(identity, spaceKey, namespace, 'models/images', body, 30000, undefined, !!teacherCourseId))
            if (!draftImages.some(saved => saved.sha256 === image.sha256 && saved.name === image.name)) {
              draftImages.push(image)
              writeImageDraft(client.scope, id, draftImages)
            }
            if (alive.current && route.current === viewKey && sessionId) setImageDraft({ sessionId, images: [...draftImages] })
            setFileState(item.id, false)
          } else {
            const record = await protectSessionUpload(client, id, file)
            updateMaterialDraft(id, ids => [...new Set([...ids, record.input.requestId])])
            if (alive.current && route.current === viewKey) setUploads(items => [...items.filter(saved => saved.key !== record.key), record])
            setFileState(item.id, false)
            try { await deliverSessionUpload(client, id, record) }
            catch { failed = true }
          }
        } catch {
          failed = true
          setFileState(item.id, true)
        }
      }
      if (firstDraft) {
        if (migrated) {
          const skillsKey = sessionDraftSkillsKey(identity, spaceKey, namespace, id)
          if (localStorage.getItem(skillsKey) === null) localStorage.setItem(skillsKey, JSON.stringify(skills.selected))
          if (alive.current && route.current === viewKey && composer.latest().teacherTarget?.releaseId === firstDraft.teacherTarget?.releaseId)
            await composer.clearIfMatches(firstDraft.text)
          else await clearStoredComposerDraft(client.scope, undefined, firstDraft.text, firstDraft.teacherTarget?.releaseId)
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
        setUploads(items)
        if (failed) setError('有附件未上传成功，请重试或移除。')
      }
    } catch (cause) {
      for (const item of batch) setFileState(item.id, true)
      if (alive.current && route.current === viewKey)
        setError(cause instanceof Error && !('code' in cause) ? cause.message : sessionError(cause))
    }
    finally { attaching.current = false; if (alive.current && route.current === viewKey) setBusy(false) }
  }
  async function retryMaterial(id: string, item: SessionMaterialUpload) {
    if (busy || !writable) return
    const current = () => alive.current && route.current === viewKey
    setBusy(true); setError('')
    try {
      await deliverSessionUpload(client, id, item)
      const items = await sessionUploads(client, id)
      if (current()) setUploads(items)
    } catch (cause) { if (current()) setError(sessionError(cause)) }
    finally { if (current()) setBusy(false) }
  }
  const activeUploads = uploads.filter(item => selectedMaterials.includes(item.input.requestId))
  const notReady = activeUploads.filter(item => !readySessionMaterial(item))
  const uploadsPending = pendingFiles.length > 0 || selectedMaterials.some(id => !activeUploads.some(item =>
    item.input.requestId === id && readySessionMaterial(item)))
  const files: PromptFiles = { items: [
    ...pendingFiles.map(item => ({ id: item.id, name: item.file.name })),
    ...activeUploads.map(item => ({ id: item.key, name: item.input.name,
      size: sessionMaterialVersion(item)?.byteLength ?? Math.floor(item.input.dataBase64.length * 3 / 4) })),
    ...images.map(image => ({ id: image.imageId, name: image.name, attachmentKind: 'image' as const, src: imagePreviews[image.imageId] })),
  ], busy: attaching.current, error: '',
  add: addFiles, remove: (id: string) => {
    if (pendingFiles.some(item => item.id === id)) setLocalFiles(items => items.filter(item => item.id !== id))
    else if (sessionId && images.some(image => image.imageId === id)) {
      const remaining = readImageDraft(client.scope, sessionId).filter(image => image.imageId !== id)
      writeImageDraft(client.scope, sessionId, remaining)
      setImageDraft({ sessionId, images: remaining })
    } else if (sessionId) {
      const item = uploads.find(upload => upload.key === id)
      if (item) updateMaterialDraft(sessionId, ids => ids.filter(key => key !== item.input.requestId))
    }
  } }
  return {
    uploads, selectedMaterials, images, files, uploadsPending, attaching, clearSentAttachments, retryMaterial, addFiles,
    references: sessionId ? activeUploads.map(item => materialReference(item, sessionId)) : [],
    attachmentNames: activeUploads.map(item => ({ requestId: item.input.requestId, name: item.input.name })),
    failedFiles: pendingFiles.filter(item => item.failed),
    hasUnreadablePdf: notReady.some(item => item.remote && 'state' in item.remote && !['received', 'ready'].includes(item.remote.state)),
    retryFile(id: string) {
      const item = pendingFiles.find(file => file.id === id && file.failed)
      if (!item || busy || !writable || attaching.current) return
      setLocalFiles(items => items.filter(file => file.id !== id))
      void addFiles([item.file])
    },
    reattach(item: SessionMaterialUpload) {
      if (sessionId) updateMaterialDraft(sessionId, ids => [...new Set([...ids, item.input.requestId])])
    },
  }
}
