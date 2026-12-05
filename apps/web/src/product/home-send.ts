import type { SendFlightSource } from '@xunjie/ui/chat'

/**
 * 首页悬浮气泡 → 对话页首条消息的跨页接力。
 *
 * 首页发送时路由立刻切走，两棵页面树不会同时在场；能连续下来的只有那行字。
 * 发送前在 .ask 里按真实位置、字体拍一张正文快照，随导航带到 ProductAgent；
 * 首条消息首次渲染就把 SendFlight 挂上，目标气泡从第一帧起由接力层接管，
 * 不会先在对话页闪一下再从首页飞过来。
 *
 * 只在当前文档内有效：刷新、失败重试与正常打开对话都不该重播这次入场，
 * 所以只存内存，并给 3s 的保鲜期；文字不一致（换了问题）也不认。
 */
type HomeSend = { text: string; source: SendFlightSource; at: number }

let staged: HomeSend | null = null
const FRESH_MS = 3000

export function stageHomeSend(text: string, source: SendFlightSource) {
  staged = { text, source, at: performance.now() }
}

export function takeHomeSend(text: string): SendFlightSource | null {
  const value = staged
  staged = null
  if (!value || value.text !== text) return null
  if (performance.now() - value.at > FRESH_MS) return null
  return value.source
}
