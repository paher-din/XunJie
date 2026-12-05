/**
 * 桌面壳在首启时把学校里填写的地址放在一次性草稿里，切换到正式入口后由这里取回。
 * 浏览器里没有这个桥，函数保持空操作，页面行为不变。
 */
type StartupStage = 'school-address-editable' | 'connect-submittable'

type FirstRunBridge = {
  takeFirstRunDraft?: () => string | undefined
  markStartupStage?: (stage: StartupStage) => void
}

function bridge(): FirstRunBridge | undefined {
  return (globalThis as { xunjieDesktop?: FirstRunBridge }).xunjieDesktop
}

/** 取走桌面壳留下的学校地址草稿；同一次加载只交出去一次。 */
export function takeFirstRunDraft(): string | undefined {
  const desktop = bridge()
  if (!desktop?.takeFirstRunDraft) return undefined
  try {
    const draft = desktop.takeFirstRunDraft()
    return typeof draft === 'string' && draft.trim() ? draft.trim() : undefined
  } catch { return undefined }
}

/** 首启阶段打点：地址可编辑、连接可提交各报一次。 */
export function markStartupStage(stage: StartupStage): void {
  try { bridge()?.markStartupStage?.(stage) } catch { /* 浏览器与旧壳都没有这个能力 */ }
}
