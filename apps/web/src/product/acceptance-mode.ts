import { agentSessionSchema, createAgentSessionSchema, startAgentSessionSchema, updateAgentSessionSchema,
  type AgentSession } from '@xunjie/contracts/agent-sessions'
import { agentConversationSchema, type AgentConversation } from '@xunjie/contracts/agent-service'
import { agentInputReceiptSchema, agentInputSchema, type AgentInput, type AgentInputReceipt, type AgentTurn } from '@xunjie/contracts/agent-runtime'
import { modelMessageImagesSchema, modelSelectionSchema } from '@xunjie/contracts/model-connections'
import { sessionPdfDocumentSchema } from '@xunjie/contracts/pdf-materials'
import { sessionPersonalMaterialSchema } from '@xunjie/contracts/personal-materials'

/**
 * 本地验收后端：所有 Agent 会话、附件和图片请求都被这个页面内的假服务接管。
 * 它只存在于开发构建，不连接模型、不落真实会话，也不产生 API 费用。
 *
 * 这不是产品逻辑的分支：显示层仍然是完整的 ProductAgent，发送、附件、回执、轮询、
 * 发送接力都走真实前端路径；被替换的只有会话服务本身。
 */
const ROOT = '/api/learning/agent-sessions'
const SEED_SESSION_ID = crypto.randomUUID()
const FALLBACK_ENV = crypto.randomUUID()
const FALLBACK_SPACE = crypto.randomUUID()
const FALLBACK_PRINCIPAL = crypto.randomUUID()
const DIGEST = 'a'.repeat(64)
const emptyConversation = (sessionId: string): AgentConversation => agentConversationSchema.parse({
  sessionId, lastSeq: 0, messages: [], turns: [], inputs: [], questions: [], tools: [], workspaces: [], citations: [],
})

type Material = ReturnType<typeof sessionPersonalMaterialSchema.parse>
type PdfMaterial = ReturnType<typeof sessionPdfDocumentSchema.parse>
type Accepted = { input: AgentInput; receipt: AgentInputReceipt }

const now = () => new Date().toISOString()
const uuid = () => crypto.randomUUID()
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'content-type': 'application/json' },
})

function bodyOf(init?: RequestInit) {
  if (!init?.body || typeof init.body !== 'string') return undefined
  try { return JSON.parse(init.body) as Record<string, unknown> } catch { return undefined }
}

async function digest(dataBase64: string) {
  const bytes = Uint8Array.from(atob(dataBase64), character => character.charCodeAt(0))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return { sha256: Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join(''), byteLength: bytes.byteLength }
}

function identityFrom(headers: Headers) {
  const parts = headers.get('x-xj-expected-subject')?.split('.') ?? []
  const valid = (value: string | undefined) => !!value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  return {
    environmentId: valid(parts[0]) ? parts[0]! : FALLBACK_ENV,
    spaceId: valid(parts[1]) ? parts[1]! : FALLBACK_SPACE,
    principalId: valid(parts[2]) ? parts[2]! : FALLBACK_PRINCIPAL,
    kind: headers.get('x-xj-space') === 'personal' ? 'personal' as const : 'school' as const,
    name: '验收试用',
  }
}

function ownerFor(identity: ReturnType<typeof identityFrom>) {
  return {
    version: 1 as const,
    connectionId: uuid(),
    installationId: uuid(),
    target: {
      environmentId: identity.environmentId, serviceId: uuid(), endpoint: 'https://acceptance.invalid/agent',
      unit: 'teaching-agent' as const, protocolVersion: 1 as const, capabilities: ['agent.sessions.v3'],
    },
  }
}

function selection() {
  const connection = {
    connectionId: uuid(), name: '验收试用模型', protocol: 'chat-completions' as const,
    baseUrl: 'https://acceptance.invalid', path: '/chat/completions' as const, modelId: 'acceptance-local',
    dialect: 'standard' as const, parameterMode: 'plain' as const, enabled: true, imageInput: true,
    version: 1, routeId: uuid(), hasCredential: true, adapterState: 'ready' as const,
    capabilities: { text: 'verified' as const, images: 'verified' as const, tools: 'verified' as const, strictSchema: 'verified' as const },
  }
  const policy = { checksAllowed: false, maxChecksPerHour: 1, maxOutputTokens: 64, timeoutMs: 10000 }
  const choice = { kind: 'personal' as const, origin: 'self' as const, connection, policy }
  return modelSelectionSchema.parse({ version: 1, selected: choice, options: [choice] })
}

