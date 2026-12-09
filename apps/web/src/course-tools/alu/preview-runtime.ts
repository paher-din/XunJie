import { sampleAluRound } from '../../tool-execution/adapters/alu'
import { runtimeAdapter, type ComponentImport } from '@xunjie/contracts/components'
import { decodeBase64, sha256 } from '../../component-preparation/device'
import { verifiedIcarus } from '../../tool-execution/icarus-runtime'
import { ALU_TOTAL_INPUTS, analyzeCheck, CHECK_ROUNDS, type AluRow, type CheckRoundResult, type AluInputs } from '../../tool-execution/adapters/alu-check'
import { acquireSlot } from '../../tool-execution/runner'

async function compilePreview(bundle: ComponentImport, operation: 'run-single' | 'check-all',
  sources: { path: string; content: string }[], signal: AbortSignal) {
  const descriptor = runtimeAdapter(bundle.manifest)
  const op = descriptor?.operations.find(item => item.operationId === operation)
  const scaffold = descriptor?.resources.find(pin => pin.resourceId === op?.observation.scaffoldResourceId)
  if (!descriptor || !op || !scaffold) throw new Error('组件缺少仿真采样文件。')
  const resources: Record<string, Uint8Array> = Object.create(null)
  for (const pin of descriptor.resources) {
    if (pin !== scaffold && pin.role !== 'toolchain-wasm' && pin.role !== 'toolchain-script') continue
    const file = bundle.runtimeResources?.find(entry => entry.resourceId === pin.resourceId)
    if (!file) throw new Error('缺少组件资源 ' + pin.path)
    resources[pin.path] = decodeBase64(file.contentBase64)
  }
  const bytes = resources[scaffold.path]!
  if (await sha256(bytes) !== scaffold.sha256) throw new Error('采样文件校验失败。')
  if (sources.some(file => file.path === scaffold.path)) throw new Error('作品文件名与固定采样文件冲突。')
  const runtime = await verifiedIcarus(descriptor.bundleIdentity, resources)
  const compiled = await runtime.compile({ top: op.compile.top,
    sources: [...sources, { path: scaffold.path, content: new TextDecoder().decode(bytes) }],
    options: { includeDirs: op.compile.includeDirs, strictExprWidth: op.compile.strictExprWidth },
    entryFiles: [...op.compile.entryFiles, scaffold.path] }, { signal, timeoutMs: Math.min(op.budgets.compileTimeoutMs, 30000) })
  if (compiled.status !== 'completed') throw new Error(compiled.diagnostics?.join('\n') || '作品编译失败。')
  return { runtime, artifact: compiled.artifact, timeoutMs: Math.min(op.budgets.simulateTimeoutMs, 5000) }
}

export async function observePreview(bundle: ComponentImport, sources: { path: string; content: string }[], inputs: AluInputs, signal: AbortSignal) {
  const slot = await acquireSlot(1, 15000, signal)
  try {
    const { runtime, artifact, timeoutMs } = await compilePreview(bundle, 'run-single', sources, signal)
    const sample = await runtime.simulate({ artifact, expectedIndices: [0],
      plusargs: Object.entries(inputs).map(([key, value]) => `+${key}=${value}`) }, { signal, timeoutMs })
    if (sample.status !== 'completed') throw new Error(sample.diagnostics?.join('\n') || '仿真未完成。')
    const row = sample.observations[0]
    if (!row || 'invalid' in row || !sample.vcd || !['complete', 'complete-with-unknown'].includes(sample.observationState)) throw new Error('仿真采样不完整。')
    return { f: row.f, cout: row.cout, vcd: sample.vcd }
  } finally { slot.release() }
}

export async function checkPreview(bundle: ComponentImport, sources: { path: string; content: string }[], signal: AbortSignal) {
  const slot = await acquireSlot(1, 15000, signal)
  try {
    signal.throwIfAborted()
    const { runtime, artifact, timeoutMs } = await compilePreview(bundle, 'check-all', sources, signal)
    const indices = Array.from({ length: ALU_TOTAL_INPUTS }, (_, index) => index)
    const rounds: CheckRoundResult[] = []
    for (const spec of CHECK_ROUNDS) {
      signal.throwIfAborted()
      const round = await sampleAluRound(runtime, artifact, spec, indices, signal, timeoutMs)
      if (round.status !== 'completed') throw new Error(round.diagnostics.join('\n') || '示例采样未完成。')
      rounds.push({ ...round, vcd: null })
    }
    const report = analyzeCheck(rounds)
    const rows = new Map(rounds[0]!.rows.filter((row): row is AluRow => 'index' in row).map(row => [row.index, row]))
    return { report, rows }
  } finally { slot.release() }
}
