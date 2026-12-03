import { useEffect, useRef, useState } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
import type { PreviewFile } from './file-kind'

export function PdfFilePreview({ file }: { file: PreviewFile }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const document = useRef<PDFDocumentProxy | null>(null)
  const loading = useRef<PDFDocumentLoadingTask | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [pages, setPages] = useState(0)
  const [page, setPage] = useState(1)
  const [message, setMessage] = useState('')
  const showPending = useDelayedFlag(status === 'loading')

  useEffect(() => {
    let live = true
    void import('../pdfTextEngine').then(({ openPdfText }) => file.blob.arrayBuffer().then(buffer => {
      const task = openPdfText(new Uint8Array(buffer))
      loading.current = task
      return task.promise.then(value => {
        if (!live) return
        document.current = value
        setPages(value.numPages)
        setPage(1)
        setStatus('ready')
      })
    })).catch(() => {
      if (!live) return
      setMessage('PDF 暂时无法打开。')
      setStatus('error')
    })
    return () => {
      live = false
      void loading.current?.destroy()
      loading.current = null
      document.current = null
    }
  }, [file])

  useEffect(() => {
    const pdf = document.current, target = canvas.current
    if (!pdf || !target || status !== 'ready') return
    let live = true
    let renderTask: { cancel(): void } | undefined
    void pdf.getPage(page).then(rendered => {
      if (!live) return
      const viewport = rendered.getViewport({ scale: 1.35 })
      const context = target.getContext('2d')
      if (!context) throw new Error('Canvas unavailable')
      target.width = Math.floor(viewport.width)
      target.height = Math.floor(viewport.height)
      renderTask = rendered.render({ canvasContext: context, viewport, canvas: target })
      return (renderTask as unknown as { promise: Promise<void> }).promise
    }).catch(error => {
      if (!live || (error as { name?: string }).name === 'RenderingCancelledException') return
      setMessage('这一页暂时无法显示。')
    })
    return () => {
      live = false
      renderTask?.cancel()
    }
  }, [page, status])

  if (status === 'loading') return <div className="file-preview-loading" aria-busy="true">
    {showPending && <div className="file-preview-skeleton file-preview-skeleton--page" role="status" aria-label="正在准备 PDF 预览" />}
  </div>
  if (status === 'error') return <div className="file-preview-error" role="alert"><p>{message}</p></div>
  return <div className="file-pdf-preview">
    <div className="file-preview-toolbar">
      <Button type="button" variant="outline" disabled={page <= 1} aria-label="上一页" onClick={() => setPage(value => Math.max(1, value - 1))}>
        <Icon name="alt-arrow-left" size={15} />
      </Button>
      <span>{page} / {pages}</span>
      <Button type="button" variant="outline" disabled={page >= pages} aria-label="下一页" onClick={() => setPage(value => Math.min(pages, value + 1))}>
        <Icon name="alt-arrow-right" size={15} />
      </Button>
    </div>
    <div className="file-pdf-page"><canvas ref={canvas} /></div>
    {message && <p className="file-preview-note" role="alert">{message}</p>}
  </div>
}