class AcceptanceBackend {
  private sessions = new Map<string, AgentSession>()
  private conversations = new Map<string, AgentConversation>()
  private receipts = new Map<string, Accepted>()
  private materials = new Map<string, Material>()
  private pdfs = new Map<string, PdfMaterial>()

  async fetch(input: RequestInfo | URL, init: RequestInit | undefined, nativeFetch: typeof fetch): Promise<Response> {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(raw, location.origin)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))

    if (url.pathname === '/api/learning/models/selection') return json(selection())
    if (url.pathname === '/api/learning/models/images') return this.image(bodyOf(init))
    if (!url.pathname.startsWith(ROOT)) return nativeFetch(input, init)

    // 在验收入口里，任何 Agent 路径都不能穿透到真实服务，尤其不能触发模型。
    try { return await this.agent(url, method, headers, bodyOf(init)) }
    catch { return json({ error: 'invalid' }, 422) }
  }

  async upload(route: string, body: unknown, onProgress: (percent: number) => void) {
    const [sessionId, kind] = route.split('/')
    if (!sessionId || (kind !== 'materials' && kind !== 'pdf') || !body || typeof body !== 'object')
      throw new Error('验收上传参数不完整。')
    onProgress(12)
    return this.saveMaterial(sessionId, body as Record<string, unknown>, kind === 'pdf').then(value => {
      onProgress(100)
      return value
    })
  }

  private async image(body: Record<string, unknown> | undefined) {
    if (!body) return json({ error: 'invalid' }, 422)
    const data = typeof body.dataBase64 === 'string' ? body.dataBase64 : ''
    const hash = await digest(data)
    return json({ imageId: body.imageId, version: 1, sha256: hash.sha256, attachmentScope: body.attachmentScope })
  }

  private async agent(url: URL, method: string, headers: Headers, body: Record<string, unknown> | undefined) {
    const identity = identityFrom(headers)
    const tail = url.pathname.slice(ROOT.length).split('/').filter(Boolean)
    if (!tail.length) {
      if (method === 'GET') return json({ items: [this.seed(identity)] })
      if (method === 'POST' && body) return json(this.create(createAgentSessionSchema.parse(body), identity))
    }
    if (tail[0] === 'start' && method === 'POST' && body) {
      const value = startAgentSessionSchema.parse(body)
      const session = this.create(value.create, identity)
      return json({ session, receipt: this.submit(session.sessionId, value.input) })
    }
    if (tail[0] === 'update' && method === 'POST' && body) {
      const value = updateAgentSessionSchema.parse(body)
      const current = this.sessions.get(value.sessionId)
      if (!current) return json({ error: 'missing' }, 404)
      const next = agentSessionSchema.parse({ ...current, ...value, requestId: current.requestId, updatedAt: now() })
      this.sessions.set(next.sessionId, next)
      return json(next)
    }
    const sessionId = tail[0]!
    const session = this.sessions.get(sessionId)
    if (!session && tail.length === 1 && method === 'GET') return json(this.recover(sessionId, identity))
    if (!session) return json({ error: 'missing' }, 404)
    if (tail.length === 1 && method === 'GET') return json(session)
    if (tail[1] === 'conversation' && method === 'GET') return json(this.conversation(sessionId))
    if (tail[1] === 'events' && method === 'GET') return json([])
    if (tail[1] === 'requests' && tail[2] && method === 'GET') return json(this.receipts.get(tail[2]) ?? null)
    if (tail[1] === 'inputs' && tail.length === 2 && method === 'POST' && body) return json(this.submit(sessionId, agentInputSchema.parse(body)))
    if (tail[1] === 'skills' && method === 'GET') return json({ catalog: [], loaded: [], selectionDigest: DIGEST })
    if (tail[1] === 'skills' && tail[2] === 'select' && method === 'POST') return json({ catalog: [], loaded: [], selectionDigest: DIGEST })
    if (tail[1] === 'materials' && method === 'GET' && !tail[2]) return json(this.materialList(sessionId))
    if (tail[1] === 'materials' && tail[2] === 'requests' && tail[3] && method === 'GET') return json(this.materials.get(tail[3]) ?? null)
    if (tail[1] === 'materials' && tail.length === 2 && method === 'POST' && body) return json(await this.saveMaterial(sessionId, body, false))
    if (tail[1] === 'pdf' && method === 'GET' && !tail[2]) return json(this.pdfList(sessionId))
    if (tail[1] === 'pdf' && tail[2] === 'documents' && tail[3] && method === 'GET') return json(this.pdfs.get(tail[3]) ?? null)
    if (tail[1] === 'pdf' && tail.length === 2 && method === 'POST' && body) return json(await this.saveMaterial(sessionId, body, true))
    if (tail[1] === 'runs' && tail[2] && tail[3] === 'stop' && method === 'POST') return json(this.stop(sessionId, tail[2]))
    return json({ error: 'missing' }, 404)
  }

  private seed(identity: ReturnType<typeof identityFrom>) {
    const existing = this.sessions.get(SEED_SESSION_ID)
    if (existing && JSON.stringify(existing.identity) === JSON.stringify(identity)) return existing
    const session = agentSessionSchema.parse({
      sessionId: SEED_SESSION_ID, requestId: uuid(), identity, scenario: 'student-assistant',
      owner: ownerFor(identity), title: '发送动效验收', pinned: false, archived: false, deleted: false,
      state: 'ready', createdAt: now(), updatedAt: now(), readyAt: now(),
    })
    this.sessions.set(session.sessionId, session)
    this.conversations.set(session.sessionId, emptyConversation(session.sessionId))
    return session
  }

  private recover(sessionId: string, identity: ReturnType<typeof identityFrom>) {
    const session = agentSessionSchema.parse({
      sessionId, requestId: uuid(), identity, scenario: 'student-assistant', owner: ownerFor(identity),
      title: '验收试用', pinned: false, archived: false, deleted: false,
      state: 'ready', createdAt: now(), updatedAt: now(), readyAt: now(),
    })
    this.sessions.set(sessionId, session)
    this.conversations.set(sessionId, emptyConversation(sessionId))
    return session
  }

  private create(create: ReturnType<typeof createAgentSessionSchema.parse>, identity: ReturnType<typeof identityFrom>) {
    const session = agentSessionSchema.parse({
      ...create, identity, owner: ownerFor(identity), title: create.title ?? null, pinned: false, archived: false, deleted: false,
      state: 'ready', createdAt: now(), updatedAt: now(), readyAt: now(),
    })
    this.sessions.set(session.sessionId, session)
    this.conversations.set(session.sessionId, emptyConversation(session.sessionId))
    return session
  }

  private conversation(sessionId: string) {
    const value = this.conversations.get(sessionId)
    if (value) return value
    const empty = emptyConversation(sessionId)
    this.conversations.set(sessionId, empty)
    return empty
  }

  private submit(sessionId: string, input: AgentInput): AgentInputReceipt {
    const previous = this.receipts.get(input.requestId)
    if (previous) return previous.receipt
    const inputId = uuid(), turnId = uuid(), createdAt = now()
    const receipt = agentInputReceiptSchema.parse({
      requestId: input.requestId, sessionId, inputId, turnId, inputDigest: DIGEST, state: 'pending',
    })
    const turn: AgentTurn = {
      turnId, sessionId, requestId: input.requestId, trigger: 'user', originNotificationId: null,
      state: 'active', reason: '', ownerInstanceId: 'acceptance', createdAt, updatedAt: createdAt, completedAt: null,
    }
    const names = Array.isArray(input.context.attachmentNames)
      ? input.context.attachmentNames.flatMap(item => item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string'
        ? [(item as { name: string }).name] : []).slice(0, 64) : []
    const images = modelMessageImagesSchema.safeParse(input.context.messageImages).data
    const conversation = this.conversation(sessionId)
    const entry = {
      inputId, turnId, version: 1, state: 'adopted' as const, text: input.text, createdAt,
      ...(images?.length ? { images } : {}), ...(names.length ? { attachmentNames: names } : {}),
    }
    const userMessage = { messageId: inputId, turnId, inputId, role: 'user' as const, text: input.text, createdAt, state: 'settled' as const }
    this.conversations.set(sessionId, {
      ...conversation, lastSeq: conversation.lastSeq + 1, messages: [...conversation.messages, userMessage],
      turns: [...conversation.turns, turn], inputs: [...conversation.inputs, entry],
    })
    this.receipts.set(input.requestId, { input, receipt })
    const nameCount = names.length, imageCount = images?.length ?? 0
    window.setTimeout(() => this.complete(sessionId, turnId, nameCount, imageCount), 620)
    return receipt
  }

  private complete(sessionId: string, turnId: string, nameCount: number, imageCount: number) {
    const conversation = this.conversations.get(sessionId)
    const turn = conversation?.turns.find(item => item.turnId === turnId)
    if (!conversation || !turn || turn.state !== 'active') return
    const at = now()
    const received = [nameCount ? `${nameCount} 个文件` : '', imageCount ? `${imageCount} 张图片` : ''].filter(Boolean).join('、')
    const text = `本地验收回执：已收到这条消息${received ? `和${received}` : ''}。这是一条本地模拟回复，没有调用任何模型。`
    const assistant = { messageId: uuid(), turnId, role: 'assistant' as const, text, createdAt: at, state: 'settled' as const }
    this.conversations.set(sessionId, {
      ...conversation, lastSeq: conversation.lastSeq + 1, messages: [...conversation.messages, assistant],
      turns: conversation.turns.map(item => item.turnId === turnId ? { ...item, state: 'completed' as const, updatedAt: at, completedAt: at } : item),
    })
  }

  private stop(sessionId: string, turnId: string) {
    const conversation = this.conversation(sessionId), turn = conversation.turns.find(item => item.turnId === turnId)
    if (!turn) return { error: 'missing' }
    const at = now()
    const next = { ...turn, state: 'stopped' as const, updatedAt: at, completedAt: at }
    this.conversations.set(sessionId, { ...conversation, turns: conversation.turns.map(item => item.turnId === turnId ? next : item) })
    return next
  }

  private materialList(sessionId: string) {
    return [...this.materials.values()].filter(item => item.scope.sessionId === sessionId)
  }

  private pdfList(sessionId: string) {
    return [...this.pdfs.values()].filter(item => item.scope.sessionId === sessionId)
  }

  private async saveMaterial(sessionId: string, body: Record<string, unknown>, pdf: boolean): Promise<Material | PdfMaterial> {
    const name = String(body.name ?? (pdf ? '验收资料.pdf' : '验收资料.md'))
    const dataBase64 = String(body.dataBase64 ?? '')
    const hash = await digest(dataBase64)
    const requestId = String(body.requestId ?? uuid())
    if (pdf) {
      const value = sessionPdfDocumentSchema.parse({
        documentId: body.documentId ?? uuid(), requestId, name, sha256: hash.sha256, byteLength: hash.byteLength,
        state: 'ready', pageCount: 1, pageLabels: ['1'], scope: { kind: 'session', sessionId },
      })
      this.pdfs.set(value.documentId, value)
      return value
    }
    const materialId = String(body.materialId ?? uuid())
    const at = now()
    const value = sessionPersonalMaterialSchema.parse({
      materialId, requestId, name, mediaType: body.mediaType === 'text/markdown' ? 'text/markdown' : 'text/plain',
      currentVersion: 1, createdAt: at, removedAt: null, scope: { kind: 'session', sessionId },
      versions: [{ materialId, version: 1, requestId, name, mediaType: body.mediaType === 'text/markdown' ? 'text/markdown' : 'text/plain',
        sha256: hash.sha256, byteLength: hash.byteLength, createdAt: at }],
    })
    this.materials.set(requestId, value)
    return value
  }
}

