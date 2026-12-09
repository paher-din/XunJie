import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { alive, processIdentity } from './io.js'

export interface DesktopWatchOptions {
  root: string
  /** Stops the runtime this process owns. Called once, then the process exits. */
  stop: () => Promise<void>
  intervalMs?: number
  identityMs?: number
  graceMs?: number
  shutdownMs?: number
  exit?: (code: number) => void
  log?: (message: string) => void
}

interface DesktopSession { pid: number; startedAt?: string }

/**
 * The desktop app writes `desktop-session.json` before it asks for a runtime.
 * When that process disappears without stopping the runtime (Task Manager,
 * crash, power loss), the daemon must release the local model and PostgreSQL.
 * A missing marker is tolerated briefly so a CLI start that is still racing the
 * app's first write cannot tear down a healthy environment.
 */
export function watchDesktopSession(options: DesktopWatchOptions) {
  const intervalMs = options.intervalMs ?? 2000
  const identityMs = options.identityMs ?? 30_000
  const graceMs = options.graceMs ?? 15_000
  const shutdownMs = options.shutdownMs ?? 90_000
  const exit = options.exit ?? ((code: number) => process.exit(code))
  const log = options.log ?? (() => {})
  const file = join(options.root, 'desktop-session.json')
  const mountedAt = Date.now()
  let stopped = false
  let ticking = false
  let timer: ReturnType<typeof setInterval> | undefined
  let watchedPid: number | undefined
  let expectedIdentity: string | null | undefined
  let lastIdentityCheck = 0
  let missing = 0

  const finish = (reason: string) => {
    if (stopped) return
    stopped = true
    if (timer) clearInterval(timer)
    log(`desktop session ended (${reason}); stopping runtime`)
    void (async () => {
      try { await Promise.race([options.stop(), delay(shutdownMs)]) }
      catch { await delay(10_000) /* A stop already in flight still finishes first. */ }
      exit(0)
    })()
  }

  async function tick() {
    if (stopped || ticking) return
    ticking = true
    try {
      let session: DesktopSession | undefined
      try { session = JSON.parse(await readFile(file, 'utf8')) as DesktopSession } catch { /* Missing or mid-write. */ }
      const pid = Number(session?.pid)
      if (!Number.isSafeInteger(pid) || pid < 1) {
        missing += 1
        if (watchedPid === undefined ? Date.now() - mountedAt >= graceMs : missing >= 3) finish('session-removed')
        return
      }
      missing = 0
      if (!alive(pid)) { finish('app-exited'); return }
      if (pid !== watchedPid) {
        // A restarted app reuses the warm runtime; adopt its marker instead of
        // treating the old process identity as a replacement.
        watchedPid = pid
        expectedIdentity = undefined
        lastIdentityCheck = 0
      }
      if (Date.now() - lastIdentityCheck >= identityMs) {
        lastIdentityCheck = Date.now()
        let identity: string | null | undefined
        try { identity = await processIdentity(pid) } catch { return /* Transient helper failure; the next tick retries. */ }
        if (identity === null) { finish('app-exited'); return }
        // The reader exists but cannot inspect this process; keep watching
        // instead of treating missing permission as a missing app.
        if (identity === undefined) return
        if (expectedIdentity === undefined) expectedIdentity = identity
        else if (expectedIdentity !== identity) { finish('app-replaced'); return }
      }
    } finally {
      ticking = false
    }
  }

  timer = setInterval(() => { void tick() }, intervalMs)
  timer.unref?.()
  void tick()
  return { stop() { stopped = true; if (timer) clearInterval(timer) } }
}
