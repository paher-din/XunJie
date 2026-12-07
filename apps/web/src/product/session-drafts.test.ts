import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { clearStoredComposerDraft, migrateComposerDraft, sessionDraftKey, sessionDraftStore, teacherTargetKey } from './session-drafts'

it('migrates only into an empty composer and clears only the acknowledged source', async () => {
  const scope = crypto.randomUUID(), sessionId = crypto.randomUUID()
  const source = sessionDraftKey(scope, undefined, 'composer')
  const destination = sessionDraftKey(scope, sessionId, 'composer')
  const value = { text: '原草稿', editing: true, expectedVersion: 1, teacherTarget: {
    kind: 'release' as const, taskId: crypto.randomUUID(), releaseId: crypto.randomUUID(), title: '任务',
  } }
  await sessionDraftStore.change(source, () => ({ key: source, scope, value }))
  expect(await migrateComposerDraft(scope, sessionId, value)).toBe(true)
  expect(await migrateComposerDraft(scope, sessionId, { ...value, text: '旧回调' })).toBe(false)
  expect((await sessionDraftStore.read(destination))?.value).toEqual(value)
  await clearStoredComposerDraft(scope, undefined, value.text, crypto.randomUUID())
  expect((await sessionDraftStore.read(source))?.value).toEqual(value)
  await clearStoredComposerDraft(scope, undefined, value.text, value.teacherTarget.releaseId)
  expect((await sessionDraftStore.read(source))?.value.text).toBe('')
})

it('keeps the next revision draft when a receipt for a different copy with the same title arrives', async () => {
  const scope = crypto.randomUUID(), sessionId = crypto.randomUUID(), key = sessionDraftKey(scope, sessionId, 'composer')
  const target = { kind: 'component' as const, toolCallId: crypto.randomUUID(), title: '排练提示' }
  const value = { text: '加大字号', editing: true, expectedVersion: 1, teacherTarget: target }
  await sessionDraftStore.change(key, () => ({ key, scope, value }))
  await clearStoredComposerDraft(scope, sessionId, value.text, teacherTargetKey({ ...target, toolCallId: crypto.randomUUID() }))
  expect((await sessionDraftStore.read(key))?.value).toEqual(value)
  await clearStoredComposerDraft(scope, sessionId, value.text, teacherTargetKey(target))
  expect((await sessionDraftStore.read(key))?.value.teacherTarget).toBeUndefined()
})
