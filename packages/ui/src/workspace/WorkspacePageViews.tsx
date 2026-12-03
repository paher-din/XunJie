import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import * as Dialog from '@radix-ui/react-dialog'
import { Icon, IconText } from '../icons'
import { ProgressBar } from '../foundation/ProgressBar'
import { StatusChip, type TaskDisplayStatus } from '../foundation/StatusChip'
import { TaskProgress, type TaskProgressProps } from './TaskPresentation'
import { AgentMessage, type AgentMessageProps } from '../chat/AgentMessage'
import { GenCard } from '../chat/GenCard'
import type { GenHostFactory } from '../chat/genHost'
import type { ChatMessageData, GenCardData } from '../chat/types'
import type { TaskCardOrigin } from '../home/LearningCards'
import './workspace-task-intro.css'

/** The host owns navigation and the contents portalled into the two toolbar slots. */
export interface WorkspaceHeaderProps {
  progress: TaskProgressProps
  onBack: () => void
  tabsRef?: Ref<HTMLDivElement>
  runRef?: Ref<HTMLDivElement>
}

export function WorkspaceHeader({ progress, onBack, tabsRef, runRef }: WorkspaceHeaderProps) {
  return <header className="ws-head">
    <div className="ws-navbtns"><button className="ws-navbtn" aria-label="返回" onClick={onBack}>
      <Icon name="arrow-left" size={18} />
    </button></div>
    <div className="ws-head-tabs" ref={tabsRef} />
    <TaskProgress {...progress} />
    <div className="ws-head-run" ref={runRef} />
  </header>
}

export interface WorkspaceTaskIntroProps {
  status?: TaskDisplayStatus
  name: string
  course: string
  deadline?: string
  goal?: string
  percent?: number
  done?: boolean
  currentProgress?: string
  /** 与课程、截止时间同排的事实，例如材料缓存状态。 */
  metaExtra?: ReactNode
  /** 浮窗头部状态旁的一条短提示，例如「任务已更新」。 */
  notice?: ReactNode
  /** 浮窗右侧资料轨的内容；进度块由组件按 percent 生成，排在它前面。 */
  sidebar?: ReactNode
  /** 清单完成数 / 总数，显示在进度块右上方。 */
  progressDetail?: string
  /** 清单条目数；大于 1 时进度按条目分段显示。 */
  progressSegments?: number
  /** 内容版本；变化时把主列回到顶部，避免切换版本后停在旧位置。 */
  contentKey?: string | number
  actionLabel: string
  flying?: boolean
  onStart: () => void
  children?: ReactNode
  dialog?: {
    onClose: () => void
    busy?: boolean
    startDisabled?: boolean
    /** The card that opened this dialog; absent for deep links and keyboard opens. */
    origin?: TaskCardOrigin
    /** A failed start; rendered under the primary action so the dialog stays put. */
    startError?: ReactNode
    onRetry?: () => void
    onCancel?: () => void
    dock?: { target: HTMLElement; onComplete: () => void }
  }
}

