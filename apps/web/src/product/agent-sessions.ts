import { teacherReviewFeedbackHeader } from '@xunjie/contracts/teacher-agent'
import { replaceEqualDeep } from '@tanstack/react-query'
import { z } from 'zod'
import { studentEntryReads } from './student-entry-reads'
import { PersonalHistoryReader, type SessionProjection } from './personal-history'
import { agentSessionSchema, createAgentSessionSchema, startAgentSessionSchema, updateAgentSessionSchema, type AgentSession, type CreateAgentSession, type UpdateAgentSession } from '@xunjie/contracts/agent-sessions'
import { agentInputSchema, agentInputReceiptSchema, agentEventSchema, agentTurnSchema, agentQuestionReceiptSchema, type AgentInput } from '@xunjie/contracts/agent-runtime'
import { agentAcceptedRequestSchema, agentConversationSchema, applyAgentConversationDelta, type AgentConversation } from '@xunjie/contracts/agent-service'
import { learningTargetSchema, type LearningTarget, type SpaceIdentity } from '@xunjie/contracts/spaces'

export interface SessionSubject { identity: SpaceIdentity; spaceKey: string; namespace: string; teacherCourseId?: string
  /** The teacher's own cross-course conversations; never true together with `teacherCourseId`. */
  teacherHome?: boolean; componentSessionKey?: string; teacherTaskKey?: string }

/** One verified route visit can fetch its first projection while the reader module loads. */
export interface InitialSessionRead {
  preload(): void
  read(after: number): Promise<SessionProjection>
  history?: PersonalHistoryReader
}

