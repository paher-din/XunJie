import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { openWorkspaceDatabase } from '../reliable-workspace/database'

interface Subject { namespace: string; spaceKey: string; identity: SpaceIdentity }
interface EntryRead { response: Promise<Response>; subject: string; started: number; arrived?: boolean }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const keyOf = ({ namespace, spaceKey, identity }: Subject) =>
  JSON.stringify([namespace, spaceKey, identity.kind, identity.environmentId, identity.spaceId, identity.principalId])

/** Page-local, one-shot reads. The application still verifies the identity and parses the owner's response. */
export class StudentEntryReads {
  private href = ''
  private reads = new Map<string, EntryRead>()

  start(url: URL) {
    if (this.href || url.hash || url.pathname !== '/') return
    const params = url.searchParams
    if (['teacher', 'diagnostics', 'authorize', 'schoolAuthorization', 'activity', 'course', 'settings'].some(key => params.has(key))) return
    if (params.has('space') && params.get('space') !== 'personal') return
    const session = params.get('session')
    const history = params.get('view') === 'agent' && session && uuid.test(session)
    if (params.has('view') && !history) return
    this.href = url.href
    const load = (path: string, headers?: Record<string, string>) => fetch('/api/learning/' + path, {
      credentials: 'same-origin', redirect: 'error', ...(headers ? { cache: 'no-store', headers } : {}),
      signal: AbortSignal.timeout(30000),
    })
    const first = load('context')
    this.reads.set('context', { response: first, subject: '', started: performance.now() })
    void first.then(async response => {
      if (!response.ok) return
      const value = await response.clone().json()
      if (url.href !== this.href || url.href !== location.href || value?.profile !== 'local' || value.readOnly || value.account
        || typeof value.clientNamespace !== 'string' || value.identities?.length !== 1) return
      const personal = value.identities[0]
      const identity = personal?.identity
      if (personal?.key !== 'personal' || identity?.kind !== 'personal'
        || ![identity.environmentId, identity.spaceId, identity.principalId].every(id => typeof id === 'string' && uuid.test(id))) return
      // Open the existing draft database while history travels. The mounted composer still reads its own current draft.
      if (history && typeof indexedDB !== 'undefined') void openWorkspaceDatabase().catch(() => {})
      const path = history ? 'agent-sessions/' + session + '/conversation?after=0&history=recent' : 'activities?view=home'
      const result = load(path, { 'content-type': 'application/json', 'x-xj-space': 'personal', 'x-xj-namespace': value.clientNamespace,
        'x-xj-expected-subject': [identity.environmentId, identity.spaceId, identity.principalId].join('.'),
        ...(history ? { 'x-xj-agent-contract': '3' } : {}) })
      const read: EntryRead = { response: result, subject: keyOf({ namespace: value.clientNamespace, spaceKey: 'personal', identity }), started: performance.now() }
      this.reads.set(path, read)
      void result.then(() => { read.arrived = true }, () => {})
    }).catch(() => {})
    // Drop unclaimed bodies, including visits superseded during startup.
    window.setTimeout(() => { this.href = ''; this.reads.clear() }, 5000)
  }

  private take(path: string, subject: Subject | undefined): Promise<Response> | undefined {
    const read = this.reads.get(path)
    if (!read) return
    this.reads.delete(path)
    if (location.href === this.href && performance.now() - read.started < 5000 && read.subject === (subject ? keyOf(subject) : ''))
      return read.response
  }

  /** A slow owner can keep loading through the ordinary shell, with navigation already available. */
  takeReady(path: string, subject: Subject) {
    if (this.reads.get(path)?.arrived) return this.take(path, subject)
  }

  fetch(path: string, subject: Subject | undefined, load: () => Promise<Response>): Promise<Response> {
    return this.take(path, subject)?.catch(load) ?? load()
  }
}

export const studentEntryReads = new StudentEntryReads()
