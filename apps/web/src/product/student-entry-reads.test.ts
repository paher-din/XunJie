// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { StudentEntryReads } from './student-entry-reads'

const identity = { kind: 'personal' as const, name: '学生', environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID() }
const subject = { namespace: 'fixture', spaceKey: 'personal', identity }
const verified = { profile: 'local', clientNamespace: subject.namespace, identities: [{ key: 'personal', identity }], account: null }
const fallback = () => Promise.resolve(Response.json('fresh'))

afterEach(() => { vi.unstubAllGlobals(); history.replaceState(null, '', '/') })

it('keeps a pending home read available to the live page and hands off an arrived list only once', async () => {
  let deliver!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { deliver = resolve })
  const request = vi.fn((url: string) => url.endsWith('/context') ? Promise.resolve(Response.json(verified)) : pending)
  vi.stubGlobal('fetch', request)
  const entry = new StudentEntryReads(), path = 'activities?view=home'
  entry.start(new URL(location.href))
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  expect(entry.takeReady(path, subject)).toBeUndefined()
  deliver(Response.json('projects'))
  await pending
  const list = await entry.takeReady(path, subject)
  expect(await list?.json()).toBe('projects')
  expect(entry.takeReady(path, subject)).toBeUndefined()
  expect(await (await entry.fetch(path, subject, fallback)).json()).toBe('fresh')
})

it('shares each verified first read once and sends the expected subject to the owner', async () => {
  const session = crypto.randomUUID()
  history.replaceState(null, '', '/?view=agent&session=' + session)
  const path = 'agent-sessions/' + session + '/conversation?after=0&history=recent'
  const request = vi.fn(async (url: string) => Response.json(url.endsWith('/context') ? verified : 'history'))
  vi.stubGlobal('fetch', request)
  const entry = new StudentEntryReads()
  entry.start(new URL(location.href))
  await expect((await entry.fetch('context', undefined, fallback)).json()).resolves.toEqual(verified)
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  expect(request).toHaveBeenLastCalledWith('/api/learning/' + path, expect.objectContaining({ headers: expect.objectContaining({
    'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.'), 'x-xj-agent-contract': '3',
  }) }))
  await expect((await entry.fetch(path, subject, fallback)).json()).resolves.toBe('history')
  await expect((await entry.fetch(path, subject, fallback)).json()).resolves.toBe('fresh')
})

it('discards a warm list after an identity change and skips bound or read-only routes', async () => {
  const request = vi.fn(async (url: string) => Response.json(url.endsWith('/context') ? verified : 'old'))
  vi.stubGlobal('fetch', request)
  const entry = new StudentEntryReads()
  entry.start(new URL(location.href))
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  await expect((await entry.fetch('activities?view=home', { ...subject, identity: { ...identity, principalId: crypto.randomUUID() } }, fallback)).json()).resolves.toBe('fresh')
  for (const context of [{ ...verified, account: { key: 'school' } }, { ...verified, readOnly: true }]) {
    request.mockClear().mockResolvedValue(Response.json(context))
    const next = new StudentEntryReads()
    next.start(new URL(location.href))
    await (await next.fetch('context', undefined, fallback)).json()
    expect(request).toHaveBeenCalledTimes(1)
  }
})
