import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import { Icon } from '@xunjie/ui/icons'
import { componentStateName, courseWorkspaceTool, type ComponentBinding } from '@xunjie/contracts/components'
import exampleMapping from '../../../../../components/alu-experiment/board-mapping.json'
import { isExecutionAction, isTerminalExecutionState } from '@xunjie/contracts/execution'
import type { ExecutionRetainedResource } from '@xunjie/contracts/execution'
import type { LearningActivity, WorkFile } from '@xunjie/contracts/learning-data'
import { useActivitySession } from '../../product/ActivitySession'
import { runtimePreparation } from '../../component-preparation/runtime'
import { runtimeAction } from '../../tool-execution/runtime-action'
import { componentStateMediaType, readComponentState } from '../../tool-execution/action'
import type { ExecutionController } from '../../tool-execution/controller'
import type { ExecutionRecord } from '../../tool-execution/ledger'
import { isCompileFailure } from '../../tool-execution/compiler-log'
import { ExecutionPanel } from '../../product/ExecutionPanel'
import type { ComponentResultLocation } from '../../product/RuntimeTool'
import { AluBoard, type AluReading } from './AluBoard'
import { AluRulesPanel } from './AluRulesPanel'
import { CheckReportTool, type AluCheckObservations, type AluCheckReport } from './CheckReport'
import { NumericEditor } from './NumericEditor'
import { aluAdmission } from './coordination'
import { parseAluBoardMapping } from './mapping'
import { readCheckArtifact } from './check-report-reader'
import { protectCompositionNavigation } from '../../components/workspace/compositionNavigation'
import { aluCaseFromAction, isAluObservationAction, newAluCaseDraft } from '@xunjie/contracts/alu-learning'
import { predictionResultsHidden } from '@xunjie/contracts/course-help'
import type { ExecutionVisibility } from '../../tool-execution/retention'
import { editCase, isCurrentComparison, priorCaseSources, readCaseDraft } from './cases'
import { AluCaseEditor, AluCaseResults, AluComparisonTable } from './AluCases'
import { componentSource, useSemanticSource } from '../../components/workspace/references/SemanticSource'
import { useWorkspaceReferences } from '../../components/workspace/references'
import { controlsOf, defaultAluState, encodeEnabledBasis, parseEnabledBasis, readAluState, sameControls,
  type AluControl, type AluState, type EnabledBasis } from './state'
import { preparationMessage } from './preparation-message'
import './alu.css'

const operationName = (state: Pick<AluState, 'M' | 'S'>) => state.M === 0
  ? ['NOT A', 'A AND B', 'A OR B', 'A XOR B'][state.S] ?? '未知操作'
  : state.S === 0 ? 'A + B + Cin' : '保留组合'
const codeOf = (works: WorkFile[]) => works.filter(file => file.kind === 'code')
const codeSignature = (works: WorkFile[]) => codeOf(works).map(file => `${file.name}:${file.contentId}`).sort().join('|')
const sameCodeBasis = (left: ExecutionRecord, right: ExecutionRecord) =>
  codeSignature(left.action.execution.basis.works) === codeSignature(right.action.execution.basis.works)
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
const settled = (record: ExecutionRecord) => record.query.statusKnowledge === 'confirmed' && isTerminalExecutionState(record.query.state)
const executionStatusLabel: Partial<Record<ExecutionVisibility['state'], string>> = {
  queued: '等待执行', running: '执行中', succeeded: '已完成', failed: '未完成', cancelled: '已停止',
}
const LOCATION_QUERY_ATTEMPTS = 3
const PREPARATION_STATUS_DELAY = 300

/**
 * Hold the preparing line back for the first frames. The line sits above the workbench, and the
 * board is sized from the workbench height, so a line that appears and disappears during mount
 * would resize the whole board — the flash users see when switching back to the ALU tab.
 */
function useDeferredPreparation(active: boolean) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!active) { setShown(false); return }
    const timer = window.setTimeout(() => setShown(true), PREPARATION_STATUS_DELAY)
    return () => window.clearTimeout(timer)
  }, [active])
  return shown
}

function useResultVisibility(enabled: boolean, requestId: string | undefined, query: ExecutionRecord['query'] | undefined,
  token: string | undefined, workIds: string, freeObservationScope?: string) {
  const { workspace, execution } = useActivitySession()
  const contentId = query?.output?.contentId
  const terminalState = query?.statusKnowledge === 'confirmed' && isTerminalExecutionState(query.state) ? query.state : undefined
  const key = JSON.stringify([requestId, contentId, terminalState, token, workIds])
  const scope = freeObservationScope && JSON.stringify([workspace.key, requestId, contentId, freeObservationScope])
  const [confirmed, setConfirmed] = useState<{ key: string; scope: string | undefined; execution: ExecutionController; value: ExecutionVisibility | null }>()
  useEffect(() => {
    if (!enabled || !requestId) return
    let active = true
    let retry: ReturnType<typeof setTimeout> | undefined
    const verify = async (attempt: number) => {
      try {
        await workspace.flush()
        if (!active) return
        const result = await execution.visibility(requestId)
        if (!active) return
        const matchesState = (!contentId && !terminalState) || (result?.statusKnowledge === 'confirmed'
          && (terminalState ? result.state === terminalState : isTerminalExecutionState(result.state)))
        if (result && result.workIds.join(',') === workIds && matchesState) {
          setConfirmed({ key, scope, execution, value: result })
          return
        }
      } catch (error) {
        if (!active) return
        if ((error as { code?: string })?.code === 'forbidden') {
          setConfirmed({ key, scope, execution, value: null })
          return
        }
      }
      // A completed local result can reach the learning-data owner after several sync cycles.
      if (contentId || attempt < 10) {
        const delay = attempt < 8 ? Math.min(200 * (attempt + 1), 650) : 4000
        retry = setTimeout(() => void verify(attempt + 1), delay)
        return
      }
      setConfirmed({ key, scope, execution, value: null })
    }
    void verify(0)
    return () => { active = false; clearTimeout(retry) }
  }, [enabled, requestId, contentId, terminalState, key, scope, workIds, workspace, execution])
  if (!enabled || !confirmed || confirmed.execution !== execution) return undefined
  if (confirmed.key === key) return confirmed.value
  // Only an already confirmed free-observation result may survive an input-only recheck.
  return scope && confirmed.scope === scope && confirmed.value?.phase === 'free-observation'
    && confirmed.value.reveal && confirmed.value.statusKnowledge === 'confirmed' ? confirmed.value : undefined
}

function readingOf(record: ExecutionRecord | undefined, waiting: boolean): AluReading {
  if (waiting || !record) return { state: waiting ? 'waiting' : 'none' }
  if (!settled(record)) return { state: 'waiting' }
  if (record.query.state !== 'succeeded') return { state: 'incomplete' }
  const output = record.query.output?.output as { f?: string; cout?: string; observationState?: string } | undefined
  const f = output?.f ?? '', cout = output?.cout ?? ''
  if (/^[01]{4}$/.test(f) && /^[01]$/.test(cout)) return { state: 'binary', f, cout }
  if (/^[01xz]{4}$/.test(f) && /^[01xz]$/.test(cout)) return { state: 'unknown', f, cout }
  return { state: 'incomplete', f: f || undefined, cout: cout || undefined }
}

type RecordLookupOutcome = 'found' | 'missing' | 'unverified'

function useRecordLookup(execution: ExecutionController, requestId: string) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ requestId: string; attempt: number; outcome: RecordLookupOutcome }>()
  useEffect(() => {
    if (!requestId) { setResult(undefined); return }
    let active = true
    const finish = (outcome: RecordLookupOutcome) => {
      if (active) setResult({ requestId, attempt, outcome })
    }
    void execution.query(requestId).then(record => finish(record ? 'found' : 'missing'), () => finish('unverified'))
    return () => { active = false }
  }, [execution, requestId, attempt])
  const problem = requestId && result?.requestId === requestId && result.outcome !== 'found' ? result.outcome : undefined
  return { problem, retrying: !!problem && result?.attempt !== attempt, retry: () => setAttempt(value => value + 1) }
}

