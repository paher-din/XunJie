// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as ui from '@xunjie/ui/settings'
import * as feedback from '@xunjie/ui/feedback'

let root: Root
const settle = async () => { await new Promise(resolve => setTimeout(resolve, 0)) }
const model = { id: 'original', contextWindow: '1000', maxOutput: '100', inputTypes: [], reasoningLevels: [] }
const provider = { id: 'p1', name: '原供应商', baseUrl: 'https://synthetic.invalid/v1', apiKey: '', hasKey: true, models: [model] }
function button(label: string) {
  const element = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === label)
  expect(element, label).toBeDefined()
  return element!
}
async function click(label: string) {
  await act(async () => { button(label).click(); await settle() })
  await act(async () => { await settle() })
}
async function draw(element: React.ReactNode) { await act(async () => { root.render(createElement(Fragment, null, createElement(feedback.Toaster), element)); await settle() }) }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} }))
  HTMLElement.prototype.scrollIntoView ??= vi.fn()
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount(); feedback.toast.dismiss(); await settle() })
  document.body.innerHTML = ''; vi.unstubAllGlobals()
})

it('moves radio focus and selection with arrow keys while skipping unavailable choices', async () => {
  const onChange = vi.fn()
  await draw(createElement(ui.RadioCard, { value: 'a', onChange, ariaLabel: '交互方式',
    options: [{ value: 'a', title: '方式 A' }, { value: 'b', title: '不可用', disabled: true }, { value: 'c', title: '方式 C' }] }))
  const radios = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  expect(radios.map(item => item.tabIndex)).toEqual([0, -1, -1])
  await act(async () => { radios[0].focus(); radios[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
  expect(document.activeElement).toBe(radios[2])
  expect(onChange).toHaveBeenLastCalledWith('c')
  await act(async () => radios[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
  expect(document.activeElement).toBe(radios[0])
  expect(onChange).toHaveBeenLastCalledWith('a')
})

it('keeps action availability controlled and dispatches each enabled action once', async () => {
  const onReload = vi.fn(), onToggle = vi.fn()
  const props = { saving: false, enabled: true, reloadDisabled: false, toggleDisabled: false, onReload, onToggle }
  await draw(createElement(ui.ModelConfigActions, props))
  await click('重新读取配置'); await click('停用个人模型')
  expect(onReload).toHaveBeenCalledTimes(1); expect(onToggle).toHaveBeenCalledTimes(1)
  await draw(createElement(ui.ModelConfigActions, { ...props, saving: true, reloadDisabled: true, toggleDisabled: true }))
  await click('重新读取配置'); await click('停用个人模型')
  expect(onReload).toHaveBeenCalledTimes(1); expect(onToggle).toHaveBeenCalledTimes(1)
})

it('preserves test feedback while another request disables the row', async () => {
  const onTest = vi.fn()
  await draw(createElement(ui.ModelConnectionTestRow, { testing: false, disabled: false, result: { ok: false, text: '结果未确认' }, onTest }))
  await click('连接测试'); expect(onTest).toHaveBeenCalledTimes(1)
  await draw(createElement(ui.ModelConnectionTestRow, { testing: true, disabled: true, result: { ok: false, text: '结果未确认' }, onTest }))
  await click('连接测试'); expect(onTest).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[role="status"]')?.textContent).toBe('结果未确认')
})

it('imports supplied capabilities, retains a failed save and closes only after confirmation', async () => {
  const onClose = vi.fn(), onSave = vi.fn().mockRejectedValueOnce(new Error('unconfirmed')).mockResolvedValue(undefined)
  const onTest = vi.fn(async () => ({ ok: true, text: '检查完成', models: [{ id: 'imported', name: '新模型', contextWindow: 2000, maxOutputTokens: 200 }] }))
  await draw(createElement(ui.ProviderSettingsDialog, { open: true, provider, preparation: false, onClose, onSave, onTest }))
  await click('连接测试')
  expect(onTest).toHaveBeenCalledWith({ id: 'p1', baseUrl: provider.baseUrl, apiKey: '' })
  await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="供应商可用模型"]')!.click(); await settle() })
  await act(async () => {
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.includes('新模型'))!
    option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); option.click(); await settle()
  })
  await click('保存')
  expect(onClose).not.toHaveBeenCalled()
  expect(document.querySelector('[data-sonner-toast][data-type="error"], [role="alert"]')?.textContent).toContain('保存未确认')
  expect(onSave.mock.calls[0][0].models.map((item: { id: string }) => item.id)).toEqual(['original', 'imported'])
  await click('保存'); expect(onClose).toHaveBeenCalledTimes(1)
})

it('unmounts a closed model form and starts the next dialog from its supplied model', async () => {
  const props = { preparation: false, providerDialog: null, modelDialog: { provider, model },
    onCloseProvider: vi.fn(), onCloseModel: vi.fn(), onSaveProvider: vi.fn(), onSaveModel: vi.fn(),
    onTestProvider: vi.fn(async () => ({ ok: true, text: '检查完成' })) }
  await draw(createElement(ui.LegacyModelDialogs, props))
  expect(document.querySelector<HTMLInputElement>('[placeholder^="模型 ID"]')?.value).toBe('original')
  await draw(createElement(ui.LegacyModelDialogs, { ...props, modelDialog: null }))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await draw(createElement(ui.LegacyModelDialogs, { ...props, modelDialog: { provider, model: { ...model, id: 'next' } } }))
  expect(document.querySelector<HTMLInputElement>('[placeholder^="模型 ID"]')?.value).toBe('next')
})

it('uses the adapter router handler without taking over modified link clicks', async () => {
  const { MemoryRouter, useHref, useLinkClickHandler, useLocation } = await import('react-router-dom')
  function Harness() {
    const href = useHref('/settings/agent'), onClick = useLinkClickHandler<HTMLAnchorElement>('/settings/agent')
    const location = useLocation()
    return createElement('div', null, createElement(ui.SettingsAgentLink, { href, onClick, 'data-discover': 'true' }),
      createElement('output', null, location.pathname))
  }
  await draw(createElement(MemoryRouter, { initialEntries: ['/settings/portrait'] }, createElement(Harness)))
  const link = document.querySelector('a')!
  expect(link.outerHTML).toContain('class="st-link"')
  let routerPreventedModifiedClick = true
  document.addEventListener('click', event => {
    routerPreventedModifiedClick = event.defaultPrevented
    // JSDOM cannot open a modified link in another browser tab.
    event.preventDefault()
  }, { once: true })
  await act(async () => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })); await settle() })
  expect(routerPreventedModifiedClick).toBe(false)
  expect(document.querySelector('output')?.textContent).toBe('/settings/portrait')
  await act(async () => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); await settle() })
  expect(document.querySelector('output')?.textContent).toBe('/settings/agent')
})
