import { agentConversationSchema, conversationHistoryHeadSchema, conversationHistoryPageSchema, conversationHistoryUnchangedSchema,
  conversationPageSize, type AgentConversation, type ConversationHistoryHead } from '@xunjie/contracts/agent-service'
import type { AgentSessionsClient } from './agent-sessions'

export type SessionProjection = AgentConversation & { earlierRoles?: string }
type Page = { tag: string; conversation: AgentConversation }
const invalid = () => new Error('历史消息已变化，请重新读取。')

function distinct<T>(parts: T[][], key: (item: T) => string) {
  const found = new Map<string, T>()
  for (const part of parts) for (const item of part) found.set(key(item), item)
  return [...found.values()]
}

/** Each verified route owns its loaded pages. Nothing partial is written to the complete-conversation cache. */
export class PersonalHistoryReader {
  private head?: ConversationHistoryHead
  private projection?: SessionProjection
  private pages = new Map<number, Page>()
  private pendingPages = new Map<string, Promise<AgentConversation>>()
  private queue = Promise.resolve()
  private complete = false
  constructor(private client: AgentSessionsClient, private sessionId: string) {}

  private serial<T>(run: () => Promise<T>) {
    const result = this.queue.then(run)
    this.queue = result.then(() => {}, () => {})
    return result
  }
  private async page(head: ConversationHistoryHead, index: number) {
    const tag = head.tags[index]
    if (!tag) throw invalid()
    const saved = this.pages.get(index)
    if (saved?.tag === tag) return saved.conversation
    const key = index + '.' + tag
    let pending = this.pendingPages.get(key)
    if (!pending) {
      pending = this.client.request(this.sessionId + '/conversation?after=0&history=page&page=' + index + '&tag=' + tag).then(raw => {
        const page = conversationHistoryPageSchema.parse(raw)
        const roles = head.roles.slice(index * conversationPageSize, (index + 1) * conversationPageSize)
        if (page.page !== index || page.tag !== tag || page.conversation.sessionId !== this.sessionId
          || roles !== page.conversation.messages.map(m => m.role === 'user' ? 'u' : 'a').join('')) throw invalid()
        this.pages.set(index, page)
        return page.conversation
      }).finally(() => this.pendingPages.delete(key))
      this.pendingPages.set(key, pending)
    }
    return pending
  }

  private async assemble(head: ConversationHistoryHead, start: number): Promise<SessionProjection> {
    const recent = head.conversation, tail = head.roles.length - recent.messages.length
    start = Math.max(0, Math.min(start, tail))
    if (start === tail) return { ...recent, earlierRoles: head.roles.slice(0, tail) }
    const first = Math.floor(start / conversationPageSize), end = Math.ceil(tail / conversationPageSize)
    const parts: AgentConversation[] = []
    // A deliberate rail jump can span several pages. Bound simultaneous owner reads.
    for (let i = first; i < end; i += 3) {
      const batch = Array.from({ length: Math.min(3, end - i) }, (_, offset) => this.page(head, i + offset))
      parts.push(...await Promise.all(batch))
    }
    const messages = parts.flatMap((part, i) => {
      const offset = (first + i) * conversationPageSize
      return part.messages.slice(Math.max(0, start - offset), Math.min(conversationPageSize, tail - offset))
    }).concat(recent.messages)
    parts.push(recent)
    return { ...recent, messages, earlierRoles: head.roles.slice(0, start),
      commentary: distinct(parts.map(p => p.commentary ?? []), x => x.messageId),
      inputs: distinct(parts.map(p => p.inputs), x => x.inputId), turns: distinct(parts.map(p => p.turns), x => x.turnId),
      tools: distinct(parts.map(p => p.tools), x => x.toolCallId), questions: distinct(parts.map(p => p.questions), x => x.questionId),
      thinking: distinct(parts.map(p => p.thinking ?? []), x => x.messageId), workspaces: distinct(parts.map(p => p.workspaces), x => x.toolCallId),
      citations: distinct(parts.map(p => p.citations ?? []), x => x.citation.citationId) }
  }

  private async recent(start?: number): Promise<SessionProjection> {
    const known = this.head && start === undefined ? '&known=' + this.head.conversation.lastSeq : ''
    const raw = await this.client.request(this.sessionId + '/conversation?after=0&history=recent' + known)
    if (raw && typeof raw === 'object' && 'unchanged' in raw) {
      const same = conversationHistoryUnchangedSchema.parse(raw)
      if (!this.projection || same.sessionId !== this.sessionId || same.lastSeq !== this.projection.lastSeq) throw invalid()
      return this.projection
    }
    if (!raw || typeof raw !== 'object' || !('roles' in raw)) {
      const value = agentConversationSchema.parse(raw)
      if (value.sessionId !== this.sessionId) throw invalid()
      this.complete = true
      this.head = undefined
      this.pages.clear()
      return this.projection = value
    }
    const head = conversationHistoryHeadSchema.parse(raw)
    if (head.conversation.sessionId !== this.sessionId || !head.conversation.reset) throw invalid()
    const value = await this.assemble(head, start ?? this.projection?.earlierRoles?.length ?? head.roles.length)
    this.head = head
    for (const [index, page] of this.pages) if (head.tags[index] !== page.tag) this.pages.delete(index)
    return this.projection = value
  }
  read(after: number) {
    return this.serial(() => this.complete ? this.client.conversation(this.sessionId, after) : this.recent())
  }
  earlier(index: number): Promise<SessionProjection | undefined> {
    return this.serial(async () => {
      if (!this.head || !this.projection || index >= (this.projection.earlierRoles?.length ?? 0)) return this.projection
      const start = Math.floor(Math.max(0, index) / conversationPageSize) * conversationPageSize
      try { return this.projection = await this.assemble(this.head, start) }
      catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'conflict')) throw error
        return this.recent(start)
      }
    })
  }
  async preview(index: number) {
    const head = this.head
    if (!head || index < 0 || index >= head.roles.length) return
    const page = await this.page(head, Math.floor(index / conversationPageSize))
    const message = page.messages[index % conversationPageSize]
    return message && { role: message.role, text: message.text }
  }
}
