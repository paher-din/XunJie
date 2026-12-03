import { beforeEach, expect, it, vi } from 'vitest'
import { AgentSessionsClient, SessionOutbox, createInitialSessionRead, mergeAgentConversation, workspaceCard, createSessionActionReceiver } from './agent-sessions'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import type { AgentConversation } from '@xunjie/contracts/agent-service'

const id = () => crypto.randomUUID()
const actor = { environmentId: id(), spaceId: id(), principalId: id(), kind: 'personal' as const, name: '学生' }
const owner = { version: 1 as const, connectionId: id(), installationId: id(), target: { environmentId: id(), serviceId: id(),
  unit: 'teaching-agent' as const, endpoint: 'https://agent.example.test', protocolVersion: 1 as const, capabilities: ['agent.sessions.v3'] } }
const target = { environmentId: actor.environmentId, serviceId: id(), version: 1 as const }
let sessions: Map<string, AgentSession>, inputs: Map<string, any>, calls: { path: string; body?: any }[], loseReply: boolean, receiptOffline: boolean
const storage = () => { const map = new Map<string, string>(); return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value) }, removeItem: (key: string) => { map.delete(key) } } }
beforeEach(() => {
  sessions = new Map(); inputs = new Map(); calls = []; loseReply = false; receiptOffline = false
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit = {}) => {
    expect(new Headers(options.headers).get('x-xj-agent-contract')).toBe('3')
    expect(new Headers(options.headers).get('x-xj-expected-subject')).toBe([actor.environmentId, actor.spaceId, actor.principalId].join('.'))
    const path = url.replace('/api/learning/', ''), body = options.body ? JSON.parse(String(options.body)) : undefined
    calls.push({ path, body })
    const respond = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
    const start = path === 'agent-sessions/start' ? body : null
    const submit = (input: any) => {
      const receipt = { requestId: input.requestId, sessionId: input.sessionId, inputId: id(), turnId: id(), inputDigest: 'a'.repeat(64) }
      inputs.set(input.requestId, { receipt, input })
      if (loseReply) { loseReply = false; throw new Error('lost ACK') }
      return receipt
    }
    if (start || path === 'agent-sessions' && body || path === 'agent-sessions/workspace') {
      const create = start?.create ?? body, sessionId = create.sessionId ?? id(), now = new Date().toISOString()
      const value: AgentSession = { sessionId, requestId: create.requestId ?? id(), identity: actor, owner,
        scenario: create.activityId ? 'workspace-assistant' : 'student-assistant', ...(create.activityId ? { workspace: create } : {}),
        title: create.title ?? null, pinned: false, archived: false, deleted: false, state: 'ready', createdAt: now, updatedAt: now, readyAt: now }
      sessions.set(sessionId, value)
      return respond(start ? { session: value, receipt: submit(start.input) } : value)
    }
    const parts = path.split('/'), sessionId = parts[1]!
    if (parts.length === 2) return sessions.has(sessionId) ? respond(sessions.get(sessionId)) : respond({ error: 'missing' }, 404)
    if (parts[2] === 'requests') {
      if (receiptOffline) throw new Error('receipt offline')
      return respond(inputs.get(parts[3]!) ?? null)
    }
    if (parts[2] === 'inputs' && body) return respond(submit(body))
    throw new Error('Unexpected endpoint ' + path)
  }))
})
it('shares the first route read with the mounted conversation, then refreshes from the live cursor', async () => {
  const client = new AgentSessionsClient({ identity: actor, spaceKey: 'personal', namespace: 'browser' })
  const sessionId = id()
  const snapshot: AgentConversation = { sessionId, lastSeq: 7, turns: [], questions: [], inputs: [], tools: [], workspaces: [], messages: [] }
  const fetchConversation = vi.spyOn(client, 'conversation').mockResolvedValue(snapshot)
  const visit = createInitialSessionRead(client, sessionId)
  visit.preload()
  visit.preload()
  await expect(visit.read(0)).resolves.toBe(snapshot)
  visit.preload()
  await visit.read(7)
  expect(fetchConversation.mock.calls).toEqual([[sessionId], [sessionId, 7]])
})

it('recovers a failed initial read and discards an old response when reopening a session', async () => {
  const client = new AgentSessionsClient({ identity: actor, spaceKey: 'personal', namespace: 'browser' })
  const sessionId = id()
  const snapshot: AgentConversation = { sessionId, lastSeq: 1, turns: [], questions: [], inputs: [], tools: [], workspaces: [], messages: [] }
  const fetchConversation = vi.spyOn(client, 'conversation').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(snapshot)
  const first = createInitialSessionRead(client, sessionId)
  first.preload()
  await Promise.resolve()
  await expect(first.read(0)).resolves.toBe(snapshot)
  vi.useFakeTimers()
  try {
    const second = createInitialSessionRead(client, sessionId)
    second.preload()
    await Promise.resolve()
    vi.advanceTimersByTime(2000)
    const updated = { ...snapshot, lastSeq: 9 }
    fetchConversation.mockResolvedValueOnce(updated)
    await expect(second.read(0)).resolves.toBe(updated)
  } finally { vi.useRealTimers() }
})

