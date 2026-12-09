import { teacherDesignCommandSchema, teacherSessionMaterialSaveSchema, type TeacherSessionMaterialSave, type TeacherDesignPrefill, type TeacherReviewFeedback } from '@xunjie/contracts/teacher-agent'
import type { TeacherReviewSend } from '../product/ProductAgent'
import type { TeacherDraftFields } from './task-design-types'

export const reviewFieldOrder = ['title', 'summary', 'requirements', 'checklist', 'publicMaterials',
  'activityTools', 'componentSource', 'assessment', 'helpPolicy'] as const
export type ReviewField = typeof reviewFieldOrder[number]
export type ReviewDecision = { decision?: 'accept' | 'reject' | 'saved'; comment?: string; delivery?: { command: TeacherReviewSend; sent?: boolean } }
export type ReviewState = Record<string, ReviewDecision>

type Range<T> = { start: number; end: number; next: T[] }
type Values = TeacherDesignPrefill['fields']
type ChecklistItem = TeacherDraftFields['checklist'][number]
type Attachment = NonNullable<TeacherDesignPrefill['attachments']>[number]
type DraftWrite = Extract<import('zod').z.infer<typeof teacherDesignCommandSchema>, { action: 'create' | 'save' }> | TeacherSessionMaterialSave

export interface PendingReviewSave {
  command: DraftWrite
  ids: string[]
}

export function readPendingReviewSave(value: string | null): PendingReviewSave | null {
  try {
    const pending = JSON.parse(value ?? 'null') as PendingReviewSave | null
    if (!pending || !Array.isArray(pending.ids) || pending.ids.some(id => typeof id !== 'string')) return null
    const attachmentWrite = teacherSessionMaterialSaveSchema.safeParse(pending.command)
    if (attachmentWrite.success) return { command: attachmentWrite.data, ids: pending.ids }
    const parsed = teacherDesignCommandSchema.safeParse(pending.command)
    if (!parsed.success || (parsed.data.action !== 'create' && parsed.data.action !== 'save')) return null
    return { command: parsed.data, ids: pending.ids }
  } catch { return null }
}

interface Change {
  id: string
  field: ReviewField
  before: unknown[]
  after: unknown[]
  attachment?: Attachment
}
interface Located extends Change {
  start: number
  end: number
  conflict: boolean
  satisfied: boolean
}
interface FieldReview { values: unknown[]; changes: Located[] }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

/** Match unchanged lines or items, then group adjacent changes into one replacement. */
function ranges<T>(before: T[], after: T[], equal: (a: T, b: T) => boolean): Range<T>[] {
  let head = 0, a = before.length, b = after.length
  while (head < a && head < b && equal(before[head]!, after[head]!)) head++
  while (a > head && b > head && equal(before[a - 1]!, after[b - 1]!)) { a--; b-- }
  if (head === a || head === b || (a - head) * (b - head) > 300_000)
    return head === a && head === b ? [] : [{ start: head, end: a, next: after.slice(head, b) }]
  const width = b - head + 1
  const table = new Uint16Array((a - head + 1) * width)
  const row = (i: number, j: number) => (i - head) * width + j - head
  for (let i = a - 1; i >= head; i--) for (let j = b - 1; j >= head; j--)
    table[row(i, j)] = equal(before[i]!, after[j]!) ? 1 + table[row(i + 1, j + 1)]!
      : Math.max(table[row(i + 1, j)]!, table[row(i, j + 1)]!)
  const result: Range<T>[] = []
  let i = head, j = head, start = i, nextStart = j
  const flush = () => {
    if (start !== i || nextStart !== j) result.push({ start, end: i, next: after.slice(nextStart, j) })
  }
  while (i < a && j < b) {
    if (equal(before[i]!, after[j]!)) { flush(); start = ++i; nextStart = ++j }
    else if (table[row(i + 1, j)]! >= table[row(i, j + 1)]!) i++
    else j++
  }
  i = a; j = b; flush()
  return result
}

function overlaps(a: Range<unknown>, b: Range<unknown>) {
  if (a.start === a.end) return b.start === b.end ? a.start === b.start : b.start < a.start && a.start < b.end
  if (b.start === b.end) return a.start < b.start && b.start < a.end
  return a.start < b.end && b.start < a.end
}

function locateRange<T>(original: Range<T>, live: Range<T>[]) {
  let shift = 0
  for (const item of live) {
    if (overlaps(original, item)) {
      const satisfied = item.start === original.start && item.end === original.end && same(item.next, original.next)
      return { start: item.start + shift, end: item.start + shift + item.next.length, conflict: !satisfied, satisfied }
    }
    if (item.end <= original.start) shift += item.next.length - (item.end - item.start)
  }
  return { start: original.start + shift, end: original.end + shift, conflict: false, satisfied: false }
}

