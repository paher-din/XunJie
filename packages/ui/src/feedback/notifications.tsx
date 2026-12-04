import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from '../icons'
import './notifications.css'

export type NotificationTone = 'blue' | 'green' | 'amber' | 'violet' | 'rose'

export interface NotificationAction {
  label: string
  onClick: () => void
  /** The main step; drawn last and in the accent. */
  primary?: boolean
}

export interface NotificationItem {
  id: string
  title: string
  /** Two lines at most; the rest stays in the notification centre. */
  body?: string
  /** Already-formatted arrival stamp, e.g. 「刚刚」 or 「12:20」. */
  time?: string
  tone?: NotificationTone
  /** A type mark in the tile. Ignored when `mark` is present. */
  icon?: IconName
  /** One or two characters for a person; draws an avatar instead of a type mark. */
  mark?: string
  actions?: NotificationAction[]
  /** Read once by the live region; falls back to the title. */
  announcement?: string
}

export interface NotificationStackProps {
  items: NotificationItem[]
  onDismiss: (id: string) => void
  onClear: () => void
  /** The record behind the stack; offered under an expanded list. */
  onOpenCentre?: () => void
  label?: string
}

const PEEK = 10
const GAP = 8
const FOOTER = 34

/**
 * System- and people-originated news: it waits until read, stacks while the pointer is away,
 * spreads into a list on hover or focus, and never takes focus from the work underneath.
 * Operation feedback the person just caused belongs in `Toaster`, not here.
 */
