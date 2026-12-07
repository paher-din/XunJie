import { useEffect, useMemo, useRef, useState } from 'react'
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
import { ComponentView } from '../component-host/ComponentView'
import type { ConversationScrollPosition } from '../product/conversation-scroll'
import type { ModelSelectionController } from '../product/ModelSelection'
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

type DesignerTab = 'preview' | 'contracts' | 'agent-dryrun' | 'source'
type DesignerMode = 'teacher' | 'developer'

const CO_CREATION_STAGES = ['盘点存量', '确认目标', '细化交互', '实测修正', '契约检验', '发布复用'] as const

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
  const [mode, setMode] = useState<DesignerMode>('teacher')
  const [tab, setTab] = useState<DesignerTab>('preview')
  const [narrowPreview, setNarrowPreview] = useState(false)
  const [selectedCourseId, setSelectedCourseId] = useState(() => returnToTask?.courseId ?? courses[0]?.courseId ?? '')
  const agentScroll = useRef<ConversationScrollPosition | null>(null)

  const [title, setTitle] = useState(detail.draft?.title ?? detail.item.title)
  const [summary, setSummary] = useState(detail.draft?.summary ?? detail.item.summary)
  const [tagsText, setTagsText] = useState((detail.draft?.tags ?? detail.item.tags).join(', '))

  const [bundleState, setBundleState] = useState<ComponentImport | null>(activeBundle)
  const [bundleDigest, setBundleDigest] = useState('')
  const [authoredSource, setAuthoredSource] = useState<TeacherComponentAuthoredSource | undefined>(
    detail.draft?.authoredSource,
  )
  const [workJson, setWorkJson] = useState(() =>
    JSON.stringify(detail.draft?.authoredSource?.work ?? { shape: activeBundle?.manifest.stateShape ?? { type: 'object', properties: {} }, initial: activeBundle?.manifest.initialState ?? {} }, null, 2),
  )

  const initialV4 = activeBundle?.manifest.formatVersion === 4 ? activeBundle.manifest : undefined
  const [semanticRefsJson, setSemanticRefsJson] = useState(() =>
    JSON.stringify(initialV4?.semanticReferences ?? [], null, 2),
  )
  const [agentIfaceJson, setAgentIfaceJson] = useState(() =>
    JSON.stringify(initialV4?.agentInterface ?? { version: 1, agentGuidance: { summary: summary || title, nonClaims: [] } }, null, 2),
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
    setAgentIfaceJson(JSON.stringify(v4?.agentInterface ?? { version: 1, agentGuidance: { summary: detail.item.summary || detail.item.title, nonClaims: [] } }, null, 2))
    setGuidanceSummary(v4?.agentInterface?.agentGuidance?.summary ?? '')
    setNonClaimsText((v4?.agentInterface?.agentGuidance?.nonClaims ?? []).join('\n'))
    setManifestJson(nextBundle ? JSON.stringify(nextBundle.manifest, null, 2) : '')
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
      if (mode === 'developer') {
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

    if (authoredSource) {
      let nextSource = authoredSource
      if (mode === 'developer') {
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
        approvedDependencies: approvedDeps.filter(dep => selectedDepIds.has(dep.dependencyId)),
      })
    }

    if (mode === 'developer' && manifestJson.trim()) {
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
      return {
        ...bundleState,
        requestId: crypto.randomUUID(),
        manifest: updatedManifest,
      }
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
      const chosenDeps = approvedDeps.filter(dep => selectedDepIds.has(dep.dependencyId))
      return approvedDeps.length
        ? applyApprovedDependenciesToV4Bundle(rebuilt, chosenDeps, approvedDeps.map(dep => dep.dependencyId))
        : rebuilt
    }
    return {
      ...bundleState,
      manifest: { ...bundleState.manifest, title: title.trim() || bundleState.manifest.title },
    }
  }

  const runValidate = async () => {
    setError('')
    setBusy(true)
    try {
      const next = await rebuildWorkingBundle()
      if (!next) return
      setBundleState(next)
      setManifestJson(JSON.stringify(next.manifest, null, 2))
      const checked = await client.validate(next, authoredSource)
      setReport(checked)
      if (checked.valid) toast.success('组件契约和实屏检查已通过。')
      else toast.error(`发现 ${checked.errors.length} 项阻断错误，请按提示修正。`)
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
      toast.success('草稿与静态检验结果已保存。')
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
        setError('存在 L1 阻断错误，发布已拦截，请查看「契约与检验」页签。')
        setPublishConfirmOpen(false)
        setTab('contracts')
        return
      }
      const published = await client.publishVersion(saved.item.componentId, detail.draft.draftId).catch(async reason => {
        const checked = await client.validate(next, authoredSource)
        if (!checked.valid) {
          setReport(checked)
          setTab('contracts')
          setPublishConfirmOpen(false)
        }
        throw reason
      })
      onUpdated(published)
      setPublishConfirmOpen(false)
      toast.success(`已发布不可变版本 v${published.item.latestVersion}。`)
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
        toast.success('已派生出新组件草稿。')
      } else {
        onUpdated(result)
        toast.success('已基于最新正式版开启下一版本草稿。')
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
      toast.success(next.item.status === 'archived' ? '组件已归档。' : '组件已恢复可用。')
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

  return (
    <div className="cd-designer">
      <header className="cd-designer-bar">
        <div className="cd-designer-left">
          <Button type="button" variant="outline" onClick={onBack}>
            <Icon name="alt-arrow-left" size={16} />
            返回组件库
          </Button>
          {returnToTask && onReturnToTask && (
            <Button type="button" variant="outline" onClick={onReturnToTask}>
              返回任务设计{returnToTask.label ? ` · ${returnToTask.label}` : ''}
            </Button>
          )}
          <input
            className="cd-title-input"
            aria-label="组件名称"
            value={title}
            disabled={!detail.draft || readOnly}
            onChange={e => setTitle(e.target.value)}
          />
          <span className="cd-pill cd-pill--level">{detail.item.capabilityLevel}</span>
          <span className="cd-pill">formatVersion {bundleState?.manifest.formatVersion ?? detail.item.formatVersion}</span>
          {detail.item.latestVersion !== null && <span className="cd-pill cd-pill--ready">v{detail.item.latestVersion}</span>}
          {detail.draft && <span className="cd-pill cd-pill--draft">编辑草稿中</span>}
        </div>

        <div className="cd-designer-right">
          <div className="cd-mode-switch" role="group" aria-label="设计器视图模式">
            <button
              type="button"
              className={`cd-mode-btn${mode === 'teacher' ? ' is-active' : ''}`}
              aria-pressed={mode === 'teacher'}
              onClick={() => setMode('teacher')}
            >
              教学模式
            </button>
            <button
              type="button"
              className={`cd-mode-btn${mode === 'developer' ? ' is-active' : ''}`}
              aria-pressed={mode === 'developer'}
              onClick={() => setMode('developer')}
            >
              开发者模式
            </button>
          </div>
          <Button type="button" variant="outline" disabled={busy || !bundleState} onClick={() => void runValidate()}>
            检验契约
          </Button>
          {detail.draft && (
            <Button type="button" variant="outline" disabled={busy || readOnly} onClick={() => void handleSaveDraft()}>
              保存草稿
            </Button>
          )}
          {detail.draft && (
            <Button type="button" disabled={busy || !canPublish} onClick={() => setPublishConfirmOpen(true)}>
              发布新版本
            </Button>
          )}
          {detail.item.latestVersion !== null && (
            <Button type="button" variant="outline" disabled={busy || readOnly} onClick={() => setSyncOpen(true)}>
              同步到任务草稿
            </Button>
          )}
          {bundleState && (
            <Button type="button" variant="outline" onClick={() => downloadComponentJson(bundleState, title)}>
              导出 JSON
            </Button>
          )}
          <Button type="button" variant="outline" disabled={busy || readOnly} onClick={() => void handleArchiveToggle()}>
            {detail.item.status === 'archived' ? '恢复' : '归档'}
          </Button>
        </div>
      </header>

      <div className="cd-meta-bar">
        <div className="cd-field">
          <label htmlFor="cd-summary-input">教学简介与适用场景</label>
          <input
            id="cd-summary-input"
            value={summary}
            disabled={!detail.draft || readOnly}
            onChange={e => setSummary(e.target.value)}
            placeholder="填写学生操作、适用学科与教学目标"
          />
        </div>
        <div className="cd-field">
          <label htmlFor="cd-tags-input">分类标签（逗号分隔）</label>
          <input
            id="cd-tags-input"
            value={tagsText}
            disabled={!detail.draft || readOnly}
            onChange={e => setTagsText(e.target.value)}
            placeholder="例如：论证, 阅读, 实验"
          />
        </div>
      </div>

      {!detail.draft && detail.item.latestVersion !== null && (
        <div className="cd-banner" role="status">
          <span>当前查看已发布的不可变版本 v{detail.item.latestVersion}。如需修改，请基于此版本开启下一版本草稿或派生为独立新组件。</span>
          <div className="cd-card-actions" style={{ borderTop: 0, paddingTop: 0 }}>
            <Button type="button" variant="outline" disabled={busy || readOnly} onClick={() => void handleFork(false)}>
              新建 v{detail.item.latestVersion + 1} 草稿
            </Button>
            <Button type="button" variant="outline" disabled={busy || readOnly} onClick={() => void handleFork(true)}>
              派生新组件
            </Button>
          </div>
        </div>
      )}

      {error && <div className="cd-banner cd-banner--danger" role="alert">{error}</div>}

      <div className="cd-split">
        <section className="cd-pane" aria-label="Agent 对话共创">
          <div className="cd-toolbar">
            <strong>Agent 共创助手</strong>
            <div className="cd-pills">
              {CO_CREATION_STAGES.map(stage => <span key={stage} className="cd-pill">{stage}</span>)}
            </div>
          </div>

          {courses.length > 0 ? (
            <>
              <SelectField
                label="关联对话课程上下文"
                value={selectedCourseId}
                options={courses.map(course => ({ value: course.courseId, label: course.name }))}
                onChange={setSelectedCourseId}
              />
              {selectedCourseId && (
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
              )}
            </>
          ) : (
            <p className="cd-card-summary">
              当前账号暂未分配关联课程，可使用右侧可视化预览、契约检验与开发者源码面板完成组件打磨与导入发布。
            </p>
          )}
        </section>

        <section className="cd-pane" aria-label="组件设计工作台">
          <SectionTabs
            ariaLabel="组件工作台视图"
            activeId={tab}
            onActivate={async next => {
              if ((next !== 'preview' && next !== 'agent-dryrun') || !authoredSource || !detail.draft) {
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
                  return
                } finally {
                  setBusy(false)
                }
              }
            }}
            items={[
              { id: 'preview', label: '实时预览' },
              {
                id: 'contracts',
                label: report && !report.valid ? `契约与检验 (${report.errors.length})` : '契约与检验',
              },
              { id: 'agent-dryrun', label: 'Agent 试跑与 Trace' },
              { id: 'source', label: mode === 'developer' ? '源码与资源' : '版本与资源' },
            ]}
          />

          {tab === 'preview' && (
            <>
              <div className="cd-preview-controls">
                <div className="cd-pills">
                  <Button
                    type="button"
                    variant={narrowPreview ? 'outline' : 'primary'}
                    onClick={() => setNarrowPreview(false)}
                  >
                    桌面宽屏
                  </Button>
                  <Button
                    type="button"
                    variant={narrowPreview ? 'primary' : 'outline'}
                    onClick={() => setNarrowPreview(true)}
                  >
                    窄屏 360px
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setLiveState(bundleState?.manifest.initialState ?? {})
                      setRefEvents([])
                      setPreviewResetKey(k => k + 1)
                    }}
                  >
                    重置试跑状态
                  </Button>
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
                  <p className="cd-card-summary">暂无可预览的组件包资源。</p>
                )}
              </div>

              <div className="cd-field">
                <label htmlFor="cd-sample-material">Dry-Run 模拟课堂材料（通过 window.courseWork.materials 注入）</label>
                <textarea
                  id="cd-sample-material"
                  rows={2}
                  value={sampleMaterialsText}
                  onChange={e => setSampleMaterialsText(e.target.value)}
                />
              </div>

              <div className="cd-inspector">
                <div>
                  <strong style={{ fontSize: 12 }}>实时 State 快照</strong>
                  <pre className="cd-pre">{JSON.stringify(liveState, null, 2)}</pre>
                </div>
                <div>
                  <strong style={{ fontSize: 12 }}>语义引用事件 ({refEvents.length})</strong>
                  <pre className="cd-pre">{refEvents.length ? JSON.stringify(refEvents, null, 2) : '尚未触发 reference.select'}</pre>
                </div>
              </div>
            </>
          )}

          {tab === 'contracts' && (
            <>
              <div className="cd-pills">
                <span className={`cd-pill ${report?.valid !== false ? 'cd-pill--ready' : 'cd-pill--invalid'}`}>
                  {report ? (report.valid ? (report.presentation ? 'L1 校验通过 · 实屏通过' : 'L1 校验通过') : `${report.errors.some(issue => issue.category === 'presentation') ? '实屏' : 'L1'} 错误 ${report.errors.length} 项`) : (detail.item.validationValid ? '校验通过' : '存在错误')}
                </span>
                {report && report.warnings.length > 0 && (
                  <span className="cd-pill cd-pill--draft">L2 建议 {report.warnings.length} 项</span>
                )}
                <Button type="button" variant="outline" disabled={busy || !bundleState} onClick={() => void runValidate()}>
                  重新检验
                </Button>
              </div>

              {report && (report.errors.length > 0 || report.warnings.length > 0) && (
                <ul className="cd-diag-list">
                  {report.errors.map((item, idx) => (
                    <li key={`err-${idx}`} className="cd-diag cd-diag--error">
                      <strong>[{item.code}] {item.message}</strong>
                      <small>{item.location.field ?? item.location.file ?? item.category} · 建议：{item.fixHint}</small>
                    </li>
                  ))}
                  {report.warnings.map((item, idx) => (
                    <li key={`warn-${idx}`} className="cd-diag cd-diag--warning">
                      <strong>[{item.code}] {item.message}</strong>
                      <small>{item.location.field ?? item.location.file ?? item.category} · 建议：{item.fixHint}</small>
                    </li>
                  ))}
                </ul>
              )}

              {mode === 'teacher' ? (
                <>
                  <div className="cd-field">
                    <label htmlFor="cd-guidance-summary">工作区 Agent 教学说明（agentInterface.agentGuidance.summary）</label>
                    <input
                      id="cd-guidance-summary"
                      value={guidanceSummary}
                      disabled={!detail.draft || readOnly}
                      onChange={e => setGuidanceSummary(e.target.value)}
                      placeholder="说明组件向学生工作区 Agent 提供的观察边界"
                    />
                  </div>
                  <div className="cd-field">
                    <label htmlFor="cd-guidance-nonclaims">教学非声明边界（每行一条 nonClaims）</label>
                    <textarea
                      id="cd-guidance-nonclaims"
                      rows={3}
                      value={nonClaimsText}
                      disabled={!detail.draft || readOnly}
                      onChange={e => setNonClaimsText(e.target.value)}
                      placeholder="例如：组件状态不代表教师最终评分判定。"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="cd-field">
                    <label htmlFor="cd-refs-json">semanticReferences（JSON 数组）</label>
                    <textarea
                      id="cd-refs-json"
                      className="cd-code"
                      rows={5}
                      value={semanticRefsJson}
                      disabled={!detail.draft || readOnly}
                      onChange={e => setSemanticRefsJson(e.target.value)}
                    />
                  </div>
                  <div className="cd-field">
                    <label htmlFor="cd-iface-json">agentInterface（JSON 对象，暴露操作须声明 prohibitsWorkMutation: true）</label>
                    <textarea
                      id="cd-iface-json"
                      className="cd-code"
                      rows={7}
                      value={agentIfaceJson}
                      disabled={!detail.draft || readOnly}
                      onChange={e => setAgentIfaceJson(e.target.value)}
                    />
                  </div>
                </>
              )}

              {approvedDeps.length > 0 && detail.draft && bundleState?.manifest.formatVersion === 4 && (
                <div className="cd-trace-section">
                  <strong style={{ fontSize: 13 }}>平台安全白名单依赖（C2 校验通过）</strong>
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
                            <strong>{dep.package} {dep.version}</strong>
                            <small className="cd-inline-muted">
                              能力 {dep.capability} · 全局对象 {dep.globalName} · {dep.license} · {dep.sha256.slice(0, 10)}…
                            </small>
                            <small className="cd-inline-muted">{dep.description}</small>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}

          {tab === 'agent-dryrun' && (
            <div className="cd-trace-grid">
              <div className="cd-meta-bar">
                <SelectField
                  label="课程帮助策略：工作区操作权限"
                  value={dryRunWorkspaceOps}
                  options={[
                    { value: 'allowed', label: '允许工作区操作（allowed）' },
                    { value: 'disabled', label: '禁止工作区操作（disabled）' },
                  ]}
                  onChange={v => setDryRunWorkspaceOps(v as 'allowed' | 'disabled')}
                />
                <SelectField
                  label="解答尺度（answers）"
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

              <div className="cd-pills">
                <label className="cd-check-label">
                  <input
                    type="checkbox"
                    checked={dryRunHidePrediction}
                    onChange={e => setDryRunHidePrediction(e.target.checked)}
                  />
                  <span>开启预测门控（hideResultsBeforePrediction）</span>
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
                <label htmlFor="cd-dryrun-state">模拟学生状态 JSON（用于验证 stateViews 投影与门控脱敏）</label>
                <textarea
                  id="cd-dryrun-state"
                  className="cd-code"
                  rows={4}
                  value={dryRunStateJson}
                  onChange={e => setDryRunStateJson(e.target.value)}
                />
              </div>

              <div className="cd-meta-bar">
                <div className="cd-field">
                  <label htmlFor="cd-dryrun-obs">模拟运行观察 JSON（observationViews 数组）</label>
                  <textarea
                    id="cd-dryrun-obs"
                    className="cd-code"
                    rows={3}
                    value={dryRunObsJson}
                    onChange={e => setDryRunObsJson(e.target.value)}
                  />
                </div>
                <div className="cd-field">
                  <label htmlFor="cd-dryrun-op">试调操作 ID（可选，检验封闭 JSON 参数校验）</label>
                  <input
                    id="cd-dryrun-op"
                    value={dryRunOpId}
                    onChange={e => setDryRunOpId(e.target.value)}
                    placeholder="如 verify-case"
                  />
                  <label htmlFor="cd-dryrun-params" style={{ marginTop: 6 }}>试调参数 JSON</label>
                  <textarea
                    id="cd-dryrun-params"
                    className="cd-code"
                    rows={2}
                    value={dryRunOpParamsJson}
                    onChange={e => setDryRunOpParamsJson(e.target.value)}
                  />
                </div>
              </div>

              <div className="cd-pills">
                <Button type="button" disabled={busy || !bundleState} onClick={() => void runDryRun()}>
                  运行 Agent 试跑
                </Button>
              </div>

              {dryRunTrace && (
                <div className="cd-trace-section" aria-live="polite">
                  <div className="cd-pills">
                    <span className={`cd-pill ${dryRunTrace.effectivePolicy.workspaceOpsAllowed ? 'cd-pill--ready' : 'cd-pill--invalid'}`}>
                      workspaceOps: {dryRunTrace.effectivePolicy.workspaceOpsAllowed ? '允许' : '禁止'}
                    </span>
                    <span className={`cd-pill ${dryRunTrace.effectivePolicy.predictionHidden ? 'cd-pill--invalid' : 'cd-pill--ready'}`}>
                      预测门控：{dryRunTrace.effectivePolicy.predictionHidden ? '隐藏中' : (dryRunTrace.effectivePolicy.predictionGateActive ? '已提交放行' : '未启用')}
                    </span>
                    <span className="cd-pill cd-pill--level">answers: {dryRunTrace.effectivePolicy.answerLevel}</span>
                  </div>

                  <div>
                    <strong style={{ fontSize: 12 }}>状态视图投影 ({dryRunTrace.projectedStateViews.length})</strong>
                    <pre className="cd-pre">{JSON.stringify(dryRunTrace.projectedStateViews, null, 2)}</pre>
                  </div>
                  <div className="cd-inspector">
                    <div>
                      <strong style={{ fontSize: 12 }}>观察视图投影 ({dryRunTrace.projectedObservations.length})</strong>
                      <pre className="cd-pre">{JSON.stringify(dryRunTrace.projectedObservations, null, 2)}</pre>
                    </div>
                    <div>
                      <strong style={{ fontSize: 12 }}>工具暴露结果（暴露 {dryRunTrace.exposedTools.length} / 屏蔽 {dryRunTrace.hiddenTools.length}）</strong>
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
          )}

          {tab === 'source' && (
            <>
              <strong style={{ fontSize: 13 }}>不可变版本历史 ({detail.item.versions.length})</strong>
              {detail.item.versions.length > 0 ? (
                <ul className="cd-version-list">
                  {detail.item.versions.map(ver => (
                    <li key={ver.version} className="cd-version-item">
                      <div>
                        <strong>v{ver.version} · {ver.title}</strong>
                        <div className="cd-card-meta">
                          {ver.capabilityLevel} · formatVersion {ver.formatVersion} · {ver.resourceCount} 个资源 ({ver.totalResourceBytes} B)
                        </div>
                      </div>
                      <div className="cd-pills">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={busy || readOnly}
                          onClick={() => void client.forkVersion(ver.componentId, ver.version, `${ver.title}（基于 v${ver.version}）`).then(onForked).catch(e => setError(libraryError(e)))}
                        >
                          基于此派生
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
              ) : (
                <p className="cd-card-summary">尚无已发布版本，请先验证通过后发布 v1。</p>
              )}

              <strong style={{ fontSize: 13 }}>内容寻址资源清单 ({resourceRows.length})</strong>
              <ul className="cd-version-list">
                {resourceRows.map(res => (
                  <li key={`${res.kind}:${res.resourceId}`} className="cd-version-item">
                    <span>{res.kind} · <code>{res.resourceId.slice(0, 8)}</code></span>
                    <code>{res.sha256.slice(0, 12)}… · {res.byteLength} B</code>
                  </li>
                ))}
              </ul>

              {mode === 'developer' && authoredSource && (
                <>
                  <div className="cd-field">
                    <label htmlFor="cd-src-markup">authoredSource.markup (HTML)</label>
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
                    <label htmlFor="cd-src-css">authoredSource.css</label>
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
                    <label htmlFor="cd-src-script">authoredSource.script (JS)</label>
                    <textarea
                      id="cd-src-script"
                      className="cd-code"
                      rows={6}
                      value={authoredSource.script}
                      disabled={!detail.draft || readOnly}
                      onChange={e => setAuthoredSource({ ...authoredSource, script: e.target.value })}
                    />
                  </div>
                  <div className="cd-field">
                    <label htmlFor="cd-src-work">authoredSource.work (shape & initial JSON)</label>
                    <textarea
                      id="cd-src-work"
                      className="cd-code"
                      rows={5}
                      value={workJson}
                      disabled={!detail.draft || readOnly}
                      onChange={e => setWorkJson(e.target.value)}
                    />
                  </div>
                  <Button type="button" disabled={busy || !detail.draft || readOnly} onClick={() => void runValidate()}>
                    重新编译并校验
                  </Button>
                </>
              )}

              {mode === 'developer' && !authoredSource && (
                <div className="cd-field">
                  <label htmlFor="cd-manifest-json">Manifest JSON（C1–C4 导入组件）</label>
                  <textarea
                    id="cd-manifest-json"
                    className="cd-code"
                    rows={8}
                    value={manifestJson}
                    disabled={!detail.draft || readOnly}
                    onChange={e => setManifestJson(e.target.value)}
                  />
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <ConfirmationDialog
        open={publishConfirmOpen}
        title="发布不可变新版本？"
        description={<>发布后将锁定组件字节与契约摘要为不可变版本 <strong>v{(detail.item.latestVersion ?? 0) + 1}</strong>，已引用该版本的课程任务可稳定运行。</>}
        confirmLabel="确认发布版本"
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