function installBadge() {
  if (document.querySelector('.acceptance-badge')) return
  const badge = document.createElement('div')
  badge.className = 'acceptance-badge'
  badge.setAttribute('role', 'status')
  badge.textContent = '验收试用 · 本地模拟，不调用模型'
  document.body.append(badge)
}

export function installAcceptanceMode() {
  if (!import.meta.env.DEV) return
  const installed = window as Window & { __xjAcceptanceInstalled?: boolean }
  if (installed.__xjAcceptanceInstalled) return
  installed.__xjAcceptanceInstalled = true
  const url = new URL(location.href)
  if (!url.searchParams.has('view')) url.searchParams.set('view', 'agent')
  if (!url.searchParams.has('space')) url.searchParams.set('space', 'personal')
  if (!url.searchParams.has('student-preview')) url.searchParams.set('student-preview', '1')
  if (!url.searchParams.has('session')) url.searchParams.set('session', SEED_SESSION_ID)
  history.replaceState(history.state, '', url)
  const backend = new AcceptanceBackend()
  const nativeFetch = window.fetch.bind(window)
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => backend.fetch(input, init, nativeFetch)) as typeof fetch
  ;(window as unknown as { __xjAcceptanceUpload?: (route: string, body: unknown,
    onProgress: (percent: number) => void) => Promise<unknown> }).__xjAcceptanceUpload =
    (route, body, onProgress) => backend.upload(route, body, onProgress)
  installBadge()
}
