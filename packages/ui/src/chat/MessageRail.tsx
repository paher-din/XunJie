import { createPortal } from 'react-dom'
import { createContext, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Icon } from '../icons'
import { formatMessageTime } from './chatTime'

/** 刻度行距上限（px）：与 app.css `.msg-rail-tick` 的内联 height 一致。 */
const ITEM_H_MAX = 14
/** 行距下限：消息条数超出导轨高度时向下压，不裁刻度。 */
const ITEM_H_MIN = 5
/** 贴近顶 / 底多少像素算首 / 末条（px）。 */
const EDGE_PX = 56
/** 导轨上下留边（px）：与 app.css `.msg-rail` 的兜底值一致。 */
const RAIL_INSET = 12
/** 无指针时的统一刻度长：所有消息一样短、右缘齐平，仅当前条用黑色标出。 */
const IDLE_SCALE = 0.4
/** 放大镜阶梯：指针下那条满长，两侧逐级收短（对照 beUI Message Scroller）。 */
const SCALES = [1, 0.68, 0.44, 0.25]
/** 预览卡高度与上下安全边（px）：与 app.css `.msg-rail-card` 一致（标题 1 行 + 摘要 2 行 + 时间 1 行），用于纵向夹取。 */
const CARD_H = 104
const CARD_SAFE = 8
/** 预览文案截断（字符）：标题一行、回复两行。 */
const TITLE_LEN = 24
const DESC_LEN = 44

interface RailState {
  els: HTMLElement[]
  railH: number
  visible: boolean
}

interface Preview {
  label: string
  desc: string
  /** 与消息底部时间戳同源：`data-at` 原值，交给 formatMessageTime 统一表述。 */
  at: string
}

/**
 * 消息导航导轨（2026-10-11 用户指定，对照 beUI Message Scroller，落在对话流左侧）：
 * 一条消息一枚刻度；无指针时全部短齐平，只有当前条以深色标出读到哪；
 * 指针悬停才展开放大镜：指针下满长，邻条按 0.68 / 0.44 / 0.25 逐级收短。
 * 悬停 / 聚焦出预览卡（本条摘要 + 对侧回复摘要 + 时间），点击跳到该条；会话没超出一屏整条收隐身。
 * 滚动位置所在条随滚动更新（贴顶 / 贴底吸首末条，中间取视口中心最近）。
 * 刻度取自渲染结果（.chat-message 与 .turn-body / .bubble），流式追加、卡片挂载都自动跟上，
 * 不另立消息快照。跳转的滚动与吸附归 AgentPage（stickRef 那一套），本组件只报「跳哪条」。
 */
export interface MessageRailProps {
  scrollerRef: RefObject<HTMLDivElement | null>
  history?: MessageRailHistory | null
  compact?: boolean
  compactHost?: HTMLElement | null
  /** 跳到某条消息；last 为 true 表示目标是末条（回到底部、重新吸附跟随）。 */
  onJump: (el: HTMLElement, last: boolean) => void
}

export interface MessageRailHistory {
  messages: readonly { messageId: string; role: 'user' | 'assistant'; text: string }[]
  reveal(messageId: string): HTMLElement | null
  unloaded?: {
    roles: string
    reveal(index: number): Promise<HTMLElement | null>
    preview(index: number): Promise<{ role: 'user' | 'assistant'; text: string } | undefined>
  }
}
export const MessageRailHistoryContext = createContext<((history: MessageRailHistory | null) => void) | null>(null)

