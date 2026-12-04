// @vitest-environment jsdom
import { transferableAbortController } from 'node:util'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LearningApp } from './LearningApp'
import { toast } from '@xunjie/ui/feedback'

vi.mock('../lib/theme', () => ({ useTheme: () => ({ preference: 'system', resolved: 'light' }) }))
vi.mock('../components/ProductShell', () => ({ ProductShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }))
vi.mock('./ProductSettings', () => ({ ProductSettings: ({ schoolControls, accountFeedback }: { schoolControls: ReactNode; accountFeedback?: ReactNode }) => <>{accountFeedback}{schoolControls}</> }))
vi.mock('./PersonalModelSettings', () => ({ PersonalModelSettings: () => null }))
vi.mock('./ModelSelection', () => ({ useModelSelection: () => ({}) }))
vi.mock('./ProductConversationHistory', () => ({
  conversationTitle: () => '', ProductConversationHistory: () => null,
  useConversationHistory: () => ({ items: [], archivedIds: [], ready: true }),
}))

let root: Root, host: HTMLDivElement
let connects: Array<{ schoolEndpoint: string; loginName: string; password: string }>
let connectResponse: Response | null
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const settle = async () => { for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setTimeout(resolve, 0)) }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const abort = transferableAbortController()
  vi.stubGlobal('AbortController', abort.constructor)
  vi.stubGlobal('AbortSignal', abort.signal.constructor)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(window, 'open').mockReturnValue(null)
  localStorage.clear(); sessionStorage.clear()
  localStorage.setItem('xj.first-run.v1', JSON.stringify({ version: 1, status: 'complete', role: 'student', mode: 'local', updatedAt: Date.now() }))
  history.replaceState(null, '', '/?space=personal&settings=account')
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  connects = []; connectResponse = null
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit = {}) => {
    const route = url.replace('/api/learning/', '')
    if (route === 'context') return response({ clientNamespace: 'test', profile: 'local', identities: [{ key: 'personal', identity: {
      environmentId: '00000000-0000-4000-8000-000000000001', spaceId: '00000000-0000-4000-8000-000000000002',
      principalId: '00000000-0000-4000-8000-000000000003', kind: 'personal', name: '个人学习空间',
    } }] })
    if (route === 'activities') return response([])
    if (route === 'client/connect') {
      connects.push(JSON.parse(options.body as string))
      if (connectResponse) return connectResponse
      return response({ connectionId: 'connection' })
    }
    throw new Error('Unexpected route ' + route)
  }))
})
afterEach(async () => {
  toast.dismiss()
  await act(async () => { root.unmount(); await settle() })
  host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

const fill = async (selector: string, value: string) => act(async () => {
  const input = host.querySelector<HTMLInputElement>(selector)!
  expect(input).not.toBeNull()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

async function submitSchool(schoolEndpoint = 'https://school.example.edu', account = 'student-one', password = 'synthetic-passphrase') {
  await act(async () => { root.render(<LearningApp />); await settle() })
  const add = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === '登录学校')!
  await act(async () => { add.click(); await settle() })
  await fill('#fr-school-endpoint', schoolEndpoint)
  await fill('#fr-school-account', account)
  await fill('#fr-school-password', password)
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await settle() })
  await act(async () => { await settle() })
}

it.each([
  'http://127.0.0.1:57417/?space=personal&view=agent&settings=models',
  'https://school.example.edu/login',
  'https://school.example.edu/?settings=models',
  'https://school.example.edu/#account',
  'https://student:password@school.example.edu',
  'http://school.example.edu',
])('rejects an invalid school entry without opening a window or starting a connection: %s', async schoolEndpoint => {
  await submitSchool(schoolEndpoint)
  expect(window.open).not.toHaveBeenCalled()
  expect(connects).toEqual([])
  expect(host.textContent).toContain('学校入口')
  expect(host.querySelector<HTMLInputElement>('#fr-school-endpoint')?.value).toBe(schoolEndpoint)
})

it('rejects this product origin as a school even when the URL has no query', async () => {
  await submitSchool(location.origin)
  expect(window.open).not.toHaveBeenCalled()
  expect(connects).toEqual([])
  expect(host.textContent).toContain('学校入口不能是当前设备')
})

it('connects on the same page without opening a window', async () => {
  await submitSchool()
  expect(window.open).not.toHaveBeenCalled()
  expect(connects).toEqual([{ requestId: expect.any(String), schoolEndpoint: 'https://school.example.edu', loginName: 'student-one', password: 'synthetic-passphrase' }])
  expect(host.querySelector('#fr-school-password')).toBeNull()
})

it.each([400, 403, 503])('stays on the editable page without opening a window when connection returns HTTP %s', async status => {
  connectResponse = response({ error: status === 400 ? 'invalid' : status === 403 ? 'forbidden' : 'unavailable' }, status)
  await submitSchool()
  expect(window.open).not.toHaveBeenCalled()
  expect(host.querySelector('#fr-school-endpoint')).not.toBeNull()
  expect(host.querySelector<HTMLInputElement>('#fr-school-endpoint')?.value).toBe('https://school.example.edu')
  expect(host.textContent).toContain(status === 403 ? '学校账号或密码不正确' : status === 400 ? '请检查填写的内容' : '暂时无法连接原服务')
})