function sequenceReview(field: ReviewField, before: unknown[], after: unknown[], values: unknown[]): FieldReview {
  const live = ranges(before, values, same)
  return { values, changes: ranges(before, after, same).map(change => ({
    id: `${field}:${change.start}:${change.end}`, field, before: before.slice(change.start, change.end),
    after: change.next, ...locateRange(change, live),
  })) }
}

function checklistReview(before: ChecklistItem[], after: ChecklistItem[], values: ChecklistItem[]): FieldReview {
  const beforeIds = new Set(before.map(item => item.itemId))
  const afterIds = new Set(after.map(item => item.itemId))
  if (!same(before.filter(item => afterIds.has(item.itemId)).map(item => item.itemId),
    after.filter(item => beforeIds.has(item.itemId)).map(item => item.itemId)))
    return sequenceReview('checklist', [before], [after], [values])
  const changes: Located[] = []
  for (const item of before) {
    const replacement = after.find(row => row.itemId === item.itemId)
    if (same(item, replacement)) continue
    const position = values.findIndex(row => row.itemId === item.itemId)
    const satisfied = position < 0 ? !replacement : same(values[position], replacement)
    changes.push({ id: `checklist:${item.itemId}`, field: 'checklist', before: [item], after: replacement ? [replacement] : [],
      start: position < 0 ? values.length : position, end: position < 0 ? values.length : position + 1, satisfied,
      conflict: !satisfied && (position < 0 || !same(values[position], item)) })
  }
  after.forEach((item, index) => {
    if (beforeIds.has(item.itemId)) return
    const exists = values.findIndex(row => row.itemId === item.itemId)
    const next = after.slice(index + 1).find(row => values.some(value => value.itemId === row.itemId))
    const precedingItems = after.slice(0, index).reverse()
    const prev = precedingItems.find(row => values.some(value => value.itemId === row.itemId))
    const following = next ? values.findIndex(row => row.itemId === next.itemId) : values.length
    const preceding = prev ? values.findIndex(row => row.itemId === prev.itemId) : -1
    const prevBase = precedingItems.find(row => beforeIds.has(row.itemId))
    const nextBase = after.slice(index + 1).find(row => beforeIds.has(row.itemId))
    const lostAnchor = (prevBase || nextBase) && !prev && !next
    changes.push({ id: `checklist:${item.itemId}`, field: 'checklist', before: [], after: [item],
      start: following, end: following, satisfied: exists >= 0 && same(values[exists], item),
      conflict: exists >= 0 ? !same(values[exists], item) : !!lostAnchor || preceding >= following })
  })
  return { values, changes: changes.sort((a, b) => a.start - b.start || a.end - b.end) }
}

function checklistOf(fields: Values, reference: ChecklistItem[], prefillId: string, offset: number) {
  return fields.checklist ?? fields.objectives.map((text, index) => {
    const matches = reference.filter(item => item.text === text)
    const suffix = (BigInt('0x' + prefillId.slice(24)) ^ BigInt(offset + index)).toString(16).padStart(12, '0')
    return { itemId: matches.length === 1 ? matches[0]!.itemId : prefillId.slice(0, 24) + suffix, text }
  })
}

export function buildDesignReview(prefill: TeacherDesignPrefill, current: TeacherDraftFields): Record<ReviewField, FieldReview> {
  const { before, fields: after } = prefill
  const checklist = checklistOf(before, current.checklist, prefill.prefillId, 32)
  const policyKeys = [...new Set([...Object.keys(before.helpPolicy), ...Object.keys(after.helpPolicy), ...Object.keys(current.helpPolicy)])].sort()
  const policy = (fields: Values) => policyKeys.map(key => [key, fields.helpPolicy[key as keyof Values['helpPolicy']]])
  const fields = {
    title: sequenceReview('title', [before.title], [after.title], [current.title]),
    summary: sequenceReview('summary', lines(before.summary), lines(after.summary), lines(current.summary)),
    requirements: sequenceReview('requirements', lines(before.requirements), lines(after.requirements), lines(current.requirements)),
    checklist: checklistReview(checklist, checklistOf(after, checklist, prefill.prefillId, 64), current.checklist),
    publicMaterials: sequenceReview('publicMaterials', before.publicMaterials, after.publicMaterials, current.publicMaterials),
    activityTools: sequenceReview('activityTools', before.activityTools ?? [], after.activityTools ?? [], current.activityTools ?? []),
    componentSource: sequenceReview('componentSource', [before.componentSource], [after.componentSource], [current.componentSource]),
    assessment: sequenceReview('assessment', lines(before.assessment), lines(after.assessment), lines(current.assessment)),
    helpPolicy: sequenceReview('helpPolicy', policy(before), policy(after), policy(current)),
  }
  for (const attachment of prefill.attachments ?? []) {
    const position = current.publicMaterials.length
    fields.publicMaterials.changes.push({ id: 'attachment:' + attachment.reference.requestId, field: 'publicMaterials',
      before: [], after: [attachment.name], attachment, start: position, end: position, conflict: false, satisfied: false })
  }
  for (const field of reviewFieldOrder) {
    if (!prefill.conflicts?.includes(field)) continue
    for (const item of fields[field].changes) item.conflict = true
  }
  return fields
}