it('keeps fetched pages through disconnect, appends and edits, and validates every returned session', async () => {
  const client = new AgentSessionsClient({ identity: actor, spaceKey: 'personal', namespace: 'browser' })
  const sessionId = id(), turnId = id(), at = new Date().toISOString()
  let revision = 1, offline = false, wrongSession = false
  const messages: AgentConversation['messages'] = Array.from({ length: 100 }, (_, i) => ({
    messageId: 'msg-' + i, role: 'assistant', turnId, state: 'settled', createdAt: at, text: '内容' + i }))
  const tags = ['a'.repeat(22), 'b'.repeat(22), 'c'.repeat(22)]
  const value = (rows: typeof messages) => ({ reset: true, sessionId: wrongSession ? id() : sessionId, lastSeq: revision,
    messages: rows, inputs: [], turns: [], tools: [], questions: [], workspaces: [] })
  const pageReads: number[] = []
  const request = vi.spyOn(client, 'request').mockImplementation(async route => {
    const query = new URLSearchParams(route!.split('?')[1])
    if (query.get('history') === 'recent') return query.get('known') === String(revision)
      ? { unchanged: true, sessionId, lastSeq: revision }
      : { roles: 'a'.repeat(messages.length), tags: [...tags], conversation: value(messages.slice(-40)) }
    const page = Number(query.get('page'))
    pageReads.push(page)
    if (offline) throw new Error('offline')
    return { page, tag: tags[page], conversation: value(messages.slice(page * 40, page * 40 + 40)) }
  })
  const visit = createInitialSessionRead(client, sessionId, true)
  visit.preload()
  const tail = await visit.read(0)
  expect(tail.messages).toHaveLength(40)
  expect(pageReads).toEqual([])
  expect(request).toHaveBeenCalledTimes(1)
  offline = true
  await expect(visit.history!.earlier(0)).rejects.toThrow('offline')
  expect(await visit.read(1)).toBe(tail)
  offline = false
  wrongSession = true
  await expect(visit.history!.preview(0)).rejects.toThrow()
  wrongSession = false
  expect((await visit.history!.earlier(0))?.messages).toEqual(messages)
  messages.push({ ...messages[0]!, messageId: 'appended', text: '新答案' })
  tags[2] = 'd'.repeat(22)
  revision++
  pageReads.length = 0
  expect((await visit.read(1)).messages).toEqual(messages)
  expect(pageReads).toEqual([])
  messages[0] = { ...messages[0]!, text: '修订' }
  tags[0] = 'e'.repeat(22)
  revision++
  expect((await visit.read(2)).messages).toEqual(messages)
  expect(pageReads).toEqual([0])
})

it('requests teacher sessions only for the selected course and rejects a mismatched result', async () => {
  const identity = { ...actor, kind: 'school' as const }, courseId = id(), now = new Date().toISOString()
  const saved: AgentSession = { identity, courseId, sessionId: id(), requestId: id(), owner, scenario: 'teacher-assistant',
    title: null, pinned: false, archived: false, deleted: false, state: 'ready', createdAt: now, updatedAt: now, readyAt: now }
  const fetchCourse = vi.fn(async () => new Response(JSON.stringify({ items: [saved] })))
  vi.stubGlobal('fetch', fetchCourse)
  const client = new AgentSessionsClient({ identity, spaceKey: 'school', namespace: 'browser' })
  expect(await client.listTeacherCourse(courseId)).toEqual([saved])
  expect(fetchCourse).toHaveBeenCalledWith('/api/learning/agent-sessions?courseId=' + courseId, expect.anything())
  await expect(client.listTeacherCourse(id())).rejects.toThrow('会话不属于当前任教课程。')
})
it('ordinary first questions take one request; a lost ACK survives reconstruction and queries the original input before any resend', async () => {
  const client = new AgentSessionsClient({ identity: actor, spaceKey: 'personal', namespace: 'browser' }), store = storage()
  const first = new SessionOutbox(client, store)
  const pending = first.begin('什么是递归？')
  loseReply = true
  receiptOffline = true
  await expect(first.deliverStart()).rejects.toThrow()
  expect(calls.map(call => call.path)).toEqual(['agent-sessions/start', 'agent-sessions/' + pending.input.sessionId,
    'agent-sessions/' + pending.input.sessionId + '/requests/' + pending.input.requestId])
  receiptOffline = false
  const restored = new SessionOutbox(client, store)
  expect(restored.start()).toEqual(pending)
  const result = await restored.deliverStart()
  expect(result.session.sessionId).toBe(pending.create.sessionId)
  expect(restored.start()).toBeNull()
  expect(calls.filter(call => call.body)).toHaveLength(1)
  expect(calls.filter(call => call.path === 'activities')).toHaveLength(0)
  expect(calls.at(-1)!.path).toBe(`agent-sessions/${result.session.sessionId}/requests/${pending.input.requestId}`)
})
it('workspace inputs retain the actual ActionInput in context and never reuse the home session identity', async () => {
  const client = new AgentSessionsClient({ identity: actor, spaceKey: 'personal', namespace: 'browser' }), outbox = new SessionOutbox(client, storage())
  const home = await outbox.deliverStart(outbox.begin('普通问答'))
  const activityId = id(), workspace = await client.workspace(activityId, target)
  expect(workspace.sessionId).not.toBe(home.session.sessionId)
  const action = { requestId: id(), scope: { ...actor, activityId }, draft: { question: '分析当前作品' } }
  const input = { requestId: action.requestId, sessionId: workspace.sessionId, text: '分析当前作品', delivery: 'steering' as const, context: { action } }
  await outbox.send(input)
  expect(inputs.get(action.requestId).input.context.action).toEqual(action)
  expect(calls.find(call => call.path === 'agent-sessions/workspace')!.body).toEqual({ activityId, target })
})
it('incremental reads retain prior messages and update streaming messages by stable identity without duplicating workspace cards', () => {
  const sessionId = id(), turnId = id(), messageId = id(), toolCallId = id()
  const base = { sessionId, lastSeq: 2, messages: [{ messageId, turnId, role: 'assistant', text: '递', createdAt: '2026-11-13T00:00:00Z', state: 'streaming' }],
    turns: [], questions: [], inputs: [], tools: [], workspaces: [] } as unknown as AgentConversation
  const next = { ...base, lastSeq: 3, messages: [{ ...base.messages[0]!, text: '递归', state: 'settled' }],
    workspaces: [{ toolCallId, turnId, workspace: { activityId: id(), title: '递归练习', target } }] } as AgentConversation
  const merged = mergeAgentConversation(base, next)
  expect(merged.messages).toHaveLength(1); expect(merged.messages[0]!.text).toBe('递归')
  expect(mergeAgentConversation(merged, { ...next, messages: [], workspaces: [] }).messages).toHaveLength(1)
  expect(mergeAgentConversation(merged, { ...next, messages: [], workspaces: [] }).workspaces).toHaveLength(1)
  expect(mergeAgentConversation(merged, base)).toBe(merged)
  expect(workspaceCard(next.workspaces[0]!.workspace)?.title).toBe('递归练习')
  expect(workspaceCard({ title: '模型声称创建成功' })).toBeNull()
})

