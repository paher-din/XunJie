import { useEffect, useRef, type RefObject } from 'react'

/**
 * 贴底跟随：内容长高时逐帧朝底部滑行，而不是每长一点就把视口搬一次。
 *
 * 一行正文 28px（行高 1.9）、落定那一拍撑出的卡片几百 px——瞬时贴底把它们读成一次次的位移，
 * 就是「正文一跳一跳」和「卡片出来那一下抽」。这里按余距指数逼近（时间常数 TAU，与帧率无关），
 * 一段高度摊成几帧，越接近底越慢。
 *
 * 但「长高」分两种，混在一起处理就会抽：
 * - 追加：新内容长在视线下方，原来的字一动不动。该滑行——把整段位移摊开成一次平稳的向上跟读。
 * - 插入：整块（概念卡）嵌进正文中段，正在读的那行被顶下去几百 px。该当场补上同样的位移——
 *   那一行原地不动，卡片从它上面向上长出来。留着让滑行去追，就是先掉下去再滑回来（实测 436px）。
 * 两者靠视线锚点区分：取滚动内容最末元素所在的那个块，比对它上一帧在文档里的位置。
 * 它被顶下去 = 上方插了东西；它原地不动 = 只是往下长。
 *
 * 只跟「内容长高」，不跟「视口变矮」：每帧比对新旧 scrollHeight，正文真的变长了才欠下一段跟随，
 * 滑到底之前一直记着这笔账（只在长高那一帧动一下会滑不完）；学生自己上滑不算长高，
 * 否则他一上滑就被自己拽回来。输入框、命令面板、附件区长高只会压缩 chat-wrap 的可视高度，
 * scrollHeight 不变——这时把内容留在原处，面板从输入框顶端向上盖住正文，而不是把整段对话推上去。
 *
 * ours（出参）：滑行途中的离底可以上百 px，而对话流用「离底 80px」判定学生接手
 * （AgentPage 的 RELEASE_PX）——不区分就会把滑行读成接手，跟随当场断掉。
 * 每次自己写位置都记进 ours，页面的 onScroll 见位置等于它就知道这一格是自己搬的，跳过判定。
 *
 * 空转不读布局：DOM 或尺寸没变的那一帧直接跳过（读 scrollHeight / rect 是强制布局，
 * 且随历史长度增长），脏了才干活。减少动效时直接落位（⑦ 全局规则的 JS 侧对应）。
 *
 * 首次落位不是跟读：刷新 / 进入会话 / 骨架交班时，内容从空到有，此时要的是「这一帧就摆在底部」。
 * 若也走滑行，读到的就是整页从顶部一路滑到底（实测 740px、约 0.5s）。所以只有已经贴过一次底
 * （landed）之后的长高才交给缓动；首次有内容的贴底直接写到位。
 */
const TAU_MS = 90
/** 锚点被顶下这么多才算「上方插了一整块」。
 *  误判的余量很宽：滚动不改文档位置，噪声只有 ±1px，而正文的追加都发生在锚点之下（它的顶边不动），
 *  逐字长出的卡片行则由展开动画摊平（每帧两三个 px）。所以一行的量级就足够断定是插入。 */
const INSERT_PX = 24

const STUCK = { current: true }

/** 滚动内容里最末的一个元素：视线所在处，也是新块插入的下游。 */
function lastLeaf(el: HTMLElement): Element | null {
  let n = el.lastElementChild
  while (n?.lastElementChild) n = n.lastElementChild
  return n
}

