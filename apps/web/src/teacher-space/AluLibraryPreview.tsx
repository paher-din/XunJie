import { useEffect, useState } from 'react'
import type { ComponentImport } from '@xunjie/contracts/components'
import { Button } from '@xunjie/ui/foundation'
import boardMapping from '../../../../components/alu-experiment/board-mapping.json'
import { checkPreview } from '../course-tools/alu/preview-runtime'
import { AluBoard } from '../course-tools/alu/AluBoard'
import { NumericEditor } from '../course-tools/alu/NumericEditor'
import { parseAluBoardMapping } from '../course-tools/alu/mapping'
import { controlsOf, readAluState } from '../course-tools/alu/state'
import type { AluRow } from '../tool-execution/adapters/alu-check'

import sampleSource from './alu-preview.sv?raw'
import '../course-tools/alu/alu.css'

const mapping = parseAluBoardMapping(boardMapping)!

export function AluLibraryPreview({ bundle, onStateChange }: { bundle: ComponentImport; onStateChange(value: unknown): void }) {
  const [inputs, setInputs] = useState(() => controlsOf(readAluState(bundle.manifest.initialState)))
  const [rows, setRows] = useState<Map<number, AluRow>>()
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setRows(undefined)
    setError('')
    void checkPreview(bundle, [{ path: 'alu.sv', content: sampleSource }], controller.signal).then(result => {
      if (result.report.verdict !== 'pass') throw new Error('示例未通过全量检查。')
      if (!controller.signal.aborted) setRows(result.rows)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => controller.abort()
  }, [bundle, attempt])
  useEffect(() => {
    onStateChange({ ...readAluState(bundle.manifest.initialState), ...inputs })
  }, [bundle, inputs, onStateChange])
  const { A, B, M, S, Cin } = inputs
  const row = rows?.get((M << 11) | (S << 9) | (A << 5) | (B << 1) | Cin)
  return <section className="alu-preview-layout" aria-label="ALU 实验预览">
    <AluBoard values={inputs} mapping={mapping} canPractice waiting={!rows && !error}
      reading={row ? { state: 'binary', f: row.f, cout: row.cout } : { state: error ? 'incomplete' : 'waiting' }}
      onChange={(control, update) => setInputs(old => ({ ...old, [control]: update(old[control]) }))} />
    <div className="alu-preview-inputs">
      <h2>实验输入</h2>
      <p>拨动板上的开关，或输入数值，查看示例作品的 F 和 Cout。</p>
      <NumericEditor values={inputs} disabled={false} onChange={(control, value) => setInputs(old => ({ ...old, [control]: value }))} />
      <p role="status">{error || (rows ? `示例作品已通过 ${rows.size} 组输入检查。` : '正在用组件内的 Icarus 编译并检查示例作品…')}</p>
      {error && <Button variant="outline" onClick={() => setAttempt(old => old + 1)}>重新运行示例</Button>}
    </div>
  </section>
}
