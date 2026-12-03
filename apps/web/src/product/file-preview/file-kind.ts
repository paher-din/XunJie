import type { CourseMaterial } from '@xunjie/contracts/courses'

export type FilePreviewKind =
  | 'image'
  | 'pdf'
  | 'docx'
  | 'presentation'
  | 'legacy-word'
  | 'spreadsheet'
  | 'markdown'
  | 'html'
  | 'text'
  | 'unsupported'

export type PreviewFile = {
  blob: Blob
  name: string
  mediaType: string
  path?: string
}

export type RelativePreviewAsset = PreviewFile

const EXTENSIONS: Record<string, FilePreviewKind> = {
  avif: 'image', bmp: 'image', gif: 'image', jpeg: 'image', jpg: 'image',
  png: 'image', svg: 'image', webp: 'image',
  pdf: 'pdf',
  docx: 'docx', doc: 'legacy-word',
  pptx: 'presentation', ppt: 'presentation',
  xlsx: 'spreadsheet', xls: 'spreadsheet', xlsm: 'spreadsheet', xlsb: 'spreadsheet',
  csv: 'text', tsv: 'text',
  md: 'markdown', markdown: 'markdown',
  html: 'html', htm: 'html',
}

const CODE_EXTENSIONS = new Set([
  'c', 'cc', 'cpp', 'css', 'go', 'h', 'hpp', 'ini', 'java', 'js', 'json', 'jsonl',
  'jsx', 'kt', 'log', 'lua', 'php', 'py', 'rb', 'rs', 'scss', 'sh', 'sql', 'svelte',
  'toml', 'ts', 'tsx', 'txt', 'vue', 'xml', 'yaml', 'yml', 'zsh',
])

const OFFICE_TYPES: Record<string, string> = {
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroenabled.12',
  xlsb: 'application/vnd.ms-excel.sheet.binary.macroenabled.12',
}

export function extensionOf(name: string) {
  const clean = name.split(/[?#]/, 1)[0] ?? name
  const match = /\.([a-z0-9]+)$/i.exec(clean)
  return match?.[1]?.toLowerCase() ?? ''
}

export function normalizedMediaType(mediaType: string) {
  return mediaType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

export function previewKind(name: string, mediaType: string): FilePreviewKind {
  const normalized = normalizedMediaType(mediaType)
  const extension = extensionOf(name)
  if (Object.hasOwn(EXTENSIONS, extension)) return EXTENSIONS[extension]!
  if (normalized.startsWith('image/')) return 'image'
  if (normalized === 'application/pdf') return 'pdf'
  if (normalized === OFFICE_TYPES.doc) return 'legacy-word'
  if (normalized === OFFICE_TYPES.docx) return 'docx'
  if (/application\/(?:vnd\.openxmlformats-officedocument\.presentationml\.presentation|vnd\.ms-powerpoint)$/.test(normalized)
    || normalized === 'application/powerpoint') return 'presentation'
  if (/application\/(?:vnd\.(?:openxmlformats-officedocument\.spreadsheetml\.sheet|ms-excel)|excel)/.test(normalized))
    return 'spreadsheet'
  if (normalized === 'text/markdown' || normalized === 'text/x-markdown') return 'markdown'
  if (normalized === 'text/html') return 'html'
  if (normalized.startsWith('text/') || /^(?:application\/(?:json|ld\+json|xml|javascript|x-javascript|x-yaml|yaml|toml|sql)|image\/svg\+xml)$/.test(normalized)
    || CODE_EXTENSIONS.has(extension)) return 'text'
  return 'unsupported'
}

export function previewable(file: Pick<CourseMaterial, 'title' | 'mediaType'>) {
  return previewKind(file.title, file.mediaType) !== 'unsupported'
}

export function codeLanguage(name: string, mediaType: string) {
  const extension = extensionOf(name)
  const normalized = normalizedMediaType(mediaType)
  if (extension === 'yml') return 'yaml'
  if (extension === 'jsx') return 'jsx'
  if (extension === 'tsx') return 'tsx'
  if (extension === 'htm') return 'html'
  if (extension) return extension
  if (normalized === 'application/json') return 'json'
  if (normalized === 'application/xml' || normalized.endsWith('+xml')) return 'xml'
  if (normalized === 'application/javascript') return 'javascript'
  return 'plaintext'
}

export function officeMediaType(name: string, mediaType: string) {
  const normalized = normalizedMediaType(mediaType)
  const extension = extensionOf(name)
  return Object.hasOwn(OFFICE_TYPES, extension) ? OFFICE_TYPES[extension]! : (normalized === 'application/powerpoint' ? OFFICE_TYPES.ppt
    : Object.values(OFFICE_TYPES).includes(normalized) ? normalized : null)
}

export function fileSizeLabel(byteLength: number) {
  if (byteLength < 1024) return `${byteLength} B`
  if (byteLength < 1024 * 1024) return `${(byteLength / 1024).toFixed(1)} KB`
  return `${(byteLength / 1024 / 1024).toFixed(1)} MB`
}

export function fileNameForDownload(name: string, mediaType: string) {
  name = name.split(/[\\/]/).at(-1) || '文件'
  const officeType = officeMediaType(name, mediaType)
  const officeExtension = Object.keys(OFFICE_TYPES).find(extension => OFFICE_TYPES[extension] === officeType)
  if (officeExtension) return Object.hasOwn(OFFICE_TYPES, extensionOf(name)) ? name : name + '.' + officeExtension
  if (extensionOf(name)) return name
  const normalized = normalizedMediaType(mediaType)
  const extension = normalized === 'application/pdf' ? '.pdf'
    : normalized === 'text/markdown' ? '.md'
      : normalized === 'text/html' ? '.html'
        : normalized.startsWith('image/') ? `.${normalized.slice('image/'.length).replace('jpeg', 'jpg')}`
          : normalized.startsWith('text/') ? '.txt' : ''
  return name + extension
}
