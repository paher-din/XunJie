import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type UIEvent } from 'react'
import { sessionConversationEntry } from './conversation-entry'
import { AgentEmptyState, ChatViewport, SendFlight, captureSendFlightSource, type SendFlightSource, type UserMessageSendState } from '@xunjie/ui/chat'
import { Button } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import { teacherCourseChatInputContextSchema, teacherHomeChatInputContextSchema, teacherAttachmentSchema, teacherSkillSelections, teacherDesignPrefillSchema, teacherMessageFields, teacherMessageReferenceLabels, type TeacherMessageFieldReference,
  type TeacherDesignPrefill, type TeacherReviewFeedback } from '@xunjie/contracts/teacher-agent'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { agentInputReceiptSchema, type AgentInput } from '@xunjie/contracts/agent-runtime'
import { pluginReferencesSchema } from '@xunjie/contracts/agent-plugins'
import { modelMessageImagesSchema, type ModelMessageImage } from '@xunjie/contracts/model-connections'
import { sessionMessageAttachmentNames } from '@xunjie/contracts/session-materials'
import type { ModelSelectionController } from './ModelSelection'
import { useAgentModelPicker } from './AgentModelPicker'
import { AgentSessionRequestError, AgentSessionsClient, SessionOutbox, type InitialSessionRead } from './agent-sessions'
import { teacherConversationCache } from './agent-conversation-cache'
import { useAgentSession, sessionError } from './useAgentSession'
import { ConversationUserMessage, TeacherReviewNavigationContext } from './ConversationUserMessage'
import { readTeacherTask, readTeacherTaskPage, TeacherTaskResults } from './TeacherTaskResults'
import { CONVERSATION_SKELETON_CLASS, ConversationSkeleton } from './ConversationSkeleton'
import { SkeletonSwap } from '../components/SkeletonGate'
import { toolFailed, toolResultData } from './workspace-conversation'
import { readSessionMaterial, readSessionPresentationOriginal, type SessionMaterialUpload } from './session-materials'
import { downloadPreviewFile } from './file-preview/native-open-client'
import { useSessionAttachments } from './useSessionAttachments'
import { clearStoredComposerDraft, migrateComposerDraft, teacherTargetKey, useSessionDraft, type SessionDraftValue, type TeacherDraftTarget } from './session-drafts'
import { IMAGE_MODEL_HINT, loadAgentImagePreview } from '../reliable-workspace/agent-images'
import { ProductPromptInput, ProductComposerDock } from './ProductPromptInput'
import { teacherPromptReferenceItems } from './TeacherPromptReferences'
import { usePluginCatalog, type DraftPlugins } from './plugins'
import { CourseComponentResult, CourseComponentStage } from './CourseComponentResult'
import { supportsComponentContracts, supportsCourseComponentPlanning, supportsCourseComponentRevisions } from '@xunjie/contracts/course-component-design'
import { ComponentPluginSetup, isBundledComponentPluginOutdated } from './ComponentPluginSetup'
import { sessionComposerActions } from './session-composer'
import { useSessionDraftSkills, sessionSkillResetKey, consumeSessionSkillSelection } from './session-draft-skills'
import { sessionSkillStateSchema } from '@xunjie/contracts/agent-skills'
import { useConversationScroll, type ConversationScrollPosition } from './conversation-scroll'
import { useAgentInteraction } from './AgentInteraction'
import { useClosingQuestion } from './useClosingQuestion'
import { takeHomeSend } from './home-send'
import './product-agent.css'
import './conversation-empty-state.css'
import type { CitationRecord } from '@xunjie/ui/chat'
import { parseExperimentReference, type ExperimentReference } from './experiment-reference'
import { coursePdfCitationSourceSchema, learningReferenceSchema, workspaceMessageSourceSchema, type WorkspaceMessageSource } from '@xunjie/contracts/student-learning'
import { z } from 'zod'

export interface CourseCitationLocation {
  releaseId: string; materialId: string; materialSha256: string
  sourceId?: string; identity?: Pick<SpaceIdentity, 'environmentId' | 'spaceId' | 'principalId' | 'kind'>
  contentDigest?: string; from?: number; to?: number; page?: number
  pdfReading?: z.infer<typeof coursePdfCitationSourceSchema>
}

export type CourseCitationDocument = { name: string; text: string } | { name: string; pdf: Blob; page: number }
type MessageAttachments = { attachmentNames: string[]; imageReferences: ModelMessageImage[]; teacherReferenceLabels?: string[];
  teacherMessageFields?: TeacherMessageFieldReference[]; teacherReviewFeedback?: TeacherReviewFeedback }
export type AcceptedFirstMessage = { scope: string; sessionId: string; inputId: string; requestId: string; text: string; title: string | null } & MessageAttachments

function messageAttachments({ context, sessionId }: Pick<AgentInput, 'context' | 'sessionId'>): MessageAttachments {
  return {
    attachmentNames: sessionMessageAttachmentNames(context, sessionId),
    imageReferences: modelMessageImagesSchema.safeParse(context.messageImages).data ?? [],
    teacherReferenceLabels: teacherMessageReferenceLabels(context),
    teacherMessageFields: teacherMessageFields(context),
    teacherReviewFeedback: teacherCourseChatInputContextSchema.safeParse(context).data?.teacherReviewFeedback,
  }
}

const SessionConversation = sessionConversationEntry.Page
const SessionQuestionBox = lazy(() => import('./SessionQuestion').then(module => ({ default: module.SessionQuestionBox })))
const Markdown = lazy(() => import('@xunjie/ui/chat/markdown').then(module => ({ default: module.Markdown })))

function CoursePdfOriginal({ pdf, page }: { pdf: Blob; page: number }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const original = URL.createObjectURL(pdf)
    setUrl(original)
    return () => URL.revokeObjectURL(original)
  }, [pdf])
  return url ? <a href={url + '#page=' + page} target="_blank" rel="noopener noreferrer">打开 PDF 第 {page} 页</a> : null
}

function inputTargetKey(context: AgentInput['context']) {
  const data = teacherCourseChatInputContextSchema.safeParse(context).data
  return teacherTargetKey(data?.componentStageId ? { kind: 'component-stage', toolCallId: data.componentStageId }
    : data?.componentRevisionId ? { kind: 'component', toolCallId: data.componentRevisionId } : data?.teacherTarget)
}

function teacherExcerpt(value: unknown) {
  return value && typeof value === 'object' && 'text' in value && typeof value.text === 'string' ? value.text : ''
}

function fixedTeacherTarget({ title: _title, ...target }: TeacherTaskReferenceTarget) { return target }
function sameTeacherTask(a?: SessionDraftValue['teacherTarget'], b?: SessionDraftValue['teacherTarget']) {
  if (!a || !b) return false
  return a.kind === 'draft' ? b.kind === 'draft' && b.draftId === a.draftId
    : a.kind === 'release' && b.kind === 'release' && b.taskId === a.taskId
}

export interface TeacherReviewSend {
  requestId: string; text: string; target?: TeacherDraftTarget; feedback: TeacherReviewFeedback; sessionId?: string
}
export type TeacherReviewSender = (command: TeacherReviewSend) => Promise<void>
export interface TeacherReviewOrigin { sessionId: string; taskKey?: string }
export interface TeacherReviewJump { prefillId: string; changeId?: string; sequence: number }

export interface ComponentDesignContext {
  sessionKey: string
  workspace: NonNullable<z.infer<typeof teacherCourseChatInputContextSchema>['componentWorkspace']>
  onTry?(bundle: import('@xunjie/contracts/components').ComponentImport, savedId?: string): void
}

type TeacherTaskReferenceTarget = TeacherDraftTarget
export interface TeacherAgentSeed {
  text: string
  target?: TeacherDraftTarget
  fields?: SessionDraftValue['teacherFields']
}
const teacherDesignLinkSchema = z.object({ draftId: z.uuid(), taskId: z.uuid().optional(), courseId: z.uuid(),
  previewId: z.uuid().optional(), requestId: z.uuid().optional(), revision: z.number().int().positive().optional(),
  beforeRevision: z.number().int().positive().optional(),
  status: z.string().optional() })
export type TeacherDesignLink = z.infer<typeof teacherDesignLinkSchema>

type PostedMessage = Pick<AgentInput, 'sessionId' | 'requestId' | 'text' | 'context'> & { at: string; first: boolean; inputId?: string; state?: UserMessageSendState }
type SendFlightState = { requestId: string; source: SendFlightSource }

