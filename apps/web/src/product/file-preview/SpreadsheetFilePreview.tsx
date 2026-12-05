import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
import type { PreviewFile } from './file-kind'

type Cell = { value: string; formula?: string; type: string }
type SheetResult = {
  type: 'sheet-result'
  requestId: number
  error?: string
  name?: string
  names?: string[]
  rows?: Cell[][]
  truncated?: boolean
}

const PAGE_ROWS = 100

export function SpreadsheetFilePreview({ file }: { file: PreviewFile }) {
  const worker = useRef<Worker | null>(null)
  const request = useRef(0)
  const tableWrap = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [names, setNames] = useState<string[]>([])
  const [sheet, setSheet] = useState('')
  const [rows, setRows] = useState<Cell[][]>([])
  const [truncated, setTruncated] = useState(false)
  const [page, setPage] = useState(0)
  const [switching, setSwitching] = useState(false)
  const showPending = useDelayedFlag(status === 'loading')

  useEffect(() => {
    let live = true
    const instance = new Worker(new URL('./spreadsheet-worker.ts', import.meta.url), { type: 'module' })
    worker.current = instance
    instance.addEventListener('message', event => {
      const result = event.data as SheetResult
      if (!live || result.requestId !== request.current) return
      if (result.error || !result.rows || !result.name || !result.names) {
        setError('表格暂时无法显示。')
        setStatus('error')
        setSwitching(false)
        return
      }
      setNames(result.names)
      setSheet(result.name)
      setRows(result.rows)
      setTruncated(!!result.truncated)
      setPage(0)
      setStatus('ready')
      setSwitching(false)
    })
    void file.blob.arrayBuffer().then(buffer => {
      if (!live) return
      request.current++
      instance.postMessage({ type: 'open', requestId: request.current, buffer }, [buffer])
    }).catch(() => {
      if (live) {
        setError('表格暂时无法读取。')
        setStatus('error')
      }
    })
    return () => {
      live = false
      worker.current = null
      instance.terminate()
    }
  }, [file])

  const selectSheet = (name: string) => {
    if (!worker.current || name === sheet || switching) return
    request.current++
    setSwitching(true)
    worker.current.postMessage({ type: 'sheet', requestId: request.current, name })
  }

  // 换工作表后从第一行读：在绘制前归零，旧表不会先停在上一张表的滚动位置。
  useLayoutEffect(() => {
    const wrap = tableWrap.current
    if (wrap) wrap.scrollTop = 0
  }, [sheet])

  const scrollToTop = () => {
    const wrap = tableWrap.current
    if (wrap) wrap.scrollTop = 0
  }

  if (status === 'loading') return <div className="file-preview-loading" aria-busy="true">
    {showPending && <div className="file-preview-skeleton file-preview-skeleton--sheet" role="status" aria-label="正在准备表格预览" />}
  </div>
  if (status === 'error') return <div className="file-preview-error" role="alert"><p>{error}</p></div>

  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_ROWS))
  const visibleRows = rows.slice(page * PAGE_ROWS, (page + 1) * PAGE_ROWS)
  const columns = Math.max(0, ...visibleRows.map(row => row.length))
  return <div className="file-spreadsheet-preview" aria-busy={switching || undefined}>
    <div className="file-preview-toolbar">
      {names.length > 1 ? <label className="file-sheet-picker">
        <span>工作表</span>
        <select value={sheet} disabled={switching} onChange={event => selectSheet(event.currentTarget.value)}>
          {names.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label> : <span>{sheet}</span>}
      <span className="file-sheet-range">
        第 {page * PAGE_ROWS + 1}–{Math.min(rows.length, (page + 1) * PAGE_ROWS)} 行
      </span>
      <div className="file-sheet-pages">
        <Button type="button" variant="outline" disabled={switching || page <= 0} aria-label="上一组行"
          onClick={() => { setPage(value => Math.max(0, value - 1)); scrollToTop() }}>
          <Icon name="alt-arrow-left" size={15} />
        </Button>
        <Button type="button" variant="outline" disabled={switching || page >= pageCount - 1} aria-label="下一组行"
          onClick={() => { setPage(value => Math.min(pageCount - 1, value + 1)); scrollToTop() }}>
          <Icon name="alt-arrow-right" size={15} />
        </Button>
      </div>
    </div>
    <div ref={tableWrap} className="file-sheet-table-wrap" tabIndex={0} aria-label={`${sheet} 单元格内容`}>
      <table className="file-sheet-table">
        <tbody>{visibleRows.map((row, rowIndex) => <tr key={page * PAGE_ROWS + rowIndex}>
          <th scope="row">{page * PAGE_ROWS + rowIndex + 1}</th>
          {Array.from({ length: columns }, (_, columnIndex) => {
            const cell = row[columnIndex]
            return <td key={columnIndex} title={cell?.formula ? `公式：=${cell.formula}` : cell?.value || undefined}>
              <span>{cell?.value}</span>
              {cell?.formula && <small>fx</small>}
            </td>
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {(truncated || names.length > 1) && <p className="file-preview-note">
      {truncated ? '这里显示首个工作表的缓存值。' : ''}{names.length > 1 ? ' 其余工作表可从上方切换。' : ''}
    </p>}
  </div>
}
