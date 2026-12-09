import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

export type PreviewTrace = { id: string; vcd: string; label: string }
const Context = createContext<{ traces: Record<string, PreviewTrace>; publish(key: string, value: PreviewTrace | null): void } | null>(null)
export function PreviewTraces({ children }: { children: ReactNode }) {
  const [traces, setTraces] = useState<Record<string, PreviewTrace>>({})
  const publish = useCallback((key: string, trace: PreviewTrace | null) => setTraces(old => {
    const next = { ...old }
    if (trace) next[key] = trace
    else delete next[key]
    return next
  }), [])
  const value = useMemo(() => ({ traces, publish }), [traces, publish])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export const usePreviewTraces = () => useContext(Context)
