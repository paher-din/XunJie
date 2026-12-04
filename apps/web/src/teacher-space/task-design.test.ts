import { afterEach, expect, it, vi } from 'vitest'
import { designError, draftUpload, emptyDraftFields, normalizeDraft, TaskDesignClient,
  uploadDraftFile, UPLOAD_CHUNK_SIZE } from './task-design'
import type { SessionSubject } from '../product/agent-sessions'

afterEach(() => vi.unstubAllGlobals())

const subject = { identity: { environmentId: 'environment', spaceId: 'school', principalId: 'teacher' },
  spaceKey: 'connection', namespace: 'namespace' } as SessionSubject

it('sends commands through the identity-aware learning endpoint', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify([]), { status: 200 }))
  vi.stubGlobal('fetch', fetcher)
  await new TaskDesignClient(subject, 'course').request({ action: 'roster' })
  expect(fetcher).toHaveBeenCalledWith('/api/learning/teacher-task-design', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ courseId: 'course', command: { action: 'roster' } }),
    headers: expect.objectContaining({ 'x-xj-expected-subject': 'environment.school.teacher', 'x-xj-space': 'connection' }),
  }))
})

it('reports an unsupported published-design action as a service version mismatch', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'invalid' }), { status: 400 })))
  const client = new TaskDesignClient(subject, 'course')
  await expect(client.request({ action: 'releaseDesign', taskId: 'task' }))
    .rejects.toMatchObject({ code: 'incompatible' })
  expect(designError({ code: 'incompatible' })).toBe('当前学校服务版本与任务设计不兼容，请更新服务后重试。')
  expect(designError({ code: 'invalid' })).toBe('内容或发布设置不符合要求，请检查后重试。')
})

it('identifies a rejected valid feedback command and reuses its request ID after the school is updated', async () => {
  const requests: string[] = []
  const review = { text: '计数正确。', state: 'feedback', revisionRequested: false, revision: 1, reviewedAt: new Date().toISOString() }
  let updated = false
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)).command.requestId)
    return updated ? Response.json(review) : Response.json({ error: 'invalid' }, { status: 400 })
  }))
  const client = new TaskDesignClient(subject, crypto.randomUUID())
  const command = { action: 'sendFeedback', submissionId: crypto.randomUUID(), expectedRevision: 0,
    text: review.text, state: review.state, revisionRequested: false }
  await expect(client.mutate({ ...command, text: '' })).rejects.toMatchObject({ code: 'invalid' })
  await expect(client.mutate(command)).rejects.toMatchObject({ code: 'incompatible' })
  updated = true
  await expect(client.mutate(command)).resolves.toEqual(review)
  expect(requests[2]).toBe(requests[1])
})

it('keeps legacy fields and material while making the optional checklist editable', () => {
  const fields = { ...emptyDraftFields(), publicMaterials: [{ title: '讲义', text: '内容' }] }
  const { checklist: _unused, ...legacy } = fields
  const draft = normalizeDraft({ draftId: 'draft', courseId: 'course', revision: 1, updatedAt: '', fields: legacy as typeof fields })
  expect(draft.fields).toMatchObject({ checklist: [], publicMaterials: [{ title: '讲义', text: '内容' }] })
})

it('uploads sequential chunks and retries an unacknowledged chunk with the same request ID', async () => {
  const file = new File([new Uint8Array(UPLOAD_CHUNK_SIZE + 5)], '材料.pdf', { type: 'application/pdf' })
  const item = draftUpload(file)
  const calls: Record<string, unknown>[] = []
  let fail = true
  const client = { request: vi.fn(async (command: Record<string, unknown>) => {
    calls.push(command)
    if (command.offset === UPLOAD_CHUNK_SIZE && fail) { fail = false; throw new Error('lost response') }
    return command.complete ? { offset: file.size, material: { title: file.name, assetId: 'asset' } } : { offset: UPLOAD_CHUNK_SIZE }
  }) } as unknown as TaskDesignClient
  await expect(uploadDraftFile(client, 'draft', item, () => {})).rejects.toThrow()
  expect(item.offset).toBe(UPLOAD_CHUNK_SIZE)
  const result = await uploadDraftFile(client, 'draft', item, () => {})
  expect(result).toMatchObject({ assetId: 'asset' })
  expect(calls.map(call => [call.offset, call.complete])).toEqual([[0, false], [UPLOAD_CHUNK_SIZE, true], [UPLOAD_CHUNK_SIZE, true]])
  expect(calls[1]?.requestId).toBe(calls[2]?.requestId)
  expect(Buffer.from(calls[0]?.contentBase64 as string, 'base64')).toHaveLength(UPLOAD_CHUNK_SIZE)
})
