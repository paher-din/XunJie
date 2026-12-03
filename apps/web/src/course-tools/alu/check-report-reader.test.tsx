import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ExecutionRecord } from '../../tool-execution/ledger'
import { analyzeCheck } from '../../tool-execution/adapters/alu-check'
import { CheckReportTool } from './CheckReport'
import { readCheckArtifact } from './check-report-reader'
import { artifact, observations, report, rounds } from './check-report-test-fixture'

const record = { requestId: crypto.randomUUID(), executionRef: crypto.randomUUID(), createdAt: Date.now(),
  action: { protocolVersion: 3, execution: { operation: { operationId: 'check-all' }, basis: { works: [] } } },
  query: { state: 'succeeded', statusKnowledge: 'confirmed' } } as unknown as ExecutionRecord
const render = (value: ReturnType<typeof readCheckArtifact>) => renderToStaticMarkup(<CheckReportTool record={record}
  active={false} canStart report={value.report} observations={value.observations} diagnostics={value.diagnostics}
  resources={value.resources} error={value.error} loading={false} onUseInput={() => {}} onRecheck={() => {}}
  onStop={() => {}} onQuery={() => {}} />)

describe('retained ALU check reports require complete evidence before displaying pass', () => {
  it('reads all four complete sampled rounds and their retained traces', () => {
    const read = readCheckArtifact(artifact())
    expect(read.error).toBe('')
    expect(render(read)).toContain('4096 组检查通过')
  })
  it.each(['check-observations.json', 'diagnostics.txt', 'check-traces.json'])('keeps a missing %s from becoming a displayed pass', name => {
    const input = artifact(); input.resources = input.resources.filter(item => item.name !== name)
    const read = readCheckArtifact(input)
    expect(read.error).toContain(name)
    expect(read.report?.verdict).toBe('pass')
    expect(render(read)).not.toContain('4096 组检查通过')
    expect(render(read)).toContain('不能显示通过')
    expect(render(read)).not.toContain('alu-verdict-pass')
  })
  it.each(['check-report.json', 'check-observations.json', 'check-traces.json'])('rejects damaged JSON in %s without changing to an older report', name => {
    const input = artifact()
    if (name === input.name) input.text = '{invalid'
    else input.resources.find(item => item.name === name)!.text = '{invalid'
    const read = readCheckArtifact(input)
    expect(read.error).toContain(name)
    expect(render(read)).not.toContain('4096 组检查通过')
  })
  it('rejects a pass whose original rows repeat an index even when all summary counts claim complete coverage', () => {
    const input = artifact(), changed = structuredClone(observations)
    changed.rounds[0]!.rows[1] = changed.rounds[0]!.rows[0]!
    input.resources[0]!.text = JSON.stringify(changed)
    const read = readCheckArtifact(input)
    expect(read.error).toContain('原始采样与通过报告不一致')
    expect(render(read)).not.toContain('4096 组检查通过')
  })
  it('treats a missing per-round VCD as incomplete evidence', () => {
    const input = artifact(), trace = JSON.parse(input.resources[2]!.text)
    trace.rounds[2].vcd = null; trace.rounds[2].vcdBytes = null
    input.resources[2]!.text = JSON.stringify(trace)
    const read = readCheckArtifact(input)
    expect(read.error).toContain('第 3 轮 VCD 缺失')
    expect(render(read)).not.toContain('4096 组检查通过')
  })
  it('retains readable failure counterexamples when a secondary resource is missing', () => {
    const wrong = structuredClone(rounds)
    for (const round of wrong) round.rows[0] = { index: 0, f: '0000', cout: '0' }
    const failed = analyzeCheck(wrong), input = artifact()
    input.text = JSON.stringify({ ...report, ...failed, rounds: report.rounds })
    input.resources = input.resources.filter(item => item.name !== 'check-observations.json')
    const read = readCheckArtifact(input)
    expect(read.report?.verdict).toBe('fail')
    expect(read.report?.counterexamples).toHaveLength(1)
    expect(read.error).toContain('check-observations.json')
    expect(render(read)).toContain('index 0')
    expect(render(read)).toContain('发现行为错误')
    expect(render(read)).not.toContain('4096 组检查通过')
  })
})
