import { useEffect, useRef, useState } from 'react'

/**
 * 加载态的时间闸门：300ms 内不出现，出现后至少保留 500ms。
 *
 * active 表示“还没有内容可显示”。后台校准、刷新已有内容不要传 true，
 * 否则会把旧内容换成骨架。
 */
export function useDelayedFlag(active: boolean, delay = 300, minVisible = 500): boolean {
  const [visible, setVisible] = useState(false)
  const shownAt = useRef(0)
  const shown = useRef(false)

  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => {
      if (shown.current) return
      shown.current = true
      shownAt.current = Date.now()
      setVisible(true)
    }, delay)
    return () => window.clearTimeout(timer)
  }, [active, delay])

  useEffect(() => {
    if (active || !visible) return
    const rest = Math.max(0, minVisible - (Date.now() - shownAt.current))
    const timer = window.setTimeout(() => {
      shown.current = false
      setVisible(false)
    }, rest)
    return () => window.clearTimeout(timer)
  }, [active, visible, minVisible])

  return visible
}
