type Ordered = { stepNo?: number; createdAt?: string }

export type AgentTraceEntry<T extends Ordered, U extends Ordered, V extends Ordered> =
  | { kind: 'thinking'; item: T; order: number }
  | { kind: 'commentary'; item: V; order: number }
  | { kind: 'tool'; item: U; order: number }

/** One chronological stream uses Step order first and the real event time within that Step. */
export function orderedAgentTrace<T extends Ordered, U extends Ordered, V extends Ordered>(
  thinking: readonly T[], commentary: readonly V[], tools: readonly U[]) {
  const rank = (kind: AgentTraceEntry<T, U, V>['kind']) => kind === 'thinking' ? 0 : kind === 'commentary' ? 1 : 2
  return [
    ...thinking.map((item, index) => ({ kind: 'thinking' as const, item, order: index * 2 })),
    ...commentary.map((item, index) => ({ kind: 'commentary' as const, item, order: index * 2 })),
    ...tools.map((item, index) => ({ kind: 'tool' as const, item, order: index * 2 + 1 })),
  ].sort((left, right) => {
    const leftStep = left.item.stepNo ?? Number.MAX_SAFE_INTEGER
    const rightStep = right.item.stepNo ?? Number.MAX_SAFE_INTEGER
    if (leftStep !== rightStep) return leftStep - rightStep
    const leftAt = left.item.createdAt ?? '9999-12-31T23:59:59.999Z'
    const rightAt = right.item.createdAt ?? '9999-12-31T23:59:59.999Z'
    const time = leftAt.localeCompare(rightAt)
    if (time) return time
    const kind = rank(left.kind) - rank(right.kind)
    return kind || left.order - right.order
  })
}
