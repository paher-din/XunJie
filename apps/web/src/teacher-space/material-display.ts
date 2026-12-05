import { fileIconName, type IconName } from '@xunjie/ui/icons'
import type { PublicMaterial } from './task-design'

const extensionOf = (title: string) => title.includes('.') ? title.split('.').at(-1)!.toLowerCase() : ''
export const sizeText = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
  : bytes >= 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${bytes} B`

export function fileGlyph(title: string, mediaType: string): IconName {
  return fileIconName(title, mediaType)
}

/** 文本材料和上传的纯文本文件共用 text/plain，图标必须按资料形态区分，不能只看 MIME。 */
export function libraryGlyph(kind: 'file' | 'text' | 'link', title: string, mediaType: string): IconName {
  if (kind === 'text') return 'material-text'
  if (kind === 'link') return 'link'
  return fileGlyph(title, mediaType)
}

export function glyphOf(item: PublicMaterial): IconName {
  if ('assetId' in item) return fileGlyph(item.title, item.mediaType)
  if ('releaseId' in item) return 'library'
  if ('url' in item) return 'link'
  return 'material-text'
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
