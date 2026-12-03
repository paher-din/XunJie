import { activitySchema, type LearningActivity } from '@xunjie/contracts/learning-data'
import { courseReleaseSchema, type CourseRelease } from '@xunjie/contracts/courses'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { listStoredActivities, offlineReleaseSynced, readStoredActivity, releaseKey, releasePrefix, writeOfflineEntry,
  writeValidatedOfflineActivity, type StoredRelease } from './offline-learning-storage'

export { clearOfflineContext, clearOfflineLearning, offlineReleaseSynced, readOfflineContext, setOfflineReleaseSynced,
  writeOfflineContext, type OfflineProductContext } from './offline-learning-storage'

export function readOfflineActivity(namespace: string, spaceKey: string, identity: SpaceIdentity, activityId: string) {
  const result = activitySchema.safeParse(readStoredActivity(namespace, spaceKey, identity, activityId))
  return result.success ? result.data : null
}

export function writeOfflineActivity(namespace: string, spaceKey: string, activity: LearningActivity) {
  writeValidatedOfflineActivity(namespace, spaceKey, activitySchema.parse(activity))
}

export function listOfflineActivities(namespace: string, spaceKey: string, identity: SpaceIdentity): LearningActivity[] {
  return listStoredActivities(namespace, spaceKey, identity).flatMap(raw => {
    const result = activitySchema.safeParse(raw)
    return result.success ? [result.data] : []
  })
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
  writeOfflineEntry(key, { savedAt: new Date().toISOString(), release: parsed, ...(materialsSynced ? { materialsSynced: true } : {}) } satisfies StoredRelease,
    releasePrefix(namespace, spaceKey, identity), 120)
}
