import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

export type SendFlightRect = { left: number; top: number; width: number; height: number }

export interface SendFlightTextSource {
  text: string
  rect: SendFlightRect
  font: string
  letterSpacing: string
  color: string
  scrollTop: number
}

export interface SendFlightSourceItem {
  id: string
  kind: 'image' | 'file'
  rect: SendFlightRect
  /** 文件瓦片在发送前的真实节点副本。图片直接复用输入框里已解码的缩略图。 */
  tile?: HTMLElement
  /** 图片缩略图地址；保证接力第一帧就有图，不等目标消息里的懒加载图片。 */
  imageSrc?: string
}

export interface SendFlightSource {
  text?: SendFlightTextSource
  items: SendFlightSourceItem[]
}

export interface SendFlightProps {
  source: SendFlightSource
  /** 目标消息的 request id；目标节点可在这段动效期间被真实消息替换。 */
  targetId: string
  onDone: () => void
  duration?: number
}

const DEFAULT_DURATION = 350
const EASE_S = 'cubic-bezier(0.3, 1, 0.35, 1)'

type TextEntry = { node: HTMLDivElement; from: { x: number; y: number }; to: { x: number; y: number } }
type ImageEntry = {
  node: HTMLDivElement
  from: { x: number; y: number; scale: number }
  to: { x: number; y: number }
}
type FileTileEntry = {
  node: HTMLDivElement
  from: { x: number; y: number }
  to: { x: number; y: number; scale: number }
}
type FileCardEntry = {
  node: HTMLDivElement
  target: { x: number; y: number }
  order: number
}

