import { useLayoutEffect, useRef, useState } from 'react'

/** 观察标签是否被可用宽度截断；标题的柔化裁切与悬停全名共用这一判据。 */
export function useOverflowingLabel<T extends HTMLElement>(content: unknown, enabled = true) {
  const ref = useRef<T>(null)
  const [truncated, setTruncated] = useState(false)
  useLayoutEffect(() => {
    const label = ref.current
    if (!enabled || !label) {
      setTruncated(false)
      return
    }
    const measure = () => setTruncated(label.scrollWidth > label.clientWidth + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(label)
    return () => observer.disconnect()
  }, [content, enabled])
  return [ref, truncated] as const
}
