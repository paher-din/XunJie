import { createCodeLanguage, type CodeLanguage } from '@astryxdesign/core/CodeBlock'
import { dockerfile } from '@astryxdesign/core/CodeBlock/languages/dockerfile'
import { graphql } from '@astryxdesign/core/CodeBlock/languages/graphql'
import { java } from '@astryxdesign/core/CodeBlock/languages/java'
import { lua } from '@astryxdesign/core/CodeBlock/languages/lua'
import { objectiveC } from '@astryxdesign/core/CodeBlock/languages/objective-c'
import { powershell } from '@astryxdesign/core/CodeBlock/languages/powershell'
import { ruby } from '@astryxdesign/core/CodeBlock/languages/ruby'
import { thrift } from '@astryxdesign/core/CodeBlock/languages/thrift'
import { toml } from '@astryxdesign/core/CodeBlock/languages/toml'
import { scanVerilog } from './verilog'

export type SourceLanguage = string | CodeLanguage

type SimpleToken = { type: 'comment' | 'string' | 'number'; start: number; end: number }

/** 未登记语言的兜底词法：注释、字符串、数字。没有关键字表，因此不会把普通单词判错。 */
const GENERIC_TOKEN = new RegExp(
  String.raw`(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?(?:\*\/|$))`
  + String.raw`|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)`
  + '|(`[^`\\n]*`?)'
  + String.raw`|(\b\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?\b)`,
  'g',
)

function scanGeneric(code: string): SimpleToken[] {
  const tokens: SimpleToken[] = []
  for (const match of code.matchAll(GENERIC_TOKEN)) {
    const type: SimpleToken['type'] = match[1] ? 'comment' : (match[2] || match[3]) ? 'string' : 'number'
    pushLineTokens(tokens, type, match.index ?? 0, match[0])
  }
  return tokens
}

function pushLineTokens(tokens: SimpleToken[], type: SimpleToken['type'], start: number, text: string) {
  let offset = 0
  for (;;) {
    const newline = text.indexOf('\n', offset)
    const end = newline < 0 ? text.length : newline
    if (end > offset) tokens.push({ type, start: start + offset, end: start + end })
    if (newline < 0) return
    offset = newline + 1
  }
}

/** 课程源码的主语言；扫描器与聊天代码块共用。 */
export const verilog = createCodeLanguage({
  name: 'systemverilog',
  identifiers: ['systemverilog', 'verilog', 'sv', 'v'],
  fileExtensions: ['sv', 'svh', 'v', 'vh'],
  tokenize: scanVerilog,
})

const generic = createCodeLanguage({
  name: 'text',
  identifiers: ['text'],
  tokenize: scanGeneric,
})

function extensionOf(name: string) {
  const file = name.split(/[?#]/, 1)[0] ?? name
  return /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase() ?? ''
}

function wordOf(name: string) {
  const file = name.split(/[?#]/, 1)[0] ?? name
  return (file.split(/[\\/]/).at(-1) ?? file).trim().toLowerCase()
}

/** 文件扩展名与围栏语言名共用一张表；字符串只命中内置语法，随包模块要以语言值传入。 */
const LANGUAGES: Record<string, SourceLanguage> = {
  javascript: 'javascript', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  typescript: 'typescript', ts: 'typescript', mts: 'typescript', cts: 'typescript',
  jsx: 'jsx', tsx: 'tsx',
  json: 'json', jsonl: 'json',
  html: 'html', htm: 'html', vue: 'html', svelte: 'html',
  xml: 'xml', svg: 'xml', xsl: 'xml', xslt: 'xml',
  css: 'css', scss: 'scss', sass: 'scss', less: 'css',
  python: 'python', py: 'python', pyw: 'python',
  bash: 'bash', sh: 'bash', zsh: 'bash', shell: 'bash',
  php: 'php',
  yaml: 'yaml', yml: 'yaml',
  markdown: 'markdown', md: 'markdown',
  c: 'c', h: 'c',
  cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
  sql: 'sql',
  rust: 'rust', rs: 'rust',
  kotlin: 'kotlin', kt: 'kotlin', kts: 'kotlin',
  swift: 'swift',
  go: 'go', golang: 'go',
  java,
  ruby, rb: ruby,
  lua,
  toml,
  dockerfile, docker: dockerfile,
  graphql, gql: graphql,
  powershell, ps1: powershell, psm1: powershell, psd1: powershell,
  'objective-c': objectiveC, objectivec: objectiveC, objc: objectiveC, mm: objectiveC,
  thrift,
  systemverilog: verilog, verilog: verilog, sv: verilog, svh: verilog, v: verilog, vh: verilog,
}

const PLAIN_WORDS = new Set(['plaintext', 'text', 'txt', 'log', 'csv', 'tsv', 'out'])

/**
 * 文件名或围栏语言名 → Astryx 语法。预览传 `alu.sv`，聊天传 `java`，走同一张表。
 * 未登记扩展名仍给注释/字符串/数字兜底；没有扩展名且不认识的语言保持素文。
 */
export function sourceLanguage(name: string, mediaType: string): SourceLanguage {
  const extension = extensionOf(name)
  const word = extension || wordOf(name)
  if (PLAIN_WORDS.has(word)) return 'plaintext'
  const mapped = LANGUAGES[word]
  if (mapped) return mapped
  const normalized = mediaType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (normalized === 'application/json' || normalized === 'application/ld+json') return 'json'
  if (normalized === 'application/xml' || normalized.endsWith('+xml')) return 'xml'
  if (normalized === 'application/javascript' || normalized === 'text/javascript') return 'javascript'
  if (normalized === 'text/html') return 'html'
  if (normalized === 'text/css') return 'css'
  if (normalized === 'text/x-python') return 'python'
  if (normalized === 'text/x-systemverilog' || normalized === 'text/x-verilog') return verilog
  return extension ? generic : 'plaintext'
}
