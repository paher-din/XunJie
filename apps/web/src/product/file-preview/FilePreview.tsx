import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ComponentType, type PointerEvent as ReactPointerEvent } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
import { previewKind, type PreviewFile, type RelativePreviewAsset } from './file-kind'
import { ZoomBar } from './ZoomBar'
import './file-preview.css'

const PdfFilePreview = lazy(() => import('./PdfFilePreview').then(module => ({ default: module.PdfFilePreview })))
const OfficeFilePreview = lazy(() => import('./OfficeFilePreview').then(module => ({ default: module.OfficeFilePreview })))
const HtmlFilePreview = lazy(() => import('./HtmlFilePreview').then(module => ({ default: module.HtmlFilePreview })))
const TextFilePreview = lazy(() => import('./TextFilePreview').then(module => ({ default: module.TextFilePreview })))

type Props = {
  file: PreviewFile
  relativeAssets?: RelativePreviewAsset[]
  onDownload?: () => void
  showTextCopy?: boolean
  onTextCopyReady?: (copy: (() => Promise<boolean>) | null) => void
}

const MAX_NATURAL_ZOOM = 4
const ZOOM_STEP = 1.25

type ImageView = { zoom: number; x: number; y: number }
type ImageMetrics = {
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  fitScale: number
  maxZoom: number
}

const FIT_VIEW: ImageView = { zoom: 1, x: 0, y: 0 }

function clampImagePan(view: ImageView, metrics: ImageMetrics): ImageView {
  const maxX = Math.max(0, (metrics.width * view.zoom - metrics.viewportWidth) / 2)
  const maxY = Math.max(0, (metrics.height * view.zoom - metrics.viewportHeight) / 2)
  return {
    zoom: view.zoom,
    x: Math.max(-maxX, Math.min(maxX, view.x)),
    y: Math.max(-maxY, Math.min(maxY, view.y)),
  }
}

/** 默认铺满画布：按显示板比例 cover，边缘内容可拖拽查看；「适应」回到完整图片。 */
function fillImageView(metrics: ImageMetrics): ImageView {
  const zoom = Math.max(1, Math.min(
    metrics.maxZoom,
    Math.max(metrics.viewportWidth / metrics.width, metrics.viewportHeight / metrics.height),
  ))
  return clampImagePan({ zoom, x: 0, y: 0 }, metrics)
}

