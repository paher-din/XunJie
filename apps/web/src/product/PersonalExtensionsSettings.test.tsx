// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import type { TeachingSkillCatalogEntry } from '@xunjie/contracts/agent-skills'
import { PersonalExtensionsSettings } from './PersonalExtensionsSettings'

const identity: SpaceIdentity = {
  environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID(),
  name: '测试者', kind: 'personal',
}
const skill: TeachingSkillCatalogEntry = {
  skillId: crypto.randomUUID(), version: 1, name: '分析思路', description: '核对依据后再解释',
  metadata: { name: 'evidence-analysis', description: '核对依据后再解释', dependencies: [], conflicts: [], 'allowed-tools': [] },
  source: 'local-package', packageVersion: '1.0', digest: 'a'.repeat(64), attachments: [],
  origin: 'personal', selected: true, disabled: false, required: false,
}
const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
const settle = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0)) }

let root: Root, host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('keeps skills and plugins in one 拓展 section and switches them from the rail', async () => {
  const read = vi.fn(async (url: string) => url === '/api/learning/skills'
    ? response({ skills: [skill], selections: [] }) : response([]))
  vi.stubGlobal('fetch', read)
  await act(async () => {
    root.render(createElement(PersonalExtensionsSettings, { identity, spaceKey: 'personal', namespace: 'test' }))
    await settle()
  })

  expect([...host.querySelectorAll('h2')].map(node => node.textContent)).toEqual(['拓展'])
  const rail = host.querySelector('[role="group"][aria-label="拓展类型"]')!
  const buttons = [...rail.querySelectorAll<HTMLButtonElement>('button')]
  expect(buttons.map(button => button.textContent)).toEqual(['技能', '插件'])
  expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true')
  expect(host.textContent).toContain('分析思路')
  expect(read.mock.calls.some(([url]) => url === '/api/learning/plugins')).toBe(false)

  const search = host.querySelector('[aria-label="搜索技能"]')
  await act(async () => { buttons[1]!.click(); await settle() })
  expect(buttons[1]!.getAttribute('aria-pressed')).toBe('true')
  expect(host.textContent).toContain('还没有插件')
  expect(host.querySelector('.personal-extensions-pane')!.hasAttribute('hidden')).toBe(true)
  expect(read.mock.calls.some(([url]) => url === '/api/learning/plugins')).toBe(true)

  await act(async () => { buttons[0]!.click(); await settle() })
  expect(host.textContent).toContain('分析思路')
  // 切走再回来仍是同一个技能面板，不重挂、不闪骨架。
  expect(host.querySelector('[aria-label="搜索技能"]')).toBe(search)
  expect(host.querySelector('.settings-skeleton--skills')).toBeNull()
})
