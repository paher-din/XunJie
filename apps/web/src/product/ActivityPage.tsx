import * as Dialog from '@radix-ui/react-dialog'
import { lazy, Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { toast } from '@xunjie/ui/feedback'
import { FilterRail, SearchField, useOverflowingLabel } from '@xunjie/ui/foundation'
import { GuidancePresentation, WorkspaceResourceEmpty, WorkspaceResourceLibrary } from '@xunjie/ui/workspace'
import type { WorkspaceMessageLocation } from '@xunjie/contracts/student-learning'
import { activityComponentBindings, workFileSchema, type LearningActivity } from '@xunjie/contracts/learning-data'
import { Icon, IconText } from '@xunjie/ui/icons'
import { CenterToolArea, type ToolKey, type ToolSpec, type CenterToolAreaHandle } from '../components/workspace/CenterToolArea'
import { LessonActivities } from '@xunjie/ui/workspace'
import { PreviewTraces } from '../course-tools/alu/PreviewTraces'
import { questionReferenceInputSchema, questionReferenceSchema, questionReferenceRangeSchema, questionReferenceSourceId, questionReferenceSourceSchema } from '@xunjie/contracts/question-drafts'
import { executionQuerySchema } from '@xunjie/contracts/execution'
import { componentStateName, manifestSession, runtimeAdapter, type ComponentBinding } from '@xunjie/contracts/components'
import type { TeachingToolLocator, TeachingToolRecordView } from './TeachingToolRecords'
import type { CitationRecord } from '@xunjie/ui/chat'
import { WorkspaceMaterialSearch } from './WorkspaceMaterialSearch'
import { materialSearchMatchSchema, type MaterialSearchMatch } from '@xunjie/contracts/personal-materials'
import { useActivitySession } from './ActivitySession'
import { SelectionToolbar, useWorkspaceReferences } from '../components/workspace/references'
import { ActivityWorkspace, type ActivityWorkspaceHandle } from './ActivityWorkspace'
import { WorkspaceStatus } from './WorkspaceStatus'
import { ProductSidePanel, rememberSidePanelMode, storedSidePanelMode } from './ProductSidePanel'
import { ConversationSkeleton } from './ConversationSkeleton'
import { DelayedSkeleton } from '../components/SkeletonGate'
import { CourseToolSkeleton } from './WorkspaceSkeletons'
import type { ComponentResultLocation } from './RuntimeTool'
import { modelAllowsImages } from '@xunjie/contracts/model-connections'
import { learningRequest, workspaceScope } from './learningTransport'
import type { ModelSelectionController } from './ModelSelection'
import { waitForComposerComposition } from '../components/workspace/references/composer-view'
import { PdfMaterials, PendingCoursePdfs, PersonalPdfLibrary, usePdfMaterials, type PdfOrigin } from './PdfMaterials'
import { PersonalMaterials, usePersonalMaterials } from './PersonalMaterials'
import { CourseMaterialReader, isCoursePdf, useCourseMaterials } from './CourseMaterials'
import { closeTool, panes, type LayoutNode } from '../lib/wsLayout'
import { useTeachingArtifacts } from '../teaching-artifacts/useTeachingArtifacts'
import { ArtifactCard } from '../teaching-artifacts/ArtifactCard'
import { PersonalProjectPlan, usePersonalProject } from './PersonalProjectPlan'
import { ActivitySubmission } from './ActivitySubmission'
import { experimentReference, type ExperimentReference } from './experiment-reference'
import { toolResultData } from './workspace-conversation'

// The center already supports injected named tool bodies; PDF shares its existing tab/layout lifecycle.
const PDF_TOOL = 'component:__pdf-materials__' as const
const PERSONAL_TOOL = 'component:__personal-materials__' as const
const COURSE_READER_TOOL = 'component:__course-materials__' as const
/** 首次靠近目标面板时说明标题就是收起开关；本地记住，只教一次。 */
const DETAILS_HINT_KEY = 'xj.workspace-details-hint.v1'
const DETAILS_HINT_DELAY = 450
const DETAILS_HINT_READ = 900
/** 目标面板落定后的停靠状态按任务记住；临时滑出不算最终状态。 */
const DETAILS_MODE_KEY = 'xj.workspace-details-mode.v1:'
const DISCUSSION_MODE_KEY = 'xj.workspace-discussion-mode.v1:'
const PEEK_CLOSE_DELAY = 220

function detailsHintSeen() {
  try { return localStorage.getItem(DETAILS_HINT_KEY) === 'seen' } catch { return false }
}
function rememberDetailsHint() {
  try { localStorage.setItem(DETAILS_HINT_KEY, 'seen') } catch { /* 隐私模式可能拒绝写入；此时提示会再次出现。 */ }
}
function defaultDetailsMode(): 'pinned' | 'closed' {
  return window.matchMedia('(width <= 760px)').matches ? 'closed' : 'pinned'
}

function includeCenterTab(taskId: string, key: ToolKey) {
  try {
    const storageKey = `ws-layout:${taskId}`, saved = localStorage.getItem(storageKey)
    if (!saved) return
    let layout = JSON.parse(saved) as LayoutNode
    const legacy = [PERSONAL_TOOL, COURSE_READER_TOOL]
    if (!panes(layout).some(pane => pane.tabs.includes(key))) {
      const append = (node: LayoutNode): LayoutNode => node.kind === 'pane'
        ? { ...node, tabs: [...node.tabs, key] } : { ...node, a: append(node.a) }
      layout = append(layout)
    }
    for (const oldKey of legacy) layout = closeTool(layout, oldKey)
    localStorage.setItem(storageKey, JSON.stringify(layout))
  } catch { /* The center already falls back to a fresh layout for unreadable storage. */ }
}
function toolReference(value: unknown) {
  const received = questionReferenceSchema.safeParse(value)
  return received.success ? received : questionReferenceInputSchema.safeParse(value)
}

async function focusLocation(root: HTMLDivElement | null, selector: string) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const target = root?.querySelector<HTMLElement>(selector)
    if (target) {
      target.focus()
      target.scrollIntoView({ block: 'nearest' })
      return { ok: true as const }
    }
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  }
  return { ok: false as const, reason: '原位置当前无法打开，固定依据和结果仍保留。' }
}
const loadDiscussion = () => import('./ActivityDiscussion')
const ActivityDiscussion = lazy(loadDiscussion)
/** 顶栏与紧凑实验面板都会先用到它：页签悬停与空闲时预热，点击后不必再等分块下载。 */
const loadComponentTool = async () => {
  const started = performance.now()
  const module = await import('./CourseComponentTool')
  // 超过 300ms 时骨架已经出现，让它至少停留 500ms，避免骨架闪一下就被内容顶掉。
  const elapsed = performance.now() - started
  if (elapsed > 300 && elapsed < 800) await new Promise<void>(resolve => setTimeout(resolve, 800 - elapsed))
  return module
}
const CourseComponentTool = lazy(loadComponentTool)

