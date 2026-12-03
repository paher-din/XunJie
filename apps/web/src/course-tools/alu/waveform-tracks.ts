import type { AluVcdChange, AluVcdSignal, AluWaveRange } from '@xunjie/contracts/alu-waveform'
import type { AluBoardMapping } from './mapping'

export type RangeSignal = Pick<AluVcdSignal, 'id' | 'width'> & { atFrom: AluVcdChange | null; changes: AluVcdChange[] }
export type RangeCopy = { range: AluWaveRange; signals: RangeSignal[] }
type Port = keyof AluBoardMapping['inputs'] | keyof AluBoardMapping['outputs']

export function signalName(id: string): string {
  const leaf = id.match(/(?:\\[\\.]|[^.\\])+/g)?.at(-1) ?? id
  return leaf.replace(/\\([\\.])/g, '$1')
}

// Only the published component scaffold's public ports are connected to physical pins.
const publicPort = (id: string) => /^experiment\.(A|B|M|S|Cin|F|Cout)(?:\[-?\d+(?::-?\d+)?\])?$/.exec(id)?.[1] as Port | undefined

export function groupSignals<Signal extends { id: string }>(signals: readonly Signal[]) {
  const byPort = new Map<Port, Signal[]>()
  const other: Signal[] = []
  for (const signal of signals) {
    const port = publicPort(signal.id)
    if (!port) { other.push(signal); continue }
    const entries = byPort.get(port)
    if (entries) entries.push(signal)
    else byPort.set(port, [signal])
  }
  return {
    outputs: (['F', 'Cout'] as const).flatMap(port => byPort.get(port) ?? []),
    inputs: (['A', 'B', 'M', 'S', 'Cin'] as const).flatMap(port => byPort.get(port) ?? []),
    other,
  }
}

export const plotWidth = 1000
export const plotHigh = 8
export const plotLow = 32
export const specialStates = { unknown: 'X 未知', highz: 'Z 高阻', mixed: '含 X 和 Z', missing: '未取得' } as const
type TraceKind = 'binary' | keyof typeof specialStates
export type TraceSample = { tick: string; value: string | null; kind: TraceKind; x: number; y: number }
export type WaveTrack = { name: string; id: string; pin?: string; samples: TraceSample[] }

export function plotX(tick: bigint, start: bigint, span: bigint) {
  return span === 0n ? plotWidth / 2 : Number((tick - start) * BigInt(plotWidth * 1000) / span) / 1000
}

function plotSamples(signal: RangeSignal, range: AluWaveRange, offset?: number): TraceSample[] {
  const start = BigInt(range.fromTick), span = BigInt(range.toTick) - start
  const scalar = offset !== undefined || signal.width === 1
  const valueOf = (value: string) => offset === undefined ? value : value[offset]!
  function sample(tick: string, value: string | null): TraceSample {
    let kind: TraceKind = 'binary'
    if (value === null) kind = 'missing'
    else if (value.includes('X')) kind = value.includes('Z') ? 'mixed' : 'unknown'
    else if (value.includes('Z')) kind = 'highz'
    const y = scalar && kind === 'binary' ? (value === '1' ? plotHigh : plotLow) : (plotHigh + plotLow) / 2
    return { tick, value, kind, x: plotX(BigInt(tick), start, span), y }
  }
  const samples = [sample(range.fromTick, signal.atFrom ? valueOf(signal.atFrom.value) : null)]
  for (const change of signal.changes) {
    const value = valueOf(change.value)
    if (change.timeTick !== range.fromTick && value !== samples.at(-1)!.value)
      samples.push(sample(change.timeTick, value))
  }
  return samples
}

export function valueAtTick(samples: TraceSample[], tick: bigint): string | null {
  let low = 0, high = samples.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (BigInt(samples[middle]!.tick) <= tick) low = middle + 1
    else high = middle
  }
  return samples[low - 1]?.value ?? null
}

export function signalTracks(signal: RangeSignal, range: AluWaveRange, mapping: AluBoardMapping | null | undefined,
  expansion: ReadonlyMap<string, boolean>) {
  const port = publicPort(signal.id)
  const expandable = signal.width > 1 && signal.width <= 64
  const expanded = expandable && (expansion.get(signal.id) ?? Boolean(port))
  const output = port === 'F' || port === 'Cout'
  const pins = port && mapping ? (output ? mapping.outputs[port] : mapping.inputs[port]) : undefined
  let busPins: string | undefined
  if (signal.width > 1 && pins?.length === signal.width) {
    const step = pins[1]! - pins[0]!
    const consecutive = Math.abs(step) === 1 && pins.every((pin, index) => pin === pins[0]! + index * step)
    busPins = (output ? 'LED' : 'SW') + (consecutive ? `${pins[0]}–${pins.at(-1)}` : pins.join(','))
  }
  const indices = /\[(-?\d+)(?::(-?\d+))?\]$/.exec(signal.id)
  const left = indices ? BigInt(indices[1]!) : BigInt(signal.width - 1)
  const right = indices ? BigInt(indices[2] ?? indices[1]!) : 0n
  const tracks: WaveTrack[] = Array.from({ length: expanded ? signal.width : 1 }, (_, offset) => {
    const bit = left + BigInt(offset) * (left <= right ? 1n : -1n)
    const id = expanded ? signal.id.replace(/\[-?\d+(?::-?\d+)?\]$/, '') + '[' + bit + ']' : signal.id
    // A full port uses declared MSB-first order. A separately dumped bit or slice keeps its explicit index.
    let pin: string | undefined
    if (pins && (expanded || signal.width === 1)) {
      const index = pins.length === signal.width ? offset : indices ? pins.length - 1 - Number(bit) : -1
      if (pins[index] !== undefined) pin = (output ? 'LED' : 'SW') + pins[index]
    }
    return { name: signalName(id), id, pin, samples: plotSamples(signal, range, expanded ? offset : undefined) }
  })
  return { signal, expandable, expanded, tracks, busPins }
}
