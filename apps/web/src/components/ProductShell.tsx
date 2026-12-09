import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AccountAvatar, AccountMenu, RailHistoryPanel, ShellFrame, SidebarNavigation, SidebarRailNavigation, SidebarToggle, useShellNavigation } from '@xunjie/ui/foundation'
import { Icon, type IconName } from '@xunjie/ui/icons'
import { THEME_OPTIONS, useTheme } from '../lib/theme'
import { ThemeMenu } from './ThemeMenu'
import './product-shell.css'

export interface ShellNavItem {
  id: string
  label: string
  icon: IconName
  activeIcon?: IconName
  /** Unread count; a count badge in the open sidebar and a dot on the rail. */
  badge?: number
}
export interface ProductShellProps {
  children: ReactNode
  immersive: boolean
  accountName: string
  /** Space description under the account name; the teacher surface names its own space. */
  accountSubtitle?: string
  onHome: () => void
  onInbox?: () => void
  inboxUnread?: number
  onAgent: () => void
  onAgentIntent?: () => void
  /** 个人本机的定时任务页；学校空间不传。 */
  onTasks?: () => void
  tasksActive?: boolean
  onSettings: () => void
  /** Omit when the surface has no personal profile entry. */
  onProfile?: () => void
  /** Opens the shared school sign-out confirmation dialog. */
  onLogout?: () => void
  active?: 'home' | 'inbox' | 'agent' | 'tasks' | 'settings'
  avatar?: string | null
  agentHistory?: (close: () => void, visible: boolean) => ReactNode
  archivedCount?: number
  /** Optional role badge beside the brand wordmark. */
  brandRole?: string
  archiveOpen?: boolean
  onArchiveOpenChange?: (open: boolean) => void
  /** A different primary navigation replaces the student one; history only belongs to it when omitted. */
  navItems?: ShellNavItem[]
  onNavItem?: (id: string) => void
  activeNavItem?: string
}

function ProductThemeButton({ visible, rail = false }: { visible: boolean; rail?: boolean }) {
  const { preference, resolved } = useTheme()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const label = THEME_OPTIONS.find(option => option.value === preference)?.label ?? '跟随系统'
  const tip = preference === 'system'
    ? `外观 · 跟随系统（当前${resolved === 'dark' ? '深色' : '浅色'}）`
    : `外观 · ${label}`
  const close = useCallback(() => {
    setOpen(false)
    if (visible) triggerRef.current?.focus({ preventScroll: true })
  }, [visible])

  useLayoutEffect(() => { if (!visible) setOpen(false) }, [visible])
  useEffect(() => {
    if (!open || !visible) return
    const outside = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open, visible])

  return <div className="theme-wrap" ref={wrapRef}>
    <button type="button" ref={triggerRef} className={(rail ? 'railbtn' : 'side-icon') + (open ? ' active' : '')}
      aria-label={tip} data-tip={rail ? undefined : tip} title={tip} aria-haspopup="menu"
      aria-expanded={open && visible} onClick={() => setOpen(value => !value)}>
      <Icon name={resolved === 'light' ? 'sun' : 'moon'} size={16} variant="linear" tone="neutral" />
    </button>
    <div inert={!open || !visible}><ThemeMenu open={open && visible} onClose={close} /></div>
  </div>
}