/** Only presentation and the start action live here; the host owns first-entry state. */
export function WorkspaceTaskIntro({ status, name, course, deadline, goal, percent, done = false, currentProgress,
  metaExtra, notice, sidebar, progressDetail, progressSegments, contentKey, actionLabel, flying, onStart, children, dialog }: WorkspaceTaskIntroProps) {
  const badge = status && <StatusChip status={status} />
  const meta = <p className="ws-intro-meta">{course}{deadline && ` · ${deadline}`}{metaExtra && <> · {metaExtra}</>}</p>
  const progress = percent != null && <div className="ws-intro-progress"><span>当前进度 {percent}%</span><ProgressBar percent={percent} done={done} /></div>
  const actions = <div className="ws-intro-actions"><button type="button" className="primary ws-intro-start"
    disabled={dialog?.busy || dialog?.startDisabled} aria-busy={dialog?.busy || undefined} onClick={onStart}>
    {dialog?.busy && !dialog?.startError
      ? <span className="ws-intro-start-busy"><span className="ws-intro-spinner" aria-hidden="true" /><span>进入中…</span></span>
      : <IconText name="arrow-right" position="end">{actionLabel}</IconText>}
  </button>
    {dialog?.startError && <div className="ws-intro-start-error" role="alert"><span>{dialog.startError}</span>
      {dialog.onRetry && <button type="button" className="ws-intro-start-retry" autoFocus onClick={dialog.onRetry}>重试</button>}
    </div>}
  </div>
  if (dialog) return <TaskIntroDialog name={name} badge={badge} notice={notice} meta={meta} actions={actions}
    goal={goal} percent={percent} done={done} currentProgress={currentProgress}
    progressDetail={progressDetail} progressSegments={progressSegments} sidebar={sidebar} contentKey={contentKey} {...dialog}>{children}</TaskIntroDialog>
  return <div className="ws-intro-veil"><div className={flying ? 'ws-intro-card fly' : 'ws-intro-card'}>
    {badge}<h1>{name}</h1>{meta}{goal && <p className="ws-intro-goal">{goal}</p>}{progress}
    {currentProgress && <p className="ws-intro-last">{currentProgress}</p>}{children}{sidebar}{actions}
  </div></div>
}

/** 浮窗自绘滚动条：原生滚动条隐藏，thumb 叠在面板右缘，滚动时淡入、停手后淡出。 */
function ScrollThumb({ target }: { target: RefObject<HTMLElement | null> }) {
  const [state, setState] = useState({ visible: false, height: 0, top: 0 })
  const hideTimer = useRef<number | undefined>(undefined)
  const clearHide = () => {
    if (hideTimer.current) { window.clearTimeout(hideTimer.current); hideTimer.current = undefined }
  }
  const hideLater = () => {
    clearHide()
    hideTimer.current = window.setTimeout(() => setState(s => ({ ...s, visible: false })), 900)
  }
  useEffect(() => {
    const el = target.current
    if (!el) return
    let frame = 0
    const measure = () => {
      frame = 0
      const { scrollTop, scrollHeight, clientHeight } = el
      if (scrollHeight <= clientHeight + 1) {
        setState(s => s.visible ? { ...s, visible: false } : s)
        return
      }
      const track = Math.max(0, clientHeight - 14)
      const height = Math.max(28, Math.round(clientHeight / scrollHeight * track))
      const maxTop = Math.max(0, track - height)
      const top = Math.round(scrollTop / Math.max(1, scrollHeight - clientHeight) * maxTop)
      setState(s => s.height === height && s.top === top ? s : { ...s, height, top })
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
    const show = () => {
      clearHide()
      setState(s => s.visible ? s : { ...s, visible: true })
      schedule()
      hideLater()
    }
    measure()
    el.addEventListener('scroll', show, { passive: true })
    const resize = new ResizeObserver(schedule)
    resize.observe(el)
    const mutation = new MutationObserver(schedule)
    mutation.observe(el, { childList: true, subtree: true, characterData: true })
    return () => {
      el.removeEventListener('scroll', show)
      if (frame) cancelAnimationFrame(frame)
      clearHide()
      resize.disconnect()
      mutation.disconnect()
    }
  }, [target])
  const drag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = target.current
    if (!el || event.button !== 0) return
    event.preventDefault()
    clearHide()
    const startY = event.clientY
    const startTop = el.scrollTop
    const track = Math.max(1, el.clientHeight - 14)
    const height = Math.max(28, el.clientHeight / el.scrollHeight * track)
    const maxTop = Math.max(1, track - height)
    const ratio = (el.scrollHeight - el.clientHeight) / maxTop
    const move = (next: PointerEvent) => { el.scrollTop = startTop + (next.clientY - startY) * ratio }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, { once: true })
  }
  return <div className="ws-scroll-thumb" data-visible={state.visible || undefined} aria-hidden="true"
    style={{ height: state.height, transform: `translateY(${state.top}px)` }}
    onPointerDown={drag} onPointerEnter={clearHide} onPointerLeave={hideLater} />
}

