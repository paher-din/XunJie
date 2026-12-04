// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import type { WorkView } from '@xunjie/contracts/learning-data'
import { ReliableWorkspace } from './index'

it('shows the confirmed revision when the save receipt arrives, before the next local protection tick', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  let sent!: () => void
  let confirm!: (view: WorkView) => void
  const sending = new Promise<void>(resolve => { sent = resolve })
  const receipt = new Promise<WorkView>(resolve => { confirm = resolve })
  const sync = vi.fn(() => {
    sent()
    return receipt
  })
  const workspace = new ReliableWorkspace(crypto.randomUUID(), {
    read: async () => ({ revision: 0, files: [] }), receipt: async () => null, sync,
  })
  try {
    await workspace.open()
    const files = [{ objectId: crypto.randomUUID(), contentId: crypto.randomUUID(), name: 'notes.txt',
      kind: 'text' as const, encoding: 'utf8' as const, mediaType: 'text/plain', value: '实验记录' }]
    workspace.change(files)
    const saving = workspace.flush()
    await sending
    expect(workspace.snapshot().protection).toMatchObject({ pendingConfirmation: true, revision: 0 })
    confirm({ revision: 1, files })
    await saving
    expect(workspace.snapshot().protection).toEqual({ unprotected: false, pendingConfirmation: false, revision: 1 })
    expect(sync).toHaveBeenCalledTimes(1)
  } finally { workspace.dispose(); vi.useRealTimers() }
})
