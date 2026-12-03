import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
import { codeLanguage, fileSizeLabel, type PreviewFile } from './file-kind'

const MAX_TEXT_BYTES = 8 * 1024 * 1024
const MAX_LINES = 100_000

function decodeText(bytes: Uint8Array) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
}

type HighlightedLine = { line: string; parts: { start: number; end: number; type: string }[] }

export function TextFilePreview({ file, markdown = false }: { file: PreviewFile; markdown?: boolean }) {
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; text: string; lines: HighlightedLine[]; truncated: boolean }
    | { status: 'error'; message: string }
  >({ status: 'loading' })
  const [copied, setCopied] = useState(false)
  const showPending = useDelayedFlag(state.status === 'loading')

  useEffect(() => {
    let live = true
    setState({ status: 'loading' })
    void file.blob.arrayBuffer().then(async buffer => {
      if (!live) return
      if (buffer.byteLength > MAX_TEXT_BYTES) {
        setState({ status: 'error', message: `文件超过 ${fileSizeLabel(MAX_TEXT_BYTES)}，请下载后用本机应用打开。` })
        return
      }
      let text: string
      try { text = decodeText(new Uint8Array(buffer)) }
      catch {
        setState({ status: 'error', message: '这个文件不是有效的 UTF-8 文本。' })
        return
      }
      const sourceLines = text.split('\n')
      const truncated = sourceLines.length > MAX_LINES
      const visibleLines = truncated ? sourceLines.slice(0, MAX_LINES) : sourceLines
      if (markdown) {
        setState({ status: 'ready', text, lines: visibleLines.map(line => ({ line, parts: [] })), truncated })
        return
      }
      try {
        const { tokenize } = await import('@astryxdesign/core/CodeBlock')
        if (!live) return
        const highlighted = tokenize(visibleLines.join('\n'), codeLanguage(file.name, file.mediaType))
        setState({
          status: 'ready',
          text,
          truncated,
          lines: visibleLines.map((line, index) => ({
            line,
            parts: highlighted[index] ?? [],
          })),
        })
      } catch {
        setState({ status: 'ready', text, truncated, lines: visibleLines.map(line => ({ line, parts: [] })) })
      }
    }).catch(() => {
      if (live) setState({ status: 'error', message: '文件正文暂时无法读取。' })
    })
    return () => { live = false }
  }, [file, markdown])

  const source = state.status === 'ready' ? state.text : ''
  const body = useMemo(() => state.status === 'ready' && !markdown
    ? state.lines.map(({ line, parts }, lineIndex) => {
      let offset = 0
      const content: ReactNode[] = []
      for (const part of parts) {
        if (part.start > offset) content.push(line.slice(offset, part.start))
        content.push(<span key={part.start} className={`ast-token-${part.type}`}>{line.slice(part.start, part.end)}</span>)
        offset = part.end
      }
      if (offset < line.length) content.push(line.slice(offset))
      return <div className="file-code-line" key={lineIndex}>
        <span className="file-code-number" aria-hidden="true">{lineIndex + 1}</span>
        <span className="file-code-source">{content.length ? content : ' '}</span>
      </div>
    }) : null, [markdown, state])

  if (state.status === 'loading') return <div className="file-preview-loading" aria-busy="true">
    {showPending && <div className="file-preview-skeleton" aria-label="正在准备文本预览" role="status">
      {Array.from({ length: 9 }, (_, index) => <span key={index} className={index % 4 === 3 ? 'short' : undefined} />)}
    </div>}
  </div>

  if (state.status === 'error') return <div className="file-preview-error" role="alert">
    <p>{state.message}</p>
  </div>

  if (markdown) {
    return <div className="file-markdown-preview">
      <TextMarkdown text={source} />
      {state.truncated && <p className="file-preview-note">文件较长，当前只显示前 {MAX_LINES.toLocaleString('zh-CN')} 行。原件内容保持完整。</p>}
    </div>
  }

  return <div className="file-text-preview">
    <div className="file-preview-toolbar">
      <span>{state.lines.length.toLocaleString('zh-CN')} 行</span>
      <Button type="button" variant="outline" onClick={() => void navigator.clipboard.writeText(source).then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      }).catch(() => setCopied(false))}>
        <Icon name={copied ? 'check' : 'copy'} size={14} />{copied ? '已复制' : '复制全文'}
      </Button>
    </div>
    <pre className="file-code-preview" tabIndex={0} aria-label={`${file.name} 代码内容`}>{body}</pre>
    {state.truncated && <p className="file-preview-note">文件较长，当前只显示前 {MAX_LINES.toLocaleString('zh-CN')} 行。原件内容保持完整。</p>}
  </div>
}

function TextMarkdown({ text }: { text: string }) {
  const [View, setView] = useState<React.ComponentType<{ text: string }> | null>(null)
  useEffect(() => {
    let live = true
    void import('../CourseMarkdown').then(module => { if (live) setView(() => module.default) }).catch(() => {})
    return () => { live = false }
  }, [])
  if (!View) return <pre className="file-code-preview"><div className="file-code-line">
    <span className="file-code-number" aria-hidden="true">1</span>
    <span className="file-code-source">{text || ' '}</span>
  </div></pre>
  return <View text={text} />
}
