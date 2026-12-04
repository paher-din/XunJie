import { describe, expect, it } from 'vitest'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import type { AgentConversation } from '@xunjie/contracts/agent-service'
import { workspaceRoutingInput } from './workspace-routing-input'

const identity: LearningActivity['identity'] = {
  environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID(),
  kind: 'personal', name: '本地验收',
}
const target = { environmentId: identity.environmentId, serviceId: crypto.randomUUID(), version: 1 as const }
const activity: LearningActivity = { identity, target, activityId: crypto.randomUUID(), goal: '页框观察',
  question: '', references: [], status: 'open', createdAt: '2026-11-26T08:00:00Z' }
const session = { identity, sessionId: crypto.randomUUID(), workspace: { activityId: activity.activityId, target } }
const message = (text: string, role: 'user' | 'assistant' = 'user',
  state: AgentConversation['messages'][number]['state'] = 'settled'): AgentConversation['messages'][number] =>
  ({ text, role, state, messageId: crypto.randomUUID(), turnId: crypto.randomUUID(), createdAt: activity.createdAt })
const draft = { question: '刚才那格呢', references: [{ referenceId: crypto.randomUUID(), copyDigest: '0'.repeat(64),
  source: { kind: 'work' as const, objectId: crypto.randomUUID(), contentId: crypto.randomUUID() },
  range: { kind: 'text' as const, start: 0, end: 4 }, copy: '附件原文', sourceName: '采样表' }] }
const conversation = { sessionId: session.sessionId, messages: [message('旧问题'), message('我在核有效读数'),
  message('助手答复', 'assistant'), message('未提交完成的内容', 'user', 'failed')] }

describe('workspace routing inputs', () => {
  it('projects a source name and the last settled student message from the bound session', () => {
    const result = workspaceRoutingInput({ activity, draft, session, conversation })
    expect(result.routingContext).toBe('活动：页框观察。本次引用：采样表。上次学生说：我在核有效读数')
    expect(result.question).toBe(draft.question)
  })
  it('omits history from another activity, principal or conversation', () => {
    for (const other of [
      { ...session, workspace: { ...session.workspace, activityId: crypto.randomUUID() } },
      { ...session, identity: { ...identity, principalId: crypto.randomUUID() } },
      { ...session, sessionId: crypto.randomUUID() },
    ]) {
      expect(workspaceRoutingInput({ activity, draft, session: other, conversation }).routingContext)
        .toBe('活动：页框观察。本次引用：采样表')
    }
  })
  it('keeps self-contained inputs raw and handles missing workspace facts', () => {
    expect(workspaceRoutingInput({ activity, draft: { ...draft, question: '配置中 TTL 的值是多少秒' }, session, conversation }).routingContext).toBe('')
    expect(workspaceRoutingInput({ activity, draft: { ...draft, question: '磁头一开机停几号柱面呀 我表没抄全' }, session, conversation }).routingContext).toBe('')
    expect(workspaceRoutingInput({ activity: { ...activity, goal: '' }, draft: { ...draft, references: [] } }).routingContext).toBe('')
  })
  it('detects worksheet referential follow-ups missed previously', () => {
    for (const question of ['帮我瞅瞅我现在填的这块呗', '能不能帮我把这格补一下呀', '那剩下我要填的咋算来着']) {
      expect(workspaceRoutingInput({ activity, draft: { ...draft, question }, session, conversation }).routingContext)
        .toBe('活动：页框观察。本次引用：采样表。上次学生说：我在核有效读数')
    }
  })
})
