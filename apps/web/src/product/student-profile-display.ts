import { lexer, type Token, type Tokens } from 'marked'

export interface StudentProfileChapter {
  title: string
  markdown: string
}

const overviewTitle = /^(?:学生)?(?:平台画像|课程学习|课程画像|学习)?(?:总览|概览|总揽)$/u
const reviewNoteTitle = /^(?:(?:待补的观察(?:点)?|待观察事项)\s*[（(]仅作证据范围说明[）)]|证据(?:范围说明|限度)|日志覆盖说明|画像更新规则)$/u
const evidenceEntry = /^(?:[^\r\n]+[ \t\u3000]+)?(?:本机[ \t]*)?\d{3,}\s*[/／]\s*L\d+(?:\s*[-–—~～至]\s*L?\d+)?$/u
const evidenceContinuation = /^L\d+(?:\s*[-–—~～至]\s*L?\d+)?$/u
const auditScope = /^(?:本画像的)?(?:证据|判断|观察)?范围(?:仅)?限于[^。！？]*一次任务[：:]\s*(?:尚无|暂无|没有)证据/u
const auditSubmission = /^(?:(?:此外|上述判断均来自[^；]+)[，,；]\s*)?本批(?:次)?(?:提交)?\s*(?:本机\s*\d+\s*)?[：:]?\s*(?:没有|无|未)新增(?:学习)?(?:日志(?:条目)?|记录|条目)(?:[。！？]|$|[，,；](?:所有判断|以下判断|已有判断|判断仍|跨情境|证据范围|观察范围))/u
const auditEditing = /^(?:同一段记录|此后|后来)[^。！？]*?(?:改动|编辑)[^。！？]*?试错[^。！？]*?(?:不宜用来判断|不构成|不说明)/u
const auditReading = /^后续若遇到[^。！？]*?不宜据此判断/u
const auditAttribution = /^关于[^。！？]*?分析出现在\s*Agent\s*回复[^。！？]*?不能算作/u
const reviewNotes = [auditScope, auditSubmission, auditEditing, auditReading, auditAttribution]

function withoutEvidence(text: string) {
  return text.replace(/[ \t]*(?:\[([^\[\]\r\n]+)\]|［([^［］\r\n]+)］|【([^【】\r\n]+)】)(?!\()/gu,
    (original, square?: string, wide?: string, corner?: string) => {
      const [first, ...rest] = (square ?? wide ?? corner ?? '').split(/[;；、,，]/u).map(entry => entry.trim())
      const isEvidence = evidenceEntry.test(first ?? '')
        && rest.every(entry => evidenceEntry.test(entry) || evidenceContinuation.test(entry))
      return isEvidence ? '' : original
    })
}

function headingText(heading: Tokens.Heading) {
  return withoutEvidence(heading.text).trim().replace(/^\*\*(.+)\*\*$/u, '$1')
}

function forStudent(text: string) {
  return text.split(/(?<=[。！？])/u).map(sentence => {
    const clause = sentence.trim()
    if (reviewNotes.some(note => note.test(clause))) return ''
    return sentence.replace(/(?:并|且)读到(?:了)?失败结论/gu, '，检查结果为失败')
  }).join('')
}

function displayMarkdown(tokens: readonly Token[]) {
  return tokens.map(token => {
    if (token.type === 'code') return token.raw
    if (token.type === 'heading' && reviewNoteTitle.test(headingText(token as Tokens.Heading))) return ''
    const text = withoutEvidence(token.raw)
    // Legacy generations sometimes put log and evidence accounting into the student copy.
    return token.type === 'paragraph' ? forStudent(text) : text
  }).join('').trim()
}

/** Project the stored profile into a student-facing outline without editing its evidence. */
export function studentProfileDisplay(markdown: string): { overview: string; chapters: StudentProfileChapter[] } {
  const tokens = lexer(markdown.replace(/^\uFEFF/u, ''))
  const headings = tokens.flatMap((token, index) => token.type === 'heading'
    ? [{ index, heading: token as Tokens.Heading }] : [])
  const overviewHeading = headings.find(({ heading }) => overviewTitle.test(headingText(heading)))
  const firstChapter = headings.find(({ index }) => index > (overviewHeading?.index ?? -1))
  const chapterHeadings = firstChapter ? headings.filter(({ index, heading }) =>
    index >= firstChapter.index && heading.depth <= firstChapter.heading.depth) : []

  if (overviewHeading) {
    const overview = displayMarkdown(tokens.slice(overviewHeading.index + 1, firstChapter?.index))
    const chapters = chapterHeadings.flatMap(({ index, heading }, position) => {
      const title = headingText(heading)
      if (reviewNoteTitle.test(title)) return []
      const content = displayMarkdown(tokens.slice(index + 1, chapterHeadings[position + 1]?.index))
      return content ? [{ title, markdown: content }] : []
    })
    if (overview) return { overview, chapters }
  }

  // Older profiles may be a continuous narrative. Show the opening paragraph and keep the full text reachable.
  const full = displayMarkdown(tokens)
  const opening = tokens.find(token => token.type === 'paragraph' && displayMarkdown([token]))
  const overview = opening ? displayMarkdown([opening]) : full
  return { overview, chapters: overview !== full ? [{ title: '查看完整画像', markdown: full }] : [] }
}