export const MessageRail = memo(function MessageRail({
  scrollerRef,
  onJump,
  history,
  compact,
  compactHost,
}: MessageRailProps) {
  const railRef = useRef<HTMLDivElement>(null)
  const ticksRef = useRef<HTMLElement>(null)
  const [state, setState] = useState<RailState>({ els: [], railH: 0, visible: false })
  const [railScroll, setRailScroll] = useState(0)
  const [hover, setHover] = useState<number | null>(null)
  const [focus, setFocus] = useState<number | null>(null)
  const [activeElement, setActiveElement] = useState<HTMLElement | null>(null)
  const jump = useRef(0)
  const [remotePreview, setRemotePreview] = useState<{ history: MessageRailHistory; index: number; text: string; reply: string }>()
  /** 预览卡是否已经落位并开始播放入场；首帧先只写纵向位置，下一帧再展卡。 */
  const [cardShown, setCardShown] = useState(false)
  /** 卡片收起时停留在最后一次出现的位置，避免淡出途中纵向跳回顶部。 */
  const lastCardY = useRef(CARD_H / 2 + CARD_SAFE)
  /** 淡出期间沿用上一张卡的内容，文字不先于卡片消失。 */
  const lastPreview = useRef<Preview | null>(null)

  /**
   * 整列导轨的中轴压在侧栏拖动柄的轴心上（拖动柄整列居中于窗口，所以就是窗口中轴）。
   * 输入区高度会变（多行草稿、附件、建议卡），对话视口跟着缩短；导轨要是只跟着视口走，
   * 中心就会随输入区往上飘。这里按窗口算轴心，再把上下留边对半分，视口怎么变都不跑偏。
   */
  const alignRail = useCallback(() => {
    const rail = railRef.current
    if (!rail || compact) return
    const host = rail.offsetParent as HTMLElement | null
    if (!host) return
    const box = host.getBoundingClientRect()
    if (!box.height) return
    const axis = document.documentElement.clientHeight / 2 - box.top
    const half = Math.max(0, Math.min(axis - RAIL_INSET, box.height - RAIL_INSET - axis))
    rail.style.top = `${Math.round(axis - half)}px`
    rail.style.bottom = `${Math.round(box.height - axis - half)}px`
  }, [compact])

  useLayoutEffect(() => { alignRail() }, [alignRail])

  useEffect(() => {
    const scroller = scrollerRef.current
    const rail = railRef.current
    if (!scroller || !rail) return
    let els: HTMLElement[] = []
    let listDirty = true
    let layoutDirty = true
    const content = scroller.querySelector<HTMLElement>('.chat-inner')
    let frame = 0
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (layoutDirty) {
          alignRail()
          layoutDirty = false
        }
        if (listDirty) {
          const visible = Array.from(scroller.querySelectorAll<HTMLElement>('.chat-message'))
            .filter(el => !el.closest('details:not([open])') && el.getClientRects().length > 0)
          if (visible.length !== els.length || visible.some((el, index) => el !== els[index])) els = visible
          listDirty = false
        }
        const railH = rail.clientHeight
        const visible = compact ? els.length > 0 : els.length > 1 && scroller.scrollHeight > scroller.clientHeight + 1
        const items = els
        setState(prev => prev.railH === railH && prev.visible === visible && prev.els === items
          ? prev : { els: items, railH, visible })
        setActiveElement(els[nearestMessage(scroller, els)] ?? null)
      })
    }
    schedule()
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
      layoutDirty = true
      if (entries.some(entry => entry.target === scroller)) listDirty = true
      schedule()
    })
    resizeObserver?.observe(scroller)
    resizeObserver?.observe(railRef.current?.offsetParent ?? scroller)
    if (content) resizeObserver?.observe(content)
    const containsMessage = (node: Node) => node instanceof Element && (node.matches('.chat-message') || !!node.querySelector('.chat-message'))
    const mutationObserver = typeof MutationObserver === 'undefined' ? null : new MutationObserver(records => {
      if (records.some(record => record.type === 'attributes'
        || Array.from(record.addedNodes).some(containsMessage) || Array.from(record.removedNodes).some(containsMessage))) listDirty = true
      schedule()
    })
    mutationObserver?.observe(scroller, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] })
    scroller.addEventListener('scroll', schedule, { passive: true })
    const resize = () => { layoutDirty = true; schedule() }
    window.addEventListener('resize', resize)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
      scroller.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', resize)
    }
  }, [scrollerRef, alignRail, compact, compactHost])

  const positions = useMemo(() => new Map(history?.messages.map((message, i) => [message.messageId, i])), [history?.messages])
  // Canonical messages before the first mounted row still have a tick. Mounted rows include
  // pending messages and the extra entries exposed by expanded details.
  const localEarlier = useMemo(() => {
    if (!history) return 0
    for (const el of state.els) {
      const id = el.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
      if (id && positions.has(id)) return positions.get(id)!
    }
    return history.messages.length
  }, [history, positions, state.els])
  const prefix = history?.unloaded?.roles ?? ''
  const earlier = prefix.length + localEarlier
  const active = useMemo(() => {
    const index = activeElement ? state.els.indexOf(activeElement) : -1
    return index < 0 ? -1 : earlier + index
  }, [activeElement, state.els, earlier])
  const displayed = hover ?? focus
  useEffect(() => {
    if (displayed === null || displayed >= prefix.length || !history?.unloaded) return
    const source = history.unloaded
    let live = true
    const timer = setTimeout(() => {
      const reply = source.roles[displayed + 1] === 'a' ? source.preview(displayed + 1)
        : displayed + 1 === prefix.length && history.messages[0]?.role === 'assistant' ? history.messages[0] : undefined
      void Promise.all([source.preview(displayed), reply]).then(([message, next]) => {
        if (live && message) setRemotePreview({ history, index: displayed, text: message.text, reply: next?.text ?? '' })
      }).catch(() => {})
    }, 160)
    return () => { live = false; clearTimeout(timer) }
  }, [history, displayed, prefix])
  // 放大镜只在指针 / 焦点落上来时展开；空手时所有刻度等高，当前条靠颜色（.lit）定位
  const anchor = displayed ?? (active >= 0 ? active : null)
  const count = earlier + state.els.length
  const itemH = count ? Math.max(ITEM_H_MIN, Math.min(ITEM_H_MAX, Math.floor(state.railH / count))) : ITEM_H_MAX
  const overflowing = count * itemH > state.railH
  const center = displayed === null ? 0 : (overflowing ? -railScroll : (state.railH - count * itemH) / 2) + (displayed + .5) * itemH
  const cardY = Math.min(
    Math.max(center, CARD_H / 2 + CARD_SAFE),
    Math.max(CARD_H / 2 + CARD_SAFE, state.railH - CARD_H / 2 - CARD_SAFE),
  )
  // 挂载中的消息直接读渲染结果（带时间）；更早的历史消息只有 tool 层给的文本，没有时间。
  const previewAt = (i: number): Preview | undefined => {
    if (i < prefix.length) {
      return remotePreview && remotePreview.history === history && remotePreview.index === i
        ? excerpt(remotePreview.text, remotePreview.reply)
        : { label: '第 ' + (i + 1) + ' 条消息', desc: '', at: '' }
    }
    if (i < earlier) {
      const index = i - prefix.length
      const message = history?.messages[index]
      const reply = history?.messages[index + 1]
      return message && excerpt(message.text, reply?.role === 'assistant' ? reply.text : '')
    }
    const el = state.els[i - earlier]
    if (!el) return undefined
    const reply = state.els[i - earlier + 1]
    return excerpt(messageText(el), reply && reply.classList.contains('agent') ? messageText(reply) : '', el.dataset.at ?? '')
  }
  const shown = displayed === null ? undefined : previewAt(displayed)
  const preview = shown ?? null
  if (displayed !== null) lastCardY.current = cardY
  const restingY = displayed !== null ? cardY : lastCardY.current
  // 收起动画还在走时保留上一张卡的内容与时间，文字不先于卡片消失
  if (preview) lastPreview.current = preview
  const card = preview ?? lastPreview.current

  // 先在导轨上写好纵向落点（此时卡还不可见、也不带 transform 过渡），下一帧再展卡：
  // 入场只从导轨向右滑出，不再从上往下滑；之后换刻度才做纵向跟随。
  useLayoutEffect(() => {
    if (!shown) {
      setCardShown(false)
      return
    }
    if (cardShown) return
    const frame = requestAnimationFrame(() => setCardShown(true))
    return () => cancelAnimationFrame(frame)
  }, [shown, cardShown])

  // Scrolling changes two active markers. Keep the other buttons (and keyboard focus) in place.
  const roles = useMemo(() => prefix + (history?.messages.slice(0, localEarlier).map(m => m.role === 'user' ? 'u' : 'a').join('') ?? '')
    + state.els.map(el => el.classList.contains('user') ? 'u' : 'a').join(''), [history, prefix, localEarlier, state.els])
  const ticks = useMemo(() => state.visible ? Array.from(roles, (role, i) => (
    <button key={i} type="button" className="msg-rail-tick" data-index={i} style={{ height: itemH }}
      aria-label={`跳到第 ${i + 1} 条消息（${role === 'u' ? '我' : '学习助手'}）`}>
      <i aria-hidden="true" />
    </button>
  )) : [], [state.visible, roles, itemH])

  useLayoutEffect(() => {
    const nav = ticksRef.current
    if (!nav || !overflowing || displayed !== null || active < 0) return
    const top = active * itemH
    if (top < nav.scrollTop) nav.scrollTop = top
    else if (top + itemH > nav.scrollTop + nav.clientHeight) nav.scrollTop = top + itemH - nav.clientHeight
  }, [active, displayed, itemH, overflowing, state.railH])

  useLayoutEffect(() => {
    const items = ticksRef.current?.children
    const current = items?.[active]
    const lit = anchor === null ? undefined : items?.[anchor]
    current?.classList.add('active')
    current?.setAttribute('aria-current', 'true')
    lit?.classList.add('lit')
    return () => {
      current?.classList.remove('active')
      current?.removeAttribute('aria-current')
      lit?.classList.remove('lit')
    }
  }, [active, anchor, ticks])

  useLayoutEffect(() => {
    if (!state.visible || displayed === null || !ticksRef.current) return
    const nearby: HTMLElement[] = []
    for (let i = Math.max(0, displayed - 2); i <= Math.min(count - 1, displayed + 2); i++) {
      const tick = ticksRef.current.children[i] as HTMLElement
      tick.style.setProperty('--s', String(scaleAt(i, displayed)))
      nearby.push(tick)
    }
    return () => nearby.forEach(tick => tick.style.removeProperty('--s'))
  }, [state.visible, displayed, count, ticks])

  const visitMessage = async (i: number) => {
    const visit = ++jump.current
    const el = i < prefix.length ? await history?.unloaded?.reveal(i)
      : i < earlier ? history?.reveal(history.messages[i - prefix.length]!.messageId) : state.els[i - earlier]
    if (visit !== jump.current || !el || !scrollerRef.current?.contains(el)) return
    setActiveElement(el)
    onJump(el, i === count - 1)
    if (compact) {
      el.tabIndex = -1
      el.focus({ preventScroll: true })
    }
  }
  const rail = (
    <div className={'msg-rail' + (state.visible ? '' : ' off') + (compact ? ' msg-rail-compact' : '')} ref={railRef}>
      {compact ? state.visible && <details onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return
        event.currentTarget.open = false
        event.currentTarget.querySelector('summary')?.focus()
      }}>
        <summary aria-label="消息导航" data-tooltip="消息导航"><Icon name="clock-circle" size={16} /></summary>
        <nav aria-label="跳到消息">{Array.from(roles, (role, index) => <button type="button" key={index}
          aria-current={active === index ? 'true' : undefined} onClick={event => {
            const details = event.currentTarget.closest('details')
            if (details) details.open = false
            void visitMessage(index)
          }}>{previewAt(index)?.label || (role === 'u' ? '我的消息' : '助手回复')}</button>)}</nav>
      </details> : <><nav
        ref={ticksRef}
        className={'msg-rail-nav' + (overflowing ? ' overflowing' : '')}
        aria-label="消息导航"
        onPointerOver={event => { const tick = tickButton(event.target); if (tick) setHover(Number(tick.dataset.index)) }}
        onPointerLeave={() => setHover(null)}
        onFocus={event => { const tick = tickButton(event.target); if (tick?.matches(':focus-visible')) setFocus(Number(tick.dataset.index)) }}
        onBlur={() => setFocus(null)}
        onScroll={event => { if (overflowing) setRailScroll(event.currentTarget.scrollTop) }}
        onClick={async event => {
          const tick = tickButton(event.target)
          if (!tick) return
          const i = Number(tick.dataset.index)
          await visitMessage(i)
        }}
        style={{ '--s': displayed === null ? IDLE_SCALE : SCALES[SCALES.length - 1] } as CSSProperties}
      >
        {ticks}
      </nav>
      <div
        className={'msg-rail-card' + (cardShown ? ' show' : '')}
        style={{ '--card-y': restingY - CARD_H / 2 + 'px' } as CSSProperties}
        aria-hidden="true"
      >
        <div className="msg-rail-card-body">
          <b>{card?.label}</b>
          {card?.desc && <span>{card.desc}</span>}
          {card?.at && <time className="msg-rail-time" dateTime={card.at}>{formatMessageTime(card.at)}</time>}
        </div>
      </div></>}
    </div>
  )
  if (compact && compactHost !== undefined) return compactHost ? createPortal(rail, compactHost) : null
  return rail
})

