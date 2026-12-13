import { expect, it } from 'vitest'
import type { ModelConfiguration } from '@xunjie/contracts/model-connections'
import { runChat } from './chat'
import { createThinkingProgress } from './thinking-progress'

it('keeps split credentials out of live and final thinking', () => {
  const received: string[] = [], secret = 'synthetic-test-secret'
  const thinking = createThinkingProgress(secret, text => received.push(text))
  thinking.append('检查条件。'.repeat(10) + 'synthetic-test-')
  thinking.append('secret')
  thinking.finish()
  expect(received.length).toBeGreaterThan(0)
  expect(received.every(text => !text.includes(secret))).toBe(true)
  expect(received.at(-1)).toContain('[redacted]')
})

it('flushes short final text without generating placeholders', () => {
  const received: string[] = [], thinking = createThinkingProgress('synthetic-test-secret', text => received.push(text))
  thinking.append('检查条件'); thinking.finish()
  expect(received.at(-1)).toBe('检查条件')
})

it('keeps streaming past 16k and preserves Unicode across chunk and redaction boundaries', () => {
  const received: string[] = []
  const progress = createThinkingProgress('test-secret', text => received.push(text))
  const prefix = '甲'.repeat(15999)
  const suffix = '后续内容'.repeat(20000)
  progress.append(prefix + '\uD83E')
  progress.append('\uDDEA' + '乙'.repeat(9))
  progress.append(suffix)
  expect(received.at(-1)).toContain('🧪' + '乙'.repeat(9) + '后续内容')
  const length = received.length
  progress.append('')
  progress.append(undefined)
  expect(received).toHaveLength(length)
  progress.append('末尾')
  expect(received.at(-1)!.length).toBeGreaterThan(90000)
  progress.finish()
  expect(received.every(text => !/[\uD800-\uDBFF]$/.test(text))).toBe(true)
  expect(received.at(-1)).toBe(prefix + '🧪' + '乙'.repeat(9) + suffix + '末尾')
})

it('streams command-code reasoning and reasoning_details without duplicate fragments', async () => {
  const config: ModelConfiguration = {
    connectionId: crypto.randomUUID(),
    name: 'CommandCode Test',
    protocol: 'chat-completions',
    baseUrl: 'https://api.commandcode.ai/provider/v1',
    path: '/chat/completions',
    modelId: 'deepseek/deepseek-v4.1-flash',
    dialect: 'command-code',
    parameterMode: 'thinking',
    enabled: true,
  }
  const thinkingUpdates: string[] = []
  const sse = [
    { choices: [{ index: 0, delta: { role: 'assistant', reasoning: '先查组件库。', reasoning_details: [{ type: 'reasoning.text', text: '先查组件库。', format: 'unknown', index: 0 }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { reasoning_details: [{ type: 'reasoning.text', text: '再定方案。', format: 'unknown', index: 0 }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: '好的' }, finish_reason: 'stop' }] },
  ].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n'
  const mockFetch = (async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch
  const result = await runChat(
    config,
    'synthetic-command-key',
    { model: config.modelId, messages: [{ role: 'user', content: 'hi' }], stream: true },
    new AbortController().signal,
    10_000,
    undefined,
    undefined,
    mockFetch,
    undefined,
    undefined,
    undefined,
    text => thinkingUpdates.push(text),
  )
  expect(result.state).toBe('completed')
  expect(result.text).toBe('好的')
  expect(thinkingUpdates.at(-1)).toBe('先查组件库。再定方案。')
})
