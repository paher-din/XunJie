import { courseCatalogSchema, type Course } from '@xunjie/contracts/course-catalog'

type Snapshot = { savedAt: string; courses: Course[] }

const keyOf = (scope: string) => `xj.course-catalog.v1:${scope}`

export function readCourseCatalogCache(scope: string): Snapshot | null {
  try {
    const raw = JSON.parse(localStorage.getItem(keyOf(scope)) ?? 'null') as { savedAt?: unknown; courses?: unknown } | null
    if (!raw || typeof raw.savedAt !== 'string' || !Number.isFinite(Date.parse(raw.savedAt))) return null
    return { savedAt: raw.savedAt, courses: courseCatalogSchema.parse({ courses: raw.courses }).courses }
  } catch {
    return null
  }
}

export function writeCourseCatalogCache(scope: string, courses: Course[], savedAt: string) {
  try {
    localStorage.setItem(keyOf(scope), JSON.stringify({ savedAt, courses }))
  } catch { /* Reading remains available for this session when persistent storage is unavailable. */ }
}
