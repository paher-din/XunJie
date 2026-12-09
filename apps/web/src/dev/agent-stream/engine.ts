import type { AgentConversation } from '@xunjie/contracts/agent-service'
import type { ModelMessageImage } from '@xunjie/contracts/model-connections'
import type { JSONType } from 'zod'
import type { SessionProjection } from '../../product/personal-history'

/** 直接从投影类型取形状，脚本里的载荷跟线上契约不会各写一套。 */
type ProjectedTool = AgentConversation['tools'][number]
type ProjectedWorkspace = AgentConversation['workspaces'][number]

/**
 * 开发模拟信息流：按脚本推进一段真实形状的 AgentConversation 投影。
 * 只喂 UI，不接模型、不发网络请求；字段与线上投影一致，SessionConversation 走的是同一条渲染路径。
 */
export type Step =
  /** hold：把这一拍停住（思考行保持进行中），等界面点继续。 */
  | { kind: 'think'; ms: number; text: string; hold?: boolean }
  | { kind: 'tool'; ms: number; name: string; args: NonNullable<ProjectedTool['arguments']>; summary: string; failed?: boolean
      skill?: NonNullable<ProjectedTool['skill']>; hold?: boolean
      /** 工具回包的 data：结果面板按工具名分派，靠它喂出真实形状的结果。 */
      data?: JSONType
      /** 回包形态：除了正常完成，还有后台受理、中断、未开始、效果未知、没有回包。 */
      result?: 'accepted' | 'interrupted' | 'not_started' | 'outcome_unknown' | 'none'
      /** 调用刚派出、还没有回包（UI 的「准备中」）。 */
      pending?: boolean }
  /** 提问：allowText 关掉「用自己的话回答」；malformed 让载荷解析失败，验证兜底。 */
  /** holdAt：吐到第几个 chunk 停住，用来看半截正文与流式光标。 */
  | { kind: 'say'; chunks: string[]; gapMs: number; holdAt?: number }
  /** 下一段模型发言：真实链路里每个 step 各自一条 assistant 消息，工具调用前的那句话就是这么来的。 */
  | { kind: 'round'; chunks: string[]; gapMs: number }
  | { kind: 'question'; prompt: string; options: { id: string; label: string }[]; skippable?: boolean; allowText?: boolean; malformed?: boolean }
  | { kind: 'workspace'; workspace: ProjectedWorkspace['workspace'] }
  | { kind: 'cite'; label: string; claim: string; offset?: number }
  | { kind: 'end'; outcome: 'settled' | 'stopped' | 'failed'; reason?: string }

export interface TurnScript {
  /** 学生／教师发问的原文。 */
  text: string
  steps: Step[]
  /** 排队输入：这一轮开始时已经有第二条在等。 */
  queued?: string
  /** 首帧到第一个事件之间的等待；线上这段是网络与排队延迟。 */
  leadMs?: number
  /** 这条输入带的附件名（pdf、图片等在消息里显示为附件条）。 */
  attachments?: string[]
  /** 图片附件：缩略图走本机预览仓，读不到时退化成名字。 */
  images?: ModelMessageImage[]
  /** 首帧就停住：等第一个输出之前的等待态。 */
  holdLead?: boolean
  /** 定时任务发来的输入：消息上方会有一条来源。 */
  source?: AgentConversation['inputs'][number]['source']
}

export type ScenarioId = 'student' | 'workspace' | 'teacher'

const pad = (value: number, length = 12) => String(value).padStart(length, '0')
const uuid = (seed: number) => `${pad(seed, 8)}-4000-8000-8000-${pad(seed, 12)}`
let clock = 0
const stamp = (offsetMs = 0) => new Date(Date.UTC(2026, 11, 7, 10, 0, 0) + offsetMs).toISOString()

function emptyConversation(sessionId: string): AgentConversation {
  return { sessionId, lastSeq: 0, messages: [], turns: [], inputs: [], questions: [], tools: [], workspaces: [], thinking: [], citations: [] }
}

function turn(turnId: string, sessionId: string, state: AgentConversation['turns'][number]['state'], createdAt: string,
  completedAt: string | null, reason = ''): AgentConversation['turns'][number] {
  return { turnId, sessionId, requestId: uuid(++clock + 9000), trigger: 'user', originNotificationId: null, state, reason,
    ownerInstanceId: 'dev-stream', createdAt, updatedAt: completedAt ?? createdAt, completedAt }
}