/** One verified visit can start its first snapshot before the conversation UI mounts. */
export function createInitialSessionRead(client: AgentSessionsClient, sessionId: string, paged = false): InitialSessionRead {
  const history = paged ? new PersonalHistoryReader(client, sessionId) : undefined
  const load = (after: number) => history ? history.read(after) : client.conversation(sessionId, after)
  let pending: Promise<SessionProjection> | undefined
  let settledAt: number | undefined
  let consumed = false
  function preload() {
    if (pending || consumed) return
    pending = history ? history.read(0) : client.conversation(sessionId)
    void pending.then(() => { settledAt = Date.now() }, () => { pending = undefined })
  }
  function read(after: number) {
    consumed = true
    const first = pending
    pending = undefined
    if (after === 0 && first && (settledAt === undefined || Date.now() - settledAt < 1000)) return first
    return load(after)
  }
  return { preload, read, history }
}
const fail = (code: string, text: string) => Object.assign(new Error(text), { code })
const subject = (value: SpaceIdentity) => [value.kind, value.environmentId, value.spaceId, value.principalId].join('.')
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
/** Only an explicit rejection from the owner releases a durable mutation identity. */
export class AgentSessionRequestError extends Error {
  readonly rejected: boolean
  constructor(readonly code: string, readonly status: number, message: string) {
    super(message)
    this.rejected = [400, 401, 403, 404, 409, 410, 422].includes(status)
      && ['invalid', 'forbidden', 'missing', 'conflict', 'identity-conflict', 'incompatible'].includes(code)
  }
}
export class AgentSessionsClient {
  readonly scope: string
  constructor(readonly subject: SessionSubject) {
    this.scope = JSON.stringify([subject.namespace, subject.spaceKey, subject.identity.kind, subject.identity.environmentId,
      subject.identity.spaceId, subject.identity.principalId,
      ...(subject.teacherCourseId ? [subject.teacherCourseId] : []), ...(subject.componentSessionKey ? [subject.componentSessionKey] : []), ...(subject.teacherTaskKey ? [subject.teacherTaskKey] : []), ...(subject.teacherHome ? ['home'] : [])])
  }
  private endpoint(route: string) {
    return '/api/learning/agent-sessions' + (route && !route.startsWith('?') ? '/' + route : route)
  }
  private headers() {
    const { identity, spaceKey, namespace } = this.subject
    return { 'content-type': 'application/json', 'x-xj-agent-contract': '3', 'x-xj-space': spaceKey, 'x-xj-namespace': namespace,
      ...(this.teacher ? { 'x-xj-teacher-agent': '1' } : {}),
      'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.') }
  }
  private get teacher() { return !!this.subject.teacherCourseId || this.subject.teacherHome === true }
  private failure(value: unknown, status: number) {
    const failure = z.object({ error: z.string() }).safeParse(value)
    const code = failure.success ? failure.data.error : 'unavailable'
    const teacher = this.teacher
    return new AgentSessionRequestError(code, status, ({ incompatible: '对话服务版本不兼容，请更新后继续。',
      forbidden: this.subject.teacherCourseId ? '当前账号没有这门课程的教师 Agent 访问权限。'
        : this.subject.teacherHome ? '当前账号没有教师助手的访问权限，请重新登录教师账号。' : '当前会话的访问资格已失效，请恢复原账号。',
      conflict: '会话或输入已变化，请刷新后再操作。', missing: '原会话或请求暂时无法读取。',
      ...(this.subject.teacherCourseId ? { invalid: '本条消息的任务、字段或附件引用无效。请核对引用后重试。' } : {}),
      unavailable: teacher ? '教师 Agent 暂时不可用，请检查本机服务或学校登录。' : '对话服务暂时不可用，请稍后重试。' } as Record<string, string>)[code] ?? '操作结果尚未确认，原请求已保留，请重试。')
  }
  async request(route = '', body?: unknown): Promise<unknown> {
    const url = this.endpoint(route)
    const load = () => fetch(url, {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: this.headers(), ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60000),
    })
    const response = await (body === undefined && !this.teacher
      ? studentEntryReads.fetch(url.slice('/api/learning/'.length), this.subject, load) : load())
    const value = await response.json()
    if (!response.ok) {
      const error = this.failure(value, response.status)
      if (error.rejected && error.code === 'invalid' && (body as AgentInput | undefined)?.context?.teacherReviewFeedback) {
        if (response.status === 400 && response.headers.get(teacherReviewFeedbackHeader) !== '1')
          throw new AgentSessionRequestError('incompatible', response.status, '当前服务版本无法发送批注，请更新后重试。')
        throw new AgentSessionRequestError('invalid', response.status, '本次批注未被接收，请核对当前改动后重新发送。')
      }
      throw error
    }
    return value
  }
  /** 上传类请求走 XHR，只为了拿到真实的上行字节进度；响应校验与 request 保持一致。 */
  async upload(route: string, body: unknown, onProgress: (percent: number) => void): Promise<unknown> {
    // 开发验收入口可在页面内接管上传，避免本地模拟附件穿透到真实资料服务。
    const acceptance = import.meta.env.DEV
      ? (window as unknown as { __xjAcceptanceUpload?: (route: string, body: unknown,
        onProgress: (percent: number) => void) => Promise<unknown> }).__xjAcceptanceUpload
      : undefined
    if (acceptance) return acceptance(route, body, onProgress)
    return await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', this.endpoint(route))
      xhr.timeout = 60000
      for (const [name, value] of Object.entries(this.headers())) xhr.setRequestHeader(name, value)
      xhr.upload.onprogress = event => {
        if (event.lengthComputable && event.total > 0) onProgress(Math.max(0, Math.min(100, Math.round(event.loaded / event.total * 100))))
      }
      xhr.onload = () => {
        let value: unknown
        try { value = JSON.parse(xhr.responseText) }
        catch { reject(this.failure({}, xhr.status)); return }
        if (xhr.status >= 200 && xhr.status < 300) resolve(value)
        else reject(this.failure(value, xhr.status))
      }
      xhr.onerror = () => reject(new AgentSessionRequestError('unavailable', 0, '上传连接中断，请重试。'))
      xhr.ontimeout = () => reject(new AgentSessionRequestError('unavailable', 0, '上传超时，请重试。'))
      onProgress(0)
      xhr.send(JSON.stringify(body))
    })
  }
  private session(value: unknown) {
    const result = agentSessionSchema.parse(value)
    if (subject(result.identity) !== subject(this.subject.identity)) throw fail('forbidden', '会话不属于当前身份。')
    if (this.subject.teacherCourseId && (result.scenario !== 'teacher-assistant' || result.courseId !== this.subject.teacherCourseId))
      throw fail('corrupt', '会话不属于当前任教课程。')
    if (this.subject.teacherHome && (result.scenario !== 'teacher-home-assistant' || result.courseId !== undefined))
      throw fail('corrupt', '会话不属于当前教师。')
    return result
  }
  async list() {
    const result = z.object({ items: z.array(agentSessionSchema) }).strict()
      .parse(await this.request(this.subject.teacherHome ? '?home=1' : ''))
    return result.items.map(item => this.session(item))
  }
  async listTeacherCourse(courseId: string) {
    const course = z.uuid().parse(courseId)
    const result = z.object({ items: z.array(agentSessionSchema) }).strict()
      .parse(await this.request('?courseId=' + encodeURIComponent(course)))
    return result.items.map(item => {
      const session = this.session(item)
      if (session.scenario !== 'teacher-assistant' || session.courseId !== course) throw fail('corrupt', '会话不属于当前任教课程。')
      return session
    })
  }
  async read(sessionId: string) { const result = this.session(await this.request(sessionId)); if (result.sessionId !== sessionId) throw fail('corrupt', '会话身份不匹配。'); return result }
  private createdSession(input: CreateAgentSession, value: unknown) {
    const result = this.session(value)
    if (result.sessionId !== input.sessionId || result.requestId !== input.requestId
      || result.scenario !== input.scenario || result.courseId !== input.courseId || result.teacherTaskId !== input.teacherTaskId) throw fail('corrupt', '会话创建回执不匹配。')
    return result
  }
  async create(value: CreateAgentSession) {
    const input = createAgentSessionSchema.parse(value)
    return this.createdSession(input, await this.request('', input))
  }
  async startSession(create: CreateAgentSession, input: AgentInput) {
    const value = await this.request('start', startAgentSessionSchema.parse({ create, input }))
    const result = z.object({ session: agentSessionSchema, receipt: agentInputReceiptSchema }).strict().parse(value)
    const session = this.createdSession(create, result.session)
    if (result.receipt.sessionId !== session.sessionId || result.receipt.requestId !== input.requestId)
      throw fail('corrupt', '输入回执不匹配。')
    return { session, receipt: result.receipt }
  }
  async workspace(activityId: string, target: LearningTarget) {
    const result = this.session(await this.request('workspace', { activityId: z.uuid().parse(activityId), target: learningTargetSchema.parse(target) }))
    if (result.scenario !== 'workspace-assistant' || result.workspace?.activityId !== activityId || canonical(result.workspace.target) !== canonical(target)) throw fail('corrupt', '工作区会话不属于原活动。')
    return result
  }
  async leaveWorkspace(sessionId: string) {
    await fetch(this.endpoint(z.uuid().parse(sessionId) + '/leave'), { method: 'POST', credentials: 'same-origin',
      redirect: 'error', keepalive: true, headers: this.headers(), body: '{}' })
  }
  async update(value: UpdateAgentSession) { const input = updateAgentSessionSchema.parse(value), result = this.session(await this.request('update', input));
    if (result.sessionId !== input.sessionId) throw fail('corrupt', '会话更新回执不匹配。'); return result }
  async conversation(sessionId: string, after = 0) { const result = agentConversationSchema.parse(await this.request(`${sessionId}/conversation?after=${after}`));
    if (result.sessionId !== sessionId) throw fail('corrupt', '对话不属于原会话。'); return result }
  async original(sessionId: string, requestId: string) { const result = agentAcceptedRequestSchema.nullable().parse(await this.request(`${sessionId}/requests/${requestId}`));
    if (result && (result.receipt.sessionId !== sessionId || result.receipt.requestId !== requestId)) throw fail('corrupt', '原请求回执不匹配。'); return result }
  async send(value: AgentInput, checkOriginal = true) {
    const input = agentInputSchema.parse(value)
    if (checkOriginal) {
      const original = await this.original(input.sessionId, input.requestId)
      if (original) {
        if (canonical(original.input) !== canonical(input)) throw fail('identity-conflict', '原请求已绑定其他内容，不能替换后重发。')
        return original.receipt
      }
    }
    const receipt = agentInputReceiptSchema.parse(await this.request(`${input.sessionId}/inputs`, input))
    if (receipt.sessionId !== input.sessionId || receipt.requestId !== input.requestId) throw fail('corrupt', '输入回执不匹配。')
    return receipt
  }
  async events(sessionId: string, after = 0) {
    const result = z.array(agentEventSchema).parse(await this.request(`${sessionId}/events?after=${after}`))
    if (result.some((event, index) => event.sessionId !== sessionId || event.seq <= (result[index - 1]?.seq ?? after))) throw fail('corrupt', '事件不属于原会话或顺序不完整。')
    return result
  }
  async control(sessionId: string, turnId: string, operation: 'stop' | 'continue', requestId: string) {
    const result = agentTurnSchema.parse(await this.request(`${sessionId}/runs/${turnId}/${operation}`, { requestId }))
    // Continue opens a new Turn; only stop answers with the Turn it closed.
    if (result.sessionId !== sessionId || operation === 'stop' && result.turnId !== turnId) throw fail('corrupt', '运行回执不匹配。')
    return result
  }
  async respond(sessionId: string, questionId: string, expectedVersion: number, answer: Record<string, any>, requestId: string) {
    const response = await this.request(`${sessionId}/waits/${questionId}/responses`,
      { requestId, questionId, expectedVersion, answer }).catch(error => {
      if (error instanceof AgentSessionRequestError && error.code === 'conflict') {
        throw new AgentSessionRequestError(error.code, error.status, '这次提问已过期或状态已变化。可继续生成并重新选择。')
      }
      throw error
    })
    const result = agentQuestionReceiptSchema.parse(response)
    if (result.questionId !== questionId) throw fail('corrupt', '回应回执不匹配。'); return result
  }
}
const startSchema = z.object({ version: z.literal(3), create: createAgentSessionSchema, input: agentInputSchema }).strict()
export type SessionStart = z.infer<typeof startSchema>
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
/** Persist identities and complete bytes before the first network call. A restart queries the original owner. */
export class SessionOutbox {
  readonly key: string
  private freshStartId?: string
  constructor(readonly client: AgentSessionsClient, private storage: StoragePort = localStorage) { this.key = 'xj.agent-session.v3.' + client.scope }
  start(): SessionStart | null { const raw = this.storage.getItem(this.key + '.first'); return raw ? startSchema.parse(JSON.parse(raw)) : null }
  begin(text: string, context: AgentInput['context'] = {}): SessionStart {
    const previous = this.start(); if (previous) return previous
    const sessionId = crypto.randomUUID()
    const courseId = this.client.subject.teacherCourseId
    const scenario = courseId ? { scenario: 'teacher-assistant', courseId, teacherTaskId: this.client.subject.teacherTaskKey }
      : this.client.subject.teacherHome ? { scenario: 'teacher-home-assistant' } : { scenario: 'student-assistant' }
    const value = startSchema.parse({ version: 3, create: { sessionId, requestId: crypto.randomUUID(), ...scenario, title: text.trim().slice(0, 80) || null },
      input: { sessionId, requestId: crypto.randomUUID(), text, context } })
    this.storage.setItem(this.key + '.first', JSON.stringify(value))
    this.freshStartId = value.create.requestId
    return value
  }
  async deliverStart(value = this.start(), accepted?: () => Promise<void>) {
    if (!value) throw fail('missing', '没有待发送的首问。')
    const fresh = this.freshStartId === value.create.requestId
    this.freshStartId = undefined
    const recover = async () => {
      const session = await this.client.read(value.create.sessionId).catch(error => {
        if ((error as { code?: string }).code !== 'missing') throw error
        return null
      })
      if (session?.state !== 'ready') return null
      const original = await this.client.original(session.sessionId, value.input.requestId)
      if (!original) return null
      if (canonical(original.input) !== canonical(value.input)) throw fail('identity-conflict', '原请求已绑定其他内容，不能替换后重发。')
      return { session, receipt: original.receipt }
    }
    let result = fresh ? null : await recover()
    if (!result) {
      try { result = await this.client.startSession(value.create, value.input) }
      catch (cause) {
        if (cause instanceof AgentSessionRequestError && cause.rejected) throw cause
        result = await recover().catch(() => null)
        if (!result) throw cause
      }
    }
    if (!fresh) {
      // Older builds also stored the first input in the per-session queue.
      const saved = this.pending(value.input.sessionId)
      if (saved.some(input => input.requestId === value.input.requestId))
        this.storage.setItem(this.key + '.' + value.input.sessionId, JSON.stringify(saved.filter(input => input.requestId !== value.input.requestId)))
    }
    await accepted?.()
    this.discardStart(value.input.requestId)
    return result
  }
  discardStart(requestId: string) {
    if (this.start()?.input.requestId === requestId) this.storage.removeItem(this.key + '.first')
  }
  pending(sessionId: string): AgentInput[] { return z.array(agentInputSchema).parse(JSON.parse(this.storage.getItem(this.key + '.' + sessionId) ?? '[]')) }
  async send(value: AgentInput, accepted?: (input: AgentInput, inputId: string) => Promise<void> | void) {
    const input = agentInputSchema.parse(value), key = this.key + '.' + input.sessionId
    const saved = this.pending(input.sessionId), prior = saved.find(item => item.requestId === input.requestId)
    if (prior && canonical(prior) !== canonical(input)) throw fail('identity-conflict', '待发请求不能改换内容。')
    if (!prior) this.storage.setItem(key, JSON.stringify([...saved, input]))
    const clear = () => this.storage.setItem(key, JSON.stringify(this.pending(input.sessionId).filter(item => item.requestId !== input.requestId)))
    const accept = async (receipt: Awaited<ReturnType<AgentSessionsClient['send']>>) => {
      await accepted?.(input, receipt.inputId)
      clear()
      return receipt
    }
    let receipt: Awaited<ReturnType<AgentSessionsClient['send']>>
    try { receipt = await this.client.send(input, !!prior) }
    catch (cause) {
      if (cause instanceof AgentSessionRequestError && cause.rejected) {
        clear()
        throw cause
      }
      const accepted = await this.client.original(input.sessionId, input.requestId).catch(() => null)
      if (accepted && canonical(accepted.input) === canonical(input)) {
        return accept(accepted.receipt)
      }
      throw cause
    }
    return accept(receipt)
  }
}
export function mergeAgentConversation(previous: AgentConversation | null, next: AgentConversation): AgentConversation {
  if (!previous || previous.sessionId !== next.sessionId) return next
  return replaceEqualDeep(previous, applyAgentConversationDelta(previous, next))
}
const workspaceCardSchema = z.object({ activityId: z.uuid(), title: z.string().min(1).optional(), goal: z.string().optional(),
  content: z.object({ title: z.string(), goal: z.string() }).passthrough().optional(), target: learningTargetSchema }).passthrough()
