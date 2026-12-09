// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AssistantChannelHome } from '@xunjie/contracts/assistant-channels'
import type { ChannelsTasksClient } from './channels-tasks'
import { ProductChannelRail } from './ProductChannelRail'

let root: Root, host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  sessionStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  sessionStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const identity = { environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID(),
  name: '示例', kind: 'personal' as const }
const home = (accountName: string): AssistantChannelHome => ({
  status: { available: true, reason: null },
  bindings: [{
    bindingId: crypto.randomUUID(), identity, kind: 'wechat', accountName, state: 'connected',
    sessionId: crypto.randomUUID(), connectedAt: '2026-12-09T00:00:00.000Z', updatedAt: '2026-12-09T00:00:00.000Z',
    unboundAt: null, notice: null,
  }],
})
const client = (channels: () => Promise<AssistantChannelHome>) => ({
  subject: { identity, spaceKey: 'personal', namespace: 'rail-test' },
  channels: vi.fn(channels),
} as unknown as ChannelsTasksClient)

const renderRail = async (value: ChannelsTasksClient) => act(async () => {
  root.render(<ProductChannelRail client={value} scopeKey="personal" enabled readOnly={false}
    variant="settings" onOpenSession={() => {}} />)
})

it('paints the last channel state on remount and checks it again without a skeleton', async () => {
  sessionStorage.setItem('xj.assistant-channels.v1.rail-test:personal', JSON.stringify(home('示例微信')))
  const channels = vi.fn(async () => home('示例微信'))
  await renderRail(client(channels))
  expect(host.querySelector('.agent-channel-loading')).toBeNull()
  expect(host.querySelector('.channel-settings-list.is-loading')).toBeNull()
  expect(host.textContent).toContain('示例微信')
  expect(channels).toHaveBeenCalledOnce()
})

it('keeps the settings card geometry while the first read is in flight', async () => {
  let resolve!: (value: AssistantChannelHome) => void
  const pending = new Promise<AssistantChannelHome>(done => { resolve = done })
  await renderRail(client(() => pending))
  const loading = host.querySelector('.channel-settings-list.is-loading')!
  expect(loading).not.toBeNull()
  expect(loading.querySelectorAll('.agent-channel-row')).toHaveLength(2)
  expect(loading.textContent).toContain('微信')
  expect(loading.textContent).toContain('正在读取绑定…')
  expect(host.querySelector('.agent-channel-loading')).toBeNull()

  await act(async () => { resolve(home('示例微信')); await pending })
  expect(host.querySelector('.channel-settings-list.is-loading')).toBeNull()
  expect(host.querySelectorAll('.channel-settings-list .agent-channel-row')).toHaveLength(2)
  expect(host.textContent).toContain('示例微信')
  expect(sessionStorage.getItem('xj.assistant-channels.v1.rail-test:personal')).toContain('示例微信')
})