it('the reliable workspace receiver sends complete protected ActionInput bytes and confirms the same authority on retry', async () => {
  vi.stubGlobal('localStorage', storage())
  const client = new AgentSessionsClient({ identity: actor, spaceKey: 'personal', namespace: 'browser' })
  const activityId = id(), session = await client.workspace(activityId, target), receiver = createSessionActionReceiver(client, session)
  const action = { requestId: id(), scope: { environmentId: actor.environmentId, spaceId: actor.spaceId, principalId: actor.principalId, activityId }, receiver: receiver.identity,
    draft: { token: 'fixed-draft', question: '检查当前作品', references: [], bases: [] },
    works: [{ objectId: id(), contentId: id(), name: 'main.py', encoding: 'utf8' as const, kind: 'code' as const, mediaType: 'text/x-python', value: 'print(42)' }], evidence: [] }
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(action))))).map(value => value.toString(16).padStart(2, '0')).join('')
  const receipt = await receiver.accept(action, digest)
  expect(inputs.get(action.requestId).input.context.action).toEqual(action)
  expect(inputs.get(action.requestId).input.text).toBe(action.draft.question)
  expect(await receiver.query(action.requestId, digest)).toEqual(receipt)
  await expect(receiver.accept({ ...action, scope: { ...action.scope, activityId: id() } }, digest)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(receiver.query(action.requestId, 'b'.repeat(64))).rejects.toMatchObject({ code: 'identity-conflict' })
})
it('settles retained streaming text when the turn stops without a final assistant event and keeps its original message position', () => {
  const sessionId = id(), turnId = id(), createdAt = '2026-11-13T00:00:00.000Z'
  const turn = { turnId, sessionId, requestId: id(), trigger: 'user' as const, originNotificationId: null, state: 'active' as const, reason: '',
    ownerInstanceId: 'local', createdAt, updatedAt: createdAt, completedAt: null }
  const original: AgentConversation = { sessionId, lastSeq: 3, turns: [turn], questions: [], tools: [], workspaces: [],
    messages: [{ messageId: 'assistant:' + id(), turnId, role: 'assistant', text: '已有半段回答', createdAt, state: 'streaming' }], inputs: [] }
  const more = mergeAgentConversation(original, { ...original, lastSeq: 4, messages: [{ ...original.messages[0]!, text: '已有半段回答，继续', createdAt: '2026-11-13T00:00:02.000Z' }] })
  expect(more.messages[0]!.createdAt).toBe(createdAt)
  const stopped = mergeAgentConversation(more, { ...more, lastSeq: 5, messages: [], turns: [{ ...turn, state: 'stopped', reason: 'student-stop', completedAt: createdAt }] })
  expect(stopped.messages[0]).toMatchObject({ text: '已有半段回答，继续', state: 'stopped', createdAt })
})
