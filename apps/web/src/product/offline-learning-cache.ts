import { z } from 'zod'
import { activitySchema, type LearningActivity } from '@xunjie/contracts/learning-data'
import { courseReleaseSchema, type CourseRelease } from '@xunjie/contracts/courses'
import { spaceIdentitySchema, type SpaceIdentity } from '@xunjie/contracts/spaces'

const contextSchema = z.object({
  clientNamespace: z.string().regex(/^[a-z0-9._-]+$/i),
  profile: z.string().min(1),
  readOnly: z.boolean().optional(),
  deviceOcr: z.boolean().optional(),
  identities: z.array(z.object({ key: z.string().min(1), identity: spaceIdentitySchema }).strict()),
  account: z.object({
    key: z.string().min(1),
    accountName: z.string(),
    schoolName: z.string(),
  }).strict().nullable().optional(),
}).strict()

export type OfflineProductContext = z.infer<typeof contextSchema>
type StoredActivity = { savedAt: string; activity: LearningActivity }
type StoredRelease = { savedAt: string; release: CourseRelease; materialsSynced?: true }

const contextKey = 'xj.offline-context.v2'
function identityScope(identity: SpaceIdentity) {
  return [identity.kind, identity.environmentId, identity.spaceId, identity.principalId].join('.')
}
const activityPrefix = (namespace: string, spaceKey: string, identity: SpaceIdentity) =>
  `xj.offline-activity.v2:${encodeURIComponent(namespace)}:${encodeURIComponent(spaceKey)}:${identityScope(identity)}:`
const releasePrefix = (namespace: string, spaceKey: string, identity: SpaceIdentity) =>
  `xj.offline-release.v2:${encodeURIComponent(namespace)}:${encodeURIComponent(spaceKey)}:${identityScope(identity)}:`
const activityKey = (namespace: string, spaceKey: string, identity: SpaceIdentity, activityId: string) =>
  activityPrefix(namespace, spaceKey, identity) + encodeURIComponent(activityId)
const releaseKey = (namespace: string, spaceKey: string, identity: SpaceIdentity, releaseId: string) =>
  releasePrefix(namespace, spaceKey, identity) + encodeURIComponent(releaseId)

function savedAt(value: unknown) {
  if (!value || typeof value !== 'object' || typeof (value as { savedAt?: unknown }).savedAt !== 'string') return 0
  const parsed = Date.parse((value as { savedAt: string }).savedAt)
  return Number.isFinite(parsed) ? parsed : 0
}

function prune(prefix: string, keep: number) {
  const entries: { key: string; savedAt: number }[] = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (!key?.startsWith(prefix)) continue
    try { entries.push({ key, savedAt: savedAt(JSON.parse(localStorage.getItem(key) ?? 'null')) }) }
    catch { entries.push({ key, savedAt: 0 }) }
  }
  entries.sort((left, right) => right.savedAt - left.savedAt)
  for (const entry of entries.slice(keep)) localStorage.removeItem(entry.key)
}

function write(key: string, value: unknown, prefix: string, keep: number) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    prune(prefix, keep)
  } catch { /* Reading remains available for this session when storage is unavailable. */ }
}

export function readOfflineContext(): OfflineProductContext | null {
  try {
    const parsed = contextSchema.safeParse(JSON.parse(localStorage.getItem(contextKey) ?? 'null'))
    return parsed.success && parsed.data.profile === 'local' ? parsed.data : null
  } catch { return null }
}

export function writeOfflineContext(value: OfflineProductContext) {
  if (value.profile !== 'local') { clearOfflineContext(); return }
  try { localStorage.setItem(contextKey, JSON.stringify(contextSchema.parse(value))) }
  catch { /* The connected response remains authoritative. */ }
}

export function clearOfflineContext() {
  try { localStorage.removeItem(contextKey) }
  catch { /* No persisted context remains readable. */ }
}

