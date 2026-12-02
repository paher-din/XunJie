import type { IconName } from './catalog'

const EXTENSION_ICONS: Record<string, IconName> = {
  pdf: 'file-pdf',
  doc: 'file-word', docx: 'file-word', docm: 'file-word', rtf: 'file-word', odt: 'file-word',
  ppt: 'file-slides', pptx: 'file-slides', pptm: 'file-slides', key: 'file-slides', odp: 'file-slides',
  xls: 'file-sheet', xlsx: 'file-sheet', xlsm: 'file-sheet', csv: 'file-sheet', tsv: 'file-sheet', numbers: 'file-sheet', ods: 'file-sheet',
  png: 'file-image', jpg: 'file-image', jpeg: 'file-image', gif: 'file-image', webp: 'file-image',
  svg: 'file-image', bmp: 'file-image', avif: 'file-image', heic: 'file-image', heif: 'file-image',
  mp4: 'file-video', mov: 'file-video', webm: 'file-video', mkv: 'file-video', avi: 'file-video', m4v: 'file-video',
  mp3: 'file-audio', wav: 'file-audio', m4a: 'file-audio', aac: 'file-audio', flac: 'file-audio', ogg: 'file-audio', opus: 'file-audio',
  zip: 'file-archive', rar: 'file-archive', '7z': 'file-archive', tar: 'file-archive', gz: 'file-archive', bz2: 'file-archive', xz: 'file-archive',
  md: 'file-markdown', markdown: 'file-markdown', mdx: 'file-markdown',
  txt: 'file-text', text: 'file-text', log: 'file-text',
  html: 'file-html', htm: 'file-html', xhtml: 'file-html',
  ts: 'file-code', tsx: 'file-code', js: 'file-code', jsx: 'file-code', mjs: 'file-code', cjs: 'file-code',
  json: 'file-code', jsonc: 'file-code', py: 'file-code', c: 'file-code', h: 'file-code', cpp: 'file-code', hpp: 'file-code',
  java: 'file-code', rs: 'file-code', go: 'file-code', sh: 'file-code', bash: 'file-code', zsh: 'file-code',
  sql: 'file-code', css: 'file-code', scss: 'file-code', less: 'file-code', vue: 'file-code', svelte: 'file-code',
  yaml: 'file-code', yml: 'file-code', toml: 'file-code', xml: 'file-code', sv: 'file-code', svh: 'file-code', v: 'file-code', vh: 'file-code',
  vhd: 'file-code', vhdl: 'file-code', ino: 'file-code', ipynb: 'file-code', tex: 'file-code', circ: 'file-code',
}

const MIME_ICONS: Array<[RegExp, IconName]> = [
  [/^application\/pdf$/, 'file-pdf'],
  [/msword|wordprocessingml/, 'file-word'],
  [/presentationml|ms-powerpoint|powerpoint/, 'file-slides'],
  [/spreadsheetml|ms-excel|excel|text\/csv/, 'file-sheet'],
  [/^image\//, 'file-image'],
  [/^video\//, 'file-video'],
  [/^audio\//, 'file-audio'],
  [/zip|rar|7z|gzip|x-tar/, 'file-archive'],
  [/markdown/, 'file-markdown'],
  [/^text\/html|application\/xhtml/, 'file-html'],
  [/json|javascript|ecmascript|x-python|x-sh|x-php/, 'file-code'],
  [/^text\/plain/, 'file-text'],
]

/**
 * Resolve the semantic file icon from a filename/path, then from its MIME type.
 * Extension wins because a .md or .zip is more specific than text/plain or octet-stream.
 */
export function fileIconName(nameOrPath: string, mediaType = ''): IconName {
  const clean = nameOrPath.split(/[?#]/, 1)[0].split(/[\\/]/).pop() ?? ''
  const dot = clean.lastIndexOf('.')
  const extension = dot > 0 ? clean.slice(dot + 1).toLowerCase() : ''
  const byExtension = EXTENSION_ICONS[extension]
  if (byExtension) return byExtension

  const mime = mediaType.toLowerCase().split(';', 1)[0].trim()
  if (mime) {
    for (const [pattern, icon] of MIME_ICONS) {
      if (pattern.test(mime)) return icon
    }
  }
  return 'file-unknown'
}