export function ProductAgent({ identity, spaceKey, namespace, sessionId, session: directorySession, initialRead, studentDirectoryLoading, acceptedFirstMessage, onSession, onWorkspace, onWorkspaceCreated,
  onSettings, selection, readOnly, viewActive = true, onOpenCourseMaterial, onWorkspaceMessage, onOpenScheduledTask, teacher, teacherHome, componentDesign, onOpenComponentDesigner, onOpenTeacherSource, directoryPending, directoryError, onRetryDirectory, onNewConversation, scrollMemory }: {
  identity: SpaceIdentity; spaceKey: string; namespace: string; sessionId?: string; session?: AgentSession
  initialRead?: InitialSessionRead; studentDirectoryLoading?: boolean
  acceptedFirstMessage?: AcceptedFirstMessage
  onSession(session: AgentSession, firstMessage?: AcceptedFirstMessage): void
  onWorkspace?(activityId: string, source?: Record<string, unknown>): void; onWorkspaceCreated?(): void
  onSettings(): void; selection: ModelSelectionController; readOnly: boolean; viewActive?: boolean
  teacher?: { componentDesign?: ComponentDesignContext; onOpenComponentDesigner?(componentId: string): void; compact?: boolean; compactHistoryHost?: HTMLElement | null; courseId: string; taskKey?: string; target?: TeacherTaskReferenceTarget; tasks?: TeacherTaskReferenceTarget[]; seed: TeacherAgentSeed | null; onSeedApplied(): void; onOpenDesign?(link: TeacherDesignLink): void
    onOpenTask?(target: TeacherTaskReferenceTarget): void
    onOpenPrefill?(result: TeacherDesignPrefill, changeId?: string, origin?: TeacherReviewOrigin): void
    onLivePrefill?(result: TeacherDesignPrefill, origin: TeacherReviewOrigin, feedback?: TeacherReviewFeedback): boolean
    annotationSender?: MutableRefObject<TeacherReviewSender | null>
    visibleReviewIds?: ReadonlySet<string>
    onUndoDesign?(link: TeacherDesignLink, id: string): Promise<void>
    onDesignSaved?(link: TeacherDesignLink, toolCallId: string): void }
  /** The teacher's own cross-course conversation: teacher model rules, no course target. */
  teacherHome?: boolean
  componentDesign?: ComponentDesignContext
  onOpenComponentDesigner?: (componentId: string) => void
  onOpenTeacherSource?: (target: { courseId: string; taskId?: string; submissionId?: string }) => void
  directoryPending?: boolean; directoryError?: string; onRetryDirectory?(): void; onNewConversation?(): void
  /** 教师课程页签之间保留阅读位置；换课程时由父级换一个新的 ref。 */
  scrollMemory?: MutableRefObject<ConversationScrollPosition | null>
  onOpenCourseMaterial?: (source: CourseCitationLocation) => Promise<CourseCitationDocument>
  onWorkspaceMessage?: (source: WorkspaceMessageSource) => Promise<void>
  onOpenScheduledTask?: (taskId: string) => void
}) {
  const homeScene = teacherHome === true
  const activeComponentDesign = componentDesign ?? teacher?.componentDesign
  const openComponentDesigner = onOpenComponentDesigner ?? teacher?.onOpenComponentDesigner
  const isTeacherScene = !!teacher || homeScene
  const pluginScenario = homeScene ? 'teacher-home-assistant' : teacher ? 'teacher-assistant' : 'student-assistant'
  const scope = JSON.stringify([namespace, spaceKey, identity.environmentId, identity.spaceId, identity.principalId,
    ...(teacher ? [teacher.courseId] : []), ...(activeComponentDesign ? [activeComponentDesign.sessionKey] : []), ...(teacher?.taskKey ? [teacher.taskKey] : []), ...(homeScene ? ['home'] : [])])
  const client = useMemo(() => new AgentSessionsClient({ identity, spaceKey, namespace,
    ...(teacher ? { teacherCourseId: teacher.courseId, teacherTaskKey: teacher.taskKey } : {}), ...(activeComponentDesign ? { componentSessionKey: activeComponentDesign.sessionKey } : {}), ...(homeScene ? { teacherHome: true } : {}) }), [scope])
  const imageLoader = useCallback((image: ModelMessageImage) => sessionId
    ? loadAgentImagePreview(client.scope, client.subject, sessionId, image) : Promise.resolve(''), [client, sessionId])
  const outbox = useMemo(() => new SessionOutbox(client), [client])
  const [metadata, setMetadata] = useState<AgentSession | null>(null)
  const ownMetadata = directorySession?.sessionId === sessionId ? directorySession : metadata?.sessionId === sessionId ? metadata : null
  const writable = !readOnly && (!sessionId || !!ownMetadata && !ownMetadata.archived && !ownMetadata.deleted)
  const layoutRef = useRef<HTMLDivElement>(null)
  const { scroller: scroll, atBottom, onScroll, onJump, backToBottom, pauseFollowing, restore } = useConversationScroll(viewActive)
  const sessionRef = useRef(sessionId); sessionRef.current = sessionId
  const rememberScroll = useCallback(() => {
    const element = scroll.current, id = sessionRef.current
    if (!scrollMemory || !id || !element) return
    scrollMemory.current = { sessionId: id, top: element.scrollTop,
      atBottom: element.scrollHeight - element.clientHeight - element.scrollTop < 64 }
  }, [scrollMemory, scroll])
  const handleScroll = (event: UIEvent<HTMLDivElement>) => { onScroll(event); rememberScroll() }
  useEffect(() => () => rememberScroll(), [rememberScroll])
  const picker = useAgentModelPicker(selection)
  /** 运行中发送方式与设置页同一个偏好：引导进当前轮，排队等本轮结束后再进下一轮。 */
  const interaction = useAgentInteraction(identity, spaceKey, namespace, writable, viewActive)
  const skills = useSessionDraftSkills(identity, spaceKey, namespace, sessionId, homeScene ? null : teacher?.courseId, homeScene)
  const pluginCatalog = usePluginCatalog({ identity, spaceKey, namespace, teacher: isTeacherScene }, viewActive)
  const selectSkills = useCallback(async (id: string, input: { requestId: string; context: Record<string, unknown> }) => {
    if (!Array.isArray(input.context.skills) || input.context.skills.length === 0) return
    sessionSkillStateSchema.parse(await client.request(id + '/skills/select', { requestId: input.requestId, skills: input.context.skills }))
  }, [client])
  const clearSkills = useCallback(async (id: string, input: { requestId: string }) => {
    sessionSkillStateSchema.parse(await client.request(id + '/skills/select', { requestId: input.requestId, skills: [] }))
  }, [client])
  const canUseModel = !isTeacherScene || !!selection.selection?.selected && !selection.stale
  const draftKey = 'xj.agent-draft.' + scope + '.' + (sessionId ?? 'new')
  const composer = useSessionDraft(client.scope, sessionId, 'composer', { text: '', editing: true, expectedVersion: 1 }, draftKey)
  const plugins: DraftPlugins = {
    catalog: pluginCatalog,
    options: pluginCatalog.entries.filter(({ enabled, manifest }) =>
      enabled && manifest.scenarios.includes(pluginScenario)),
    selected: composer.value.pluginRefs ?? [],
    choose(refs) { void composer.change({ ...composer.latest(), pluginRefs: refs }).catch(() => {}) },
  }
  const text = composer.value.text
  const draftTarget = composer.value.teacherTarget
  const componentTarget = draftTarget?.kind === 'component' || draftTarget?.kind === 'component-stage' ? draftTarget : undefined
  const componentPlugin = plugins.options.find(({ manifest }) => manifest.id === 'teacher-component-design' &&
    (activeComponentDesign ? supportsComponentContracts : draftTarget?.kind === 'component-stage' ? supportsCourseComponentPlanning : supportsCourseComponentRevisions)(manifest.version))?.manifest
  const otherPlugins = plugins.selected.filter(ref => ref.pluginId !== 'teacher-component-design')
  const composerPlugins = (componentTarget || activeComponentDesign) && componentPlugin ? {
    ...plugins, selected: [...otherPlugins, { pluginId: componentPlugin.id, version: componentPlugin.version }],
    choose(refs: typeof plugins.selected) {
      plugins.choose(refs)
      if (!refs.some(ref => ref.pluginId === componentPlugin.id))
        void composer.change({ ...composer.latest(), teacherTarget: undefined }).catch(() => {})
    },
  } : plugins
  const selectedTeacherTarget = teacher?.target ?? (draftTarget?.kind === 'draft' || draftTarget?.kind === 'release' ? draftTarget : undefined)
  const [working, setBusy] = useState(false), [error, setError] = useState('')
  // 带着首页首问进场时，completeStart 会在挂载后立刻跑；第一帧就按“发送中”算，
  // 否则「原问题已保留」的待核对提示会闪一下，再被真正的发送状态盖掉。
  const [sending, setSending] = useState(() => !sessionId && !!outbox.start())
  const busy = working || sending
  const attachments = useSessionAttachments({ client, sessionId, scope, viewActive, writable, busy, setBusy, setError, composer, skills, onSession })
  const { uploads, images, uploadsPending, attaching, clearSentAttachments } = attachments
  const needsImageModel = images.length > 0 && !picker.supportsImages
  const sideRequests = useRef(new Set<string>())
  const sideInputs = useRef(new Map<string, { sessionId: string; feedback?: TeacherReviewFeedback }>())
  const shownPrefills = useRef(new Set<string>())
  const clearDeliveredDraft = async (input: AgentInput, inputId: string) => {
    const feedback = teacherCourseChatInputContextSchema.safeParse(input.context).data?.teacherReviewFeedback
    if (sideRequests.current.delete(input.requestId)) sideInputs.current.set(inputId, { sessionId: input.sessionId, feedback })
    if (feedback) {
      if (alive.current && route.current === viewKey) settlePosted(input.requestId, inputId)
      return
    }
    clearSentAttachments(input.sessionId, input.context)
    const sentPlugins = pluginReferencesSchema.safeParse(input.context.pluginRefs).data
    const target = inputTargetKey(input.context)
    if (!alive.current || route.current !== viewKey) {
      await clearStoredComposerDraft(client.scope, input.sessionId, input.text, target, sentPlugins)
      return
    }
    settlePosted(input.requestId, inputId)
    setError('')
    const current = composer.latest()
    if (teacher && current.text === input.text && teacherTargetKey(current.teacherTarget) === target) {
      const context = teacherCourseChatInputContextSchema.safeParse(input.context)
      const sent = context.success ? teacherSkillSelections(context.data) : []
      // 这条消息已经带走了当时选中的 Skills：草稿里还留着同一组才清空，之后又加了技能就保留。
      if (sent.length && skills.selected.length && skills.selected.every(item =>
        sent.some(other => other.skillId === item.skillId && other.version === item.version))) skills.choose([])
    } else if (homeScene) {
      const context = teacherHomeChatInputContextSchema.safeParse(input.context)
      if (!context.success || teacherTargetKey(current.teacherTarget) !== inputTargetKey(input.context)) return
    }
    await composer.clearIfMatches(input.text, target, sentPlugins)
  }
  const controller = useAgentSession(client, sessionId, writable, viewActive,
    { ready: composer.ready, delivered: clearDeliveredDraft },
    isTeacherScene ? teacherConversationCache : undefined, initialRead)
  // 教师课程页签回来时恢复上次阅读位置；换课程没有记忆，落到底部。只在这段会话第一次真正上屏时做一次。
  const presentedSession = useRef<string | null>(null)
  const settleTimers = useRef<number[]>([])
  const sendStateTimers = useRef(new Map<string, number>())
  useEffect(() => () => {
    for (const timer of settleTimers.current) window.clearTimeout(timer)
    for (const timer of sendStateTimers.current.values()) window.clearTimeout(timer)
    sendStateTimers.current.clear()
  }, [])
  const [renderedSession, setRenderedSession] = useState<string>()
  useEffect(() => {
    if (sessionId) void sessionConversationEntry.preload().catch(() => {})
    else { presentedSession.current = null; setRenderedSession(undefined) }
  }, [sessionId])
  const controls = sessionComposerActions(controller, !writable)
  const pendingQuestion = controller.pendingQuestion
  useEffect(() => {
    if (!teacher?.onDesignSaved) return
    for (const tool of controller.conversation?.tools ?? []) {
      if (tool.name !== 'save_task_design' && tool.name !== 'read_course_task') continue
      const saved = teacherDesignLinkSchema.safeParse(toolResultData(tool))
      if (saved.success && saved.data.status === 'saved' && saved.data.courseId === teacher.courseId)
        teacher.onDesignSaved(saved.data, tool.toolCallId)
    }
  }, [controller.conversation?.tools, teacher])
  useEffect(() => {
    if (!teacher?.compact || !teacher.onLivePrefill || !viewActive || !sessionId) return
    const conversation = controller.conversation
    for (const tool of conversation?.tools ?? []) {
      if (tool.state !== 'closed' || toolFailed(tool) || shownPrefills.current.has(tool.toolCallId)
        || !['prefill_task_design', 'save_task_design'].includes(tool.name)) continue
      const source = tool.inputId && sideInputs.current.get(tool.inputId)
      if (!source || source.sessionId !== sessionId
        || !conversation?.turns.some(turn => turn.turnId === tool.turnId && turn.state === 'completed')) continue
      const result = teacherDesignPrefillSchema.safeParse(toolResultData(tool)).data
      if (!result || result.courseId !== teacher.courseId) continue
      shownPrefills.current.add(tool.toolCallId)
      if (teacher.onLivePrefill(result, { sessionId, taskKey: teacher.taskKey }, source.feedback)) break
    }
  }, [controller.conversation, teacher, viewActive, sessionId])
  const closingQuestion = useClosingQuestion(pendingQuestion)
  const appliedSeed = useRef<TeacherAgentSeed | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const seed = teacher?.seed
    if (!composer.ready || !seed || appliedSeed.current === seed) return
    appliedSeed.current = seed
    if (directoryPending) onNewConversation?.()
    const draft = composer.latest()
    const fieldValues = new Map([...(draft.teacherFields ?? []), ...(seed.fields ?? [])].map(field => [field.field, field]))
    void composer.change({ ...draft, text: [draft.text, seed.text].filter(Boolean).join('\n'),
      teacherTarget: seed.target ?? draft.teacherTarget, teacherFields: [...fieldValues.values()] }).catch(() => {})
    teacher.onSeedApplied()
    inputRef.current?.focus({ preventScroll: true })
  }, [composer.ready, teacher, directoryPending, onNewConversation])
  const [posted, setPosted] = useState<PostedMessage[]>([])
  // Queued (deferred) inputs have no bubble of their own: they are shown by the composer queue notice,
  // so the optimistic bubble must step aside as soon as the receipt names them.
  const alreadyPresented = useMemo(() => new Set([
    ...controller.conversation?.messages.map(message => message.inputId) ?? [],
    ...controller.conversation?.inputs.filter(input => input.state === 'deferred').map(input => input.inputId) ?? [],
  ]), [controller.conversation?.messages, controller.conversation?.inputs])
  const [pending, setPending] = useState(() => sessionId ? null : outbox.start())
  // 首页发送留下的正文快照：首帧就把它变成首条消息的接力层，
  // 目标气泡从第一帧起隐藏，避免“先在对话页出现，再倒回去飞”。
  const [homeArrival] = useState(() => pending ? takeHomeSend(pending.input.text) : null)
  const [sendFlight, setSendFlight] = useState<SendFlightState | null>(() =>
    homeArrival && pending ? { requestId: pending.input.requestId, source: homeArrival } : null)
  const [sendFlightInputId, setSendFlightInputId] = useState<string>()
  // 首页接力在首帧就有值，ref 必须和 state 同源，否则回执到达时会被当成“没有接力”直接落位。
  const sendFlightRef = useRef<SendFlightState | null>(sendFlight)
  const deferredSettles = useRef(new Map<string, string>())
  const holdSentState = (requestId: string) => {
    const previous = sendStateTimers.current.get(requestId)
    if (previous !== undefined) window.clearTimeout(previous)
    const timer = window.setTimeout(() => {
      setPosted(items => items.map(item => item.requestId === requestId && item.state === 'sent'
        ? { ...item, state: undefined } : item))
      sendStateTimers.current.delete(requestId)
    }, 1200)
    sendStateTimers.current.set(requestId, timer)
  }
  const showPosted = ({ sessionId, requestId, text, context }: Pick<AgentInput, 'sessionId' | 'requestId' | 'text' | 'context'>, first = false) =>
    setPosted(items => [...items, { sessionId, requestId, text, context, at: new Date().toISOString(), first, state: 'sending' }])
  const settlePostedNow = (requestId: string, inputId?: string) => {
    if (!inputId) {
      const timer = sendStateTimers.current.get(requestId)
      if (timer !== undefined) window.clearTimeout(timer)
      sendStateTimers.current.delete(requestId)
      setPosted(items => items.filter(item => item.requestId !== requestId))
      return
    }
    setPosted(items => items.map(item => item.requestId === requestId
      ? { ...item, inputId, state: 'sent' } : item))
    holdSentState(requestId)
  }
  const settlePosted = (requestId: string, inputId?: string) => {
    // 回执可能在飞行途中到达。这时只把 inputId 记下来并隐藏真实消息，
    // 不结算乐观气泡；交接等接力层自己落位后再做。
    if (inputId && sendFlightRef.current?.requestId === requestId) {
      deferredSettles.current.set(requestId, inputId)
      // 真实消息一旦挂进会话树就先藏起来，不能让乐观气泡和它同时出现。
      setSendFlightInputId(inputId)
      return
    }
    settlePostedNow(requestId, inputId)
  }
  const startSendFlight = (flight: SendFlightState) => {
    sendFlightRef.current = flight
    setSendFlight(flight)
  }
  const clearSendFlight = (requestId: string) => {
    if (sendFlightRef.current?.requestId !== requestId) return
    sendFlightRef.current = null
    deferredSettles.current.delete(requestId)
    setSendFlight(null)
    setSendFlightInputId(undefined)
  }
  const resetSendFlight = () => {
    sendFlightRef.current = null
    deferredSettles.current.clear()
    setSendFlight(null)
    setSendFlightInputId(undefined)
  }
  const finishSendFlight = (requestId: string) => {
    if (sendFlightRef.current?.requestId !== requestId) return
    const inputId = deferredSettles.current.get(requestId)
    deferredSettles.current.delete(requestId)
    sendFlightRef.current = null
    // SendFlight 已经在同一帧把目标节点的 is-send-flight 摘掉并清空副本，
    // 这里只需撤掉浮层状态。不再改 <html> 的全局 class，也不再多等两帧。
    setSendFlight(null)
    setSendFlightInputId(undefined)
    if (inputId) settlePostedNow(requestId, inputId)
  }
  const unconfirmPosted = (requestId: string) => {
    const timer = sendStateTimers.current.get(requestId)
    if (timer !== undefined) window.clearTimeout(timer)
    sendStateTimers.current.delete(requestId)
    setPosted(items => items.map(item => item.requestId === requestId
      ? { ...item, state: 'unconfirmed' } : item))
  }
  const [experiment, setExperiment] = useState<ExperimentReference | null>(null)
  const experimentKey = 'xj.agent-experiment.' + namespace
  const loadedExperiment = useRef('')
  const [reading, setReading] = useState<{ name: string; text: string; images: string[]; record?: SessionMaterialUpload; page: number; pageCount: number } | null>(null)
  const [courseReading, setCourseReading] = useState<CourseCitationDocument | null>(null)
  const courseRead = useRef(0)
  const [completedFirstMessage, setCompletedFirstMessage] = useState<AcceptedFirstMessage>()
  const viewKey = scope + ':' + sessionId
  const route = useRef(viewKey); route.current = viewKey
  const alive = useRef(true)
  const startingKey = useRef<string | null>(null)
  const resettingSkills = useRef<string | null>(null)
  const submission = useRef<string | null>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    courseRead.current++
    setReading(null); setCourseReading(null)
    setMetadata(null); setBusy(false); setSending(!sessionId && !!outbox.start()); setError('')
    setPending(sessionId ? null : outbox.start()); setCompletedFirstMessage(undefined)
    // 首条消息被接受时 sessionId 会在接力途中从 undefined 变成真实会话；
    // 这里不能顺手清空接力，否则目标消息刚落位就被旧 effect 抹掉。接力有自己的完成/失败清理。
    setPosted(items => items.filter(item => item.sessionId === sessionId))
    if (!teacher && !sessionId) backToBottom()
  }, [draftKey, client, sessionId])
  useEffect(() => {
    if (!sessionId || directorySession?.sessionId === sessionId) return
    let live = true
    const read = () => { void client.read(sessionId).then(value => { if (live) setMetadata(value) }).catch(cause => { if (live) setError(sessionError(cause)) }) }
    // A fast directory supplies the same metadata. A slow sidebar must not hold the input disabled.
    const timer = studentDirectoryLoading ? window.setTimeout(read, 200) : undefined
    if (timer === undefined) read()
    return () => { live = false; window.clearTimeout(timer) }
  }, [client, sessionId, directorySession?.sessionId, studentDirectoryLoading])
  useEffect(() => {
    const flight = sendFlightRef.current?.requestId
    if (posted.some(item => item.inputId && alreadyPresented.has(item.inputId) && item.requestId !== flight))
      setPosted(items => items.filter(item => !item.inputId || !alreadyPresented.has(item.inputId) || item.requestId === flight))
  }, [alreadyPresented, posted])
  useEffect(() => {
    if (teacher || !composer.ready || loadedExperiment.current === viewKey) return
    loadedExperiment.current = viewKey
    try {
      const value = parseExperimentReference(JSON.parse(sessionStorage.getItem(experimentKey) ?? 'null'))
      setExperiment(value)
      if (value && !composer.latest().text.trim()) void composer.change({ ...composer.latest(), text: value.question }).catch(() => {})
    } catch { setExperiment(null); sessionStorage.removeItem(experimentKey) }
  }, [viewKey, composer.ready])
  useEffect(() => {
    if (!sessionId) return
    const key = sessionSkillResetKey(client.scope, sessionId), raw = localStorage.getItem(key)
    if (!raw) return
    let pending: { requestId: string; turnId: string }
    try {
      const value = JSON.parse(raw) as { requestId?: unknown; turnId?: unknown }
      if (typeof value.requestId !== 'string' || typeof value.turnId !== 'string') throw new Error('invalid')
      pending = { requestId: value.requestId, turnId: value.turnId }
    } catch {
      localStorage.removeItem(key)
      return
    }
    const turn = controller.conversation?.turns.find(item => item.turnId === pending.turnId)
    if (!turn || turn.state === 'active' || resettingSkills.current === raw) return
    resettingSkills.current = raw
    void clearSkills(sessionId, { requestId: pending.requestId }).then(() => {
      if (localStorage.getItem(key) === raw) localStorage.removeItem(key)
      skills.reload()
    }).catch(cause => {
      if (alive.current && route.current === viewKey) setError(sessionError(cause))
    }).finally(() => {
      if (resettingSkills.current === raw) resettingSkills.current = null
    })
  }, [sessionId, controller.conversation?.turns, client.scope, clearSkills, skills.reload, viewKey])
  useEffect(() => { if (directorySession && directorySession.sessionId === sessionId) setMetadata(directorySession) }, [directorySession, sessionId])
  const completeStart = useCallback(async () => {
    const original = outbox.start()
    if (!original || startingKey.current === viewKey) return
    startingKey.current = viewKey
    setSending(true)
    showPosted(original.input, true)
    try {
      const value = await outbox.deliverStart(original, async () => {
        const originalTarget = inputTargetKey(original.input.context)
        const sent = pluginReferencesSchema.safeParse(original.input.context.pluginRefs).data
        if (!alive.current || route.current !== viewKey)
          await clearStoredComposerDraft(client.scope, undefined, original.input.text, originalTarget, sent)
        else await composer.clearIfMatches(original.input.text, originalTarget, sent)
      })
      if (sideRequests.current.delete(original.input.requestId))
        sideInputs.current.set(value.receipt.inputId, { sessionId: value.session.sessionId })
      settlePosted(original.input.requestId, value.receipt.inputId)
      // 排队输入不会在消息面板生成气泡，飞行层不能停在没有落点的位置。
      if (value.receipt.state === 'deferred') clearSendFlight(original.input.requestId)
      if (alive.current && route.current === viewKey) setPending(null)
      if (experiment) { sessionStorage.removeItem(experimentKey); setExperiment(null) }
      if (alive.current && route.current === viewKey && !sessionId) {
        const message = { scope: client.scope, sessionId: value.session.sessionId, inputId: value.receipt.inputId,
          requestId: original.input.requestId, text: original.input.text, title: value.session.title, ...messageAttachments(original.input) }
        setCompletedFirstMessage(message)
        setPending(null)
        if (Array.isArray(original.input.context.skills) && original.input.context.skills.length) {
          consumeSessionSkillSelection({ identity, spaceKey, namespace, nextSessionId: value.session.sessionId,
            clientScope: client.scope, turnId: value.receipt.turnId })
          skills.choose([])
        }
        if (teacher) {
          const sentContext = teacherCourseChatInputContextSchema.safeParse(original.input.context)
          if (sentContext.success && teacherSkillSelections(sentContext.data).length) skills.choose([])
        }
        const nextDraft = composer.latest()
        const retained = nextDraft.text || nextDraft.pluginRefs?.length || nextDraft.teacherFields?.length
          || nextDraft.teacherTaskReferences?.length || nextDraft.teacherTarget
          ? migrateComposerDraft(client.scope, value.session.sessionId, nextDraft).then(async migrated => {
            if (migrated) await clearStoredComposerDraft(client.scope, undefined, nextDraft.text,
              teacherTargetKey(nextDraft.teacherTarget), nextDraft.pluginRefs)
          }) : Promise.resolve()
        onSession(value.session, message)
        await retained
      }
    } catch (cause) {
      clearSendFlight(original.input.requestId)
      settlePosted(original.input.requestId)
      if (cause instanceof AgentSessionRequestError && cause.rejected) {
        outbox.discardStart(original.input.requestId)
        if (alive.current && route.current === viewKey) setPending(null)
      }
      if (alive.current && route.current === viewKey) setError(outbox.start()
        ? '发送结果尚未确认，已保留正文和原请求。' : sessionError(cause))
      skills.restoreVisible?.()
    } finally {
      if (startingKey.current === viewKey) startingKey.current = null
      if (alive.current && route.current === viewKey) setSending(false)
    }
  }, [outbox, draftKey, onSession, identity, spaceKey, namespace, client.scope, skills.choose, experiment, experimentKey, teacher])
  useEffect(() => { if (!sessionId && !readOnly && composer.ready) void completeStart() }, [client, sessionId, readOnly, composer.ready])
  const send = async () => {
    if (!canSend || attaching.current || submission.current === viewKey) return
    submission.current = viewKey
    setError(''); setSending(true)
    // The co-creation panel is compact and can resize during this handoff. Keep
    // the real message in its final row instead of hiding it behind a moving clone.
    const flightSource = activeComponentDesign ? null : captureSendFlightSource(layoutRef.current, new Map(attachments.files.items.map(item =>
      [item.id, item.attachmentKind === 'image' || item.src ? 'image' as const : 'file' as const])))
    const selectedSkills = [...skills.selected]
    const pluginRefs = [...composerPlugins.selected]
    let requestId: string | undefined
    if (selectedSkills.length) skills.consumeVisible?.()
    try {
      const target = componentTarget ?? selectedTeacherTarget
      if (target && teacherTargetKey(composer.value.teacherTarget) !== teacherTargetKey(target))
        await composer.change({ ...composer.latest(), teacherTarget: target })
      const materials = attachments.references
      const attachmentNames = attachments.attachmentNames.slice(0, 64)
      const display = attachmentNames.length ? { attachmentNames } : {}
      const componentContext = {
        ...(componentTarget?.kind === 'component-stage' ? { componentStageId: componentTarget.toolCallId }
          : componentTarget?.kind === 'component' ? { componentRevisionId: componentTarget.toolCallId } : {}),
        ...(activeComponentDesign ? { componentWorkspace: activeComponentDesign.workspace } : {}),
      }
      const context = homeScene ? teacherHomeChatInputContextSchema.parse({
        ...componentContext,
        ...(selectedSkills.length ? { skills: selectedSkills } : {}),
        ...(pluginRefs.length ? { pluginRefs } : {}),
        ...(materials.length ? { materials: materials.map(item => teacherAttachmentSchema.parse(item)) } : {}),
        ...(images.length ? { messageImages: images } : {}),
        ...display,
      }) : teacher ? teacherCourseChatInputContextSchema.parse({
        ...componentContext,
        ...(selectedTeacherTarget && !componentTarget ? { teacherTarget: fixedTeacherTarget(selectedTeacherTarget),
          teacherTargetTitle: selectedTeacherTarget.title.slice(0, 240) } : {}),
        ...(composer.value.teacherTaskReferences?.length ? { teacherTaskReferences: composer.value.teacherTaskReferences
          .map(item => ({ target: fixedTeacherTarget(item), title: item.title.slice(0, 240) })) } : {}),
        ...(selectedSkills.length ? { teacherSkills: selectedSkills } : {}),
        ...(pluginRefs.length ? { pluginRefs } : {}),
        ...(composer.value.teacherFields?.length ? { teacherFields: composer.value.teacherFields } : {}),
        ...(materials.length ? { materials: materials.map(item => teacherAttachmentSchema.parse(item)) } : {}),
        ...(images.length ? { messageImages: images } : {}),
        ...display,
      }) : { skills: selectedSkills, ...(pluginRefs.length ? { pluginRefs } : {}), ...(images.length ? { messageImages: images } : {}), materials, ...display,
        ...(experiment ? { experimentReferences: [{ activityId: experiment.activityId, requestId: experiment.requestId,
          executionRef: experiment.executionRef, inputDigest: experiment.inputDigest, label: experiment.label,
          source: experiment.source }] } : {}) }
      const inputContext = JSON.parse(JSON.stringify(context)) as AgentInput['context']
      if (!sessionId) {
        const value = outbox.begin(text, inputContext)
        requestId = value.input.requestId
        if (teacher?.compact) sideRequests.current.add(requestId)
        setPending(value)
        if (flightSource) { startSendFlight({ requestId, source: flightSource }) } else resetSendFlight()
        // 其他入口沿用原来的首问接力；共创直接显示原位气泡，不必等动画帧。
        if (!activeComponentDesign) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        await completeStart()
      } else {
        requestId = crypto.randomUUID()
        if (teacher?.compact) sideRequests.current.add(requestId)
        if (flightSource) { startSendFlight({ requestId, source: flightSource }) } else resetSendFlight()
        showPosted({ requestId, sessionId, text, context: inputContext })
        if (!teacher) {
          // Student skill selection has a separate receipt. Keep that selection and the draft recoverable until submission.
          const selectionKey = 'xj.session-skill-selection.' + client.scope + ':' + sessionId
          const raw = localStorage.getItem(selectionKey)
          if (raw || selectedSkills.length) {
            await composer.protect()
            const choice = raw ? JSON.parse(raw) : { requestId: crypto.randomUUID(), context: { skills: selectedSkills } }
            localStorage.setItem(selectionKey, JSON.stringify(choice))
            await selectSkills(sessionId, choice)
            localStorage.removeItem(selectionKey)
          }
        }
        const receipt = agentInputReceiptSchema.parse(await controller.send(text, inputContext, requestId, interaction.mode))
        if (receipt.requestId !== requestId) settlePosted(requestId)
        if (receipt.state === 'deferred') clearSendFlight(requestId)
        if (alive.current && route.current === viewKey && experiment) { sessionStorage.removeItem(experimentKey); setExperiment(null) }
        if (selectedSkills.length) {
          if (!teacher) consumeSessionSkillSelection({ identity, spaceKey, namespace, currentSessionId: sessionId, nextSessionId: sessionId,
            clientScope: client.scope, turnId: receipt.turnId })
          if (alive.current && route.current === viewKey) skills.choose([])
        }
      }
    } catch (cause) {
      const retrying = sessionId ? outbox.pending(sessionId) : []
      if (requestId && !retrying.some(input => input.requestId === requestId)) {
        clearSendFlight(requestId)
        settlePosted(requestId)
      } else if (requestId) unconfirmPosted(requestId)
      if (alive.current && route.current === viewKey) {
        skills.restoreVisible?.()
        setError(retrying.length ? '发送结果尚未确认，已保留正文、附件和原请求。' : sessionError(cause))
      }
    }
    finally {
      if (submission.current === viewKey) submission.current = null
      if (alive.current && route.current === viewKey) setSending(false)
    }
  }
  async function retryPendingSend() {
    if (!sessionId || busy) return
    const ids = outbox.pending(sessionId).map(input => input.requestId)
    setBusy(true); setError('')
    try { await controller.replay() }
    finally {
      if (alive.current && route.current === viewKey) {
        const awaiting = outbox.pending(sessionId)
        setPosted(items => items.filter(item => !ids.includes(item.requestId) || !!item.inputId
          || awaiting.some(input => input.requestId === item.requestId)))
        setBusy(false)
      }
    }
  }
  async function openMaterial(record: SessionMaterialUpload, page = 1) {
    courseRead.current++
    setCourseReading(null)
    if (!sessionId) return
    setBusy(true)
    try { const value = await readSessionMaterial(client, sessionId, record, page)
      if (alive.current && route.current === viewKey) setReading({ ...value, record, name: record.input.name })
    } catch (cause) { if (alive.current && route.current === viewKey) setError(sessionError(cause)) }
    finally { if (alive.current && route.current === viewKey) setBusy(false) }
  }
  async function openCitation(item: CitationRecord) {
    courseRead.current++
    let source: Record<string, unknown> = item.citation.source as unknown as Record<string, unknown>
    if (teacher && source.kind === 'tool-call' &&
      ['read_course_task', 'list_design_materials', 'read_design_material'].includes(String(source.toolName))) {
      const tool = controller.conversation?.tools.find(entry => entry.toolCallId === source.toolCallId)
      const result = tool && toolResultData(tool)
      if (result && tool?.name === 'read_course_task' && typeof result.taskTitle === 'string') {
        const requirements = teacherExcerpt(result.requirements)
        const objectives = Array.isArray(result.objectives) ? result.objectives.filter(value => typeof value === 'string') : []
        setCourseReading({ name: result.taskTitle, text: [...objectives, requirements].filter(Boolean).join('\n\n') })
        return
      }
      if (result && tool?.name === 'read_design_material' && typeof result.title === 'string' && typeof result.text === 'string') {
        setCourseReading({ name: result.title, text: result.text })
        return
      }
      if (result && (tool?.name === 'list_design_materials' || tool?.name === 'read_design_material') && Array.isArray(result.materials)) {
        const titles = result.materials.flatMap(material => material && typeof material === 'object'
          && 'title' in material && typeof material.title === 'string' ? [material.title] : [])
        setCourseReading({ name: '公开材料列表', text: titles.join('\n\n') || '此版本未返回公开材料。' })
        return
      }
      toast.info('可在本轮的「思考与执行」中查看读取记录。')
      return
    }
    if (source.kind === 'tool-call' && source.source && typeof source.source === 'object' && !Array.isArray(source.source))
      source = source.source as Record<string, unknown>
    if (source.kind === 'workspace-message') {
      const fixed = workspaceMessageSourceSchema.safeParse(source)
      try {
        if (!fixed.success || !onWorkspaceMessage) throw new Error()
        await onWorkspaceMessage(fixed.data)
      } catch { toast.error('暂时无法打开这条原消息。消息可能已更改，或工作区当前不可访问。') }
      return
    }
    if (source.kind === 'experiment-reference' && typeof source.activityId === 'string') {
      const fixed = source.source
      if (fixed && typeof fixed === 'object' && !Array.isArray(fixed)) onWorkspace?.(source.activityId, fixed as Record<string, unknown>)
      else toast.error('这条实验出处没有可核对的原始位置。')
      return
    }
    if (source.kind === 'component' && typeof source.activityId === 'string') {
      onWorkspace?.(source.activityId, source)
      return
    }
    const parsedPdf = coursePdfCitationSourceSchema.safeParse(source)
    const pdfReading = parsedPdf.success ? parsedPdf.data : undefined
    if (pdfReading) source = pdfReading.reference
    if (source.kind === 'course-material' && typeof source.releaseId === 'string') {
      if (!onOpenCourseMaterial) { toast.error('课程资料入口当前不可用，固定出处仍保留。'); return }
      const parsed = learningReferenceSchema.safeParse(source)
      const ref = parsed.success ? parsed.data : null
      const materialId = ref?.objectId ?? source.materialId
      const materialSha256 = ref?.version ?? source.materialSha256
      if (typeof materialId !== 'string' || typeof materialSha256 !== 'string') { toast.error('课程出处缺少固定版本。'); return }
      const range = item.citation.range
      const from = range?.offset ?? range?.start
      const to = range?.end ?? (typeof from === 'number' && typeof range?.length === 'number' ? from + range.length : undefined)
      const target = range?.target
      const targetPages = target && typeof target === 'object' && !Array.isArray(target) ? target.pages : undefined
      const page = pdfReading?.page ?? range?.page ?? (Array.isArray(range?.pages) ? range.pages[0] : undefined)
        ?? (Array.isArray(targetPages) ? targetPages[0] : undefined) ?? source.page
      const read = ++courseRead.current
      const current = () => alive.current && route.current === viewKey && courseRead.current === read
      setReading(null)
      setCourseReading(null)
      try {
        const value = await onOpenCourseMaterial({ releaseId: source.releaseId, materialId, materialSha256,
          ...(pdfReading ? { pdfReading } : {}),
          ...(ref ? { sourceId: ref.sourceId, identity: ref.identity } : {}),
          ...(typeof source.contentDigest === 'string' ? { contentDigest: source.contentDigest } : {}),
          ...(typeof from === 'number' && typeof to === 'number' ? { from, to } : {}),
          ...(typeof page === 'number' && Number.isInteger(page) && page > 0 ? { page } : {}) })
        if (current()) setCourseReading(value)
      } catch { if (current()) toast.error('这份课程资料的固定版本当前无法读取，原出处仍保留。') }
      return
    }
    const objectId = typeof source.objectId === 'string' ? source.objectId
      : typeof source.documentId === 'string' ? source.documentId
        : typeof source.materialId === 'string' ? source.materialId : null
    if (!objectId) { toast.error('这份出处当前没有可打开的固定原件。'); return }
    const upload = uploads.find(record => record.input.documentId === objectId || record.input.materialId === objectId)
    if (!upload) { toast.error('原资料已不在当前会话中，固定引用仍保留。'); return }
    const candidates = [source.page, item.citation.range?.page, Array.isArray(item.citation.range?.pages)
      ? item.citation.range.pages[0] : undefined].filter((value): value is number => Number.isInteger(value) && Number(value) > 0)
    await openMaterial(upload, candidates[0] ?? 1)
  }
  const pendingSends = sessionId ? outbox.pending(sessionId) : []
  const waitingForReceipt = !!pending || pendingSends.length > 0
  // 发送接力期间按钮和草稿仍属于同一次提交：网络回执可能先到，视觉上不能提前解锁。
  const sendInFlight = !!sendFlight
  // If durable draft protection is still pending, the visible text has not
  // moved into an optimistic row yet. Don't remove the only copy.
  const composerHasReplacement = !activeComponentDesign || posted.some(item => item.sessionId === sessionId && item.state === 'sending')
  const hideComposerDraft = sendInFlight || waitingForReceipt || sending && composerHasReplacement
  useLayoutEffect(() => {
    const sender = teacher?.annotationSender
    if (!sender) return
    const submit: TeacherReviewSender = async ({ requestId, text, feedback, target, sessionId: expectedSession }) => {
      if (!sessionId || !writable || !canUseModel || submission.current || startingKey.current)
        throw new AgentSessionRequestError('conflict', 409, '当前会话暂时无法发送，请稍后重试。')
      if (expectedSession && expectedSession !== sessionId) throw new AgentSessionRequestError('conflict', 409, '请打开这条建议所在的会话后重试。')
      const context = teacherCourseChatInputContextSchema.parse({ teacherReviewFeedback: feedback,
        ...(target ? { teacherTarget: fixedTeacherTarget(target), teacherTargetTitle: target.title.slice(0, 240) } : {}) })
      submission.current = viewKey
      sideRequests.current.add(requestId)
      settlePostedNow(requestId)
      showPosted({ sessionId, requestId, text, context })
      try {
        const receipt = agentInputReceiptSchema.parse(await controller.send(text, context, requestId, 'queue'))
        if (receipt.requestId !== requestId) throw new Error('批注回执不匹配。')
        if (receipt.state === 'deferred') settlePostedNow(requestId)
      } catch (cause) {
        settlePostedNow(requestId)
        throw cause
      } finally {
        if (submission.current === viewKey) submission.current = null
      }
    }
    sender.current = submit
    return () => { if (sender.current === submit) sender.current = null }
  })
  const locateFeedback = (feedback: Pick<TeacherReviewFeedback, 'prefillId' | 'changeId'>) => {
    for (const tool of controller.conversation?.tools ?? []) {
      const result = teacherDesignPrefillSchema.safeParse(toolResultData(tool)).data
      if (result?.prefillId !== feedback.prefillId) continue
      teacher?.onOpenPrefill?.(result, feedback.changeId, sessionId ? { sessionId, taskKey: teacher?.taskKey } : undefined)
      break
    }
  }
  const canSend = composer.ready && !!text.trim() && !busy && !sendInFlight && !waitingForReceipt && writable && canUseModel
    && !picker.blocked && !needsImageModel && !uploadsPending && (!(componentTarget || activeComponentDesign) || !!componentPlugin) && composerPlugins.selected.length <= 8
  // 点击发送的同一帧清空草稿，让输入区先落成空态；目标消息随后按最终位置出现，
  // 不会在飞行途中再被输入卡收起推走。
  const files = hideComposerDraft ? { ...attachments.files, items: [] } : attachments.files
  const visibleText = hideComposerDraft ? '' : text
  const hasDraft = !!visibleText.trim() || files.items.length > 0
  const starting = sessionId ? null : pending
  const accepted = sessionId
    ? acceptedFirstMessage?.sessionId === sessionId && acceptedFirstMessage.scope === client.scope ? acceptedFirstMessage : undefined
    : completedFirstMessage
  const projected = accepted && (controller.conversation?.messages.some(message => message.inputId === accepted.inputId && message.role === 'user')
    || controller.conversation?.inputs.some(input => input.inputId === accepted.inputId && input.state === 'removed'))
  const firstMessage = starting ? { id: starting.input.requestId, requestId: starting.input.requestId, text: starting.input.text,
    title: starting.create.title, ...messageAttachments(starting.input) }
    // 首条消息落到会话投影后，真实消息会暂时隐藏；接力结束前保留同一个首条气泡作为落点。
    : accepted && (!projected || sendFlight?.requestId === accepted.requestId) ? { ...accepted, id: accepted.requestId } : null
  const pendingMessages = [
    ...(firstMessage ? [<ConversationUserMessage key={firstMessage.id} scope={client.scope} text={firstMessage.text}
      sendId={firstMessage.requestId} sendFlight={sendFlight?.requestId === firstMessage.requestId}
      sendState={(activeComponentDesign && starting) || sendFlight?.requestId === firstMessage.requestId ? 'sending' : undefined}
      attachmentNames={firstMessage.attachmentNames} imageReferences={firstMessage.imageReferences} imageLoader={imageLoader}
      teacherReferenceLabels={firstMessage.teacherReferenceLabels} teacherMessageFields={firstMessage.teacherMessageFields} busy />] : []),
    ...[...pendingSends.filter(input => !posted.some(item => item.requestId === input.requestId))
      .map(input => ({ ...input, at: undefined, first: false, inputId: undefined, state: undefined })), ...posted]
      .filter(item => item.sessionId === sessionId && !item.first
      // 真实消息已经被会话投影接住时，乐观气泡才撤；否则继续留着，不能出现空白帧。
      && (sendFlight?.requestId === item.requestId || !item.inputId || !alreadyPresented.has(item.inputId))).map(item =>
      <ConversationUserMessage key={item.requestId} scope={client.scope} text={item.text} at={item.at} {...messageAttachments(item)} imageLoader={imageLoader}
        sendId={item.requestId} sendFlight={sendFlight?.requestId === item.requestId} sendState={item.state} busy />),
  ]
  // 排队消息只占输入框上方一条提示：先交代有几条、什么时候发，再把首条正文当引用片段给出。
  // 正文放引号里，截断处的省略号和句内标点就不会跟后半句撞在一起。
  const queuedInputs = controller.conversation?.inputs.filter(input => input.state === 'deferred') ?? []
  const queuedPreview = queuedInputs[0]?.text.replace(/\s+/g, ' ').trim() ?? ''
  const queueNotice = queuedInputs.length ? { message: `已加入队列 ${queuedInputs.length} 条，${
    controls.active ? '本轮结束后按顺序发送' : '下次发送时按顺序处理'}${
    queuedPreview ? `：「${queuedPreview.slice(0, 24)}${queuedPreview.length > 24 ? '…' : ''}」` : ''}` } : undefined
  const conversationPending = !!teacher && !!sessionId && !controller.conversation && !controller.error
  const directoryLoading = !!directoryPending && !sessionId && pendingMessages.length === 0
  const showSkeleton = !pendingMessages.length && (directoryLoading || conversationPending)
  // 会话首次真正上屏时恢复阅读位置或落到底，且必须赶在绘制前写位置。
  // 骨架在场时不能写：骨架与视口同高，scrollTop 被夹回 0，还会把这当成「已经摆过位」；
  // 必须等 SkeletonSwap 交班（onReveal）后再来一次。只在这段会话第一次上屏落位。
  const hasConversation = !!controller.conversation
  const landConversation = useCallback(() => {
    if (!sessionId || renderedSession !== sessionId || !hasConversation || !scroll.current) return
    if (layoutRef.current?.querySelector('.' + CONVERSATION_SKELETON_CLASS)) return
    if (presentedSession.current === sessionId) return
    presentedSession.current = sessionId
    const linkedComponent = location.hash.startsWith('#course-component-') ? document.getElementById(location.hash.slice(1)) : null
    if (linkedComponent && scroll.current.contains(linkedComponent)) {
      pauseFollowing()
      linkedComponent.scrollIntoView({ block: 'center' })
      rememberScroll()
      return
    }
    const saved = scrollMemory?.current
    const position = saved?.sessionId === sessionId ? saved : null
    if (position && !position.atBottom) restore(position)
    else backToBottom()
    rememberScroll()
    // 消息落版会让高度在提交后再补足；开场直接补到底，别先露出半截再滑。只补底部，不碰用户选中的历史位置。
    if (teacher && (!position || position.atBottom)) {
      const settle = (delay: number) => {
        const timer = window.setTimeout(() => {
          if (presentedSession.current !== sessionId || scrollMemory?.current?.atBottom === false) return
          backToBottom(); rememberScroll()
        }, delay)
        settleTimers.current.push(timer)
      }
      settle(0); settle(120)
    }
  }, [teacher, sessionId, renderedSession, hasConversation, scrollMemory, restore, backToBottom, rememberScroll, scroll, pauseFollowing])
  useLayoutEffect(() => {
    if (showSkeleton) return
    landConversation()
  }, [showSkeleton, landConversation])
  return <TeacherReviewNavigationContext.Provider value={teacher ? locateFeedback : undefined}><div className="agent-layout product-conversation product-agent" ref={layoutRef} data-composer-host
    data-component-chat={activeComponentDesign ? '' : undefined} data-teacher-prep={teacher?.compact || undefined} data-home-arrival={homeArrival ? '' : undefined}>
    {!teacher && !activeComponentDesign && (sessionId || ownMetadata || firstMessage) && <header className="product-conversation-head" aria-busy={!ownMetadata && !firstMessage || undefined}>
      <h1>{ownMetadata || firstMessage ? ownMetadata?.title ?? firstMessage?.title ?? '新对话' : ''}</h1>
      {ownMetadata?.archived && <span>已归档</span>}
    </header>}
    {pendingMessages.length > 0 || directoryLoading
      || sessionId && (!teacher || !controller.conversation || controller.conversation.messages.length > 0 || controller.conversation.turns.length > 0)
      ? <ChatViewport compact={teacher?.compact} compactHistoryHost={teacher?.compactHistoryHost} scrollerRef={scroll} onScroll={handleScroll} onJump={onJump} readingHistory={!atBottom} phase={controller.active ? 'streaming' : undefined}
      busy={controller.active || conversationPending || directoryLoading} padSuggestions={false} queued={false}>
      <Suspense fallback={pendingMessages.length ? <section className="session-conversation">{pendingMessages}</section> : <ConversationSkeleton />}>
      <SkeletonSwap loading={showSkeleton} label="正在读取对话" delay={150} minVisible={300} skeleton={<ConversationSkeleton />} onReveal={landConversation}>
        <SessionConversation controller={controller} readOnly={!writable} onOpenWorkspace={onWorkspace} onHistoryReady={setRenderedSession} progressiveHistory={!teacher}
          onWorkspaceCreated={onWorkspaceCreated} onOpenCitation={openCitation} onOpenScheduledTask={onOpenScheduledTask}
          renderReplyTools={isTeacherScene ? tools => tools.map(tool => {
            const result = toolResultData(tool)
            const key = viewKey + ':' + tool.toolCallId
            const prefill = ['prefill_task_design', 'save_task_design', 'read_course_task'].includes(tool.name)
              ? teacherDesignPrefillSchema.safeParse(result).data : undefined
            if (prefill) {
              if (!teacher || prefill.courseId !== teacher.courseId || !teacher.onOpenPrefill) return null
              const labels = { title: '任务标题', summary: '任务内容', requirements: '任务要求', checklist: '学习清单',
                helpPolicy: '辅导规则', publicMaterials: '学生可见资料' } as const
              const changes = (Object.keys(labels) as (keyof typeof labels)[])
                .filter(field => JSON.stringify(prefill.before[field]) !== JSON.stringify(prefill.fields[field]))
              if (prefill.attachments?.length && !changes.includes('publicMaterials')) changes.push('publicMaterials')
              if (!changes.length) return null
              return <div key={key}>
                <p>{prefill.fields.title || '未命名任务'} · 尚未保存</p>
                <p>{changes.map(field => labels[field]).join('、')}</p>
                {prefill.attachments?.map(({ name, reference }) => <p key={reference.requestId}>{name}</p>)}
                <Button variant="outline" onClick={() => teacher.onOpenPrefill?.(prefill, undefined, sessionId ? { sessionId, taskKey: teacher.taskKey } : undefined)}>{teacher.visibleReviewIds?.has(prefill.prefillId) ? '定位到改动' : '前往审阅'}</Button>
              </div>
            }
            if (tool.name === 'design_course_component' && result?.view)
              return <CourseComponentStage key={key} toolCallId={tool.toolCallId} result={result} onExpand={pauseFollowing}
                onContinue={componentPlugin && supportsCourseComponentPlanning(componentPlugin.version) && writable && !closingQuestion ? (title, stage) => {
                  const latest = composer.latest()
                  const plan = '继续此方案，按这版细化。'
                  const detail = '继续此设计，按已确认的要求和验收步骤制作可操作的预览。'
                  const draft = latest.text.trim()
                  const replaceSeed = !draft || (latest.teacherTarget?.kind === 'component-stage' && (draft === plan || draft === detail))
                  void composer.change({ ...latest, teacherTarget: { kind: 'component-stage', toolCallId: tool.toolCallId, title },
                    text: replaceSeed ? (stage === 'detail' ? detail : plan) : latest.text }).catch(() => {})
                  inputRef.current?.focus({ preventScroll: true })
                } : undefined} disabled={!composer.ready || busy || hideComposerDraft || otherPlugins.length >= 8} />
            if ((tool.name === 'build_course_component' || tool.name === 'build_connection_component') && result?.bundle)
              return <CourseComponentResult key={key} toolCallId={tool.toolCallId} result={result} onExpand={pauseFollowing}
                onTry={writable ? activeComponentDesign?.onTry : undefined}
                task={teacher && writable && teacher.onOpenDesign ? { subject: client.subject, courseId: teacher.courseId,
                  onAdded: draft => teacher.onOpenDesign?.({ courseId: teacher.courseId, draftId: draft.draftId, revision: draft.revision }) } : undefined}
                library={writable ? { subject: client.subject, onOpenDesigner: openComponentDesigner } : undefined}
                onRevise={componentPlugin && writable && !closingQuestion ? title => {
                  void composer.change({ ...composer.latest(), teacherTarget: { kind: 'component', toolCallId: tool.toolCallId, title } }).catch(() => {})
                  inputRef.current?.focus({ preventScroll: true })
                } : undefined} reviseDisabled={!composer.ready || busy || hideComposerDraft || otherPlugins.length >= 8} />
            if (teacher && tool.name === 'read_course_task' && result?.status !== 'saved') return <TeacherTaskResults key={key} result={result}
              readPage={(input, signal) => readTeacherTaskPage(client.subject, teacher.courseId, input, signal)}
              readTask={(task, signal) => readTeacherTask(client.subject, teacher.courseId, task, signal)}
              onExpand={pauseFollowing} />
            if (homeScene && onOpenTeacherSource && tool.name === 'teacher_courses') {
              const courseId = typeof result?.courseId === 'string' ? result.courseId : undefined
              if (!courseId) return null
              const taskId = typeof result?.taskId === 'string' ? result.taskId : undefined
              const submissionId = typeof result?.submissionId === 'string' ? result.submissionId : undefined
              const open = () => onOpenTeacherSource({ courseId, ...(taskId ? { taskId } : {}), ...(submissionId ? { submissionId } : {}) })
              return <Button key={key} variant="outline" onClick={open}>
                {submissionId ? '打开这份提交' : taskId ? '打开这个任务' : '打开这门课程'}
              </Button>
            }
            if (!teacher?.onOpenDesign || !['save_task_design', 'preview_course_release', 'read_course_task'].includes(tool.name)) return null
            const link = teacherDesignLinkSchema.safeParse(result)
            if (!link.success || link.data.courseId !== teacher.courseId) return null
            const preview = tool.name === 'preview_course_release'
            if (preview && (!link.data.previewId || !link.data.requestId)) return null
            return <div key={key}><Button variant="outline" onClick={() => teacher.onOpenDesign?.(link.data)}>
              {preview ? '打开发布窗口' : '打开任务草稿'}
            </Button>
              {link.data.beforeRevision && teacher.onUndoDesign && <Button variant="outline" onClick={() =>
                void teacher.onUndoDesign!(link.data, tool.toolCallId).catch(cause => setError(sessionError(cause)))}>审阅撤销</Button>}
            </div>
          }) : undefined}
          pendingMessages={pendingMessages.length ? pendingMessages : undefined} sendFlightInputId={sendFlightInputId} />
      </SkeletonSwap>
      {courseReading && <section className="product-conversation-inner session-material-reading" aria-label={courseReading.name}>
        <h2>{courseReading.name}</h2>
        <Button variant="outline" onClick={() => setCourseReading(null)}>返回对话</Button>
        {'pdf' in courseReading ? <CoursePdfOriginal pdf={courseReading.pdf} page={courseReading.page} /> : <Markdown text={courseReading.text} />}
      </section>}
      {reading && <section className="product-conversation-inner session-material-reading"><h2>{reading.name}</h2>
        <Button variant="outline" onClick={() => setReading(null)}>返回对话</Button><Markdown text={reading.text} />
        {sessionId && reading.record && /\.pptx?$/i.test(reading.name) && <Button variant="outline" disabled={busy}
          onClick={() => {
            setError('')
            void readSessionPresentationOriginal(client, sessionId, reading.record!).then(file =>
              downloadPreviewFile({ name: file.name, mediaType: file.type, blob: file }))
              .catch(cause => { if (alive.current && route.current === viewKey) setError(sessionError(cause)) })
          }}>下载原件</Button>}
        {!!reading.images.length && <Button variant="outline" disabled={busy || !writable} onClick={() => void attachments.addFiles(reading.images.map((src, index) => ({
          name: `${reading.name.slice(0, 200)} · 第 ${reading.page + index} 页`, dataBase64: src.slice('data:image/png;base64,'.length),
        })))}>将此页添加为图片</Button>}
        {reading.pageCount > 1 && reading.record && <nav aria-label="资料翻页"><Button variant="outline" disabled={busy || reading.page === 1} onClick={() => void openMaterial(reading.record!, reading.page - 1)}>上一页</Button><span>{reading.page} / {reading.pageCount}</span><Button variant="outline" disabled={busy || reading.page === reading.pageCount} onClick={() => void openMaterial(reading.record!, reading.page + 1)}>下一页</Button></nav>}
        {reading.images.map((src, index) => <img key={index} src={src} alt={`${reading.name} 第 ${reading.page + index} 页`} />)}</section>}</Suspense>
    </ChatViewport> : <div className="product-agent-body"><AgentEmptyState title={activeComponentDesign ? activeComponentDesign.workspace.mode === 'new' ? '想让学生动手做什么？' : '这个组件想怎么改？' : homeScene ? '今天先看哪件事？' : '今天想探讨什么？'}
      description={activeComponentDesign ? '描述课堂上的一个具体场景，或附上要用的材料。' : homeScene ? '可以直接问各门课程的提交、截止时间、名单或收件箱；跨课程也可以。' : '直接提问就行，也可以附上文本或 PDF 一起发。'} /></div>}
    <div className="product-agent-notices">
      {directoryError && <p role="alert">{directoryError}{' '}
        {onRetryDirectory && <button type="button" className="product-agent-settings-link" onClick={onRetryDirectory}>重试</button>}</p>}
      {pending && !sending && <p role="status">原问题已保留。<Button variant="outline" disabled={busy} onClick={() => void completeStart()}>核对并继续原请求</Button></p>}
      {pendingSends.length > 0 && !sending && <p role="status">发送结果待确认。<Button variant="outline" disabled={busy}
        onClick={() => void retryPendingSend()}>核对并重试原消息</Button></p>}
      {!hideComposerDraft && experiment && <p role="status">已固定工作区实验「{experiment.label}」。<button type="button" disabled={busy}
        onClick={() => { sessionStorage.removeItem(experimentKey); setExperiment(null) }}>移除引用</button></p>}
      {composer.error && <p role="alert">{composer.error} <button type="button" onClick={() => void composer.protect().catch(() => {})}>重试保留输入</button></p>}
      {(error || controller.error) && (!teacher || !waitingForReceipt) && <p role="alert">{error || controller.error}</p>}
      {attachments.failedFiles.map(item => <Button key={item.id} variant="outline" disabled={busy || !writable}
        onClick={() => void attachments.retryFile(item.id)}>
        重试上传 {item.name}
      </Button>)}
      {!busy && attachments.hasUnreadablePdf &&
        <p role="alert">部分 PDF 无法读取，请移除对应附件并重新选择可打开的文件。</p>}
      {activeComponentDesign && (!componentPlugin || isBundledComponentPluginOutdated(componentPlugin.version)) && <ComponentPluginSetup scope={{ identity, spaceKey, namespace, teacher: true }} catalog={plugins.catalog} readOnly={readOnly} scenario={pluginScenario} />}
      {needsImageModel && <p role="status">{IMAGE_MODEL_HINT}</p>}
      {!hideComposerDraft && componentTarget && <p role="status">
        {(componentTarget.kind === 'component-stage' ? '继续设计「' : '正在修改「') + componentTarget.title + '」。'}
        {!componentPlugin && '请启用相应版本的课程组件设计插件。'}
        <button type="button" className="product-agent-settings-link" disabled={busy || !!pending}
          onClick={() => void composer.change({ ...composer.latest(), teacherTarget: undefined }).catch(() => {})}>
          {componentTarget.kind === 'component-stage' ? '移除设计引用' : '取消修改'}
        </button>
      </p>}
      {(teacher || homeScene) && selection.selection && !selection.selection.selected && <p role="status">当前教师模型不可用。
        <button type="button" className="product-agent-settings-link" onClick={onSettings}>管理模型</button></p>}
      {!isTeacherScene && selection.selection?.options.length === 0 && !selection.selection.selected && !readOnly && !selection.stale && <p>尚未配置模型。<button type="button" className="product-agent-settings-link" onClick={onSettings}>打开设置</button></p>}
      {!writable && <p role="status">{ownMetadata?.archived ? '这段对话已归档，恢复后可以继续。' : '当前会话只读。'}</p>}
    </div>
    <ProductComposerDock atBottom={atBottom} onBackToBottom={backToBottom} queue={queueNotice}>
      {closingQuestion ? <Suspense fallback={<p role="status">正在读取问题…</p>}><SessionQuestionBox key={closingQuestion.value.questionId + ':' + closingQuestion.value.version}
        closing={closingQuestion.closing}
        question={closingQuestion.value} controller={controller} readOnly={!writable} /></Suspense>
        : <ProductPromptInput flight={sendInFlight} value={visibleText} inputRef={inputRef} onChange={value => {
          if (directoryPending && value.trim()) onNewConversation?.()
          void composer.change({ ...composer.latest(), text: value }).catch(() => {})
        }} autoFocus
        onSend={send} canSend={canSend}
        submitting={busy || sendInFlight || waitingForReceipt || !writable || !composer.ready} sending={sending || sendInFlight}
        busy={controls.active && !hasDraft && !sendInFlight} onStop={controls.stop}
        sendLabel={!controls.active ? undefined : interaction.mode === 'queue' ? '排队发送' : '补充当前任务'}
        onResume={controls.canResume && !hasDraft && canUseModel ? controls.resume : undefined} actionDisabled={controls.disabled} resumeLabel="继续生成"
        files={files} pasteImages plugins={composerPlugins} skills={skills}
        tasks={teacher?.tasks} compactToolbar={!!teacher}
        selectedTasks={teacher ? [...(selectedTeacherTarget ? [selectedTeacherTarget] : []), ...(composer.value.teacherTaskReferences ?? [])] : undefined}
        teacherReferences={teacher && !hideComposerDraft ? teacherPromptReferenceItems({
          current: selectedTeacherTarget, bound: !!teacher.target,
          references: composer.value.teacherTaskReferences, fields: composer.value.teacherFields,
          disabled: busy || sendInFlight || waitingForReceipt || !writable || !composer.ready,
          focusEditor: () => inputRef.current?.focus({ preventScroll: true }),
          onOpenTask: teacher.onOpenTask,
          onRemoveTask: target => {
            const current = composer.latest()
            const teacherTarget = !teacher.target && sameTeacherTask(target, current.teacherTarget) ? undefined : current.teacherTarget
            void composer.change({ ...current, teacherTarget, teacherTaskReferences: current.teacherTaskReferences
              ?.filter(item => !sameTeacherTask(item, target)) }).catch(() => {})
          },
          onRemoveField: field => {
            const current = composer.latest()
            void composer.change({ ...current, teacherFields: current.teacherFields?.filter(item => item.field !== field) }).catch(() => {})
          } }) : undefined}
        onTask={teacher ? (selected, text) => {
          const current = composer.latest()
          const target = teacher.target ?? current.teacherTarget
          if (!target) {
            void composer.change({ ...current, teacherTarget: selected, text }).catch(() => {})
            return
          }
          const refs = current.teacherTaskReferences ?? []
          if (sameTeacherTask(target, selected)) {
            void composer.change({ ...current, text }).catch(() => {})
          } else if (refs.length < 4 || refs.some(item => sameTeacherTask(item, selected))) {
            void composer.change({ ...current, text, teacherTaskReferences: [...refs.filter(item => !sameTeacherTask(item, selected)), selected] }).catch(() => {})
          } else toast.error('一条消息最多添加 4 个参考任务。')
        } : undefined}
        textareaProps={isTeacherScene ? { 'aria-label': homeScene && !activeComponentDesign ? '向教师助手提问' : '向教师 Agent 提问', ...(componentTarget ? { placeholder: componentTarget.kind === 'component-stage' ? '继续细化、制作，或写下想调整的地方…' : '写下这版想改的地方…' } : activeComponentDesign ? { placeholder: activeComponentDesign.workspace.mode === 'new' ? '描述学生要做的事，以及你希望看到的结果…' : '写下这个组件需要调整的地方…' } : {}) } : undefined}
        selection={selection} modelLocked={controller.active} readOnly={!writable}
        onModelSettings={onSettings} contextUsage={controller.conversation?.contextUsage} />}
    </ProductComposerDock>
    {sendFlight && <SendFlight source={sendFlight.source} targetId={sendFlight.requestId}
      onDone={() => finishSendFlight(sendFlight.requestId)} />}
  </div></TeacherReviewNavigationContext.Provider>
}
