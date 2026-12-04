import { agentSessionSchema, type AgentSession } from '@xunjie/contracts/agent-sessions'

/**
 * 工作区会话的短期线索：刷新或从主页返回时先用上次的 sessionId 读对话缓存，
 * 再用 /agent-sessions/workspace 校准。只存 sessionStorage，关闭标签页即失效。
 */
const PREFIX = 'xj.workspace-agent-session.v1.'
const TTL = 30 * 60 * 1000

const key = (scope: string, activityId: string) => PREFIX + scope + ':' + activityId

export function readWorkspaceSessionHint(scope: string, activityId: string): AgentSession | undefined {
  try {
    const raw = sessionStorage.getItem(key(scope, activityId))
    if (!raw) return
    const saved = JSON.parse(raw) as { savedAt?: unknown; value?: unknown }
    if (typeof saved.savedAt !== 'number' || !Number.isFinite(saved.savedAt)
      || Date.now() - saved.savedAt > TTL) {
      sessionStorage.removeItem(key(scope, activityId))
      return
    }
    const parsed = agentSessionSchema.safeParse(saved.value)
    if (!parsed.success || parsed.data.scenario !== 'workspace-assistant'
      || parsed.data.workspace?.activityId !== activityId) {
      sessionStorage.removeItem(key(scope, activityId))
      return
    }
    return parsed.data
  } catch { return }
}

export function rememberWorkspaceSession(scope: string, activityId: string, session: AgentSession) {
  if (session.scenario !== 'workspace-assistant' || session.workspace?.activityId !== activityId) return
  try {
    sessionStorage.setItem(key(scope, activityId), JSON.stringify({ savedAt: Date.now(), value: session }))
  } catch { /* 容量不足或隐私模式：仍可按当前网络结果继续。 */ }
}
