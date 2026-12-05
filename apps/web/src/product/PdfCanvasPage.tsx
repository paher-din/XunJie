import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import type { PdfDocument, PdfRegion } from '@xunjie/contracts/pdf-materials'
import type { RenderTask } from 'pdfjs-dist'
import { pdfNativePageSize } from './pdfScroll'
import { TextLayer } from './pdfTextEngine'
import type { OpenPdfDocument } from './usePdfDocument'
import type { PdfSize } from './pdfZoom'

const maxEdge = 4096
const maxPixels = 8 * 1024 * 1024
const emptySizes: ReadonlyMap<number, PdfSize> = new Map()

/** Read intrinsic CSS page sizes once per local document; pages themselves render lazily. */
export function usePdfPageSizes(open: OpenPdfDocument | undefined, document: PdfDocument | null) {
  const [sizes, setSizes] = useState<{ documentId: string; map: ReadonlyMap<number, PdfSize> } | null>(null)
  useEffect(() => {
    if (!open || !document) return
    let active = true
    const documentId = document.documentId
    void (async () => {
      const source = await open()
      if (!active) return
      const map = new Map<number, PdfSize>()
      const count = Math.min(document.pageCount, source.document.numPages)
      for (let start = 1; start <= count && active; start += 16) {
        const end = Math.min(count, start + 15)
        for (let pageNumber = start; pageNumber <= end && active; pageNumber++) {
          const page = await source.document.getPage(pageNumber)
          if (!active) return
          map.set(pageNumber, pdfNativePageSize(page.getViewport({ scale: 1 })))
        }
        if (start + 16 <= count && active) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      }
      if (active) setSizes({ documentId, map })
    })().catch(() => { /* Page placeholders remain usable if one intrinsic size cannot be read. */ })
    return () => { active = false }
  }, [open, document])
  return document && sizes?.documentId === document.documentId ? sizes.map : emptySizes
}

type Drag = { pointerId: number; start: { x: number; y: number }; current: { x: number; y: number } }

function normalizeRegion(start: { x: number; y: number }, end: { x: number; y: number }): PdfRegion | null {
  const x = Math.min(start.x, end.x), y = Math.min(start.y, end.y)
  const width = Math.min(1 - x, Math.abs(end.x - start.x)), height = Math.min(1 - y, Math.abs(end.y - start.y))
  return width > 0.002 && height > 0.002 ? { x, y, width, height } : null
}

function regionStyle(region: PdfRegion) {
  return { left: `${region.x * 100}%`, top: `${region.y * 100}%`,
    width: `${region.width * 100}%`, height: `${region.height * 100}%` }
}

