import { z } from 'zod'
import { assistantChannelHomeSchema, assistantChannelLoginSchema, assistantChannelBindingSchema,
  type AssistantChannelBinding, type AssistantChannelHome, type AssistantChannelKind, type AssistantChannelLogin } from '@xunjie/contracts/assistant-channels'
import { scheduledTaskCreateResultSchema, scheduledTaskHomeSchema, scheduledTaskRunSchema,
  scheduledTaskViewSchema, type ScheduledTaskCreate, type ScheduledTaskCreateResult, type ScheduledTaskDraft,
  type ScheduledTaskHome, type ScheduledTaskRun, type ScheduledTaskView } from '@xunjie/contracts/scheduled-tasks'
import type { SessionSubject } from './agent-sessions'

export interface ScheduledTaskDetail { task: ScheduledTaskView; runs: ScheduledTaskRun[] }

function parseResponse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new Error('服务返回了无法识别的内容，请刷新后再试。')
  return parsed.data
}

const fail = (code: string, status: number) => Object.assign(new Error(({
  forbidden: '当前空间的访问资格已失效。', missing: '没有找到这条记录，可能已被删除。',
  conflict: '已有一条相同任务，或原记录发生了变化，请刷新后再试。', invalid: '填写的内容不完整或格式不对。',
  maintenance: '应用正在恢复数据，暂时不能修改。', unavailable: '服务暂时不可用，请稍后重试。',
} as Record<string, string>)[code] ?? '操作结果尚未确认，请重试。'), { code, status })

/** 学生通道只走个人空间。教师主页通道带 x-xj-teacher-agent。教师界面不调用任务方法。 */
export class ChannelsTasksClient {
  constructor(readonly subject: SessionSubject) {}
  private headers() {
    const { identity, spaceKey, namespace, teacherHome } = this.subject
    return { 'content-type': 'application/json', 'x-xj-space': spaceKey, 'x-xj-namespace': namespace,
      ...(teacherHome ? { 'x-xj-teacher-agent': '1' } : {}),
      'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.') }
  }
  private async request(scope: 'channels' | 'scheduled-tasks', route: string, body?: unknown): Promise<unknown> {
    const response = await fetch('/api/learning/' + scope + (route ? '/' + route : ''), {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: this.headers(), ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60000),
    })
    const value = await response.json().catch(() => ({}))
    if (!response.ok) {
      const code = z.object({ error: z.string() }).safeParse(value)
      throw fail(code.success ? code.data.error : 'unavailable', response.status)
    }
    return value
  }
  async channels(): Promise<AssistantChannelHome> {
    return parseResponse(assistantChannelHomeSchema, await this.request('channels', ''))
  }
  async startLogin(kind: AssistantChannelKind, rebind: 'continue' | 'archive' | 'delete' | null): Promise<AssistantChannelLogin> {
    return parseResponse(assistantChannelLoginSchema, await this.request('channels', 'login',
      { requestId: crypto.randomUUID(), kind, rebind }))
  }
  async login(loginId: string): Promise<AssistantChannelLogin> {
    return parseResponse(assistantChannelLoginSchema, await this.request('channels', 'login/' + loginId))
  }
  async cancelLogin(loginId: string): Promise<void> {
    await this.request('channels', `login/${loginId}/cancel`, {})
  }
  async unbind(kind: AssistantChannelKind): Promise<AssistantChannelBinding> {
    return parseResponse(assistantChannelBindingSchema, await this.request('channels', 'unbind', { requestId: crypto.randomUUID(), kind }))
  }
  async tasks(): Promise<ScheduledTaskHome> {
    return parseResponse(scheduledTaskHomeSchema, await this.request('scheduled-tasks', ''))
  }
  async task(taskId: string): Promise<ScheduledTaskDetail> {
    return parseResponse(z.object({ task: scheduledTaskViewSchema, runs: z.array(scheduledTaskRunSchema) }),
      await this.request('scheduled-tasks', taskId))
  }
  async createTask(draft: ScheduledTaskDraft): Promise<ScheduledTaskCreateResult> {
    const input: ScheduledTaskCreate = { requestId: crypto.randomUUID(), taskId: null, draft, source: 'page' }
    return parseResponse(scheduledTaskCreateResultSchema, await this.request('scheduled-tasks', '', input))
  }
  async updateTask(taskId: string, draft: ScheduledTaskDraft): Promise<ScheduledTaskView> {
    return parseResponse(scheduledTaskViewSchema, await this.request('scheduled-tasks', taskId + '/update',
      { requestId: crypto.randomUUID(), taskId, draft }))
  }
  async setTaskPaused(taskId: string, paused: boolean): Promise<ScheduledTaskView> {
    return parseResponse(scheduledTaskViewSchema, await this.request('scheduled-tasks', `${taskId}/${paused ? 'pause' : 'resume'}`, {}))
  }
  async removeTask(taskId: string): Promise<void> {
    await this.request('scheduled-tasks', taskId + '/remove', {})
  }
  async runTask(taskId: string): Promise<ScheduledTaskRun> {
    return parseResponse(scheduledTaskRunSchema, await this.request('scheduled-tasks', taskId + '/run', {}))
  }
}
