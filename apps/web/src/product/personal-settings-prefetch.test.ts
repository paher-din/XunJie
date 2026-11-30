// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://settings.invalid","pretendToBeVisual":true}
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { LearningReadCache } from './learning-read-cache'
import { prefetchPersonalSettings } from './personal-settings-prefetch'
import { modelSettingsCachePath } from './model-settings-cache'
import { skillCatalogCacheKey } from './skills'

const identity: SpaceIdentity = { environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(),
  principalId: crypto.randomUUID(), kind: 'personal', name: '测试用户' }
const reply = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })

afterEach(() => { vi.unstubAllGlobals() })

describe('personal settings prefetch', () => {
  it('warms the model and skill cache with the same keys their panes read', async () => {
    const calls: { path: string; headers: HeadersInit | undefined }[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ path: String(input), headers: init?.headers })
      if (String(input).endsWith('/models/providers') || String(input).endsWith('/models/checks')) return reply([])
      return reply({ skills: [], selections: [] })
    }))
    const cache = new LearningReadCache()
    await prefetchPersonalSettings({ identity, spaceKey: 'personal', namespace: 'test', cache })

    expect(cache.peek('personal', modelSettingsCachePath('test', identity))).toEqual({ providers: [], attempts: [] })
    expect(cache.peek('personal', skillCatalogCacheKey('test', identity))).toEqual({ skills: [], selections: [] })
    expect(calls.map(call => call.path).sort()).toEqual([
      '/api/learning/models/checks', '/api/learning/models/providers', '/api/learning/skills',
    ])
  })

  it('uses the teacher header when the teacher surface opens settings', async () => {
    const headers: HeadersInit[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      headers.push(init?.headers ?? {})
      return reply([])
    }))
    await prefetchPersonalSettings({ identity, spaceKey: 'school', namespace: 'school', cache: new LearningReadCache(), teacher: true })
    for (const value of headers) expect(new Headers(value).get('x-xj-teacher-agent')).toBe('1')
  })
})
