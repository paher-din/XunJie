import { expect, it } from 'vitest'
import { orderedAgentTrace } from './trace-order'

it('interleaves thinking, process narration and tools by Step and event time', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 10, 16, 0, 0, second)).toISOString()
  const ordered = orderedAgentTrace([
    { id: 'thinking-2', stepNo: 2, createdAt: at(4) },
    { id: 'thinking-1', stepNo: 1, createdAt: at(1) },
    { id: 'thinking-tie', stepNo: 1, createdAt: at(2) },
  ], [
    { id: 'commentary-1', stepNo: 1, createdAt: at(2) },
  ], [
    { id: 'tool-2', stepNo: 2, createdAt: at(5) },
    { id: 'tool-1', stepNo: 1, createdAt: at(2) },
  ])
  expect(ordered.map(entry => entry.item.id)).toEqual([
    'thinking-1', 'thinking-tie', 'commentary-1', 'tool-1', 'thinking-2', 'tool-2',
  ])
})

it('never lets stale Step metadata move a newer row before an older one', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 10, 16, 0, 0, second)).toISOString()
  const ordered = orderedAgentTrace([], [
    { id: 'late-answer', stepNo: 9, createdAt: at(6) },
  ], [
    { id: 'early-tool', stepNo: 1, createdAt: at(2) },
    { id: 'middle-tool', stepNo: 3, createdAt: at(4) },
  ])
  expect(ordered.map(entry => entry.item.id)).toEqual(['early-tool', 'middle-tool', 'late-answer'])
})

it('prefers the durable event sequence over a tied or skewed createdAt', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 10, 16, 0, 0, second)).toISOString()
  const ordered = orderedAgentTrace([], [
    { id: 'narration-before-question', stepNo: 2, sequence: 8, createdAt: at(9) },
    { id: 'answer-after-question', stepNo: 1, sequence: 12, createdAt: at(1) },
  ], [
    { id: 'question', stepNo: 1, sequence: 10, createdAt: at(9) },
  ])
  expect(ordered.map(entry => entry.item.id)).toEqual([
    'narration-before-question', 'question', 'answer-after-question',
  ])
})
