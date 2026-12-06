import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
import type { PreviewFile } from './file-kind'
import { ZoomBar } from './ZoomBar'

const MIN_ZOOM = 0.5
const MAX_ZOOM = 2.5
const ZOOM_STEP = 1.25

type PendingScroll = {
  zoom: number
  top: number
  left: number
}

function clampZoom(value: number) {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value))
}

export function DocxFilePreview({ file }: { file: PreviewFile }) {
  const body = useRef<HTMLDivElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [zoom, setZoom] = useState(1)
  const [fitActive, setFitActive] = useState(false)
  const zoomRef = useRef(1)
  const fitMode = useRef(false)
  const pendingScroll = useRef<PendingScroll | null>(null)
  const showPending = useDelayedFlag(status === 'loading')
  const ready = status === 'ready'
  zoomRef.current = zoom

  const setZoomValue = useCallback((next: number) => {
    zoomRef.current = next
    setZoom(next)
  }, [])

  const applyZoom = useCallback((next: number, nextFitActive: boolean) => {
    const area = preview.current
    const target = clampZoom(next)
    setFitActive(nextFitActive)
    if (Math.abs(target - zoomRef.current) < 0.001) return
    if (area) {
      pendingScroll.current = {
        zoom: zoomRef.current,
        top: area.scrollTop,
        left: area.scrollLeft,
      }
    }
    setZoomValue(target)
  }, [setZoomValue])

  const fitZoom = useCallback(() => {
    const area = preview.current
    const page = body.current?.querySelector<HTMLElement>('section.file-docx-document')
    if (!area || !page) return 1
    const pageWidth = page.getBoundingClientRect().width / zoomRef.current
    if (!pageWidth) return 1
    const wrapper = page.parentElement
    const wrapperStyle = wrapper ? getComputedStyle(wrapper) : null
    const padding = wrapperStyle
      ? (Number.parseFloat(wrapperStyle.paddingLeft) || 0) + (Number.parseFloat(wrapperStyle.paddingRight) || 0)
      : 0
    return clampZoom(area.clientWidth / (pageWidth + padding))
  }, [])

  const fitToWidth = useCallback(() => {
    fitMode.current = true
    applyZoom(fitZoom(), true)
  }, [applyZoom, fitZoom])

  const stepZoom = useCallback((factor: number) => {
    fitMode.current = false
    applyZoom(zoomRef.current * factor, false)
  }, [applyZoom])

  useEffect(() => {
    let live = true
    const target = body.current
    if (!target) return
    fitMode.current = false
    pendingScroll.current = null
    setZoomValue(1)
    setFitActive(false)
    target.replaceChildren()
    setStatus('loading')
    const rendered = target.ownerDocument.createElement('div')
    void import('docx-preview').then(({ renderAsync }) => renderAsync(file.blob, rendered, rendered, {
      breakPages: true,
      className: 'file-docx-document',
      experimental: true,
      ignoreFonts: false,
      ignoreHeight: false,
      ignoreLastRenderedPageBreak: false,
      ignoreWidth: false,
      inWrapper: true,
      renderAltChunks: false,
      renderChanges: false,
      renderComments: true,
      renderEndnotes: true,
      renderFooters: true,
      renderFootnotes: true,
      renderHeaders: true,
      useBase64URL: true,
    })).then(() => {
      if (!live) return
      for (const link of rendered.querySelectorAll('a[href]')) {
        const href = link.getAttribute('href')?.trim() ?? ''
        if (href.startsWith('#')) continue
        if (!/^https?:\/\//i.test(href)) link.removeAttribute('href')
        else {
          link.setAttribute('target', '_blank')
          link.setAttribute('rel', 'noopener noreferrer')
        }
      }
      target.replaceChildren(...rendered.childNodes)
      setStatus('ready')
    }).catch(() => {
      if (!live) return
      target.replaceChildren()
      setStatus('error')
    })
    return () => {
      live = false
      target.replaceChildren()
    }
  }, [file, setZoomValue])

  useEffect(() => {
    if (status !== 'ready') return
    const area = preview.current
    if (!area || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!fitMode.current) return
      const next = fitZoom()
      if (Math.abs(next - zoomRef.current) >= 0.001) applyZoom(next, true)
    })
    observer.observe(area)
    return () => observer.disconnect()
  }, [applyZoom, fitZoom, status])

  useEffect(() => {
    if (!ready) return
    const area = preview.current
    if (!area) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      fitMode.current = false
      const factor = Math.max(0.8, Math.min(1.25, Math.exp(-event.deltaY * 0.0015)))
      applyZoom(zoomRef.current * factor, false)
    }
    area.addEventListener('wheel', onWheel, { passive: false })
    return () => area.removeEventListener('wheel', onWheel)
  }, [applyZoom, ready])

  useLayoutEffect(() => {
    const area = preview.current
    const pending = pendingScroll.current
    if (!area || !pending) return
    pendingScroll.current = null
    const ratio = zoom / pending.zoom
    area.scrollTop = Math.max(0, pending.top * ratio)
    area.scrollLeft = Math.max(0, pending.left * ratio)
  }, [zoom])

  const percent = Math.round(zoom * 100)

  return <div className="file-docx-preview-shell" style={{ '--docx-zoom': zoom } as CSSProperties}>
    <div ref={preview} className="file-docx-preview" role="region"
      tabIndex={ready ? 0 : -1}
      aria-label="Word 文档预览。按住 Control 或 Command 滚动滚轮缩放，按加号、减号缩放，按 0 适应宽度。"
      aria-busy={status === 'loading' || undefined}
      onKeyDown={event => {
        if (!ready || event.target !== event.currentTarget) return
        const key = event.key
        if (key === '+' || key === '=') {
          event.preventDefault()
          stepZoom(ZOOM_STEP)
        } else if (key === '-' || key === '_') {
          event.preventDefault()
          stepZoom(1 / ZOOM_STEP)
        } else if (key === '0') {
          event.preventDefault()
          fitToWidth()
        }
      }}>
      {status === 'loading' && <div className="file-preview-loading" aria-busy="true">
        {showPending && <div className="file-preview-skeleton file-preview-skeleton--page" role="status" aria-label="正在准备 Word 预览" />}
      </div>}
      {status === 'error' && <div className="file-preview-error" role="alert">
        <p>暂时无法预览这份 Word 文档。</p>
      </div>}
      <div ref={body} hidden={!ready} />
    </div>
    <ZoomBar className="file-docx-zoom" label="Word 文档缩放" fitLabel="适应宽度" ready={ready}
      percent={percent} canZoomOut={zoom > MIN_ZOOM + 0.001} canZoomIn={zoom < MAX_ZOOM - 0.001}
      fitActive={fitActive} onZoomOut={() => stepZoom(1 / ZOOM_STEP)} onZoomIn={() => stepZoom(ZOOM_STEP)}
      onFit={fitToWidth} />
  </div>
}
