import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

/**
 * 接力层是否已经在屏幕上接住了正文。
 *
 * 首页发送时会跨一次路由，接力层要等对话页挂载后才出现；在那之前首页的
 * 悬浮气泡必须保持原样，否则同一行字会先消失几十毫秒再冒出来。首页气泡
 * 订阅这个信号，看到接力层真正上屏后才开始退场。
 */
let flightStarted = false
const flightListeners = new Set<() => void>()
export function sendFlightStarted() { return flightStarted }
export function subscribeSendFlight(listener: () => void) {
  flightListeners.add(listener)
  return () => { flightListeners.delete(listener) }
}
function setFlightStarted(value: boolean) {
  if (flightStarted === value) return
  flightStarted = value
  for (const listener of [...flightListeners]) listener()
}

export type SendFlightRect = { left: number; top: number; width: number; height: number }

export interface SendFlightTextSource {
  text: string
  rect: SendFlightRect
  font: string
  letterSpacing: string
  lineHeight: string
  color: string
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

type Point = { x: number; y: number }
type FlightTransform = { from: Point; to: Point; scaleFrom?: number; scaleTo?: number }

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
  const text = captureSendFlightText(textarea)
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

/**
 * 单个正文控件的接力副本：首页悬浮气泡与对话页输入框都能用。
 * 发送前在同一帧抓取，字号、字距、行高与颜色原样搬到飞行层，文字换页时不重排。
 */
export function captureSendFlightText(element: HTMLInputElement | HTMLTextAreaElement | null): SendFlightTextSource | undefined {
  if (!element || !element.value.trim()) return undefined
  const rect = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  const paddingLeft = cssPx(style.paddingLeft), paddingRight = cssPx(style.paddingRight)
  const paddingTop = cssPx(style.paddingTop), paddingBottom = cssPx(style.paddingBottom)
  const borderLeft = cssPx(style.borderLeftWidth), borderTop = cssPx(style.borderTopWidth)
  // 单行输入框的 line-height 常是 normal，按字号估一行行高，接力时才能把单行判准。
  const parsedLineHeight = cssPx(style.lineHeight)
  const lineHeight = parsedLineHeight > 0 ? parsedLineHeight : Math.max(1, Math.round(cssPx(style.fontSize) * 1.4))
  return {
    text: element.value,
    rect: {
      left: rect.left + borderLeft + paddingLeft,
      top: rect.top + borderTop + paddingTop,
      width: Math.max(0, element.clientWidth - paddingLeft - paddingRight),
      height: Math.max(0, element.clientHeight - paddingTop - paddingBottom),
    },
    font: style.font,
    letterSpacing: style.letterSpacing,
    lineHeight: `${lineHeight}px`,
    color: style.color,
  }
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
  wrapper.style.willChange = 'transform'
  return wrapper
}

function makeTextNode(text: string, options: {
  width: number; font: string; letterSpacing: string; lineHeight: string; color: string
}): HTMLDivElement {
  const node = document.createElement('div')
  node.className = 'send-flight-text'
  node.textContent = text
  node.style.width = `${options.width}px`
  node.style.font = options.font
  node.style.letterSpacing = options.letterSpacing
  node.style.lineHeight = options.lineHeight
  node.style.color = options.color
  node.style.whiteSpace = 'pre-wrap'
  node.style.overflowWrap = 'break-word'
  node.style.wordBreak = 'normal'
  node.style.transformOrigin = 'top left'
  node.setAttribute('aria-hidden', 'true')
  return node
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
 * 空间位移只写 transform，用连续关键帧把长距离拆成起势、巡航、落位三段。
 * 起点和终点仍保留减速带，但不再让前 14% 的时间只走 3.5% 的距离：
 * 那段静止感会被人眼读成“点完没反应”，也是首段卡顿的主要来源。
 */
const SPATIAL_STOPS: Array<[number, number]> = [
  [0, 0], [0.04, 0.012], [0.1, 0.06], [0.2, 0.18], [0.34, 0.38],
  [0.5, 0.6], [0.66, 0.79], [0.8, 0.91], [0.91, 0.975], [1, 1],
]

function spatialFrames({ from, to, scaleFrom = 1, scaleTo = 1 }: FlightTransform, xHold = 0, yBias = 0): Keyframe[] {
  return SPATIAL_STOPS.map(([offset, progress]) => {
    // 多附件时先把整组竖直抬起，等各卡片在纵向拉开后再向右收拢。
    // 输入区里的文件是横排的，消息里是竖排的；若一开始就同时向右飞，
    // 两个 56px 的展开窗口会在中途叠在一起，看起来像两张卡互相撞了一下。
    // 横向位移在 90% 前完成，最后 10% 只留纵向贴合；
    // 否则大卡片会在最后一帧横向“叭”地吸过去，尾段反而显眼。
    const xEnd = xHold ? 0.9 : 1
    const raw = progress <= xHold ? 0 : Math.min(1, (progress - xHold) / (xEnd - xHold))
    const xProgress = raw * raw * (3 - 2 * raw)
    const x = from.x + (to.x - from.x) * xProgress
    const y = from.y + (to.y - from.y) * progress + Math.sin(Math.PI * progress) * yBias
    const scale = scaleFrom + (scaleTo - scaleFrom) * progress
    return {
      offset,
      transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})`,
    }
  })
}

/**
 * 发送接力层：把输入框里的正文、图片和文件瓦片连续接到消息面板里的同一条消息。
 *
 * 文字和气泡放在同一个固定层里，气泡只是文字外围逐渐显形的一层皮肤；文字从第一帧
 * 到最后一帧保持同一套排版，不靠改 width/line-height 去“变出”目标换行。
 * 文件不是“源瓦片淡出 + 目标卡淡入”，而是同一张目标卡被 clip-path 裁成瓦片大小，
 * 飞到目标后再展开；首帧和输入框里的文件瓦片逐像素对齐，末帧和真实卡片重合。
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
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setFlightStarted(false); doneRef.current(); return }

    // 输入框会在同一个 React commit 里清空。先在接力层放一份逐像素同位的静态副本，
    // 让“点击 → 目标消息出现”的这几十毫秒里，文字和附件不会先消失再冒出来。
    // 目标测量完成后，真正的飞行副本会盖在同一位置，再撤掉这份预览。
    if (source.text) {
      const preview = document.createElement('div')
      preview.className = 'send-flight-preview send-flight-source-text'
      preview.textContent = source.text.text
      preview.setAttribute('aria-hidden', 'true')
      preview.style.left = `${source.text.rect.left}px`
      preview.style.top = `${source.text.rect.top}px`
      preview.style.width = `${source.text.rect.width}px`
      preview.style.height = `${source.text.rect.height}px`
      preview.style.font = source.text.font
      preview.style.letterSpacing = source.text.letterSpacing
      preview.style.lineHeight = source.text.lineHeight
      preview.style.color = source.text.color
      host.append(preview)
    }
    for (const item of source.items) {
      const preview = document.createElement('div')
      preview.className = 'send-flight-preview send-flight-source-tile'
      preview.style.left = `${item.rect.left}px`
      preview.style.top = `${item.rect.top}px`
      preview.style.width = `${item.rect.width}px`
      preview.style.height = `${item.rect.height}px`
      // captureSendFlightSource 已经给每个瓦片拍过一张快照；这里直接复用它。
      // 再 clone 一次只会把同一棵图标 SVG 深拷贝两遍，正好压在点击那一帧上。
      if (item.tile) preview.append(item.tile)
      host.append(preview)
    }
    // 预览已经按源位置摆好，首页气泡从这一帧起才可以退场：同一个位置、
    // 同一行字，接力层接住之后旧的输入气泡再收光，中间不会空一拍。
    setFlightStarted(true)

    let cancelled = false
    let fallback = 0
    let finished = false
    let doneScheduled = false
    let buildAttempt = 0
    const animations: Animation[] = []

    const findTarget = () => Array.from(document.querySelectorAll<HTMLElement>('.chat-message.user[data-request-id]'))
      .find(element => element.dataset.requestId === targetId) ?? null
    /**
     * 首条消息会从“新建会话”的临时消息树切到真实会话树，同一个 requestId 的节点会被 React 换掉。
     * 不能拿切换前抓到的节点做几何测量：那个节点已脱离文档，getBoundingClientRect() 全是 0，
     * 气泡就会朝左上角飞。每次测量前都重新找当前文档里的节点，并确认它已经真正参与布局。
     */
    const usableTarget = (target: HTMLElement | null) => {
      if (!target?.isConnected || !target.closest('.chat-wrap')) return false
      if (target.getBoundingClientRect().height < 1) return false
      if (source.text) {
        const bubble = target.querySelector<HTMLElement>('.bubble')
        if (!bubble || bubble.getBoundingClientRect().width < 1) return false
      }
      return true
    }

    const finish = () => {
      if (finished || cancelled) return
      finished = true
      setFlightStarted(false)
      window.clearTimeout(fallback)
      // 目标消息在接力期间被 visibility:hidden 压住。先在同一个任务里把当前节点显形，
      // 再撤掉副本；这样不会出现“副本没了、目标还没显形”的空白帧。
      const targetRow = findTarget()
      if (targetRow) {
        targetRow.style.animation = 'none'
        targetRow.classList.remove('is-send-flight')
      }
      host.replaceChildren()
      // 交接帧只做两件事：让目标显形、撤掉副本。宿主的状态清理会重渲染整段会话，
      // 放在下一帧再做，避免它和“最后一帧落位”挤在同一个任务里抢主线程。
      if (!doneScheduled) {
        doneScheduled = true
        requestAnimationFrame(() => { if (!cancelled) doneRef.current() })
      }
    }
    const run = (element: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions = {}) => {
      // 先暂停在源位置。接力层挂载、父层隐藏输入框、浏览器完成第一次绘制之后，
      // 再统一 play；否则第一次上屏时 WAAPI 已经跑过一截，看起来就是凭空跳了一段。
      const animation = element.animate(frames, { duration, easing: EASE_S, fill: 'both', ...options })
      animation.pause()
      animations.push(animation)
      return animation
    }
    const whenAllDone = () => {
      if (!animations.length) { finish(); return }
      void Promise.all(animations.map(animation => animation.finished.catch(() => {}))).then(() => {
        if (!cancelled) finish()
      })
    }

    const build = () => {
      if (cancelled) return
      const target = findTarget()
      if (!target || !usableTarget(target)) {
        if (++buildAttempt > 8) finish()
        else requestAnimationFrame(build)
        return
      }
      const bubble = target.querySelector<HTMLElement>('.bubble')
      const images = Array.from(target.querySelectorAll<HTMLElement>('.chat-user-image-grid .chat-image-card'))
      const files = Array.from(target.querySelectorAll<HTMLElement>('.chat-user-file-list .chat-attachment-card'))
      const sourceImages = source.items.filter(item => item.kind === 'image')
      const sourceFiles = source.items.filter(item => item.kind === 'file')
      // 先把所有目标几何一次读完，再开始往接力层里写节点。
      // 旧实现每 append 一个 wrapper 就读下一张卡的 rect，fixed 层一插节点就作废布局，
      // 文件越多，build 里被迫同步重排的次数越多。
      const bubbleRect = bubble ? rectOf(bubble) : null
      const imageRects = images.map(rectOf)
      const fileRects = files.map(rectOf)
      const fragment = document.createDocumentFragment()
      const xHold = source.items.length > 1 ? 0.5 : 0
      // 多附件先沿纵向微微拉开：输入区是横排，消息里是竖列；
      // 两张卡如果一边向右收拢、一边才慢慢拉开，会在中途叠成一团。
      // 这里给每张卡一个正弦形的纵向偏置，中点最大、首尾归零，只影响飞行路径。
      const biasFor = (id: string) => {
        const count = source.items.length
        if (count < 2) return 0
        const index = source.items.findIndex(item => item.id === id)
        if (index < 0) return 0
        const rank = count === 2 ? (index === 0 ? 1 : 0) : 1 - index / (count - 1)
        // 只向上扇开：下面的附件保持原路径，才不会在飞行中压到正文气泡上。
        return -rank * 36
      }
      // 正文、图片和文件是同一组消息内容：全部同帧起跳。
      // 任何错峰都会在首段把文件和气泡拉成两条互不相干的轨迹，看起来就是“文字脱节”。
      const bubbleDelay = 0
      if (source.text && bubble && bubbleRect) {
        const targetRect = bubbleRect
        const bubbleStyle = getComputedStyle(bubble)
        const paddingLeft = cssPx(bubbleStyle.paddingLeft)
        const paddingRight = cssPx(bubbleStyle.paddingRight)
        const paddingTop = cssPx(bubbleStyle.paddingTop)
        const paddingBottom = cssPx(bubbleStyle.paddingBottom)
        const targetTextWidth = Math.max(0, targetRect.width - paddingLeft - paddingRight)
        const targetLineHeight = Math.max(1, cssPx(bubbleStyle.lineHeight))
        const sourceLineHeight = Math.max(1, cssPx(source.text.lineHeight))
        const sourceLines = Math.max(1, Math.round(source.text.rect.height / sourceLineHeight))
        const targetTextHeight = Math.max(0, targetRect.height - paddingTop - paddingBottom)
        const targetLines = Math.max(1, Math.round(targetTextHeight / targetLineHeight))

        // 用 canvas 量文字自然宽度。以前这里往 body 里插一个隐藏 span 再读 rect，
        // 每发送一次就强制同步一次整页布局；canvas 不碰 DOM，也不会在起跑前插一次重排。
        const measureCanvas = document.createElement('canvas')
        const measure = measureCanvas.getContext('2d')
        let naturalWidth = 0
        if (measure) {
          measure.font = source.text.font
          ;(measure as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = source.text.letterSpacing
          naturalWidth = measure.measureText(source.text.text).width
        }
        const canMorph = sourceLines === 1 && targetLines === 1 && naturalWidth <= targetTextWidth + 1

        if (canMorph) {
          const wrapper = makeWrapper(targetRect.width, targetRect.height)
          wrapper.classList.add('send-flight-bubble-wrap')
          wrapper.style.overflow = 'visible'
          fragment.append(wrapper)

          const bubbleSkin = cloneElement(bubble)
          bubbleSkin.replaceChildren()
          bubbleSkin.style.position = 'absolute'
          bubbleSkin.style.left = '0'
          bubbleSkin.style.top = '0'
          bubbleSkin.style.width = `${targetRect.width}px`
          bubbleSkin.style.height = `${targetRect.height}px`
          bubbleSkin.style.maxWidth = 'none'
          bubbleSkin.style.margin = '0'
          bubbleSkin.style.padding = '0'
          bubbleSkin.style.boxSizing = 'border-box'
          bubbleSkin.style.transformOrigin = 'top left'
          bubbleSkin.style.pointerEvents = 'none'
          bubbleSkin.style.zIndex = '0'
          // .bubble 的底色/圆角写在 .chat-message.user 作用域里，搬到 fixed 接力层后选择器不再命中；
          // 必须把最终皮肤显式带过来，否则文字会在空中裸飞。
          bubbleSkin.style.background = bubbleStyle.background
          bubbleSkin.style.backgroundColor = bubbleStyle.backgroundColor
          bubbleSkin.style.border = bubbleStyle.border
          bubbleSkin.style.borderRadius = bubbleStyle.borderRadius
          bubbleSkin.style.boxShadow = bubbleStyle.boxShadow
          bubbleSkin.style.color = bubbleStyle.color
          // 输入框里的气泡背景在发送瞬间就由这个副本接住；如果先让文字裸飞、再淡入气泡，
          // 人眼会把“文字先出去、壳后出现”读成脱节。宽度接近时直接整颗气泡起飞。
          bubbleSkin.style.opacity = '1'
          wrapper.append(bubbleSkin)

          const node = makeTextNode(source.text.text, {
            width: targetTextWidth,
            font: source.text.font,
            letterSpacing: source.text.letterSpacing,
            lineHeight: `${targetLineHeight}px`,
            color: bubbleStyle.color,
          })
          node.style.position = 'absolute'
          node.style.left = `${paddingLeft}px`
          node.style.top = `${paddingTop}px`
          node.style.zIndex = '1'
          wrapper.append(node)

          // 把文字行盒的中心对齐输入框里的原始基线；目标行高多出的 3px 不会在起跳时把字顶起来。
          const alignedTextTop = source.text.rect.top + (source.text.rect.height - targetLineHeight) / 2
          const from = { x: source.text.rect.left - paddingLeft, y: alignedTextTop - paddingTop }
          const to = { x: targetRect.left, y: targetRect.top }
          run(wrapper, spatialFrames({ from, to }, xHold), { easing: 'linear', delay: bubbleDelay })

          // 文字和气泡从第一帧就是同一个整体，只有位移，没有皮肤淡入。
        } else {
          // 多行正文在输入框和目标气泡里的断行不同，硬 morph 会中途 reflow；
          // 退化成“同一个目标气泡从输入框位置起飞”，至少保留消息主体的连续性。
          const wrapper = makeWrapper(targetRect.width, targetRect.height)
          wrapper.classList.add('send-flight-bubble-wrap', 'send-flight-static-text')
          wrapper.style.overflow = 'visible'
          fragment.append(wrapper)
          const clone = cloneElement(bubble)
          clone.style.width = '100%'
          clone.style.height = '100%'
          clone.style.maxWidth = 'none'
          clone.style.margin = '0'
          clone.style.pointerEvents = 'none'
          wrapper.append(clone)
          const from = { x: source.text.rect.left - paddingLeft, y: source.text.rect.top - paddingTop }
          const to = { x: targetRect.left, y: targetRect.top }
          run(wrapper, spatialFrames({ from, to }, xHold), { easing: 'linear', delay: bubbleDelay })
        }
      }

      sourceImages.forEach((item, index) => {
        const targetRect = imageRects[index]
        if (!targetRect) return
        const wrapper = makeWrapper(targetRect.width, targetRect.height)
        const clone = cloneElement(images[index])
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
        fragment.append(wrapper)
        // 从输入瓦片左上角起跳，目标是一张 120 方形预览；只做 translate + scale，不改目标尺寸。
        run(wrapper, spatialFrames({
          from: { x: item.rect.left, y: item.rect.top },
          to: { x: targetRect.left, y: targetRect.top },
          scaleFrom: item.rect.width / targetRect.width,
        }, xHold, biasFor(item.id)), { easing: 'linear' })
      })

      sourceFiles.forEach((item, index) => {
        const cardRect = fileRects[index]
        if (!cardRect || !files[index]) return
        const tileRect = item.rect
        const radius = 12
        const delay = 0

        // 文件卡保持目标尺寸，只做 transform + clip-path：
        // 从 56×56 的圆角窗口开始，横向展开后再补足高度，末段留 10% 只做贴合。
        // clip-path 的半径留在卡片坐标系里，最后落位时圆角仍是 12px。
        const wrapper = makeWrapper(cardRect.width, cardRect.height)
        wrapper.classList.add('send-flight-file-card')
        wrapper.style.willChange = 'transform, clip-path'
        wrapper.style.contain = 'paint'
        wrapper.style.isolation = 'isolate'

        const startClip = `inset(0 ${Math.max(0, cardRect.width - 56)}px ${Math.max(0, cardRect.height - 56)}px 0 round ${radius}px)`
        const midClip = `inset(0 ${Math.max(0, cardRect.width - 112)}px ${Math.max(0, cardRect.height - 56)}px 0 round ${radius}px)`
        const endClip = `inset(0 0 0 0 round ${radius}px)`
        wrapper.style.clipPath = startClip

        const clone = cloneElement(files[index])
        clone.style.width = '100%'
        clone.style.height = '100%'
        clone.style.boxShadow = 'none'
        // 飞行期间由窗口边框负责轮廓，避免和卡片自己的边框叠成 2px。
        clone.style.borderColor = 'transparent'
        clone.style.pointerEvents = 'none'
        const name = clone.querySelector<HTMLElement>('.chat-attachment-name')
        if (name) {
          name.style.opacity = '0'
          // 等卡片展开到足够宽再让完整文件名出现；提前淡入会露出半截省略号。
          const nameFade = name.animate([
            { opacity: 0, offset: 0 },
            { opacity: 0, offset: 0.86 },
            { opacity: 1, offset: 0.97 },
            { opacity: 1, offset: 1 },
          ], { duration, delay, easing: 'linear', fill: 'both' })
          nameFade.pause()
          animations.push(nameFade)
        }
        const type = clone.querySelector<HTMLElement>('.chat-attachment-type')
        if (type) {
          type.style.opacity = '0'
          const typeFade = type.animate([
            { opacity: 0, offset: 0 },
            { opacity: 0, offset: 0.46 },
            { opacity: 1, offset: 0.64 },
            { opacity: 1, offset: 1 },
          ], { duration, delay, easing: 'linear', fill: 'both' })
          typeFade.pause()
          animations.push(typeFade)
        }
        // clip-path 会把卡片自己的边框切掉。补一个跟着裁切窗一起长大的边框层：
        // 起点是 56×56 的完整圆角瓦片，展开时四边始终闭合，落位后与目标卡边框重合。
        // 只让这个空边框改 width/height，卡片内容仍然只走 transform + clip-path。
        const edge = document.createElement('div')
        edge.className = 'send-flight-file-edge'
        edge.style.position = 'absolute'
        edge.style.left = '0'
        edge.style.top = '0'
        edge.style.boxSizing = 'border-box'
        edge.style.width = '56px'
        edge.style.height = '56px'
        edge.style.border = '1px solid var(--line)'
        edge.style.borderRadius = '12px'
        edge.style.pointerEvents = 'none'
        edge.style.contain = 'layout paint style'
        edge.style.zIndex = '2'
        wrapper.append(clone)
        wrapper.append(edge)

        const edgeFrame = edge.animate([
          { width: '56px', height: '56px', offset: 0 },
          { width: '56px', height: '56px', offset: 0.28 },
          { width: '112px', height: '56px', offset: 0.56 },
          { width: `${cardRect.width}px`, height: `${cardRect.height}px`, offset: 0.9 },
          { width: `${cardRect.width}px`, height: `${cardRect.height}px`, offset: 1 },
        ], { duration, delay, easing: 'linear', fill: 'both' })
        edgeFrame.pause()
        animations.push(edgeFrame)

        fragment.append(wrapper)

        run(wrapper, spatialFrames({
          from: { x: tileRect.left, y: tileRect.top },
          to: { x: cardRect.left, y: cardRect.top },
        }, xHold, biasFor(item.id)), { easing: 'linear', delay })

        const reveal = wrapper.animate([
          { clipPath: startClip, offset: 0 },
          { clipPath: startClip, offset: 0.28 },
          { clipPath: midClip, offset: 0.56 },
          { clipPath: endClip, offset: 0.9 },
          { clipPath: endClip, offset: 1 },
        ], { duration, delay, easing: 'linear', fill: 'both' })
        reveal.pause()
        animations.push(reveal)
      })

      // 真正的飞行副本已经按源位置盖住了预览；在起播前撤掉预览，避免两层同时合成。
      host.querySelectorAll('.send-flight-preview').forEach(node => node.remove())
      host.append(fragment)
      whenAllDone()
      // 预览从点击那一帧就停在源位置，真实副本接上时不需要再等一帧确认首帧绘制；
      // 直接起播，少掉一段 16–32ms 的“发出去但没动”的停顿。
      for (const animation of animations) animation.play()
    }

    let attempt = 0
    const wait = () => {
      if (cancelled) return
      const target = findTarget()
      if (target && usableTarget(target)) {
        const images = Array.from(target.querySelectorAll<HTMLImageElement>('.chat-user-image-grid img'))
        void Promise.all(images.map(waitForImage)).then(() => {
          if (cancelled) return
          // 目标消息插入后，贴底跟随会分几百毫秒把列表滑到底；先把最终位置一次摆好，
          // 否则接力量的还是半路上的目标，飞行途中目标会自己跑掉。
          const scroller = target.closest<HTMLElement>('.chat-wrap')
          if (scroller) {
            // 列表的滚动可能是 smooth；如果在这里直接赋 scrollTop，浏览器会继续滑 200–300ms，
            // 飞行目标的 getBoundingClientRect 在这段时间里一直变，文件就会飞到半路的位置。
            const previousBehavior = scroller.style.scrollBehavior
            scroller.style.scrollBehavior = 'auto'
            scroller.scrollTop = scroller.scrollHeight
            scroller.style.scrollBehavior = previousBehavior
          }
          // 滚动落定后直接量、直接起跑；输入区已在点击那一帧落成空态，不需要再等布局帧。
          build()
        })
        return
      }
      if (++attempt > 8) { setFlightStarted(false); doneRef.current(); return }
      requestAnimationFrame(wait)
    }
    requestAnimationFrame(wait)
    fallback = window.setTimeout(finish, duration + 120)

    return () => {
      cancelled = true
      setFlightStarted(false)
      window.clearTimeout(fallback)
      for (const animation of animations) animation.cancel()
      host.replaceChildren()
    }
  }, [source, targetId, duration])

  if (typeof document === 'undefined') return null
  return createPortal(<div ref={layerRef} className="send-flight-layer" aria-hidden="true" />, document.body)
}
