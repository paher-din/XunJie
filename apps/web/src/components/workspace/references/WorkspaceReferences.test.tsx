// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ReliableQuestionDraft } from '../../../reliable-workspace/draft'
import type { ReliableActions } from '../../../reliable-workspace/actions'
import { DraftReferencesProvider } from './DraftReferences'
import { WorkspaceReferenceComposer } from './WorkspaceReferences'

let root: Root, host: HTMLDivElement
const cleanup: (() => void)[] = []
const settle = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0)) }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount(); cleanup.splice(0).forEach(dispose => dispose()); await settle() })
  host.remove(); vi.unstubAllGlobals()
})

it('keeps the inline composer input while the sidebar is collapsed instead of turning it into an entry button', async () => {
  const key = crypto.randomUUID()
  const draft = new ReliableQuestionDraft(key, { read: async () => ({ draftId: crypto.randomUUID(), revision: 0, revisionId: null, question: '', references: [] }),
    receipt: async () => null, sync: vi.fn() })
  await draft.open(); draft.suspend(); cleanup.push(() => draft.dispose())
  const state = { receivers: [], ready: true, active: true, items: [] }
  const actions = { subscribe: () => () => {}, snapshot: () => state } as unknown as ReliableActions
  await act(async () => {
    root.render(<DraftReferencesProvider workspaceKey={key} draft={draft} actions={actions}>
      <WorkspaceReferenceComposer renderInput={props =>
        <textarea aria-label="你的问题" value={props.value} onChange={event => props.onChange(event.target.value)} />} />
    </DraftReferencesProvider>)
    await settle()
  })
  expect(host.querySelector('textarea[aria-label="你的问题"]')).not.toBeNull()
  expect(Array.from(host.querySelectorAll('button')).some(button => button.textContent === '打开对话')).toBe(false)
})
