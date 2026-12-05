import { Icon } from '@xunjie/ui/icons'

/** 与 Solar Linear 的 add 同笔触；图标库没有独立的减号。 */
function MinusIcon() {
  return <svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true" focusable="false">
    <path d="M5 12h14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
}

/** 适应窗口：四角画框，和加减号同一套 24px / 1.5px 线条。 */
function FitIcon() {
  return <svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true" focusable="false"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 3H6a3 3 0 0 0-3 3v3" />
    <path d="M15 3h3a3 3 0 0 1 3 3v3" />
    <path d="M21 15v3a3 3 0 0 1-3 3h-3" />
    <path d="M3 15v3a3 3 0 0 0 3 3h3" />
  </svg>
}

type Props = {
  label: string
  fitLabel: string
  ready: boolean
  percent: number
  canZoomOut: boolean
  canZoomIn: boolean
  fitActive: boolean
  onZoomOut(): void
  onZoomIn(): void
  onFit(): void
  className?: string
}

/** 图片与文档共用的悬浮缩放条。 */
export function ZoomBar({
  label,
  fitLabel,
  ready,
  percent,
  canZoomOut,
  canZoomIn,
  fitActive,
  onZoomOut,
  onZoomIn,
  onFit,
  className,
}: Props) {
  return <div className={['file-zoom', className].filter(Boolean).join(' ')} role="group"
    aria-label={label} data-ready={ready ? '' : undefined} aria-hidden={!ready || undefined}>
    <button type="button" aria-label="缩小" title="缩小" disabled={!ready || !canZoomOut}
      onClick={onZoomOut}><MinusIcon /></button>
    <output aria-live="off" aria-label={`当前显示比例 ${percent}%`}>{percent}%</output>
    <button type="button" aria-label="放大" title="放大" disabled={!ready || !canZoomIn}
      onClick={onZoomIn}><Icon name="add" size={16} variant="linear" /></button>
    <span className="file-zoom-sep" aria-hidden="true" />
    <button type="button" className="file-zoom-reset" aria-label={fitLabel} title={fitLabel}
      aria-pressed={ready ? fitActive : undefined} disabled={!ready} onClick={onFit}><FitIcon /></button>
  </div>
}
