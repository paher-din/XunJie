import { useEffect, useRef } from 'react'

export function useViewPolling(read: () => Promise<unknown>, scope: string, interval: number, enabled = true, wake?: string, immediate = true) {
  const current = useRef({ read, interval })
  current.current = { read, interval }
  const running = useRef<{ scope: string; promise: Promise<unknown> } | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      clearTimeout(timer)
      if (!live || document.hidden) return
      try {
        if (running.current?.scope === scope) await running.current.promise.catch(() => {})
        if (!live || document.hidden) return
        const pending = current.current.read()
        running.current = { scope, promise: pending }
        try { await pending } finally { if (running.current?.promise === pending) running.current = null }
      } catch {}
      finally { if (live && !document.hidden) timer = setTimeout(() => { void poll() }, current.current.interval) }
    }
    const resume = () => { if (!document.hidden && running.current?.scope !== scope) void poll() }
    if (immediate) void poll()
    else timer = setTimeout(() => { void poll() }, current.current.interval)
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      live = false; clearTimeout(timer)
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [scope, enabled, wake, interval])
}

/** 资料区自身的重新核对：进入、窗口重新获得焦点、页签重新可见时读一次。
 *  个人资料归本机运行时所有，联网状态不构成新鲜度信号，所以不监听 online、也不定时轮询。 */
export function useResumeRefresh(read: () => Promise<unknown>) {
  const current = useRef(read)
  current.current = read
  const running = useRef<Promise<unknown> | null>(null)
  const scheduled = useRef(false)
  useEffect(() => {
    let live = true
    const start = () => {
      scheduled.current = false
      if (!live || document.hidden || running.current) return
      const pending = (async () => {
        try { await current.current() } catch {}
      })()
      running.current = pending
      void pending.finally(() => { if (running.current === pending) running.current = null })
    }
    const run = () => {
      if (!live || document.hidden || running.current || scheduled.current) return
      scheduled.current = true
      queueMicrotask(start)
    }
    run()
    window.addEventListener('focus', run)
    document.addEventListener('visibilitychange', run)
    return () => {
      live = false; scheduled.current = false
      window.removeEventListener('focus', run)
      document.removeEventListener('visibilitychange', run)
    }
  }, [])
}
