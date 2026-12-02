import { courseMaterialContentSchema, courseMaterialPartSchema, type CourseActivityBinding, type CourseMaterial } from '@xunjie/contracts/courses'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { learningSubjectRequest } from '../product/learningTransport'
import { decodeBase64, sha256 } from './device'
import { preparationStore, type PreparationStore } from './store'

/**
 * Fixed-released course text is immutable and already identified by its own digest, so an opened
 * activity may read it again after a reload without the service. This reuses the preparation
 * resource store: the same byte-addressed cache, so no new object store and no IndexedDB upgrade.
 *
 * Every visible original is cached only after the bytes match the digest and length declared by
 * the immutable release. A cache hit is re-hashed before use, so a damaged entry costs one
 * re-download rather than serving different bytes.
 *
 * This is a content cache, not a standing grant. Access is still decided by the caller's `authorized`
 * state and by the service on every reconnection; nothing here makes an activity allowed.
 */
export const cacheableMaterial = (mediaType: string) => mediaType.startsWith('text/') || mediaType === 'application/json'
// Match the course owner's UTF-8 text, including the BOM used in reference offsets.
const decodeCourseText = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)

export function createMaterialCache(options: { store?: PreparationStore } = {}) {
  const store = options.store ?? preparationStore
  const downloads = new Map<string, Promise<{ bytes: Uint8Array; persisted: boolean }>>()
  const owner = (value: LearningActivity | SpaceIdentity) => 'identity' in value ? value.identity : value

  function checked(material: Pick<CourseMaterial, 'sha256' | 'byteLength'>, bytes: Uint8Array) {
    if (bytes.length !== material.byteLength) throw new Error('material-corrupt')
    return sha256(bytes).then(digest => {
      if (digest !== material.sha256) throw new Error('material-corrupt')
      return bytes
    })
  }

  function decode(base64: string) {
    try { return decodeBase64(base64) }
    catch { throw new Error('material-corrupt') }
  }

  async function cachedBytes(material: Pick<CourseMaterial, 'sha256' | 'byteLength'>) {
    const saved = await store.readResource(material.sha256).catch(() => undefined)
    if (!saved) return null
    try {
      if (saved.bytes.length === material.byteLength && await sha256(saved.bytes) === material.sha256) return saved.bytes
    } catch { /* A damaged resource is replaced below. */ }
    await store.dropResource(material.sha256).catch(() => undefined)
    return null
  }

  async function fetchBytes(ownerValue: LearningActivity | SpaceIdentity, course: Pick<CourseActivityBinding, 'releaseId'>, spaceKey: string, namespace: string,
    material: Pick<CourseMaterial, 'materialId' | 'mediaType' | 'sha256' | 'byteLength' | 'chunked'>) {
    const identity = owner(ownerValue)
    const path = `releases/${course.releaseId}/materials/${material.materialId}`
    if (material.chunked) {
      const chunks: Uint8Array[] = []
      for (let offset = 0; offset < material.byteLength;) {
        const part = courseMaterialPartSchema.parse(await learningSubjectRequest(identity, spaceKey, namespace, `${path}/parts/${offset}`))
        const bytes = decode(part.contentBase64)
        if (part.offset !== offset || !bytes.length || offset + bytes.length > material.byteLength)
          throw new Error('material-corrupt')
        chunks.push(bytes)
        offset += bytes.length
      }
      const bytes = new Uint8Array(material.byteLength)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.length
      }
      return checked(material, bytes)
    }
    const payload = courseMaterialContentSchema.parse(await learningSubjectRequest(identity, spaceKey, namespace, path))
    if (payload.materialId !== material.materialId || payload.sha256 !== material.sha256
      || payload.byteLength !== material.byteLength || payload.mediaType !== material.mediaType)
      throw new Error('material-corrupt')
    return checked(material, decode(payload.contentBase64))
  }

  async function download(ownerValue: LearningActivity | SpaceIdentity, course: Pick<CourseActivityBinding, 'releaseId'>, spaceKey: string, namespace: string,
    material: Pick<CourseMaterial, 'materialId' | 'mediaType' | 'sha256' | 'byteLength' | 'chunked'>) {
    const downloadKey = JSON.stringify([namespace, spaceKey, material.sha256, material.byteLength])
    const existing = downloads.get(downloadKey)
    if (existing) return existing
    const pending = (async () => {
      const saved = await cachedBytes(material)
      if (saved) return { bytes: saved, persisted: true }
      const bytes = await fetchBytes(ownerValue, course, spaceKey, namespace, material)
      const persisted = await store.writeResource({ sha256: material.sha256, byteLength: bytes.length, mediaType: material.mediaType,
        bytes, storedAt: new Date().toISOString() }).then(() => true, () => false)
      return { bytes, persisted }
    })().finally(() => { if (downloads.get(downloadKey) === pending) downloads.delete(downloadKey) })
    downloads.set(downloadKey, pending)
    return pending
  }

  async function blob(ownerValue: LearningActivity | SpaceIdentity, course: Pick<CourseActivityBinding, 'releaseId'>, spaceKey: string, namespace: string,
    material: Pick<CourseMaterial, 'materialId' | 'mediaType' | 'sha256' | 'byteLength' | 'chunked'>) {
    const { bytes } = await download(ownerValue, course, spaceKey, namespace, material)
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return new Blob([copy.buffer], { type: material.mediaType })
  }

  async function cachedBlob(material: Pick<CourseMaterial, 'sha256' | 'byteLength' | 'mediaType'>) {
    const bytes = await cachedBytes(material)
    if (!bytes) return null
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return new Blob([copy.buffer], { type: material.mediaType })
  }

  /** Verified UTF-8 text for one declared material: local bytes when intact, otherwise the fixed route. */
  async function text(ownerValue: LearningActivity | SpaceIdentity, course: Pick<CourseActivityBinding, 'releaseId'>, spaceKey: string, namespace: string,
    material: CourseMaterial): Promise<string> {
    const { bytes } = await download(ownerValue, course, spaceKey, namespace, material)
    const value = decodeCourseText(bytes)
    return value
  }

  async function prefetch(ownerValue: LearningActivity | SpaceIdentity, course: Pick<CourseActivityBinding, 'releaseId'>, spaceKey: string, namespace: string,
    materials: CourseMaterial[], preferredMaterialId?: string) {
    const ordered = [...materials].sort((left, right) => Number(right.materialId === preferredMaterialId)
      - Number(left.materialId === preferredMaterialId))
    const completed = new Set<string>()
    for (const material of ordered) {
      try {
        const { persisted } = await download(ownerValue, course, spaceKey, namespace, material)
        if (persisted) completed.add(material.sha256)
      } catch { /* Continue after one damaged or unavailable original. */ }
    }
    return completed
  }

  return { blob, cachedBlob, text, prefetch }
}
export const materialCache = createMaterialCache()
