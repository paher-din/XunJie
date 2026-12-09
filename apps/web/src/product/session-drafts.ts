import type { teacherChatInputContextSchema, teacherCourseChatInputContextSchema } from '@xunjie/contracts/teacher-agent'
import type { PluginReference } from '@xunjie/contracts/agent-plugins'
import type { z } from 'zod'
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ReliableRecordStore } from '../reliable-workspace/record-store'
import { sessionInputProtection } from '../reliable-workspace/input-protection'
import { ActivitySessionContext } from './ActivitySession'

type TeacherTarget = NonNullable<z.input<typeof teacherChatInputContextSchema>['teacherTarget']>
  | { kind: 'component'; toolCallId: string } | { kind: 'component-stage'; toolCallId: string }
export type TeacherDraftTarget = Extract<TeacherTarget, { kind: 'draft' | 'release' }> & { title: string }
type ComposerTarget = TeacherTarget & { title: string }
export function teacherTargetKey(target?: TeacherTarget) {
  if (target?.kind === 'component' || target?.kind === 'component-stage') return target.kind + ':' + target.toolCallId
  return target?.kind === 'draft' ? `${target.draftId}:${target.revision}` : target?.releaseId
}
export interface SessionDraftValue {
  text: string; editing: boolean; expectedVersion: number; optionId?: string; answerMode?: 'choice' | 'text'; teacherTarget?: ComposerTarget
  pluginRefs?: PluginReference[]
  teacherTaskReferences?: TeacherDraftTarget[]
  teacherFields?: z.input<typeof teacherCourseChatInputContextSchema>['teacherFields']
}
const equalPluginRefs = (first: PluginReference[] = [], second: PluginReference[] = []) =>
  first.length === second.length && first.every((item, index) =>
    second[index]?.pluginId === item.pluginId && second[index]?.version === item.version)

function afterDelivery(draft: SessionDraftValue, text: string, targetKey: string | undefined, sent: PluginReference[]): SessionDraftValue {
  const { pluginRefs = [], ...value } = draft
  const remaining = pluginRefs.filter(ref => !sent.some(item => item.pluginId === ref.pluginId && item.version === ref.version))
  const clearText = draft.text === text && teacherTargetKey(draft.teacherTarget) === targetKey
  if (!clearText && remaining.length === pluginRefs.length) return draft
  if (clearText) {
    delete value.teacherTarget
    delete value.teacherFields
    delete value.teacherTaskReferences
    value.text = ''
    value.editing = false
  }
  return remaining.length ? { ...value, pluginRefs: remaining } : value
}
interface SessionDraftRecord { key: string; scope: string; value: SessionDraftValue }
export const sessionDraftStore = new ReliableRecordStore<SessionDraftRecord>('agentControls')
export const sessionDraftKey = (scope: string, sessionId: string | undefined, target: string) => JSON.stringify([scope, sessionId ?? 'new', 'session-draft', target])

export function useSessionDraft(scope: string, sessionId: string | undefined, target: string, initial: SessionDraftValue, legacyKey?: string) {
  const workspace = useContext(ActivitySessionContext)?.workspace
  const protection = workspace ?? sessionInputProtection
  const key = sessionDraftKey(scope, sessionId, target)
  const [state, setState] = useState<{ key: string; value: SessionDraftValue; ready: boolean; error: string }>(() => {
    const retained = protection.retainedInput<SessionDraftRecord>(key)
    return { key, value: retained?.value ?? initial, ready: !!retained, error: '' }
  })
  const shown = useRef(key); shown.current = key
  const current = useRef({ key, value: initial })
  if (state.key === key) current.current = { key, value: state.value }
  const alive = useRef(true), edited = useRef(0)
  const status = useSyncExternalStore(protection.subscribe, () => protection.inputProtection(key))
  const change = (value: SessionDraftValue): Promise<void> => {
    const record = { key, scope, value }
    edited.current++; current.current = { key, value }
    if (alive.current && shown.current === key) setState({ key, value, ready: true, error: '' })
    return protection.retainInput(key, record, input => sessionDraftStore.change(key, saved => {
      if (saved && saved.scope !== scope) throw new Error('草稿不属于当前会话。')
      return input
    }))
  }
  const load = async () => {
    const epoch = edited.current
    try {
      const saved = await sessionDraftStore.read(key)
      if (saved && saved.scope !== scope) throw new Error('草稿不属于当前会话。')
      const retained = protection.retainedInput<SessionDraftRecord>(key)
      const legacy = !saved && legacyKey ? localStorage.getItem(legacyKey) : null
      const value = retained?.value ?? saved?.value ?? (legacy ? { ...initial, text: legacy } : initial)
      if (!alive.current || shown.current !== key || edited.current !== epoch) return
      current.current = { key, value }; setState({ key, value, ready: true, error: '' })
      if (!saved && legacy) void change(value).catch(() => {})
    } catch (cause) {
      if (!alive.current || shown.current !== key || edited.current !== epoch) return
      const value = protection.retainedInput<SessionDraftRecord>(key)?.value ?? initial
      current.current = { key, value }; setState({ key, value, ready: true, error: '本机草稿暂时无法读取，请保留输入后重试。' })
      throw cause
    }
  }
  useEffect(() => {
    alive.current = true
    void load().catch(() => {})
    return () => { alive.current = false }
  }, [key, protection])
  const value = state.key === key ? state.value : initial
  return { value, ready: state.key === key && state.ready, change,
    error: status === 'failed' ? '输入尚未在本机可靠保留，请保留页面或复制后重试。' : state.key === key ? state.error : '',
    latest: () => current.current.key === key ? current.current.value : initial,
    protect: async () => {
      await protection.protectInput(key)
      if (state.key === key && state.error) { await load(); await protection.protectInput(key) }
    },
    clearIfMatches: async (text: string, targetKey: string | undefined, sent: PluginReference[] = []) => {
      const latest = current.current
      if (latest.key !== key) return
      const next = afterDelivery(latest.value, text, targetKey, sent)
      if (next !== latest.value) await change(next)
    },
  }
}

export function protectSessionDraft(scope: string, sessionId: string, target: string, value: SessionDraftValue) {
  const record = { key: sessionDraftKey(scope, sessionId, target), scope, value }
  return sessionInputProtection.retainInput(record.key, record, input => sessionDraftStore.change(record.key, () => input))
}

export async function migrateComposerDraft(scope: string, sessionId: string, value: SessionDraftValue) {
  const key = sessionDraftKey(scope, sessionId, 'composer')
  await sessionInputProtection.protectInput(key)
  const record = await sessionDraftStore.change(key, saved => saved ?? { key, scope, value })
  return record.scope === scope && record.value.text === value.text &&
    teacherTargetKey(record.value.teacherTarget) === teacherTargetKey(value.teacherTarget) &&
    equalPluginRefs(record.value.pluginRefs, value.pluginRefs)
}

export async function clearStoredComposerDraft(scope: string, sessionId: string | undefined, text: string, targetKey?: string, sent: PluginReference[] = []) {
  const key = sessionDraftKey(scope, sessionId, 'composer')
  await sessionInputProtection.protectInput(key)
  const existing = await sessionDraftStore.read(key)
  if (!existing) return
  await sessionDraftStore.change(key, (saved = existing) => {
    if (saved.scope !== scope) return saved
    const value = afterDelivery(saved.value, text, targetKey, sent)
    return value === saved.value ? saved : { ...saved, value }
  })
}
