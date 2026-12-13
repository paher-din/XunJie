import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  componentAgentInterfaceSchema,
  componentAnyManifestSchema,
  componentImportSchema,
  componentSemanticReferenceSchema,
  manifestResources,
  runtimeAdapter,
  courseWorkspaceTool,
  validateStateShape,
  type ComponentAgentInterface,
  type ComponentBinding,
  type ComponentImport,
  type ComponentSemanticReference,
  type ComponentValidationReport,
} from '@xunjie/contracts/components'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import type { TeachingHelpPolicy } from '@xunjie/contracts/course-help'
import type {
  ApprovedComponentDependency,
  ComponentAgentDryRunTrace,
  TeacherComponentAuthoredSource,
  TeacherComponentDetail,
} from '@xunjie/contracts/teacher-component-library'
import { Button, ConfirmationDialog, SectionTabs, SelectField } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import { Icon } from '@xunjie/ui/icons'
import { WorkspaceResourceMenu } from '@xunjie/ui/workspace'
import { ComponentView } from '../component-host/ComponentView'
import type { ConversationScrollPosition } from '../product/conversation-scroll'
import type { ModelSelectionController } from '../product/ModelSelection'
import { ProductSidePanel, rememberSidePanelMode, storedSidePanelMode } from '../product/ProductSidePanel'
import '../product/course-ui.css'
import type { TeacherCourse } from './data'
import { registerDesignExitGuard, registerDesignExitHost, requestDesignExit } from './design-exit'
import { UnsavedDesignDialog } from './UnsavedDesignDialog'
import { ComponentSyncDialog } from './ComponentSyncDialog'
import { ComponentPreparationDiagnostics } from './ComponentPreparationDiagnostics'
import { TeacherComponentHomeAgent } from './TeacherComponentHomeAgent'
import {
  TeacherComponentLibraryClient,
  applyApprovedDependenciesToV4Bundle,
  buildAuthoredV4Bundle,
  downloadComponentJson,
  createStarterV4Component,
  isOriginalCardExample,
  libraryError,
  sha256Hex,
} from './teacher-component-library'
import './component-designer.css'

type DesignerTab = 'preview' | 'settings' | 'debug'
type BusyAction = 'save' | 'validate' | 'publish' | 'dryrun' | 'fork' | 'other' | null

const AluLibraryPreview = lazy(() => import('./AluLibraryPreview').then(module => ({ default: module.AluLibraryPreview })))
const WorkspaceToolPreview = lazy(() => import('./WorkspaceToolPreview').then(module => ({ default: module.WorkspaceToolPreview })))