export interface EngineOptions {
  sessionId: string
  /** 已落定的历史回合数；用于长对话与折叠验证。 */
  history?: number
  /** 历史里每条 agent 回复的正文长度量级。 */
  historyScale?: 'short' | 'long'
}

const HISTORY_PROMPTS = [
  '这个模块的输入边界应该怎么划？',
  '我按讲义写了，为什么综合结果还是不对？',
  '能帮我把这段思路拆成三步吗？',
  '实验里 reset 一直为高，是不是采样边沿的问题？',
  '我想先确认预期输出，再改代码。',
]
const HISTORY_REPLIES = [
  '先看输入到输出的这条链：`a`、`b` 先过加法器，结果再进寄存器。边界条件要放在最前面确认，否则后面每一轮都会带着同一个错误往下走。\n\n1. 写出你期望的输出表。\n2. 用空输入跑一次。\n3. 再用重复词跑一次。\n\n三步都对上了，再谈优化。',
  '综合结果不对，通常不是综合器的问题，而是你的预期本身没有固定下来。\n\n```verilog\nassign sum = a + b;\n```\n\n把这一行单独仿真一次，确认进位方向，再回到整体。',
  '可以。\n\n- **第一步**：确认目标是什么，用一句话写下来。\n- **第二步**：列出你已经掌握的事实，标明哪些是测出来的、哪些是猜的。\n- **第三步**：只对第一步里那句话负责，其余先放着。',
  '`reset` 一直为高，说明你在采样边沿之前就把它拉起来了。同步复位只在有效时钟边沿被采样，所以要让它在边沿前稳定、边沿后可以撤。\n\n| 信号 | 边沿前 | 边沿后 |\n| --- | --- | --- |\n| reset | 1 | 0 |\n| q | 旧值 | 新值 |',
  '这个顺序是对的。先把预期写死，你才有东西可以对照。改完代码再回头补预期，等于自己给自己打分。',
]

/** 长回复：把同一段素材撑到几十行，用来看流式与滚动跟随在长正文下的表现。 */
function longReply(index: number) {
  const base = HISTORY_REPLIES[index % HISTORY_REPLIES.length]
  const extra = Array.from({ length: 6 }, (_, i) =>
    `### 第 ${i + 1} 段\n\n${base}\n\n再补一句：把第 ${i + 1} 段的结论和前面第 ${Math.max(1, i)} 段对照，差异就是你要解释的部分。`).join('\n\n')
  return `${base}\n\n${extra}`
}

export class StreamEngine {
  private conversation: SessionProjection
  private listeners = new Set<() => void>()
  private timers = new Set<number>()
  private seq = 1
  private running = false
  private speed = 1
  private pendingAnswer: { questionId: string; toolCallId: string; resume: () => void } | null = null
  private pending: (() => void) | null = null
  private held = false
  private statusListeners = new Set<() => void>()
  private options: EngineOptions
  readonly sessionId: string

