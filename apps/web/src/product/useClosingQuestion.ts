import { useEffect, useRef, useState } from 'react'

/** 作答后保留旧问题 240ms：问答卡先收回成输入条，再换回输入框，两个形态之间不留硬切。 */
export function useClosingQuestion<T>(question: T | null | undefined, duration = 240) {
  const [state, setState] = useState<{ value: T; closing: boolean } | null>(
    () => question ? { value: question, closing: false } : null)
  const current = useRef(state)
  current.current = state
  useEffect(() => {
    if (question) { setState({ value: question, closing: false }); return }
    const existing = current.current
    if (!existing) return
    setState({ ...existing, closing: true })
    const timer = window.setTimeout(() => setState(null), duration)
    return () => window.clearTimeout(timer)
  }, [question, duration])
  return state
}