export function useFollowBottom({
  scroller,
  stick = STUCK,
  ours,
  enabled = true,
}: {
  scroller: RefObject<HTMLElement | null>
  enabled?: boolean
  /** 是否继续跟：贴底为真，学生上滑接手后为假。 */
  stick?: RefObject<boolean>
  /** 最近一次由本钩子写入的 scrollTop；-1 表示还没写过。 */
  ours?: RefObject<number>
}) {
  const syncScroller = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    if (!enabled) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // Observers wake the animation after text, cards or the viewport change. A settled chat has no frame loop.
    let raf: number | null = null
    let last = 0
    const schedule = () => {
      if (raf !== null) return
      last = performance.now()
      raf = requestAnimationFrame(tick)
    }
    const ro = new ResizeObserver(schedule)
    const mo = new MutationObserver(schedule)
    /** 上一次量到的内容高度。只跟它变长，不跟 clientHeight 变矮：后者是输入区在长高，不是新内容。 */
    let contentHeight = -1
    let anchor: Element | null = null
    let anchorTop = 0
    /** 欠一段跟随：内容长高时挂上，滑到底才摘。只在长高的那一帧动一下会滑不完（实测落定停在半路）。 */
    let pending = false
    /** 这个容器是否已经真正贴过一次底（有内容、且位置在底）。首次贴底是摆位，不走缓动。 */
    let landed = false
    let bound: HTMLElement | null = null
    let content: Element | null = null
    const bind = () => {
      const el = scroller.current
      if (el === bound) return
      ro.disconnect()
      mo.disconnect()
      bound = el
      content = null
      contentHeight = -1
      anchor = null
      pending = true
      landed = false
      if (!el) return
      ro.observe(el)
      mo.observe(el, { childList: true, subtree: true, characterData: true })
      schedule()
    }
    const tick = (now: number) => {
      raf = null
      const dt = now - last
      last = now
      const el = scroller.current
      if (el && el === bound) {
        if (content !== el.firstElementChild) {
          if (content) ro.unobserve(content)
          content = el.firstElementChild
          if (content) ro.observe(content)
        }
        const height = el.scrollHeight
        const bottom = height - el.clientHeight
        // 视线锚点：最末一个元素所在的块（末字 span 会被重挂载换掉，块不会）。
        // 它被顶下去多少 = 上方插进了多大一块。
        if (anchor?.isConnected && stick.current) {
          const moved = anchor.getBoundingClientRect().top + el.scrollTop - anchorTop
          if (moved > INSERT_PX) {
            el.scrollTop += moved
            if (ours) ours.current = el.scrollTop
          }
        }
        anchor = lastLeaf(el)?.parentElement ?? null
        anchorTop = anchor ? anchor.getBoundingClientRect().top + el.scrollTop : 0
        // 只有内容真的变长才欠跟随；输入区变高压缩视口时 scrollHeight 不变，正文原地不动。
        if (contentHeight >= 0 && height > contentHeight + 0.5) pending = true
        contentHeight = height
        if (pending && stick.current) {
          const gap = bottom - el.scrollTop
          if (gap > 0.5) {
            const before = el.scrollTop
            // 首次贴底直接摆到位：这一段不是「跟读」，而是内容第一次上屏。走缓动就是整页下滑。
            // Chrome rounds scroll positions. Keep the final steps moving even when a fast
            // frame gives the easing curve a subpixel delta.
            el.scrollTop = reduce || !landed ? bottom
              : el.scrollTop + Math.min(gap, Math.max(1, gap * (1 - Math.exp(-dt / TAU_MS))))
            if (ours) ours.current = el.scrollTop
            // 写不动了就是到底：剩下的那点余距是 clientHeight 取整的零头，
            // 把它一直当欠账，这一钩子会在落定之后每帧白读一次布局（实测 240 次 / 4 秒）
            if (el.scrollTop === before) pending = false
          } else pending = false
        }
        // 有内容且确实停在底部，才算完成首次摆位；空的骨架 / 空态不算，交班时仍要一次落位。
        if (stick.current && bottom > 0.5 && bottom - el.scrollTop <= 0.5) landed = true
      }
      if (el && pending && stick.current && raf === null) raf = requestAnimationFrame(tick)
    }
    syncScroller.current = bind
    bind()
    return () => {
      syncScroller.current = undefined
      if (raf !== null) cancelAnimationFrame(raf)
      ro.disconnect()
      mo.disconnect()
    }
  }, [scroller, stick, ours, enabled])
  // Empty chats acquire a viewport when the first message arrives. Rebind after that React commit.
  useEffect(() => { syncScroller.current?.() })
}
