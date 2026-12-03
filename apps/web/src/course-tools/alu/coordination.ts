/** A view-independent admission gate, not an execution queue or ledger. */
interface AluAdmission {
  isBusy(): boolean
  setBusy(next: boolean): void
  subscribe(listener: () => void): () => void
  candidateSince: number | null
}
const admissions = new WeakMap<object, Map<string, AluAdmission>>()
export function aluAdmission(workspace: object, instanceId: string): AluAdmission {
  let instances = admissions.get(workspace)
  if (!instances) { instances = new Map(); admissions.set(workspace, instances) }
  let gate = instances.get(instanceId)
  if (!gate) {
    let busy = false
    const listeners = new Set<() => void>()
    gate = { candidateSince: null, isBusy: () => busy,
      setBusy(next) {
        if (busy === next) return
        busy = next
        listeners.forEach(listener => listener())
      },
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      } }
    instances.set(instanceId, gate)
  }
  return gate
}
