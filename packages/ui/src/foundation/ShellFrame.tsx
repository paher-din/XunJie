import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { XunjieLogo } from '../brand/XunjieLogo'
import { useSidebarResize } from './useSidebarResize'

const NARROW_NAV_QUERY = '(width < 1024px)'
function subscribeNarrowNavigation(notify: () => void) {
  const media = window.matchMedia(NARROW_NAV_QUERY)
  media.addEventListener('change', notify)
  return () => media.removeEventListener('change', notify)
}
const narrowNavigation = () => window.matchMedia(NARROW_NAV_QUERY).matches
const serverNavigation = () => false

/** Explicit choices last for this mounted shell; no persisted navigation preference. */
export function useShellNavigation() {
  const narrow = useSyncExternalStore(subscribeNarrowNavigation, narrowNavigation, serverNavigation)
  const [override, setOverride] = useState<boolean | null>(null)
  const collapsed = override ?? narrow
  return { collapsed, toggle: () => setOverride(!collapsed), setCollapsed: setOverride }
}

export interface ShellFrameProps {
  children: ReactNode
  collapsed: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  immersive: boolean
  navigation: ReactNode
  bottom: ReactNode
  rail: ReactNode
  toggle: ReactNode
  mainRef?: RefObject<HTMLElement | null>
  overlays?: ReactNode
  className?: string
  /** Optional role badge rendered beside the horizontal wordmark, aligned to its cap height. */
  brandRole?: string
}

/** Shared presentation only: callers own navigation, identity and page behavior. */
export function ShellFrame({
  children, collapsed, onCollapsedChange, immersive, navigation, bottom, rail, toggle,
  mainRef, overlays, className = '', brandRole,
}: ShellFrameProps) {
  const sidebarHidden = collapsed || immersive
  const railVisible = collapsed && !immersive
  const shellRef = useRef<HTMLDivElement>(null)
  const main = useRef<HTMLElement | null>(null)
  const paper = useRef<HTMLDivElement | null>(null)
  const previous = useRef<{ immersive: boolean; rect: DOMRect | null }>({ immersive, rect: null })
  const firstLayout = useRef(true)
  const morphing = useRef(false)
  const [morph, setMorph] = useState(false)
  const resize = useSidebarResize(shellRef, collapsed, immersive, onCollapsedChange)
  const setMain = (node: HTMLElement | null) => {
    main.current = node
    if (mainRef) mainRef.current = node
  }
  useLayoutEffect(() => {
    const node = main.current
    const changing = previous.current.immersive !== immersive
    // Turn the grid transition off before measuring, otherwise the old rect is the
    // in-flight one and the paper never learns where the immersive main actually is.
    if (changing) shellRef.current?.setAttribute('data-shell-morph', '')
    if (!node) { shellRef.current?.removeAttribute('data-shell-morph'); return }
    const rect = node.getBoundingClientRect()
    if (firstLayout.current) {
      firstLayout.current = false
      previous.current = { immersive, rect }
      return
    }
    const before = previous.current
    previous.current = { immersive, rect }
    if (before.immersive === immersive || !before.rect || !paper.current) {
      if (changing) shellRef.current?.removeAttribute('data-shell-morph')
      return
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (changing) shellRef.current?.removeAttribute('data-shell-morph')
      return
    }
    const from = before.rect
    const to = rect
    if (from.width < 1 || from.height < 1) {
      if (changing) shellRef.current?.removeAttribute('data-shell-morph')
      return
    }
    const layer = paper.current
    layer.style.display = 'block'
    layer.style.left = `${from.left}px`
    layer.style.top = `${from.top}px`
    layer.style.width = `${from.width}px`
    layer.style.height = `${from.height}px`
    layer.style.opacity = '1'
    layer.style.transform = 'none'
    const dx = to.left - from.left
    const dy = to.top - from.top
    const sx = to.width / from.width
    const sy = to.height / from.height
    morphing.current = true
    setMorph(true)
    const animation = layer.animate([
      { transform: 'translate(0, 0) scale(1, 1)', opacity: 1, clipPath: 'inset(0 round 12px)' },
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 1, offset: .68, clipPath: 'inset(0 round 12px)' },
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0, clipPath: 'inset(0 round 0px)' },
    ], { duration: 350, easing: 'cubic-bezier(0.3, 1, 0.35, 1)', fill: 'forwards' })
    const timer = window.setTimeout(() => {
      layer.style.display = 'none'
      morphing.current = false
      setMorph(false)
    }, 380)
    return () => {
      window.clearTimeout(timer)
      animation.cancel()
      shellRef.current?.removeAttribute('data-shell-morph')
      morphing.current = false
      setMorph(false)
    }
  }, [immersive])
  useEffect(() => {
    const node = main.current
    if (!node) return
    const update = () => { if (!morphing.current) previous.current.rect = node.getBoundingClientRect() }
    const observer = new ResizeObserver(update)
    observer.observe(node)
    window.addEventListener('resize', update)
    return () => { observer.disconnect(); window.removeEventListener('resize', update) }
  }, [])
  return (
    <div ref={shellRef} style={{ '--sidebar-width': `${resize.width}px`,
      '--sidebar-edge': resize.snap
        ? `calc(${resize.snap.edge}px + (${resize.edge}px - ${resize.snap.edge}px) * var(--sidebar-snap-progress))`
        : `${resize.edge}px`,
      '--sidebar-openness': resize.snap
        ? `calc(${resize.snap.openness} + (${resize.openness} - ${resize.snap.openness}) * var(--sidebar-snap-progress))`
        : resize.openness,
      '--sidebar-min-width': `${resize.minWidth}px` } as CSSProperties}
      data-sidebar-resizable={!!onCollapsedChange || undefined}
      data-sidebar-resizing={resize.resizing || undefined}
      data-sidebar-snapping={!!resize.snap || undefined}
      data-shell-morph={morph || undefined}
      className={('shell' + (immersive ? ' immersive' : '') + (collapsed ? ' collapsed' : '') + ' ' + className).trim()}>
      <div ref={paper} className="shell-paper" aria-hidden="true" />
      <aside className="sidebar" inert={sidebarHidden} aria-hidden={sidebarHidden ? true : undefined}>
        <div className="brand xunjie-brand">
          <XunjieLogo format="horizontal" label="循阶" />
          {brandRole ? <span className="brand-role">{brandRole}</span> : null}
        </div>
        {navigation}
        {bottom}
      </aside>
      <main className="main" ref={setMain}>
        {children}
      </main>
      {!immersive && toggle}
      {resize.handle}
      <div className={'rail' + (railVisible ? ' on' : '')} inert={!railVisible} aria-hidden={!railVisible ? true : undefined}>
        {rail}
      </div>
      {overlays}
    </div>
  )
}