export function NotificationStack({ items, onDismiss, onClear, onOpenCentre, label = '通知' }: NotificationStackProps) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hoverable, setHoverable] = useState(true)
  const [heights, setHeights] = useState<Record<string, number>>({})
  const [leaving, setLeaving] = useState<string[]>([])
  const [entered, setEntered] = useState<string[]>([])
  const cards = useRef(new Map<string, HTMLDivElement>())
  const focusAfterDismiss = useRef<string | null>(null)
  const leaveTimer = useRef<number | undefined>(undefined)
  const closeTimers = useRef(new Map<string, number>())
  const measured = useRef({ items, heights })
  measured.current = { items, heights }
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const ids = items.map(item => item.id).join('|')
  const open = items.length > 1 && (hovered || focused || !hoverable)
  const live = items[0]?.announcement ?? ''

  useEffect(() => { setHost(document.body) }, [])
  useEffect(() => {
    const query = window.matchMedia('(hover: none)')
    const sync = () => setHoverable(!query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])
  useEffect(() => () => {
    window.clearTimeout(leaveTimer.current)
    closeTimers.current.forEach(timer => window.clearTimeout(timer))
  }, [])

  /** Cards are laid out by hand, so their natural height is measured from the inner surface. */
  const measure = useCallback(() => {
    let changed = false
    const next: Record<string, number> = {}
    for (const [id, node] of cards.current) {
      const height = node.firstElementChild instanceof HTMLElement ? node.firstElementChild.offsetHeight : node.offsetHeight
      if (height > 0) next[id] = height
      if (height > 0 && measured.current.heights[id] !== height) changed = true
    }
    if (changed || Object.keys(next).length !== Object.keys(measured.current.heights).length)
      setHeights(previous => ({ ...previous, ...next }))
  }, [])

  useLayoutEffect(() => {
    measure()
    // jsdom and other non-visual hosts have no layout to observe.
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    for (const node of cards.current.values()) {
      if (node.firstElementChild) observer.observe(node.firstElementChild)
    }
    return () => observer.disconnect()
  }, [host, ids, measure, open])

  // A card that has already been shown keeps its place; only a genuinely new id gets the entrance.
  const seen = useRef(new Set<string>())
  useLayoutEffect(() => {
    const fresh = items.map(item => item.id).filter(id => !seen.current.has(id))
    if (fresh.length) {
      fresh.forEach(id => seen.current.add(id))
      setEntered(previous => [...new Set([...previous, ...fresh])])
    }
    items.forEach(item => { if (!seen.current.has(item.id)) seen.current.add(item.id) })
  }, [ids, items])

  const dismiss = useCallback((id: string) => {
    if ((document.activeElement as HTMLElement | null)?.closest('[data-notification-id]')?.getAttribute('data-notification-id') === id)
      focusAfterDismiss.current = id
    setLeaving(previous => previous.includes(id) ? previous : [...previous, id])
    if (closeTimers.current.has(id)) return
    closeTimers.current.set(id, window.setTimeout(() => {
      closeTimers.current.delete(id)
      setLeaving(previous => previous.filter(item => item !== id))
      setHeights(previous => { const next = { ...previous }; delete next[id]; return next })
      onDismiss(id)
    }, 240))
  }, [onDismiss])

  function clear() {
    const all = items.map(item => item.id)
    setLeaving(all)
    window.setTimeout(onClear, 220)
  }

  function enter() {
    window.clearTimeout(leaveTimer.current)
    setHovered(true)
  }
  function leave() {
    window.clearTimeout(leaveTimer.current)
    leaveTimer.current = window.setTimeout(() => setHovered(false), 180)
  }
  function escape(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape') return
    const inside = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-notification-id]')
    const id = inside?.dataset.notificationId ?? items[0]?.id
    if (!id) return
    event.preventDefault()
    event.stopPropagation()
    dismiss(id)
  }

  // Removing the card that held focus must not drop the keyboard back to the page.
  useLayoutEffect(() => {
    const id = focusAfterDismiss.current
    if (!id) return
    focusAfterDismiss.current = null
    if (items.some(item => item.id === id)) return
    document.querySelector<HTMLElement>('.xj-notif-slot .xj-notif-close')?.focus()
  }, [ids, items])

  const frontHeight = heights[items[0]?.id ?? ''] ?? 0
  const shown = items.slice(0, 3)
  let total = 0
  if (items.length) {
    if (open) {
      total = items.reduce((sum, item) => sum + (heights[item.id] ?? 0), 0) + Math.max(0, items.length - 1) * GAP + FOOTER
    } else {
      total = frontHeight + PEEK * Math.max(0, shown.length - 1)
    }
  }

  const layer = <div className="xj-notif-layer" data-open={open || undefined}>
    <div className="xj-notif-live" role="status" aria-live="polite">{live}</div>
    {items.length > 0 && <div
      className="xj-notif-stack"
      data-open={open || undefined}
      role="region"
      aria-label={label}
      style={{ height: total ? `${total}px` : undefined }}
      onPointerEnter={event => { if (event.pointerType === 'mouse') enter() }}
      onPointerLeave={leave}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false) }}
      onKeyDown={escape}
    >
      {items.map((item, index) => {
        const height = heights[item.id] ?? 0
        const clipped = !open && index > 0 ? frontHeight : height
        let y = 0
        if (open) {
          for (let step = 0; step < index; step += 1) y += (heights[items[step]!.id] ?? 0) + GAP
        } else {
          y = Math.min(index, 2) * PEEK
        }
        const scale = open ? 1 : 1 - Math.min(index, 2) * 0.02
        const hidden = !open && index > 2
        const style = {
          '--y': `${y}px`,
          '--s': scale,
          '--i': index,
          height: clipped ? `${clipped}px` : undefined,
          zIndex: items.length - index,
          opacity: hidden ? 0 : 1,
          pointerEvents: !open && index > 0 ? 'none' : undefined,
        } as CSSProperties
        return <div
          key={item.id}
          ref={node => { if (node) cards.current.set(item.id, node); else cards.current.delete(item.id) }}
          className="xj-notif-slot"
          data-notification-id={item.id}
          data-leaving={leaving.includes(item.id) || undefined}
          data-back={(!open && index > 0) || undefined}
          data-enter={entered.includes(item.id) || undefined}
          style={style}
          inert={!open && index > 0 ? true : undefined}
        >
          <article className="xj-notif-card" data-tone={item.tone ?? 'blue'} aria-labelledby={`${baseId}-${item.id}`}>
            <span className="xj-notif-mark" data-avatar={item.mark ? '' : undefined} aria-hidden="true">
              {item.mark ? item.mark : item.icon ? <Icon name={item.icon} size={18} tone="neutral" /> : <Icon name="inbox" size={17} tone="neutral" />}
            </span>
            <div className="xj-notif-copy">
              <div className="xj-notif-top">
                <p className="xj-notif-title" id={`${baseId}-${item.id}`}>{item.title}</p>
                <span className="xj-notif-stamp">
                  {item.time && <span className="xj-notif-time">{item.time}</span>}
                  <button type="button" className="xj-notif-close" aria-label={`关闭通知：${item.title}`} onClick={() => dismiss(item.id)}>
                    <Icon name="close" size={11} />
                  </button>
                </span>
              </div>
              {item.body && <p className="xj-notif-body">{item.body}</p>}
              {!!item.actions?.length && <div className="xj-notif-foot">
                {item.actions.map((action, order) => <button key={`${action.label}-${order}`} type="button"
                  className="xj-notif-action" data-primary={action.primary || undefined}
                  onClick={() => { action.onClick(); dismiss(item.id) }}>{action.label}</button>)}
              </div>}
            </div>
          </article>
        </div>
      })}
      {open && <div className="xj-notif-centre">
        {onOpenCentre && <button type="button" className="xj-notif-centre-open" onClick={onOpenCentre}>
          打开收件箱<Icon name="alt-arrow-right" size={12} /></button>}
        <button type="button" className="xj-notif-centre-clear" onClick={clear}>全部清除</button>
      </div>}
    </div>}
  </div>

  return host ? createPortal(layer, host) : null
}
