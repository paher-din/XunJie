import type { IconName } from '@xunjie/ui/icons'
import type { PublicMaterial } from './task-design'

const codeExtensions = new Set(['sv', 'svh', 'v', 'vh', 'py', 'ts', 'tsx', 'js', 'jsx', 'json', 'c', 'h', 'cpp', 'hpp', 'java', 'rs', 'go', 'sh', 'sql'])

const extensionOf = (title: string) => title.includes('.') ? title.split('.').at(-1)!.toLowerCase() : ''
export const sizeText = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
  : bytes >= 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${bytes} B`

export function fileGlyph(title: string, mediaType: string): IconName {
  if (codeExtensions.has(extensionOf(title))) return 'file-code'
  const type = mediaType.toLowerCase()
  if (type.includes('presentation') || type.includes('powerpoint')) return 'file-presentation'
  if (type.includes('spreadsheet') || type.includes('excel') || type.includes('csv')) return 'file-spreadsheet'
  if (type.startsWith('video/')) return 'file-video-camera'
  if (type.startsWith('image/')) return 'file-image'
  if (type.includes('zip') || type.includes('javascript') || type.includes('json')) return 'file-code'
  return 'file-text'
}

export function glyphOf(item: PublicMaterial): IconName {
  if ('assetId' in item) return fileGlyph(item.title, item.mediaType)
  if ('releaseId' in item) return 'library'
  if ('url' in item) return 'link'
  return 'text-square'
}

export function kindOf(item: PublicMaterial) {
  return 'assetId' in item ? 'file' : 'releaseId' in item ? 'release' : 'url' in item ? 'link' : 'text'
}

export function metaOf(item: PublicMaterial, releaseTitles: Map<string, string>): string {
  if ('assetId' in item) return `${extensionOf(item.title).toUpperCase() || '文件'} · ${sizeText(item.byteLength)}`
  if ('releaseId' in item) {
    const release = releaseTitles.get(item.releaseId)
    return release ? `引用自《${release}》` : '引用自课程资料库'
  }
  if ('url' in item) {
    try {
      const url = new URL(item.url)
      return `链接 · ${url.host}${url.pathname === '/' ? '' : url.pathname}`
    } catch { return '链接' }
  }
  return `文本 · ${item.text.trim().length.toLocaleString('zh-CN')} 字`
}
