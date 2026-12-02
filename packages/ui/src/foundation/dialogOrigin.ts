/**
 * 居中弹窗的入场原点：量一次触发控件，把原点与初始位移写进 CSS 变量。
 * 只影响 transform-origin / transform，不改布局；没有可测量的触发点时保持居中。
 */

interface TriggerMemory {
  element: Element | null
  rect: DOMRect
  keyboard: boolean
  at: number
}

let memory: TriggerMemory | null = null
let tracking = false

function remember(element: Element, keyboard: boolean) {
  if (!(element instanceof HTMLElement) || element === document.body) return
  memory = { element, rect: element.getBoundingClientRect(), keyboard, at: performance.now() }
}

function startTracking() {
  if (tracking || typeof document === 'undefined') return
  tracking = true
  document.addEventListener('pointerdown', event => {
    const target = event.target instanceof Element
      ? event.target.closest('button, [role="menuitem"], [role="button"], a') ?? event.target
      : null
    if (target) remember(target, false)
  }, true)
  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    if (document.activeElement) remember(document.activeElement, true)
  }, true)
}

startTracking()

export function anchorDialogToTrigger(dialog: HTMLElement, trigger?: Element | null) {
  const recent = memory && performance.now() - memory.at < 2000 ? memory : null
  const remembered = recent?.element?.isConnected && !dialog.contains(recent.element) ? recent.element : null
  const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
    && !dialog.contains(document.activeElement) ? document.activeElement : null
  const explicit = trigger?.isConnected && !dialog.contains(trigger) ? trigger : null
  const target = explicit ?? remembered ?? active

  // 菜单项被点击后可能随菜单一起卸载：退回按下时记下的矩形，仍从原方向长出。
  const anchor = target ? target.getBoundingClientRect() : recent?.rect ?? null
  if (!anchor) return

  const box = dialog.getBoundingClientRect()
  if (!box.width || !box.height || (!anchor.width && !anchor.height)) return

  const clamp = (value: number) => Math.max(-24, Math.min(24, value))
  const dx = clamp(anchor.left + anchor.width / 2 - (box.left + box.width / 2))
  const dy = clamp(anchor.top + anchor.height / 2 - (box.top + box.height / 2))
  const length = Math.hypot(dx, dy)
  // 键盘打开时视觉位移减半，降低焦点跳转感；鼠标/触控保持 8px 的生长方向。
  const keyboard = target && recent?.element === target
    ? recent.keyboard
    : recent && !target ? recent.keyboard : target?.matches(':focus-visible') ?? false
  const shift = keyboard ? 4 : 8
  const unitX = length ? dx / length : 0
  const unitY = length ? dy / length : 0

  dialog.style.setProperty('--xj-dialog-origin-x', `${dx}px`)
  dialog.style.setProperty('--xj-dialog-origin-y', `${dy}px`)
  dialog.style.setProperty('--xj-dialog-shift-x', `${unitX * shift}px`)
  dialog.style.setProperty('--xj-dialog-shift-y', `${unitY * shift}px`)
  // 宽弹窗只保留位移，0.97 的缩放不会从按钮里炸开。
  // 用布局宽度而非 getBoundingClientRect：后者可能已带上入场首帧的缩放。
  dialog.style.setProperty('--xj-dialog-scale', (dialog.offsetWidth || box.width) > 560 ? '0.97' : '0.94')
}
