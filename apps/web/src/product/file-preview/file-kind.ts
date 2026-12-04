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
  'jsx', 'kt', 'log', 'lua', 'php', 'py', 'rb', 'rs', 'scss', 'sh', 'sql', 'sv', 'svh',
  'svelte', 'toml', 'ts', 'tsx', 'txt', 'v', 'vh', 'vue', 'xml', 'yaml', 'yml', 'zsh',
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

const TYPE_LABELS: Record<string, string> = {
  md: 'Markdown', markdown: 'Markdown', txt: '纯文本', log: '日志',
  sv: 'SystemVerilog', svh: 'SystemVerilog', v: 'Verilog', vh: 'Verilog', vhd: 'VHDL', vhdl: 'VHDL',
  pdf: 'PDF', ipynb: 'Notebook',
  html: '网页', htm: '网页', css: '样式表', json: 'JSON', xml: 'XML', yaml: 'YAML', yml: 'YAML',
  png: '图片', jpg: '图片', jpeg: '图片', gif: '图片', svg: '矢量图', webp: '图片', avif: '图片',
  zip: '压缩包', rar: '压缩包', '7z': '压缩包', tar: '压缩包', gz: '压缩包',
  doc: 'Word 文档', docx: 'Word 文档', ppt: '演示文稿', pptx: '演示文稿',
  xls: '表格', xlsx: '表格', csv: 'CSV', tsv: 'TSV',
  mp4: '视频', mov: '视频', webm: '视频', mp3: '音频', wav: '音频', m4a: '音频',
  ts: '源码', tsx: '源码', js: '源码', jsx: '源码', py: '源码', c: '源码', cc: '源码',
  cpp: '源码', h: '源码', hpp: '源码', java: '源码', go: '源码', rs: '源码', sh: '脚本',
}

/** 文件类型的人类可读短名，用于列表里的第二行；未知类型退回媒体类型大类。 */
export function fileTypeLabel(name: string, mediaType: string) {
  const extension = extensionOf(name)
  if (Object.hasOwn(TYPE_LABELS, extension)) return TYPE_LABELS[extension]!
  const normalized = normalizedMediaType(mediaType)
  if (normalized === 'application/pdf') return 'PDF'
  if (normalized.startsWith('image/')) return '图片'
  if (normalized.startsWith('video/')) return '视频'
  if (normalized.startsWith('audio/')) return '音频'
  if (normalized.startsWith('text/')) return '纯文本'
  if (normalized.includes('word')) return 'Word 文档'
  if (normalized.includes('presentation') || normalized.includes('powerpoint')) return '演示文稿'
  if (normalized.includes('sheet') || normalized.includes('excel')) return '表格'
  return '文件'
}