export function PdfCanvasPage({ open, pageNumber, label, size, percent, selecting, selection, onSelect, viewport, lazy }: {
  open: OpenPdfDocument
  pageNumber: number
  label?: string
  size?: PdfSize
  percent: number
  selecting: boolean
  selection: { page: number; region: PdfRegion } | null
  onSelect(page: number, region: PdfRegion | null): void
  viewport: RefObject<HTMLDivElement | null>
  lazy: boolean
}) {
  const article = useRef<HTMLElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const textFrame = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [measured, setMeasured] = useState<PdfSize>()
  const [near, setNear] = useState(() => !lazy)
  const [drawn, setDrawn] = useState(false)
  const [draft, setDraft] = useState<PdfRegion | null>(null)
  const [error, setError] = useState('')
  const pageSize = size ?? measured
  const visibleRegion = selection?.page === pageNumber ? selection.region : null
  const shownRegion = draft ?? visibleRegion
  const width = pageSize?.width
  const height = pageSize?.height

  useEffect(() => {
    if (!lazy) { setNear(true); return }
    const target = article.current, root = viewport.current
    if (!target || !root) return
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1]
      if (entry) setNear(entry.isIntersecting)
    }, { root, rootMargin: '600px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [lazy, viewport])

  useEffect(() => {
    let active = true
    setError('')
    void open().then(async source => {
      const page = await source.document.getPage(pageNumber)
      if (active) setMeasured(pdfNativePageSize(page.getViewport({ scale: 1 })))
    }).catch(() => { if (active) setError('这一页无法读取。') })
    return () => { active = false }
  }, [open, pageNumber])

  useEffect(() => {
    const element = frame.current
    if (!element || !near) return
    let generation = 0
    let timer: number | undefined
    let task: RenderTask | undefined
    let canvas: HTMLCanvasElement | undefined
    let requested = 0

    const release = () => {
      task?.cancel()
      task = undefined
      if (canvas) { canvas.width = 0; canvas.height = 0; canvas = undefined }
      element.replaceChildren()
      setDrawn(false)
    }

    const render = async (pixelWidth: number, current: number) => {
      const source = await open()
      if (current !== generation) return
      const page = await source.document.getPage(pageNumber)
      if (current !== generation) return
      const base = page.getViewport({ scale: 1 })
      const cssWidth = Math.max(1, element.getBoundingClientRect().width)
      const cssScale = cssWidth / Math.max(1, base.width * 96 / 72)
      const deviceScale = Math.min(window.devicePixelRatio || 1, 2)
      let scale = cssScale * 96 / 72 * deviceScale
      scale = Math.min(scale, maxEdge / base.width, maxEdge / base.height,
        Math.sqrt(maxPixels / Math.max(1, base.width * base.height)))
      if (!Number.isFinite(scale) || scale <= 0) throw new Error('页面尺寸无效。')
      const viewport = page.getViewport({ scale })
      const next = document.createElement('canvas')
      next.width = Math.max(1, Math.min(maxEdge, Math.round(viewport.width)))
      next.height = Math.max(1, Math.min(maxEdge, Math.round(viewport.height)))
      task = page.render({ canvas: next, viewport, background: 'rgb(255,255,255)' })
      await task.promise
      if (current !== generation) {
        next.width = 0; next.height = 0
        return
      }
      task = undefined
      if (canvas && canvas !== next) { canvas.width = 0; canvas.height = 0 }
      canvas = next
      element.replaceChildren(next)
      setDrawn(true)
      requested = pixelWidth
    }

    const schedule = () => {
      if (!near) return
      const target = Math.ceil(Math.max(1, element.getBoundingClientRect().width) / 128) * 128
      if (target === requested) return
      requested = target
      const current = ++generation
      window.clearTimeout(timer)
      task?.cancel(); task = undefined
      timer = window.setTimeout(() => {
        void render(target, current).catch(() => {
          if (current === generation) { release(); setError('这一页无法渲染。') }
        })
      }, requested === 0 ? 0 : 120)
    }

    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    schedule()
    return () => {
      ++generation
      observer.disconnect()
      window.clearTimeout(timer)
      release()
    }
  }, [open, pageNumber, near, percent, width, height])

  useEffect(() => {
    const element = frame.current
    if (!element) return
    if (!near || !drawn) element.replaceChildren()
  }, [near, drawn])

  useEffect(() => {
    const element = textFrame.current
    if (!element || !near) return
    let generation = 0
    let timer: number | undefined
    let layer: TextLayer | undefined
    const release = () => {
      layer?.cancel()
      layer = undefined
      element.replaceChildren()
    }
    const render = async (current: number) => {
      const source = await open()
      if (current !== generation) return
      const page = await source.document.getPage(pageNumber)
      if (current !== generation) return
      const base = page.getViewport({ scale: 1 })
      const cssWidth = Math.max(1, element.getBoundingClientRect().width)
      const scale = cssWidth / Math.max(1, base.width)
      const viewport = page.getViewport({ scale })
      element.style.setProperty('--scale-factor', String(scale))
      element.style.setProperty('--total-scale-factor', String(scale))
      element.replaceChildren()
      const next = new TextLayer({ textContentSource: page.streamTextContent(), container: element, viewport })
      layer = next
      await next.render()
      if (current !== generation) next.cancel()
    }
    const schedule = () => {
      if (!near || element.getBoundingClientRect().width <= 0) return
      const current = ++generation
      window.clearTimeout(timer)
      timer = window.setTimeout(() => { void render(current).catch(() => { if (current === generation) release() }) }, 120)
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    schedule()
    return () => {
      ++generation
      observer.disconnect()
      window.clearTimeout(timer)
      release()
    }
  }, [open, pageNumber, near, percent, width, height])

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) }
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    current.current = point(event)
    setDraft(normalizeRegion(current.start, current.current))
  }
  const finish = (event: PointerEvent<HTMLDivElement>, cancel = false) => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    setDraft(null)
    onSelect(pageNumber, cancel ? null : normalizeRegion(current.start, point(event)))
  }

  return <article className="pdf-page" data-pdf-page={pageNumber} tabIndex={-1} ref={article}
    aria-label={label && label !== String(pageNumber) ? `第 ${pageNumber} 页，页标签 ${label}` : `第 ${pageNumber} 页`}
    style={pageSize ? { width: pageSize.width * percent / 100 } : undefined}>
    <div className={'pdf-page-canvas' + (selecting ? ' selecting' : '')}
      style={pageSize ? { aspectRatio: `${pageSize.width} / ${pageSize.height}` } : undefined}>
      <div className="pdf-page-surface" ref={frame} />
      <div className="pdf-page-text-layer" ref={textFrame} aria-hidden="true" />
      {error ? <p className="pdf-error" role="status">{error}</p> : !drawn && <span className="pdf-page-placeholder" aria-hidden="true">第 {pageNumber} 页</span>}
      {selecting && <div className="pdf-page-selection" onPointerDown={event => {
        if (event.button !== 0 || drag.current) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        const start = point(event)
        drag.current = { pointerId: event.pointerId, start, current: start }
        setDraft(null)
        onSelect(pageNumber, null)
      }} onPointerMove={move} onPointerUp={event => finish(event)}
        onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => {
          if (drag.current?.pointerId === event.pointerId) { drag.current = null; setDraft(null); onSelect(pageNumber, null) }
        }}>
        {shownRegion && <div className="pdf-region" style={regionStyle(shownRegion)} />}
      </div>}
    </div>
  </article>
}
