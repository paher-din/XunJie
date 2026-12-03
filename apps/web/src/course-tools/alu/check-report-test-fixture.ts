import { randomUUID } from 'node:crypto'
import type { ExecutionRetainedResource } from '@xunjie/contracts/execution'
import { analyzeCheck, CHECK_ROUNDS, expectedAlu, indexInputs, type CheckRoundResult } from '../../tool-execution/adapters/alu-check'
import type { AluCheckObservations, AluCheckReport } from './CheckReport'

const vcd = '$var wire 4 ! F $end\n$enddefinitions $end\n#1000\nb0000 !\n'
export const rounds: CheckRoundResult[] = CHECK_ROUNDS.map(spec => ({ ...spec, status: 'completed', observationState: 'complete',
  rows: Array.from({ length: 4096 }, (_, index) => ({ index, ...expectedAlu(indexInputs(index)) })), diagnostics: [], durationMs: 10, vcd }))
const analysis = analyzeCheck(rounds)
const source: AluCheckReport['source'] = { adapterId: 'icarus-alu', adapterVersion: 1, bundleIdentity: 'a'.repeat(64),
  dependencyId: 'b'.repeat(64), suiteVersion: 1, scaffold: { path: 'check.sv', sha256: 'c'.repeat(64), version: 1 },
  rule: { version: 1, digest: 'd'.repeat(64) }, works: [{ name: 'alu.sv', contentId: randomUUID(), sha256: 'e'.repeat(64) }] }
export const report: AluCheckReport = { ...analysis, formatVersion: 1, kind: 'alu-check', createdAt: new Date().toISOString(), source,
  rounds: rounds.map(round => ({ ...round, rows: 4096, invalidRows: 0, vcdBytes: Buffer.byteLength(vcd) })) }
export const observations: AluCheckObservations = { formatVersion: 1, kind: 'alu-check-observations', totalInputs: 4096,
  plannedSamples: 16384, verdict: 'pass', counterexamples: [], rounds: rounds.map(round => ({ ...round, invalid: [],
    rows: round.rows.flatMap(row => 'invalid' in row ? [] : [[row.index, row.f, row.cout] as [number, string, string]]) })) }
const resource = (name: string, text: string): ExecutionRetainedResource => ({ contentId: randomUUID(), name,
  text, mediaType: name.endsWith('.json') ? 'application/json' : 'text/plain', sha256: 'f'.repeat(64), byteLength: Buffer.byteLength(text) })
export const artifact = () => ({ name: 'check-report.json', text: JSON.stringify(report), resources: [
  resource('check-observations.json', JSON.stringify(observations)), resource('diagnostics.txt', ''),
  resource('check-traces.json', JSON.stringify({ formatVersion: 1, kind: 'alu-check-traces',
    rounds: rounds.map(round => ({ round: round.round, precursor: round.precursor, sampleTime: round.sampleTime,
      vcd: round.vcd, vcdBytes: Buffer.byteLength(vcd) })) })),
] })
