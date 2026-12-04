import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react'
import { Toaster as Sonner, toast, type ToasterProps } from 'sonner'
import { Icon } from '../icons'
import './sonner.css'

export { toast }
export type ToastKind = 'error' | 'success' | 'info' | 'warning'
export { NotificationStack } from './notifications'
export type { NotificationAction, NotificationItem, NotificationStackProps, NotificationTone } from './notifications'

/** Mount once at the application root; colors follow the host's theme tokens. */
export function Toaster(props: ToasterProps) {
  return <Sonner position="top-center" offset={16} mobileOffset={12} visibleToasts={1} closeButton
    duration={5000} gap={8} className="xj-toaster" containerAriaLabel="操作提示" customAriaLabel="操作提示"
    icons={{ success: <Icon name="check-circle" tone="neutral" size={18} />, info: <Icon name="info-circle" tone="neutral" size={18} />,
      warning: <Icon name="danger-triangle" tone="neutral" size={18} />, error: <Icon name="danger-triangle" tone="neutral" size={18} /> }}
    style={{ '--normal-bg': 'var(--raised)', '--normal-text': 'var(--ink)',
      '--normal-border': 'var(--line)', '--normal-bg-hover': 'var(--hover-bg)',
      '--normal-border-hover': 'var(--line-strong)', '--border-radius': '16px' } as CSSProperties}
    toastOptions={{ closeButtonAriaLabel: '关闭提示' }} {...props} />
}

/** Bridge existing operation state without repeating feedback on polling or re-renders. */
export function useToastFeedback(message: string | null | undefined, kind: ToastKind = 'error') {
  const id = useId()
  const previous = useRef<{ message: string; kind: ToastKind } | null>(null)
  useEffect(() => {
    if (!message) {
      if (previous.current) toast.dismiss(id)
      previous.current = null
      return
    }
    if (previous.current?.message === message && previous.current.kind === kind) return
    previous.current = { message, kind }
    toast[kind](message, { id, duration: kind === 'error' ? 8000 : 5000 })
  }, [message, kind, id])
}

/** Compatibility for controlled student surfaces; all rendering is owned by Sonner. */
export function Toast({ children, role = 'status' }: { children: ReactNode; role?: 'status' | 'alert' }) {
  const id = useId()
  const previous = useRef<{ children: ReactNode; role: string } | null>(null)
  useEffect(() => {
    if (!children) { if (previous.current) toast.dismiss(id); previous.current = null; return }
    if (previous.current?.children === children && previous.current.role === role) return
    previous.current = { children, role }
    const options = { id, duration: role === 'alert' ? 8000 : 5000 }
    if (role === 'alert') toast.error(children, options)
    else toast(children, options)
  }, [children, role, id])
  return null
}
