import { useEffect, useRef, useState } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { materialSearchResultSchema, type MaterialSearchMatch, type MaterialSearchResult } from '@xunjie/contracts/personal-materials'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { Icon } from '@xunjie/ui/icons'
import { learningRequest } from './learningTransport'

type LocationResult = { ok: true } | { ok: false; reason: string }

function coverageText(result: MaterialSearchResult) {
  const pages = result.coverage.pdfPages
  let unavailable = 0
  for (const source of result.sources) {
    if (source.pages) {
      if (source.pages.pendingPages === null) unavailable++
    } else if (['not-indexed', 'partial-failure', 'missing', 'no-access'].includes(source.state)) unavailable++
  }
  const searched = pages?.searchedPages, pending = pages?.pendingPages, failed = pages?.failedPages
  return [searched ? `已查 ${searched} 个 PDF 页面` : '', pending ? `${pending} 页待处理` : '',
    failed ? `${failed} 页读取失败` : '', unavailable ? `${unavailable} 项资料暂不可检索` : '',
    result.sourcesTruncated ? '仅显示部分来源的覆盖情况' : ''].filter(Boolean).join(' · ')
}

export function WorkspaceMaterialSearch({ activity, spaceKey, namespace, onOpen }: {
  activity: LearningActivity; spaceKey: string; namespace: string; onOpen(match: MaterialSearchMatch): Promise<LocationResult>
}) {
  const [query, setQuery] = useState(''), [result, setResult] = useState<MaterialSearchResult>()
  const [busy, setBusy] = useState(false), [expanded, setExpanded] = useState(false), [limit, setLimit] = useState(5)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  async function search() {
    const term = query.trim()
    if (!term) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setBusy(true); setError(''); setResult(undefined); setExpanded(true); setLimit(5)
    try {
      const value = await learningRequest(activity, spaceKey, namespace, 'materials/' + activity.activityId + '/search', { query: term }, controller.signal)
      if (!controller.signal.aborted) setResult(materialSearchResultSchema.parse(value))
    } catch {
      if (!controller.signal.aborted) setError('资料搜索未完成，请重试。')
    } finally { if (!controller.signal.aborted) setBusy(false) }
  }
  async function open(match: MaterialSearchMatch) {
    const current = request.current
    setBusy(true); setError('')
    try {
      const location = await onOpen(match)
      if (current?.signal.aborted || request.current !== current) return
      if (location.ok) setExpanded(false)
      else setError(location.reason)
    } catch { if (!current?.signal.aborted) setError('原资料暂时无法打开。') }
    finally { if (!current?.signal.aborted) setBusy(false) }
  }
  return <div className="workspace-material-search">
    <form role="search" aria-label="搜索全部学习资料" onSubmit={event => { event.preventDefault(); void search() }}>
      <label><Icon name="minimalistic-magnifier" size={16} />
        <input type="search" aria-label="搜索全部资料" placeholder="搜索全部资料" value={query} maxLength={200}
          onChange={event => {
            request.current?.abort(); setQuery(event.target.value); setResult(undefined); setExpanded(false); setBusy(false); setError('')
          }} /></label>
      <Button type="submit" variant="outline" disabled={busy || !query.trim()}>搜索</Button>
      {result && <Button type="button" variant="outline" aria-expanded={expanded} disabled={busy}
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起结果' : '查看结果'}</Button>}
    </form>
    {expanded && <section className="workspace-material-results" aria-label="资料搜索结果" aria-busy={busy}>
      <p role="status">{error || (busy && !result ? '正在搜索…' : result ? [
        result.matches.length ? `${result.matches.length} 条匹配${result.truncated ? '（另有匹配）' : ''}` :
          result.coverage.searchedSourceCount ? '已查范围内没有匹配' : '暂无可检索内容', coverageText(result)].filter(Boolean).join(' · ') : '')}</p>
      {!!result?.matches.length && <ol>{result.matches.slice(0, limit).map((match, index) => {
        const { source, locator } = match
        const origin = source.kind === 'course-material' ? '课程材料' : source.kind === 'pdf' ? '个人 PDF' : '个人笔记'
        const method = match.readMethod === 'ocr-pdf-text' ? 'OCR 识别' : match.readMethod === 'native-pdf-text' ? '原生文字' : ''
        return <li key={source.kind + source.id + ':' + index}><button type="button" disabled={busy} onClick={() => void open(match)}>
          <strong>{source.label}</strong><span>{[origin, locator.page ? `第 ${locator.page} 页` : locator.line ? `第 ${locator.line} 行` : '', method].filter(Boolean).join(' · ')}</span>
          <small>{match.excerpt}</small>
        </button></li>
      })}</ol>}
      {result && result.matches.length > limit && <Button type="button" variant="outline" onClick={() => setLimit(result.matches.length)}>显示其余 {result.matches.length - limit} 条</Button>}
    </section>}
  </div>
}