/** Remove every non-material cache entry owned by this client namespace. */
export function clearOfflineLearning(namespace: string) {
  const encoded = encodeURIComponent(namespace)
  const prefixes = [
    contextKey,
    `xj.offline-activity.v2:${encoded}:`,
    `xj.offline-release.v2:${encoded}:`,
  ]
  try {
    const remove: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (!key) continue
      if (prefixes.some(prefix => key.startsWith(prefix))
        || key.startsWith('xj.course-catalog.v1:') && key.includes(namespace)) remove.push(key)
    }
    for (const key of remove) localStorage.removeItem(key)
  } catch { /* Unavailable storage has no readable cache to clear. */ }
}

export function readOfflineActivity(namespace: string, spaceKey: string, identity: SpaceIdentity, activityId: string): LearningActivity | null {
  try {
    const raw = JSON.parse(localStorage.getItem(activityKey(namespace, spaceKey, identity, activityId)) ?? 'null') as
      Partial<StoredActivity> | null
    if (!raw || typeof raw.savedAt !== 'string') return null
    const activity = activitySchema.parse(raw.activity)
    return identityScope(activity.identity) === identityScope(identity) && activity.activityId === activityId ? activity : null
  } catch { return null }
}

export function writeOfflineActivity(namespace: string, spaceKey: string, activity: LearningActivity) {
  const parsed = activitySchema.parse(activity)
  write(activityKey(namespace, spaceKey, parsed.identity, parsed.activityId),
    { savedAt: new Date().toISOString(), activity: parsed } satisfies StoredActivity,
    activityPrefix(namespace, spaceKey, parsed.identity), 80)
}

export function listOfflineActivities(namespace: string, spaceKey: string, identity: SpaceIdentity): LearningActivity[] {
  const prefix = activityPrefix(namespace, spaceKey, identity)
  const entries: { savedAt: number; activity: LearningActivity }[] = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (!key?.startsWith(prefix)) continue
    try {
      const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as StoredActivity | null
      if (!raw || !Number.isFinite(Date.parse(raw.savedAt))) continue
      const activity = activitySchema.parse(raw.activity)
      if (key === activityKey(namespace, spaceKey, identity, activity.activityId)
        && identityScope(activity.identity) === identityScope(identity)) entries.push({ savedAt: Date.parse(raw.savedAt), activity })
    } catch { /* Ignore one damaged snapshot without hiding the remaining local activities. */ }
  }
  return entries.sort((left, right) => right.savedAt - left.savedAt).map(entry => entry.activity)
}

export function readOfflineRelease(namespace: string, spaceKey: string, identity: SpaceIdentity, releaseId: string): CourseRelease | null {
  try {
    const raw = JSON.parse(localStorage.getItem(releaseKey(namespace, spaceKey, identity, releaseId)) ?? 'null') as
      Partial<StoredRelease> | null
    if (!raw || typeof raw.savedAt !== 'string') return null
    const release = courseReleaseSchema.parse(raw.release)
    return release.releaseId === releaseId ? release : null
  } catch { return null }
}

export function writeOfflineRelease(namespace: string, spaceKey: string, identity: SpaceIdentity, release: CourseRelease) {
  const parsed = courseReleaseSchema.parse(release)
  const key = releaseKey(namespace, spaceKey, identity, parsed.releaseId)
  const materialsSynced = offlineReleaseSynced(namespace, spaceKey, identity, parsed)
  write(key, { savedAt: new Date().toISOString(), release: parsed, ...(materialsSynced ? { materialsSynced: true } : {}) } satisfies StoredRelease,
    releasePrefix(namespace, spaceKey, identity), 120)
}

export function offlineReleaseSynced(namespace: string, spaceKey: string, identity: SpaceIdentity, release: Pick<CourseRelease, 'releaseId' | 'contentDigest'>) {
  try {
    const raw = JSON.parse(localStorage.getItem(releaseKey(namespace, spaceKey, identity, release.releaseId)) ?? 'null') as StoredRelease | null
    return raw?.materialsSynced === true && raw.release.contentDigest === release.contentDigest
  } catch { return false }
}

export function setOfflineReleaseSynced(namespace: string, spaceKey: string, identity: SpaceIdentity, releaseId: string, synced: boolean) {
  const key = releaseKey(namespace, spaceKey, identity, releaseId)
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as StoredRelease | null
    if (!raw) return false
    raw.materialsSynced = synced ? true : undefined
    localStorage.setItem(key, JSON.stringify(raw))
    return synced
  } catch { return false }
}
