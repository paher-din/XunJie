export interface DeadlineCandidate {
  key: string;
  at: Date;
}

export interface DeadlineSelection {
  candidate: DeadlineCandidate;
  overdue: boolean;
}

/**
 * Pick the nearest unseen upcoming deadline and the latest missed one. Only one
 * missed deadline is caught up per tick; older misses are not replayed forever.
 * A future last reminder does not hide a new, earlier deadline with another key.
 */
export function selectDeadlineNotifications(candidates: readonly DeadlineCandidate[],
  last: { key: string; at: string } | null, now: Date): DeadlineSelection[] {
  const byKey = new Map(candidates.map(candidate => [candidate.key, candidate]));
  const unseen = [...byKey.values()].filter(candidate => candidate.key !== last?.key);
  const upcoming = unseen
    .filter(candidate => candidate.at > now)
    .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  const lastAt = last ? Date.parse(last.at) : Number.NEGATIVE_INFINITY;
  const overdue = unseen
    .filter(candidate => candidate.at <= now && candidate.at.getTime() > lastAt)
    .sort((a, b) => a.at.getTime() - b.at.getTime()).at(-1);
  return [
    ...(overdue ? [{ candidate: overdue, overdue: true }] : []),
    ...(upcoming ? [{ candidate: upcoming, overdue: false }] : []),
  ].sort((a, b) => a.candidate.at.getTime() - b.candidate.at.getTime());
}
