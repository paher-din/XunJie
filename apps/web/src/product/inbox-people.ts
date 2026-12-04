export type InboxTone = 'blue' | 'green' | 'amber' | 'violet' | 'rose'

const AVATAR_TONES: InboxTone[] = ['blue', 'green', 'amber', 'violet', 'rose']

/** A person keeps one tone everywhere: the inbox row and the notification card agree. */
export function personTone(seed: string): InboxTone {
  let hash = 0
  for (let index = 0; index < seed.length; index += 1) hash = (hash * 31 + seed.charCodeAt(index)) >>> 0
  return AVATAR_TONES[hash % AVATAR_TONES.length] ?? 'blue'
}

export function personMark(name: string) {
  const trimmed = name.trim()
  if (!trimmed) return '?'
  if (/^[A-Za-z]/.test(trimmed))
    return trimmed.split(/\s+/).slice(0, 2).map(part => part.charAt(0)).join('').toUpperCase()
  return trimmed.slice(0, 1)
}
