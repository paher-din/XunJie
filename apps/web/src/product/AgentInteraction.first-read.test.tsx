// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { AgentInteractionSettings, useAgentInteraction } from './AgentInteraction'

const identity: SpaceIdentity = { environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID(), name: '测试者', kind: 'personal' }
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
const emptyDefault = { version: 0, busyInputMode: 'steering' }
let root: Root, host: HTMLDivElement
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => { root.unmount(); await settle() }); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function Harness() {
  const controller = useAgentInteraction(identity, 'personal', 'test')
  return createElement(AgentInteractionSettings, { controller })
}

it('shows the empty send-method default without the unreadable banner', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(response(emptyDefault))))
  await act(async () => { root.render(createElement(Harness)); await settle() })
  expect(host.textContent).not.toContain('发送方式暂时无法读取')
  expect(host.querySelector('[aria-checked="true"]')?.textContent).toContain('引导当前任务')
})

it('clears the unreadable send-method banner once agent-settings returns the empty default, without focus or a click', async () => {
  let reads = 0
  vi.stubGlobal('fetch', vi.fn(() => {
    reads++
    return reads === 1
      ? Promise.reject(new TypeError('Failed to fetch'))
      : Promise.resolve(response(emptyDefault))
  }))
  await act(async () => { root.render(createElement(Harness)); await settle() })
  expect(host.textContent).toContain('发送方式暂时无法读取')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1200)); await settle() })
  expect(host.textContent).not.toContain('发送方式暂时无法读取')
  expect(host.querySelector('[aria-checked="true"]')?.textContent).toContain('引导当前任务')
})

it('keeps the unreadable banner while the document stays hidden', async () => {
  let reads = 0
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  vi.stubGlobal('fetch', vi.fn(() => {
    reads++
    return reads === 1
      ? Promise.reject(new TypeError('Failed to fetch'))
      : Promise.resolve(response(emptyDefault))
  }))
  await act(async () => { root.render(createElement(Harness)); await settle() })
  expect(host.textContent).toContain('发送方式暂时无法读取')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1200)); await settle() })
  expect(host.textContent).toContain('发送方式暂时无法读取')
  expect(reads).toBe(1)
})
