import { useEffect, useState } from 'react'
import { z } from 'zod'
import { modelImageAttachmentScopeSchema, modelMessageImageSchema } from '@xunjie/contracts/model-connections'
import type { ModelImageAttachmentScope, ModelMessageImage } from '@xunjie/contracts/model-connections'
import { ReliableRecordStore } from './record-store'

export const AGENT_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp'
export const IMAGE_MODEL_HINT = '请选择支持图片输入的模型。'
export type AgentImageSource = File | { name: string; dataBase64: string }
const previews = new ReliableRecordStore<{ key: string; src: string }>('agentImages')
type ImageUpload = { key: string; imageId: string } & ({ dataBase64: string } | { image: ModelMessageImage })
const uploads = new ReliableRecordStore<ImageUpload>('agentImages')
const previewKey = (subject: string, image: ModelMessageImage) => JSON.stringify([subject, image.imageId, image.sha256])

export const isAgentImage = (file: File) => /^image\//i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name)

async function convertImage(file: File): Promise<ArrayBuffer> {
  if (!file.size || file.size > 20 * 1024 * 1024) throw new Error('请选择 20 MiB 以内的图片。')
  if (file.type ? !/^image\/(png|jpeg|webp)$/i.test(file.type) : !/\.(png|jpe?g|webp)$/i.test(file.name))
    throw new Error('请选择 PNG、JPEG 或 WebP 图片。')
  const image = await createImageBitmap(file).catch(() => { throw new Error('无法读取这张图片。') })
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('当前浏览器无法处理图片。')
    for (let ratio = Math.min(1, 2048 / Math.max(image.width, image.height)); ratio >= 0.02; ratio *= 0.8) {
      canvas.width = Math.max(1, Math.round(image.width * ratio))
      canvas.height = Math.max(1, Math.round(image.height * ratio))
      context.fillStyle = 'white'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (blob && blob.size <= 262_144) return blob.arrayBuffer()
    }
    throw new Error('图片压缩后仍超出大小限制。')
  } finally { image.close() }
}

export async function uploadAgentImage(subject: string, attachmentScope: ModelImageAttachmentScope, source: AgentImageSource,
  upload: (body: unknown) => Promise<unknown>): Promise<ModelMessageImage> {
  const isPage = 'dataBase64' in source
  const bytes = isPage ? Uint8Array.from(atob(source.dataBase64), character => character.charCodeAt(0)) : new Uint8Array(await convertImage(source))
  if (!bytes.length || bytes.length > 262_144) throw new Error('图片超出大小限制。')
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  const chunks: string[] = []
  if (!isPage) for (let offset = 0; offset < bytes.length; offset += 32768)
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)))
  const dataBase64 = isPage ? source.dataBase64 : btoa(chunks.join(''))
  const name = source.name.trim().slice(0, 240) || '粘贴的图片'
  const uploadKey = JSON.stringify(['upload', subject, attachmentScope, name, sha256])
  const saved = await uploads.change(uploadKey, previous => previous ?? { key: uploadKey, imageId: crypto.randomUUID(), dataBase64 })
  if ('image' in saved) return saved.image
  const { imageId } = saved
  const result = await upload({ requestId: imageId, imageId, mediaType: 'image/png', dataBase64: saved.dataBase64, attachmentScope }) as Record<string, unknown>
  const image = modelMessageImageSchema.parse({ imageId: result.imageId, version: result.version, sha256: result.sha256, name })
  const confirmed = modelImageAttachmentScopeSchema.safeParse(result.attachmentScope)
  if (image.imageId !== imageId || image.sha256 !== sha256 || !confirmed.success
    || JSON.stringify(confirmed.data) !== JSON.stringify(attachmentScope)) throw new Error('图片回执与所选附件不一致。')
  const key = previewKey(subject, image)
  await previews.change(key, () => ({ key, src: 'data:image/png;base64,' + saved.dataBase64 }))
  await uploads.change(uploadKey, () => ({ key: uploadKey, imageId, image }))
  return image
}

export type AgentImagePreviewSubject = { spaceKey: string; namespace: string;
  identity: { environmentId: string; spaceId: string; principalId: string } }
const imageReadResult = z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/),
  dataBase64: z.string().min(1).max(360_000) }).strict()

/** WeChat/Feishu images were uploaded by the host, not this browser, so they have no local preview.
 * Read them back through the same attachment scope that the message carries. */
export async function loadAgentImagePreview(scope: string, subject: AgentImagePreviewSubject,
  sessionId: string, image: ModelMessageImage): Promise<string> {
  const key = previewKey(scope, image)
  const saved = await previews.read(key).catch(() => undefined)
  if (saved?.src) return saved.src
  const response = await fetch('/api/learning/models/images/read', {
    method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-xj-space': subject.spaceKey,
      'x-xj-namespace': subject.namespace,
      'x-xj-expected-subject': [subject.identity.environmentId, subject.identity.spaceId, subject.identity.principalId].join('.') },
    body: JSON.stringify({ imageId: image.imageId, version: image.version,
      scope: { kind: 'session', sessionId } }),
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw new Error('图片暂时无法读取。')
  const result = imageReadResult.parse(await response.json())
  if (result.sha256 !== image.sha256) throw new Error('图片内容与消息记录不一致。')
  const src = 'data:image/png;base64,' + result.dataBase64
  await previews.change(key, () => ({ key, src }))
  return src
}

export function useAgentImagePreviews(subject: string, images: readonly ModelMessageImage[],
  load?: (image: ModelMessageImage) => Promise<string>) {
  const keys = JSON.stringify(images.map(image => [image.imageId, previewKey(subject, image), image]))
  const [loaded, setLoaded] = useState<{ keys: string; urls: Record<string, string> }>({ keys: '', urls: {} })
  useEffect(() => {
    let active = true
    const entries = JSON.parse(keys) as [string, string, ModelMessageImage][]
    if (entries.length) void Promise.all(entries.map(async ([id, key, image]) => {
      // A locally selected upload already has its exact bytes; never ask the host again for it.
      const saved = await previews.read(key).catch(() => undefined)
      if (saved?.src) return [id, saved.src] as const
      if (!load) return [id, ''] as const
      try { return [id, await load(image)] as const } catch { return [id, ''] as const }
    })).then(values => { if (active) setLoaded({ keys, urls: Object.fromEntries(values) }) })
    return () => { active = false }
  }, [keys, load])
  return loaded.keys === keys ? loaded.urls : {}
}