export function workspaceCard(value: unknown): { activityId: string; title: string; goal?: string; target: LearningTarget } | null {
  const result = workspaceCardSchema.safeParse(value)
  if (!result.success) return null
  const title = result.data.title ?? result.data.content?.title
  return title ? { activityId: result.data.activityId, target: result.data.target, title, ...(result.data.goal || result.data.content?.goal ? { goal: result.data.goal ?? result.data.content?.goal } : {}) } : null
}

/** The existing protected workspace queue keeps its real works/references; only its receiver changes. */
export function createSessionActionReceiver(client: AgentSessionsClient, session: AgentSession, protect: (action: import('@xunjie/contracts/action-intents').ActionInput) => Promise<void> = async () => {}): import('@xunjie/contracts/action-intents').ActionReceiver {
  const identity = { receiverId: 'teaching-agent:' + session.owner.target.serviceId, kind: 'question' as const, location: 'local' as const }
  const digest = async (input: unknown) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(input))))).map(byte => byte.toString(16).padStart(2, '0')).join('')
  const receipt = (requestId: string, inputDigest: string, inputId: string) => ({ requestId, receiver: identity, inputDigest, state: 'accepted' as const, receiptId: inputId, detail: '' })
  const query = async (requestId: string, inputDigest: string) => {
    const known = await client.original(session.sessionId, requestId)
    if (!known) return null
    const action = known.input.context.action
    if (!action || await digest(action) !== inputDigest) throw fail('identity-conflict', '工作区原请求不匹配。')
    return receipt(requestId, inputDigest, known.receipt.inputId)
  }
  return { identity, query, cancel: query, async accept(action, inputDigest) {
    if (action.scope.activityId !== session.workspace?.activityId || action.scope.environmentId !== session.identity.environmentId
      || action.scope.spaceId !== session.identity.spaceId || action.scope.principalId !== session.identity.principalId
      || canonical(action.receiver) !== canonical(identity) || await digest(action) !== inputDigest) throw fail('forbidden', '问题不属于当前工作区。')
    await protect(action)
    const outbox = new SessionOutbox(client)
    const result = await outbox.send({ requestId: action.requestId, sessionId: session.sessionId, text: action.draft.question || '请结合所选内容帮助我。',
      delivery: action.delivery?.mode ?? 'steering',
      context: { action: JSON.parse(JSON.stringify(action)),
        ...(action.pluginRefs?.length ? { pluginRefs: action.pluginRefs } : {}) } })
    return receipt(action.requestId, inputDigest, result.inputId)
  } }
}
