/**
 * 未保存任务设计的退出闸门。
 *
 * 编辑器和离开动作不在同一棵子树里：课程返回、切课、外壳导航都在更上层。
 * 用极小的注册表把「编辑器是否还有未保存内容」和「由编辑器弹出的确认」接起来；
 * 没有编辑器、没有未保存内容时一律直接放行，不改变原有导航行为。
 */
type DesignExitGuard = { readonly dirty: boolean }
type DesignExitHost = (proceed: () => void) => void

let guard: DesignExitGuard | null = null
let host: DesignExitHost | null = null

/** 编辑器挂载期间注册；返回值是清理函数。 */
export function registerDesignExitGuard(value: DesignExitGuard) {
  guard = value
  return () => { if (guard === value) guard = null }
}

/** 确认弹窗由编辑器渲染（可能藏在未激活的标签页里）；返回值是清理函数。 */
export function registerDesignExitHost(value: DesignExitHost) {
  host = value
  return () => { if (host === value) host = null }
}

/** 所有会离开编辑器或卸载课程的入口都先问这里。 */
export function requestDesignExit(proceed: () => void) {
  if (!guard?.dirty || !host) { proceed(); return }
  host(proceed)
}