function ProductAccount({ name, subtitle, avatar, visible, rail, onProfile, onSettings, onLogout }: {
  name: string; subtitle: string; avatar?: string | null; visible: boolean; rail?: boolean
  onProfile?: () => void; onSettings: () => void; onLogout?: () => void
}) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (!visible) setOpen(false) }, [visible])
  useEffect(() => {
    if (!open || !visible) return
    const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
    items()[0]?.focus()
    const outside = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      } else if (event.key === 'Tab') {
        setOpen(false)
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const list = items()
        const index = list.indexOf(document.activeElement as HTMLButtonElement)
        list[(index + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', keydown)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', keydown)
    }
  }, [open, visible])

  const accountAvatar = <AccountAvatar name={name} avatar={avatar} />
  const choose = (action: () => void) => { setOpen(false); triggerRef.current?.focus({ preventScroll: true }); action() }
  return <div className={rail ? 'rail-account' : 'account-wrap'} ref={wrapRef}>
    <button type="button" ref={triggerRef} className={rail ? 'railbtn r-account' + (open ? ' open' : '') : 'account-pill' + (open ? ' open' : '')}
      aria-label={rail ? '账户菜单' : undefined} title={name} aria-haspopup="menu" aria-expanded={open && visible}
      onClick={() => setOpen(value => !value)}>
      {accountAvatar}{!rail && <><span className="account-name">{name}</span><Icon name="sort-vertical" size={14} className="account-chev" /></>}
    </button>
    <div ref={menuRef} className="account-menu-slot" inert={!open || !visible}>
      <AccountMenu open={open && visible} anchor={rail ? 'rail' : 'pill'} name={name} subtitle={subtitle} avatar={accountAvatar}
        onProfile={onProfile && (() => choose(onProfile))} onSettings={() => choose(onSettings)}
        onLogout={onLogout && (() => choose(onLogout))} />
    </div>
  </div>
}

