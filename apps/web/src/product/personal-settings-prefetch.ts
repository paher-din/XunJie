import { z } from 'zod'
import { modelAttemptSchema, modelProviderSchema, type ModelAttempt, type ModelProvider } from '@xunjie/contracts/model-connections'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { skillCatalogSchema, skillCatalogCacheKey } from './skills'
import { learningSubjectRequest } from './learningTransport'
import type { LearningReadCache } from './learning-read-cache'
import { modelSettingsCachePath } from './model-settings-cache'

type PrefetchInput = {
  identity: SpaceIdentity
  spaceKey: string
  namespace: string
  cache: LearningReadCache
  teacher?: boolean
}
type ModelSettingsSnapshot = { providers: ModelProvider[]; attempts: ModelAttempt[] }

/**
 * Warm the two settings panes as soon as the settings surface opens. Both reads
 * are opt-in cache warmers: a failure stays silent here and the pane's own read
 * exposes the recoverable error if the user opens it.
 */
export async function prefetchPersonalSettings({ identity, spaceKey, namespace, cache, teacher = false }: PrefetchInput) {
  const modelRequest = async (route: string) => {
    const response = await fetch('/api/learning/models/' + route, {
      method: 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(35000),
      headers: {
        'content-type': 'application/json', 'x-xj-space': spaceKey, 'x-xj-namespace': namespace,
        ...(teacher ? { 'x-xj-teacher-agent': '1' } : {}),
        'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.'),
      },
    })
    const value: unknown = await response.json()
    if (!response.ok) throw new Error('Model settings prefetch failed.')
    return value
  }

  await Promise.allSettled([
    (async () => {
      const path = modelSettingsCachePath(namespace, identity)
      // A confirmed snapshot already paints the model pane; its own visit revalidates it.
      if (cache.peek<ModelSettingsSnapshot>(spaceKey, path)) return
      let attempts: ModelAttempt[] | undefined
      const providerRead = modelRequest('providers').then(value => {
        const providers = z.array(modelProviderSchema).parse(value)
        // Providers paint the pane; publish them before waiting for slower test history.
        if (!cache.peek<ModelSettingsSnapshot>(spaceKey, path))
          cache.set(spaceKey, path, { providers, attempts: attempts ?? [] })
        return providers
      })
      const attemptsRead = modelRequest('checks').then(value => {
        attempts = z.array(modelAttemptSchema).parse(value)
        const current = cache.peek<ModelSettingsSnapshot>(spaceKey, path)
        if (current) cache.set(spaceKey, path, { providers: current.providers, attempts })
        return attempts
      })
      await Promise.all([providerRead, attemptsRead])
    })(),
    cache.read(spaceKey, skillCatalogCacheKey(namespace, identity), async () =>
      skillCatalogSchema.parse(await learningSubjectRequest(identity, spaceKey, namespace, 'skills',
        undefined, undefined, undefined, teacher)), { maxAgeMs: 30000 }),
  ])
}
