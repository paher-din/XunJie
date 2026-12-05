// 右侧对话面板沿用导航侧栏的拖拽契约：指针捕获、跟手夹取边界、Escape 撤销、
// 宽度只在本次挂载内保留。区别是面板向左拖动变宽，且收起为 0 宽而不是图标轨道。
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

const MIN_WIDTH = 280
const MAX_WIDTH = 520
const MAX_RATIO = 0.4
const clamp = (width: number, max: number) => Math.max(MIN_WIDTH, Math.min(max, width))

interface Drag {
  pointerId: number
  startX: number
  startWidth: number
  previousWidth: number | null
  moved: boolean
  target: HTMLButtonElement
}

/** 只给右侧面板使用：手柄跨在面板左缘，短竖条落在框外，拖动改变 —details-w。 */
export function useSidePanelResize(shellRef: RefObject<HTMLDivElement | null>,
  panelRef: RefObject<HTMLElement | null>, enabled: boolean) {
  const [width, setWidth] = useState<number | null>(null)
  const [maxWidth, setMaxWidth] = useState(MAX_WIDTH)
  const [resizing, setResizing] = useState(false)
  const drag = useRef<Drag | null>(null)
  const maximum = useRef(MAX_WIDTH)
  maximum.current = maxWidth

  useLayoutEffect(() => {
    if (!enabled) return
    const bounds = shellRef.current?.parentElement
    if (!bounds) return
    const update = () => {
      const next = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(bounds.getBoundingClientRect().width * MAX_RATIO)))
      maximum.current = next
      setMaxWidth(next)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(bounds)
    return () => observer.disconnect()
  }, [enabled, shellRef])

  const finish = useCallback((outcome: 'commit' | 'revert') => {
    const active = drag.current
    if (!active) return
    // 先清空，再释放捕获；lostpointercapture 不能把已经完成的拖动再取消一次。
    drag.current = null
    active.target.ownerDocument.documentElement.classList.remove('xj-details-resizing')
    if (active.target.hasPointerCapture(active.pointerId)) active.target.releasePointerCapture(active.pointerId)
    setResizing(false)
    if (outcome === 'revert') setWidth(active.previousWidth)
  }, [])

  useEffect(() => () => finish('commit'), [enabled, finish])

  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    const delta = active.startX - event.clientX
    if (Math.abs(delta) > 1) active.moved = true
    if (!active.moved) return
    // 起始宽度已经超过当前上限时，保留到松开，避免第一次移动就跳变。
    setWidth(clamp(active.startWidth + delta, Math.max(active.startWidth, maximum.current)))
  }

  const currentWidth = () => width === null
    ? panelRef.current?.getBoundingClientRect().width ?? MIN_WIDTH
    : Math.min(width, maxWidth)

  const handle = enabled ? <button type="button" className="product-details-resize" role="separator"
    aria-label="调整对话宽度" aria-orientation="vertical"
    aria-valuemin={MIN_WIDTH} aria-valuemax={maxWidth}
    aria-valuenow={width === null ? undefined : Math.round(Math.min(width, maxWidth))}
    aria-valuetext={width === null ? '拖动或使用方向键调整对话宽度' : `对话宽度 ${Math.round(Math.min(width, maxWidth))} 像素`}
    title="拖动调整对话宽度"
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary || drag.current) return
      const panel = panelRef.current
      if (!panel) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { pointerId: event.pointerId, startX: event.clientX,
        startWidth: panel.getBoundingClientRect().width, previousWidth: width, moved: false, target: event.currentTarget }
      event.currentTarget.ownerDocument.documentElement.classList.add('xj-details-resizing')
      setResizing(true)
    }}
    onPointerMove={move}
    onPointerUp={event => {
      if (drag.current?.pointerId !== event.pointerId) return
      move(event)
      finish('commit')
    }}
    onPointerCancel={event => { if (drag.current?.pointerId === event.pointerId) finish('commit') }}
    onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) finish('commit') }}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        if (drag.current) finish('revert'); else return
      } else {
        const step = event.shiftKey ? 50 : 10
        const current = currentWidth()
        const max = Math.max(current, maxWidth)
        if (event.key === 'ArrowLeft') setWidth(clamp(current + step, max))
        else if (event.key === 'ArrowRight') setWidth(clamp(current - step, max))
        else if (event.key === 'Home') setWidth(MIN_WIDTH)
        else if (event.key === 'End') setWidth(maxWidth)
        else return
      }
      event.preventDefault()
    }}><span className="product-details-resize-pill" aria-hidden="true" /></button> : null

  return { width: width === null ? null : Math.min(width, maxWidth), maxWidth, resizing, handle }
}
