import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from '../icons'
import './WorkspaceToolbar.css'

/** A non-modal disclosure for related workspace controls; business state stays with its caller. */
export interface WorkspacePopoverProps {
  label: string
  icon?: IconName
  children: ReactNode
  closeOnAction?: boolean
  attention?: boolean
  accessibleLabel?: string
  triggerContent?: ReactNode
  triggerClassName?: string
  align?: 'start' | 'end'
  /** 裸触发：不加 ws-btn 外壳与尾部箭头，让 triggerContent 原样作为触发器（如行内引用标签）。 */
  bare?: boolean
  openOnHover?: boolean
}

export function WorkspacePopover({ label, icon, children, closeOnAction = false, attention = false, accessibleLabel,
  triggerContent, triggerClassName, align = 'end', bare = false, openOnHover = false }: WorkspacePopoverProps) {
  const [mode, setMode] = useState<'hover' | 'explicit' | null>(null)
  const open = mode !== null
  const [position, setPosition] = useState({ top: 0, left: 0 })
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const hoverExit = useRef<number | undefined>(undefined)
  const id = useId()

  useEffect(() => () => window.clearTimeout(hoverExit.current), [])

  const cancelHoverExit = () => window.clearTimeout(hoverExit.current)
  const scheduleHoverExit = () => {
    cancelHoverExit()
    hoverExit.current = window.setTimeout(() => {
      if (!panel.current?.contains(document.activeElement)) setMode(current => current === 'hover' ? null : current)
    }, 180)
  }

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      if (!trigger.current || !panel.current) return
      const anchor = trigger.current.getBoundingClientRect()
      const box = panel.current.getBoundingClientRect()
      setPosition({
        left: Math.max(12, Math.min(align === 'start' ? anchor.left : anchor.right - box.width, window.innerWidth - box.width - 12)),
        top: Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - box.height - 12)),
      })
    }
    place()
    const observer = new ResizeObserver(place)
    if (panel.current) observer.observe(panel.current)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, align])

  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setMode(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || panel.current?.querySelector('[data-ui-select-trigger][aria-expanded="true"]')) return
      if (event.key === 'Escape') {
        const focusInside = panel.current?.contains(document.activeElement) || trigger.current === document.activeElement
        if (mode === 'explicit' || focusInside) { event.preventDefault(); trigger.current?.focus() }
        setMode(null)
      }
    }
    const focusOutside = (event: FocusEvent) => {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setMode(null)
    }
    if (mode === 'explicit') {
      const firstControl = panel.current?.querySelector<HTMLElement>('button:not(:disabled), select:not(:disabled), input:not(:disabled)')
      const focusTarget = firstControl ?? (openOnHover ? panel.current : null)
      focusTarget?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    document.addEventListener('focusin', focusOutside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      document.removeEventListener('focusin', focusOutside)
    }
  }, [mode, open, openOnHover])

  return <>
    <button type="button" ref={trigger}
      className={bare ? (triggerClassName ?? '') : `ws-btn ghost ws-disclosure${attention ? ' needs-attention' : ''}${triggerClassName ? ' ' + triggerClassName : ''}`}
      aria-label={accessibleLabel} aria-expanded={open} aria-controls={id}
      onPointerEnter={openOnHover ? event => {
        if (event.pointerType !== 'mouse') return
        cancelHoverExit()
        setMode(current => current ?? 'hover')
      } : undefined}
      onPointerLeave={openOnHover ? scheduleHoverExit : undefined}
      onFocus={openOnHover ? () => {
        cancelHoverExit()
        setMode(current => current ?? 'hover')
      } : undefined}
      onClick={() => setMode(current => current === 'explicit' ? null : 'explicit')}>
      {icon && <Icon name={icon} size={16} />}{triggerContent ?? <span>{label}</span>}{!bare && <Icon name="alt-arrow-down" size={12} />}
    </button>
    {open && createPortal(<div id={id} ref={panel} className="ws-control-popover" role="region" aria-label={label} data-ui-popup-scope=""
      tabIndex={openOnHover ? -1 : undefined} onPointerEnter={openOnHover ? cancelHoverExit : undefined}
      onPointerLeave={openOnHover ? scheduleHoverExit : undefined}
      style={position} onKeyDown={event => {
        if (event.key !== 'Tab' || !panel.current || !trigger.current || event.defaultPrevented
          || panel.current.querySelector('[data-ui-select-trigger][aria-expanded="true"]')) return
        const controls = Array.from(panel.current.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), input:not(:disabled)'))
        const atPanel = event.target === panel.current && controls.length === 0
        if (event.shiftKey && (atPanel || event.target === controls[0])) {
          event.preventDefault(); setMode(null); trigger.current.focus()
        } else if (!event.shiftKey && (atPanel || event.target === controls.at(-1))) {
          const pageControls = Array.from(document.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]'))
            .filter(element => element.getClientRects().length > 0 && !element.closest('[inert]') && !panel.current?.contains(element))
          const next = pageControls[pageControls.indexOf(trigger.current) + 1] ?? trigger.current
          event.preventDefault(); setMode(null); next.focus()
        }
      }} onClick={event => {
        if ((event.target as HTMLElement).closest('[data-ui-select-trigger], [data-ui-select-popup], [data-ws-popover-keep-open]')) return
        if (closeOnAction && (event.target as HTMLElement).closest('button:not(:disabled)')) {
          trigger.current?.focus()
          setMode(null)
        }
      }}>
      <div className="ws-popover-heading">{label}</div>
      {children}
    </div>, document.body)}
  </>
}
