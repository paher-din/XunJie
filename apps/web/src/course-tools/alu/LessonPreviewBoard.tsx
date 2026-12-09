import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { isAluCodeWork } from '@xunjie/contracts/alu-learning'
import { componentImportSchema, type ComponentBinding, type ComponentImport } from '@xunjie/contracts/components'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { Button } from '@xunjie/ui/foundation'
import { learningSubjectRequest } from '../../product/learningTransport'
import { useActivitySession } from '../../product/ActivitySession'
import { sha256 } from '../../component-preparation/device'
import { AluBoard, type AluReading } from './AluBoard'
import { NumericEditor } from './NumericEditor'
import { parseAluBoardMapping } from './mapping'
import defaultMapping from '../../../../../components/alu-experiment/board-mapping.json'
import { controlsOf, readAluState } from './state'
import { checkPreview, observePreview } from './preview-runtime'
import { usePreviewTraces } from './PreviewTraces'
import './alu.css'

export function LessonPreviewBoard({ activity, binding, spaceKey, namespace, authorized }: {
  activity: LearningActivity; binding: ComponentBinding; spaceKey: string; namespace: string; authorized: boolean
}) {
  const { workspace } = useActivitySession()
  const work = useSyncExternalStore(workspace.subscribe, workspace.snapshot)
  const [bundle, setBundle] = useState<ComponentImport>()
  const [attempt, setAttempt] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [inputs, setInputs] = useState(() => controlsOf(readAluState(binding.definition.manifest.initialState)))
  const [enabled, setEnabled] = useState<{ path: string; content: string }[]>()
  const [checkMessage, setCheckMessage] = useState('')
  const checking = useRef<AbortController | null>(null)
  const [reading, setReading] = useState<AluReading>({ state: 'none' })
  const publish = usePreviewTraces()?.publish
  const mapping = useMemo(() => parseAluBoardMapping(binding.configuration.boardMapping ?? defaultMapping), [binding])
  const allowed = authorized && work.ready && !work.conflict && !workspace.isReadOnly() && !workspace.accessDenied()
  useEffect(() => {
    let live = true
    const preview = activity.lessonPreview
    if (!authorized || !preview) return
    const manifest = binding.definition.manifest
    setLoadError('')
    void learningSubjectRequest(activity.identity, spaceKey, namespace, 'teacher-task-design', { courseId: preview.courseId,
      command: { action: 'readActivityComponent', tool: { key: binding.key, title: binding.configuration.title, placement: binding.configuration.placement,
        componentId: manifest.componentId, version: manifest.version, sha256: manifest.entry.sha256, sourceReleaseId: preview.sourceReleases[binding.key] } } },
      30000, undefined, true).then(async result => {
      const parsed = componentImportSchema.parse(result)
      if (await sha256(new TextEncoder().encode(JSON.stringify(parsed.manifest))) !== binding.definition.digest) throw new Error('实验板版本已变化。')
      if (live) setBundle(parsed)
    }).catch(reason => { if (live) setLoadError(reason instanceof Error ? reason.message : '读取实验板失败。') })
    return () => { live = false }
  }, [activity, binding, spaceKey, namespace, authorized, attempt])
  useEffect(() => {
    if (!allowed || !bundle || !enabled) return
    const controller = new AbortController()
    setReading({ state: 'waiting' }); setError(''); publish?.(binding.key, null)
    void observePreview(bundle, enabled, inputs, controller.signal).then(sample => {
      if (controller.signal.aborted) return
      setReading({ state: /[xz]/i.test(sample.f + sample.cout) ? 'unknown' : 'binary', f: sample.f, cout: sample.cout })
      publish?.(binding.key, { id: crypto.randomUUID(), vcd: sample.vcd,
        label: `${binding.configuration.title} · A=${inputs.A} B=${inputs.B} M=${inputs.M} S=${inputs.S} Cin=${inputs.Cin}` })
    }).catch(reason => { if (!controller.signal.aborted) { setReading({ state: 'incomplete' }); setError(reason instanceof Error ? reason.message : String(reason)) } })
    return () => controller.abort()
  }, [allowed, enabled, inputs, bundle, publish, binding])
  const sources = work.files.filter(isAluCodeWork)
  useEffect(() => {
    setCheckMessage('')
    return () => { checking.current?.abort(); checking.current = null }
  }, [enabled, allowed, bundle])
  async function checkEnabled() {
    if (!allowed || !enabled || !bundle || checking.current) return
    const controller = new AbortController()
    checking.current = controller
    setCheckMessage('正在检查全部输入…')
    try {
      const { report } = await checkPreview(bundle, enabled, controller.signal)
      if (!controller.signal.aborted) setCheckMessage(report.verdict === 'pass' ? '4096 组输入全部通过。'
        : `完整对照 ${report.fullyComparedInputs} 组，反例 ${report.counterexampleTotal} 组。`)
    } catch (reason) {
      if (!controller.signal.aborted) setCheckMessage(reason instanceof Error ? reason.message : '检查未完成。')
    } finally { if (checking.current === controller) checking.current = null }
  }
  return <section className="alu-preview-layout" aria-label="试玩实验板">
    {mapping && <AluBoard mapping={mapping} values={inputs} reading={reading} canPractice={allowed} waiting={reading.state === 'waiting'}
      onChange={(key, update) => setInputs(old => ({ ...old, [key]: update(old[key]) }))} />}
    <div className="alu-preview-inputs"><h2>实验输入</h2>
      <NumericEditor values={inputs} disabled={!allowed} onChange={(key, value) => setInputs(old => ({ ...old, [key]: value }))} />
      <Button variant="primary" disabled={!allowed || !bundle || !sources.some(file => file.name === 'alu.sv')}
        onClick={() => setEnabled(sources.map(file => ({ path: file.name, content: file.value })))}>运行并启用作品</Button>
      {enabled && <Button variant="outline" disabled={!allowed || !!checking.current || reading.state === 'waiting'}
        onClick={() => void checkEnabled()}>检查全部输入</Button>}
      {enabled && (enabled.length !== sources.length || enabled.some(file => !sources.some(source => source.name === file.path && source.value === file.content)))
        && <p>代码有修改。再次运行即可启用当前作品。</p>}
      {checkMessage && <p role="status">{checkMessage}</p>}
      {!sources.some(file => file.name === 'alu.sv') && <p>在作品中创建 alu.sv 后即可运行。</p>}
      {loadError && <Button variant="outline" onClick={() => setAttempt(old => old + 1)}>重新加载实验板</Button>}
      {(error || loadError) && <pre role="alert">{error || loadError}</pre>}
    </div>
  </section>
}