/** The existing workspace container consumes the reliable session; it owns only layout and focus. */
export function ActivityPage({ activity, spaceKey, namespace, authorized, courseMaterialsAvailable = true, nativeAvailable, materialSearchAvailable, workspaceRef, onBack,
  onModels, onAskHome, details, courseResources, requestedArtifactId, requestedExperiment, requestedMessage, selection }: {
  activity: LearningActivity; spaceKey: string; namespace: string; authorized: boolean; nativeAvailable: boolean
  courseMaterialsAvailable?: boolean; materialSearchAvailable?: boolean
  workspaceRef: RefObject<ActivityWorkspaceHandle | null>
  onBack: () => void
  onModels?: () => void; selection: ModelSelectionController
  onAskHome?: (reference: ExperimentReference) => void | Promise<void>
  requestedArtifactId?: string | null
  requestedExperiment?: { requestId: string; bindingKey: string } | undefined
  requestedMessage?: WorkspaceMessageLocation | undefined
  details: ReactNode
  courseResources?: (openCourseMaterial: (materialId: string) => void, query: string) => ReactNode
}) {
  const project = usePersonalProject(activity, spaceKey, namespace, authorized)
  const course = activity.course
  const bindings = activityComponentBindings(activity)
  const lessonTools = bindings.filter(binding => binding.configuration.placement)
  const lessonKey = 'component:lesson.activities' as const
  const [lessonItem, setLessonItem] = useState(() => {
    const requested = activity.lessonPreview && new URLSearchParams(window.location.search).get('lesson-item')
    return lessonTools.find(item => item.key === requested)?.key ?? lessonTools[0]?.key ?? ''
  })
  const requestedRun = requestedExperiment?.requestId, requestedBinding = requestedExperiment?.bindingKey
  const experimentTool = requestedBinding && requestedRun && /^[0-9a-f-]{36}$/i.test(requestedRun)
    && course?.components?.some(item => item.key === requestedBinding)
    ? `component:${requestedBinding}` as const : undefined
  const initialTool = experimentTool ?? (lessonTools.length ? lessonKey : undefined)
  const [tool, setTool] = useState<ToolKey>(initialTool ?? 'design')
  const taskKey = namespace + ':' + activity.activityId
  const [detailsPinned, setDetailsPinned] = useState(() => (storedSidePanelMode(DETAILS_MODE_KEY + taskKey) ?? defaultDetailsMode()) === 'pinned')
  const [detailsPeeking, setDetailsPeeking] = useState(false)
  const detailsMode = detailsPinned ? 'pinned' : detailsPeeking ? 'peek' : 'closed'
  const detailsOpen = detailsMode !== 'closed'
  const peekTimer = useRef<number | null>(null)
  const cancelPeekClose = () => {
    if (peekTimer.current === null) return
    window.clearTimeout(peekTimer.current)
    peekTimer.current = null
  }
  const pinDetails = () => {
    setDetailsPinned(true)
    setDetailsPeeking(false)
    rememberSidePanelMode(DETAILS_MODE_KEY + taskKey, 'pinned')
  }
  const closeDetails = () => {
    setDetailsPinned(false)
    setDetailsPeeking(false)
    rememberSidePanelMode(DETAILS_MODE_KEY + taskKey, 'closed')
  }
  const togglePin = () => {
    if (!detailsPinned) { pinDetails(); return }
    // 取消固定后先留在滑出态，指针离开再收回，避免按钮下方整块面板瞬间消失。
    setDetailsPinned(false)
    setDetailsPeeking(true)
    rememberSidePanelMode(DETAILS_MODE_KEY + taskKey, 'closed')
  }
  const openPeek = () => {
    if (detailsPinned) return
    cancelPeekClose()
    setDetailsPeeking(true)
  }
  const schedulePeekClose = () => {
    if (detailsPinned) return
    cancelPeekClose()
    peekTimer.current = window.setTimeout(() => {
      peekTimer.current = null
      setDetailsPeeking(false)
    }, PEEK_CLOSE_DELAY)
  }
  useEffect(() => () => { if (peekTimer.current !== null) window.clearTimeout(peekTimer.current) }, [])
  useEffect(() => {
    setDetailsPinned((storedSidePanelMode(DETAILS_MODE_KEY + taskKey) ?? defaultDetailsMode()) === 'pinned')
    setDetailsPeeking(false)
  }, [taskKey])
  const [detailsHintNear, setDetailsHintNear] = useState(false)
  const [detailsHintVisible, setDetailsHintVisible] = useState(false)
  const detailsHintLearned = useRef<boolean | null>(null)
  if (detailsHintLearned.current === null) detailsHintLearned.current = detailsHintSeen()
  const learnDetailsHint = () => {
    if (detailsHintLearned.current) return
    detailsHintLearned.current = true
    rememberDetailsHint()
  }
  useEffect(() => {
    if (!detailsOpen || !detailsHintNear || detailsHintLearned.current) {
      setDetailsHintVisible(false)
      return
    }
    const timer = window.setTimeout(() => setDetailsHintVisible(true), DETAILS_HINT_DELAY)
    return () => window.clearTimeout(timer)
  }, [detailsOpen, detailsHintNear])
  useEffect(() => {
    if (!detailsHintVisible) return
    const timer = window.setTimeout(learnDetailsHint, DETAILS_HINT_READ)
    return () => window.clearTimeout(timer)
  }, [detailsHintVisible])
  useEffect(() => {
    if (!detailsOpen) setDetailsHintNear(false)
  }, [detailsOpen])
  const [tabsSlot, setTabsSlot] = useState<HTMLDivElement | null>(null)
  const references = useWorkspaceReferences()
  const referencesRef = useRef(references)
  referencesRef.current = references
  const [discussionPinned, setDiscussionPinned] = useState(() => storedSidePanelMode(DISCUSSION_MODE_KEY + taskKey) === 'pinned')
  const discussionMode = references.open ? (discussionPinned ? 'pinned' : 'peek') : 'closed'
  const discussionOpen = discussionMode !== 'closed'
  const discussionTimer = useRef<number | null>(null)
  const cancelDiscussionPeekClose = useCallback(() => {
    if (discussionTimer.current === null) return
    window.clearTimeout(discussionTimer.current)
    discussionTimer.current = null
  }, [])
  const pinDiscussion = useCallback(() => {
    cancelDiscussionPeekClose()
    setDiscussionPinned(true)
    referencesRef.current.setOpen(true)
    rememberSidePanelMode(DISCUSSION_MODE_KEY + taskKey, 'pinned')
  }, [cancelDiscussionPeekClose, taskKey])
  const closeDiscussion = useCallback(() => {
    cancelDiscussionPeekClose()
    setDiscussionPinned(false)
    referencesRef.current.setOpen(false)
    rememberSidePanelMode(DISCUSSION_MODE_KEY + taskKey, 'closed')
  }, [cancelDiscussionPeekClose, taskKey])
  /** 让位给资料或目标面板时的临时关闭；不覆盖用户对这张卡的固定偏好。 */
  const dismissDiscussion = useCallback(() => {
    cancelDiscussionPeekClose()
    setDiscussionPinned(false)
    referencesRef.current.setOpen(false)
  }, [cancelDiscussionPeekClose])
  const toggleDiscussionPin = useCallback(() => {
    if (!discussionPinned) { pinDiscussion(); return }
    // 取消固定后先留在滑出态，指针离开再收回，和左侧面板一致。
    setDiscussionPinned(false)
    rememberSidePanelMode(DISCUSSION_MODE_KEY + taskKey, 'closed')
  }, [discussionPinned, pinDiscussion, taskKey])
  const openDiscussionPeek = useCallback(() => {
    if (discussionPinned) return
    cancelDiscussionPeekClose()
    referencesRef.current.setOpen(true)
  }, [cancelDiscussionPeekClose, discussionPinned])
  const scheduleDiscussionPeekClose = useCallback(() => {
    if (discussionPinned) return
    cancelDiscussionPeekClose()
    discussionTimer.current = window.setTimeout(() => {
      discussionTimer.current = null
      referencesRef.current.setOpen(false)
    }, PEEK_CLOSE_DELAY)
  }, [cancelDiscussionPeekClose, discussionPinned])
  const closeDiscussionPeek = useCallback(() => {
    if (discussionPinned) return
    referencesRef.current.setOpen(false)
  }, [discussionPinned])
  useEffect(() => () => { if (discussionTimer.current !== null) window.clearTimeout(discussionTimer.current) }, [])
  useEffect(() => {
    const pinned = storedSidePanelMode(DISCUSSION_MODE_KEY + taskKey) === 'pinned'
    setDiscussionPinned(pinned)
    if (pinned) referencesRef.current.setOpen(true)
    else if (!requestedMessage && referencesRef.current.open) referencesRef.current.setOpen(false)
  }, [taskKey])
  // 窄屏只留一张固定卡：对话固定时目标卡让位，并把标题按钮同步成收起态。
  useEffect(() => {
    if (discussionMode !== 'pinned' || !window.matchMedia('(width < 1024px)').matches) return
    setDetailsPeeking(false)
    setDetailsPinned(false)
  }, [discussionMode])
  const openedMessage = useRef<WorkspaceMessageLocation | undefined>(undefined)
  useEffect(() => {
    if (requestedMessage && openedMessage.current !== requestedMessage) referencesRef.current.setOpen(true)
    openedMessage.current = requestedMessage
  }, [requestedMessage])
  const [discussionVisited, setDiscussionVisited] = useState(false)
  useEffect(() => { if (discussionOpen) setDiscussionVisited(true) }, [discussionOpen])
  const ask = useRef<HTMLButtonElement>(null)
  const { workspace, draft, actions, execution, sessions, agent } = useActivitySession()
  const executionState = useSyncExternalStore(execution.subscribe, execution.snapshot)
  const latestExperiment = executionState.records.find(record => record.action.protocolVersion === 3
    && record.query.statusKnowledge === 'confirmed' && record.query.state === 'succeeded' && !!record.query.output)
  const latestExperimentReference = latestExperiment ? experimentReference(activity, latestExperiment) : null
  const root = useRef<HTMLDivElement>(null)
  const resourceTitle = course ? '任务材料' : activity.references.length ? '学习链接' : null
  const [coursePdfOpen, setCoursePdfOpen] = useState(false)
  const [selectedResource, setResourceSection] = useState<'course' | 'pdf' | 'notes'>(resourceTitle ? 'course' : 'pdf')
  const resourceSection = !resourceTitle && selectedResource === 'course' ? 'pdf' : selectedResource
  const [resourceQuery, setResourceQuery] = useState('')
  const center = useRef<CenterToolAreaHandle>(null)
  const artifactTabs = useRef<string[]>([])
  const artifacts = useTeachingArtifacts(activity, spaceKey, namespace, authorized)
  const openArtifact = async (artifactId: string) => {
    await workspace.leave()
    artifacts.setOpened(artifactId)
    center.current?.openGenTab(artifactId)
  }
  const [workLocation, setWorkLocation] = useState<{ objectId: string }>()
  const [fixedWork, setFixedWork] = useState<{ name: string; version: string; text: string } | null>(null)
  const [componentLocation, setComponentLocation] = useState<ComponentResultLocation & { key: string }>()
  const readOnly = workspace.isReadOnly()
  const scope = workspaceScope(namespace, activity)
  const [layoutReady, setLayoutReady] = useState(false)
  useEffect(() => {
    if (!authorized || !experimentTool || !requestedRun || !requestedBinding) return
    setComponentLocation({ key: requestedBinding, requestId: requestedRun, token: requestedRun })
    setTool(experimentTool)
  }, [authorized, experimentTool, requestedRun, requestedBinding])
  // 先把保存的页签布局补齐再挂中心区：放在绘制前，首帧就有页签与内容框，不会先空一帧。
  useLayoutEffect(() => {
    const taskId = namespace + ':' + activity.activityId
    includeCenterTab(taskId, PDF_TOOL)
    setLayoutReady(true)
  }, [namespace, activity.activityId, resourceTitle])
  const showResource = useCallback(() => {
    if (window.matchMedia('(width < 1024px)').matches) { setDetailsPinned(false); setDetailsPeeking(false) }
    if (window.matchMedia('(width <= 760px)').matches) dismissDiscussion()
    setTool(PDF_TOOL)
  }, [dismissDiscussion])
  const revealPdf = useCallback(async (origin: PdfOrigin) => {
    await workspace.leave()
    if (origin === 'course') {
      setDetailsPinned(false)
      setDetailsPeeking(false)
      setCoursePdfOpen(true)
      setResourceSection('course')
    } else setResourceSection('pdf')
    showResource()
  }, [workspace, showResource])
  const pdf = usePdfMaterials({ activity, spaceKey, namespace, authorized, reveal: revealPdf })
  const revealPersonal = useCallback(async () => {
    await workspace.leave()
    setResourceSection('notes'); showResource()
  }, [workspace, showResource])
  const personal = usePersonalMaterials({ activity, spaceKey, namespace, authorized, reveal: revealPersonal })
  const revealCourse = async (isCurrent: () => boolean) => {
    try { await workspace.leave() }
    catch (cause) {
      if (isCurrent()) toast.error('当前输入尚未保护，请保留页面后继续。')
      throw cause
    }
    if (!isCurrent()) return
    setDetailsPinned(false)
    setDetailsPeeking(false)
    setCoursePdfOpen(false)
    setResourceSection('course'); showResource()
    if (window.matchMedia('(width < 1024px)').matches) dismissDiscussion()
  }
  const courseMaterials = useCourseMaterials({ activity, spaceKey, namespace, authorized, reveal: revealCourse })
  const openCourseMaterial = (materialId: string) => {
    if (!courseMaterialsAvailable) { toast.error('原发布版本已不对当前账号开放。'); return }
    const material = activity.course?.materials.find(item => item.materialId === materialId)
    if (!material) return
    if (authorized && isCoursePdf(material.mediaType)) {
      if (pdf.writable) void pdf.openCourse(materialId)
      else toast.error('还原校验副本可下载课程 PDF。')
    } else void courseMaterials.open(materialId)
  }
  const pendingQuestion = agent?.conversation?.questions.find(question => question.state === 'pending')
  const waitText = typeof pendingQuestion?.presentation.question === 'string' ? pendingQuestion.presentation.question : 'Agent 有一个问题想与你确认。'
  const [focusQuestionId, setFocusQuestionId] = useState<string | null>(null)
  useImperativeHandle(workspaceRef, () => ({ leave: async () => {
    await waitForComposerComposition(scope)
    await workspace.leave(); await draft.leave(); await actions.leave()
  } }), [workspace, draft, actions, scope])
  const openedRequest = useRef<string | null>(null)
  const requestedArtifactReady = artifacts.entries.some(entry => entry.artifact.artifactId === requestedArtifactId && entry.revision)
  useEffect(() => {
    if (!layoutReady || !requestedArtifactId || !requestedArtifactReady || openedRequest.current === requestedArtifactId) return
    let current = true
    void workspace.leave().then(() => {
      if (!current) return
      openedRequest.current = requestedArtifactId
      artifacts.setOpened(requestedArtifactId)
      center.current?.openGenTab(requestedArtifactId)
    }).catch(() => { if (current) toast.error('当前输入尚未保护，请保留页面后继续。') })
    return () => { current = false }
  }, [layoutReady, requestedArtifactId, requestedArtifactReady, workspace, artifacts.setOpened])
  const openMaterialMatch = async ({ source, locator }: MaterialSearchMatch) => {
    if (source.kind === 'course-material' && !courseMaterialsAvailable)
      return { ok: false as const, reason: '原发布版本已不对当前账号开放。' }
    const range = locator.start !== undefined && locator.end !== undefined ? { start: locator.start, end: locator.end } : undefined
    if (source.kind === 'pdf' && source.documentId && locator.page) return pdf.openSearchPage(source, locator.page)
    if (locator.page && (source.kind === 'pdf' || source.kind === 'course-material')) return pdf.openSearchPage(source, locator.page)
    if (source.kind === 'course-material' && source.materialId && source.releaseId === activity.course?.releaseId
      && activity.course?.materials.some(item => item.materialId === source.materialId && item.sha256 === source.sha256))
      return courseMaterials.locateResult(source.materialId, range)
    if (source.kind === 'personal-material') return personal.locate({ kind: 'personal-material', activityId: activity.activityId,
      materialId: source.materialId ?? source.id, version: Number(source.version), sha256: source.sha256 }, range)
    return { ok: false as const, reason: '该来源目前无法在资料面板中打开。' }
  }
  const locateTool: TeachingToolLocator = async (record, matchIndex = 0) => {
    if (record.name === 'search_materials') {
      const search = record.result?.search as { matches?: unknown[] } | undefined
      const match = materialSearchMatchSchema.safeParse(search?.matches?.[matchIndex])
      if (match.success) return openMaterialMatch(match.data)
    }
    const resultReference = toolReference(record.result?.reference)
    const resultSource = questionReferenceSourceSchema.safeParse(record.result?.source)
    const reference = resultReference.success ? resultReference : toolReference(record.basis.reference)
    const source = resultSource.success ? resultSource : questionReferenceSourceSchema.safeParse(record.basis.source)
    // A read_pdf result can be a new reading of the PDF from its original reference basis.
    const fixed = resultReference.success ? resultReference.data.source : resultSource.success ? resultSource.data
      : reference.success ? reference.data.source : source.success ? source.data : null
    if (fixed?.kind === 'personal-material') {
      const read = record.name === 'read_personal_material' ? record.result as { start?: number; end?: number } | null : null
      const range = reference.success ? reference.data.range : null
      return personal.locate(fixed,
        read?.start !== undefined && read.end !== undefined ? { start: read.start, end: read.end }
          : range?.kind === 'text' ? { start: range.start, end: range.end } : undefined)
    }
    const objectId = fixed?.kind === 'work' ? fixed.objectId : record.name === 'read_work' ? record.arguments.objectId : null
    const contentId = fixed?.kind === 'work' ? fixed.contentId : record.arguments.contentId
    if (typeof objectId === 'string' && typeof contentId === 'string') {
      const file = workspace.snapshot().files.find(item => item.objectId === objectId)
      const range = questionReferenceRangeSchema.safeParse(record.basis.range ?? (reference.success ? reference.data.range : null))
      if (!file || file.contentId !== contentId || range.success && range.data.kind === 'text') {
        try {
          const original = workFileSchema.parse(await learningRequest(activity, spaceKey, namespace,
            `workspaces/${activity.activityId}/contents/${encodeURIComponent(contentId)}`))
          if (original.objectId !== objectId || original.contentId !== contentId || original.encoding === 'base64')
            return { ok: false, reason: '这份作品的固定版本当前不可显示。' }
          const text = range.success && range.data.kind === 'text'
            ? original.value.slice(range.data.start, range.data.end) : original.value
          setFixedWork({ name: original.name, version: contentId, text })
          return { ok: true }
        } catch { return { ok: false, reason: '这份作品的固定版本当前不可读取。' } }
      }
      await workspace.leave(); setWorkLocation({ objectId }); setTool('design')
      return focusLocation(root.current, `[data-work-object-id="${CSS.escape(objectId)}"][data-work-content-id="${CSS.escape(String(contentId))}"]`)
    }
    const requestId = record.source?.requestId ?? (fixed?.kind === 'component' ? fixed.requestId : null)
    const local = requestId ? execution.snapshot().records.find(item => item.requestId === requestId) : null
    const componentKey = record.source?.componentKey ?? (fixed?.kind === 'component' ? fixed.bindingKey : null)
      ?? local?.action.execution.instance.key
    const binding = bindings.find(item => item.key === componentKey)
    if (binding) {
      if (fixed?.kind === 'component' && (fixed.definitionDigest !== binding.definition.digest
        || (fixed.origin === 'state' && workspace.snapshot().files.find(item => item.name === componentStateName(binding.key))?.contentId !== fixed.contentId)))
        return { ok: false, reason: '组件来源版本已变化，固定副本仍保留。' }
      await workspace.leave()
      let selector = requestId ? `[data-execution-request-id="${CSS.escape(requestId)}"]`
        : `[data-component-key="${CSS.escape(binding.key)}"]`
      if (requestId && manifestSession(binding.definition.manifest)) {
        const current = await sessions.refresh(requestId)
        if (!current) return { ok: false, reason: '原会话当前无法读取，固定结果仍保留。' }
        const fixedQuery = executionQuerySchema.safeParse(record.result?.query)
        const seq = fixedQuery.success ? fixedQuery.data.session?.appliedSeq : undefined
        if (seq === 0 && current.session?.appliedSeq !== 0)
          return { ok: false, reason: '原会话已推进，启动时的观察保留在本条工具记录中。' }
        if (seq && seq > 0) selector += ` [data-observation-seq="${seq}"]`
        await sessions.select(requestId)
      }
      if (requestId && runtimeAdapter(binding.definition.manifest)) {
        setComponentLocation({ key: binding.key, requestId, token: crypto.randomUUID(),
          ...(reference.success ? { range: reference.data.range } : {}) })
        if (reference.success && reference.data.range.kind === 'semantic' && reference.data.range.typeId === 'alu-counterexample'
          && typeof reference.data.range.target.index === 'number')
          selector = `[data-check-request-id="${CSS.escape(requestId)}"] [data-alu-counterexample-index="${reference.data.range.target.index}"]`
      }
      if (binding.configuration.placement) { setLessonItem(binding.key); setTool(lessonKey) }
      else setTool(`component:${binding.key}`)
      return focusLocation(root.current, selector)
    }
    if (fixed?.kind === 'course-material') {
      const range = reference.success && reference.data.range.kind === 'text' && reference.data.source.kind === 'course-material'
        && questionReferenceSourceId(reference.data.source) === questionReferenceSourceId(fixed)
        && reference.data.source.materialSha256 === fixed.materialSha256
        ? { ...reference.data.range, copy: reference.data.copy } : undefined
      const citedRange = questionReferenceRangeSchema.safeParse(record.basis.range)
      return courseMaterials.locate(fixed, range ?? (citedRange.success && citedRange.data.kind === 'text' ? citedRange.data : undefined))
    }
    if (fixed?.kind === 'course-field') {
      if (fixed.releaseId !== activity.course?.releaseId) return { ok: false, reason: '材料版本已变化，固定副本仍保留。' }
      pinDetails()
      if (window.matchMedia('(width < 1024px)').matches) dismissDiscussion()
      return focusLocation(root.current, '[data-course-requirements]')
    }
    return { ok: false, reason: '原来源当前无法定位，固定依据和结果仍保留。' }
  }
  const openCitation = async (item: CitationRecord) => {
    const source = item.citation.source
    if (source.kind === 'tool-call') {
      const toolCallId = typeof source.toolCallId === 'string' ? source.toolCallId : null
      const tool = toolCallId ? agent?.conversation?.tools.find(candidate => candidate.toolCallId === toolCallId) : undefined
      if (!tool) { toast.error('原工具记录在当前会话中不可用。'); return }
      const data = toolResultData(tool)
      const file = data?.file && typeof data.file === 'object' && !Array.isArray(data.file)
        ? data.file as Record<string, unknown> : null
      const reference = data?.reference && typeof data.reference === 'object' && !Array.isArray(data.reference)
        ? data.reference as Record<string, unknown> : null
      const resultSource = data?.source && typeof data.source === 'object' && !Array.isArray(data.source)
        ? data.source as Record<string, unknown> : null
      const query = data?.query && typeof data.query === 'object' && !Array.isArray(data.query)
        ? data.query as Record<string, unknown> : null
      const view: TeachingToolRecordView = { commandId: tool.toolCallId, runId: tool.turnId, name: tool.name,
        state: tool.state === 'closed' ? 'settled' : tool.state === 'started' ? 'dispatching' : 'prepared',
        outcome: tool.state === 'closed' ? 'completed' : null, result: data,
        feedback: '', arguments: file && typeof file.objectId === 'string' && typeof file.contentId === 'string'
          ? { objectId: file.objectId, contentId: file.contentId } : {},
        basis: { ...(reference ? { reference } : {}), ...(resultSource ? { source: resultSource } : {}) },
        source: typeof query?.requestId === 'string' ? { label: item.citation.label, requestId: query.requestId,
          ...(typeof query.contentId === 'string' ? { contentId: query.contentId } : {}) } : null }
      const result = await locateTool(view)
      if (!result.ok) toast.error(result.reason)
      return
    }
    const name = source.kind === 'work' ? 'read_work'
      : source.kind === 'component' ? 'read_result'
        : source.kind === 'personal-material' ? 'read_personal_material' : 'read_reference'
    const view: TeachingToolRecordView = { commandId: item.citation.citationId, runId: item.turnId,
      name, state: 'settled', outcome: 'completed', result: { source }, feedback: '',
      arguments: source.kind === 'work' ? { objectId: source.objectId, contentId: source.contentId } : {},
      basis: { source, range: item.citation.range }, source: source.kind === 'component'
        ? { label: item.citation.label, ...(typeof source.requestId === 'string' ? { requestId: source.requestId } : {}),
          ...(typeof source.bindingKey === 'string' ? { componentKey: source.bindingKey } : {}) }
        : source.kind === 'personal-material' && typeof source.requestId === 'string'
          ? { label: item.citation.label, requestId: source.requestId } : null }
    const result = await locateTool(view)
    if (!result.ok) toast.error(result.reason)
  }
  const tools: ToolSpec[] = [{ key: 'design', label: '作品', icon: 'code-square', tone: 'blue' },
    { key: PDF_TOOL, label: '学习资料', icon: 'file-text', tone: 'teal' },
    ...(lessonTools.length ? [{ key: lessonKey, label: '课堂活动', icon: 'clipboard-text' as const, tone: 'amber' as const }] : []),
    ...bindings.filter(binding => !binding.configuration.placement).map(binding => ({ key: `component:${binding.key}` as const, label: binding.configuration.title, icon: 'clipboard-text' as const, tone: 'amber' as const,
      prefetch: () => { void loadComponentTool().catch(() => {}) } }))]
  // 空闲时预热学科工具分块：真实鼠标从悬停到点击通常超过 200ms，够它先到。
  const componentCount = bindings.length
  useEffect(() => {
    if (!componentCount) return
    const warm = () => { void loadComponentTool().catch(() => {}) }
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(warm, { timeout: 2000 })
      return () => window.cancelIdleCallback(idle)
    }
    const timer = window.setTimeout(warm, 600)
    return () => window.clearTimeout(timer)
  }, [activity.activityId, componentCount])
  // A component may declare a restricted run or a native stateful session; both keep their
  // record, query and stop in this area instead of inside the opaque view.
  const courseTool = (binding: ComponentBinding, compact = false) =>
    <Suspense key={binding.key} fallback={<DelayedSkeleton label="正在打开实验工具" delay={300}>
      <CourseToolSkeleton compact={compact} />
    </DelayedSkeleton>}>
      <CourseComponentTool activity={activity} binding={binding} spaceKey={spaceKey} namespace={namespace} authorized={authorized}
        nativeAvailable={nativeAvailable} compact={compact} location={!compact && componentLocation?.key === binding.key ? componentLocation : undefined} />
    </Suspense>
  const toolBodies = Object.fromEntries(bindings.filter(binding => !binding.configuration.placement).map(binding => [`component:${binding.key}`, courseTool(binding)]))
  if (lessonTools.length) toolBodies[lessonKey] = <PreviewTraces key={activity.activityId}><LessonActivities selected={lessonItem || lessonTools[0].key} onSelect={setLessonItem}
    items={lessonTools.map(binding => ({ key: binding.key, title: binding.configuration.title, placement: binding.configuration.placement!, body: courseTool(binding) }))} /></PreviewTraces>
  const resourceTerm = resourceQuery.trim()
  const normalizedTerm = resourceTerm.toLocaleLowerCase()
  const matchesTerm = (name: string) => !normalizedTerm || name.toLocaleLowerCase().includes(normalizedTerm)
  const studyLinks = activity.references.filter(item => matchesTerm(`${item.label} ${item.url}`))
  const personalPdfs = pdf.documents.filter(doc => !doc.courseSource && !doc.removedAt)
  const personalNotes = personal.materials.filter(material => !material.removedAt)
  const courseReading = !!courseMaterials.reading || !!(coursePdfOpen && pdf.document?.courseSource)
  const pdfReading = !!pdf.document && !pdf.document.courseSource
  const notesReading = !!personal.reading || personal.editing
  const resourceReading = resourceSection === 'course' ? courseReading
    : resourceSection === 'pdf' ? pdfReading : notesReading
  const searching = normalizedTerm.length > 0

  const courseShelf = resourceTitle ? (!courseMaterialsAvailable
    ? <WorkspaceResourceLibrary title={resourceTitle}>
      <WorkspaceResourceEmpty icon="lock-keyhole" title="原发布版本已不对当前账号开放"
        description="你仍可以阅读自己的 PDF 与笔记，或向教师确认材料权限。" />
    </WorkspaceResourceLibrary>
    : course ? <>
      {courseResources?.(openCourseMaterial, resourceQuery)}
      <PendingCoursePdfs pdf={pdf} materials={course.materials} />
    </> : <WorkspaceResourceLibrary title={resourceTitle}>
      {studyLinks.length > 0
        ? <ul className="workspace-study-links">
          {studyLinks.map((item, index) => <li key={index}><a href={item.url} target="_blank" rel="noreferrer">
            <Icon name="link" size={16} /><span>{item.label}</span></a></li>)}
        </ul>
        : <WorkspaceResourceEmpty icon="link" title={`没有匹配「${resourceTerm}」的学习链接`}
          description="换个关键词，或清空搜索。" />}
    </WorkspaceResourceLibrary>) : null

  // A missing model is not a model that cannot read images: keep PDF crops available until the composer blocks sending.
  const supportsImages = !selection.selection?.selected || modelAllowsImages(selection.selection.selected.connection)
  const resourceReader = courseReading
    ? coursePdfOpen && pdf.document?.courseSource
      ? <PdfMaterials pdf={pdf} active={tool === PDF_TOOL} supportsImages={supportsImages} onBackToList={() => {
        pdf.closeDocument()
        courseMaterials.close()
        setCoursePdfOpen(false)
      }} />
      : <CourseMaterialReader reader={courseMaterials} title={resourceTitle ?? '任务材料'} library={null} />
    : pdfReading ? <PdfMaterials pdf={pdf} active={tool === PDF_TOOL} supportsImages={supportsImages} onBackToList={pdf.closeDocument} />
      : <PersonalMaterials personal={personal} query="" part="reader" />

  toolBodies[PDF_TOOL] = <section className="workspace-resources" data-searching={searching || undefined} aria-label="学习资料">
    <div className="workspace-resource-toolbar" hidden={resourceReading}>
      <FilterRail ariaLabel="资料分类"
        items={[
          ...(resourceTitle ? [{ id: 'course' as const, label: resourceTitle }] : []),
          { id: 'pdf' as const, label: '个人 PDF' },
          { id: 'notes' as const, label: '个人笔记' },
        ]}
        value={resourceSection}
        onChange={next => {
          if (next === resourceSection) return
          setResourceSection(next)
          setResourceQuery('')
        }} />
      <SearchField value={resourceQuery} onChange={setResourceQuery}
        ariaLabel="搜索学习资料" placeholder="搜索学习资料…" />
    </div>
    {!resourceReading && authorized && materialSearchAvailable && activity.purpose !== 'preview' && <WorkspaceMaterialSearch
      key={workspaceScope(namespace, activity) + JSON.stringify([courseMaterialsAvailable, personalPdfs.map(d => d.documentId),
        personalNotes.map(m => [m.materialId, m.currentVersion])])}
      activity={activity} spaceKey={spaceKey} namespace={namespace} onOpen={openMaterialMatch} />}
    {resourceReading ? <div className="workspace-resource-reader">{resourceReader}</div>
      : <div className="workspace-resource-scroll" key={resourceSection}>
        <div className="workspace-resource-shelves">
          {resourceSection === 'course' ? courseShelf
            : resourceSection === 'pdf' ? <PersonalPdfLibrary pdf={pdf} query={resourceQuery} />
              : <PersonalMaterials personal={personal} query={resourceQuery} part="shelf" />}
        </div>
      </div>}
  </section>
  for (const entry of artifacts.entries.filter(item => item.revision)) toolBodies[`gen:${entry.artifact.artifactId}`] =
    <ArtifactCard center entry={entry} controller={artifacts} onClose={async () => {
      await workspace.leave(); artifacts.setOpened(null); center.current?.closeGenTab(entry.artifact.artifactId); setTool('design')
    }} />
  const title = activity.course?.taskTitle || project.project?.content.title || activity.goal || activity.question || '资料学习'
  const [titleRef, titleTruncated] = useOverflowingLabel<HTMLSpanElement>(title)
  const detailsToggle = useRef<HTMLButtonElement>(null)
  const [titleHover, setTitleHover] = useState(false)
  const [titleFocus, setTitleFocus] = useState(false)
  const [titleShift, setTitleShift] = useState(0)
  const titleRevealed = titleHover || titleFocus
  const titleScrolling = titleRevealed && titleTruncated && titleShift > 0
  const titleScrollDuration = Math.min(2600, Math.max(600, titleShift * 15))
  useEffect(() => {
    const node = titleRef.current
    if (!node) return
    const measure = () => {
      const overflow = node.scrollWidth - node.clientWidth
      if (overflow <= 1) {
        setTitleShift(0)
        return
      }
      // 滑到末端时尽量停在词首，避免静态停在半个字母或半个汉字上。
      let shift = overflow + 18
      const textNode = node.firstElementChild?.firstChild
      if (textNode?.nodeType === Node.TEXT_NODE && typeof Intl.Segmenter === 'function') {
        try {
          const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
          const range = document.createRange()
          for (const part of segmenter.segment(textNode.textContent || '')) {
            if (!part.isWordLike || part.index === 0) continue
            range.setStart(textNode, 0)
            range.setEnd(textNode, part.index)
            const width = range.getBoundingClientRect().width
            const extra = width - overflow
            if (extra >= 18 && extra <= 120) {
              shift = width
              break
            }
            if (width > overflow + 120) break
          }
        } catch { /* 分段不可用时保持末端对齐，不影响标题滑出。 */ }
      }
      setTitleShift(shift)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    if (node.firstElementChild) observer.observe(node.firstElementChild)
    return () => observer.disconnect()
  }, [titleRef, title, titleTruncated])

  const detailsLabel = course || activity.lessonPreview?.instructions ? '目标与要求' : '学习目标'
  const detailsCovered = () => discussionOpen && window.matchMedia('(width < 1024px)').matches
  const openDetails = () => {
    if (detailsCovered()) dismissDiscussion()
    pinDetails()
  }
  const toggleDetails = () => {
    learnDetailsHint()
    setDetailsHintNear(false)
    setDetailsHintVisible(false)
    if (detailsPinned) closeDetails()
    else openDetails()
  }
  const detailsContent = <>
    {project.project ? <PersonalProjectPlan project={project.project} /> : details}
    {project.error && <p role="alert">项目清单暂时无法读取。<button type="button" onClick={() => void project.retry()}>重试</button></p>}
  </>
  return <div ref={root} className={'ws ws-organized product-workspace' + (discussionOpen ? ' discussion-open' : '') + (discussionMode === 'pinned' ? ' discussion-pinned' : '')}>
    <header className="ws-topbar ui-tabs">
      <div className="ui-tabs-leading">
        <button type="button" className="ui-tabs-back" aria-label="返回活动列表" onClick={onBack}>
          <Icon name="alt-arrow-left" size={16} />
        </button>
      </div>
      <button ref={detailsToggle} type="button" className="ws-topbar-task ui-tab" data-open={detailsPinned ? 'true' : undefined}
        aria-labelledby="activity-title" aria-expanded={detailsPinned} aria-controls="activity-details"
        onPointerEnter={event => { if (event.pointerType === 'mouse') setTitleHover(true) }}
        onPointerLeave={() => setTitleHover(false)}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setTitleFocus(true) }}
        onBlur={() => setTitleFocus(false)}
        onClick={toggleDetails}>
        <span className="ui-tab-icon" aria-hidden="true"><Icon name="clipboard-check" size={16} tone="neutral" variant="linear" /></span>
        <span ref={titleRef} className="ws-topbar-task-viewport" data-truncated={titleTruncated || undefined}
          data-scrolling={titleScrolling || undefined}>
          <span id="activity-title" role="heading" aria-level={1} className="ws-topbar-task-name"
            style={titleScrolling ? { transform: `translateX(-${titleShift}px)`, transitionDuration: `${titleScrollDuration}ms` } : undefined}>
            {title}
          </span>
        </span>
        <span className="ws-topbar-task-hint" data-show={detailsHintVisible || undefined} aria-hidden="true">
          点击上方标题，固定或收起面板
        </span>
      </button>
      <div className="ws-head-tabs" ref={setTabsSlot} />
      <div className="ws-topbar-right">
        <div className="ws-topbar-status">
          <WorkspaceStatus hasTools={!!bindings.length} />
        </div>
        <div className="ws-head-utilities">
          <ActivitySubmission activity={activity} spaceKey={spaceKey} namespace={namespace} authorized={authorized}
            workspace={workspace} execution={execution} artifacts={artifacts.entries} beforeFreeze={() => waitForComposerComposition(scope)}
            isComposing={() => [...artifacts.guards.values()].some(guard => guard.composing)} />
          <button ref={ask} type="button" className="ws-btn ghost ws-topbar-ask" aria-label={discussionPinned ? '收起对话' : discussionOpen ? '固定对话' : '打开对话'}
            aria-expanded={discussionOpen} aria-controls="activity-discussion" data-open={discussionOpen ? 'true' : undefined}
            title={discussionPinned ? '收起对话' : discussionOpen ? '固定对话' : '向 Agent 提问'} onPointerEnter={() => { void loadDiscussion().catch(() => {}) }}
            onFocus={() => { void loadDiscussion().catch(() => {}) }} onClick={() => { if (discussionOpen && discussionPinned) closeDiscussion(); else pinDiscussion() }}><IconText name="sprout">提问</IconText></button>
          {latestExperimentReference && onAskHome && <button type="button" className="ws-btn ghost"
            onClick={() => void onAskHome(latestExperimentReference)}><IconText name="sprout">到主页追问</IconText></button>}
        </div>
      </div>
    </header>
    {readOnly && <div role="status" className="product-workspace-notice">这是还原校验副本，作品与学习对话只读，不会启动 Agent 或实验；请由维护者完成接管后继续。</div>}
    <div className="ws-body">
      <ProductSidePanel side="left" mode={detailsMode} pinned={detailsPinned} open={detailsOpen}
        id="activity-details" label={detailsLabel}
        onPin={togglePin} onPeek={openPeek} onPeekClose={schedulePeekClose} onPeekCancel={cancelPeekClose}
        onPeekDismiss={() => setDetailsPeeking(false)} onEscape={() => detailsToggle.current?.focus()}
        onPointerEnter={event => {
          if (event.pointerType === 'mouse' && !detailsHintLearned.current) setDetailsHintNear(true)
        }}
        onPointerLeave={() => setDetailsHintNear(false)}>
        <div className="product-task-details-body">
          {detailsContent}
        </div>
      </ProductSidePanel>
      {layoutReady && <CenterToolArea ref={center} taskId={namespace + ':' + activity.activityId} tools={tools} toolBodies={toolBodies}
        {...(initialTool ? { initialTool } : {})}
        genCards={artifacts.entries.flatMap(entry => entry.revision ? [{ cardId: entry.artifact.artifactId, title: entry.artifact.title,
          taskId: activity.activityId, claimSim: false, srcdoc: entry.revision.payload.html, version: entry.revision.version, collectedAt: entry.artifact.createdAt }] : [])}
        onGenTabsChange={ids => {
          artifacts.setCenterIds(previous => JSON.stringify(previous) === JSON.stringify(ids) ? previous : ids)
          if (artifacts.opened && artifactTabs.current.includes(artifacts.opened) && !ids.includes(artifacts.opened)) artifacts.setOpened(null)
          artifactTabs.current = ids
        }}
        beforeToolChange={() => workspace.leave()}
        tool={tool} onToolChange={value => { void workspace.leave().then(() => {
          artifacts.setOpened(value.startsWith('gen:') ? value.slice(4) : null)
          if (value === PDF_TOOL) showResource()
          else setTool(value)
        }).catch(() => toast.error('当前输入尚未保护，请保留页面后继续。')) }} onToast={message => toast(message)} tabsSlot={tabsSlot}
        designBody={<>{(activity.course?.components ?? []).filter(binding => !!runtimeAdapter(binding.definition.manifest)).map(binding => courseTool(binding, true))}
          <ActivityWorkspace activity={activity} spaceKey={spaceKey} namespace={namespace} authorized={authorized} location={workLocation} /></>} />}
      <ProductSidePanel side="right" mode={discussionMode} pinned={discussionPinned} open={discussionOpen}
        id="activity-discussion" label="问题与引用" className="product-discussion" composerHost resizable
        onPin={toggleDiscussionPin} onPeek={openDiscussionPeek} onPeekClose={scheduleDiscussionPeekClose}
        onPeekCancel={cancelDiscussionPeekClose} onPeekDismiss={closeDiscussionPeek}
        onEscape={() => ask.current?.focus()}>
        {(discussionOpen || discussionVisited) && <Suspense fallback={<DelayedSkeleton label="正在准备工作区对话" delay={300}>
          <div className="product-discussion-skeleton"><ConversationSkeleton label="正在准备任务对话" /></div>
        </DelayedSkeleton>}>
          <ActivityDiscussion activity={activity} spaceKey={spaceKey} namespace={namespace} authorized={authorized} readOnly={readOnly}
            open={discussionOpen} ask={ask} selection={selection} onModels={onModels} requestedMessage={requestedMessage} focusQuestionId={focusQuestionId} onFocusHandled={setFocusQuestionId}
            artifacts={artifacts} locateTool={locateTool} openCitation={openCitation} openArtifact={openArtifact} />
        </Suspense>}
      </ProductSidePanel>
    </div>
    <SelectionToolbar />
    <Dialog.Root open={!!fixedWork} onOpenChange={open => { if (!open) setFixedWork(null) }}>
      <Dialog.Portal>
        <Dialog.Overlay className="xj-confirm-overlay" />
        <Dialog.Content className="xj-confirm-dialog activity-submission-dialog">
          <Dialog.Title className="xj-confirm-title">{fixedWork?.name}</Dialog.Title>
          <Dialog.Description className="xj-confirm-description">固定作品版本 {fixedWork?.version.slice(0, 8)}</Dialog.Description>
          <pre className="teaching-tool-excerpt">{fixedWork?.text}</pre>
          <Dialog.Close className="ws-btn">关闭</Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {!discussionOpen && pendingQuestion && <GuidancePresentation item={{ id: pendingQuestion.questionId, content: { kind: 'text', text: waitText }, target: () => ask.current,
      actions: [{ id: 'respond', label: '回应 Agent', primary: true }] }} onAction={() => { pinDiscussion(); setFocusQuestionId(pendingQuestion.questionId) }} />}


  </div>
}