function tickButton(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLButtonElement>('button[data-index]') : null
}

/** Messages follow document order. Only probe the two centers bracketing the viewport midpoint. */
function nearestMessage(scroller: HTMLElement, els: HTMLElement[]) {
  if (!els.length) return -1
  if (scroller.scrollTop <= EDGE_PX) return 0
  if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= EDGE_PX) return els.length - 1
  const midpoint = scroller.getBoundingClientRect().top + scroller.clientHeight / 2
  const center = (index: number) => {
    const rect = els[index]!.getBoundingClientRect()
    return rect.top + rect.height / 2
  }
  let low = 0, high = els.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (center(middle) < midpoint) low = middle + 1
    else high = middle
  }
  return low > 0 && midpoint - center(low - 1) <= center(low) - midpoint ? low - 1 : low
}

/** 到锚条的距离查阶梯：锚条满长，两侧按 1 / 0.68 / 0.44 / 0.25 递减；无锚时取静止态长度。 */
function scaleAt(index: number, anchor: number | null) {
  if (anchor === null) return IDLE_SCALE
  return SCALES[Math.min(Math.abs(index - anchor), SCALES.length - 1)]
}

function clip(text: string, max: number) {
  return text.length > max ? text.slice(0, max).trimEnd() + '…' : text
}

/** 消息正文取渲染结果：学生消息读气泡，agent 消息读 markdown 正文（卡片、操作条不算正文）。 */
function messageText(el: HTMLElement) {
  const surface = el.classList.contains('user') ? el.querySelector('.bubble') : el.querySelector('.turn-body')
  return (surface?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** 预览卡文案：标题 = 本条开头；描述 = 学生消息给下一条回复的摘要，agent 消息给自身余文；时间与消息底部同源。 */
function excerpt(text: string, reply: string, at = ''): Preview {
  if (!text) return { label: '等待回复', desc: '', at }
  if (text.length <= TITLE_LEN) {
    return { label: text, desc: clip(reply, DESC_LEN), at }
  }
  return {
    label: clip(text, TITLE_LEN),
    desc: reply ? clip(reply, DESC_LEN) : clip(text.slice(TITLE_LEN).trim(), DESC_LEN),
    at,
  }
}
