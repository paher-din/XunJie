import type { CourseMaterial } from '@xunjie/contracts/courses'
import type { RelativePreviewAsset } from './file-kind'

export async function readCoursePreviewAssets(material: CourseMaterial, materials: CourseMaterial[],
  load: (item: CourseMaterial) => Promise<Blob | null>): Promise<RelativePreviewAsset[]> {
  const siblings = materials.filter(item => item.materialId !== material.materialId
    && /^(?:text\/|image\/|application\/(?:json|javascript|xml))/.test(item.mediaType))
  const loaded = await Promise.all(siblings.map(async item => {
    const blob = await load(item).catch(() => null)
    return blob ? { blob, name: item.title, mediaType: item.mediaType, path: item.previewPath } : null
  }))
  return loaded.filter(asset => asset !== null)
}
