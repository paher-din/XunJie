import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  componentAgentInterfaceSchema,
  componentAnyManifestSchema,
  componentImportSchema,
  componentSemanticReferenceSchema,
  manifestResources,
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
import { ComponentSyncDialog } from './ComponentSyncDialog'
import { TeacherCourseAgent } from './TeacherCourseAgent'
import {
  TeacherComponentLibraryClient,
  applyApprovedDependenciesToV4Bundle,
  buildAuthoredV4Bundle,
  downloadComponentJson,
  libraryError,
  sha256Hex,
} from './teacher-component-library'
import './component-designer.css'

type DesignerTab = 'preview' | 'settings' | 'debug'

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
  courses,
  selection,
  onOpenModelSettings,
  readOnly = false,
  returnToTask,
  onBack,
  onReturnToTask,
  onUpdated,
  onForked,
}: {
  client: TeacherComponentLibraryClient
  detail: TeacherComponentDetail
  courses: TeacherCourse[]
  selection: ModelSelectionController
  onOpenModelSettings: () => void
  readOnly?: boolean
  returnToTask?: { courseId: string; taskId?: string; draftId?: string; label?: string } | null
  onBack: () => void
  onReturnToTask?: () => void
  onUpdated: (detail: TeacherComponentDetail) => void
  onForked: (detail: TeacherComponentDetail) => void
}) {
  const activeBundle = detail.draft?.bundle ?? detail.latestBundle
  const tabsId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [devMode, setDevMode] = useState(false)
  const [devJsonDirty, setDevJsonDirty] = useState(false)
  const [tab, setTab] = useState<DesignerTab>('preview')
  const [narrowPreview, setNarrowPreview] = useState(false)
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
  const [selectedCourseId, setSelectedCourseId] = useState(() => returnToTask?.courseId ?? courses[0]?.courseId ?? '')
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

  const [report, setReport] = useState<ComponentValidationReport | null>(() => detail.draft?.validation ?? null)
  const [busy, setBusy] = useState(false)
  const [publishConfirmOpen, setPublishConfirmOpen] = useState(false)
  const [syncOpen, setSyncOpen] = useState(false)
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
    setReport(detail.draft?.validation ?? null)
    setError('')
  }, [detail])

  useEffect(() => {
    if (!bundleState) return
    let active = true
    const encoded = new TextEncoder().encode(JSON.stringify(bundleState.manifest))
    void sha256Hex(encoded).then(hex => { if (active) setBundleDigest(hex) })
    return () => { active = false }
  }, [bundleState])

  useEffect(() => {
    if (!selectedCourseId && courses[0]?.courseId) {
      setSelectedCourseId(courses[0].courseId)
    }
  }, [courses, selectedCourseId])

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
    goal: summary || title,
    question: summary || title,
    references: [],
    status: 'open',
    createdAt: detail.item.createdAt,
  }), [detail.item.componentId, detail.item.createdAt, client.subject.identity, summary, title])

  const syntheticBinding = useMemo<ComponentBinding | null>(() => {
    if (!bundleState || !bundleDigest) return null
    return {
      key: 'preview',
      definition: {
        manifest: bundleState.manifest,
        digest: bundleDigest,
      },
      configuration: {
        title: title.trim() || bundleState.manifest.title,
        placement: 'step',
      },
      materialIds: [],
    }
  }, [bundleState, bundleDigest, title])

  const rebuildWorkingBundle = async (): Promise<ComponentImport | null> => {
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

    if (authoredSource) {
      let nextSource = authoredSource
      if (devMode && devJsonDirty) {
        const parsedWork = JSON.parse(workJson) as { shape: unknown; initial: unknown }
        nextSource = {
          ...authoredSource,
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
    setBusy(true)
    try {
      const next = await rebuildWorkingBundle()
      if (!next) return
      setBundleState(next)
      syncJsonFieldsFromBundle(next)
      const checked = await client.validate(next, authoredSource)
      setReport(checked)
      if (checked.valid) toast.success('检查已通过。')
      else toast.error(`发现 ${checked.errors.length} 项待修正问题，请在「设置」中查看。`)
    } catch (err) {
      setError(libraryError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveDraft = async () => {
    if (!detail.draft) return
    setError('')
    setBusy(true)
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
        ...(authoredSource ? { authoredSource } : {}),
        bundle: next,
      })
      onUpdated(updated)
      toast.success('草稿已保存。')
    } catch (err) {
      setError(libraryError(err))
    } finally {
      setBusy(false)
    }
  }

  const handlePublish = async () => {
    if (!detail.draft) return
    setError('')
    setBusy(true)
    try {
      const next = await rebuildWorkingBundle()
      if (!next) return
      const saved = await client.saveDraft({
        componentId: detail.item.componentId,
        draftId: detail.draft.draftId,
        title: title.trim() || detail.item.title,
        summary,
        tags: parsedTags,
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
        const checked = await client.validate(next, authoredSource)
        if (!checked.valid) {
          setReport(checked)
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
      setBusy(false)
    }
  }

  const handleFork = async (asNewComponent: boolean) => {
    if (!detail.item.latestVersion) return
    setError('')
    setBusy(true)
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
      setBusy(false)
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
    setBusy(true)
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
      setBusy(false)
    }
  }

  const handleArchiveToggle = async () => {
    setError('')
    setBusy(true)
    try {
      const next = await client.archive(detail.item.componentId, detail.item.status !== 'archived')
      onUpdated(next)
      toast.success(next.item.status === 'archived' ? '已归档组件。' : '已恢复组件。')
    } catch (err) {
      setError(libraryError(err))
    } finally {
      setBusy(false)
    }
  }

  const resourceRows = useMemo(
    () => (bundleState ? [{ kind: 'entry', resourceId: bundleState.manifest.entry.resourceId, sha256: bundleState.manifest.entry.sha256, byteLength: bundleState.manifest.entry.byteLength }, ...manifestResources(bundleState.manifest)] : []),
    [bundleState],
  )

  const canPublish = Boolean(detail.draft && (report ? report.valid : detail.item.validationValid) && !readOnly)

  const overflowItems = [
    ...(detail.draft && bundleState ? [{ label: '检查组件', onSelect: () => void runValidate() }] : []),
    ...(detail.draft && detail.item.latestVersion !== null && !readOnly
      ? [{ label: '同步到任务', onSelect: () => setSyncOpen(true) }]
      : []),
    ...(detail.item.latestVersion !== null && !readOnly
      ? [{ label: '复制为新组件', onSelect: () => void handleFork(true) }]
      : []),
    ...(bundleState ? [{ label: '导出组件包', onSelect: () => downloadComponentJson(bundleState, title) }] : []),
    ...(!readOnly
      ? [{ label: detail.item.status === 'archived' ? '恢复组件' : '归档组件', onSelect: () => void handleArchiveToggle() }]
      : []),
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

  return (
    <div className="cd-designer">
      <SectionTabs
        as="header"
        className="cd-topbar"
        ariaLabel="组件工作台视图"
        activeId={tab}
        onActivate={async next => {
          if ((next !== 'preview' && next !== 'debug') || !detail.draft || (!authoredSource && bundleState?.manifest.formatVersion !== 4)) {
            setTab(next as DesignerTab)
            return
          }
          if (!busy) {
            setBusy(true)
            try {
              const rebuilt = await rebuildWorkingBundle()
              if (rebuilt) setBundleState(rebuilt)
              setTab(next as DesignerTab)
            } catch (reason) {
              setError(libraryError(reason))
            } finally {
              setBusy(false)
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
              onClick={onBack}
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
                disabled={!detail.draft || readOnly}
                onChange={e => setTitle(e.target.value)}
              />
            </span>
            {detail.item.status === 'archived' ? (
              <span className="cd-badge cd-badge--muted">已归档</span>
            ) : detail.draft ? (
              <span className="cd-badge cd-badge--draft">草稿</span>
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
                <Button type="button" variant="outline" disabled={busy || readOnly} onClick={() => void handleSaveDraft()}>
                  保存
                </Button>
                <Button type="button" disabled={busy || !canPublish} onClick={() => setPublishConfirmOpen(true)}>
                  发布
                </Button>
              </>
            ) : detail.item.latestVersion !== null && (
              <>
                <Button type="button" variant="outline" disabled={busy || readOnly} onClick={() => setSyncOpen(true)}>
                  同步到任务
                </Button>
                <Button type="button" disabled={busy || readOnly} onClick={() => void handleFork(false)}>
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

      <div className="cd-body" data-agent-open={agentOpen ? 'true' : undefined}>
        <section className="cd-work" aria-label="组件工作台">
          <div
            id={previewPanelId}
            role="tabpanel"
            aria-labelledby={previewTabId}
            className="cd-tabpanel cd-tabpanel--preview"
            hidden={tab !== 'preview'}
          >
            {showSampleMaterial && (
              <div className="cd-sample-strip">
                <div className="cd-field">
                  <label htmlFor="cd-sample-material">预览用课堂材料</label>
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
                <div className="cd-seg" role="group" aria-label="预览宽度">
                  <button
                    type="button"
                    className={`cd-seg-btn${!narrowPreview ? ' is-active' : ''}`}
                    aria-pressed={!narrowPreview}
                    onClick={() => setNarrowPreview(false)}
                  >
                    桌面
                  </button>
                  <button
                    type="button"
                    className={`cd-seg-btn${narrowPreview ? ' is-active' : ''}`}
                    aria-pressed={narrowPreview}
                    onClick={() => setNarrowPreview(true)}
                  >
                    窄屏
                  </button>
                </div>
                <div className="cd-preview-bar-right">
                  <button
                    type="button"
                    className={`cd-quiet-btn${showSampleMaterial ? ' is-active' : ''}`}
                    aria-expanded={showSampleMaterial}
                    onClick={() => setShowSampleMaterial(v => !v)}
                  >
                    示例材料
                  </button>
                  <button type="button" className="cd-quiet-btn" onClick={resetPreview}>
                    重置
                  </button>
                </div>
              </div>

              <div className={`cd-preview-frame${narrowPreview ? ' cd-preview-frame--narrow' : ''}`}>
                {syntheticBinding && bundleState ? (
                  <ComponentView
                    key={`${detail.item.componentId}:${previewResetKey}`}
                    activity={syntheticActivity}
                    binding={syntheticBinding}
                    spaceKey={client.subject.spaceKey}
                    namespace={client.subject.namespace}
                    authorized={true}
                    localBundle={bundleState}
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

          <div
            id={settingsPanelId}
            role="tabpanel"
            aria-labelledby={settingsTabId}
            className="cd-tabpanel cd-tabpanel--doc"
            hidden={tab !== 'settings'}
          >
            <div className="cd-settings-flow">
              <section className="cd-section">
                <h3>基本信息</h3>
                <div className="cd-field">
                  <label htmlFor="cd-summary-input">组件简介</label>
                  <textarea
                    id="cd-summary-input"
                    rows={2}
                    value={summary}
                    disabled={!detail.draft || readOnly}
                    onChange={e => setSummary(e.target.value)}
                    placeholder="填写适用课堂场景与学生操作说明"
                  />
                </div>
                <div className="cd-field">
                  <label htmlFor="cd-tags-input">标签（逗号分隔）</label>
                  <input
                    id="cd-tags-input"
                    value={tagsText}
                    disabled={!detail.draft || readOnly}
                    onChange={e => setTagsText(e.target.value)}
                    placeholder="例如：论证, 阅读, 实验"
                  />
                </div>
              </section>

              <section className="cd-section">
                <h3>发布检查</h3>
                <div className="cd-check-row">
                  <span className={`cd-badge ${checkValid ? 'cd-badge--ready' : 'cd-badge--danger'}`}>
                    {report
                      ? (report.valid ? '已通过发布检查' : `发现 ${report.errors.length} 项待修正`)
                      : (detail.item.validationValid ? '可发布' : '存在待修正项')}
                  </span>
                  <Button type="button" variant="outline" disabled={busy || !bundleState} onClick={() => void runValidate()}>
                    重新检查
                  </Button>
                </div>

                {report && report.errors.length > 0 && (
                  <ul className="cd-diag-list">
                    {report.errors.map((item, idx) => (
                      <li key={`err-${idx}`} className="cd-diag cd-diag--error">
                        <strong>{devMode ? `[${item.code}] ` : ''}{item.message}</strong>
                        <small>建议：{item.fixHint}</small>
                      </li>
                    ))}
                  </ul>
                )}

                {report && report.warnings.length > 0 && (
                  <details className="cd-disclosure">
                    <summary>改进建议 ({report.warnings.length})</summary>
                    <ul className="cd-diag-list">
                      {report.warnings.map((item, idx) => (
                        <li key={`warn-${idx}`} className="cd-diag cd-diag--warning">
                          <strong>{devMode ? `[${item.code}] ` : ''}{item.message}</strong>
                          <small>建议：{item.fixHint}</small>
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
                            <strong>{dep.dependencyId === 'mark-js' ? '原文高亮（mark.js）' : dep.package}</strong>
                            <small className="cd-inline-muted">
                              {dep.description}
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
                  <h3>助教提示</h3>
                  <div className="cd-field">
                    <label htmlFor="cd-guidance-summary">组件用途</label>
                    <input
                      id="cd-guidance-summary"
                      value={guidanceSummary}
                      disabled={!detail.draft || readOnly}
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
                      disabled={!detail.draft || readOnly}
                      onChange={e => setNonClaimsText(e.target.value)}
                      placeholder="助教不应替学生做的事，每行一条"
                    />
                  </div>
                </section>
              )}

              {detail.item.versions.length > 0 && (
                <section className="cd-section">
                  <h3>历史版本</h3>
                  <ul className="cd-version-list">
                    {detail.item.versions.map(ver => (
                      <li key={ver.version} className="cd-version-item">
                        <strong>v{ver.version} · {ver.title}</strong>
                        <div className="cd-version-actions">
                          <Button
                            type="button"
                            variant="outline"
                            disabled={busy || readOnly}
                            onClick={() => void client.forkVersion(ver.componentId, ver.version, `${ver.title}（基于 v${ver.version}）`).then(onForked).catch(e => setError(libraryError(e)))}
                          >
                            复制
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => void client.exportVersion(ver.componentId, ver.version).then(b => downloadComponentJson(b, ver.title)).catch(e => setError(libraryError(e)))}
                          >
                            导出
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
                      <Button type="button" disabled={busy || !bundleState} onClick={() => void runDryRun()}>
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
                            disabled={!detail.draft || readOnly}
                            onChange={e => { setSemanticRefsJson(e.target.value); setDevJsonDirty(true) }}
                          />
                        </div>
                        <div className="cd-field">
                          <label htmlFor="cd-iface-json">agentInterface (JSON)</label>
                          <textarea
                            id="cd-iface-json"
                            className="cd-code"
                            rows={6}
                            value={agentIfaceJson}
                            disabled={!detail.draft || readOnly}
                            onChange={e => { setAgentIfaceJson(e.target.value); setDevJsonDirty(true) }}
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
                          disabled={!detail.draft || readOnly}
                          onChange={e => { setManifestJson(e.target.value); setDevJsonDirty(true) }}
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
                            disabled={!detail.draft || readOnly}
                            onChange={e => setAuthoredSource({ ...authoredSource, markup: e.target.value })}
                          />
                        </div>
                        <div className="cd-field">
                          <label htmlFor="cd-src-css">CSS (authoredSource.css)</label>
                          <textarea
                            id="cd-src-css"
                            className="cd-code"
                            rows={4}
                            value={authoredSource.css}
                            disabled={!detail.draft || readOnly}
                            onChange={e => setAuthoredSource({ ...authoredSource, css: e.target.value })}
                          />
                        </div>
                        <div className="cd-field">
                          <label htmlFor="cd-src-script">JS (authoredSource.script)</label>
                          <textarea
                            id="cd-src-script"
                            className="cd-code"
                            rows={5}
                            value={authoredSource.script}
                            disabled={!detail.draft || readOnly}
                            onChange={e => setAuthoredSource({ ...authoredSource, script: e.target.value })}
                          />
                        </div>
                        <div className="cd-field">
                          <label htmlFor="cd-src-work">Work Schema & Initial State JSON</label>
                          <textarea
                            id="cd-src-work"
                            className="cd-code"
                            rows={4}
                            value={workJson}
                            disabled={!detail.draft || readOnly}
                            onChange={e => { setWorkJson(e.target.value); setDevJsonDirty(true) }}
                          />
                        </div>
                        <div>
                          <Button type="button" variant="outline" disabled={busy || !detail.draft || readOnly} onClick={() => void runValidate()}>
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
          {courses.length > 1 && (
            <div className="cd-agent-course-bar">
              <SelectField
                label="关联课程"
                className="cd-course-select"
                value={selectedCourseId}
                options={courses.map(course => ({ value: course.courseId, label: course.name }))}
                onChange={setSelectedCourseId}
              />
            </div>
          )}
          {courses.length > 0 && selectedCourseId ? (
            <div className="cd-agent-box">
              <TeacherCourseAgent
                subject={client.subject}
                courseId={selectedCourseId}
                selection={selection}
                readOnly={readOnly}
                seed={null}
                onSeedApplied={() => {}}
                onSettings={onOpenModelSettings}
                scrollMemory={agentScroll}
              />
            </div>
          ) : (
            <p className="cd-muted-note cd-agent-empty">当前暂无关联课程，可直接在左侧预览和调整组件。</p>
          )}
        </ProductSidePanel>
      </div>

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
        />
      )}
    </div>
  )
}