  constructor(options: EngineOptions) {
    this.options = options
    this.sessionId = options.sessionId
    this.conversation = this.seed(options)
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  snapshot = () => this.conversation
  /** 播放器状态单独一条通道：停在哪一拍不需要重建整段投影。 */
  subscribeStatus = (listener: () => void) => { this.statusListeners.add(listener); return () => { this.statusListeners.delete(listener) } }
  statusSnapshot = () => this.held
  get active() { return this.running }

  private setHeld(value: boolean, continuation?: () => void) {
    this.held = value
    if (continuation) this.pending = continuation
    for (const listener of this.statusListeners) listener()
  }

  /** 停住的那一拍接着走。 */
  resume() {
    const next = this.pending
    this.pending = null
    this.running = true
    this.setHeld(false)
    next?.()
  }

  setSpeed(value: number) { this.speed = value }
  /** 回到初始历史：每条剧本都从干净会话开始，状态之间不互相污染。 */
  reset() {
    this.clear()
    this.pendingAnswer = null
    this.pending = null
    this.running = false
    this.setHeld(false)
    this.conversation = { ...this.seed(this.options), lastSeq: this.seq++ }
    for (const listener of this.listeners) listener()
  }
  dispose() { this.clear(); this.listeners.clear() }

  private clear() {
    for (const timer of this.timers) window.clearTimeout(timer)
    this.timers.clear()
  }

  private publish(mutate: (draft: SessionProjection) => SessionProjection) {
    this.conversation = mutate(this.conversation)
    this.conversation = { ...this.conversation, lastSeq: this.seq++ }
    for (const listener of this.listeners) listener()
  }

  private seed(options: EngineOptions): SessionProjection {
    const base = emptyConversation(options.sessionId)
    const count = options.history ?? 0
    const messages: AgentConversation['messages'] = []
    const turns: AgentConversation['turns'] = []
    const inputs: AgentConversation['inputs'] = []
    const tools: AgentConversation['tools'] = []
    const thinking: NonNullable<AgentConversation['thinking']> = []
    for (let i = 0; i < count; i++) {
      const turnId = uuid(i + 1), inputId = uuid(i + 101), stepId = uuid(i + 201), toolCallId = uuid(i + 301)
      const at = stamp(i * 120_000)
      const reply = options.historyScale === 'long' ? longReply(i) : HISTORY_REPLIES[i % HISTORY_REPLIES.length]
      turns.push(turn(turnId, this.sessionId, 'completed', at, stamp(i * 120_000 + 8_000)))
      inputs.push({ inputId, turnId, version: 1, state: 'adopted', text: HISTORY_PROMPTS[i % HISTORY_PROMPTS.length], createdAt: at })
      messages.push({ messageId: `user:${inputId}`, turnId, inputId, role: 'user', text: HISTORY_PROMPTS[i % HISTORY_PROMPTS.length], createdAt: at, state: 'settled' })
      messages.push({ messageId: `assistant:${stepId}`, turnId, stepId, attemptId: uuid(i + 401), role: 'assistant', text: reply, createdAt: stamp(i * 120_000 + 4_000), state: 'settled' })
      thinking.push({ messageId: `thinking:${stepId}`, turnId, stepId, stepNo: 1, text: '先确认问题的边界，再决定要不要读材料。', createdAt: stamp(i * 120_000 + 500), completedAt: stamp(i * 120_000 + 2_500), active: false })
      if (i % 2 === 0) tools.push({ toolCallId, turnId, stepId, name: 'search_learning', arguments: { query: '采样边沿' }, state: 'closed',
        result: { hits: 2 }, stepNo: 1, createdAt: stamp(i * 120_000 + 3_000) })
    }
    return { ...base, messages, turns, inputs, tools, thinking, earlierRoles: count > 40 ? 'ua'.repeat(count - 40) : undefined }
  }

  /** 一次性把整段脚本按时间线放完；每个 tick 都会 publish，UI 走真实的流式路径。 */
  play(script: TurnScript, onDone?: () => void) {
    this.clear()
    this.pendingAnswer = null
    this.running = true
    const turnId = uuid(++clock + 5000), inputId = uuid(++clock + 6000)
    const startedAt = new Date().toISOString()
    let stepId = '', attemptId = '', assistantId = ''
    let index = 0
    const ids = { turnId, inputId, get stepId() { return stepId }, get assistantId() { return assistantId }, get attemptId() { return attemptId } }
    // 每段模型发言 = 一个新的 step / attempt / assistant 消息，和真实 loop 的落库形状一致。
    const beginStep = () => {
      stepId = uuid(++clock + 7000)
      attemptId = uuid(++clock + 7100)
      assistantId = `assistant:${stepId}`
    }

    const open = () => {
      this.publish(draft => ({
        ...draft,
        turns: [...draft.turns, turn(turnId, this.sessionId, 'active', startedAt, null)],
        inputs: [...draft.inputs, { inputId, turnId, version: 1, state: 'adopted', text: script.text, createdAt: startedAt,
          ...(script.attachments?.length ? { attachmentNames: script.attachments } : {}),
          ...(script.images?.length ? { images: script.images } : {}),
          ...(script.source ? { source: script.source } : {}) },
          ...(script.queued ? [{ inputId: uuid(++clock + 6100), turnId, version: 1, state: 'deferred' as const, text: script.queued, createdAt: startedAt }] : [])],
        messages: [...draft.messages, { messageId: `user:${inputId}`, turnId, inputId, role: 'user' as const, text: script.text, createdAt: startedAt, state: 'settled' as const,
          ...(script.source ? { source: script.source } : {}) }],
      }))
    }

    const next = () => {
      const step = script.steps[index++]
      if (!step) { this.running = false; onDone?.(); return }
      apply(step)
    }

    const wait = (ms: number, run: () => void) => {
      const timer = window.setTimeout(() => { this.timers.delete(timer); run() }, Math.max(0, ms / this.speed))
      this.timers.add(timer)
    }

    /** 一段模型发言：先开一条空消息，再逐片补字；吐完就落定，和 assistant 事件落库的时机一致。
     *  后面紧跟工具/提问的发言属于过程旁白：落定时从消息流移进执行轨迹，不再作为一条回复。 */
    const streamSay = (chunks: string[], gapMs: number, holdAt: number | undefined, commentary: boolean) => {
      let text = ''
      let at = 0
      const messageId = assistantId
      this.publish(draft => ({ ...draft, messages: [...draft.messages, { messageId, turnId, inputId,
        stepId, attemptId, role: 'assistant' as const, text, createdAt: new Date().toISOString(), state: 'streaming' as const }] }))
      const open = () => {
        this.publish(draft => ({ ...draft, messages: draft.messages.map(message => message.messageId === messageId ? { ...message, text } : message) }))
      }
      const settle = () => {
        if (commentary) {
          const createdAt = this.conversation.messages.find(message => message.messageId === messageId)?.createdAt ?? new Date().toISOString()
          this.publish(draft => ({ ...draft,
            messages: draft.messages.filter(message => message.messageId !== messageId),
            commentary: [...(draft.commentary ?? []), { messageId: 'commentary:' + attemptId, turnId, inputId,
              stepId, stepNo: 1, attemptId, text, createdAt }] }))
        } else {
          this.publish(draft => ({ ...draft, messages: draft.messages.map(message => message.messageId === messageId && message.state === 'streaming'
            ? { ...message, state: 'settled' as const } : message) }))
        }
        next()
      }
      const pump = () => {
        if (at >= chunks.length) { settle(); return }
        text += chunks[at++]
        open()
        if (holdAt === at) { this.running = false; this.setHeld(true, pump); return }
        // 真实供应商的吐字间隔带抖动；固定间隔会把平滑层的问题盖住。
        wait(gapMs * (0.6 + ((at * 37) % 10) / 12), pump)
      }
      pump()
    }

    /** 这一段发言之后、下一段发言之前是否派发工具：是就属于过程旁白。 */
    const commentaryStep = () => {
      for (let i = index; i < script.steps.length; i++) {
        const next = script.steps[i]
        if (next.kind === 'tool' || next.kind === 'question') return true
        if (next.kind === 'say' || next.kind === 'round' || next.kind === 'end') return false
      }
      return false
    }

    const apply = (step: Step) => {
      switch (step.kind) {
        case 'think': {
          const thinkingId = `thinking:${ids.stepId}`
          const at = new Date().toISOString()
          this.publish(draft => ({ ...draft, thinking: [...(draft.thinking ?? []),
            { messageId: thinkingId, turnId: ids.turnId, inputId: ids.inputId, stepId: ids.stepId, stepNo: 1, text: step.text, createdAt: at, active: true }] }))
          const settle = () => {
            this.publish(draft => ({ ...draft, thinking: (draft.thinking ?? []).map(item => item.messageId === thinkingId
              ? { ...item, active: false, completedAt: new Date().toISOString() } : item) }))
            next()
          }
          if (step.hold) { this.running = false; this.setHeld(true, settle); return }
          wait(step.ms, settle)
          return
        }
        case 'tool': {
          const toolCallId = uuid(++clock + 8000)
          const at = new Date().toISOString()
          this.publish(draft => ({ ...draft, tools: [...draft.tools, { toolCallId, turnId: ids.turnId, stepId: ids.stepId, name: step.name,
            arguments: step.args, state: step.pending ? 'pending' : 'started', result: null, stepNo: 1, createdAt: at, inputId: ids.inputId }] }))
          const settle = () => {
            const result: JSONType = step.result === 'none' ? null
              : step.result === 'accepted' ? { kind: 'accepted', taskId: uuid(++clock + 8500), summary: step.summary }
                : step.result ? { kind: step.result, reason: step.summary }
                  : { kind: 'completed', outcome: step.failed ? 'error' : 'success', summary: step.summary,
                    ...(step.data !== undefined ? { data: step.data } : {}) }
            this.publish(draft => ({ ...draft, tools: draft.tools.map(tool => tool.toolCallId === toolCallId
              ? { ...tool, state: 'closed', result } : tool) }))
            next()
          }
          if (step.hold) { this.running = false; this.setHeld(true, settle); return }
          wait(step.ms, settle)
          return
        }
        case 'say': {
          // 先落一条空消息：真实流也是先开一条再补字。空 chunks 时就留一条空正文，
          // 「还没写出正文就被叫停」才有承载物。
          streamSay(step.chunks, step.gapMs, step.holdAt, commentaryStep())
          return
        }
        case 'round': {
          // 模型在工具之后再开一段：新 step、新 attempt、新消息，工具前的发言因此各成一条。
          beginStep()
          streamSay(step.chunks, step.gapMs, undefined, commentaryStep())
          return
        }
        case 'question': {
          const toolCallId = uuid(++clock + 8100)
          const questionId = uuid(++clock + 8200)
          const at = new Date().toISOString()
          this.publish(draft => ({ ...draft,
            tools: [...draft.tools, { toolCallId, turnId: ids.turnId, stepId: ids.stepId, name: 'student_ask', arguments: { prompt: step.prompt },
              state: 'started', result: null, stepNo: 1, createdAt: at, inputId: ids.inputId }],
            questions: [...draft.questions, { questionId, sessionId: this.sessionId, turnId: ids.turnId, stepId: ids.stepId,
              toolCallId, version: 1, state: 'pending',
              presentation: step.malformed
                ? { question: 42, options: 'broken' } as never
                : { question: step.prompt, source: '开发模拟信息流', options: step.options, allowText: step.allowText ?? true, skippable: step.skippable ?? false },
              answer: null, answerRequestId: null, deadline: null, createdAt: at, updatedAt: at }] }))
          // 提问会把这一轮挂住，等界面把答案送回来再继续。
          this.pendingAnswer = { questionId, toolCallId, resume: next }
          return
        }
        case 'workspace': {
          this.publish(draft => ({ ...draft, workspaces: [...draft.workspaces,
            { toolCallId: uuid(++clock + 8300), turnId: ids.turnId, workspace: step.workspace }] }))
          next()
          return
        }
        case 'cite': {
          const at = ++clock
          this.publish(draft => ({ ...draft, citations: [...(draft.citations ?? []), { citation: { citationId: uuid(at + 8400),
            source: { kind: 'workspace-message' as const, sessionId: this.sessionId, messageId: `assistant:${uuid(at + 1)}` },
            label: step.label, claim: step.claim, range: { answerOffset: step.offset ?? 0 }, version: null, digest: 'dev-stream' },
            turnId: ids.turnId, stepId: ids.stepId, attemptId: ids.attemptId }] }))
          next()
          return
        }
        case 'end': {
          const at = new Date().toISOString()
          this.publish(draft => ({
            ...draft,
            turns: draft.turns.map(item => item.turnId === ids.turnId
              ? { ...item, state: step.outcome === 'settled' ? 'completed' : step.outcome === 'stopped' ? 'stopped' : 'failed',
                  reason: step.reason ?? '', updatedAt: at, completedAt: at } : item),
            messages: draft.messages.map(message => message.messageId === ids.assistantId
              ? { ...message, state: step.outcome } : message),
          }))
          this.running = false
          onDone?.()
          return
        }
      }
    }

    beginStep()
    open()
    if (script.holdLead) { this.running = false; this.setHeld(true, next); return }
    const lead = script.leadMs ?? 450
    const timer = window.setTimeout(() => { this.timers.delete(timer); next() }, lead / this.speed)
    this.timers.add(timer)
  }

  /** 手动推进一步，用于逐帧检查。 */
  stop() { this.clear(); this.pending = null; this.running = false; this.setHeld(false) }

  /** 把界面上的选择送回剧本；提问挂起的那一轮从这一步继续。 */
  answerQuestion(questionId: string, answer: Record<string, string>) {
    const pending = this.pendingAnswer
    if (!pending || pending.questionId !== questionId) return
    this.pendingAnswer = null
    const at = new Date().toISOString()
    this.publish(draft => ({
      ...draft,
      questions: draft.questions.map(question => question.questionId === questionId
        ? { ...question, state: answer.kind === 'skip' ? 'skipped' : 'answered', answer, answerRequestId: uuid(++clock + 8300), updatedAt: at } : question),
      tools: draft.tools.map(tool => tool.toolCallId === pending.toolCallId
        ? { ...tool, state: 'closed', result: { kind: 'completed', outcome: 'success', summary: '已收到你的选择' } } : tool),
    }))
    pending.resume()
  }
}

/** 把一段正文切成供应商常见的抖动分片：多数 2–6 字，偶尔一大段。 */
export function chunk(text: string, seed = 7) {
  const chunks: string[] = []
  let at = 0, n = seed
  while (at < text.length) {
    n = (n * 1103515245 + 12345) % 2147483648
    const size = n % 9 === 0 ? 40 + (n % 60) : 2 + (n % 5)
    chunks.push(text.slice(at, at + size))
    at += size
  }
  return chunks
}
