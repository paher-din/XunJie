import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { useDelayedFlag } from '../lib/useDelayedFlag'

const srOnly: CSSProperties = {
  position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
  overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap', border: 0,
}

/**
 * 整区替换：骨架出现后至少留 500ms，再让正式内容接管。
 * 快于 300ms 的读取完全不出现骨架；等待期间只给读屏一个状态。
 */
export function SkeletonSwap({ loading, skeleton, children, label = '内容正在准备', delay = 300, minVisible = 500, onReveal }: {
  loading: boolean
  skeleton: ReactNode
  children: ReactNode
  label?: string
  delay?: number
  minVisible?: number
  /** 正式内容真正接管的这一帧：子内容已在 DOM 里，尚未绘制。需要首帧前摆位（例如滚动到底）的调用方在这里做。 */
  onReveal?: () => void
}) {
  const visible = useDelayedFlag(loading, delay, minVisible)
  const wasVisible = useRef(false)
  useLayoutEffect(() => {
    if (wasVisible.current && !visible) onReveal?.()
    wasVisible.current = visible
  }, [visible, onReveal])
  if (visible) return <>{skeleton}</>
  if (loading) return <span role="status" aria-label={label} style={srOnly} />
  return <>{children}</>
}

/**
 * 只延迟骨架本身：用于 Suspense fallback、局部占位。
 * 这些位置由父级决定何时卸载骨架，无法保证最短停留，但仍避免 <300ms 的闪烁。
 */
export function DelayedSkeleton({ active = true, delay = 300, label, children }: {
  active?: boolean
  delay?: number
  label?: string
  children: ReactNode
}) {
  const visible = useDelayedFlag(active, delay, 0)
  if (visible) return <>{children}</>
  return active && label ? <span role="status" aria-label={label} style={srOnly} /> : null
}
