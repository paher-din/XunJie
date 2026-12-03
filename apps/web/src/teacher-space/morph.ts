/**
 * 卡片 ↔ 编辑器共用的面与标题交接。
 *
 * 不缩放真实内容：只用一个不透明纸面和一个标题幽灵沿同一条曲线走完，
 * 真实目标在最后 150ms 淡入。这样标题不会先被放大成 80px 再缩回去，
 * 也没有把整张卡片的内容一起拉扁。
 */
export type SurfaceHandoff = {
  frame: DOMRect
  title: DOMRect
  titleFont: number
  titleText: string
  /** 卡片标题可能折成两行；两行无法用一次等比缩放接到单行标题上，交给淡入。 */
  titleMultiline?: boolean
}

const EASE = 'cubic-bezier(0.3, 1, 0.35, 1)'
const DURATION = 350

/** 读一个面：外框 + 标题的屏幕矩形与字级。 */
export function readSurface(root: Element, title: Element | null): SurfaceHandoff | null {
  if (!title) return null
  const frame = root.getBoundingClientRect()
  if (!frame.width || !frame.height) return null
  const box = title.getBoundingClientRect()
  const computedFont = parseFloat(getComputedStyle(title).fontSize)
  // 编辑器可能正处在整块缩放的半途（用户开合连点），rect 是视觉尺寸；
  // 用 offsetHeight 还原出容器缩放，标题幽灵才会从当前看到的字号接上。
  const layoutHeight = (title as HTMLElement).offsetHeight || box.height
  const rawScale = layoutHeight ? box.height / layoutHeight : 1
  const scale = Math.abs(rawScale - 1) > 0.05 ? rawScale : 1
  const titleFont = computedFont * scale
  return {
    frame,
    title: box,
    titleFont,
    titleText: title.textContent ?? '',
    titleMultiline: box.height > computedFont * 2,
  }
}

function rectStyle(rect: DOMRect) {
  return `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`
}

export function runSurfaceMorph(from: SurfaceHandoff, to: SurfaceHandoff, target: HTMLElement) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return () => {}
  if (!from.frame.width || !from.frame.height || !to.frame.width || !to.frame.height) return () => {}

  const frame = document.createElement('div')
  frame.className = 't-morph-frame'
  frame.style.cssText = rectStyle(from.frame)
  const title = from.titleMultiline ? null : document.createElement('div')
  if (title) {
    title.className = 't-morph-title'
    title.textContent = from.titleText
    title.style.cssText = `${rectStyle(from.title)};font-size:${from.titleFont}px`
  }
  document.body.append(frame, ...(title ? [title] : []))

  const scaleX = to.frame.width / from.frame.width
  const scaleY = to.frame.height / from.frame.height
  const dx = to.frame.left - from.frame.left
  const dy = to.frame.top - from.frame.top
  const titleScale = to.titleFont / from.titleFont
  const titleDx = to.title.left - from.title.left
  const titleDy = to.title.top - from.title.top

  const frameMove = frame.animate([
    { transform: 'none' },
    { transform: `translate(${dx}px, ${dy}px) scale(${scaleX}, ${scaleY})` },
  ], { duration: DURATION, easing: EASE, fill: 'forwards' })
  // 目标面在最后 150ms 接管，幽灵同步退场；两层面都是不透明的，叠化不露底。
  const frameFade = frame.animate([
    { opacity: 1, offset: 0 },
    { opacity: 1, offset: 0.57 },
    { opacity: 0, offset: 1 },
  ], { duration: DURATION, easing: 'linear', fill: 'forwards' })
  const titleMove = title?.animate([
    { transform: 'none' },
    { transform: `translate(${titleDx}px, ${titleDy}px) scale(${titleScale})` },
  ], { duration: DURATION, easing: EASE, fill: 'forwards' })
  const titleFade = title?.animate([
    { opacity: 1, offset: 0 },
    { opacity: 1, offset: 0.57 },
    { opacity: 0, offset: 1 },
  ], { duration: DURATION, easing: 'linear', fill: 'forwards' })

  target.style.opacity = '0'
  const reveal = window.setTimeout(() => {
    target.style.transition = 'opacity 150ms cubic-bezier(0.3, 1, 0.35, 1)'
    target.style.opacity = '1'
  }, DURATION - 150)
  const finish = window.setTimeout(cleanup, DURATION + 20)

  function cleanup() {
    window.clearTimeout(reveal)
    window.clearTimeout(finish)
    frameMove.cancel()
    frameFade.cancel()
    titleMove?.cancel()
    titleFade?.cancel()
    frame.remove()
    title?.remove()
    target.style.transition = ''
    target.style.opacity = ''
  }
  return cleanup
}
