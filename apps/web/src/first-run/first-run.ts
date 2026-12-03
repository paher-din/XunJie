export type FirstRunRole = 'student' | 'teacher'
export type FirstRunMode = 'school' | 'local'

export interface FirstRunRecord {
  version: 1
  status: 'pending' | 'complete'
  role: FirstRunRole
  mode: FirstRunMode
  schoolName?: string
  updatedAt: number
}

/**
 * Device-local first-run record. `pending` is written the moment a visitor
 * chooses a path, so quitting halfway resumes the guide instead of replaying
 * the connection screen; `complete` is only written after the last step.
 */
const key = 'xj.first-run.v1'

export function readFirstRun(): FirstRunRecord | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<FirstRunRecord> | null
    if (!value || value.version !== 1) return null
    if (value.status !== 'pending' && value.status !== 'complete') return null
    if (value.role !== 'student' && value.role !== 'teacher') return null
    if (value.mode !== 'school' && value.mode !== 'local') return null
    return {
      version: 1,
      status: value.status,
      role: value.role,
      mode: value.mode,
      ...(typeof value.schoolName === 'string' && value.schoolName ? { schoolName: value.schoolName } : {}),
      updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
    }
  } catch {
    return null
  }
}

function write(status: FirstRunRecord['status'], role: FirstRunRole, mode: FirstRunMode, schoolName?: string) {
  try {
    const record: FirstRunRecord = { version: 1, status, role, mode, updatedAt: Date.now() }
    if (schoolName) record.schoolName = schoolName
    localStorage.setItem(key, JSON.stringify(record))
  } catch {
    // The guide still works for this launch when storage is unavailable.
  }
}

export function beginFirstRun(role: FirstRunRole, mode: FirstRunMode, schoolName?: string) {
  write('pending', role, mode, schoolName)
}

export function finishFirstRun(role: FirstRunRole, mode: FirstRunMode, schoolName?: string) {
  write('complete', role, mode, schoolName)
}

/** Only used by the replay entry and local design review. */
export function clearFirstRun() {
  try { localStorage.removeItem(key) } catch { /* Storage is optional. */ }
}

export function firstRunNeedsGuide() {
  return readFirstRun()?.status === 'pending'
}
