type DesktopWorkBridge = { xunjieDesktop?: { setPageBusy?: (busy: boolean) => void } }
const work = new Set<AbortController>()

function drain() {
  for (const controller of work) controller.abort()
}

export function trackDesktopWork(controller: AbortController) {
  const bridge = (globalThis as DesktopWorkBridge).xunjieDesktop
  if (!bridge?.setPageBusy) return () => {}
  if (!work.size) {
    window.addEventListener('xunjie:desktop-drain', drain)
    bridge.setPageBusy(true)
  }
  work.add(controller)
  return () => {
    work.delete(controller)
    if (work.size) return
    window.removeEventListener('xunjie:desktop-drain', drain)
    bridge.setPageBusy?.(false)
  }
}
