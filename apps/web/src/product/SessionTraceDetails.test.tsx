// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import SessionTraceDetails from './SessionTraceDetails'

let host: HTMLDivElement, root: Root
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const at = (second: number) => new Date(Date.UTC(2026, 11, 9, 0, 0, second)).toISOString()

afterEach(async () => { await act(async () => { root.unmount(); await settle() }); host.remove(); vi.unstubAllGlobals() })

it('closes the previous thought as soon as the next process row exists', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  const turnId = crypto.randomUUID(), stepId = crypto.randomUUID()
  const thinking = [
    { messageId: 'thinking:1', turnId, stepId, stepNo: 1, sequence: 1, text: '第一段思考', createdAt: at(1), active: true },
    { messageId: 'thinking:2', turnId, stepId, stepNo: 2, sequence: 4, text: '第二段思考', createdAt: at(4), active: true },
  ]
  await act(async () => {
    root.render(<SessionTraceDetails active runId={turnId} run={{ createdAt: at(0), completedAt: null } as never}
      assistants={[]} thinking={thinking} commentary={[]} tools={[]} questionsByTool={new Map()} />)
    await settle()
  })
  const rows = [...host.querySelectorAll('.agent-thinking')]
  expect(rows).toHaveLength(2)
  expect(rows[0]!.getAttribute('data-active')).toBe('false')
  expect(rows[0]!.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
  expect(rows[1]!.getAttribute('data-active')).toBe('true')
  expect(rows[1]!.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('true')
})