function ImageFilePreview({ file }: { file: PreviewFile }) {
  const [url, setUrl] = useState('')
  const [view, setView] = useState<ImageView>(FIT_VIEW)
  const [metrics, setMetrics] = useState<ImageMetrics | null>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [smooth, setSmooth] = useState(false)
  const [dragging, setDragging] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; panX: number; panY: number } | null>(null)
  const smoothTimer = useRef(0)
  const viewRef = useRef(view)
  const fillMode = useRef(false)
  viewRef.current = view

  const cancelSmooth = useCallback(() => {
    window.clearTimeout(smoothTimer.current)
    setSmooth(false)
  }, [])

  const markSmooth = useCallback(() => {
    setSmooth(true)
    window.clearTimeout(smoothTimer.current)
    smoothTimer.current = window.setTimeout(() => setSmooth(false), 180)
  }, [])

  useEffect(() => () => window.clearTimeout(smoothTimer.current), [])

  useEffect(() => {
    const next = URL.createObjectURL(file.blob)
    setUrl(next)
    setReady(false)
    setFailed(false)
    setMetrics(null)
    setView(FIT_VIEW)
    fillMode.current = false
    cancelSmooth()
    return () => URL.revokeObjectURL(next)
  }, [file, cancelSmooth])

  const measure = useCallback((): ImageMetrics | null => {
    const picture = image.current
    const area = stage.current
    if (!picture || !area) return null
    const width = picture.offsetWidth
    const height = picture.offsetHeight
    const viewportWidth = area.clientWidth
    const viewportHeight = area.clientHeight
    if (!width || !height || !viewportWidth || !viewportHeight) return null
    const fitScale = width / (picture.naturalWidth || width)
    return {
      width,
      height,
      viewportWidth,
      viewportHeight,
      fitScale,
      maxZoom: Math.max(4, Math.min(16, MAX_NATURAL_ZOOM / fitScale)),
    }
  }, [])

  const syncMetrics = useCallback(() => {
    const next = measure()
    if (!next) return
    setMetrics(next)
    setView(current => fillMode.current ? fillImageView(next) : clampImagePan(current, next))
  }, [measure])

  const applyZoom = useCallback((next: number | ((current: number) => number), anchorX = 0, anchorY = 0, animated = false) => {
    const limits = measure()
    if (!limits) return
    fillMode.current = false
    if (animated) markSmooth()
    setView(current => {
      const target = typeof next === 'function' ? next(current.zoom) : next
      const zoom = Math.max(1, Math.min(limits.maxZoom, target))
      if (Math.abs(zoom - current.zoom) < 0.001) return current
      const ratio = zoom / current.zoom
      return clampImagePan({
        zoom,
        x: anchorX - (anchorX - current.x) * ratio,
        y: anchorY - (anchorY - current.y) * ratio,
      }, limits)
    })
  }, [markSmooth, measure])

  // React 的 wheel 监听在根节点上是 passive 的，缩放要在原生监听里才能阻止页面滚动。
  useEffect(() => {
    const area = stage.current
    if (!area) return
    const onWheel = (event: WheelEvent) => {
      if (!ready || !measure()) return
      cancelSmooth()
      event.preventDefault()
      const bounds = area.getBoundingClientRect()
      const anchorX = event.clientX - (bounds.left + bounds.width / 2)
      const anchorY = event.clientY - (bounds.top + bounds.height / 2)
      const rate = event.ctrlKey || event.metaKey ? 0.01 : 0.0015
      applyZoom(zoom => zoom * Math.exp(-event.deltaY * rate), anchorX, anchorY)
    }
    area.addEventListener('wheel', onWheel, { passive: false })
    return () => area.removeEventListener('wheel', onWheel)
  }, [applyZoom, cancelSmooth, measure, ready])

  useEffect(() => {
    const area = stage.current
    if (!area || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncMetrics)
    observer.observe(area)
    return () => observer.disconnect()
  }, [syncMetrics])

  const reset = useCallback((animated = false) => {
    if (animated) markSmooth()
    drag.current = null
    fillMode.current = false
    setDragging(false)
    setView(FIT_VIEW)
  }, [markSmooth])

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const percent = Math.round(view.zoom * (metrics?.fitScale ?? 1) * 100)
  const zoomed = view.zoom > 1.001
  const maxed = view.zoom >= (metrics?.maxZoom ?? 4) - 0.001

  return <div className="file-image-preview" data-failed={failed ? '' : undefined}>
    <div ref={stage} className="file-image-stage" role="group" tabIndex={failed ? -1 : 0}
      aria-busy={(!ready && !failed) || undefined}
      aria-label={failed ? '图片预览' : '图片预览。滚轮缩放，拖拽平移，双击切换适应窗口和放大视图。键盘加减号缩放，0 适应窗口，方向键平移。'}
      data-zoomed={zoomed ? '' : undefined} data-dragging={dragging ? '' : undefined}
      data-smooth={smooth ? '' : undefined}
      onDragStart={event => event.preventDefault()}
      onDoubleClick={event => {
        if (!ready) return
        if (viewRef.current.zoom > 1.001) { reset(true); return }
        const limits = measure()
        if (!limits) return
        const bounds = event.currentTarget.getBoundingClientRect()
        applyZoom(
          limits.fitScale < 0.95 ? 1 / limits.fitScale : 2,
          event.clientX - (bounds.left + bounds.width / 2),
          event.clientY - (bounds.top + bounds.height / 2),
          true,
        )
      }}
      onPointerDown={event => {
        if (event.button !== 0) return
        event.currentTarget.focus({ preventScroll: true })
        cancelSmooth()
        if (!zoomed) return
        const limits = measure()
        if (!limits) return
        drag.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          panX: viewRef.current.x,
          panY: viewRef.current.y,
        }
        fillMode.current = false
        event.currentTarget.setPointerCapture(event.pointerId)
        setDragging(true)
        event.preventDefault()
      }}
      onPointerMove={event => {
        const active = drag.current
        if (!active || active.id !== event.pointerId) return
        const limits = measure()
        if (!limits) return
        setView(current => clampImagePan({
          zoom: current.zoom,
          x: active.panX + event.clientX - active.x,
          y: active.panY + event.clientY - active.y,
        }, limits))
      }}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={() => { drag.current = null; setDragging(false) }}
      onKeyDown={event => {
        const key = event.key
        if (key === '+' || key === '=') {
          event.preventDefault()
          applyZoom(zoom => zoom * ZOOM_STEP, 0, 0, true)
        } else if (key === '-' || key === '_') {
          event.preventDefault()
          applyZoom(zoom => zoom / ZOOM_STEP, 0, 0, true)
        } else if (key === '0') {
          event.preventDefault()
          reset(true)
        } else if (key.startsWith('Arrow') && viewRef.current.zoom > 1.001) {
          const limits = measure()
          if (!limits) return
          event.preventDefault()
          cancelSmooth()
          fillMode.current = false
          const step = event.shiftKey ? 80 : 32
          const dx = key === 'ArrowLeft' ? step : key === 'ArrowRight' ? -step : 0
          const dy = key === 'ArrowUp' ? step : key === 'ArrowDown' ? -step : 0
          setView(current => clampImagePan({ ...current, x: current.x + dx, y: current.y + dy }, limits))
        }
      }}>
      {url && !failed && <img ref={image} src={url} alt={file.name} draggable={false}
        style={{ transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})` }}
        onLoad={() => {
          setFailed(false)
          setReady(true)
          const next = measure()
          if (next) {
            setMetrics(next)
            fillMode.current = true
            setView(fillImageView(next))
          }
        }}
        onError={() => { setFailed(true); setReady(false); cancelSmooth() }} />}
      {failed && <div className="file-image-error" role="alert">
        <Icon name="danger-triangle" size={22} />
        <strong>这张图片无法显示</strong>
        <p>文件可能已损坏。下载原件后可用本地应用打开。</p>
      </div>}
    </div>
    <ZoomBar className="file-image-zoom" label="图片缩放" fitLabel="适应窗口" ready={ready}
      percent={percent} canZoomOut={zoomed} canZoomIn={!maxed} fitActive={!zoomed}
      onZoomOut={() => applyZoom(zoom => zoom / ZOOM_STEP, 0, 0, true)}
      onZoomIn={() => applyZoom(zoom => zoom * ZOOM_STEP, 0, 0, true)}
      onFit={() => reset(true)} />
  </div>
}

function PreviewLoading() {
  const visible = useDelayedFlag(true)
  return <div className="file-preview-loading" aria-busy="true">
    {visible && <div className="file-preview-skeleton" role="status" aria-label="正在准备文件预览">
      {Array.from({ length: 9 }, (_, index) => <span key={index} className={index % 4 === 3 ? 'short' : undefined} />)}
    </div>}
  </div>
}

function Unavailable({ file, onDownload }: Props) {
  return <div className="file-preview-unavailable">
    <p>这种文件暂不支持应用内阅读。</p>
    {onDownload && <Button type="button" onClick={onDownload}>下载原件</Button>}
    <span>{file.name}</span>
  </div>
}

export function FilePreview({ file, relativeAssets, onDownload, showTextCopy, onTextCopyReady }: Props) {
  const kind = previewKind(file.name, file.mediaType)
  const withSuspense = (Component: ComponentType<Props>, props: Props = { file, relativeAssets, onDownload }) =>
    <Suspense fallback={<PreviewLoading />}><Component {...props} /></Suspense>
  const office = (officeKind: import('./OfficeFilePreview').OfficeKind) =>
    <Suspense fallback={<PreviewLoading />}><OfficeFilePreview key={JSON.stringify([file.name, file.mediaType])}
      file={file} kind={officeKind} /></Suspense>
  const textPreview = {
    file,
    relativeAssets,
    onDownload,
    showCopy: showTextCopy !== false,
    onCopyReady: onTextCopyReady,
  } as Props & { markdown?: boolean; showCopy: boolean; onCopyReady?: (copy: (() => Promise<boolean>) | null) => void }
  switch (kind) {
    case 'image': return <ImageFilePreview file={file} />
    case 'pdf': return withSuspense(PdfFilePreview)
    case 'docx': return office('docx')
    case 'presentation': return office('presentation')
    case 'spreadsheet': return office('spreadsheet')
    case 'html': return withSuspense(HtmlFilePreview)
    case 'markdown': return withSuspense(TextFilePreview, { ...textPreview, markdown: true } as Props & { markdown: boolean })
    case 'text': return withSuspense(TextFilePreview, textPreview)
    case 'legacy-word': return office('legacy-word')
    case 'unsupported': return <Unavailable file={file} onDownload={onDownload} />
  }
}