/** Product presentation consumes real data and callbacks; it owns no business services or routing. */
export function ProductShell({ children, immersive, accountName, accountSubtitle = '学习空间', avatar, onHome, onInbox, inboxUnread = 0, onAgent, onTasks, tasksActive = false, onSettings, onProfile, onLogout, active,
  agentHistory, archivedCount = 0, archiveOpen = false, onArchiveOpenChange, onAgentIntent, brandRole,
  navItems, onNavItem, activeNavItem }: ProductShellProps) {
  const { collapsed, toggle, setCollapsed } = useShellNavigation()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const railPanelRef = useRef<HTMLDivElement>(null)
  const railTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [railPanel, setRailPanel] = useState<'history' | 'search' | null>(null)
  const railVisible = collapsed && !immersive
  const railPanelVisible = railVisible && active === 'agent' && railPanel !== null
  const closeRailPanel = useCallback(() => {
    setRailPanel(null)
    const trigger = railTriggerRef.current
    if (trigger?.isConnected && !trigger.closest('[inert]')) trigger.focus({ preventScroll: true })
  }, [])

  useLayoutEffect(() => {
    const focused = document.activeElement
    if (!focused?.closest('[inert]') || !mainRef.current?.parentElement?.contains(focused)) return
    if (immersive) {
      const main = mainRef.current
      if (main) { main.tabIndex = -1; main.focus({ preventScroll: true }) }
    } else toggleRef.current?.focus({ preventScroll: true })
  }, [collapsed, immersive, railPanelVisible])

  useEffect(() => { if (!railVisible || active !== 'agent') setRailPanel(null) }, [railVisible, active])
  useEffect(() => {
    if (!railPanelVisible) return
    const target = archiveOpen ? railPanelRef.current?.querySelector<HTMLElement>('button')
      : railPanelRef.current?.querySelector<HTMLElement>('input[aria-label="搜索对话"]')
    target?.focus({ preventScroll: true })
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); closeRailPanel() } }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [railPanelVisible, railPanel, archiveOpen, closeRailPanel])

  return <ShellFrame className="product-shell" brandRole={brandRole} collapsed={collapsed} onCollapsedChange={setCollapsed} immersive={immersive} mainRef={mainRef}
    navigation={navItems ? <nav className="side-nav" aria-label="主导航">
      {navItems.map(item => <button key={item.id} type="button" className={'sidebtn' + (activeNavItem === item.id ? ' active' : '')}
        aria-current={activeNavItem === item.id ? 'page' : undefined} onClick={() => onNavItem?.(item.id)}>
        <span className="navicon"><Icon name={activeNavItem === item.id ? item.activeIcon ?? item.icon : item.icon} size={20}
          variant={activeNavItem === item.id ? 'bold' : 'linear'} /></span>{item.label}
        {!!item.badge && <span className="nav-badge" aria-label={`${item.badge} 条未读`}>{item.badge > 99 ? '99+' : item.badge}</span>}
      </button>)}
    </nav> : <SidebarNavigation onHome={active === 'home'} onInbox={active === 'inbox'} onAgent={active === 'agent'}
      onTasks={tasksActive || active === 'tasks'} openTasks={onTasks}
      inboxUnread={inboxUnread} history={agentHistory?.(() => {}, !collapsed && !immersive && active === 'agent')}
      openHome={onHome} openInbox={onInbox} openAgent={onAgent} prepareAgent={onAgentIntent} />}
    bottom={<div className="side-bottom">
      <ProductAccount name={accountName} subtitle={accountSubtitle} avatar={avatar} visible={!collapsed && !immersive} onProfile={onProfile} onSettings={onSettings} onLogout={onLogout} />
      <button type="button" className={'side-icon' + (active === 'settings' ? ' active' : '')} data-tip="设置与帮助" aria-label="设置与帮助" onClick={onSettings}><Icon name="settings" size={16} /></button>
      <ProductThemeButton visible={!collapsed && !immersive} />
    </div>}
    toggle={<SidebarToggle collapsed={collapsed} buttonRef={toggleRef} onToggle={toggle} />}
    rail={<>
      {navItems ? <nav className="rail-nav-custom" aria-label="主导航">
        {navItems.map(item => <button key={item.id} className={'railbtn' + (activeNavItem === item.id ? ' active' : '')} type="button"
          title={item.label} aria-label={item.label} onClick={() => onNavItem?.(item.id)}>
          <Icon name={activeNavItem === item.id ? item.activeIcon ?? item.icon : item.icon} size={20}
            variant={activeNavItem === item.id ? 'bold' : 'linear'} />
          {!!item.badge && <span className="rail-dot" aria-label={`${item.badge} 条未读`} />}
        </button>)}
      </nav> : <nav aria-label="主导航">
        <SidebarRailNavigation onHome={active === 'home'} onInbox={active === 'inbox'} onAgent={active === 'agent'}
          onTasks={tasksActive || active === 'tasks'} openTasks={onTasks}
          inboxUnread={inboxUnread} panel={railPanel}
          prepareAgent={onAgentIntent}
          archivedCount={archivedCount} archiveOpen={archiveOpen} showEmptyArchive
          openHome={() => { setRailPanel(null); onHome() }}
          openInbox={onInbox ? () => { setRailPanel(null); onInbox() } : undefined}
          openAgent={anchor => {
            if (active !== 'agent') { setRailPanel(null); onAgent(); return }
            if (railPanel) closeRailPanel()
            else { railTriggerRef.current = anchor; onArchiveOpenChange?.(false); setRailPanel('history') }
          }}
          newConversation={() => { setRailPanel(null); onArchiveOpenChange?.(false); onAgent() }}
          toggleArchive={anchor => {
            railTriggerRef.current = anchor
            if (archiveOpen && railPanel === 'history') { onArchiveOpenChange?.(false); closeRailPanel() }
            else { onArchiveOpenChange?.(true); setRailPanel('history') }
          }}
          toggleSearch={anchor => {
            railTriggerRef.current = anchor
            if (railPanel === 'search') closeRailPanel()
            else { onArchiveOpenChange?.(false); setRailPanel('search') }
          }} />
      </nav>}
      <div className="product-rail-bottom">
        <ProductThemeButton visible={railVisible} rail />
        <ProductAccount name={accountName} subtitle={accountSubtitle} avatar={avatar} visible={railVisible} rail onProfile={onProfile} onSettings={onSettings} onLogout={onLogout} />
      </div>
    </>}
    overlays={<RailHistoryPanel visible={railPanelVisible} panelRef={railPanelRef} onClose={closeRailPanel}>
      {agentHistory?.(closeRailPanel, railPanelVisible)}
    </RailHistoryPanel>}>{children}</ShellFrame>
}

export default ProductShell