function rectOf(element: Element): SendFlightRect {
  const rect = element.getBoundingClientRect()
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

function captureRect(element: HTMLElement): SendFlightRect {
  const rect = element.getBoundingClientRect()
  return {
    left: rect.left,
    top: rect.top,
    width: element.offsetWidth || rect.width,
    height: element.offsetHeight || rect.height,
  }
}

function cssPx(value: string): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** 在清空输入框前，把正文和每个附件瓦片的位置与外观留给发送接力层。 */
export function captureSendFlightSource(root: HTMLElement | null, kinds: ReadonlyMap<string, 'image' | 'file'>): SendFlightSource | null {
  const input = root?.querySelector<HTMLElement>('.prompt-input')
  if (!input) return null
  const textarea = input.querySelector<HTMLTextAreaElement>('.prompt-editor > textarea')
  let text: SendFlightTextSource | undefined
  if (textarea && textarea.value.trim()) {
    const rect = textarea.getBoundingClientRect()
    const style = getComputedStyle(textarea)
    const paddingLeft = cssPx(style.paddingLeft), paddingRight = cssPx(style.paddingRight)
    const paddingTop = cssPx(style.paddingTop), paddingBottom = cssPx(style.paddingBottom)
    const borderLeft = cssPx(style.borderLeftWidth), borderTop = cssPx(style.borderTopWidth)
    text = {
      text: textarea.value,
      rect: {
        left: rect.left + borderLeft + paddingLeft,
        top: rect.top + borderTop + paddingTop,
        width: Math.max(0, textarea.clientWidth - paddingLeft - paddingRight),
        height: Math.max(0, textarea.clientHeight - paddingTop - paddingBottom),
      },
      font: style.font,
      letterSpacing: style.letterSpacing,
      color: style.color,
      scrollTop: textarea.scrollTop,
    }
  }
  const items: SendFlightSourceItem[] = []
  for (const tile of input.querySelectorAll<HTMLElement>('.prompt-tile')) {
    const id = tile.dataset.attachmentId
    const kind = id ? kinds.get(id) : undefined
    if (!id || !kind) continue
    items.push({
      id,
      kind,
      rect: captureRect(tile),
      tile: tile.cloneNode(true) as HTMLElement,
      imageSrc: kind === 'image' ? tile.querySelector<HTMLImageElement>('.pt-img')?.src : undefined,
    })
  }
  return text || items.length ? { text, items } : null
}

function cloneElement(element: Element): HTMLElement {
  const clone = element.cloneNode(true) as HTMLElement
  clone.removeAttribute('id')
  clone.querySelectorAll<HTMLElement>('[id]').forEach(node => node.removeAttribute('id'))
  clone.querySelectorAll<HTMLElement>('a[href]').forEach(node => {
    node.removeAttribute('href')
    node.tabIndex = -1
  })
  clone.setAttribute('aria-hidden', 'true')
  return clone
}

function makeWrapper(width: number, height: number): HTMLDivElement {
  const wrapper = document.createElement('div')
  wrapper.className = 'send-flight-item'
  wrapper.style.width = `${width}px`
  wrapper.style.height = `${height}px`
  wrapper.style.willChange = 'transform, opacity'
  return wrapper
}

/** 文字层按输入框的原始行宽排版；飞行期间不重排，到目标位置后由真实气泡接住。 */
function makeText(source: SendFlightTextSource): HTMLDivElement {
  const node = document.createElement('div')
  node.className = 'send-flight-text'
  node.textContent = source.text
  node.style.width = `${source.rect.width}px`
  node.style.font = source.font
  node.style.letterSpacing = source.letterSpacing
  node.style.color = source.color
  node.style.whiteSpace = 'pre-wrap'
  node.style.overflowWrap = 'break-word'
  node.style.wordBreak = 'normal'
  node.style.transformOrigin = 'top left'
  node.setAttribute('aria-hidden', 'true')
  return node
}

function textOrigin(bubble: HTMLElement): { x: number; y: number } {
  const rect = bubble.getBoundingClientRect()
  const style = getComputedStyle(bubble)
  return {
    x: rect.left + cssPx(style.borderLeftWidth) + cssPx(style.paddingLeft),
    y: rect.top + cssPx(style.borderTopWidth) + cssPx(style.paddingTop),
  }
}

function waitForImage(source: HTMLImageElement | null): Promise<void> {
  if (!source?.src) return Promise.resolve()
  if (source.complete) return source.decode?.().catch(() => {}) ?? Promise.resolve()
  return new Promise(resolve => {
    const done = () => resolve()
    source.addEventListener('load', done, { once: true })
    source.addEventListener('error', done, { once: true })
  })
}

/**
 * 发送接力层：把输入框里的正文、图片和文件瓦片连续接到消息面板里的同一条消息。
 *
 * 这里在首帧一次性测量目标几何，之后只让 fixed 副本走 WAAPI 的 transform/opacity。
 * 不在 rAF 里逐帧读目标矩形，避免目标入场动画、列表回流或节点替换把接力拖出抖动。
 */
export function SendFlight({ source, targetId, onDone, duration = DEFAULT_DURATION }: SendFlightProps) {
  const layerRef = useRef<HTMLDivElement>(null)
  const doneRef = useRef(onDone)
  doneRef.current = onDone

  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const host = layerRef.current
    if (!host) return
    host.replaceChildren()
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { doneRef.current(); return }

    let cancelled = false
    let fallback = 0
    let finished = false
    const animations: Animation[] = []

    const finish = () => {
      if (finished || cancelled) return
      finished = true
      window.clearTimeout(fallback)
      doneRef.current()
    }
    const run = (element: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions = {}) => {
      const animation = element.animate(frames, { duration, easing: EASE_S, fill: 'both', ...options })
      animations.push(animation)
      return animation
    }
    const whenAllDone = () => {
      if (!animations.length) { finish(); return }
      void Promise.all(animations.map(animation => animation.finished.catch(() => {}))).then(() => {
        if (!cancelled) finish()
      })
    }

    const build = (target: HTMLElement) => {
      if (cancelled) return
      const bubble = target.querySelector<HTMLElement>('.bubble')
      const images = Array.from(target.querySelectorAll<HTMLElement>('.chat-user-image-grid .chat-image-card'))
      const files = Array.from(target.querySelectorAll<HTMLElement>('.chat-user-file-list .chat-attachment-card'))
      const sourceImages = source.items.filter(item => item.kind === 'image')
      const sourceFiles = source.items.filter(item => item.kind === 'file')
      const entries: Array<TextEntry | ImageEntry | FileTileEntry | FileCardEntry> = []

      if (source.text && bubble) {
        const node = makeText(source.text)
        host.append(node)
        const to = textOrigin(bubble)
        entries.push({ node, from: { x: source.text.rect.left, y: source.text.rect.top - source.text.scrollTop }, to })
        node.style.zIndex = '1'

        // 输入框原文按输入框宽度排版，目标气泡按气泡内容宽度排版；两者行宽和行高都不同。
        // 最后一段在目标位置收窄行宽、切到气泡行高，让文字自己完成换行，而不是用一条长线硬生生盖住气泡。
        const bubbleStyle = getComputedStyle(bubble)
        const targetTextWidth = Math.max(0, bubble.clientWidth - cssPx(bubbleStyle.paddingLeft) - cssPx(bubbleStyle.paddingRight))
        const targetLineHeight = bubbleStyle.lineHeight
        const sourceLineHeight = getComputedStyle(node).lineHeight
        if (targetTextWidth > 0) {
          run(node, [
            { width: `${source.text.rect.width}px`, lineHeight: sourceLineHeight, offset: 0 },
            { width: `${source.text.rect.width}px`, lineHeight: sourceLineHeight, offset: 0.64 },
            { width: `${targetTextWidth}px`, lineHeight: targetLineHeight, offset: 0.9 },
            { width: `${targetTextWidth}px`, lineHeight: targetLineHeight, offset: 1 },
          ])
        }

        // 气泡壳在文字下面先亮起来，最后真实气泡接管；文字不需要淡出，避免出现双影。
        const targetRect = rectOf(bubble)
        const targetWrapper = makeWrapper(targetRect.width, targetRect.height)
        const targetBubble = cloneElement(bubble)
        targetBubble.replaceChildren()
        targetBubble.style.width = '100%'
        targetBubble.style.height = '100%'
        targetBubble.style.maxWidth = 'none'
        targetBubble.style.margin = '0'
        targetWrapper.append(targetBubble)
        targetWrapper.style.transform = `translate3d(${targetRect.left}px, ${targetRect.top}px, 0)`
        targetWrapper.style.opacity = '0'
        targetWrapper.style.zIndex = '0'
        host.append(targetWrapper)
        run(targetWrapper, [
          // 气泡壳比文字早一点显形：文字快速飞到落点时，目标位置已经有一层承受面，
          // 不会出现“文字先悬在空处、气泡随后才补上”的断层。
          { opacity: 0, offset: 0 },
          { opacity: 0.2, offset: 0.22 },
          { opacity: 1, offset: 0.6 },
          { opacity: 1, offset: 1 },
        ], { easing: 'linear' })
      }

      sourceImages.forEach((item, index) => {
        const image = images[index]
        if (!image) return
        const targetRect = rectOf(image)
        const wrapper = makeWrapper(targetRect.width, targetRect.height)
        const clone = cloneElement(image)
        const targetImage = clone.querySelector<HTMLImageElement>('img')
        if (item.imageSrc && (!targetImage || targetImage.getAttribute('src') !== item.imageSrc)) {
          const img = document.createElement('img')
          img.src = item.imageSrc
          img.alt = ''
          img.width = 120
          img.height = 120
          img.loading = 'eager'
          img.decoding = 'async'
          if (targetImage) targetImage.replaceWith(img)
          else clone.append(img)
        }
        clone.querySelectorAll<HTMLImageElement>('img').forEach(img => { img.loading = 'eager' })
        clone.style.width = '100%'
        clone.style.height = '100%'
        wrapper.append(clone)
        host.append(wrapper)
        entries.push({ node: wrapper, from: { x: item.rect.left, y: item.rect.top, scale: item.rect.width / targetRect.width }, to: { x: targetRect.left, y: targetRect.top } })
      })

      sourceFiles.forEach((item, index) => {
        const card = files[index]
        if (!card) return
        const tile = item.tile ? cloneElement(item.tile) : null
        if (tile) {
          tile.style.animation = 'none'
          tile.style.width = '100%'
          tile.style.height = '100%'
          tile.querySelector('.pt-dismiss')?.remove()
          const wrapper = makeWrapper(item.rect.width, item.rect.height)
          wrapper.append(tile)
          host.append(wrapper)
          const media = card.querySelector<HTMLElement>('.chat-attachment-media')
          const target = rectOf(media ?? card)
          entries.push({ node: wrapper, from: { x: item.rect.left, y: item.rect.top }, to: { x: target.left, y: target.top, scale: target.width / item.rect.width } })
        }
        const cardRect = rectOf(card)
        const wrapper = makeWrapper(cardRect.width, cardRect.height)
        const clone = cloneElement(card)
        clone.style.width = '100%'
        clone.style.height = '100%'
        clone.style.minHeight = '0'
        wrapper.append(clone)
        wrapper.style.opacity = '0'
        host.append(wrapper)
        entries.push({ node: wrapper, target: { x: cardRect.left, y: cardRect.top }, order: index })
      })

      for (const entry of entries) {
        if (!('from' in entry)) continue
        // 文件瓦片的缩放和淡出要一起走，放在下面的专用分支；这里只处理正文和图片。
        if (entry.node.firstElementChild?.classList.contains('prompt-tile')) continue
        const from = entry.from
        if ('scale' in from) {
          run(entry.node, [
            { transform: `translate3d(${from.x}px, ${from.y}px, 0) scale(${from.scale})` },
            { transform: `translate3d(${entry.to.x}px, ${entry.to.y}px, 0) scale(1)` },
          ])
        } else {
          run(entry.node, [
            { transform: `translate3d(${from.x}px, ${from.y}px, 0)` },
            { transform: `translate3d(${entry.to.x}px, ${entry.to.y}px, 0)` },
          ])
        }
      }

      for (const entry of entries) {
        if ('node' in entry && entry.node.classList.contains('send-flight-item') && entry.node.firstElementChild?.classList.contains('prompt-tile')) {
          const from = (entry as FileTileEntry).from
          const to = (entry as FileTileEntry).to
          run(entry.node, [
            { transform: `translate3d(${from.x}px, ${from.y}px, 0) scale(1)`, opacity: 1, offset: 0 },
            { transform: `translate3d(${to.x}px, ${to.y}px, 0) scale(${to.scale})`, opacity: 1, offset: 0.46 },
            { transform: `translate3d(${to.x}px, ${to.y}px, 0) scale(${to.scale})`, opacity: 0, offset: 0.6 },
            // 必须显式收尾；否则 WAAPI 会补一个“基础样式”关键帧，瓦片在 60% 后反向飞回页面左上角。
            { transform: `translate3d(${to.x}px, ${to.y}px, 0) scale(${to.scale})`, opacity: 0, offset: 1 },
          ], { easing: 'linear' })
        }
      }

      for (const entry of entries) {
        if (!('target' in entry)) continue
        const start = Math.min(0.56 + Math.min(entry.order, 3) * 0.03, 0.68)
        const end = Math.min(start + 0.12, 0.86)
        entry.node.style.transform = `translate3d(${entry.target.x}px, ${entry.target.y}px, 0)`
        run(entry.node, [
          { opacity: 0, offset: 0 },
          { opacity: 0, offset: start },
          { opacity: 1, offset: end },
          { opacity: 1, offset: 1 },
        ], { easing: 'linear' })
        run(entry.node, [
          { transform: `translate3d(${entry.target.x}px, ${entry.target.y}px, 0) scale(0.985)`, offset: 0 },
          { transform: `translate3d(${entry.target.x}px, ${entry.target.y}px, 0) scale(1)`, offset: 1 },
        ])
      }

      whenAllDone()
    }

    const findTarget = () => Array.from(document.querySelectorAll<HTMLElement>('[data-request-id]'))
      .find(element => element.dataset.requestId === targetId) ?? null

    let attempt = 0
    const wait = () => {
      if (cancelled) return
      const target = findTarget()
      if (target) {
        const images = Array.from(target.querySelectorAll<HTMLImageElement>('.chat-user-image-grid img'))
        void Promise.all(images.map(waitForImage)).then(() => {
          if (cancelled) return
          // 目标消息插入后，贴底跟随会分几百毫秒把列表滑到底；先把最终位置一次摆好，
          // 否则接力量的还是半路上的目标，飞行途中目标会自己跑掉。
          requestAnimationFrame(() => {
            if (cancelled) return
            const scroller = target.closest<HTMLElement>('.chat-wrap')
            if (scroller) scroller.scrollTop = scroller.scrollHeight
            // 再等一帧：滚动落位、隐藏类和输入区占位都已提交，量到的是最终几何。
            requestAnimationFrame(() => { if (!cancelled) build(target) })
          })
        })
        return
      }
      if (++attempt > 6) { doneRef.current(); return }
      requestAnimationFrame(wait)
    }
    requestAnimationFrame(wait)
    fallback = window.setTimeout(finish, duration + 120)

    return () => {
      cancelled = true
      window.clearTimeout(fallback)
      for (const animation of animations) animation.cancel()
      host.replaceChildren()
    }
  }, [source, targetId, duration])

  if (typeof document === 'undefined') return null
  return createPortal(<div ref={layerRef} className="send-flight-layer" aria-hidden="true" />, document.body)
}