function TaskIntroDialog({ name, badge, notice, meta, actions, children, goal, percent, done, currentProgress,
  progressDetail, progressSegments, sidebar, contentKey, onClose, busy, dock, origin, onCancel }: NonNullable<WorkspaceTaskIntroProps['dialog']> & {
  name: string; badge: ReactNode; notice?: ReactNode; meta: ReactNode; actions: ReactNode; children: ReactNode
  goal?: string; percent?: number; done?: boolean; currentProgress?: string
  progressDetail?: string; progressSegments?: number; sidebar?: ReactNode; contentKey?: string | number
}) {
  const card = useRef<HTMLDivElement>(null)
  const overlay = useRef<HTMLDivElement>(null)
  const ghost = useRef<HTMLDivElement>(null)
  const ghostTitle = useRef<HTMLDivElement>(null)
  const closing = useRef(false)
  const title = useRef<HTMLHeadingElement>(null)
  const main = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const aside = useRef<HTMLElement>(null)
  const [more, setMore] = useState(false)
  const previousFocus = useRef<HTMLElement | null>(null)
  const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const target = dock?.target
  const dockTarget = useRef(target)
  dockTarget.current = target
  const complete = dock?.onComplete
  useEffect(() => {
    if (!target || !complete) return
    const panel = card.current
    if (!panel?.animate || !target.isConnected || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      complete()
      return
    }
    const from = panel.getBoundingClientRect()
    const to = target.getBoundingClientRect()
    const x = to.left + to.width / 2 - (from.left + from.width / 2)
    const y = to.top + to.height / 2 - (from.top + from.height / 2)
    const scale = Math.min(to.width / from.width, to.height / from.height)
    const duration = 440
    const animation = panel.animate([
      { transform: 'none', opacity: 1 },
      { opacity: 0.9, offset: 0.62 },
      { transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity: 0 },
    ], { duration, easing: 'cubic-bezier(0.3, 1, 0.35, 1)', fill: 'forwards' })
    const fade = overlay.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration, fill: 'forwards' })
    let active = true
    void animation.finished.then(() => { if (active) complete() }, () => {})
    return () => { active = false; animation.cancel(); fade?.cancel() }
  }, [target, complete])
  useEffect(() => {
    const panes = [main.current, aside.current, body.current]
      .filter((el): el is HTMLElement => !!el)
    if (!panes.length) return
    const update = () => {
      const el = panes.find(node => node.scrollHeight - node.clientHeight > 1)
      setMore(!!el && el.scrollTop + el.clientHeight < el.scrollHeight - 1)
    }
    update()
    panes.forEach(el => el.addEventListener('scroll', update, { passive: true }))
    const resize = new ResizeObserver(update)
    panes.forEach(el => resize.observe(el))
    const mutation = new MutationObserver(update)
    panes.forEach(el => mutation.observe(el, { childList: true, subtree: true, characterData: true }))
    return () => {
      panes.forEach(el => el.removeEventListener('scroll', update))
      resize.disconnect()
      mutation.disconnect()
    }
  }, [children, sidebar, percent, currentProgress])
  useEffect(() => {
    main.current?.scrollTo({ top: 0 })
    body.current?.scrollTo({ top: 0 })
  }, [contentKey])
  // A docked catalog preview owns the route; a normal dialog stays dismissible while starting.
  const locked = !!dock
  const requestClose = () => {
    if (locked || closing.current) return
    const panel = card.current
    const frame = ghost.current
    const originTitle = ghostTitle.current
    if (!origin || origin.keyboard || reduced() || !panel || !frame) { closing.current = true; onClose(); return }
    closing.current = true
    onCancel?.()
    const from = panel.getBoundingClientRect()
    const to = origin.panel
    const currentTitle = title.current?.getBoundingClientRect()
    frame.style.display = 'block'
    frame.style.left = `${from.left}px`
    frame.style.top = `${from.top}px`
    frame.style.width = `${from.width}px`
    frame.style.height = `${from.height}px`
    frame.style.opacity = '1'
    frame.style.transform = 'none'
    if (originTitle && currentTitle) {
      originTitle.style.display = 'block'
      originTitle.style.left = `${currentTitle.left}px`
      originTitle.style.top = `${currentTitle.top}px`
      originTitle.style.width = `${currentTitle.width}px`
      originTitle.style.height = `${currentTitle.height}px`
      originTitle.style.fontSize = `${Math.max(16, currentTitle.height * .8)}px`
      originTitle.style.opacity = '1'
      originTitle.style.transform = 'none'
    }
    const dx = to.left - from.left
    const dy = to.top - from.top
    const sx = to.width / Math.max(1, from.width)
    const sy = to.height / Math.max(1, from.height)
    const frameAnimation = frame.animate([
      { transform: 'translate(0, 0) scale(1, 1)', opacity: 1, clipPath: 'inset(0 round 20px)' },
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 1, offset: .68, clipPath: 'inset(0 round 20px)' },
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0, clipPath: 'inset(0 round 20px)' },
    ], { duration: 240, easing: 'cubic-bezier(0.3, 1, 0.35, 1)', fill: 'forwards' })
    const titleAnimation = originTitle && currentTitle ? originTitle.animate([
      { transform: 'translate(0, 0) scale(1, 1)', opacity: 1 },
      { transform: `translate(${origin.title.left - currentTitle.left}px, ${origin.title.top - currentTitle.top}px) scale(${origin.title.width / Math.max(1, currentTitle.width)}, ${origin.title.height / Math.max(1, currentTitle.height)})`, opacity: 1, offset: .68 },
      { transform: `translate(${origin.title.left - currentTitle.left}px, ${origin.title.top - currentTitle.top}px) scale(${origin.title.width / Math.max(1, currentTitle.width)}, ${origin.title.height / Math.max(1, currentTitle.height)})`, opacity: 0 },
    ], { duration: 240, easing: 'cubic-bezier(0.3, 1, 0.35, 1)', fill: 'forwards' }) : undefined
    const contentAnimation = panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'cubic-bezier(0.3, 1, 0.35, 1)', fill: 'forwards' })
    void Promise.allSettled([frameAnimation.finished, titleAnimation?.finished, contentAnimation.finished]).then(() => onClose())
  }
  useLayoutEffect(() => {
    if (!origin || origin.keyboard || reduced()) return
    const panel = card.current
    const frame = ghost.current
    const originTitle = ghostTitle.current
    if (!panel || !frame) return
    const to = panel.getBoundingClientRect()
    const from = origin.panel
    if (from.width < 1 || from.height < 1) return
    const dx = to.left - from.left
    const dy = to.top - from.top
    const sx = to.width / from.width
    const sy = to.height / from.height
    frame.style.display = 'block'
    const frameAnimation = frame.animate([
      { transform: 'translate(0, 0) scale(1, 1)', opacity: 1, clipPath: 'inset(0 round 14px)' },
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 1, offset: .72, clipPath: 'inset(0 round 20px)' },
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0, clipPath: 'inset(0 round 20px)' },
    ], { duration: 350, easing: 'cubic-bezier(0.3, 1, 0.35, 1)', fill: 'forwards' })
    frameAnimation.finished.then(() => { if (!closing.current) frame.style.display = 'none' }, () => {})
    const targetTitle = title.current?.getBoundingClientRect()
    const titleAnimation = originTitle && targetTitle ? originTitle.animate([
      { transform: 'translate(0, 0) scale(1, 1)', opacity: 1 },
      { transform: `translate(${targetTitle.left - origin.title.left}px, ${targetTitle.top - origin.title.top}px) scale(${targetTitle.width / Math.max(1, origin.title.width)}, ${targetTitle.height / Math.max(1, origin.title.height)})`, opacity: 1, offset: .72 },
      { transform: `translate(${targetTitle.left - origin.title.left}px, ${targetTitle.top - origin.title.top}px) scale(${targetTitle.width / Math.max(1, origin.title.width)}, ${targetTitle.height / Math.max(1, origin.title.height)})`, opacity: 0 },
    ], { duration: 350, easing: 'cubic-bezier(0.3, 1, 0.35, 1)', fill: 'forwards' }) : undefined
    titleAnimation?.finished.then(() => { if (!closing.current && originTitle) originTitle.style.display = 'none' }, () => {})
    return () => { frameAnimation.cancel(); titleAnimation?.cancel() }
  }, [origin])
  const hasAside = percent != null || currentProgress != null || sidebar != null
  const segments = progressSegments != null && Number.isFinite(progressSegments) && progressSegments > 1
    ? Math.floor(progressSegments) : 0
  const filled = percent == null ? 0 : Math.min(segments, Math.max(0, Math.round(percent / 100 * segments)))
  const heading = <h2 ref={title} tabIndex={-1}>{name}</h2>
  const exitButton = <button type="button" className="ws-task-dialog-exit" aria-label="退出任务预览" title="退出任务预览"
    disabled={locked} onClick={requestClose}>
    <Icon name="logout-2" size={18} />
  </button>
  const content = <>
    <header className="ws-task-dialog-heading">
      <div className="ws-task-dialog-identity">
        {target ? heading : <Dialog.Title asChild>{heading}</Dialog.Title>}
        <div className="ws-task-dialog-sub">
          {badge}
          {meta}
          {notice && <span className="ws-task-dialog-notice">{notice}</span>}
        </div>
      </div>
      <div className="ws-task-dialog-actions">
        {/* Closing runs the reverse ghost first; Radix must not unmount on pointerdown. */}
        {exitButton}
        {actions}
      </div>
    </header>
    <div className="ws-task-dialog-bodypane">
      <div ref={body} className={hasAside ? 'ws-task-dialog-body has-aside' : 'ws-task-dialog-body'}>
        <div className="ws-task-dialog-pane">
          <div ref={main} className="ws-task-dialog-main" role="region" aria-label="任务内容" tabIndex={0}>
            {goal && <p className="ws-task-dialog-lede">{goal}</p>}
            {children}
          </div>
          <div className="ws-task-dialog-more" data-show={more || undefined} aria-hidden="true" />
          <ScrollThumb target={main} />
        </div>
        {hasAside && <div className="ws-task-dialog-pane ws-task-dialog-pane-aside">
          <aside ref={aside} className="ws-task-dialog-aside" aria-label="任务资料与进度">
            <div className="ws-task-dialog-aside-inner">
              {percent != null && <div className="ws-task-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100}
                aria-valuenow={percent} aria-valuetext={`${percent}%${progressDetail ? `，${progressDetail}` : ''}`} aria-label="任务进度">
                <div className="ws-task-progress-head"><span>任务进度</span>
                  {progressDetail && <span className="ws-task-progress-detail">{progressDetail}</span>}</div>
                <p className="ws-task-progress-value" aria-hidden="true">{percent}<span>%</span></p>
                {segments > 0
                  ? <div className="ws-task-progress-track" aria-hidden="true">
                    {Array.from({ length: segments }, (_, index) => <span key={index} className="ws-task-progress-seg"
                      data-on={index < filled || undefined} data-done={done && index < filled || undefined} />)}
                  </div>
                  : <div className="ws-task-progress-bar" aria-hidden="true">
                    <span className={done ? 'done' : undefined} style={{ width: `${percent}%` }} />
                  </div>}
              </div>}
              {currentProgress && <p className="ws-task-progress-note">{currentProgress}</p>}
              {sidebar && <div className="ws-task-dialog-side">{sidebar}</div>}
            </div>
          </aside>
          <ScrollThumb target={aside} />
        </div>}
      </div>
      <ScrollThumb target={body} />
    </div>
  </>
  // Once the workspace is mounted, only the outgoing animation needs these elements.
  if (target) return createPortal(<div inert aria-hidden="true" style={{ pointerEvents: 'none' }}>
    <div ref={overlay} className="ws-intro-veil ws-task-dialog-veil" />
    <div ref={card} className="ws-intro-card ws-task-dialog">{content}</div>
  </div>, document.body)
  return <Dialog.Root open onOpenChange={open => { if (!open) requestClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay ref={overlay} className="ws-intro-veil ws-task-dialog-veil" />
      {origin && !origin.keyboard && <>
        <div ref={ghost} className="ws-task-dialog-ghost" aria-hidden="true"
          style={{ left: origin.panel.left, top: origin.panel.top, width: origin.panel.width, height: origin.panel.height }} />
        <div ref={ghostTitle} className="ws-task-dialog-ghost-title" aria-hidden="true"
          style={{ left: origin.title.left, top: origin.title.top, width: origin.title.width, height: origin.title.height,
            fontSize: Math.max(16, origin.title.height * .8) }}>{name}</div>
      </>}
      <Dialog.Content ref={card} className="ws-intro-card ws-task-dialog" aria-describedby={undefined} aria-busy={busy || undefined}
        data-origin={origin && !origin.keyboard ? 'card' : undefined}
        onOpenAutoFocus={event => {
          previousFocus.current = origin?.trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
          event.preventDefault()
          title.current?.focus({ preventScroll: true })
        }} onCloseAutoFocus={event => {
          event.preventDefault()
          const focus = dockTarget.current ?? origin?.trigger ?? previousFocus.current
          if (focus?.isConnected && (!dockTarget.current || document.activeElement === document.body))
            focus.focus({ preventScroll: true })
        }} onEscapeKeyDown={event => { event.preventDefault(); requestClose() }}
        onPointerDownOutside={event => { event.preventDefault(); requestClose() }}>
        {content}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export interface WorkspaceToolkitPendingProps { title: string; description: string }
export function WorkspaceToolkitPending({ title, description }: WorkspaceToolkitPendingProps) {
  return <div className="ws-center"><div className="ws-toolkit-pending"><p>{title}</p><p>{description}</p></div></div>
}

export interface WorkspaceMissingTaskProps { onBack: () => void }
export function WorkspaceMissingTask({ onBack }: WorkspaceMissingTaskProps) {
  return <div className="ws-missing"><p>没有找到这个任务。</p><button className="outline" onClick={onBack}>返回首页</button></div>
}

export interface WorkspacePinnedCardsColumnProps { docked: boolean; children: ReactNode }
export function WorkspacePinnedCardsColumn({ docked, children }: WorkspacePinnedCardsColumnProps) {
  return <div className="ws-pinned-col" style={{ right: docked ? 336 : 14 }}>{children}</div>
}

export interface WorkspacePinnedLearningCardProps { title: string; onUnpin: () => void; children: ReactNode }
export function WorkspacePinnedLearningCard({ title, onUnpin, children }: WorkspacePinnedLearningCardProps) {
  return <div className="ws-pinned-card"><div className="ws-cardhead"><span>{title}</span>
    <button onClick={onUnpin}><IconText name="undo-left-round" position="end">放回收纳</IconText></button>
  </div>{children}</div>
}

export interface WorkspacePinnedGeneratedCardProps {
  card: GenCardData
  createHost: GenHostFactory
  onUnpin: (snapshot: unknown) => void
  onStateSync: (snapshot: unknown) => void
}
export function WorkspacePinnedGeneratedCard({ card, createHost, onUnpin, onStateSync }: WorkspacePinnedGeneratedCardProps) {
  return <div className="ws-pinned-card"><GenCard card={card} createHost={createHost} collectLabel="放回收纳"
    onCollect={onUnpin} onStateSync={onStateSync} /></div>
}

export interface WorkspaceDockedChatProps { onUndock: () => void; children: ReactNode }
export function WorkspaceDockedChat({ onUndock, children }: WorkspaceDockedChatProps) {
  return <aside className="ws-rail"><div className="ws-rail-head"><span>已固定的引导对话</span>
    <button className="textbtn" onClick={onUndock}><IconText name="unpin" position="end">取消固定</IconText></button>
  </div>{children}</aside>
}

export interface WorkspaceFloatingChatProps { onDock: () => void; onClose: () => void; children: ReactNode }
export function WorkspaceFloatingChat({ onDock, onClose, children }: WorkspaceFloatingChatProps) {
  return <div className="ws-chatpop"><div className="ws-chatpop-head">
    <IconText name="assistant-mark">学习助手 · 绑定当前任务</IconText>
    <span><button onClick={onDock}><IconText name="pin" position="end">固定到右侧</IconText></button>
      <button onClick={onClose}><IconText name="close" position="end">收起</IconText></button></span>
  </div>{children}</div>
}

export interface WorkspaceChatInputProps {
  draft: string
  busy: boolean
  onDraft: (value: string) => void
  onSend: (text: string) => void
  onStop: () => void
}
export function WorkspaceChatInput({ draft, busy, onDraft, onSend, onStop }: WorkspaceChatInputProps) {
  return <form className="ws-chatinput" onSubmit={event => { event.preventDefault(); onSend(draft) }}>
    <input aria-label="就这个任务提问" placeholder="就这个任务提问…" autoComplete="off" value={draft}
      onChange={event => onDraft(event.target.value)} />
    {busy ? <button type="button" className="send stop" aria-label="停止生成" onClick={onStop}>
      <Icon name="stop" size={18} />
    </button> : <button type="submit" className="send" aria-label="发送消息"><Icon name="arrow-up" size={20} /></button>}
  </form>
}

export interface WorkspaceChatPaneViewProps extends WorkspaceChatInputProps {
  messages: ChatMessageData[]
  live: ChatMessageData | null
  queued: string | null
  queueText: string
  taskName: string
  onResume: () => void
  onRetry: () => void
  onOpenGenTab: (cardId: string, card?: GenCardData) => void
  onCollectGen: (messageIndex: number, snapshot: unknown) => void
  onSyncGen: (cardId: string, snapshot: unknown) => void
  onConceptCollect: () => void
  renderGeneratedCard?: AgentMessageProps['renderGeneratedCard']
  quizRecordLabel?: AgentMessageProps['quizRecordLabel']
  failureCopy?: AgentMessageProps['failureCopy']
}

/** The host supplies messages, generated-card runtime and all actions; DOM and scroll behavior match the old pane. */
export function WorkspaceChatPaneView({ messages, live, busy, queued, queueText, draft, onDraft, onSend, onStop,
  onResume, onRetry, taskName, onOpenGenTab, onCollectGen, onSyncGen, onConceptCollect,
  renderGeneratedCard, quizRecordLabel, failureCopy }: WorkspaceChatPaneViewProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages.length, live?.text])

  const lastAgentIdx = messages.map(message => message.role).lastIndexOf('agent')
  const canRetry = messages.slice(0, lastAgentIdx).some(message => message.role === 'user')
  const presentation = { renderGeneratedCard, quizRecordLabel, failureCopy }

  return <div className="ws-chatpane">
    <div className="ws-chatbind">绑定任务：{taskName} · 与「Agent 对话」分开的会话</div>
    <div className="ws-chatbody" ref={bodyRef}>
      {messages.map((message, index) => message.role === 'user' ? <div key={index} className="chat-message user">
        <div className="bubble">{message.text}</div>
      </div> : <AgentMessage key={index} message={message} {...presentation}
        onResume={index === lastAgentIdx ? onResume : undefined}
        onRetry={index === lastAgentIdx && canRetry ? onRetry : undefined}
        onConceptCollect={message.concept ? onConceptCollect : undefined}
        genCardSlots={message.genCard ? {
          taskName,
          onCollect: snapshot => onCollectGen(index, snapshot),
          onOpen: message.genCard.collected ? () => onOpenGenTab(message.genCard!.cardId, message.genCard) : undefined,
          onOpenInWorkspace: () => onOpenGenTab(message.genCard!.cardId, message.genCard),
          onStateSync: snapshot => onSyncGen(message.genCard!.cardId, snapshot),
        } : undefined} />)}
      {live && <AgentMessage message={live} {...presentation} />}
    </div>
    {queued && <div className="queue-tip">{queueText}</div>}
    <WorkspaceChatInput draft={draft} busy={busy} onDraft={onDraft} onSend={onSend} onStop={onStop} />
  </div>
}

/** Reuse the existing formal toast; the host controls when it is mounted. */
export { Toast as WorkspaceToast } from '../foundation/ShellParts'