function formatPublishedDate(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const AGENT_PANEL_MODE_KEY = 'xj.component-designer-agent.v1'
const PEEK_CLOSE_DELAY = 220
const defaultAgentPinned = () => typeof window === 'undefined' || window.innerWidth >= 960

const DEFAULT_SAMPLE_MATERIALS = [
  {
    title: '课堂讨论材料（示例）',
    text: '第一段：当两种观点依据不同史料得出相反结论时，应先辨别一手文献与二手转述的可靠性。\n第二段：请尝试列出至少两条互证或反驳证据。',
  },
]

export function ComponentDesigner({
  client,
  detail,
  courses: _courses = [],
  selection,
  onOpenModelSettings,
  onOpenComponentDesigner,
  onOpenTeacherSource,
  readOnly = false,
  returnToTask,
  onBack,
  onReturnToTask,
  onReviewTaskUpdate,
  onDelete,
  onUpdated,
  onForked,
}: {
  client: TeacherComponentLibraryClient
  detail: TeacherComponentDetail
  courses?: TeacherCourse[]
  selection: ModelSelectionController
  onOpenModelSettings: () => void
  onOpenComponentDesigner?: (componentId: string) => void
  onOpenTeacherSource?: (target: { courseId: string; taskId?: string; submissionId?: string }) => void
  readOnly?: boolean
  returnToTask?: { courseId: string; taskId?: string; draftId?: string; label?: string } | null
  onBack: () => void
  onReturnToTask?: () => void
  onReviewTaskUpdate?: (courseId: string, taskId: string) => void
  onDelete?: () => void
  onUpdated: (detail: TeacherComponentDetail) => void
  onForked: (detail: TeacherComponentDetail) => void
}) {
  const activeBundle = detail.draft?.bundle ?? detail.latestBundle
  const tabsId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [devMode, setDevMode] = useState(false)
  const [devJsonDirty, setDevJsonDirty] = useState(false)
  const [tab, setTab] = useState<DesignerTab>('preview')
  const [showSampleMaterial, setShowSampleMaterial] = useState(false)
  const [agentPinned, setAgentPinned] = useState(() => {
    const stored = storedSidePanelMode(AGENT_PANEL_MODE_KEY)
    return stored ? stored === 'pinned' : defaultAgentPinned()
  })
  const [agentPeeking, setAgentPeeking] = useState(false)
  const agentMode = agentPinned ? 'pinned' : agentPeeking ? 'peek' : 'closed'
  const agentOpen = agentMode !== 'closed'
  const agentPeekTimer = useRef<number | null>(null)
  const agentToggleRef = useRef<HTMLButtonElement>(null)
  const agentScroll = useRef<ConversationScrollPosition | null>(null)

  const cancelAgentPeekClose = () => {
    if (agentPeekTimer.current === null) return
    window.clearTimeout(agentPeekTimer.current)
    agentPeekTimer.current = null
  }
  const pinAgent = () => {
    cancelAgentPeekClose()
    setAgentPinned(true)
    setAgentPeeking(false)
    rememberSidePanelMode(AGENT_PANEL_MODE_KEY, 'pinned')
  }
  const closeAgent = () => {
    cancelAgentPeekClose()
    setAgentPinned(false)
    setAgentPeeking(false)
    rememberSidePanelMode(AGENT_PANEL_MODE_KEY, 'closed')
  }
  const toggleAgentPin = () => {
    if (!agentPinned) {
      pinAgent()
      return
    }
    setAgentPinned(false)
    setAgentPeeking(true)
    rememberSidePanelMode(AGENT_PANEL_MODE_KEY, 'closed')
  }
  const openAgentPeek = () => {
    if (agentPinned) return
    cancelAgentPeekClose()
    setAgentPeeking(true)
  }
  const scheduleAgentPeekClose = () => {
    if (agentPinned) return
    cancelAgentPeekClose()
    agentPeekTimer.current = window.setTimeout(() => {
      agentPeekTimer.current = null
      setAgentPeeking(false)
    }, PEEK_CLOSE_DELAY)
  }

  useEffect(() => () => {
    if (agentPeekTimer.current !== null) window.clearTimeout(agentPeekTimer.current)
  }, [])

  const [title, setTitle] = useState(detail.draft?.title ?? detail.item.title)
  const [summary, setSummary] = useState(detail.draft?.summary ?? detail.item.summary)
  const [tagsText, setTagsText] = useState((detail.draft?.tags ?? detail.item.tags).join(', '))

  const [bundleState, setBundleState] = useState<ComponentImport | null>(activeBundle)
  const [candidate, setCandidate] = useState<{ bundle: ComponentImport; savedId?: string } | null>(null)
  const renderedBundle = candidate?.bundle ?? bundleState
  const previewRuntime = renderedBundle && runtimeAdapter(renderedBundle.manifest)
  const workspaceTool = renderedBundle && courseWorkspaceTool(renderedBundle.manifest)
  const [dirty, setDirty] = useState(false)
  const [checkPending, setCheckPending] = useState(false)
  function markEdited() {
    setDirty(true)
    setCheckPending(true)
    setPublicationReport(null)
  }
  const [exitAction, setExitAction] = useState<(() => void) | null>(null)
  const [oldExample, setOldExample] = useState(false)
  useEffect(() => {
    let live = true
    const source = detail.draft?.authoredSource
    setOldExample(false)
    if (source) void isOriginalCardExample(source).then(match => { if (live) setOldExample(match) }).catch(() => {})
    return () => { live = false }
  }, [detail])
  useEffect(() => registerDesignExitGuard({ dirty }), [dirty])
  useEffect(() => registerDesignExitHost(proceed => setExitAction(() => proceed)), [])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  const [bundleDigest, setBundleDigest] = useState('')
  const [authoredSource, setAuthoredSource] = useState<TeacherComponentAuthoredSource | undefined>(
    detail.draft?.authoredSource,
  )
  const [workJson, setWorkJson] = useState(() =>
    JSON.stringify(
      detail.draft?.authoredSource?.work ?? {
        shape: activeBundle?.manifest.stateShape ?? { type: 'object', properties: {} },
        initial: activeBundle?.manifest.initialState ?? {},
      },
      null,
      2,
    ),
  )

  const initialV4 = activeBundle?.manifest.formatVersion === 4 ? activeBundle.manifest : undefined
  const [semanticRefsJson, setSemanticRefsJson] = useState(() =>
    JSON.stringify(initialV4?.semanticReferences ?? [], null, 2),
  )
  const [agentIfaceJson, setAgentIfaceJson] = useState(() =>
    JSON.stringify(
      initialV4?.agentInterface ?? { version: 1, agentGuidance: { summary: summary || title, nonClaims: [] } },
      null,
      2,
    ),
  )
  const [guidanceSummary, setGuidanceSummary] = useState(() => initialV4?.agentInterface?.agentGuidance?.summary ?? '')
  const [nonClaimsText, setNonClaimsText] = useState(() =>
    (initialV4?.agentInterface?.agentGuidance?.nonClaims ?? []).join('\n'),
  )
  const [manifestJson, setManifestJson] = useState(() =>
    activeBundle ? JSON.stringify(activeBundle.manifest, null, 2) : '',
  )

  const [sampleMaterialsText, setSampleMaterialsText] = useState(() => DEFAULT_SAMPLE_MATERIALS[0]!.text)
  const [liveState, setLiveState] = useState<unknown>(activeBundle?.manifest.initialState ?? {})
  const [previewResetKey, setPreviewResetKey] = useState(0)
  const [refEvents, setRefEvents] = useState<unknown[]>([])

  // Saved drafts contain package checks only. Only a full validation of the working copy can mark it ready.
  const [publicationReport, setPublicationReport] = useState<ComponentValidationReport | null>(null)
  const report = publicationReport ?? (checkPending ? null : detail.draft?.validation ?? null)
  const [busyAction, setBusyAction] = useState<BusyAction>(null)
  const busy = busyAction !== null
  const [publishConfirmOpen, setPublishConfirmOpen] = useState(false)
  const [syncOpen, setSyncOpen] = useState(false)
  const [outdatedTaskCount, setOutdatedTaskCount] = useState<number | null>(0)
  const publishedVersion = detail.draft ? null : detail.item.latestVersion
  useEffect(() => {
    let active = true
    setOutdatedTaskCount(0)
    if (publishedVersion && publishedVersion > 1 && !readOnly) {
      void client.listTaskUsages(detail.item.componentId).then(usages => {
        const affected = usages.filter(usage => usage.published && usage.needsUpdate)
        if (active) setOutdatedTaskCount(new Set(affected.map(usage => usage.taskId ?? usage.draftId)).size)
      }).catch(() => { if (active) setOutdatedTaskCount(null) })
    }
    return () => { active = false }
  }, [client, detail.item.componentId, publishedVersion, readOnly])
  const [approvedDeps, setApprovedDeps] = useState<ApprovedComponentDependency[]>([])
  const [selectedDepIds, setSelectedDepIds] = useState<Set<string>>(() => new Set(
    activeBundle?.manifest.formatVersion === 4
      ? (activeBundle.manifest.dependencies ?? []).map(dep => dep.dependencyId)
      : [],
  ))
  const [dryRunWorkspaceOps, setDryRunWorkspaceOps] = useState<'allowed' | 'disabled'>('allowed')
  const [dryRunHidePrediction, setDryRunHidePrediction] = useState(false)
  const [dryRunPredictionSubmitted, setDryRunPredictionSubmitted] = useState(false)
  const [dryRunAnswerLevel, setDryRunAnswerLevel] = useState<'socratic' | 'concept' | 'steps' | 'example' | 'full'>('socratic')
  const [dryRunStateJson, setDryRunStateJson] = useState(() => JSON.stringify(activeBundle?.manifest.initialState ?? {}, null, 2))
  const [dryRunObsJson, setDryRunObsJson] = useState('[]')
  const [dryRunOpId, setDryRunOpId] = useState('')
  const [dryRunOpParamsJson, setDryRunOpParamsJson] = useState('{}')
  const [dryRunTrace, setDryRunTrace] = useState<ComponentAgentDryRunTrace | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void client.listApprovedDependencies().then(deps => {
      if (active) setApprovedDeps(deps)
    }).catch(() => {})
    return () => { active = false }
  }, [client])

  useEffect(() => {
    const nextBundle = detail.draft?.bundle ?? detail.latestBundle
    setDirty(false); setCheckPending(false)
    setTitle(detail.draft?.title ?? detail.item.title)
    setSummary(detail.draft?.summary ?? detail.item.summary)
    setTagsText((detail.draft?.tags ?? detail.item.tags).join(', '))
    setBundleState(nextBundle)
    setAuthoredSource(detail.draft?.authoredSource)
    setWorkJson(JSON.stringify(detail.draft?.authoredSource?.work ?? {
      shape: nextBundle?.manifest.stateShape ?? { type: 'object', properties: {} },
      initial: nextBundle?.manifest.initialState ?? {},
    }, null, 2))
    const v4 = nextBundle?.manifest.formatVersion === 4 ? nextBundle.manifest : undefined
    setSelectedDepIds(new Set((v4?.dependencies ?? []).map(dep => dep.dependencyId)))
    setSemanticRefsJson(JSON.stringify(v4?.semanticReferences ?? [], null, 2))
    setAgentIfaceJson(JSON.stringify(
      v4?.agentInterface ?? { version: 1, agentGuidance: { summary: detail.item.summary || detail.item.title, nonClaims: [] } },
      null,
      2,
    ))
    setGuidanceSummary(v4?.agentInterface?.agentGuidance?.summary ?? '')
    setNonClaimsText((v4?.agentInterface?.agentGuidance?.nonClaims ?? []).join('\n'))
    setManifestJson(nextBundle ? JSON.stringify(nextBundle.manifest, null, 2) : '')
    setDevJsonDirty(false)
    setLiveState(nextBundle?.manifest.initialState ?? {})
    setDryRunStateJson(JSON.stringify(nextBundle?.manifest.initialState ?? {}, null, 2))
    setDryRunTrace(null)
    setPublicationReport(null)
    setError('')
  }, [detail])

  useEffect(() => {
    if (!renderedBundle) return
    let active = true
    const encoded = new TextEncoder().encode(JSON.stringify(renderedBundle.manifest))
    void sha256Hex(encoded).then(hex => { if (active) setBundleDigest(hex) })
    return () => { active = false }
  }, [renderedBundle])

  const parsedTags = useMemo(
    () => tagsText.split(/[,，]/).map(item => item.trim()).filter(Boolean).slice(0, 8),
    [tagsText],
  )

  const sampleMaterials = useMemo(
    () => (sampleMaterialsText.trim() ? [{ title: '示例课堂材料', text: sampleMaterialsText }] : []),
    [sampleMaterialsText],
  )

  const syntheticActivity = useMemo<LearningActivity>(() => ({
    activityId: detail.item.componentId,
    identity: client.subject.identity,
    target: {
      environmentId: client.subject.identity.environmentId,
      serviceId: client.subject.identity.spaceId,
      version: 1,
    },
    goal: detail.item.title,
    question: detail.item.title,
    references: [],
    status: 'open',
    createdAt: detail.item.createdAt,
  }), [detail.item.componentId, detail.item.createdAt, detail.item.title, client.subject.identity])

  const syntheticBinding = useMemo<ComponentBinding | null>(() => {
    if (!renderedBundle || !bundleDigest) return null
    return {
      key: 'preview',
      definition: {
        manifest: renderedBundle.manifest,
        digest: bundleDigest,
      },
      configuration: {
        title: renderedBundle.manifest.title,
        placement: 'step',
      },
      materialIds: [],
    }
  }, [renderedBundle, bundleDigest])

  const rebuildWorkingBundle = async (source = authoredSource): Promise<ComponentImport | null> => {
    if (!bundleState) return null
    let nextRefs: ComponentSemanticReference[] | undefined
    let nextIface: ComponentAgentInterface | undefined
    if (bundleState.manifest.formatVersion === 4) {
      if (devMode && devJsonDirty) {
        const parsedRefs = JSON.parse(semanticRefsJson) as unknown[]
        nextRefs = parsedRefs.map(item => componentSemanticReferenceSchema.parse(item))
        nextIface = componentAgentInterfaceSchema.parse(JSON.parse(agentIfaceJson))
      } else {
        const existingIface = bundleState.manifest.agentInterface
        const nonClaims = nonClaimsText.split('\n').map(line => line.trim()).filter(Boolean)
        nextIface = componentAgentInterfaceSchema.parse({
          version: 1,
          ...(existingIface?.stateViews ? { stateViews: existingIface.stateViews } : {}),
          ...(existingIface?.observationViews ? { observationViews: existingIface.observationViews } : {}),
          ...(existingIface?.exposedOperations ? { exposedOperations: existingIface.exposedOperations } : {}),
          ...(guidanceSummary.trim() || nonClaims.length ? {
            agentGuidance: {
              summary: guidanceSummary.trim() || summary.trim() || title.trim(),
              nonClaims,
            },
          } : {}),
        })
        nextRefs = bundleState.manifest.semanticReferences
      }
    }

    const chosenDeps = approvedDeps.filter(dep => selectedDepIds.has(dep.dependencyId))
    const managedDepIds = approvedDeps.map(dep => dep.dependencyId)

    if (source) {
      let nextSource = source
      if (devMode && devJsonDirty) {
        const parsedWork = JSON.parse(workJson) as { shape: unknown; initial: unknown }
        nextSource = {
          ...source,
          work: {
            shape: validateStateShape(parsedWork.shape),
            initial: parsedWork.initial,
          },
        }
        setAuthoredSource(nextSource)
      }
      return buildAuthoredV4Bundle({
        componentId: detail.item.componentId,
        version: detail.draft ? (detail.item.latestVersion ?? 0) + 1 : bundleState.manifest.version,
        title: title.trim() || bundleState.manifest.title,
        summary,
        tags: parsedTags,
        authoredSource: nextSource,
        semanticReferences: nextRefs,
        agentInterface: nextIface,
        previousManifest: bundleState.manifest,
        approvedDependencies: chosenDeps,
      })
    }

    if (devMode && devJsonDirty && manifestJson.trim()) {
      const parsedManifest = componentAnyManifestSchema.parse(JSON.parse(manifestJson))
      const updatedManifest = parsedManifest.formatVersion === 4
        ? {
          ...parsedManifest,
          title: title.trim() || parsedManifest.title,
          meta: { ...parsedManifest.meta, ...(summary.trim() ? { summary: summary.trim() } : {}), tags: parsedTags },
          ...(nextRefs ? { semanticReferences: nextRefs } : {}),
          ...(nextIface ? { agentInterface: nextIface } : {}),
        }
        : { ...parsedManifest, title: title.trim() || parsedManifest.title }
      const rebuilt = componentImportSchema.parse({
        ...bundleState,
        requestId: crypto.randomUUID(),
        manifest: updatedManifest,
      })
      return rebuilt.manifest.formatVersion === 4 && approvedDeps.length
        ? applyApprovedDependenciesToV4Bundle(rebuilt, chosenDeps, managedDepIds)
        : rebuilt
    }

    if (bundleState.manifest.formatVersion === 4) {
      const rebuilt = componentImportSchema.parse({
        ...bundleState,
        requestId: crypto.randomUUID(),
        manifest: {
          ...bundleState.manifest,
          title: title.trim() || bundleState.manifest.title,
          meta: { ...bundleState.manifest.meta, ...(summary.trim() ? { summary: summary.trim() } : {}), tags: parsedTags },
          ...(nextRefs ? { semanticReferences: nextRefs } : {}),
          ...(nextIface ? { agentInterface: nextIface } : {}),
        },
      })
      return approvedDeps.length
        ? applyApprovedDependenciesToV4Bundle(rebuilt, chosenDeps, managedDepIds)
        : rebuilt
    }

    return {
      ...bundleState,
      manifest: { ...bundleState.manifest, title: title.trim() || bundleState.manifest.title },
    }
  }

  const syncJsonFieldsFromBundle = (next: ComponentImport) => {
    setManifestJson(JSON.stringify(next.manifest, null, 2))
    if (next.manifest.formatVersion === 4) {
      setSemanticRefsJson(JSON.stringify(next.manifest.semanticReferences ?? [], null, 2))
      setAgentIfaceJson(JSON.stringify(
        next.manifest.agentInterface ?? { version: 1, agentGuidance: { summary: summary || title, nonClaims: [] } },
        null,
        2,
      ))
    }
    setDevJsonDirty(false)
  }

  const runValidate = async () => {
    setError('')
    setPublicationReport(null)
    setBusyAction('validate')
    try {
      const next = await rebuildWorkingBundle()
      if (!next) return
      setBundleState(next)
      syncJsonFieldsFromBundle(next)
      const checked = await client.validate(next, authoredSource, detail.draft?.metadata?.checks)
      setPublicationReport(checked); setCheckPending(false)
      if (checked.valid) toast.success('检查已通过。')
      else toast.error(`发现 ${checked.errors.length} 项待修正问题，请在「设置」中查看。`)
    } catch (err) {
      setError(libraryError(err))
    } finally {
      setBusyAction(null)
    }
  }

  const handleSaveDraft = async () => {
    if (!detail.draft) return
    setError('')
    setBusyAction('save')
    try {
      const next = await rebuildWorkingBundle()
      if (!next) return
      setBundleState(next)
      syncJsonFieldsFromBundle(next)
      const updated = await client.saveDraft({
        componentId: detail.item.componentId,
        draftId: detail.draft.draftId,
        title: title.trim() || detail.item.title,
        summary,
        tags: parsedTags,
        metadata: detail.draft.metadata,
        ...(authoredSource ? { authoredSource } : {}),
        bundle: next,
      })
      onUpdated(updated)
      toast.success('草稿已保存。')
      return true
    } catch (err) {
      setError(libraryError(err))
    } finally {
      setBusyAction(null)
    }
  }

  const saveDraftRef = useRef<() => Promise<boolean | undefined>>(handleSaveDraft)
  saveDraftRef.current = handleSaveDraft

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return
      if (!detail.draft || readOnly || busy || !!candidate) return
      event.preventDefault()
      void saveDraftRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, candidate, detail.draft, readOnly])

  const handlePublish = async () => {
    if (!detail.draft) return
    setError('')
    setBusyAction('publish')
    try {
      const next = await rebuildWorkingBundle()
      if (!next) return
      const saved = await client.saveDraft({
        componentId: detail.item.componentId,
        draftId: detail.draft.draftId,
        title: title.trim() || detail.item.title,
        summary,
        tags: parsedTags,
        metadata: detail.draft.metadata,
        ...(authoredSource ? { authoredSource } : {}),
        bundle: next,
      })
      if (!saved.item.validationValid) {
        onUpdated(saved)
        setError('存在待修正问题，请按「设置」中的提示修改后再发布。')
        setPublishConfirmOpen(false)
        setTab('settings')
        return
      }
      const published = await client.publishVersion(saved.item.componentId, detail.draft.draftId).catch(async reason => {
        const checked = await client.validate(next, authoredSource, detail.draft?.metadata?.checks)
        if (!checked.valid) {
          setPublicationReport(checked)
          setCheckPending(false)
          setTab('settings')
          setPublishConfirmOpen(false)
        }
        throw reason
      })
      onUpdated(published)
      setPublishConfirmOpen(false)
      toast.success(`已发布 v${published.item.latestVersion}。`)
    } catch (err) {
      setError(libraryError(err))
    } finally {
      setBusyAction(null)
    }
  }

  const handleFork = async (asNewComponent: boolean) => {
    if (!detail.item.latestVersion) return
    setError('')
    setBusyAction('fork')
    try {
      const result = await client.forkVersion(
        detail.item.componentId,
        detail.item.latestVersion,
        asNewComponent ? `${detail.item.title}（派生）` : undefined,
      )
      if (asNewComponent) {
        onForked(result)
        toast.success('已复制为新组件草稿。')
      } else {
        onUpdated(result)
        toast.success('已创建新版本草稿。')
      }
    } catch (err) {
      setError(libraryError(err))
    } finally {
      setBusyAction(null)
    }
  }

  const toggleApprovedDep = (dependencyId: string) => {
    setSelectedDepIds(prev => {
      const next = new Set(prev)
      if (next.has(dependencyId)) next.delete(dependencyId)
      else next.add(dependencyId)
      return next
    })
  }

  const runDryRun = async () => {
    setError('')
    setBusyAction('dryrun')
    try {
      const next = await rebuildWorkingBundle()
      if (!next) return
      setBundleState(next)
      syncJsonFieldsFromBundle(next)
      const sampleState = JSON.parse(dryRunStateJson) as unknown
      const parsedObs = dryRunObsJson.trim() ? JSON.parse(dryRunObsJson) : []
      const sampleObservations = Array.isArray(parsedObs) ? parsedObs : []
      const helpPolicy: TeachingHelpPolicy = {
        version: 1,
        questions: 'allowed',
        scope: 'course',
        workspaceOps: dryRunWorkspaceOps,
        answers: dryRunAnswerLevel,
        ...(dryRunHidePrediction ? { predictionGate: { formatVersion: 1, hideResultsBeforePrediction: true } } : {}),
      }
      const invocation = dryRunOpId.trim()
        ? {
          operationId: dryRunOpId.trim(),
          parameters: JSON.parse(dryRunOpParamsJson || '{}') as Record<string, unknown>,
        }
        : undefined
      const trace = await client.simulateAgent({
        bundle: next,
        sampleState,
        sampleObservations,
        helpPolicy,
        predictionSubmitted: dryRunPredictionSubmitted,
        ...(invocation ? { invocation } : {}),
      })
      setDryRunTrace(trace)
    } catch (err) {
      setError(libraryError(err))
    } finally {
      setBusyAction(null)
    }
  }

  function tryCandidate(bundle: ComponentImport, savedId?: string) {
    setCandidate({ bundle, savedId })
    setTab('preview')
    setPreviewResetKey(key => key + 1)
    if (window.matchMedia('(max-width: 760px)').matches) closeAgent()
  }

  async function adoptCandidate() {
    if (!candidate || readOnly || busy || dirty) return
    setBusyAction('other'); setError('')
    try {
      const sourceDetail = candidate.savedId ? await client.read(candidate.savedId) : null
      const source = sourceDetail?.draft?.bundle.manifest.entry.sha256 === candidate.bundle.manifest.entry.sha256
        ? sourceDetail.draft : null
      let target = detail
      if (!target.draft && target.item.latestVersion !== null) {
        target = await client.forkVersion(target.item.componentId, target.item.latestVersion)
        onUpdated(target)
      }
      if (!target.draft) throw new Error('请先创建可编辑的草稿。')
      const saved = await client.saveDraft({
        draftId: target.draft.draftId, componentId: target.item.componentId,
        title: target.draft.title, summary: source?.summary ?? summary, tags: source?.tags ?? parsedTags,
        bundle: candidate.bundle, authoredSource: source?.authoredSource, metadata: source?.metadata,
      })
      onUpdated(saved); setCandidate(null)
      toast.success('已采用并保存到当前草稿。')
    } catch (reason) { setError(libraryError(reason)) } finally { setBusyAction(null) }
  }

  async function upgradeExample() {
    setBusyAction('other'); setError('')
    try {
      const example = await createStarterV4Component(title)
      const bundle = await rebuildWorkingBundle(example.authoredSource)
      if (!bundle) return
      setAuthoredSource(example.authoredSource)
      setBundleState(bundle); setOldExample(false); markEdited()
      setPreviewResetKey(key => key + 1)
    } catch (reason) { setError(libraryError(reason)) } finally { setBusyAction(null) }
  }

  const handleArchiveToggle = async () => {
    setError('')
    setBusyAction('other')
    try {
      const next = await client.archive(detail.item.componentId, detail.item.status !== 'archived')
      onUpdated(next)
      toast.success(next.item.status === 'archived' ? '已归档组件。' : '已恢复组件。')
    } catch (err) {
      setError(libraryError(err))
    } finally {
      setBusyAction(null)
    }
  }

  const resourceRows = useMemo(
    () => (bundleState ? [{ kind: 'entry', resourceId: bundleState.manifest.entry.resourceId, sha256: bundleState.manifest.entry.sha256, byteLength: bundleState.manifest.entry.byteLength }, ...manifestResources(bundleState.manifest)] : []),
    [bundleState],
  )

  const canPublish = Boolean(detail.draft && (checkPending || (report?.valid ?? detail.item.validationValid)) && !readOnly)

  const overflowItems = [
    ...(detail.draft && bundleState ? [{ label: '检查组件', onSelect: () => void runValidate() }] : []),
    ...(detail.draft && detail.item.latestVersion !== null && !readOnly
      ? [{ label: '同步到任务', onSelect: () => setSyncOpen(true) }]
      : []),
    ...(detail.item.latestVersion !== null && !readOnly
      ? [{ label: '复制为新组件', onSelect: () => requestDesignExit(() => void handleFork(true)) }]
      : []),
    ...(bundleState ? [{ label: '导出组件包', onSelect: () => downloadComponentJson(bundleState, title) }] : []),
    ...(!readOnly
      ? [{ label: detail.item.status === 'archived' ? '恢复组件' : '归档组件', onSelect: () => requestDesignExit(() => void handleArchiveToggle()) }]
      : []),
    ...(!readOnly && onDelete ? [{ label: '删除组件', onSelect: onDelete }] : []),
    {
      label: devMode ? '退出高级模式' : '开启高级模式',
      onSelect: () => setDevMode(prev => {
        if (prev && tab === 'debug') setTab('preview')
        return !prev
      }),
    },
  ]

  const resetPreview = () => {
    setLiveState(bundleState?.manifest.initialState ?? {})
    setRefEvents([])
    setPreviewResetKey(k => k + 1)
  }

  const previewTabId = `${tabsId}-tab-preview`
  const settingsTabId = `${tabsId}-tab-settings`
  const debugTabId = `${tabsId}-tab-debug`
  const previewPanelId = `${tabsId}-panel-preview`
  const settingsPanelId = `${tabsId}-panel-settings`
  const debugPanelId = `${tabsId}-panel-debug`

  const checkValid = report ? report.valid : detail.item.validationValid
  const waitingForCheck = busyAction === 'validate' || checkPending || (detail.draft && checkValid && !publicationReport)
  const checkLabel = busyAction === 'validate' ? '正在检查…' : checkPending ? '修改待检查'
    : !checkValid ? (report ? `发现 ${report.errors.length} 项待修正` : '存在待修正项')
      : publicationReport ? '已通过发布检查' : detail.draft ? '待发布检查' : '已发布'

  return (
    <div className="cd-designer" aria-busy={busy || undefined}>
      <SectionTabs
        as="header"
        className="cd-topbar"
        ariaLabel="组件工作台视图"
        activeId={tab}
        onActivate={async next => {
          if (agentOpen && window.matchMedia('(max-width: 760px)').matches) closeAgent()
          if ((next !== 'preview' && next !== 'debug') || !detail.draft || (!authoredSource && bundleState?.manifest.formatVersion !== 4)) {
            setTab(next as DesignerTab)
            return
          }
          if (!busy) {
            setBusyAction('other')
            try {
              const rebuilt = await rebuildWorkingBundle()
              if (rebuilt) setBundleState(rebuilt)
              setTab(next as DesignerTab)
            } catch (reason) {
              setError(libraryError(reason))
            } finally {
              setBusyAction(null)
            }
          }
        }}
        leading={(
          <div className="cd-designer-left">
            <button
              type="button"
              className="ui-tabs-back"
              aria-label="返回组件库"
              title="返回组件库"
              disabled={busy} onClick={() => requestDesignExit(onBack)}
            >
              <Icon name="arrow-left" size={16} />
            </button>
            {returnToTask && onReturnToTask && (
              <Button type="button" variant="outline" onClick={onReturnToTask}>
                返回任务{returnToTask.label ? ` · ${returnToTask.label}` : ''}
              </Button>
            )}
            <span className="cd-title-wrap">
              <span className="cd-title-sizer" aria-hidden="true">{title || '未命名组件'}</span>
              <input
                className="cd-title-input"
                aria-label="组件名称"
                value={title}
                disabled={busy || !detail.draft || readOnly}
                maxLength={100} onChange={e => { setTitle(e.target.value); markEdited() }}
              />
            </span>
            {detail.item.status === 'archived' ? (
              <span className="cd-badge cd-badge--muted">已归档</span>
            ) : detail.draft ? (
              <span className="cd-badge cd-badge--draft">{dirty ? '未保存' : '草稿'}</span>
            ) : detail.item.latestVersion !== null ? (
              <span className="cd-badge cd-badge--ready">v{detail.item.latestVersion}</span>
            ) : null}
            {devMode && (
              <span className="cd-badge cd-badge--mono">
                {detail.item.capabilityLevel} · format v{bundleState?.manifest.formatVersion ?? detail.item.formatVersion}
              </span>
            )}
            <span className="cd-topbar-divider" aria-hidden="true" />
          </div>
        )}
        items={[
          { id: 'preview', label: '预览', tabId: previewTabId, panelId: previewPanelId },
          {
            id: 'settings',
            label: report && !report.valid ? `设置 (${report.errors.length})` : '设置',
            tabId: settingsTabId,
            panelId: settingsPanelId,
          },
          ...(devMode
            ? [{ id: 'debug', label: '高级调试', tabId: debugTabId, panelId: debugPanelId }]
            : []),
        ]}
        actions={(
          <div className="cd-designer-right">
            {detail.draft ? (
              <>
                <Button type="button" variant="outline" title="保存草稿 (Ctrl+S)" busy={busyAction === 'save'} disabled={busy || readOnly || !!candidate} onClick={() => void handleSaveDraft()}>
                  保存
                </Button>
                <Button type="button" busy={busyAction === 'publish'} disabled={busy || !!candidate || !canPublish} onClick={() => setPublishConfirmOpen(true)}>
                  发布
                </Button>
              </>
            ) : detail.item.latestVersion !== null && (
              <>
                <Button type="button" variant="outline" disabled={busy || readOnly} onClick={() => setSyncOpen(true)}>
                  同步到任务
                </Button>
                <Button type="button" busy={busyAction === 'fork'} disabled={busy || readOnly} onClick={() => void handleFork(false)}>
                  新建修改版
                </Button>
              </>
            )}
            <button
              ref={agentToggleRef}
              type="button"
              className="cd-agent-toggle"
              aria-label={agentPinned ? '收起 AI 共创' : agentOpen ? '固定 AI 共创' : '打开 AI 共创'}
              aria-expanded={agentOpen}
              aria-controls="cd-agent-panel"
              data-open={agentOpen ? 'true' : undefined}
              title={agentPinned ? '收起 AI 共创' : agentOpen ? '固定 AI 共创' : '打开 AI 共创'}
              onClick={() => {
                if (agentOpen && agentPinned) closeAgent()
                else pinAgent()
              }}
            >
              <Icon name="sprout" size={15} />
              <span className="cd-agent-toggle-label">AI 共创</span>
            </button>
            <WorkspaceResourceMenu
              name={title.trim() || detail.item.title}
              disabled={busy}
              items={overflowItems}
            />
          </div>
        )}
      />

      {error && <div className="cd-banner cd-banner--danger cd-designer-alert" role="alert">{error}</div>}
      {outdatedTaskCount !== 0 && <div className="cd-banner cd-designer-alert" role="status">
        {outdatedTaskCount === null ? '暂时无法检查已发布任务的组件版本。' : `${outdatedTaskCount} 个已发布任务仍在使用旧版组件。`}
        <Button type="button" variant="outline" onClick={() => setSyncOpen(true)}>{outdatedTaskCount === null ? '重新检查任务' : '查看任务更新'}</Button>
      </div>}

      <div className="cd-body" data-agent-open={agentOpen ? 'true' : undefined}>
        <section className="cd-work" aria-label="组件工作台">
          <div
            id={previewPanelId}
            role="tabpanel"
            aria-labelledby={previewTabId}
            className="cd-tabpanel cd-tabpanel--preview"
            hidden={tab !== 'preview'}
          >
            {oldExample && !readOnly && !candidate && (
              <div className="cd-version-strip">
                <span>此示例已有可填写观点和依据的新版本。</span>
                <div className="cd-version-strip-actions">
                  <Button variant="outline" disabled={busy} onClick={() => void upgradeExample()}>更新示例</Button>
                </div>
              </div>
            )}
            {candidate && (
              <div className="cd-version-strip cd-version-strip--candidate" aria-label="候选版本">
                <Icon name="eye" size={15} />
                <strong>试用中 · {candidate.bundle.manifest.title}</strong>
                {dirty && <span className="cd-muted-note">请先返回当前版本保存修改，再采用这版。</span>}
                <div className="cd-version-strip-actions">
                  <Button variant="outline" disabled={busy} onClick={() => setCandidate(null)}>返回当前版本</Button>
                  <Button disabled={busy || dirty || readOnly} onClick={() => void adoptCandidate()}>采用并保存</Button>
                </div>
              </div>
            )}
            {showSampleMaterial && !previewRuntime && !workspaceTool && (
              <div className="cd-sample-strip">
                <div className="cd-sample-head">
                  <label htmlFor="cd-sample-material">预览用课堂材料</label>
                  <div className="cd-sample-actions">
                    <button
                      type="button"
                      className="cd-link-action"
                      onClick={() => setSampleMaterialsText(DEFAULT_SAMPLE_MATERIALS[0]!.text)}
                    >
                      恢复默认
                    </button>
                    <button
                      type="button"
                      className="cd-link-action"
                      onClick={() => setShowSampleMaterial(false)}
                    >
                      收起
                    </button>
                  </div>
                </div>
                <div className="cd-field">
                  <textarea
                    id="cd-sample-material"
                    rows={2}
                    value={sampleMaterialsText}
                    onChange={e => setSampleMaterialsText(e.target.value)}
                  />
                </div>
              </div>
            )}

            <div className="cd-preview-stage">
              <div className="cd-preview-bar">
                <div className="cd-preview-meta">
                  <span className={`cd-status-dot ${candidate ? 'cd-status-dot--warn' : 'cd-status-dot--ok'}`} aria-hidden="true" />
                  <span>{candidate ? '正在试用共创候选版本' : '实时交互预览'}</span>
                </div>
                <div className="cd-preview-controls">
                  {!previewRuntime && !workspaceTool && <button
                    type="button"
                    className={`cd-quiet-btn${showSampleMaterial ? ' is-active' : ''}`}
                    aria-expanded={showSampleMaterial}
                    onClick={() => setShowSampleMaterial(v => !v)}
                  >
                    <Icon name="material-text" size={14} />示例材料
                  </button>}
                  <button type="button" className="cd-quiet-btn" onClick={resetPreview}>
                    <Icon name="restart" size={14} />重置
                  </button>
                </div>
              </div>

              <div className="cd-preview-frame">
                {workspaceTool === 'editor' || workspaceTool === 'waveform' ? (
                  <Suspense fallback={<p role="status">正在打开组件…</p>}>
                    <WorkspaceToolPreview kind={workspaceTool} key={`${bundleDigest}:${previewResetKey}`} />
                  </Suspense>
                ) : previewRuntime && syntheticBinding && renderedBundle ? (
                  previewRuntime.adapterId === 'icarus-alu' && previewRuntime.adapterVersion === 1
                    ? <Suspense fallback={<p role="status">正在加载实验板…</p>}>
                        <AluLibraryPreview key={`${bundleDigest}:${previewResetKey}`} bundle={renderedBundle} onStateChange={setLiveState} />
                      </Suspense>
                    : <p role="alert">当前组件库无法预览这个运行时版本。</p>
                ) : syntheticBinding && renderedBundle ? (
                  <ComponentView
                    key={`${detail.item.componentId}:${previewResetKey}`}
                    activity={syntheticActivity}
                    binding={syntheticBinding}
                    spaceKey={client.subject.spaceKey}
                    namespace={client.subject.namespace}
                    authorized={true}
                    localBundle={renderedBundle}
                    localMaterials={sampleMaterials}
                    onLocalStateChange={setLiveState}
                    onLocalReferenceSelect={sel => setRefEvents(prev => [...prev.slice(-19), sel])}
                  />
                ) : (
                  <p className="cd-muted-note">暂无可预览的组件内容。</p>
                )}
              </div>
            </div>

            {devMode && (
              <details className="cd-disclosure cd-preview-inspector">
                <summary>实时状态与引用事件 ({refEvents.length})</summary>
                <div className="cd-inspector">
                  <div>
                    <strong className="cd-inspector-label">实时 State</strong>
                    <pre className="cd-pre">{JSON.stringify(liveState, null, 2)}</pre>
                  </div>
                  <div>
                    <strong className="cd-inspector-label">引用事件 ({refEvents.length})</strong>
                    <pre className="cd-pre">{refEvents.length ? JSON.stringify(refEvents, null, 2) : '尚未触发'}</pre>
                  </div>
                </div>
              </details>
            )}
          </div>

          <div onChangeCapture={() => { if (detail.draft && !readOnly) markEdited() }}
            id={settingsPanelId}
            role="tabpanel"
            aria-labelledby={settingsTabId}
            className="cd-tabpanel cd-tabpanel--doc"
            hidden={tab !== 'settings'}
          >
            <div className="cd-settings-flow">
              <section className="cd-section">
                <div className="cd-section-head">
                  <h3>基本信息</h3>
                  <p className="cd-section-sub">简介与标签将展示在组件库检索卡片中。</p>
                </div>
                <div className="cd-field">
                  <label htmlFor="cd-summary-input">组件简介</label>
                  <textarea
                    id="cd-summary-input"
                    rows={2}
                    value={summary}
                    disabled={busy || !detail.draft || readOnly}
                    onChange={e => setSummary(e.target.value)}
                    placeholder="填写适用课堂场景与学生操作说明"
                  />
                </div>
                <div className="cd-field">
                  <label htmlFor="cd-tags-input">标签（逗号分隔）</label>
                  <input
                    id="cd-tags-input"
                    value={tagsText}
                    disabled={busy || !detail.draft || readOnly}
                    onChange={e => setTagsText(e.target.value)}
                    placeholder="例如：论证, 阅读, 实验"
                  />
                </div>
              </section>

              <section className="cd-section">
                <div className="cd-section-head">
                  <h3>发布检查</h3>
                  <p className="cd-section-sub">发布前自动核验沙箱安全、资源摘要与交互可用性。</p>
                </div>
                <div className="cd-check-row">
                  <span role="status" className={`cd-badge ${waitingForCheck ? 'cd-badge--draft' : checkValid ? 'cd-badge--ready' : 'cd-badge--danger'}`}>
                    <Icon
                      name={waitingForCheck ? 'clock-circle' : checkValid ? 'check-circle' : 'danger-triangle'}
                      size={13}
                    />
                    {checkLabel}
                  </span>
                  <Button type="button" variant="outline" busy={busyAction === 'validate'} disabled={busy || !bundleState} onClick={() => void runValidate()}>
                    重新检查
                  </Button>
                </div>

                {!checkPending && report && report.errors.length > 0 && (
                  <ul className="cd-diag-list">
                    {report.errors.map((item, idx) => (
                      <li key={`err-${idx}`} className="cd-diag cd-diag--error">
                        <strong>{devMode ? `[${item.code}] ` : ''}{item.message}</strong>
                        <small>建议：{item.fixHint}</small>
                      </li>
                    ))}
                  </ul>
                )}

                {!checkPending && report && report.warnings.length > 0 && (
                  <details className="cd-disclosure">
                    <summary>改进建议 ({report.warnings.length})</summary>
                    <ul className="cd-diag-list">
                      {report.warnings.map((item, idx) => (
                        <li key={`warn-${idx}`} className="cd-diag cd-diag--warning">
                          <strong>{!devMode && item.code === 'MISSING_THEME_TOKENS' ? '检查深色模式下的可读性' : (devMode ? `[${item.code}] ` : '') + item.message}</strong>
                          <small>{!devMode && item.code === 'MISSING_THEME_TOKENS' ? '切换外观，确认文字和控件在两种背景下都清楚。' : '建议：' + item.fixHint}</small>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </section>

              {approvedDeps.length > 0 && detail.draft && bundleState?.manifest.formatVersion === 4 && (
                <section className="cd-section">
                  <h3>扩展能力</h3>
                  <ul className="cd-version-list">
                    {approvedDeps.map(dep => (
                      <li key={dep.dependencyId} className="cd-version-item cd-dep-card">
                        <label className="cd-check-label">
                          <input
                            type="checkbox"
                            disabled={readOnly || busy}
                            checked={selectedDepIds.has(dep.dependencyId)}
                            onChange={() => toggleApprovedDep(dep.dependencyId)}
                          />
                          <span>
                            <strong>{dep.dependencyId === 'mark-js' ? '原文高亮' : dep.package}</strong>
                            <small className="cd-inline-muted">
                              {!devMode && dep.dependencyId === 'mark-js' ? '允许学生在阅读材料和笔记中标出重点。' : dep.description}
                              {devMode ? ` · ${dep.package} ${dep.version} (${dep.capability} · ${dep.globalName} · ${dep.sha256.slice(0, 10)}…)` : ''}
                            </small>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {bundleState?.manifest.formatVersion === 4 && (
                <section className="cd-section">
                  <div className="cd-section-head">
                    <h3>助教提示</h3>
                    <p className="cd-section-sub">帮助工作区 AI 助教理解组件定位并遵守教学克制边界。</p>
                  </div>
                  <div className="cd-field">
                    <label htmlFor="cd-guidance-summary">组件用途</label>
                    <input
                      id="cd-guidance-summary"
                      value={guidanceSummary}
                      disabled={busy || !detail.draft || readOnly}
                      onChange={e => setGuidanceSummary(e.target.value)}
                      placeholder="向课堂助教说明这个组件的用途与观察重点"
                    />
                  </div>
                  <div className="cd-field">
                    <label htmlFor="cd-guidance-nonclaims">辅导边界</label>
                    <textarea
                      id="cd-guidance-nonclaims"
                      rows={2}
                      value={nonClaimsText}
                      disabled={busy || !detail.draft || readOnly}
                      onChange={e => setNonClaimsText(e.target.value)}
                      placeholder="助教不应替学生做的事，每行一条"
                    />
                  </div>
                </section>
              )}

              {detail.item.versions.length > 0 && (
                <section className="cd-section">
                  <div className="cd-section-head">
                    <h3>历史版本</h3>
                    <p className="cd-section-sub">已发布版本保持不可变，可随时派生草稿或导出备份。</p>
                  </div>
                  <ul className="cd-version-list">
                    {detail.item.versions.map(ver => (
                      <li key={ver.version} className="cd-version-item">
                        <div className="cd-version-main">
                          <div className="cd-version-head">
                            <span className="cd-badge cd-badge--ready">v{ver.version}</span>
                            <strong>{ver.title}</strong>
                          </div>
                          <small className="cd-inline-muted">
                            {formatPublishedDate(ver.publishedAt) ? `发布于 ${formatPublishedDate(ver.publishedAt)}` : `已发布 v${ver.version}`}
                          </small>
                        </div>
                        <div className="cd-version-actions">
                          <Button
                            type="button"
                            variant="outline"
                            disabled={busy || readOnly}
                            onClick={() => requestDesignExit(() => void client.forkVersion(ver.componentId, ver.version, `${ver.title}（基于 v${ver.version}）`).then(onForked).catch(e => setError(libraryError(e))))}
                          >
                            <Icon name="copy" size={14} />复制
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => void client.exportVersion(ver.componentId, ver.version).then(b => downloadComponentJson(b, ver.title)).catch(e => setError(libraryError(e)))}
                          >
                            <Icon name="download-minimalistic" size={14} />导出
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </div>

          {devMode && (
            <div
              id={debugPanelId}
              role="tabpanel"
              aria-labelledby={debugTabId}
              className="cd-tabpanel cd-tabpanel--doc"
              hidden={tab !== 'debug'}
            >
              <div className="cd-settings-flow">
                <details className="cd-disclosure" open>
                  <summary>助教权限试跑（Agent Dry-Run）</summary>
                  <div className="cd-trace-grid">
                    <div className="cd-options-grid">
                      <SelectField
                        label="工作区操作权限"
                        value={dryRunWorkspaceOps}
                        options={[
                          { value: 'allowed', label: '允许（allowed）' },
                          { value: 'disabled', label: '禁止（disabled）' },
                        ]}
                        onChange={v => setDryRunWorkspaceOps(v as 'allowed' | 'disabled')}
                      />
                      <SelectField
                        label="解答尺度"
                        value={dryRunAnswerLevel}
                        options={[
                          { value: 'socratic', label: '苏格拉底追问（socratic）' },
                          { value: 'concept', label: '概念提示（concept）' },
                          { value: 'steps', label: '步骤指引（steps）' },
                          { value: 'example', label: '相似示例（example）' },
                          { value: 'full', label: '完整讲解（full）' },
                        ]}
                        onChange={v => setDryRunAnswerLevel(v as typeof dryRunAnswerLevel)}
                      />
                    </div>

                    <div className="cd-checks-inline">
                      <label className="cd-check-label">
                        <input
                          type="checkbox"
                          checked={dryRunHidePrediction}
                          onChange={e => setDryRunHidePrediction(e.target.checked)}
                        />
                        <span>预测提交前隐藏结果</span>
                      </label>
                      <label className="cd-check-label">
                        <input
                          type="checkbox"
                          checked={dryRunPredictionSubmitted}
                          onChange={e => setDryRunPredictionSubmitted(e.target.checked)}
                        />
                        <span>模拟学生已提交预测</span>
                      </label>
                    </div>

                    <div className="cd-field">
                      <label htmlFor="cd-dryrun-state">模拟学生状态 JSON</label>
                      <textarea
                        id="cd-dryrun-state"
                        className="cd-code"
                        rows={4}
                        value={dryRunStateJson}
                        onChange={e => setDryRunStateJson(e.target.value)}
                      />
                    </div>

                    <details className="cd-disclosure">
                      <summary>运行观察与操作试调（可选）</summary>
                      <div className="cd-options-stack">
                        <div className="cd-field">
                          <label htmlFor="cd-dryrun-obs">模拟运行观察 JSON</label>
                          <textarea
                            id="cd-dryrun-obs"
                            className="cd-code"
                            rows={3}
                            value={dryRunObsJson}
                            onChange={e => setDryRunObsJson(e.target.value)}
                          />
                        </div>
                        <div className="cd-options-grid">
                          <div className="cd-field">
                            <label htmlFor="cd-dryrun-op">试调操作 ID</label>
                            <input
                              id="cd-dryrun-op"
                              value={dryRunOpId}
                              onChange={e => setDryRunOpId(e.target.value)}
                              placeholder="如 verify-case"
                            />
                          </div>
                          <div className="cd-field">
                            <label htmlFor="cd-dryrun-params">试调参数 JSON</label>
                            <textarea
                              id="cd-dryrun-params"
                              className="cd-code"
                              rows={2}
                              value={dryRunOpParamsJson}
                              onChange={e => setDryRunOpParamsJson(e.target.value)}
                            />
                          </div>
                        </div>
                      </div>
                    </details>

                    <div>
                      <Button type="button" busy={busyAction === 'dryrun'} disabled={busy || !bundleState} onClick={() => void runDryRun()}>
                        运行试跑
                      </Button>
                    </div>

                    {dryRunTrace && (
                      <div className="cd-trace-section" aria-live="polite">
                        <div className="cd-trace-badges">
                          <span className={`cd-badge ${dryRunTrace.effectivePolicy.workspaceOpsAllowed ? 'cd-badge--ready' : 'cd-badge--danger'}`}>
                            工作区操作：{dryRunTrace.effectivePolicy.workspaceOpsAllowed ? '允许' : '禁止'}
                          </span>
                          <span className={`cd-badge ${dryRunTrace.effectivePolicy.predictionHidden ? 'cd-badge--danger' : 'cd-badge--ready'}`}>
                            预测门控：{dryRunTrace.effectivePolicy.predictionHidden ? '隐藏中' : (dryRunTrace.effectivePolicy.predictionGateActive ? '已放行' : '未启用')}
                          </span>
                          <span className="cd-badge cd-badge--mono">解答尺度：{dryRunTrace.effectivePolicy.answerLevel}</span>
                        </div>

                        <div>
                          <strong className="cd-inspector-label">状态视图投影 ({dryRunTrace.projectedStateViews.length})</strong>
                          <pre className="cd-pre">{JSON.stringify(dryRunTrace.projectedStateViews, null, 2)}</pre>
                        </div>
                        <div className="cd-inspector">
                          <div>
                            <strong className="cd-inspector-label">观察视图投影 ({dryRunTrace.projectedObservations.length})</strong>
                            <pre className="cd-pre">{JSON.stringify(dryRunTrace.projectedObservations, null, 2)}</pre>
                          </div>
                          <div>
                            <strong className="cd-inspector-label">工具暴露（暴露 {dryRunTrace.exposedTools.length} / 屏蔽 {dryRunTrace.hiddenTools.length}）</strong>
                            <pre className="cd-pre">{JSON.stringify({ exposedTools: dryRunTrace.exposedTools, hiddenTools: dryRunTrace.hiddenTools }, null, 2)}</pre>
                          </div>
                        </div>
                        {(dryRunTrace.guidance || dryRunTrace.simulatedInvocation) && (
                          <pre className="cd-pre">
                            {JSON.stringify({ guidance: dryRunTrace.guidance, simulatedInvocation: dryRunTrace.simulatedInvocation }, null, 2)}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                </details>

                <ComponentPreparationDiagnostics
                  client={client}
                  componentId={detail.item.componentId}
                  version={detail.item.latestVersion}
                />

                <details className="cd-disclosure">
                  <summary>契约与清单 JSON</summary>
                  <div className="cd-options-stack">
                    {bundleState?.manifest.formatVersion === 4 && (
                      <>
                        <div className="cd-field">
                          <label htmlFor="cd-refs-json">semanticReferences (JSON)</label>
                          <textarea
                            id="cd-refs-json"
                            className="cd-code"
                            rows={4}
                            value={semanticRefsJson}
                            disabled={busy || !detail.draft || readOnly}
                            onChange={e => { setSemanticRefsJson(e.target.value); markEdited(); setDevJsonDirty(true) }}
                          />
                        </div>
                        <div className="cd-field">
                          <label htmlFor="cd-iface-json">agentInterface (JSON)</label>
                          <textarea
                            id="cd-iface-json"
                            className="cd-code"
                            rows={6}
                            value={agentIfaceJson}
                            disabled={busy || !detail.draft || readOnly}
                            onChange={e => { setAgentIfaceJson(e.target.value); markEdited(); setDevJsonDirty(true) }}
                          />
                        </div>
                      </>
                    )}
                    {!authoredSource && (
                      <div className="cd-field">
                        <label htmlFor="cd-manifest-json">Manifest JSON</label>
                        <textarea
                          id="cd-manifest-json"
                          className="cd-code"
                          rows={7}
                          value={manifestJson}
                          disabled={busy || !detail.draft || readOnly}
                          onChange={e => { setManifestJson(e.target.value); markEdited(); setDevJsonDirty(true) }}
                        />
                      </div>
                    )}
                  </div>
                </details>

                <details className="cd-disclosure">
                  <summary>源码与资源清单</summary>
                  <div className="cd-options-stack">
                    {authoredSource && (
                      <>
                        <div className="cd-field">
                          <label htmlFor="cd-src-markup">HTML (authoredSource.markup)</label>
                          <textarea
                            id="cd-src-markup"
                            className="cd-code"
                            rows={5}
                            value={authoredSource.markup}
                            disabled={busy || !detail.draft || readOnly}
                            onChange={e => { setAuthoredSource({ ...authoredSource, markup: e.target.value }); markEdited() }}
                          />
                        </div>
                        <div className="cd-field">
                          <label htmlFor="cd-src-css">CSS (authoredSource.css)</label>
                          <textarea
                            id="cd-src-css"
                            className="cd-code"
                            rows={4}
                            value={authoredSource.css}
                            disabled={busy || !detail.draft || readOnly}
                            onChange={e => { setAuthoredSource({ ...authoredSource, css: e.target.value }); markEdited() }}
                          />
                        </div>
                        <div className="cd-field">
                          <label htmlFor="cd-src-script">JS (authoredSource.script)</label>
                          <textarea
                            id="cd-src-script"
                            className="cd-code"
                            rows={5}
                            value={authoredSource.script}
                            disabled={busy || !detail.draft || readOnly}
                            onChange={e => { setAuthoredSource({ ...authoredSource, script: e.target.value }); markEdited() }}
                          />
                        </div>
                        <div className="cd-field">
                          <label htmlFor="cd-src-work">Work Schema & Initial State JSON</label>
                          <textarea
                            id="cd-src-work"
                            className="cd-code"
                            rows={4}
                            value={workJson}
                            disabled={busy || !detail.draft || readOnly}
                            onChange={e => { setWorkJson(e.target.value); markEdited(); setDevJsonDirty(true) }}
                          />
                        </div>
                        <div>
                          <Button type="button" variant="outline" busy={busyAction === 'validate'} disabled={busy || !detail.draft || readOnly} onClick={() => void runValidate()}>
                            重新编译并检查
                          </Button>
                        </div>
                      </>
                    )}

                    <ul className="cd-version-list">
                      {resourceRows.map(res => (
                        <li key={`${res.kind}:${res.resourceId}`} className="cd-version-item">
                          <span>{res.kind} · <code>{res.resourceId.slice(0, 8)}</code></span>
                          <code>{res.sha256.slice(0, 12)}… · {res.byteLength} B</code>
                        </li>
                      ))}
                    </ul>
                  </div>
                </details>
              </div>
            </div>
          )}
        </section>

        <ProductSidePanel
          side="right"
          mode={agentMode}
          open={agentOpen}
          pinned={agentPinned}
          id="cd-agent-panel"
          label="AI 共创"
          className="cd-agent-panel"
          composerHost
          resizable
          onPin={toggleAgentPin}
          onPeek={openAgentPeek}
          onPeekClose={scheduleAgentPeekClose}
          onPeekCancel={cancelAgentPeekClose}
          onPeekDismiss={() => setAgentPeeking(false)}
          onEscape={() => agentToggleRef.current?.focus()}
        >
          <div className="cd-agent-context">
            <span className={`cd-badge ${detail.draft ? 'cd-badge--draft' : 'cd-badge--ready'}`}>
              {detail.draft ? (dirty ? '未保存草稿' : '草稿共创') : `v${detail.item.latestVersion}`}
            </span>
            <strong title={detail.draft?.title ?? detail.item.title}>{detail.draft?.title ?? detail.item.title}</strong>
          </div>
          <div className="cd-agent-box">
            <TeacherComponentHomeAgent
              subject={client.subject}
              selection={selection}
              readOnly={readOnly}
              componentDesign={activeBundle ? {
                sessionKey: detail.item.componentId, workspace: { mode: 'edit', componentId: detail.item.componentId,
                  title: detail.draft?.title ?? detail.item.title, version: activeBundle.manifest.version,
                  entrySha256: activeBundle.manifest.entry.sha256 },
                onTry: tryCandidate,
              } : { sessionKey: detail.item.componentId, workspace: { mode: 'new' } }}
              onSettings={onOpenModelSettings}
              onOpenComponentDesigner={onOpenComponentDesigner && (id => requestDesignExit(() => onOpenComponentDesigner(id)))}
              onOpenSource={onOpenTeacherSource}
              scrollMemory={agentScroll}
            />
          </div>
        </ProductSidePanel>
      </div>

      <UnsavedDesignDialog open={!!exitAction} title={title} busy={busy} error={error}
        onSave={() => { void handleSaveDraft().then(saved => { if (saved) { setExitAction(null); exitAction?.() } }) }}
        onDiscard={() => { setExitAction(null); exitAction?.() }} onClose={() => setExitAction(null)} />
      <ConfirmationDialog
        open={publishConfirmOpen}
        title="发布新版本？"
        description={<>将发布为 <strong>v{(detail.item.latestVersion ?? 0) + 1}</strong>，已引用旧版本的任务不受影响。</>}
        confirmLabel="确认发布"
        busy={busy}
        onClose={() => setPublishConfirmOpen(false)}
        onConfirm={() => void handlePublish()}
      />
      {detail.item.latestVersion !== null && (
        <ComponentSyncDialog
          open={syncOpen}
          client={client}
          componentId={detail.item.componentId}
          componentTitle={detail.item.title}
          latestVersion={detail.item.latestVersion}
          onOpenChange={setSyncOpen}
          onReviewTaskUpdate={onReviewTaskUpdate}
        />
      )}
    </div>
  )
}