export function AluExperimentTool({ activity, binding, spaceKey, namespace, authorized, compact = false, location, waveformOnly = false }: {
  activity: LearningActivity
  binding: ComponentBinding
  spaceKey: string
  namespace: string
  authorized: boolean
  compact?: boolean
  location?: ComponentResultLocation
  waveformOnly?: boolean
}) {
  const { workspace, execution, actions } = useActivitySession()
  const work = useSyncExternalStore(workspace.subscribe, workspace.snapshot)
  const runs = useSyncExternalStore(execution.subscribe, execution.snapshot)
  const actionFacts = useSyncExternalStore(actions.subscribe, actions.snapshot)
  const manifest = binding.definition.manifest
  const rulesId = useId()
  const tabsId = useId()
  const [activeTab, setActiveTab] = useState<'workbench' | 'check' | 'history'>('workbench')
  const [rulesOpen, setRulesOpen] = useState(false)
  const rulesToggle = useRef<HTMLButtonElement>(null)
  const [historySubTab, setHistorySubTab] = useState<'alu' | 'exec'>('alu')
  const inputsId = useId()
  const [inputsOpen, setInputsOpen] = useState(true)
  const folded = compact && !inputsOpen
  const toolHost = useRef<HTMLElement>(null)
  useEffect(() => { if (toolHost.current && manifest.stateVersion === 3) return protectCompositionNavigation(toolHost.current) }, [manifest.stateVersion])
  const instanceId = `${activity.activityId}:${binding.key}`
  const admission = useMemo(() => aluAdmission(workspace, instanceId), [workspace, instanceId])
  const admitting = useSyncExternalStore(admission.subscribe, admission.isBusy)
  const standaloneBoard = courseWorkspaceTool(manifest) === 'board'
  const mapping = useMemo(() => parseAluBoardMapping(binding.configuration.boardMapping ?? (standaloneBoard ? exampleMapping : undefined)), [binding.configuration, standaloneBoard])
  const [ready, setReady] = useState(false)
  const [preparationSettled, setPreparationSettled] = useState(false)
  const preparingInFlight = !ready && !preparationSettled && authorized && !workspace.isReadOnly()
  const showPreparing = useDeferredPreparation(preparingInFlight)
  const showPreparation = !ready && (showPreparing || preparationSettled || !authorized || workspace.isReadOnly())
  const [preparationNote, setPreparationNote] = useState('正在准备实验环境…')
  const [preparationDetails, setPreparationDetails] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [note, setNote] = useState('')
  const [observeTick, setObserveTick] = useState(0)
  const [observationLimit, setObservationLimit] = useState(8)
  const [checkLimit, setCheckLimit] = useState(8)
  const [reportState, setReportState] = useState<{ key: string; execution: ExecutionController; loading: boolean; error: string
    report: AluCheckReport | null; observations: AluCheckObservations | null; diagnostics: string | null
    resources: ExecutionRetainedResource[]; primary: { name: string; mediaType: string; text: string } | null }>()
  const references = useWorkspaceReferences()
  const [counterexampleLocation, setCounterexampleLocation] = useState<{ index: number; token: string }>()

  // The click-time guards are kept beside the state so a reload can finish the same pending activation.
  const stateRef = useRef<AluState | null>(null)
  const enabledRecordRef = useRef<ExecutionRecord | undefined>(undefined)
  const activeCheckRef = useRef<ExecutionRecord | undefined>(undefined)
  const activeRunRef = useRef<ExecutionRecord | undefined>(undefined)
  const activeObservationRef = useRef<ExecutionRecord | undefined>(undefined)
  const queried = useRef(new Set<string>())
  const stopIds = useRef(new Map<string, string>())
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  useEffect(() => {
    let active = true
    setPreparationSettled(false)
    setPreparationNote('正在准备实验环境…')
    setPreparationDetails('')
    if (waveformOnly || !authorized || workspace.isReadOnly()) return
    const target = { activity, binding, spaceKey, namespace }
    void runtimePreparation.prepare(target, crypto.randomUUID()).then(result => {
      if (!active) return
      const message = preparationMessage(result)
      setReady(result.status === 'ready')
      setPreparationSettled(true)
      setPreparationNote(message.note)
      setPreparationDetails(message.details)
    }).catch(error => {
      if (!active) return
      setPreparationSettled(true)
      setPreparationNote(`实验准备未完成：${errorText(error)}`)
    })
    return () => { active = false }
  }, [activity, binding, spaceKey, namespace, authorized, workspace, attempt, waveformOnly])

  const current = useMemo(() => {
    try {
      return { ...readComponentState(workspace, binding, instanceId), stateError: '' }
    } catch (error) {
      return { file: undefined, contentId: null, content: manifest.initialState, stateError: errorText(error) }
    }
  }, [workspace, work.files, binding, instanceId, manifest])
  const [historyView, setHistoryView] = useState<{ key: string; selection: Partial<AluState> }>({ key: '', selection: {} })
  const hasPredictions = manifest.stateVersion === 3
  const newExperiment = hasPredictions && !current.file && !current.stateError && !workspace.isReadOnly() && !location
  const alu = { ...readAluState(current.content), ...(newExperiment ? { feedbackPolicy: 'hold' as const } : {}),
    ...(workspace.isReadOnly() && historyView.key === workspace.key ? historyView.selection : {}) }
  stateRef.current = alu
  const controls = controlsOf(alu)
  const basis = parseEnabledBasis(alu.enabledBasis)
  const records = runs.records.filter(record => record.action.execution.instance.instanceId === instanceId
    && record.action.scope.activityId === activity.activityId)
  const canLookUpRecord = authorized && !workspace.accessDenied() && runs.ready && work.ready && actionFacts.ready
  // A selection can already point to a saved action while its execution record is being accepted.
  const awaitingAcceptance = (requestId: string) => actionFacts.items.some(item => item.input.requestId === requestId
    && !['accepted', 'failed', 'cancelled'].includes(item.phase))
  const enabledRecord = basis ? records.find(record => record.requestId === basis.requestId) : undefined
  const pendingCheck = actionFacts.items.some(item => isExecutionAction(item.input)
    && item.input.execution.instance.instanceId === instanceId && item.input.execution.operation.operationId === 'check-all'
    && !['failed', 'cancelled'].includes(item.phase) && !records.some(record => record.requestId === item.input.requestId))
  const activeCheck = records.find(record => record.action.execution.operation.operationId === 'check-all'
    && !settled(record))
  const activeRun = records.find(record => record.action.execution.operation.operationId === 'run-single'
    && !settled(record))
  const activeObservation = records.find(record => record.action.execution.operation.operationId === 'observe-enabled'
    && !settled(record))
  enabledRecordRef.current = enabledRecord
  activeCheckRef.current = activeCheck
  activeRunRef.current = activeRun
  activeObservationRef.current = activeObservation

  // A pointer names a local or historical record. If the service still has it, query once; never rerun.
  useEffect(() => {
    for (const requestId of [alu.pendingActivation, alu.selectedCase, alu.reflectionFor].filter(Boolean) as string[]) {
      if (records.some(record => record.requestId === requestId) || queried.current.has(requestId)) continue
      queried.current.add(requestId)
      void execution.query(requestId).catch(() => { /* The original pointer stays; the user may retry. */ })
    }
  }, [alu.pendingActivation, alu.selectedCase, alu.reflectionFor, records, execution])

  const contentForBinding = (state: AluState) => manifest.stateShape.type === 'object'
    ? Object.fromEntries(Object.keys(manifest.stateShape.properties).map(key => [key, state[key as keyof AluState]])) : state
  const writeState = (change: (state: AluState) => AluState, quiet = false, additions: WorkFile[] = []) => {
    try {
      const fresh = readComponentState(workspace, binding, instanceId)
      const previous = readAluState(fresh.content)
      const next = change(previous)
      if (next === previous && !additions.length) return true
      const file = fresh.file
      workspace.change([...workspace.snapshot().files.filter(item => item.objectId !== file?.objectId), {
        objectId: file?.objectId ?? crypto.randomUUID(), contentId: crypto.randomUUID(),
        name: componentStateName(binding.key), kind: 'state', encoding: 'json', mediaType: componentStateMediaType,
        value: JSON.stringify({ formatVersion: 1, instanceId, componentId: manifest.componentId, version: manifest.version,
          definitionDigest: binding.definition.digest, stateVersion: manifest.stateVersion,
          operationId: crypto.randomUUID(), content: contentForBinding(next) }),
      }, ...additions])
      if (!quiet) setNote('')
      return true
    } catch (error) {
      const failure = `输入或选择未能保护：${errorText(error)}`
      if (quiet) setNote(failure)
      else toast.error(failure)
      return false
    }
  }
  const [closedLocationToken, setClosedLocationToken] = useState<string>()
  const resultLocation = !compact && location?.token !== closedLocationToken ? location : undefined
  const locatedRecord = resultLocation ? records.find(record => record.requestId === resultLocation.requestId
    && record.action.execution.instance.key === binding.key
    && record.action.execution.instance.definitionDigest === binding.definition.digest) : undefined
  const gated = predictionResultsHidden(activity.course?.helpPolicy)
  const workIds = work.files.filter(file => file.kind === 'state' || file.kind === 'code').map(file => file.contentId).sort().join(',')
  const locatedVisibility = useResultVisibility(authorized && gated, resultLocation?.requestId,
    locatedRecord?.query, resultLocation?.token, workIds)
  // The learning owner's visibility projection already applies the current phase, version,
  // inputs and prediction gate. Re-checking a name-scoped "before submission" helper here made
  // a submitted check-all permanently invisible.
  const locatedResult = authorized && locatedRecord && (!gated || locatedVisibility?.reveal === true) ? locatedRecord : undefined
  const requestedLocation = useRef<{ token: string; attempts: number } | undefined>(undefined)
  useEffect(() => {
    if (!authorized || !resultLocation || locatedRecord) return
    const token = resultLocation.token, requestId = resultLocation.requestId
    if (requestedLocation.current?.token !== token) requestedLocation.current = { token, attempts: 0 }
    let active = true
    let retry: ReturnType<typeof setTimeout> | undefined
    const query = (attempt: number) => {
      if (!active || requestedLocation.current?.token !== token) return
      requestedLocation.current = { token, attempts: attempt + 1 }
      void execution.query(requestId).catch(() => {
        if (!active || requestedLocation.current?.token !== token || attempt + 1 >= LOCATION_QUERY_ATTEMPTS) return
        retry = setTimeout(() => query(attempt + 1), 300 * 2 ** attempt)
      })
    }
    query(0)
    return () => { active = false; clearTimeout(retry) }
  }, [authorized, resultLocation?.token, resultLocation?.requestId, locatedRecord, execution])
  const resetState = () => {
    try {
      const files = workspace.snapshot().files
      const file = files.find(item => item.name === componentStateName(binding.key))
      workspace.change([...files.filter(item => item.objectId !== file?.objectId), {
        objectId: file?.objectId ?? crypto.randomUUID(), contentId: crypto.randomUUID(),
        name: componentStateName(binding.key), kind: 'state', encoding: 'json', mediaType: componentStateMediaType,
        value: JSON.stringify({ formatVersion: 1, instanceId, componentId: manifest.componentId, version: manifest.version,
          definitionDigest: binding.definition.digest, stateVersion: manifest.stateVersion,
          operationId: crypto.randomUUID(), content: contentForBinding(hasPredictions ? editCase(defaultAluState) : defaultAluState) }),
      }])
      setNote('')
      toast.success('已重建实验输入状态；作品、运行记录和检查报告均未删除。')
    } catch (error) { toast.error(`未能重建实验输入状态：${errorText(error)}`) }
  }
  // Isolated history browsing changes only this view, never the restored work or a sync queue.
  const selectState = (change: (state: AluState) => AluState, quiet = false) => {
    if (!workspace.isReadOnly()) return writeState(change, quiet)
    setHistoryView(previous => {
      const base = { ...readAluState(current.content), ...(previous.key === workspace.key ? previous.selection : {}) }
      const next = change(base)
      const keys = ['selectedCase', 'selectedObservation', 'selectedObservationRevision', 'selectedCheck',
        'selectedCheckBasis', 'feedbackPolicy', 'waveSelection'] as const
      return { key: workspace.key, selection: Object.fromEntries(keys.map(key => [key, next[key]])) }
    })
    return true
  }
  const changeInput = (control: AluControl, update: number | ((word: number) => number)) => {
    if (!canWrite) return
    const max = control === 'A' || control === 'B' ? 15 : control === 'S' ? 3 : 1
    writeState(previous => {
      const value = typeof update === 'function' ? update(previous[control]) : update
      if (!Number.isInteger(value) || value < 0 || value > max || previous[control] === value) return previous
      return { ...(manifest.stateVersion === 3 && previous.feedbackPolicy === 'hold' ? editCase(previous) : previous),
        [control]: value, inputRevision: previous.inputRevision + 1, caseRequestId: '',
        selectedCase: previous.feedbackPolicy === 'live' ? '' : previous.selectedCase,
        selectedObservation: '', selectedObservationRevision: -1 }
    })
  }
  const useInputs = (inputs: { A: number; B: number; M: number; S: number; Cin: number }) => {
    if (!canWrite) return
    const saved = writeState(previous => ({ ...(manifest.stateVersion === 3 && previous.feedbackPolicy === 'hold' ? editCase(previous) : previous),
      ...inputs, inputRevision: previous.inputRevision + 1, caseRequestId: '',
      selectedCase: '',
      selectedObservation: '', selectedObservationRevision: -1 }))
    if (saved) {
      setActiveTab('workbench')
      toast.success(alu.feedbackPolicy === 'hold' ? '已载入输入，可以填写预测。' : '已载入输入，正在更新读数。')
    }
  }

  const enabledCode = enabledRecord?.action.execution.basis.works ? codeOf(enabledRecord.action.execution.basis.works) : []
  const enabledUsable = !!basis && !!enabledRecord && enabledRecord.query.statusKnowledge === 'confirmed'
    && enabledRecord.query.state === 'succeeded' && enabledRecord.action.execution.operation.operationId === 'run-single'
    && basis.definitionDigest === binding.definition.digest
  const currentCodeSignature = codeSignature(work.files)
  const codeChanged = !!enabledRecord && currentCodeSignature !== codeSignature(enabledCode)
  const historySelected = !!alu.selectedObservation && alu.selectedObservationRevision === -1
  const canPractice = authorized && work.ready && work.files.some(file => file.kind === 'code')
    && !workspace.isReadOnly() && !workspace.accessDenied()
  const canWrite = canPractice && !work.conflict
  // Published definitions are immutable. Start a fresh workspace in prediction mode once,
  // including when the compact editor and the lab mount together.
  useEffect(() => {
    if (!waveformOnly && canWrite && newExperiment && !workspace.snapshot().files.some(file => file.name === componentStateName(binding.key))) {
      writeState(previous => editCase(previous), true)
    }
  }, [canWrite, newExperiment, workspace, binding.key, waveformOnly])
  const chooseMode = (mode: AluState['feedbackPolicy']) => {
    if (!canWrite) return
    writeState(previous => {
      if (previous.feedbackPolicy === mode) return previous
      const next = { ...previous, feedbackPolicy: mode, caseRequestId: '', selectedCase: '',
        selectedObservation: '', selectedObservationRevision: -1 }
      return mode === 'hold' ? editCase(next) : next
    })
  }
  const canAct = canWrite && ready && !current.stateError && !!mapping
  const busy = !!alu.pendingActivation || !!activeRun
  const canObserve = !!basis && enabledUsable && canAct && alu.feedbackPolicy === 'live' && !alu.pendingActivation
    && !activeCheck && !pendingCheck && !activeRun && !activeObservation && !historySelected
    && alu.inputRevision !== alu.selectedObservationRevision
  const showModified = !!enabledRecord && codeChanged

  // Free input is merged before acceptance. A 150 ms quiet window keeps short switch series together;
  // the 500 ms bound prevents a continuously changing input from starving the observation.
  const dispatchRef = useRef<() => Promise<void>>(async () => {})
  dispatchRef.current = async () => {
    if (admission.isBusy() || pendingCheck || !canAct) return
    const now = stateRef.current
    const pointer = now ? parseEnabledBasis(now.enabledBasis) : null
    const record = enabledRecordRef.current
    if (!now || !pointer || !record || now.feedbackPolicy !== 'live') return
    if (now.inputRevision === now.selectedObservationRevision) return
    if (activeCheckRef.current || activeRunRef.current || activeObservationRef.current) return
    const revision = now.inputRevision, inputs = controlsOf(now), savedBasis = now.enabledBasis
    const selection = now.selectedObservation, selectionRevision = now.selectedObservationRevision
    admission.setBusy(true)
    try {
      const action = await runtimeAction(workspace, activity, binding, execution.receiver.identity.receiverId,
        { operationId: 'observe-enabled', parameters: inputs, basisWorks: codeOf(record.action.execution.basis.works),
          enabledBy: { requestId: record.requestId, inputDigest: record.inputDigest, executionRef: record.executionRef } })
      // A candidate older than the current input is discarded before it is accepted.
      if (stateRef.current?.inputRevision !== revision || stateRef.current?.enabledBasis !== savedBasis || stateRef.current?.feedbackPolicy !== 'live') return
      await workspace.trackInput(execution.submit(action))
      writeState(previous => previous.inputRevision === revision && previous.enabledBasis === savedBasis
        && previous.selectedObservation === selection && previous.selectedObservationRevision === selectionRevision
        ? { ...previous, selectedObservation: action.requestId, selectedObservationRevision: revision } : previous, true)
    } catch (error) {
      if (alive.current) setNote(`本次自由观察未提交：${errorText(error)}`)
    } finally {
      admission.setBusy(false)
      if (alive.current) setObserveTick(value => value + 1)
    }
  }
  useEffect(() => {
    if (waveformOnly) return
    if (!canObserve || admitting) { admission.candidateSince = null; return }
    const now = Date.now()
    if (admission.candidateSince === null) admission.candidateSince = now
    const delay = Math.max(0, Math.min(150, 500 - (now - admission.candidateSince)))
    const timer = setTimeout(() => { admission.candidateSince = null; void dispatchRef.current() }, delay)
    return () => clearTimeout(timer)
  }, [canObserve, admitting, alu.inputRevision, alu.selectedObservationRevision, alu.enabledBasis, alu.feedbackPolicy,
    activeCheck?.requestId, activeRun?.requestId, activeObservation?.requestId, ready, canWrite, observeTick, waveformOnly])

  // Finish a pending activation only after the accepted result is really succeeded and retained.
  useEffect(() => {
    if (waveformOnly || !alu.pendingActivation) return
    const record = records.find(item => item.requestId === alu.pendingActivation)
    if (!record) return
    if (!settled(record)) return
    if (record.query.state === 'succeeded' && record.query.output && record.acceptance.execution) {
      const base = alu.pendingActivationBase, clickRevision = alu.pendingActivationRevision
      const inputStill = sameControls(record.action.execution.parameters, controlsOf(stateRef.current!))
      const activation: { outcome: 'activated' | 'conflict' | 'superseded' } = { outcome: 'superseded' }
      const saved = writeState(previous => {
        if (previous.pendingActivation !== record.requestId) return previous
        if (previous.activationRevision !== base) {
          activation.outcome = 'conflict'
          return { ...previous, pendingActivation: '', pendingActivationRevision: 0, pendingActivationBase: 0 }
        }
        const enabled: EnabledBasis = { requestId: record.requestId, executionRef: record.executionRef,
          definitionDigest: binding.definition.digest, activationRevision: previous.activationRevision + 1 }
        activation.outcome = 'activated'
        const preserveHistory = !!previous.selectedObservation && previous.selectedObservationRevision === -1
        return { ...previous, enabledBasis: encodeEnabledBasis(enabled), activationRevision: previous.activationRevision + 1, caseRequestId: '',
          pendingActivation: '', pendingActivationRevision: 0, pendingActivationBase: 0,
          selectedObservation: preserveHistory ? previous.selectedObservation : inputStill && previous.inputRevision === clickRevision ? record.requestId : '',
          selectedObservationRevision: preserveHistory ? -1 : inputStill && previous.inputRevision === clickRevision ? previous.inputRevision : -1 }
      }, true)
      if (saved && activation.outcome === 'activated') setNote('')
      else if (saved && activation.outcome === 'conflict') setNote('另一标签更新了实验作品，请核对后继续；本次结果保留在历史中，不覆盖新的启用选择。')
    } else {
      const saved = writeState(previous => previous.pendingActivation === record.requestId
        ? { ...previous, pendingActivation: '', pendingActivationRevision: 0, pendingActivationBase: 0 } : previous, true)
      if (saved && compact && isCompileFailure(record)) setNote('')
      else if (saved) {
        const reason = record.query.state === 'succeeded' ? '运行完成但完整结果未确认保留' : record.query.reason?.detail ?? '运行未完成'
        const previous = alu.enabledBasis ? '实验仍使用上次运行的作品。' : ''
        setNote(`本次未启用：${reason.replace(/[。\s]+$/u, '')}。${previous}`)
      }
    }
  }, [waveformOnly, alu.pendingActivation, alu.pendingActivationBase, alu.pendingActivationRevision, records, binding.definition.digest])

  // A rejected candidate never acquired an execution identity. Keep accepted/unknown requests fixed,
  // while allowing a later live candidate to proceed after a real pre-acceptance rejection.
  useEffect(() => {
    if (waveformOnly) return
    for (const requestId of [alu.selectedObservation, alu.pendingActivation].filter(Boolean)) {
      if (records.some(record => record.requestId === requestId)) continue
      const fact = actionFacts.items.find(item => item.input.requestId === requestId)
      if (!fact || !['failed', 'cancelled'].includes(fact.phase) || fact.localAcceptance?.execution) continue
      writeState(previous => ({ ...previous,
        ...(previous.selectedObservation === requestId ? { selectedObservation: '', selectedObservationRevision: -1 } : {}),
        ...(previous.pendingActivation === requestId ? { pendingActivation: '', pendingActivationBase: 0, pendingActivationRevision: 0 } : {}),
      }), true)
    }
  }, [waveformOnly, alu.selectedObservation, alu.pendingActivation, actionFacts.items, records])

  const run = async () => {
    if (!canAct || busy || admission.isBusy()) return
    admission.setBusy(true)
    // The run is assembled from the click-time files and the click-time inputs; later edits are independent.
    const click = stateRef.current
    if (!click) { admission.setBusy(false); return }
    const clickInputs = controlsOf(click), clickRevision = click.inputRevision, base = click.activationRevision
    let attemptedRequestId: string | undefined
    try {
      const action = await runtimeAction(workspace, activity, binding, execution.receiver.identity.receiverId,
        { operationId: 'run-single', parameters: clickInputs })
      attemptedRequestId = action.requestId
      const protectedPending = writeState(previous => ({ ...previous, pendingActivation: action.requestId,
        pendingActivationRevision: clickRevision, pendingActivationBase: base }))
      if (!protectedPending) return
      await workspace.trackInput(execution.submit(action))
    } catch (error) {
      if (attemptedRequestId) writeState(previous => previous.pendingActivation === attemptedRequestId
        ? { ...previous, pendingActivation: '', pendingActivationRevision: 0, pendingActivationBase: 0 } : previous, true)
      toast.error(`本次未能运行：${errorText(error)}`)
    } finally { admission.setBusy(false); if (alive.current) setObserveTick(value => value + 1) }
  }

  const check = async () => {
    if (!canAct || !basis || !enabledRecord || !enabledUsable || activeCheck || pendingCheck || admission.isBusy()) return
    admission.setBusy(true)
    try {
      const action = await runtimeAction(workspace, activity, binding, execution.receiver.identity.receiverId,
        { operationId: 'check-all', parameters: {}, basisWorks: codeOf(enabledRecord.action.execution.basis.works),
          enabledBy: { requestId: enabledRecord.requestId, inputDigest: enabledRecord.inputDigest, executionRef: enabledRecord.executionRef } })
      await workspace.trackInput(execution.submit(action))
      writeState(previous => !previous.selectedCheck || previous.selectedCheckBasis.startsWith('follow:')
        ? { ...previous, selectedCheck: action.requestId, selectedCheckBasis: `follow:${basis.requestId}` } : previous, true)
      toast.info(codeChanged ? '本次检查针对上次启用的作品；当前修改需先运行并启用，再重新检查。' : '已发起全量检查，请以下方报告中的执行状态和检查结论为准。')
    } catch (error) {
      toast.error(`全量检查未提交：${errorText(error)}`)
    } finally { admission.setBusy(false); if (alive.current) setObserveTick(value => value + 1) }
  }
  const compare = async () => {
    const click = stateRef.current, enabled = enabledRecordRef.current
    if (!click || !enabled || !canAct || !enabledUsable || admission.isBusy() || busy || activeCheck || activeObservation) return
    admission.setBusy(true)
    const draft = readCaseDraft(click.caseDraft) ?? newAluCaseDraft(crypto.randomUUID(), crypto.randomUUID())
    const fixed = { ...draft, revisionId: crypto.randomUUID(), priorSources: priorCaseSources(records, enabled, controlsOf(click)) }
    try {
      const action = await runtimeAction(workspace, activity, binding, execution.receiver.identity.receiverId, {
        requestId: crypto.randomUUID(), operationId: 'observe-enabled', parameters: controlsOf(click),
        basisWorks: codeOf(enabled.action.execution.basis.works),
        enabledBy: { requestId: enabled.requestId, inputDigest: enabled.inputDigest, executionRef: enabled.executionRef }, caseDraft: fixed,
      })
      await workspace.trackInput(execution.submit(action))
      // This result may select only the draft it captured. A later edit or history choice wins.
      writeState(previous => previous.caseDraft === click.caseDraft && previous.inputRevision === click.inputRevision
        && previous.enabledBasis === click.enabledBasis && previous.selectedCase === click.selectedCase
        && previous.feedbackPolicy === click.feedbackPolicy && previous.caseRequestId === click.caseRequestId
        && previous.selectedObservation === click.selectedObservation && previous.selectedObservationRevision === click.selectedObservationRevision
        ? { ...previous, caseDraft: JSON.stringify(fixed), caseRequestId: action.requestId, selectedCase: action.requestId,
          feedbackPolicy: 'hold', selectedObservation: action.requestId, selectedObservationRevision: click.inputRevision } : previous, true)
      toast.success('比较依据已在本机固定；结果归入原用例，期间的新草稿继续保留。')
    } catch (error) { toast.error(`比较尚未确认：${errorText(error)}。请核对原动作，不要重跑取回旧结果。`) }
    finally { admission.setBusy(false); if (alive.current) setObserveTick(value => value + 1) }
  }
  const stopCheck = async (record: ExecutionRecord | undefined) => {
    if (!record) return
    const stopId = stopIds.current.get(record.requestId) ?? crypto.randomUUID()
    stopIds.current.set(record.requestId, stopId)
    try { await execution.stop(record.requestId, stopId) }
    catch { toast.error('停止请求没有确认。原执行记录仍保留，可再次查询，不要重复发起新检查。') }
  }
  const queryRecord = async (record: ExecutionRecord | undefined) => {
    if (!record) return
    try { await execution.query(record.requestId) }
    catch { toast.error('执行状态暂时无法核实，原记录仍保留。') }
  }

  const latestCheck = enabledRecord
    ? records.find(record => record.action.execution.operation.operationId === 'check-all' && sameCodeBasis(record, enabledRecord))
    : undefined
  const selectedCheckRecord = alu.selectedCheck ? records.find(record => record.requestId === alu.selectedCheck) : undefined
  const checkLookup = useRecordLookup(execution,
    canLookUpRecord && !selectedCheckRecord && !awaitingAcceptance(alu.selectedCheck) ? alu.selectedCheck : '')
  const locatedCheck = locatedResult?.action.execution.operation.operationId === 'check-all' ? locatedResult : undefined
  const selectedCase = records.find(record => record.requestId === alu.selectedCase)
  const submittedCase = records.find(record => record.requestId === alu.caseRequestId)
  const predictionHeld = alu.feedbackPolicy === 'hold' && !isCurrentComparison(alu, submittedCase)
  const normalCheck = predictionHeld ? undefined : alu.selectedCheck ? selectedCheckRecord : latestCheck ?? activeCheck
  // All 4096 inputs were checked against the same code. Editing switches does not change that evidence.
  const checkVisibilityScope = canLookUpRecord && enabledUsable && alu.feedbackPolicy === 'live'
    && normalCheck?.query.output?.contentId && settled(normalCheck)
    ? JSON.stringify([alu.enabledBasis, currentCodeSignature, normalCheck.query.state]) : undefined
  const checkVisibility = useResultVisibility(authorized && gated, normalCheck?.requestId,
    normalCheck?.query, undefined, workIds, checkVisibilityScope)
  const displayCheckRecord = locatedCheck ?? (authorized && (!gated || !normalCheck?.query.output || checkVisibility?.reveal === true)
    ? normalCheck : undefined)
  const awaitingCheckVisibility = !!normalCheck && !displayCheckRecord && authorized && !predictionHeld
  const checkActive = !!displayCheckRecord && !settled(displayCheckRecord)
  const checkMismatch = !!selectedCheckRecord && !!enabledRecord && !sameCodeBasis(selectedCheckRecord, enabledRecord)
  const checkReportRequestId = displayCheckRecord && settled(displayCheckRecord) ? displayCheckRecord.requestId : undefined
  const checkReportKey = JSON.stringify([checkReportRequestId, displayCheckRecord?.query.state, displayCheckRecord?.query.output?.contentId])
  const currentReport = reportState?.key === checkReportKey && reportState.execution === execution ? reportState : undefined

  useEffect(() => {
    if (!checkReportRequestId) {
      setReportState(undefined)
      return
    }
    let active = true
    const emptyReport = { key: checkReportKey, execution, loading: false, error: '', report: null, observations: null,
      diagnostics: null, resources: [], primary: null }
    setReportState({ ...emptyReport, loading: true })
    void execution.artifact(checkReportRequestId).then(artifact => {
      if (!active) return
      if (!artifact) {
        setReportState({ ...emptyReport, error: '本机没有这次检查的结果资源；结果只在发起检查的浏览器或原服务中保留，不会重新仿真。' })
        return
      }
      setReportState({ ...emptyReport,
        primary: { name: artifact.name, mediaType: artifact.mediaType, text: artifact.text },
        ...readCheckArtifact(artifact) })
    }).catch(error => {
      if (!active) return
      setReportState({ ...emptyReport, error: `原检查报告暂时不可读：${errorText(error)}。原选择与元信息保留，不会重新仿真或替换成另一个报告。` })
    })
    return () => { active = false }
  }, [checkReportRequestId, checkReportKey, execution])

  const counterexampleSource = displayCheckRecord?.query.statusKnowledge === 'confirmed' && displayCheckRecord.query.output
    && currentReport?.primary && !currentReport.error && !currentReport.loading
    ? componentSource(activity, binding, displayCheckRecord.requestId, displayCheckRecord.query.output.contentId,
      { requestId: displayCheckRecord.requestId, executionRef: displayCheckRecord.executionRef }) : null
  const selectCounterexample = useSemanticSource({ source: counterexampleSource, title: 'ALU 检查反例',
    content: displayCheckRecord ? { action: displayCheckRecord.action, output: displayCheckRecord.query.output?.output,
      state: displayCheckRecord.query.statusKnowledge === 'confirmed' ? displayCheckRecord.query.state : 'unknown',
      ...currentReport?.primary, resources: currentReport?.resources ?? [] } : null,
    locate: reference => {
      const index = reference.kind === 'semantic' ? reference.range.target?.index : undefined
      if (typeof index !== 'number') return { ok: false, reason: '原反例范围不可用，固定副本仍保留。' }
      setActiveTab('check')
      setCounterexampleLocation({ index, token: crypto.randomUUID() }); return { ok: true }
    } })
  const locatedCounterexample = resultLocation?.requestId === displayCheckRecord?.requestId
    && resultLocation?.range?.kind === 'semantic' && resultLocation.range.typeId === 'alu-counterexample'
    && typeof resultLocation.range.target.index === 'number'
    ? { index: resultLocation.range.target.index, token: resultLocation.token } : counterexampleLocation

  const selectedObservationRecord = alu.selectedObservation ? records.find(record => record.requestId === alu.selectedObservation) : undefined
  const enabledLookup = useRecordLookup(execution,
    canLookUpRecord && basis && !enabledRecord && !awaitingAcceptance(basis.requestId) ? basis.requestId : '')
  const observationLookup = useRecordLookup(execution,
    canLookUpRecord && !selectedObservationRecord && !awaitingAcceptance(alu.selectedObservation) ? alu.selectedObservation : '')
  const observationHistory = alu.selectedObservationRevision === -1 && !!selectedObservationRecord
  const observationCurrent = !!selectedObservationRecord && !observationHistory
    && alu.selectedObservationRevision === alu.inputRevision
    && sameControls(selectedObservationRecord.action.execution.parameters, controls)
    && !!enabledRecord && sameCodeBasis(selectedObservationRecord, enabledRecord)
  const shownObservation = observationHistory ? selectedObservationRecord : observationCurrent ? selectedObservationRecord : undefined
  const waitingForObservation = checkActive || !!activeCheck || !!activeObservation || !!activeRun || !!alu.pendingActivation
  // The board is driven only by a reading that still matches the current input and enabled basis.
  // A selected history record is shown in the readout, never wired back to the board.
  const boardObservation = useRef<{ key: string; requestId: string } | null>(null)
  const boardKey = JSON.stringify([alu.enabledBasis, alu.inputRevision, controls])
  if (observationCurrent && selectedObservationRecord) boardObservation.current = { key: boardKey, requestId: selectedObservationRecord.requestId }
  else if (boardObservation.current?.key !== boardKey) boardObservation.current = null
  const currentObservationRecord = observationCurrent ? selectedObservationRecord
    : observationHistory ? records.find(record => record.requestId === boardObservation.current?.requestId) : undefined
  const feedbackHeld = predictionHeld && !locatedResult
  const boardCandidate = predictionHeld ? undefined : currentObservationRecord
  const boardVisibility = useResultVisibility(authorized && gated, boardCandidate?.requestId,
    boardCandidate?.query, undefined, workIds)
  const boardRecord = authorized && (!gated || boardVisibility?.reveal === true) ? boardCandidate : undefined
  const currentReading = predictionHeld ? { state: 'none' as const }
    : readingOf(boardRecord, waitingForObservation || (!boardRecord && !!basis && !enabledLookup.problem))
  const locatedObservation = locatedResult && !locatedCheck ? locatedResult : undefined
  const historyCandidate = !predictionHeld && observationHistory ? selectedObservationRecord : undefined
  const caseCandidate = !predictionHeld && alu.selectedCase ? selectedCase : historyCandidate
  const caseVisibility = useResultVisibility(authorized && gated, caseCandidate?.requestId,
    caseCandidate?.query, undefined, workIds)
  const allowedCase = authorized && (!gated || caseVisibility?.reveal === true) ? caseCandidate : undefined
  const readingRecord = resultLocation ? locatedObservation : observationHistory ? allowedCase : boardRecord
  const shownReading = resultLocation || observationHistory ? readingOf(readingRecord, false) : currentReading
  const comparisonRecord = resultLocation ? locatedObservation : alu.selectedCase ? allowedCase : readingRecord
  const readingState = readingRecord && settled(readingRecord) ? readingRecord.query.state : undefined
  const shownInputs = (locatedObservation || observationHistory) && readingRecord
    ? readingRecord.action.execution.parameters as Record<string, number> : controls

  const observations = records.filter(record => record.action.execution.operation.operationId !== 'check-all')
  const checks = records.filter(record => record.action.execution.operation.operationId === 'check-all')
  const enabledInputs = enabledRecord?.action.execution.parameters
  const readout = useRef<HTMLParagraphElement>(null)
  const observationTarget = useRef<HTMLElement>(null)
  const displayed = useRef(new Set<string>())
  const visibleReading = shownReading.state === 'binary' || shownReading.state === 'unknown'
  const predicting = hasPredictions && alu.feedbackPolicy === 'hold'
  const showRuleValues = !predicting || (!predictionHeld && visibleReading)
  const suppressComparison = feedbackHeld || (!!resultLocation && !locatedObservation)
  const readoutRequest = readingRecord?.requestId, readoutContent = readingRecord?.query.output?.contentId
  useEffect(() => {
    const element = readout.current
    if (!authorized || !element || !visibleReading || !readoutRequest || !readoutContent
      || displayed.current.has(readoutContent) || typeof IntersectionObserver === 'undefined') return
    const observeVisible = () => {
      if (document.visibilityState === 'visible') { observer.unobserve(element); observer.observe(element) }
    }
    const observer = new IntersectionObserver(entries => {
      if (document.visibilityState !== 'visible' || !entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      document.removeEventListener('visibilitychange', observeVisible)
      void execution.markDisplayed?.(readoutRequest, readoutContent).then(receipt => {
        if (receipt?.recorded) displayed.current.add(readoutContent)
      }).catch(() => { /* A failed receipt cannot establish a prior display. */ })
    })
    observer.observe(element)
    document.addEventListener('visibilitychange', observeVisible)
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', observeVisible) }
  }, [authorized, visibleReading, readoutRequest, readoutContent, execution])
  const visibleTab = predictionHeld && activeTab === 'history' ? 'workbench' : activeTab
  const locatedCounterexampleToken = locatedCounterexample?.token
  useEffect(() => {
    if (compact) return
    if (locatedCheck || locatedCounterexampleToken) setActiveTab('check')
    else if (locatedObservation) setActiveTab('workbench')
  }, [compact, locatedCheck?.requestId, locatedCounterexampleToken, locatedObservation?.requestId, resultLocation?.token])

  const checkTabBadge = useMemo<{ label: string; tone: 'done' | 'error' | 'pending' | 'neutral' } | null>(() => {
    if (predictionHeld && !locatedCheck) return null
    if (checkActive || pendingCheck) return { label: '检查中', tone: 'pending' }
    if (displayCheckRecord && currentReport?.report) {
      const report = currentReport.report
      const passVerified = report.verdict === 'pass' && !currentReport.error
        && displayCheckRecord.query.state === 'succeeded'
      if (passVerified) return { label: '通过', tone: 'done' }
      if (report.verdict === 'fail') {
        const failCount = report.counterexampleTotal || (report.behaviorErrorInputs + report.unknownInputs + report.inconsistentInputs + report.missingInputs)
        return { label: failCount > 0 ? `${failCount} 处反例` : '未通过', tone: 'error' }
      }
      return { label: '不完整', tone: 'pending' }
    }
    if (awaitingCheckVisibility) return { label: checkVisibility === undefined ? '同步中' : '待核对', tone: 'pending' }
    if (!displayCheckRecord) return { label: '未检查', tone: 'neutral' }
    return null
  }, [predictionHeld, locatedCheck, checkActive, pendingCheck, displayCheckRecord, currentReport, awaitingCheckVisibility, checkVisibility])

  const currentReadout = shownReading.state === 'binary' || shownReading.state === 'unknown'
    ? <p ref={readout} className="alu-readout-value"><b>F={shownReading.f}</b><span> </span><b>Cout={shownReading.cout}</b></p>
    : <p className="alu-readout-value alu-muted">{feedbackHeld ? '待比较' : shownReading.state === 'waiting' ? '等待观察' : shownReading.state === 'incomplete' ? '观察不完整' : '尚未取得观察'}</p>

  const observationNotice = observationLookup.problem && (
    <p role="status" className="alu-hint">{observationLookup.retrying ? '正在核对所选观察记录…'
      : observationLookup.problem === 'missing' ? '暂时找不到所选观察记录。' : '暂时无法核对所选观察记录。'}
      <button type="button" className="ws-btn ghost" disabled={observationLookup.retrying} onClick={observationLookup.retry}>核对原观察</button>
      <button type="button" className="ws-btn ghost" onClick={() => writeState(previous => ({ ...previous, selectedObservation: '', selectedObservationRevision: -1 }))}>返回当前输入</button>
    </p>
  )
  const noticeInWorkbench = !compact && visibleTab === 'workbench'
  const workbenchReading = (
    <section className="alu-readout" aria-label="当前读数" ref={observationTarget} data-readout-request-id={readingRecord?.requestId}>
      <div>
        <p className="alu-readout-inputs">{locatedObservation || observationHistory ? '原输入' : '输入'} <span className="alu-mono">A={shownInputs.A} B={shownInputs.B} M={shownInputs.M} S={shownInputs.S} Cin={shownInputs.Cin}</span></p>
        <p className="alu-readout-operation">运算 <strong>{operationName(shownInputs as Pick<AluState, 'M' | 'S'>)}</strong></p>
        {showRuleValues && shownInputs.M === 1 && shownInputs.S !== 0 && <p className="alu-hint">规则期望 F=0000，Cout=0</p>}
        {currentReadout}
        <p className="alu-hint">
          {readingState === 'failed' ? `观察未完成：${readingRecord?.query.reason?.detail ?? '真实执行失败'}`
            : readingState === 'cancelled' ? '观察已停止。'
            : gated && (observationHistory ? caseVisibility : boardVisibility) === null ? '原运行已保留，暂时无法核对读数的查看权限。'
            : observationHistory && readingRecord ? (readingRecord.action.execution.initiator.kind === 'agent' ? '正在查看 Agent 验证记录。' : '正在查看历史观察记录。')
            : feedbackHeld || shownReading.state === 'binary' ? null
            : shownReading.state === 'unknown' ? '输出含未知态 X 或高阻态 Z。'
            : shownReading.state === 'incomplete' ? '本次观察不完整。'
            : checkActive ? '正在执行全量检查，完成后自动更新观察。'
            : null}
        </p>
      </div>
      <div className="execution-actions">
        {!predicting && !resultLocation && !observationHistory && (readingState === 'failed' || readingState === 'cancelled')
          && <button type="button" className="ws-btn ghost" disabled={!canAct || waitingForObservation}
            onClick={() => useInputs(controls)}>重试本次观察</button>}
        {observationHistory && <button type="button" className="ws-btn ghost" onClick={() => {
          selectState(previous => ({ ...previous, selectedObservation: '', selectedObservationRevision: -1 }))
        }}>返回当前输入</button>}
        {!observationHistory && shownObservation && <button type="button" className="ws-btn ghost" onClick={() => {
          writeState(previous => ({ ...previous, selectedObservation: '', selectedObservationRevision: -1 }))
        }}>取消固定选择</button>}
        {shownObservation && !sameControls(shownObservation.action.execution.parameters, controls) && <button type="button" className="ws-btn ghost" disabled={!canWrite} onClick={() => useInputs(shownObservation.action.execution.parameters as {
          A: number; B: number; M: number; S: number; Cin: number })}>将该输入用于实验</button>}
        {!!enabledInputs && !sameControls(enabledInputs, controls) && <button type="button" className="ws-btn ghost" disabled={!canWrite} onClick={() => useInputs(enabledInputs as {
          A: number; B: number; M: number; S: number; Cin: number })}>使用启用时的输入</button>}
      </div>
    </section>
  )

  const inputLockReason = canWrite ? undefined : workspace.isReadOnly() ? '当前环境只读'
    : workspace.accessDenied() ? '访问资格已失效'
    : !authorized ? '当前没有活动编辑权限'
    : work.conflict ? '作品存在分歧，请到「作品」比较并选择要保留的版本。'
    : !work.ready ? '正在读取作品…'
    : '还没有代码文件，先在「作品」中建立 alu.sv'
  const headUnavailable = inputLockReason && <span className="alu-muted">{inputLockReason}</span>
  const heldControls = feedbackHeld && (activeCheck || activeObservation || activeRun) ? (
    <div className="execution-actions alu-held-actions">
      {activeCheck && <button type="button" className="ws-btn ghost" onClick={() => void stopCheck(activeCheck)}>停止检查</button>}
      {(activeObservation || activeRun) && <>
        <button type="button" className="ws-btn ghost" onClick={() => void stopCheck(activeObservation ?? activeRun)}>停止原执行</button>
        <button type="button" className="ws-btn ghost" onClick={() => void queryRecord(activeObservation ?? activeRun)}>核对原执行</button>
      </>}
    </div>
  ) : null

  const rulesPanel = <AluRulesPanel id={rulesId} open={rulesOpen} mapping={mapping} showRuleValues={showRuleValues} enabled={!!enabledRecord}
    onClose={() => {
      setRulesOpen(false)
      rulesToggle.current?.focus({ preventScroll: true })
    }} />
  const revealComparison = () => { setRulesOpen(false); setActiveTab('workbench') }

  if (waveformOnly) return <AluCaseResults activity={activity} binding={binding} mapping={mapping} state={alu} records={records}
    observationTarget={observationTarget} record={comparisonRecord} suppressed={suppressComparison} canWrite={canWrite}
    writeState={writeState} selectState={selectState} waveformOnly />

  return <section ref={toolHost} className={`execution-panel runtime-tool alu-tool ${compact ? 'runtime-tool-compact' : 'runtime-tool-full'}`}
    aria-label="ALU 实验" data-component-key={binding.key} data-folded={folded || undefined} tabIndex={-1}>
    {compact ? <header className="alu-tool-head">
      <h2><Button variant="outline" className="alu-panel-toggle"
        aria-expanded={inputsOpen} aria-controls={inputsId} aria-label={folded ? '展开 ALU 实验面板' : '收起 ALU 实验面板'}
        onClick={() => setInputsOpen(open => !open)}>
        <Icon name={folded ? 'alt-arrow-right' : 'alt-arrow-down'} size={14} variant="linear" tone="neutral" />
        ALU 实验
      </Button></h2>
      <div className="execution-actions">
        {headUnavailable}
        <button type="button" className="ws-btn solid" disabled={!canAct || busy || admitting}
          onClick={() => void run()}>{busy ? '等待运行…' : '运行并启用作品'}</button>
        {showPreparation && canWrite && <button type="button" className="ws-btn ghost" onClick={() => setAttempt(value => value + 1)}>重试准备</button>}
      </div>
      <p className="alu-hint" hidden={folded}>{enabledRecord
        ? (showModified ? '实验使用上次运行的作品；当前代码有修改，检查也不会验证修改。' : '实验使用上次运行的作品；代码未改动。')
        : '编辑 alu.sv 后，运行并启用作品即可开始实验。'}</p>
    </header> : <header className="alu-header">
      <div className="alu-toolbar">
        <div className="alu-head-title">
          <h2>ALU 实验</h2>
          {enabledRecord && (
            <span className="alu-head-badge" data-tone={showModified ? 'pending' : 'done'}>
              <span className="alu-status-dot" aria-hidden="true" />
              {showModified ? '代码有修改' : '已启用'}
            </span>
          )}
        </div>
        <nav className="alu-tabs" aria-label="ALU 实验视图">
          <div className="alu-tabs-list" role="tablist" aria-label="ALU 实验视图">
            <button type="button" id={`${tabsId}-tab-workbench`} role="tab" className="alu-tab"
              aria-selected={visibleTab === 'workbench'} aria-controls={`${tabsId}-panel-workbench`}
              onClick={() => setActiveTab('workbench')}>
              实验与观察
            </button>
            <button type="button" id={`${tabsId}-tab-check`} role="tab" className="alu-tab"
              aria-selected={visibleTab === 'check'} aria-controls={`${tabsId}-panel-check`}
              onClick={() => setActiveTab('check')}>
              <span>全量检查（4096）</span>
              {checkTabBadge && <span className="alu-tab-badge" data-tone={checkTabBadge.tone}>{checkTabBadge.label}</span>}
            </button>
            {!predictionHeld && (
              <button type="button" id={`${tabsId}-tab-history`} role="tab" className="alu-tab"
                aria-selected={visibleTab === 'history'} aria-controls={`${tabsId}-panel-history`}
                onClick={() => setActiveTab('history')}>
                <span>历史与记录</span>
                <span className="alu-tab-badge" data-tone="neutral">{observations.length + checks.length}</span>
              </button>
            )}
          </div>
        </nav>
        <div className="execution-actions">
          <button type="button" ref={rulesToggle} className="ws-btn ghost alu-rules-toggle"
            aria-expanded={rulesOpen} aria-controls={rulesId}
            onClick={() => setRulesOpen(open => !open)}>
            <Icon name="book-2" size={14} variant="linear" tone="neutral" />
            <span>规则与映射</span>
          </button>
          <Button type="button" variant={enabledUsable && !showModified ? 'outline' : 'primary'} disabled={!canAct || busy || admitting}
            onClick={() => void run()}>{busy ? '等待运行…' : '运行并启用作品'}</Button>
          {showPreparation && canWrite && <button type="button" className="ws-btn ghost" onClick={() => setAttempt(value => value + 1)}>重试准备</button>}
        </div>
      </div>
      {!enabledRecord && <p className="alu-hint alu-toolbar-note">编辑 alu.sv 后，运行并启用作品即可开始实验。</p>}
      {inputLockReason && <p className="alu-hint alu-toolbar-note">{inputLockReason}</p>}
      {showModified && <p role="status" className="alu-header-strip alu-header-strip--warn">当前代码有修改。运行并启用作品后，实验将使用最新代码。</p>}
      {!hasPredictions && feedbackHeld && <p role="status" className="alu-header-strip">预测编辑中，调整开关暂不展示观察结果。</p>}
      {alu.pendingActivation && <p role="status" className="alu-header-strip">正在等待运行结果以启用当前代码。
        <button type="button" className="ws-btn ghost" onClick={() => {
          const requestId = alu.pendingActivation
          queried.current.delete(requestId)
          void execution.query(requestId).catch(() => toast.error('运行状态暂时无法核实；原请求仍保留，不会自动重跑。'))
        }}>核对运行状态</button>
        <button type="button" className="ws-btn ghost" onClick={() => writeState(previous => previous.pendingActivation === alu.pendingActivation
          ? { ...previous, pendingActivation: '', pendingActivationRevision: 0, pendingActivationBase: 0 } : previous)}>清除待确认指针</button>
      </p>}
    </header>}
    {compact && showModified && <p role="status" className="alu-notice">代码已修改，重新运行即可启用。</p>}
    {compact && alu.pendingActivation && <p role="status" className="alu-notice">正在等待运行结果以启用当前代码。
      <button type="button" className="ws-btn ghost" onClick={() => {
        const requestId = alu.pendingActivation
        queried.current.delete(requestId)
        void execution.query(requestId).catch(() => toast.error('运行状态暂时无法核实；原请求仍保留，不会自动重跑。'))
      }}>核对运行状态</button>
      <button type="button" className="ws-btn ghost" onClick={() => writeState(previous => previous.pendingActivation === alu.pendingActivation
        ? { ...previous, pendingActivation: '', pendingActivationRevision: 0, pendingActivationBase: 0 } : previous)}>清除待确认指针</button>
    </p>}
    {work.error && <p role="alert" className="alu-alert">作品暂时不可用：{work.error}</p>}
    {!mapping && <p role="alert" className="alu-alert">课程未提供兼容的固定板卡映射，实验未派发；请使用完整的课程发布。</p>}
    {compact && feedbackHeld && <p role="status" className="alu-notice">预测编辑中，调整开关暂不展示观察结果。</p>}
    {gated && resultLocation && !locatedResult && <p role="status" className="alu-notice">
      {locatedVisibility === undefined ? '正在核对原实验当前的显示权限。'
        : locatedVisibility === null ? '暂时无法核对原实验。'
          : `原实验状态：${executionStatusLabel[locatedVisibility.state] ?? '状态待核实'}${locatedVisibility.statusKnowledge === 'unknown' ? '（待核实）' : ''}。`}
      {locatedVisibility?.reveal === false && '结果当前已隐藏。'}
      {locatedVisibility?.previouslyShown && '本结果曾向学生展示。'}
    </p>}
    {current.stateError && <p role="alert" className="alu-alert">组件状态无法读取：{current.stateError}。未自动覆盖原状态。
      <button type="button" className="ws-btn ghost" disabled={!canWrite} onClick={resetState}>重建实验输入状态</button>
    </p>}
    {note && <p role="status" className="alu-notice">{note}</p>}
    {showPreparation && <p role="status" className="alu-hint">{workspace.isReadOnly()
      ? '当前环境只读，实验未启用。'
      : !authorized ? '当前身份没有这个活动的实验权限。'
      : preparationNote || '正在确认实验能力…'}</p>}
    {showPreparation && preparationDetails && <details><summary><span>准备详情</span><Icon name="alt-arrow-down" size={12} variant="linear" tone="neutral" className="alu-disclosure-chevron" /></summary><pre>{preparationDetails}</pre></details>}
    {runs.ready && basis && !enabledRecord && <p role="status" className="alu-hint">
      {enabledLookup.retrying || !enabledLookup.problem ? '正在读取启用记录。'
        : enabledLookup.problem === 'missing' ? '未找到上次启用记录。运行并启用作品后可观察输出。' : '暂时无法核对上次启用记录。'}
      <button type="button" className="ws-btn ghost" disabled={enabledLookup.retrying} onClick={enabledLookup.retry}>核对启用依据</button>
    </p>}
    {basis && enabledRecord && !enabledUsable && <p role="alert" className="alu-alert">原启用依据当前不可用（{enabledRecord.query.reason?.detail ?? '执行未成功或状态未核实'}）。请运行当前作品后再观察。</p>}
    {!noticeInWorkbench && observationNotice}

    {compact ? <div className="alu-compact" hidden={folded} id={inputsId}>
      <NumericEditor values={controls} disabled={!canWrite} onChange={changeInput} />
      <div className="alu-compact-readout">
        {currentReadout}
        <p className="alu-hint">{operationName(alu)} · {alu.feedbackPolicy === 'hold' ? '预测编辑中' : '输入变化自动观察'}</p>
      </div>
    </div> : <div className="alu-view-layout" data-reference-rail={rulesOpen && visibleTab !== 'workbench' || undefined}>
      <div id={`${tabsId}-panel-workbench`} role="tabpanel" aria-labelledby={`${tabsId}-tab-workbench`}
        className="alu-tabpanel alu-workbench" hidden={visibleTab !== 'workbench'}>
        {hasPredictions && <div className="alu-mode-bar">
          <div className="alu-mode-options" role="group" aria-label="实验方式">
            <Button type="button" variant="outline" aria-pressed={predicting} disabled={!canWrite} onClick={() => chooseMode('hold')}>先做预测</Button>
            <Button type="button" variant="outline" aria-pressed={!predicting} disabled={!canWrite} onClick={() => chooseMode('live')}>自由观察</Button>
          </div>
          <p className="alu-hint">{predicting ? '调节输入，填写预测后运行并比较。' : '拨动开关或输入数值，读数会自动更新。'}</p>
        </div>}
        <div className="alu-workbench-grid">
          <div className="alu-board-card">
            {mapping && <div className="alu-board-stage">
              <AluBoard key={instanceId} values={controls} reading={currentReading} mapping={mapping} disabledReason={inputLockReason}
                canPractice={canPractice} waiting={waitingForObservation} predictionHeld={predictionHeld} onChange={changeInput} />
            </div>}
            <div className="alu-sync-deck">
              <div className="alu-sync-numeric">
                <div className="alu-sync-head">
                  <span className="alu-sync-title">同步数值输入</span>
                  <span className="alu-hint">与板上开关同步</span>
                </div>
                <NumericEditor values={controls} disabled={!canWrite} onChange={changeInput} />
              </div>
              {noticeInWorkbench && observationNotice}
            </div>
          </div>

          <aside className="alu-workbench-side">
            <section className="alu-case-card">
              <div className="alu-section-head">
                <h2>{locatedObservation || observationHistory ? '原观察' : predicting ? (predictionHeld ? '本次预测' : '预测与实测') : '本次观察'}</h2>
                {predicting && !predictionHeld && <div className="execution-actions">
                  <Button type="button" variant="outline" disabled={!canWrite} onClick={() => { setRulesOpen(false); writeState(previous => editCase(previous)) }}>修改预测</Button>
                  <Button type="button" variant="outline" disabled={!canWrite}
                    onClick={() => {
                      setRulesOpen(false)
                      writeState(previous => editCase({ ...previous, caseDraft: '', selectedCase: '',
                        selectedObservation: '', selectedObservationRevision: -1 }))
                    }}>新用例</Button>
                </div>}
              </div>
              {workbenchReading}
            </section>
            {visibleTab === 'workbench' && rulesPanel}
            <div className="alu-side-detail" hidden={rulesOpen}>
              <div className="alu-case-entry">
                {!suppressComparison && comparisonRecord && isAluObservationAction(comparisonRecord.action)
                  && comparisonRecord.action.protocolVersion === 3 && aluCaseFromAction(comparisonRecord.action)
                  && <AluComparisonTable record={comparisonRecord} />}
                {predicting && !basis && <p className="alu-hint">填写预测后，请先在页头运行并启用作品。</p>}
                {predicting && predictionHeld && <AluCaseEditor activity={activity} binding={binding} state={alu} stateFile={current.file} canWrite={canWrite}
                  canCompare={canAct && enabledUsable && !busy && !activeCheck && !activeObservation && !admitting}
                  writeState={writeState} onReveal={revealComparison}
                  onCompare={() => { if (resultLocation) setClosedLocationToken(resultLocation.token); void compare() }} />}
                {heldControls}
              </div>
              {hasPredictions && <div className="alu-result-card" hidden={feedbackHeld && !locatedObservation}>
                <AluCaseResults activity={activity} binding={binding} mapping={mapping} state={alu} records={records} observationTarget={observationTarget}
                  record={comparisonRecord} locatedRange={resultLocation?.range}
                  suppressed={suppressComparison} hideWaveform={standaloneBoard}
                  canWrite={canWrite} writeState={writeState} selectState={selectState}
                  onReveal={revealComparison} />
              </div>}
            </div>
          </aside>
        </div>

      </div>

      <div id={`${tabsId}-panel-check`} role="tabpanel" aria-labelledby={`${tabsId}-tab-check`}
        className="alu-tabpanel" hidden={visibleTab !== 'check'}>
        {predictionHeld && !locatedCheck && <p className="alu-notice">完成本次预测并比较后可查看全量检查，也可以先切换到自由观察。
          <Button type="button" variant="outline" onClick={() => setActiveTab('workbench')}>返回实验与观察</Button></p>}
        {activeCheck && (!displayCheckRecord || displayCheckRecord.requestId !== activeCheck.requestId) &&
          <p role="status" className="alu-notice">另有一次检查正在进行（不是你当前查看的报告）。
            <button type="button" className="ws-btn ghost" onClick={() => void stopCheck(activeCheck)}>停止该检查</button></p>}
        {latestCheck && alu.selectedCheck && latestCheck.requestId !== alu.selectedCheck &&
          <p role="status" className="alu-notice">已有更新的检查记录。
            <button type="button" className="ws-btn ghost" onClick={() => selectState(previous => ({ ...previous, selectedCheck: '', selectedCheckBasis: '' }))}>查看最新检查</button></p>}
        {checkMismatch && <p role="alert" className="alu-alert">这份报告对应另一份代码版本。</p>}
        {checkLookup.problem && <p role="status" className="alu-hint">{checkLookup.retrying ? '正在核对所选检查记录…'
          : checkLookup.problem === 'missing' ? '暂时找不到所选检查记录。' : '暂时无法核对所选检查记录。'}
          <button type="button" className="ws-btn ghost" disabled={checkLookup.retrying} onClick={checkLookup.retry}>核对原检查</button></p>}
        {(!predictionHeld || locatedCheck) && displayCheckRecord?.query.statusKnowledge === 'unknown' && <p role="status" className="alu-notice">检查状态待核实。
          <button className="ws-btn ghost" onClick={() => void queryRecord(displayCheckRecord)}>核对状态</button>
          <button className="ws-btn ghost" onClick={() => void stopCheck(displayCheckRecord)}>停止检查</button></p>}
        {(!predictionHeld || locatedCheck) && displayCheckRecord?.query.statusKnowledge !== 'unknown' && <CheckReportTool record={displayCheckRecord} active={checkActive}
          visibilityMessage={awaitingCheckVisibility
            ? checkVisibility === undefined ? '正在同步本次检查报告…' : checkVisibility === null
              ? '原检查已保留，暂时无法核对报告的查看权限。' : '原检查已保留，当前预测阶段暂不可查看报告。'
            : undefined}
          canStart={canAct && !!basis && !!enabledRecord && enabledUsable && !activeCheck && !pendingCheck && !admitting}
          report={currentReport?.report ?? null} observations={currentReport?.observations ?? null}
          diagnostics={currentReport?.diagnostics ?? null} resources={currentReport?.resources ?? []}
          loading={!!checkReportRequestId && (!currentReport || currentReport.loading)} error={currentReport?.error ?? ''}
          onUseInput={useInputs} onRecheck={() => void check()}
          location={locatedCounterexample}
          onReference={canWrite && counterexampleSource ? (item, anchor) => {
            try {
              selectCounterexample({ kind: 'semantic', formatVersion: 1, typeId: 'alu-counterexample', version: 1,
                target: { index: item.index }, start: 0, end: 1 }, () => anchor.getBoundingClientRect())
              references.ask()
            } catch (error) { toast.error(`原反例暂时无法引用：${errorText(error)}`) }
          } : undefined}
          onStop={() => void stopCheck(displayCheckRecord ?? activeCheck)}
          onQuery={() => void queryRecord(displayCheckRecord ?? activeCheck)} />}
      </div>

      {!predictionHeld && (
        <div id={`${tabsId}-panel-history`} role="tabpanel" aria-labelledby={`${tabsId}-tab-history`}
          className="alu-tabpanel" hidden={visibleTab !== 'history'}>
          <div className="alu-history-card">
            <header className="alu-history-head">
              <div>
                <h2>历史与运行记录</h2>
                <p className="alu-hint">选择历史只查看当时快照与结果，不改变实验区当前开关状态。</p>
              </div>
              <div className="alu-subtabs" role="group" aria-label="记录视图">
                <button type="button" className="alu-subtab" aria-pressed={historySubTab === 'alu'}
                  onClick={() => setHistorySubTab('alu')}>观察与检查历史</button>
                <button type="button" className="alu-subtab" aria-pressed={historySubTab === 'exec'}
                  onClick={() => setHistorySubTab('exec')}>底层运行记录与产物</button>
              </div>
            </header>
            <div className="alu-history">
              <div className="alu-history-columns" hidden={historySubTab !== 'alu'}>
                <div><h3>观察与预测记录</h3>
                  {observations.length === 0 ? <p className="alu-hint">还没有自由观察或运行记录。</p>
                    : <ul>{observations.slice(0, observationLimit).map(record => <li key={record.requestId}>
                      <div className="alu-history-item-meta">
                        <span>{record.action.execution.initiator.kind === 'agent' ? 'Agent 验证'
                          : record.action.execution.operation.operationId === 'run-single' ? '显式运行' : '自由观察'} · {Object.entries(record.action.execution.parameters as Record<string, number>).map(([key, value]) => `${key}=${value}`).join(' ')}</span>
                        <span className="alu-hint">{new Date(record.createdAt).toLocaleTimeString('zh-CN')} · {record.query.state}</span>
                      </div>
                      <button type="button" className="ws-btn ghost" onClick={() => {
                        selectState(previous => ({ ...previous,
                          selectedObservation: record.requestId, selectedObservationRevision: -1,
                          selectedCase: record.action.protocolVersion === 3 && aluCaseFromAction(record.action) ? record.requestId : '' }))
                        setActiveTab('workbench')
                      }}>查看</button>
                    </li>)}</ul>}
                  {observations.length > observationLimit && <button type="button" className="ws-btn ghost"
                    onClick={() => setObservationLimit(limit => limit + 8)}>显示更多观察</button>}
                </div>
                <div><h3>全量检查记录</h3>
                  {checks.length === 0 ? <p className="alu-hint">还没有全量检查记录。</p>
                    : <ul>{checks.slice(0, checkLimit).map(record => <li key={record.requestId}>
                      <div className="alu-history-item-meta">
                        <span>4096 组检查 · {enabledRecord && sameCodeBasis(record, enabledRecord) ? '当前启用作品' : '另一份作品'}</span>
                        <span className="alu-hint">{new Date(record.createdAt).toLocaleTimeString('zh-CN')} · {record.query.state}</span>
                      </div>
                      <button type="button" className="ws-btn ghost" onClick={() => {
                        selectState(previous => ({ ...previous,
                          selectedCheck: record.requestId, selectedCheckBasis: basis?.requestId ?? '' }))
                        setActiveTab('check')
                      }}>查看</button>
                    </li>)}</ul>}
                  {checks.length > checkLimit && <button type="button" className="ws-btn ghost"
                    onClick={() => setCheckLimit(limit => limit + 8)}>显示更多检查</button>}
                </div>
              </div>
              <div className="alu-exec-view" hidden={historySubTab !== 'exec'}>
                <ExecutionPanel activity={activity} binding={binding} authorized={authorized}
                  requestIds={gated ? new Set([boardRecord, allowedCase, displayCheckRecord, locatedResult]
                    .filter(record => !!record).map(record => record.requestId)) : undefined} />
              </div>
            </div>
          </div>
        </div>
      )}
      {visibleTab !== 'workbench' && rulesPanel}
    </div>}
  </section>
}