export function applyDesignReview(current: TeacherDraftFields, review: Record<ReviewField, FieldReview>,
  selected: ReadonlySet<string>) {
  const next = { ...current }
  const applied: string[] = []
  const attachments: Attachment[] = []
  for (const field of reviewFieldOrder) {
    const { values, changes } = review[field]
    const accepted = changes.filter(item => selected.has(item.id) && !item.conflict)
    if (!accepted.length) continue
    applied.push(...accepted.map(item => item.id))
    const result = values.slice()
    for (const item of accepted.slice().reverse()) {
      if (item.attachment) attachments.unshift(item.attachment)
      else if (!item.satisfied) result.splice(item.start, item.end - item.start, ...item.after)
    }
    if (field === 'checklist') next.checklist = result.flat() as ChecklistItem[]
    else if (field === 'publicMaterials') next.publicMaterials = result as typeof next.publicMaterials
    else if (field === 'activityTools') next.activityTools = result as typeof next.activityTools
    else if (field === 'helpPolicy') next.helpPolicy = Object.fromEntries(result as [string, unknown][]) as typeof next.helpPolicy
    else if (field === 'componentSource') next.componentSource = result[0] as typeof next.componentSource
    else next[field] = result.join('')
  }
  return { fields: next, attachments, applied }
}

export function reviewValueText(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(reviewValueText).filter(Boolean).join(' · ')
  if (value && typeof value === 'object') {
    if ('itemId' in value && 'text' in value) return String(value.text)
    if ('title' in value) return String(value.title)
  }
  return String(value)
}

/** Combine a follow-up with the pending review without changing its identity or saved decisions. */
export function incorporateDesignPrefill(current: TeacherDesignPrefill, incoming: TeacherDesignPrefill,
  review: ReviewState, feedback?: TeacherReviewFeedback): TeacherDesignPrefill | undefined {
  const prior = current.fields as TeacherDraftFields
  const next = buildDesignReview(incoming, { ...prior, checklist: prior.checklist ?? [] })
  if (feedback) {
    if (feedback.prefillId !== current.prefillId || review[feedback.changeId]?.decision
      || !same(current.before[feedback.field], incoming.before[feedback.field])) return
    const original = buildDesignReview(current, { ...prior, checklist: prior.checklist ?? [] })[feedback.field]
      .changes.find(item => item.id === feedback.changeId)
    const revised = next[feedback.field].changes.find(item => item.id === feedback.changeId)
    if (!original || !revised || original.attachment || revised.attachment || same(original.after, revised.after)) return
    const selected = new Set([original.id])
    next[feedback.field].changes = [{ ...original, after: revised.after, conflict: false, satisfied: false }]
    const { fields } = applyDesignReview(prior, next, selected)
    return { ...current, fields }
  }
  const previous = buildDesignReview(current, { ...prior, checklist: prior.checklist ?? [] })
  const claimed = new Set(reviewFieldOrder.flatMap(field => previous[field].changes.map(item => item.id)))
  const incomingChanges = reviewFieldOrder.flatMap(field => next[field].changes.filter(item => !item.satisfied))
  // Keep this reply independently openable if any change cannot join the active review.
  if (!incomingChanges.length || incomingChanges.some(item => item.conflict || claimed.has(item.id) || review[item.id]?.decision
    || !same(current.before[item.field], incoming.before[item.field]))) return
  const applied = applyDesignReview(prior, next, new Set(incomingChanges.map(item => item.id)))
  return { ...current, fields: applied.fields, ...(applied.attachments.length
    ? { attachments: [...current.attachments ?? [], ...applied.attachments] } : {}) }
}
