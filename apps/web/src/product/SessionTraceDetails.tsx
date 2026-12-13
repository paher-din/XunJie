import { useEffect, useState, type ReactNode } from 'react'
import type { AgentConversation } from '@xunjie/contracts/agent-service'
import { AgentCommentary, AgentSkillRead, AgentThinking, AgentTrace } from '@xunjie/ui/chat'
import { AgentQuestionRecord } from './SessionQuestion'
import { TeachingToolRecords } from './TeachingToolRecords'
import { orderedAgentTrace } from './trace-order'
import { toolDetail, toolFailed, toolResultData } from './workspace-conversation'

export default function SessionTraceDetails({ active, progress, runId, run, inputId, assistants, thinking, commentary, tools, questionsByTool, renderTool }: {
  progress?: AgentConversation['componentProgress']
  active: boolean; runId: string; thinking: NonNullable<AgentConversation['thinking']>; tools: AgentConversation['tools']
  commentary: NonNullable<AgentConversation['commentary']>
  run?: AgentConversation['turns'][number]; inputId?: string; assistants: AgentConversation['messages']
  questionsByTool: ReadonlyMap<string, AgentConversation['questions'][number]>
  renderTool?: (tool: AgentConversation['tools'][number]) => ReactNode
}) {
  const ordered = orderedAgentTrace(thinking, commentary, tools)
  const hasLaterAnswer = (entry: { item: { createdAt?: string; sequence?: number } }) => assistants.some(message =>
    (!inputId || !message.inputId || message.inputId === inputId)
    && (entry.item.sequence !== undefined && message.sequence !== undefined
      ? message.sequence > entry.item.sequence
      : !entry.item.createdAt || message.createdAt >= entry.item.createdAt))
  // A thought is live only while it is the last process row and no answer has landed.
  // The previous row must close the moment the next thinking/tool/commentary appears.
  const isThinkingActive = (index: number) => {
    const entry = ordered[index]
    return !!active && !progress?.receiving && ordered.length === index + 1 && entry?.kind === 'thinking'
      && entry.item.active && !hasLaterAnswer(entry)
  }
  /* 「已执行」口径：本轮开始 → 结束；还没结束时每秒走一格，行宽按秒位补零不跳 */
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setTick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  const startedAt = run ? Date.parse(run.createdAt) : NaN
  const endedAt = run?.completedAt ? Date.parse(run.completedAt) : null
  const durationMs = Number.isFinite(startedAt) ? Math.max(0, (endedAt ?? tick) - startedAt) : undefined
  /* 「思考」口径：数据层的 completedAt（同一 Step 的工具派发 / 回答落地 / 回合结束）优先；
     旧会话没有这个字段时退回下一条记录出现的时间；仍在思考时每秒走一格 */
  const answeredAt = assistants
    .filter(message => !inputId || !message.inputId || message.inputId === inputId)
    .map(message => Date.parse(message.createdAt)).filter(Number.isFinite).sort((left, right) => left - right)
  const thinkingDuration = (index: number) => {
    const entry = ordered[index]
    if (entry.kind !== 'thinking') return undefined
    const start = Date.parse(entry.item.createdAt)
    if (!Number.isFinite(start)) return undefined
    const settled = entry.item.completedAt ? Date.parse(entry.item.completedAt) : NaN
    if (Number.isFinite(settled)) return Math.max(0, settled - start)
    const next = ordered[index + 1] ? Date.parse(ordered[index + 1].item.createdAt ?? '') : NaN
    const end = isThinkingActive(index) && !endedAt ? tick
      : Number.isFinite(next) ? next
        : answeredAt.find(at => at >= start) ?? endedAt ?? tick
    return Math.max(0, end - start)
  }
  /* 进行中这一行要说清当下在干什么：工具在跑就是「正在执行」，只有思考在走就是「正在思考」。 */
  const phase = tools.some(tool => tool.state !== 'closed') ? 'executing' as const
    : ordered.some((entry, index) => entry.kind === 'thinking' && isThinkingActive(index)) ? 'thinking' as const : 'executing' as const
  const idle = progress ? Math.floor((tick - Date.parse(progress.updatedAt)) / 1000) : 0
  const retry = { network: '连接中断，正在重试', arguments: '正在修正工具参数', context: '正在恢复上下文', other: '正在重试' }
  const activity = idle >= 30 ? `等待模型更新 · ${idle} 秒`
    : progress?.receiving ? `${progress.receiving.stage === 'build' ? '制作组件' : '设计活动'} · 已接收 ${progress.receiving.characters} 字符`
    : progress?.retry ? retry[progress.retry] : tools.some(tool => tool.state === 'started' && tool.name === 'build_course_component')
      ? '正在检查组件' : undefined
  return <AgentTrace grouped active={active} activeLabel={activity} phase={phase} durationMs={durationMs} flowKey={run?.createdAt} label="思考与执行" aria-label="思考与执行记录" data-turn-id={runId}>
    {ordered.map((entry, index) => {
      if (entry.kind === 'thinking') return <AgentThinking key={entry.item.messageId} text={entry.item.text} active={isThinkingActive(index)} durationMs={thinkingDuration(index)} />
      if (entry.kind === 'commentary') return <AgentCommentary key={entry.item.messageId} text={entry.item.text} />
      const tool = entry.item, question = questionsByTool.get(tool.toolCallId)
      return <div key={tool.toolCallId}>{question ? <AgentQuestionRecord question={question} />
        : tool.skill?.path === 'SKILL.md' ? <AgentSkillRead document={tool.skill} />
          : (renderTool?.(tool) ?? <TeachingToolRecords embedded records={[{
            commandId: tool.toolCallId, runId: tool.turnId, name: tool.name,
            state: tool.state === 'closed' ? 'settled' : tool.state === 'pending' ? 'prepared' : 'dispatching',
            outcome: tool.state === 'closed' ? toolFailed(tool) ? 'failed' : 'completed' : null,
            feedback: toolDetail(tool), result: toolResultData(tool), arguments: tool.arguments ?? {}, basis: {}, source: null,
          }]} />)}</div>
    })}
  </AgentTrace>
}
