import { usePersonalProjectTitles } from './PersonalProjectPlan'
import { sessionInputProtection } from '../reliable-workspace/input-protection'
import { lazy, Suspense, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { courseCatalogSchema, createCourseActivitySchema } from '@xunjie/contracts/courses'
import type { Course, CourseCatalog, CourseRelease, CourseMaterial } from '@xunjie/contracts/courses'
import { memberPermissionsSchema, spaceIdentitySchema, type SpaceIdentity } from '@xunjie/contracts/spaces'
import { Button, DeferredConfirmationDialog, SessionLogin } from '@xunjie/ui/foundation'
import type { MaterialLocation } from './CoursePresentation'
import { Icon } from '@xunjie/ui/icons'
import { useTheme } from '../lib/theme'
import { formatDeadline } from '../lib/tasks'
import './product.css'
import './course-ui.css'
import type { ActivityWorkspaceHandle } from './ActivityWorkspace'
import { ProductShell } from '../components/ProductShell'
import { useModelSelection } from './ModelSelection'
import { localLearningAccountName, ProductHome } from './ProductHome'
import { ProductHomeAssistant } from './ProductHomeAssistant'
import type { TaskCardOrigin } from '@xunjie/ui/home'
import { courseReleaseDate, courseTaskEntry, courseTaskProgress, type CourseTaskSelection } from './course-tasks'
import { HomeNavigationProvider } from '../lib/homeCourseNavigation'
import { ProductConversationHistory } from './ProductConversationHistory'
import { ProductSettings, type ProductSettingsTab } from './ProductSettings'
import { ChannelsTasksClient } from './channels-tasks'
import { ProductChannelRail } from './ProductChannelRail'
import { ProductTasksPage } from './ProductTasksPage'
import { StudentProfileSettings } from './StudentProfileSettings'

import { SettingsFailureBoundary } from './SettingsFailureBoundary'
import { ProductProfile } from './ProductProfile'
import { SchoolConnectionRow, SchoolSessionRow } from './SchoolConnectionRows'
import { clearTeacherCache } from '../teacher-space/teacher-cache'
import { Toaster, toast, useToastFeedback } from '@xunjie/ui/feedback'
import { Section, SettingsStatus, TextInput } from '@xunjie/ui/settings'
import { SettingsSkeleton } from '../components/settings/SettingsSkeleton'
import { DelayedSkeleton, SkeletonSwap } from '../components/SkeletonGate'
import { createBrowserRouter, RouterProvider, useBlocker, useLocation, useNavigate } from 'react-router-dom'
import { LearningReadCache } from './learning-read-cache'
import { loadCourseActivities, parseActivity, parseActivityList } from './activity-reads'
import { studentEntryReads } from './student-entry-reads'
import { loadTeacherCatalog } from '../teacher-space/data'
import { learningSubjectRequest, workspaceScope } from './learningTransport'
import { courseChecklist } from './course-content'
import type { InboxNotice } from '@xunjie/contracts/course-inbox'
import { useCourseInbox, type InboxEvent } from './inbox'
import { buildInboxNotifications, dismissInboxEvents, inboxEventId, type InboxNotificationHandlers } from './inbox-notifications'
import { useViewPolling } from './useViewPolling'
import { InboxGate } from './InboxGate'
import { InboxWorkspace } from './ProductInbox'
import { readCourseCatalogCache, writeCourseCatalogCache } from './course-catalog-cache'
import { EmptyState } from '@xunjie/ui/empty'
import { NotificationStack } from '@xunjie/ui/feedback'
import { courseRequest, pendingCourseRequests, removeCourseRequest, saveCourseRequest, type PendingCourseRequest } from './course-activity-requests'
import { clearOfflineContext, clearOfflineLearning, listStoredActivities, offlineReleaseSynced, readStoredActivity, readOfflineContext,
  setOfflineReleaseSynced, writeValidatedOfflineActivity, writeOfflineContext, type OfflineProductContext } from './offline-learning-storage'
import { useAgentSessionHistory } from './useAgentSession'
import { AgentSessionsClient, SessionOutbox, createInitialSessionRead } from './agent-sessions'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import { workspaceMessageLocationSchema, type WorkspaceMessageSource, type WorkspaceMessageLocation } from '@xunjie/contracts/student-learning'
import type { ExperimentReference } from './experiment-reference'
import type { AcceptedFirstMessage, CourseCitationDocument, CourseCitationLocation } from './ProductAgent'
import { studentAgentEntry, sessionConversationEntry } from './conversation-entry'
import { materialCache } from '../component-preparation/materials'
import { previewKind, type PreviewFile, type RelativePreviewAsset } from './file-preview/file-kind'
import { readCoursePreviewAssets } from './file-preview/course-preview-assets'
import { desktopSchoolAuthorization, openSchoolAuthorization, startSchoolAuthorization, rememberSchoolConnection, restoreSchoolConnection, schoolAuthorizationReturnUrl, returnToSchoolClient,
  type PendingSchoolConnection } from './school-authorization'
import { FirstRunBoot, FirstRunFlow, schoolEntryError, type SchoolConnectInput } from '../first-run/FirstRunFlow'
import { beginFirstRun, finishFirstRun, readFirstRun, type FirstRunRecord } from '../first-run/first-run'

import { WorkspaceTaskIntro } from './CoursePresentation'
const loadCoursePresentation = () => import('./CoursePresentation')
const CourseTools = lazy(() => loadCoursePresentation().then(module => ({ default: module.CourseTools })))
const CourseResources = lazy(() => loadCoursePresentation().then(module => ({ default: module.CourseResources })))
const CourseInstructions = lazy(() => loadCoursePresentation().then(module => ({ default: module.CourseInstructions })))
const loadReleaseSelector = () => import('@xunjie/ui/foundation/select-field')
const SelectField = lazy(() => loadReleaseSelector().then(module => ({ default: module.SelectField })))
const loadActivityRoute = () => import('./ActivityRoute')
const prepareActivity = () => { void loadActivityRoute().catch(() => {}) }
const loadModelSettings = () => import('./PersonalModelSettings')
const OcrSettings = import.meta.env.XUNJIE_BUNDLED_OCR === false ? null : lazy(() => import('./OcrSettings'))
const prepareAgent = (history = false) => {
  void studentAgentEntry.preload().catch(() => {})
  if (history) void sessionConversationEntry.preload().catch(() => {})
}
const ProductAgent = studentAgentEntry.Page
const PersonalModelSettings = lazy(() => loadModelSettings().then(module => ({ default: module.PersonalModelSettings })))
const FilePreviewDialog = lazy(() => import('./file-preview/FilePreviewDialog').then(module => ({ default: module.FilePreviewDialog })))
const LocalModelSettings = lazy(() => import('./LocalModelSettings').then(module => ({ default: module.LocalModelSettings })))

type Context = OfflineProductContext

function activityBelongsTo(activity: LearningActivity, identity: SpaceIdentity) {
  return activity.identity.kind === identity.kind && activity.identity.environmentId === identity.environmentId
    && activity.identity.spaceId === identity.spaceId && activity.identity.principalId === identity.principalId
}
// Local connection keys require an account binding. A verified direct school
// session can also coexist with a local workspace before any account is bound.
function normalizeContext(value: Context): Context {
  const schools = value.identities.filter(item => item.identity.kind === 'school')
  const school = schools[0]
  const inferSchool = !!school && (value.account === undefined || value.account === null && schools.length === 1 && school.key === 'school')
  const account = inferSchool ? { key: school!.key, accountName: school!.identity.name, schoolName: school!.identity.name } : value.account
  return { ...value, account, identities: value.identities.filter(item => item.identity.kind === 'personal' || item.key === account?.key) }
}
type CourseActivities = Awaited<ReturnType<typeof loadCourseActivities>>
function knownSpaceKey(context: Context, requested: string | null, activityId: string | null, legacy?: CourseActivities) {
  if (context.identities.some(item => item.key === requested)) return requested!
  if (!requested?.startsWith('school:') || !activityId || !context.account || !legacy) return undefined
  const bound = context.identities.find(item => item.key === context.account!.key)?.identity
  if (!bound || bound.kind !== 'school') return undefined
  try {
    const offline = legacy.activitySchema.safeParse(readStoredActivity(context.clientNamespace, requested, bound, activityId))
    const cached = (offline.success ? offline.data : null)
      ?? legacy.activitySchema.parse(JSON.parse(sessionStorage.getItem(
        `xj.works-activity.${context.clientNamespace}.${requested}.${activityId}`) ?? 'null'))
    if (cached.activityId === activityId && cached.identity.kind === 'school'
      && cached.identity.environmentId === bound.environmentId && cached.identity.spaceId === bound.spaceId
      && cached.identity.principalId === bound.principalId) return context.account.key
  } catch { /* An unknown old link cannot select or bind another account. */ }
  return undefined
}
function preferredKey(context: Context, preferred: string | null, agent = false, legacy?: CourseActivities) {
  const personal = context.identities.find(item => item.identity.kind === 'personal')?.key
  if (agent && personal) return personal
  return knownSpaceKey(context, preferred, new URLSearchParams(location.search).get('activity'), legacy)
    ?? personal ?? context.identities[0]?.key ?? ''
}
type ActivityList = { activities: LearningActivity[]; projectTitles?: Record<string, string> }
type HomeData = { scope: string; projectTitles?: Record<string, string>; personal: LearningActivity[] | null; school: LearningActivity[] | null; courses: Course[] | null;
  personalError: string; courseError: string; courseSyncedAt?: string; courseSnapshot?: boolean }
type CourseTaskPreview = CourseTaskSelection & { search: string; detail?: CourseRelease; error?: string; activityId?: string; synced?: boolean
  /** 打开浮窗时这一版还带着未读的「任务已更新」，浮窗据此保留提示，不随已读回执立即消失。 */
  updated?: boolean
  /** Where the card was when the dialog opened; absent on keyboard, deep links or refresh. */
  origin?: TaskCardOrigin
  /** A release read is in flight. Existing detail stays visible while revalidating. */
  loading?: boolean }
type TaskPreviewFile = { releaseId: string; file: PreviewFile; assets: RelativePreviewAsset[]; opener: HTMLElement | null }
function catalogAllowsRelease(courses: Course[], releaseId: string) {
  return courses.some(course => course.tasks.some(task =>
    task.readableHistory?.includes(releaseId) || task.releases.some(release => release.releaseId === releaseId)))
}

type PendingConnection = PendingSchoolConnection

const messages: Record<string, string> = {
  forbidden: '访问资格已失效，请重新登录或联系学校管理员。原活动仍属于原空间。',
  missing: '无法找到或无权访问这项内容，请返回列表核对。',
  'identity-conflict': '这个请求已使用其他内容，请先核对原请求结果。',
  unavailable: '暂时无法连接原服务，请稍后重试。',
  invalid: '请检查填写的内容。', maintenance: '学习服务正在维护，请稍后重试。', expired: '这次请求已过期，请重新发起。',
  corrupt: '课程材料或发布版本已损坏，请联系课程管理员。', 'resource-busy': '材料正在准备中，请稍后重试。',
}
async function requestLearning(path: string, body?: unknown, key?: string, signal?: AbortSignal, namespace?: string, identity?: SpaceIdentity): Promise<unknown> {
  const request = () => sendLearningRequest(path, body, key, signal, namespace, identity)
  return path === 'client/start' ? startSchoolAuthorization(body, request, namespace ?? '') : request()
}
async function sendLearningRequest(path: string, body?: unknown, key?: string, signal?: AbortSignal, namespace?: string, identity?: SpaceIdentity): Promise<unknown> {
  // Course coordination includes several authenticated owner calls; timeout still leaves the original request queryable.
  const timeout = path === 'course-activities' || path === 'activity-status' ? 60000 : 30000
  const load = () => fetch('/api/learning/' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'x-xj-space': key } : {}),
      ...(namespace ? { 'x-xj-namespace': namespace } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: signal ?? AbortSignal.timeout(timeout), credentials: 'same-origin' })
  const subject = identity && key && namespace ? { identity, spaceKey: key, namespace } : undefined
  const response = await (body === undefined && !signal ? studentEntryReads.fetch(path, subject, load) : load())
    .catch(() => { throw Object.assign(new Error(messages.unavailable), { code: 'unavailable' }) })
  const result = await response.json()
  if (!response.ok) {
    const message = path === 'course-progress' && result.error === 'missing'
      ? '学习目标未保存。请重新打开任务，若仍无法保存，请联系学校管理员。'
      : messages[result.error] ?? '操作结果尚未确认，请核对原请求后重试。'
    const failure = new Error(message) as Error & { code?: string }
    failure.code = result.error
    throw failure
  }
  return result
}
async function sendLearningNetworkRequest(path: string, body?: unknown, key?: string, signal?: AbortSignal,
  namespace?: string): Promise<unknown> {
  const timeout = path === 'course-activities' || path === 'activity-status' ? 60000 : 30000
  const load = () => fetch('/api/learning/' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'x-xj-space': key } : {}),
      ...(namespace ? { 'x-xj-namespace': namespace } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: signal ?? AbortSignal.timeout(timeout),
    credentials: 'same-origin' })
  const response = await (path === 'context' && body === undefined && !signal ? studentEntryReads.fetch(path, undefined, load) : load())
    .catch(() => { throw Object.assign(new Error('network-offline'), { code: 'offline' }) })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.error ?? 'unavailable'), { code: result.error ?? 'unavailable' })
  return result
}
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试。'
// 网络层抛出的 TypeError 和内部错误码不进界面，统一成可行动的中文提示。
const startErrorText = (message: string) => /failed to fetch|fetch failed|load failed|networkerror|network-offline|^offline$|^unavailable$|^maintenance$/i.test(message.trim())
  ? '暂时无法连接学习空间，请检查网络后重试。' : message
function networkOffline(cause: unknown) {
  const code = (cause as { code?: string })?.code
  return code === 'offline' || code === 'unavailable' || code === 'maintenance'
    || cause instanceof TypeError || cause instanceof DOMException && cause.name === 'AbortError'
}
const schoolAuthorizationError = (error: unknown) => {
  const code = (error as { code?: string })?.code
  if (code === 'expired') return new Error('学校认证请求已过期，请返回客户端重新发起认证。')
  if (code === 'forbidden') return new Error('这次认证请求不属于当前学校账号，或已被其他设备处理。请核对账号后重新发起。')
  if (code === 'missing') return new Error('学校认证请求已失效，请重新发起学校登录。')
  return error
}
const definitive = new Set(['invalid', 'forbidden', 'missing', 'corrupt', 'identity-conflict'])
type MaterialDownload = MaterialLocation & { title: string; url: string }
function saveMaterialFile(material: MaterialDownload) {
  const anchor = document.createElement('a')
  anchor.href = material.url; anchor.download = material.title; anchor.click()
}
export async function readLocalAccountEntry(): Promise<Context | undefined> {
  const response = await studentEntryReads.fetch('context', undefined, () =>
    fetch('/api/learning/context', { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(30000) }))
  if (!response.ok) return
  const next = normalizeContext(await response.json() as Context)
  const member = next.identities[0]
  if (next.profile === 'local' && !next.readOnly && !next.account && next.identities.length === 1 && member?.key === 'personal'
    && member.identity.kind === 'personal' && typeof next.clientNamespace === 'string' && spaceIdentitySchema.safeParse(member.identity).success) return next
}

type InitialView = { initialContext?: Context; initialHome?: ActivityList }
const contextScope = (context: Context) => JSON.stringify([context.clientNamespace,
  context.identities.map(({ key, identity }) => [key, identity.environmentId, identity.spaceId, identity.principalId])])

export async function readLocalHomeEntry(subject: string | undefined): Promise<InitialView> {
  studentEntryReads.start(new URL(location.href))
  const initialContext = await readLocalAccountEntry()
  if (!initialContext) return {}
  const identity = initialContext.identities[0]!.identity
  const expected = JSON.stringify([initialContext.clientNamespace, identity.environmentId, identity.spaceId, identity.principalId])
  if (subject !== encodeURIComponent(expected)) return { initialContext }
  const response = await studentEntryReads.takeReady('activities?view=home', { namespace: initialContext.clientNamespace, spaceKey: 'personal', identity })
  if (!response?.ok) return { initialContext }
  const initialHome = await parseActivityList(await response.json())
  if (initialHome.activities.some(activity => !activityBelongsTo(activity, identity))) return { initialContext }
  return { initialContext, initialHome }
}

function CoursePreviewSkeleton() {
  return <div className="course-preview-skeleton" aria-hidden="true">
    {[0, 1, 2].map(section => <section className="course-skeleton-section" key={section}>
      <span className="course-skeleton-line course-skeleton-heading" />
      <span className="course-skeleton-line" />
      <span className="course-skeleton-line course-skeleton-short" />
      {section === 1 && <span className="course-skeleton-line course-skeleton-body" />}
    </section>)}
  </div>
}

function CourseSidebarSkeleton() {
  return <div className="course-sidebar-skeleton" aria-hidden="true">
    <span className="course-skeleton-line course-skeleton-heading" />
    <span className="course-skeleton-card" />
    <span className="course-skeleton-line course-skeleton-heading" />
    <span className="course-skeleton-card course-skeleton-card-tall" />
  </div>
}

export function LearningApp({ initialContext, initialHome }: InitialView = {}) {
  const router = useRef<ReturnType<typeof createBrowserRouter> | null>(null)
  if (!router.current) router.current = createBrowserRouter([{ path: '*', element: <Suspense fallback={<div role="status" aria-label="正在打开学习活动" />}><LearningView initialContext={initialContext} initialHome={initialHome} /></Suspense> }])
  return <><RouterProvider router={router.current} /><Toaster /></>
}

export function LearningView({ initialContext, initialHome, homeDocumentSlot }: InitialView & { homeDocumentSlot?: ReactNode }) {
  useTheme()
  const route = useLocation()
  const navigate = useNavigate()
  const currentSearch = useRef(route.search)
  currentSearch.current = route.search
  const routeReadEpoch = useRef(0)
  const contentReadEpoch = useRef(0)
  const actionEpoch = useRef(0)
  const approvedSearch = useRef<string | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const openingPortrait = useRef(false)
  const [notificationEvents, setNotificationEvents] = useState<InboxEvent[]>([])
  const [inboxFocus, setInboxFocus] = useState<{ threadId: string; nonce: number } | null>(null)
  const [historyQuery, setHistoryQuery] = useState('')
  const [archiveOpen, setArchiveOpen] = useState(false)
  const selectedCourseId = new URLSearchParams(route.search).get('course')
  const settingsPage = new URLSearchParams(route.search).get('settings')
  const modelsOpen = settingsPage !== null
  const agentOpen = new URLSearchParams(route.search).get('view') === 'agent'
  const inboxOpen = new URLSearchParams(route.search).get('view') === 'inbox'
  const tasksOpen = new URLSearchParams(route.search).get('view') === 'tasks'
  const [taskPanelId, setTaskPanelId] = useState<string | null>(null)
  const routeSessionId = new URLSearchParams(route.search).get('session') ?? undefined
  const [acceptedFirstMessage, setAcceptedFirstMessage] = useState<AcceptedFirstMessage>()
  const routeActivityId = new URLSearchParams(route.search).get('activity')
  const routeSpace = new URLSearchParams(route.search).get('space')
  // A saved link to a reconnected school needs its original course binding checked before selecting the new key.
  const legacyActivity = routeActivityId && routeSpace?.startsWith('school:') ? use(loadCourseActivities()) : undefined
  const requestedArtifactId = new URLSearchParams(route.search).get('artifact')
  const requestedExperimentId = new URLSearchParams(route.search).get('experiment')
  const requestedExperimentKey = new URLSearchParams(route.search).get('component')
  const citedMessage = useMemo(() => workspaceMessageLocationSchema.safeParse(route.state?.citedMessage).data, [route.state])
  const [context, setContext] = useState<Context | null>(initialContext ?? null)
  const [firstRun, setFirstRun] = useState<FirstRunRecord | null>(() => readFirstRun())
  const [welcome, setWelcome] = useState<'unknown' | 'connect' | 'onboarding' | 'done'>(() => {
    const record = readFirstRun()
    if (!record) return 'unknown'
    return record.status === 'pending' && record.role === 'student' ? 'onboarding' : 'done'
  })
  const api = (path: string, body?: unknown, space?: string, signal?: AbortSignal, networkProbe = false) =>
    networkProbe
      ? sendLearningNetworkRequest(path, body, space, signal, context?.clientNamespace)
      : requestLearning(path, body, space, signal, context?.clientNamespace,
        path === 'activities?view=home' ? context?.identities.find(item => item.key === space)?.identity : undefined)
  const [contextVerified, setContextVerified] = useState(true)
  const [key, setKey] = useState(initialContext?.identities[0]?.key ?? '')
  const [opened, setOpened] = useState<LearningActivity | null>(null)
  const [workspaceModule, setWorkspaceModule] = useState<Awaited<ReturnType<typeof loadActivityRoute>>>()
  const ActivityRoute = workspaceModule?.ActivityRoute
  const [recordedProgress, setRecordedProgress] = useState<{ activity: LearningActivity; completed: readonly number[] }>()
  const initialHomeRead = useRef(initialHome)
  const [homeData, setHomeData] = useState<HomeData | null>(() => initialHome && initialContext ? {
    scope: contextScope(initialContext), personal: initialHome.activities, projectTitles: initialHome.projectTitles,
    school: [], courses: [], personalError: '', courseError: '',
  } : null)
  const [taskPreview, setTaskPreview] = useState<CourseTaskPreview | null>(null)
  const [taskPreviewFile, setTaskPreviewFile] = useState<TaskPreviewFile | null>(null)
  const [courseStartError, setCourseStartError] = useState('')
  const courseStartAbort = useRef<AbortController | null>(null)
  const taskFileRequest = useRef<object>(null)
  // 首页发送后多留一拍悬浮气泡，让它把正文交出去再退场；对话页首条消息由同一次交接接住。
  const [homeHandoff, setHomeHandoff] = useState(false)
  const homeHandoffTimer = useRef<number | undefined>(undefined)
  const [material, setMaterial] = useState<MaterialDownload | null>(null)
  const [readingMaterial, setReadingMaterial] = useState<MaterialLocation | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loginName, setLoginName] = useState('')
  const [password, setPassword] = useState('')
  const schoolAccount = useRef<HTMLInputElement>(null)
  const [schoolEndpoint, setSchoolEndpoint] = useState('')
  const [schoolConnectOpen, setSchoolConnectOpen] = useState(false)
  const [schoolConnectError, setSchoolConnectError] = useState<string | null>(null)
  const [pendingConnection, setPendingConnection] = useState<PendingConnection | null>(null)
  const [schoolFormOpen, setSchoolFormOpen] = useState(false)
  const [disconnectTarget, setDisconnectTarget] = useState<{ key: string; name: string } | null>(null)
  const [disconnectError, setDisconnectError] = useState('')
  const disconnectTrigger = useRef<HTMLButtonElement | null>(null)
  const disconnectSection = useRef<HTMLElement | null>(null)
  const disconnectPending = useRef(false)
  const schoolStartRequest = useRef<{ requestId: string; schoolEndpoint: string } | null>(null)
  const [courseRequests, setCourseRequests] = useState<PendingCourseRequest[]>([])
  const [courseStart, setCourseStart] = useState<{ releaseId: string } | null>(null)
  const [notice, setNotice] = useState('')
  useToastFeedback(error)
  useToastFeedback(notice, 'success')
  const [reload, setReload] = useState(0)
  const epoch = useRef(0)
  const authEpoch = useRef(0)
  const pendingStatus = useRef(new Set<string>())
  const coursePrefetches = useRef(new Map<string, number | undefined>())
  const currentView = useRef({ context, key, opened })
  currentView.current = { context, key, opened }
  useEffect(() => {
    return () => {
      for (const timer of coursePrefetches.current.values()) window.clearTimeout(timer)
      coursePrefetches.current.clear()
      window.clearTimeout(homeHandoffTimer.current)
    }
  }, [])
  useEffect(() => {
    if (!context || context.profile === 'school') return
    const params = new URLSearchParams(location.search)
    const returned = params.get('schoolAuthorization')
    // The browser authorization page is gone. Do not let a stored request from
    // the old flow block the direct login form on the next launch.
    const pending = returned ? restoreSchoolConnection(context.clientNamespace, returned) : null
    setPendingConnection(pending)
    if (returned) {
      if (!pending) toast.error('学校认证请求已过期或不属于此客户端，请重新填写学校入口。')
      else rememberSchoolConnection(context.clientNamespace, pending)
      params.delete('schoolAuthorization')
      navigate({ pathname: route.pathname, search: params.toString() }, { replace: true })
    } else rememberSchoolConnection(context.clientNamespace, null)
  }, [context?.clientNamespace, context?.profile])
  useEffect(() => {
    if (!context || context.profile === 'school') return
    const namespace = context.clientNamespace
    return desktopSchoolAuthorization()?.onSchoolAuthorized?.(requestId => {
      const pending = restoreSchoolConnection(namespace, requestId)
      if (!pending || pending.expired) return
      rememberSchoolConnection(namespace, pending)
      setPendingConnection(pending)
    })
  }, [context?.clientNamespace, context?.profile])
  function rememberPendingConnection(pending: PendingConnection | null) {
    if (context) rememberSchoolConnection(context.clientNamespace, pending)
    setPendingConnection(pending)
  }
  const workspace = useRef<ActivityWorkspaceHandle>(null)
  const reopenAfterReconnect = useRef<string | null>(null)
  async function protectActivity() {
    try {
      await sessionInputProtection.leave()
      if (!currentView.current.opened) return
      if (!workspace.current) throw new Error('活动仍在准备，暂时无法保护当前内容。')
      await workspace.current.leave()
    } catch (cause) {
      // 保护失败时不能让底层事务错误（配额、事务中止）直接出现在提示里：用户要的是“停在原地别关”。
      throw new Error('本机内容尚未得到保护，请保留当前页面并复制或导出作品。', { cause })
    }
  }
  const returnFocus = useRef<{ key: string; activityId: string; scrollTop: number } | null>(null)
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (approvedSearch.current === nextLocation.search && !sessionInputProtection.hasPending()) { approvedSearch.current = null; return false }
    return (!!currentView.current.opened || sessionInputProtection.hasPending()) && currentLocation.search !== nextLocation.search
  })
  useEffect(() => {
    if (blocker.state !== 'blocked') return
    let active = true
    void protectActivity().then(() => { if (active) blocker.proceed() }).catch(cause => {
      if (active) { setError(errorText(cause)); blocker.reset() }
    })
    return () => { active = false }
  }, [blocker])
  const requestedActivity = useRef(routeActivityId)
  function rememberActivity(activity: LearningActivity | null, nextKey = key) {
    if (activity) returnFocus.current = { key: nextKey, activityId: activity.activityId,
      scrollTop: document.querySelector('.main')?.scrollTop ?? 0 }
    ++epoch.current
    setBusy(false)
    const url = new URL(location.href)
    if (!activity || activity.activityId !== url.searchParams.get('activity') || nextKey && nextKey !== key) {
      url.searchParams.delete('artifact')
      url.searchParams.delete('experiment')
      url.searchParams.delete('component')
    }
    if (activity) url.searchParams.set('activity', activity.activityId)
    else url.searchParams.delete('activity')
    if (nextKey && nextKey !== key) url.searchParams.delete('course')
    if (nextKey) url.searchParams.set('space', nextKey)
    if (url.search !== location.search) {
      approvedSearch.current = url.search
      navigate({ pathname: route.pathname, search: url.search })
    }
    if (activity && context) {
      writeValidatedOfflineActivity(context.clientNamespace, nextKey, activity)
      try { sessionStorage.setItem(`xj.works-activity.${context.clientNamespace}.${nextKey}.${activity.activityId}`, JSON.stringify(activity)) } catch { /* IndexedDB owns work protection. */ }
    }
    setOpened(activity)
  }
  function selectCourse(courseId: string | null) {
    ++contentReadEpoch.current
    const params = new URLSearchParams(currentSearch.current)
    if (courseId) {
      if (!context?.account) return
      params.set('space', context.account.key); params.delete('view'); params.delete('activity'); params.delete('artifact'); params.delete('session')
      params.set('course', courseId)
    }
    else params.delete('course')
    navigate({ pathname: route.pathname, search: params.toString() })
    setTaskPreview(null); rememberMaterial(null)
  }
  const materialUrl = useRef('')
  const authorize = new URLSearchParams(route.search).get('authorize')
  // 只在开发预览生效：教师账号需要可进入个人 Agent 亲手验收发送动效，正式构建不暴露这个入口。
  const routeParams = new URLSearchParams(route.search)
  const studentPreview = (routeParams.has('activity') && routeParams.has('lesson-preview')) || (import.meta.env.DEV && routeParams.get('student-preview') === '1')
  useEffect(() => {
    if (welcome !== 'unknown' || authorize) return
    if (!context) {
      // A failed context read belongs to the product's own recovery surface.
      if (error) setWelcome('done')
      return
    }
    const record = readFirstRun()
    if (record) {
      setFirstRun(record)
      setWelcome(record.status === 'pending' && record.role === 'student' ? 'onboarding' : 'done')
      return
    }
    // A visitor who already has a school session is not a first launch; do not interrupt.
    if (context.account?.key) {
      finishFirstRun('student', 'school', context.account.schoolName)
      setFirstRun(readFirstRun())
      setWelcome('done')
      return
    }
    setWelcome('connect')
  }, [welcome, context, error, authorize])
  const [authorizationState, setAuthorizationState] = useState<'checking' | 'pending' | 'expired' | 'missing' | 'approved' | 'error'>(authorize ? 'checking' : 'pending')
  const [authorizationAttempt, setAuthorizationAttempt] = useState(0)
  let authorizationReturnUrl: string | null = null
  if (authorize) {
    try { authorizationReturnUrl = schoolAuthorizationReturnUrl(authorize, new URLSearchParams(location.search).get('returnTo')) }
    catch { /* The client is still reachable from the tab that opened this page. */ }
  }
  const identity = context?.identities.find(item => item.key === key)?.identity
  const accountName = context?.account?.accountName ?? localLearningAccountName
  const personalKey = context?.identities.find(item => item.identity.kind === 'personal')?.key
  const schoolKey = context?.account?.key
  const roleCheckedContext = useRef<Context | null>(null)
  const schoolConnection = context?.identities.find(item => item.key === schoolKey)
  const schoolIdentity = schoolConnection?.identity
  const [pendingNotice, setPendingNotice] = useState<{ scope: string; notice: InboxNotice } | null>(null)
  useEffect(() => {
    if (welcome !== 'done' || !context?.account?.key || authorize || context.profile === 'school' || studentPreview || context === roleCheckedContext.current) return
    let alive = true
    // Teacher accounts own the teacher workspace; this also covers a completed login/binding.
    api('member-permissions', undefined, context.account.key)
      .then(value => { if (alive && memberPermissionsSchema.parse(value).canManageCourses) location.replace('/?teacher=overview') })
      .catch(() => {})
    return () => { alive = false }
  }, [welcome, context?.account?.key, context?.clientNamespace, context?.profile, authorize, studentPreview])
  useEffect(() => {
    if (!authorize) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController()
    const abort = setTimeout(() => controller.abort(), 10000)
    setAuthorizationState('checking')
    void api('connections/status?requestId=' + encodeURIComponent(authorize), undefined, undefined, controller.signal).then(value => {
      if (!alive) return
      const status = value as { state?: unknown; expiresAt?: unknown }
      const state = status.state === 'pending' || status.state === 'approved' || status.state === 'expired' || status.state === 'missing'
        ? status.state : 'error'
      setAuthorizationState(state)
      if (state === 'pending' && typeof status.expiresAt === 'string') {
        const remaining = new Date(status.expiresAt).getTime() - Date.now()
        if (remaining <= 0) setAuthorizationState('expired')
        else timer = setTimeout(() => { if (alive) setAuthorizationState('expired') }, remaining)
      }
    }).catch(() => { if (alive) setAuthorizationState('error') })
    return () => { alive = false; clearTimeout(abort); if (timer) clearTimeout(timer); controller.abort() }
  }, [authorize, authorizationAttempt])
  const schoolLoginRequired = context?.profile === 'school' && !context.identities.some(item => item.key === 'school')
  useEffect(() => { if (schoolLoginRequired) schoolAccount.current?.focus() }, [schoolLoginRequired])
  const unavailableRoute = !!context && !!(new URLSearchParams(route.search).get('activity') || selectedCourseId) && !!routeSpace
    && !knownSpaceKey(context, routeSpace, routeActivityId, legacyActivity)
  const needsModelSelection = modelsOpen ? settingsPage === 'models' || settingsPage === 'agent' : !!routeActivityId || agentOpen
  const modelSelection = useModelSelection(identity, key, context?.clientNamespace ?? '', false, needsModelSelection)
  const pendingKey = context && identity ? `xj.activity-request.${context.clientNamespace}.${identity.environmentId}.${identity.spaceId}.${identity.principalId}` : ''
  const personalIdentity = context?.identities.find(item => item.key === personalKey)?.identity
  // 通道与定时任务写在本机学习数据里，只有本地个人空间有；学校空间不构造客户端，也不显示入口。
  const channelsClient = useMemo(() => context && context.profile === 'local' && personalIdentity && personalKey
    ? new ChannelsTasksClient({ identity: personalIdentity, spaceKey: personalKey, namespace: context.clientNamespace })
    : null, [context?.profile, context?.clientNamespace, personalIdentity, personalKey])
  const conversationHistory = useAgentSessionHistory(context && personalIdentity && personalKey
    ? { identity: personalIdentity, spaceKey: personalKey, namespace: context.clientNamespace } : undefined,
  contextVerified && (agentOpen || tasksOpen) && !modelsOpen && !routeActivityId)
  const sessionVisible = contextVerified && agentOpen && !modelsOpen && !routeActivityId && key === personalKey
  const pagePersonalHistory = context?.profile === 'local' && !context.readOnly && !context.account
    && context.identities.length === 1 && personalKey === 'personal'
  const firstSessionRead = useMemo(() => sessionVisible && routeSessionId && conversationHistory.client
    ? createInitialSessionRead(conversationHistory.client, routeSessionId, pagePersonalHistory) : undefined,
  [sessionVisible, conversationHistory.client, routeSessionId, pagePersonalHistory])
  useEffect(() => { firstSessionRead?.preload() }, [firstSessionRead])
  const coursePendingKey = context && identity?.kind === 'school'
    ? `xj.course-activity-request.${context.clientNamespace}.${identity.environmentId}.${identity.spaceId}.${identity.principalId}` : ''
  const activityAuthorized = !!opened && !!identity && contextVerified && activityBelongsTo(opened, identity)

  const indexActivity = activityAuthorized && opened.status === 'open' && opened.purpose !== 'preview' && !modelsOpen && !authorize
    && context?.workspaceMaterialIndex && !context.readOnly ? opened.activityId : undefined
  useEffect(() => {
    if (!indexActivity || !identity || !key || !context) return
    const prepare = () => { void learningSubjectRequest(identity, key, context.clientNamespace, 'workspace-index/prepare',
      { activityId: indexActivity }).catch(() => {}) }
    prepare()
    window.addEventListener('online', prepare)
    return () => window.removeEventListener('online', prepare)
  }, [indexActivity, identity, key, context?.clientNamespace])

  const ocrNamespace = OcrSettings && contextVerified && context?.profile === 'local' && context.deviceOcr && !context.readOnly
    ? context.clientNamespace : undefined
  const ocrActivityId = activityAuthorized && !modelsOpen && !authorize ? opened?.activityId : undefined
  useEffect(() => {
    if (!OcrSettings || !ocrNamespace || !ocrActivityId || !identity || !key) return
    const prepare = () => { void learningSubjectRequest(identity, key, ocrNamespace, 'ocr/prepare',
      { activityId: ocrActivityId }).catch(() => {}) }
    prepare()
    window.addEventListener('online', prepare)
    return () => window.removeEventListener('online', prepare)
  }, [ocrActivityId, identity, key, ocrNamespace])

  function scheduleCoursePrefetch(owner: SpaceIdentity, course: Pick<CourseRelease, 'releaseId' | 'contentDigest' | 'materials'>, spaceKey: string) {
    if (!context || !course.materials.length) return
    const namespace = context.clientNamespace
    if (offlineReleaseSynced(namespace, spaceKey, owner, course)) return
    const syncKey = JSON.stringify([namespace, spaceKey, course.releaseId])
    if (coursePrefetches.current.has(syncKey)) return
    const timer = window.setTimeout(() => {
      const active = currentView.current.context
      if (active?.clientNamespace !== namespace || !active.identities.some(item => item.key === spaceKey)) {
        coursePrefetches.current.delete(syncKey)
        return
      }
      coursePrefetches.current.set(syncKey, undefined)
      void materialCache.prefetch(owner, course, spaceKey, namespace, course.materials).then(completed => {
        const ready = course.materials.every(material => completed.has(material.sha256))
        const synced = setOfflineReleaseSynced(namespace, spaceKey, owner, course.releaseId, ready)
        const selected = currentView.current
        if (selected.key === spaceKey && selected.context?.clientNamespace === namespace)
          setTaskPreview(current => current?.releaseId === course.releaseId ? { ...current, synced } : current)
      }).catch(() => {}).finally(() => coursePrefetches.current.delete(syncKey))
    }, 600)
    coursePrefetches.current.set(syncKey, timer)
  }

  useEffect(() => {
    const course = opened?.course
    if (!course || !contextVerified || !context) return
    const owner = context.identities.find(item => item.identity.environmentId === opened.identity.environmentId
        && item.identity.spaceId === opened.identity.spaceId
        && item.identity.principalId === opened.identity.principalId)
    if (!owner) return
    scheduleCoursePrefetch(owner.identity, course, owner.key)
  }, [opened?.activityId, opened?.course?.releaseId, contextVerified, context?.clientNamespace])

  useEffect(() => { setArchiveOpen(false); setHistoryQuery('') }, [pendingKey])

  function rememberMaterial(next: MaterialDownload | null) {
    if (materialUrl.current) URL.revokeObjectURL(materialUrl.current)
    materialUrl.current = next?.url ?? ''
    setMaterial(next)
    setReadingMaterial(null)
  }
  useEffect(() => () => { if (materialUrl.current) URL.revokeObjectURL(materialUrl.current) }, [])

  async function refreshContext(prefer?: string, generation = epoch.current) {
    const authentication = authEpoch.current
    await protectActivity()
    const next = normalizeContext(await api('context') as Context)
    if (generation !== epoch.current || authentication !== authEpoch.current) return false
    await protectActivity()
    if (generation !== epoch.current || authentication !== authEpoch.current) return false
    const nextKey = prefer && next.identities.some(item => item.key === prefer) ? prefer
      : next.identities.some(item => item.key === key) ? key : next.identities[0]?.key ?? ''
    rememberActivity(null, nextKey); setTaskPreview(null); rememberMaterial(null)
    try { sessionStorage.setItem('xj.works-context.v1', JSON.stringify(next)) } catch { /* Optional reopening hint only. */ }
    writeOfflineContext(next)
    setContextVerified(true)
    setContext(next)
    setReload(value => value + 1)
    setKey(nextKey)
    return next
  }
  useEffect(() => {
    let disposed = false
    void (initialContext ? Promise.resolve(initialContext) : api('context', undefined, undefined, undefined, true)).then(async result => {
      const next = normalizeContext(result as Context)
      // Resolve the teacher surface before the student shell mounts. Redirecting
      // after rendering makes a direct visit visibly flash the student home first.
      // A school authorization request must stay on this page so the approval
      // action is reachable even when the account is already signed in.
      // The direct school entry keeps its default student landing.
      if (next.account?.key && !authorize && next.profile !== 'school' && !studentPreview) {
        try {
          const permissions = await api('member-permissions', undefined, next.account.key)
          if (disposed) return
          if (memberPermissionsSchema.parse(permissions).canManageCourses) { location.replace('/?teacher=overview'); return }
          roleCheckedContext.current = next
        } catch { /* A failed probe keeps the student surface available. */ }
      }
      if (!disposed) {
        writeOfflineContext(next)
        setContextVerified(true)
        setContext(next)
        try { sessionStorage.setItem('xj.works-context.v1', JSON.stringify(next)) } catch { /* Optional hint. */ }
        const preferred = new URLSearchParams(location.search).get('space')
        setKey(preferredKey(next, preferred, agentOpen && !requestedActivity.current, legacyActivity))
      }
    }).catch(error => {
      if (disposed) return
      try {
        if (!networkOffline(error)) {
          clearOfflineContext()
          sessionStorage.removeItem('xj.works-context.v1')
          throw error
        }
        const fallback = readOfflineContext()
        if (!fallback) throw error
        const cached = normalizeContext(fallback)
        const preferred = new URLSearchParams(location.search).get('space')
        const selected = cached.identities.find(i => i.key === preferredKey(cached, preferred, agentOpen && !requestedActivity.current, legacyActivity))
        if (!selected) throw error
        setContextVerified(false); setContext(cached); setKey(selected.key)
      } catch { setError(errorText(error)) }
    })
    return () => { disposed = true }
  }, [])
  useEffect(() => {
    if (contextVerified || !context) return
    let checking = false
    const timer = setInterval(() => {
      if (checking) return
      checking = true
      const generation = epoch.current
      const authentication = authEpoch.current
      void api('context').then(async value => {
        if (generation !== epoch.current || authentication !== authEpoch.current) return
        await protectActivity()
        if (generation !== epoch.current || authentication !== authEpoch.current) return
        const next = normalizeContext(value as Context)
        // 恢复请求可能早于当前活动挂载完成；按最新视图保留已打开或 URL 请求的活动，避免恢复后落回列表。
        requestedActivity.current = currentView.current.opened?.activityId ?? requestedActivity.current
        reopenAfterReconnect.current = requestedActivity.current
        writeOfflineContext(next)
        setContext(next); setContextVerified(true); setReload(n => n + 1)
        setKey(old => next.identities.some(i => i.key === old) ? old : next.identities[0]?.key ?? '')
        try { sessionStorage.setItem('xj.works-context.v1', JSON.stringify(next)) } catch { /* Optional hint. */ }
      }).catch(() => {}).finally(() => { checking = false })
    }, 3000)
    return () => clearInterval(timer)
  }, [contextVerified, context, opened])
  const homeVisible = !agentOpen && !modelsOpen && !new URLSearchParams(route.search).has('activity') && !unavailableRoute
  const homeScope = useMemo(() => context ? contextScope(context) : '', [context])
  const readCache = useMemo(() => new LearningReadCache(), [homeScope, reload, contextVerified])
  const firstWorks = useRef<{ cache: LearningReadCache; scope: string; result: Promise<unknown> } | undefined>(undefined)
  const takeFirstWorks = useCallback((scope: string) => {
    const read = firstWorks.current
    if (read?.cache !== readCache || read.scope !== scope) return
    firstWorks.current = undefined
    return read.result
  }, [readCache])
  const activityView = useRef({ homeScope, readCache, key, pendingKey })
  activityView.current = { homeScope, readCache, key, pendingKey }
  const offlineActivities = async (space: string): Promise<LearningActivity[]> => {
    const owner = context?.identities.find(item => item.key === space)?.identity
    if (!context || !owner) return []
    const entries = listStoredActivities(context.clientNamespace, space, owner)
    const parsed = await Promise.all(entries.map(entry => parseActivity(entry).catch(() => null)))
    return parsed.filter((activity): activity is LearningActivity => activity !== null)
  }
  const rememberActivities = (space: string, values: LearningActivity[]) => {
    if (!context) return
    for (const activity of values) {
      // Device registrations may still be downloading. A successful detail read saves the offline workspace.
      if (space.startsWith('school:') && activity.course) continue
      writeValidatedOfflineActivity(context.clientNamespace, space, activity)
    }
  }
  const loadActivity = async (space: string, id: string, signal?: AbortSignal, expected?: LearningActivity) => {
    const owner = context?.identities.find(item => item.key === space)?.identity
    const saved = context && owner ? readStoredActivity(context.clientNamespace, space, owner, id) : null
    const stored = saved ? await parseActivity(saved).catch(() => null) : null
    const offline = !expected || expected.course?.releaseId === stored?.course?.releaseId
      && expected.course?.contentDigest === stored?.course?.contentDigest ? stored : null
    if (!contextVerified && offline) return offline
    try {
      const activity = await parseActivity(await api('activities/' + id, undefined, space, signal))
      if (!owner || !activityBelongsTo(activity, owner) || activity.activityId !== id
        || expected?.course && (expected.course.courseId !== activity.course?.courseId || expected.course.taskId !== activity.course?.taskId))
        throw new Error('活动归属不匹配。')
      return activity
    } catch (cause) { if (offline && networkOffline(cause)) return offline; throw cause }
  }
  const readActivity = (space: string, id: string) => readCache.read(space, 'activities/' + id, () => loadActivity(space, id))
  const fetchActivities = async (space: string): Promise<ActivityList> => {
    if (!contextVerified) return { activities: await offlineActivities(space) }
    try {
      const list = await parseActivityList(await api(space === personalKey ? 'activities?view=home' : 'activities', undefined, space))
      rememberActivities(space, list.activities)
      return list
    } catch (cause) {
      if (context && networkOffline(cause)) return { activities: await offlineActivities(space) }
      throw cause
    }
  }
  const readActivities = (space: string, maxAgeMs = 30000) => readCache.read(space, 'activities', () => fetchActivities(space), { maxAgeMs })
  const readCourses = (space: string) => readCache.read<CourseCatalog>(space, 'courses', async () => {
    const catalog = courseCatalogSchema.parse(await api('courses', undefined, space))
    if (catalog.offline) return { ...catalog, checkedAt: catalog.checkedAt ?? readCourseCatalogCache(homeScope)?.savedAt }
    return { ...catalog, checkedAt: catalog.checkedAt ?? new Date().toISOString() }
  }, { maxAgeMs: 1000, preferPending: true })
  const catalogView = (catalog: CourseCatalog) => {
    if (!catalog.offline && catalog.checkedAt) writeCourseCatalogCache(homeScope, catalog.courses, catalog.checkedAt)
    return { courses: catalog.courses, courseSyncedAt: catalog.checkedAt, courseSnapshot: catalog.offline, courseError: '' }
  }
  function publishActivity(activity: LearningActivity, space = key) {
    const view = activityView.current
    if (view.homeScope !== homeScope) return
    const cache = view.readCache
    cache.set(space, 'activities/' + activity.activityId, activity)
    const previous = cache.peek<ActivityList>(space, 'activities') ?? readCache.peek<ActivityList>(space, 'activities')
    const next = [activity, ...(previous?.activities ?? []).filter(item => item.activityId !== activity.activityId)]
    cache.set(space, 'activities', { ...previous, activities: next })
    setHomeData(previous => previous?.scope === homeScope ? { ...previous,
      ...(space === personalKey ? { personal: next } : { school: next }) } : previous)
  }
  useEffect(() => {
    if (modelsOpen) {
      if (settingsPage === 'models' || settingsPage === 'agent') void loadModelSettings().catch(() => {})
    } else if (!routeActivityId && agentOpen) prepareAgent(!!routeSessionId)
  }, [routeActivityId, agentOpen, modelsOpen, settingsPage, routeSessionId])
  const needsWorkspace = !!(routeActivityId || opened)
  useEffect(() => {
    if (!needsWorkspace || workspaceModule) return
    // Start alongside the activity read, and mount directly when both arrive.
    // A second Suspense reveal would keep the editor hidden after the module is ready.
    let active = true
    void loadActivityRoute().then(module => { if (active) setWorkspaceModule(module) },
      cause => { if (active) setError(errorText(cause)) })
    return () => { active = false }
  }, [needsWorkspace, workspaceModule])
  useEffect(() => {
    if (!context || !homeVisible) return
    const controller = new AbortController()
    if (initialHomeRead.current) {
      if (initialContext && personalKey && homeScope === contextScope(initialContext)) {
        readCache.set(personalKey, 'activities', initialHomeRead.current)
        rememberActivities(personalKey, initialHomeRead.current.activities)
      }
      initialHomeRead.current = undefined
    }
    const personal = personalKey ? readCache.peek<ActivityList>(personalKey, 'activities') : undefined
    const persistentCourses = schoolKey ? readCourseCatalogCache(homeScope) : null
    const snapshot: HomeData = { scope: homeScope, projectTitles: personal?.projectTitles,
      personal: personalKey ? personal?.activities ?? null : [],
      school: schoolKey ? readCache.peek<ActivityList>(schoolKey, 'activities')?.activities ?? null : [],
      courses: schoolKey ? readCache.peek<CourseCatalog>(schoolKey, 'courses')?.courses ?? null : [],
      personalError: '', courseError: '' }
    setHomeData(previous => previous?.scope === homeScope ? { ...previous, personalError: '', courseError: '' } : snapshot)
    const update = (patch: Partial<HomeData>) => {
      if (!controller.signal.aborted) setHomeData(previous => previous?.scope === homeScope ? { ...previous, ...patch } : previous)
    }
    // A local snapshot may paint while the verified network read is in flight.
    for (const [space, field] of [[personalKey, 'personal'], [schoolKey, 'school']] as const) {
      if (!space || !contextVerified || snapshot[field] !== null) continue
      void offlineActivities(space).then(activities => {
        if (activities.length && !readCache.peek(space, 'activities')) update({ [field]: activities })
      })
    }
    if (personalKey) void readActivities(personalKey).then(value => {
      update({ personal: value.activities, projectTitles: value.projectTitles })
    }).catch(cause => update({ personalError: errorText(cause) }))
    if (schoolKey) {
      const revealCached = () => {
        if (persistentCourses) update({ courses: persistentCourses.courses, courseSyncedAt: persistentCourses.savedAt, courseSnapshot: true })
      }
      const slowTimer = window.setTimeout(revealCached, 1000)
      void readActivities(schoolKey).then(value => {
        update({ school: value.activities })
      }).catch(() => { /* Keep course status unknown when its activities cannot be read. */ })
      if (contextVerified) void readCourses(schoolKey).then(value => {
        if (!controller.signal.aborted) update(catalogView(value))
      }).catch(cause => {
        if (persistentCourses && networkOffline(cause)) revealCached()
        else update({ courses: null, courseError: errorText(cause) })
      }).finally(() => window.clearTimeout(slowTimer))
      controller.signal.addEventListener('abort', () => window.clearTimeout(slowTimer), { once: true })
    }
    return () => controller.abort()
  }, [homeVisible, readCache, contextVerified, selectedCourseId])
  /* 课程与任务不靠手动刷新：前台可见时定时读最新的课程目录、活动状态，切回页面或恢复网络立即补一次。 */
  const refreshHomeData = async () => {
    if (!context || !contextVerified) return
    const scope = homeScope
    const cache = readCache
    const generation = epoch.current
    const apply = (patch: Partial<HomeData>) => {
      const view = activityView.current
      if (view.homeScope !== scope || view.readCache !== cache || generation !== epoch.current) return
      setHomeData(previous => previous?.scope === scope ? { ...previous, ...patch } : previous)
    }
    const reads: Promise<void>[] = []
    if (personalKey) reads.push(readActivities(personalKey, 0).then(value => apply({ personal: value.activities })).catch(() => {}))
    if (schoolKey) {
      reads.push(readActivities(schoolKey, 0).then(value => apply({ school: value.activities })).catch(() => {}))
      reads.push(readCourses(schoolKey).then(catalog => apply(catalogView(catalog))).catch(() => {}))
    }
    await Promise.all(reads)
  }
  useViewPolling(() => refreshHomeData(), `${homeScope}:${selectedCourseId ?? 'courses'}`, 30_000,
    !!context && contextVerified && homeVisible && !!homeScope, undefined, false)
  useEffect(() => {
    if (!schoolKey || !contextVerified || !context) return
    const accepted = (event: Event) => {
      const releaseId = (event as CustomEvent<{ releaseId?: unknown }>).detail?.releaseId
      if (typeof releaseId !== 'string') return
      const submitted = (courses: Course[]) => courses.map(course => ({ ...course, tasks: course.tasks.map(task => ({
        ...task, releases: task.releases.map(release => release.releaseId === releaseId ? { ...release, submitted: true } : release),
      })) }))
      // The receipt confirms one release. Recheck the school's catalog on the next visit.
      readCache.drop(schoolKey, 'courses')
      const snapshot = readCourseCatalogCache(homeScope)
      if (snapshot) writeCourseCatalogCache(homeScope, submitted(snapshot.courses), snapshot.savedAt)
      setHomeData(previous => previous?.scope === homeScope && previous.courses
        ? { ...previous, courses: submitted(previous.courses) } : previous)
    }
    window.addEventListener('xj:submission-accepted', accepted)
    return () => window.removeEventListener('xj:submission-accepted', accepted)
  }, [context?.clientNamespace, contextVerified, homeScope, readCache, schoolKey])
  const visibleHome = homeData?.scope === homeScope ? homeData : null
  const legacyTaskSummary = useMemo(() => {
    const binding = opened?.course
    if (!binding || binding.taskContent !== undefined) return
    const courses = visibleHome?.courses ?? readCourseCatalogCache(homeScope)?.courses
    return courses?.find(course => course.courseId === binding.courseId)?.tasks.find(task => task.taskId === binding.taskId)?.summary
  }, [opened?.course, visibleHome?.courses, homeScope])
  useLayoutEffect(() => {
    const preview = document.getElementById('local-home-preview')
    if (!preview) return
    const localMember = context?.identities.find(item => item.key === 'personal')?.identity
    const subject = localMember && JSON.stringify([context?.clientNamespace, localMember.environmentId, localMember.spaceId, localMember.principalId])
    if (homeVisible && !error && (!context || contextVerified && !context.account && subject && encodeURIComponent(subject) === preview.dataset.subject
      && !visibleHome?.personal && !visibleHome?.personalError)) return
    preview.remove()
    document.getElementById('root')?.removeAttribute('hidden')
  }, [context, contextVerified, error, homeVisible, visibleHome])
  const schoolNotifications = useCourseInbox({ identity: schoolIdentity, spaceKey: schoolKey,
    namespace: context?.clientNamespace ?? '', enabled: !!contextVerified && !context?.readOnly && !authorize,
    onAnnounce: events => setNotificationEvents(previous => {
      const known = new Set(previous.map(inboxEventId))
      return [...events.filter(event => !known.has(inboxEventId(event))), ...previous].slice(0, 4)
    }),
    refreshCatalog: async () => {
      if (!schoolKey || !schoolIdentity || !context) return
      const scope = homeScope
      const catalog = await readCourses(schoolKey)
      if (activityView.current.homeScope !== scope || activityView.current.readCache !== readCache) return
      const patch = catalogView(catalog)
      setHomeData(previous => previous?.scope === scope ? { ...previous, ...patch }
        : { scope, personal: null, school: null, personalError: '', ...patch })
      if (!catalog.offline && key === schoolKey) {
        const fixed = taskPreview?.detail ?? opened?.course
        if (fixed && catalogAllowsRelease(catalog.courses, fixed.releaseId))
          scheduleCoursePrefetch(schoolIdentity, fixed, schoolKey)
      }
    },
  })
  const legacyTitles = usePersonalProjectTitles(visibleHome?.projectTitles === undefined ? visibleHome?.personal ?? null : null,
    personalKey, context?.clientNamespace ?? '', contextVerified)

  useEffect(() => {
    const target = returnFocus.current
    if (opened || !homeVisible || !visibleHome || !target || target.key !== key) return
    const frame = requestAnimationFrame(() => {
      const button = document.querySelector<HTMLButtonElement>(`[data-activity-id="${CSS.escape(target.activityId)}"]`)
      if (!button) return
      button.focus({ preventScroll: true })
      const main = document.querySelector('.main')
      if (main) main.scrollTop = target.scrollTop
      returnFocus.current = null
    })
    return () => cancelAnimationFrame(frame)
  }, [opened, homeVisible, visibleHome, key])

  useEffect(() => {
    ++epoch.current
    const controller = new AbortController()
    const restoreCoursePending = (event?: StorageEvent) => {
      if (!coursePendingKey || event?.key && event.key !== coursePendingKey && !event.key.startsWith(coursePendingKey + '.')) return
      try { setCourseRequests(pendingCourseRequests(coursePendingKey)) }
      catch { setError('无法读取上次课程活动请求，请检查浏览器存储。') }
    }
    const retire = () => {
      ++epoch.current
      controller.abort()
      window.removeEventListener('storage', restoreCoursePending)
    }
    setOpened(null); setTaskPreview(null); setCourseRequests([]); rememberMaterial(null)
    setError(''); setBusy(false)
    if (coursePendingKey) {
      restoreCoursePending()
      window.addEventListener('storage', restoreCoursePending)
    }
    if (key && pendingKey) {
      if (!contextVerified && context && identity) {
        try {
          const activityId = requestedActivity.current
          if (activityId) {
            const offline = readStoredActivity(context.clientNamespace, key, identity, activityId)
            const saved = sessionStorage.getItem(`xj.works-activity.${context.clientNamespace}.${key}.${activityId}`)
            if (offline || saved) void parseActivity(offline ?? JSON.parse(saved!)).then(activity => {
              if (controller.signal.aborted) return
              if (activity.activityId !== activityId || !activityBelongsTo(activity, identity)) throw new Error('活动归属不匹配。')
              writeValidatedOfflineActivity(context.clientNamespace, key, activity)
              setOpened(activity)
            }).catch(() => { if (!controller.signal.aborted) setError('无法读取原活动定位。已保留的作品没有被改动。') })
          }
        } catch { setError('无法读取原活动定位。已保留的作品没有被改动。') }
        return retire
      }
    }
    return retire
  }, [key, pendingKey, coursePendingKey, reload, contextVerified])

  useEffect(() => {
    ++contentReadEpoch.current
    ++actionEpoch.current
    setBusy(false)
    setCourseStart(null)
    setTaskPreview(null); rememberMaterial(null)
  }, [selectedCourseId, key])

  useEffect(() => {
    const activityId = new URLSearchParams(route.search).get('activity')
    setTaskPreview(current => current && (current.search === route.search || current.activityId && current.activityId === activityId) ? current : null)
  }, [route.search])

  // Browser history uses the same leave gate as buttons. A route is only read after that gate succeeds.
  useEffect(() => {
    const readGeneration = ++routeReadEpoch.current
    const controller = new AbortController()
    const retire = () => controller.abort()
    if (!context || modelsOpen && !currentView.current.opened) return
    const params = new URLSearchParams(route.search)
    const activityId = params.get('activity')
    const requestedSpace = params.get('space') ?? (params.has('course') && !activityId ? schoolKey ?? null : null)
    const desiredKey = agentOpen && !activityId ? personalKey ?? currentView.current.key
      : knownSpaceKey(context, requestedSpace, activityId, legacyActivity) ?? requestedSpace ?? preferredKey(context, null)
    if ((activityId || params.has('course')) && !context.identities.some(item => item.key === desiredKey)) {
      setOpened(null); setError('此活动属于未登录的学校账号，请在设置中登录原账号后打开。'); return retire
    }
    requestedActivity.current = activityId
    if (desiredKey !== currentView.current.key) {
      if (!context.identities.some(item => item.key === desiredKey)) return retire
      requestedActivity.current = activityId
      setOpened(null); setKey(desiredKey)
      return retire
    }
    const restoring = contextVerified && activityId !== null && reopenAfterReconnect.current === activityId
    reopenAfterReconnect.current = null
    // The reset effect clears the offline view in the same commit. Re-read even if it is still mounted here.
    if (!restoring && activityId === (currentView.current.opened?.activityId ?? null)) return retire
    if (!activityId) { ++epoch.current; setOpened(null); setBusy(false); return retire }
    const generation = ++epoch.current
    const search = route.search
    const applies = () => !controller.signal.aborted && generation === epoch.current
      && readGeneration === routeReadEpoch.current && currentSearch.current === search
    setOpened(null); setError(''); rememberMaterial(null)
    // Opening a device course can outlast an ordinary query. Navigation cancels the wait.
    const deviceCourse = desiredKey.startsWith('school:')
    const detail = deviceCourse ? loadActivity(desiredKey, activityId, controller.signal) : readActivity(desiredKey, activityId)
    void detail.then(value => {
      if (applies()) {
        const activity = deviceCourse ? value : readCache.peek<LearningActivity>(desiredKey, 'activities/' + activityId) ?? value
        if (deviceCourse) readCache.set(desiredKey, 'activities/' + activityId, activity)
        writeValidatedOfflineActivity(context.clientNamespace, desiredKey, activity)
        try { sessionStorage.setItem(`xj.works-activity.${context.clientNamespace}.${desiredKey}.${activity.activityId}`, JSON.stringify(activity)) } catch { /* Optional reopening hint. */ }
        setOpened(activity)
        returnFocus.current ??= { key: desiredKey, activityId: activity.activityId, scrollTop: 0 }
      }
    }).catch(cause => { if (applies()) setError(errorText(cause)) })
    return retire
  }, [route.search, context?.clientNamespace, key, pendingKey, contextVerified, schoolKey, personalKey, reload])

  async function action(operation: (generation: number) => Promise<void>, options: { onError?: (message: string) => void } = {}) {
    const generation = epoch.current
    const operationId = ++actionEpoch.current
    const startedSearch = currentSearch.current
    setBusy(true); setError(''); setNotice('')
    try { await operation(generation) } catch (error) {
      if ((error as { name?: string }).name === 'AbortError') return
      const message = errorText(error)
      if (options.onError) options.onError(message)
      else if (operationId === actionEpoch.current && generation === epoch.current && startedSearch === currentSearch.current) setError(message)
    }
    finally { if (operationId === actionEpoch.current && generation === epoch.current) setBusy(false) }
  }
  function clearCoursePending(input: PendingCourseRequest) {
    if (coursePendingKey) removeCourseRequest(coursePendingKey, input)
    setCourseRequests(current => current.filter(request => request.requestId !== input.requestId))
  }
  async function startCourse(releaseId: string) {
    if (!coursePendingKey || context?.readOnly) return
    courseStartAbort.current?.abort()
    const controller = new AbortController()
    courseStartAbort.current = controller
    setCourseStartError('')
    const startedAt = Date.now()
    const generation = epoch.current
    const startedSearch = currentSearch.current
    const startedAction = actionEpoch.current
    const selected = key
    const previewAtStart = taskPreview?.detail?.releaseId === releaseId && taskPreview.search === startedSearch ? taskPreview : null
    const applies = () => !controller.signal.aborted && generation === epoch.current && startedSearch === currentSearch.current && startedAction === actionEpoch.current
    const enter = (activity: LearningActivity) => {
      if (!applies()) return
      if (previewAtStart) {
        // Hand the preview's surface to the workspace shell instead of stacking a closing dialog on top of it.
        setTaskPreview(current => current === previewAtStart ? null : current)
        setTaskPreviewFile(null)
      }
      rememberActivity(activity)
      publishActivity(activity, selected)
    }
    const openOrCreate = async () => {
      const { activitySchema, courseActivityResultSchema } = await loadCourseActivities()
      if (!applies()) return
      let pending = courseRequest(coursePendingKey, releaseId)
      let existing: LearningActivity | undefined
      if (!pending && previewAtStart) {
        existing = previewEntry?.activity?.course?.releaseId === releaseId ? previewEntry.activity : undefined
        if (!existing) {
          let values: LearningActivity[] = []
          try {
            const lookup = selected.startsWith('school:') ? 'activities?releaseId=' + releaseId : 'activities'
            values = (await api(lookup, undefined, selected, controller.signal) as unknown[]).map(item => activitySchema.parse(item))
            rememberActivities(selected, values)
          } catch (cause) {
            if (!networkOffline(cause)) throw cause
            values = await offlineActivities(selected)
            if (!values.some(activity => activity.course?.releaseId === releaseId)) throw cause
          }
          const { courseId, task } = previewAtStart
          existing = courseTaskEntry(values, courseId, task.taskId, [releaseId]).activity
          pending = courseRequest(coursePendingKey, releaseId)
        }
      }
      if (!applies()) return
      if (!pending && existing) {
        enter(selected.startsWith('school:') ? await loadActivity(selected, existing.activityId, controller.signal, existing) : existing)
        return
      }
      if (!pending && !previewAtStart) return
      if (!contextVerified) {
        existing = (await offlineActivities(selected)).find(activity => activity.course?.releaseId === releaseId)
        if (!existing) throw new Error('这份任务尚未同步到本机。登录学校后可继续打开。')
        enter(existing)
        return
      }
      const input = pending ?? createCourseActivitySchema.parse({ requestId: crypto.randomUUID(), releaseId })
      saveCourseRequest(coursePendingKey, input)
      setCourseRequests(current => [...current.filter(request => request.releaseId !== releaseId), input])
      try {
        const raw = await api('course-activity-results/' + input.requestId, undefined, selected, controller.signal)
        const result = raw === null ? null : courseActivityResultSchema.parse(raw)
        if (result?.state === 'rejected') {
          clearCoursePending(input)
          throw Object.assign(new Error(messages[result.error ?? 'missing'] ?? '课程活动未能建立。'), { code: result.error ?? 'missing' })
        }
        const activity = result?.state === 'accepted' && result.activity
          ? activitySchema.parse(result.activity)
          : activitySchema.parse(await api('course-activities', input, selected, controller.signal))
        clearCoursePending(input)
        enter(activity)
      } catch (error) {
        if (controller.signal.aborted) return
        const code = (error as { code?: string }).code
        if (code && definitive.has(code)) clearCoursePending(input)
        throw error
      }
    }
    const attempt = { releaseId }
    setCourseStart(attempt)
    try {
      // Serialize the lookup and start for one release across tabs of this school account.
      if (navigator.locks) await navigator.locks.request(`${coursePendingKey}.${releaseId}`, async () => {
        if (!controller.signal.aborted) await openOrCreate()
      })
      else await openOrCreate()
    } catch (cause) {
      if (applies()) throw cause
    } finally {
      const remaining = 1000 - (Date.now() - startedAt)
      if (remaining > 0) await new Promise(resolve => window.setTimeout(resolve, remaining))
      if (courseStartAbort.current === controller) courseStartAbort.current = null
      setCourseStart(current => current === attempt ? null : current)
    }
  }
  function discardCoursePending(input: PendingCourseRequest) {
    clearCoursePending(input); setError(''); setNotice('')
  }
  async function openActivity(activityId: string, _asConversation = false, sourceKey = key, courseId?: string,
    target?: { experiment?: { requestId: string; bindingKey: string }; message?: WorkspaceMessageLocation }) {
    const owner = context?.identities.find(item => item.key === sourceKey)
    if (!context || !owner) return
    if (contextVerified) {
      if (!sourceKey.startsWith('school:')) void readActivity(sourceKey, activityId).catch(() => {})
      // A click can overlap the first works read with navigation and module loading. Durable local edits still win.
      if (!context.readOnly && owner.identity.kind === 'personal' && currentView.current.opened?.activityId !== activityId) {
        const scope = workspaceScope(context.clientNamespace, { identity: owner.identity, activityId })
        if (firstWorks.current?.scope !== scope || firstWorks.current.cache !== readCache) {
          const result = learningSubjectRequest(owner.identity, sourceKey, context.clientNamespace, 'workspaces/' + activityId)
          const read = { cache: readCache, scope, result }
          firstWorks.current = read
          const forget = () => { if (firstWorks.current === read) firstWorks.current = undefined }
          void result.then(() => window.setTimeout(forget, 2000), forget)
        }
      }
    }
    prepareActivity()
    await protectActivity()
    returnFocus.current = { key: sourceKey, activityId, scrollTop: document.querySelector('.main')?.scrollTop ?? 0 }
    const params = new URLSearchParams(currentSearch.current)
    params.set('activity', activityId); params.set('space', sourceKey); params.delete('artifact')
    if (courseId) params.set('course', courseId)
    else params.delete('course')
    params.delete('view'); params.delete('session')
    params.delete('experiment'); params.delete('component')
    if (target?.experiment) { params.set('experiment', target.experiment.requestId); params.set('component', target.experiment.bindingKey) }
    navigate({ pathname: route.pathname, search: params.toString() }, { state: target?.message ? { citedMessage: target.message } : null })
  }
  async function openWorkspaceMessage(source: WorkspaceMessageSource) {
    if (!context || !contextVerified) throw new Error()
    const key = source.reference.sourceId === 'local-personal' ? personalKey : source.reference.sourceId
    const original = context.identities.find(item => item.key === key)
    if (!original) throw new Error()
    const search = currentSearch.current, authentication = authEpoch.current
    const result = await learningSubjectRequest(original.identity, original.key, context.clientNamespace, 'workspace-message-location', source)
    const message = workspaceMessageLocationSchema.parse({ source, position: (result as { position?: unknown })?.position })
    if (currentSearch.current === search && authEpoch.current === authentication)
      await openActivity(source.activityId, false, original.key, undefined, { message })
  }
  async function changeStatus(activity: LearningActivity, source = key) {
    const owner = context?.identities.find(item => item.key === source)?.identity
    if (!context || !contextVerified || context.readOnly || !owner || !activityBelongsTo(activity, owner))
      throw new Error('当前学习空间无法更新该活动。')
    const authentication = authEpoch.current
    const pending = JSON.stringify([homeScope, source, activity.activityId])
    if (pendingStatus.current.has(pending)) throw new Error('活动状态正在更新，请稍后重试。')
    pendingStatus.current.add(pending)
    try {
      const status = activity.status === 'closed' ? 'open' : 'closed'
      const next = await parseActivity(await api('activity-status', {
        requestId: crypto.randomUUID(), activityId: activity.activityId, status,
      }, source))
      if (next.activityId !== activity.activityId || next.status !== status || !activityBelongsTo(next, owner))
        throw new Error('活动状态回执不匹配，请刷新列表核对后重试。')
      if (authentication !== authEpoch.current || activityView.current.homeScope !== homeScope)
        throw new Error('学习账号已切换，请在原学习空间核对活动状态。')
      // A navigation can retire the page that sent the write, but not its confirmed receipt.
      publishActivity(next, source)
      setOpened(current => currentView.current.key === source && current?.activityId === next.activityId ? next : current)
      writeValidatedOfflineActivity(context.clientNamespace, source, next)
      try { sessionStorage.setItem(`xj.works-activity.${context.clientNamespace}.${source}.${next.activityId}`, JSON.stringify(next)) }
      catch { /* Optional reopening hint. */ }
    } finally {
      pendingStatus.current.delete(pending)
    }
  }
  async function changeCourseProgress(activity: LearningActivity, objectiveIndex: number, completed: boolean) {
    const generation = epoch.current
    const previous = recordedProgress?.activity === activity ? recordedProgress.completed : activity.completedObjectives ?? []
    const optimistic = previous.filter(index => index !== objectiveIndex)
    if (completed) optimistic.push(objectiveIndex)
    setRecordedProgress({ activity, completed: optimistic })
    let next: LearningActivity
    try {
      next = await parseActivity(await api('course-progress', { requestId: crypto.randomUUID(), activityId: activity.activityId,
        objectiveIndex, completed }, key))
      if (next.activityId !== activity.activityId || !activityBelongsTo(next, activity.identity))
        throw new Error('学习清单回执不属于当前活动。')
    } catch (error) {
      if (generation === epoch.current && currentView.current.opened === activity)
        setRecordedProgress({ activity, completed: previous })
      throw error
    }
    if (generation !== epoch.current || currentView.current.opened !== activity) return
    setRecordedProgress({ activity, completed: next.completedObjectives ?? [] })
    publishActivity(next)
    if (context) {
      writeValidatedOfflineActivity(context.clientNamespace, key, next)
      try { sessionStorage.setItem(`xj.works-activity.${context.clientNamespace}.${key}.${activity.activityId}`, JSON.stringify(next)) }
      catch { /* The learning-data owner keeps the confirmed progress. */ }
    }
  }
  function prefetchRelease(selection: CourseTaskSelection) {
    if (!contextVerified || identity?.kind !== 'school' || key !== schoolKey) return
    const path = 'releases/' + selection.releaseId
    if (readCache.peek(key, path)) return
    void readCache.read(key, path, () => api(path, undefined, key)).catch(() => {})
  }
  useEffect(() => {
    // The dialog shell is eager; warm the body components while the course task list is on screen.
    if (selectedCourseId) void loadCoursePresentation().catch(() => {})
  }, [selectedCourseId])
  async function viewRelease(selection: CourseTaskSelection, releaseId = selection.releaseId, origin?: TaskCardOrigin) {
    if (!context || !releaseId || identity?.kind !== 'school' || key !== schoolKey || selectedCourseId !== selection.courseId) return
    void loadCoursePresentation().catch(() => {})
    if (selection.task.releases.length > 1) void loadReleaseSelector().catch(() => {})
    setCourseStartError('')
    const generation = epoch.current
    const contentGeneration = ++contentReadEpoch.current
    const preview: CourseTaskPreview = { courseId: selection.courseId, courseName: selection.courseName, task: selection.task,
      releaseId, search: currentSearch.current, origin,
      updated: schoolNotifications.inbox.notices.some(notice =>
        notice.releaseId === releaseId && notice.kind === 'updated' && !notice.read) }
    const path = 'releases/' + releaseId
    const applies = () => generation === epoch.current && contentGeneration === contentReadEpoch.current && preview.search === currentSearch.current
    const cached = readCache.peek<CourseRelease>(key, path)
    const cachedValid = !!cached && cached.courseId === preview.courseId && cached.taskId === preview.task.taskId && cached.releaseId === releaseId
    const cachedFresh = cachedValid && readCache.fresh(key, path)
    setTaskPreview(cachedValid ? { ...preview, detail: cached, loading: !cachedFresh } : { ...preview, loading: true })
    setTaskPreviewFile(null); rememberMaterial(null)
    if (cachedFresh) return
    try {
      const { readOfflineRelease, writeOfflineRelease } = await import('./offline-learning-cache')
      let detail: CourseRelease
      try {
        const offline = readOfflineRelease(context.clientNamespace, key, identity, releaseId)
        if (!contextVerified && offline) detail = offline
        else {
          const [{ courseReleaseSchema }, raw] = await Promise.all([import('@xunjie/contracts/courses'),
            readCache.read(key, path, () => api(path, undefined, key), { maxAgeMs: 0 })])
          detail = courseReleaseSchema.parse(raw)
        }
      } catch (cause) {
        const offline = readOfflineRelease(context.clientNamespace, key, identity, releaseId)
        if (!offline || !networkOffline(cause)) throw cause
        detail = offline
      }
      if (!applies()) return
      if (detail.courseId !== preview.courseId || detail.taskId !== preview.task.taskId || detail.releaseId !== releaseId) {
        throw new Error('任务发布版本不匹配，请重新读取。')
      }
      writeOfflineRelease(context.clientNamespace, key, identity, detail)
      readCache.set(key, path, detail)
      setTaskPreview({ ...preview, detail, synced: offlineReleaseSynced(context.clientNamespace, key, identity, detail) })
      if (contextVerified) scheduleCoursePrefetch(identity, detail, key)
    } catch (cause) {
      if (!applies()) return
      setTaskPreview(cachedValid ? { ...preview, detail: cached, loading: false, error: errorText(cause) }
        : { ...preview, loading: false, error: errorText(cause) })
    }
  }
  async function openSchoolNotice(notice: InboxNotice) {
    if (!schoolKey || !contextVerified) throw new Error('请重新登录学校后打开任务。')
    await protectActivity()
    setPendingNotice({ scope: homeScope, notice })
    selectCourse(notice.courseId)
  }
  useEffect(() => {
    if (!pendingNotice) return
    if (pendingNotice.scope !== homeScope) { setPendingNotice(null); return }
    if (key !== schoolKey || selectedCourseId !== pendingNotice.notice.courseId || !visibleHome?.courses) return
    const course = visibleHome.courses.find(item => item.courseId === pendingNotice.notice.courseId)
    const task = course?.tasks.find(item => item.taskId === pendingNotice.notice.taskId)
    const release = task?.releases[0]
    setPendingNotice(null)
    if (!course || !task || !release) { toast.error('这项任务当前不可访问，请刷新学校课程后重试。'); return }
    void viewRelease({ courseId: course.courseId, courseName: course.name, task, releaseId: release.releaseId })
    if (!pendingNotice.notice.read) void schoolNotifications.markNoticesRead([pendingNotice.notice.noticeId]).catch(() => {})
  }, [pendingNotice, homeScope, key, schoolKey, selectedCourseId, visibleHome?.courses])
  /**
   * The stack is an attention route: opening a card is a visit, not a copy of the record.
   * Cleared when the inbox itself is opened, so the corner never repeats what is already on screen.
   */
  const notificationHandlers = useRef<InboxNotificationHandlers>({ openNotice: () => {}, openThread: () => {}, openInbox: () => {} })
  notificationHandlers.current = {
    openNotice: notice => { void openSchoolNotice(notice) },
    openThread: thread => {
      setInboxFocus({ threadId: thread.threadId, nonce: Date.now() })
      changePage('inbox')
    },
    openInbox: () => changePage('inbox'),
  }
  const notificationItems = useMemo(() => buildInboxNotifications(notificationEvents, 'student', {
    openNotice: notice => notificationHandlers.current.openNotice(notice),
    openThread: thread => notificationHandlers.current.openThread(thread),
    openInbox: () => notificationHandlers.current.openInbox(),
  }), [notificationEvents])
  const inboxWasOpen = useRef(inboxOpen)
  useEffect(() => {
    if (inboxOpen && !inboxWasOpen.current) setNotificationEvents([])
    if (!inboxOpen && inboxWasOpen.current) setInboxFocus(null)
    inboxWasOpen.current = inboxOpen
  }, [inboxOpen])
  // 首次渲染不读 document：这条路由也会在构建期做服务端渲染。
  const titleBase = useRef<string | null>(null)
  useEffect(() => {
    titleBase.current ??= document.title
    document.title = schoolNotifications.unread > 0 ? `(${schoolNotifications.unread}) ${titleBase.current}` : titleBase.current
  }, [schoolNotifications.unread])
  function dismissNotification(id: string) {
    setNotificationEvents(previous => dismissInboxEvents(previous, id))
  }
  function closeTaskPreview() {
    ++contentReadEpoch.current
    courseStartAbort.current?.abort()
    courseStartAbort.current = null
    setCourseStartError('')
    setTaskPreview(null); setTaskPreviewFile(null); rememberMaterial(null)
  }
  async function openTaskMaterial(course: CourseRelease, materialId: string) {
    const item = course.materials.find(material => material.materialId === materialId)
    if (!item || !identity || !context) return
    const request = { releaseId: course.releaseId, materialId }
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const generation = contentReadEpoch.current, currentEpoch = epoch.current
    taskFileRequest.current = request
    setReadingMaterial(request)
    const applies = () => taskFileRequest.current === request && generation === contentReadEpoch.current && currentEpoch === epoch.current
    try {
      const load = (sibling: CourseMaterial) => contextVerified
        ? materialCache.blob(identity, course, key, context.clientNamespace, sibling) : materialCache.cachedBlob(sibling)
      const blob = await load(item)
      if (!blob) throw new Error('这份材料尚未同步到本机。登录学校后可继续打开。')
      const assets = previewKind(item.title, item.mediaType) === 'html'
        ? await readCoursePreviewAssets(item, course.materials, load) : []
      if (applies()) setTaskPreviewFile({ releaseId: course.releaseId, file: {
        name: item.title, mediaType: item.mediaType, path: item.previewPath, blob,
      }, assets, opener })
    } catch (reason) {
      if (applies()) setError(errorText(reason))
    } finally {
      setReadingMaterial(current => current === request ? null : current)
    }
  }
  async function downloadMaterial(course: Pick<CourseRelease, 'releaseId'>, item: CourseMaterial) {
    if (visibleHome?.courses && !catalogAllowsRelease(visibleHome.courses, course.releaseId)) {
      setError('原发布版本已不对当前账号开放。')
      return
    }
    if (identity?.kind === 'school' && context && (window as Window & { xunjieDesktop?: unknown }).xunjieDesktop) {
      try {
        await learningSubjectRequest(identity, key, context.clientNamespace, 'files/course-material',
          { releaseId: course.releaseId, materialId: item.materialId })
        toast.success('已保存到资料目录。')
      } catch (cause) {
        toast.error(errorText(cause))
      }
      return
    }
    if (material?.releaseId === course.releaseId && material.materialId === item.materialId) {
      saveMaterialFile(material)
      return
    }
    if (!identity || !context) throw new Error('请重新登录学习空间后下载课程材料。')
    const generation = epoch.current
    const contentGeneration = ++contentReadEpoch.current
    const startedSearch = currentSearch.current
    const startedAction = actionEpoch.current
    const reading = { releaseId: course.releaseId, materialId: item.materialId }
    setReadingMaterial(reading); setError(''); setNotice('')
    try {
      const current = () => generation === epoch.current && contentGeneration === contentReadEpoch.current
        && startedSearch === currentSearch.current
      const file = contextVerified
        ? await materialCache.blob(identity, course, key, context.clientNamespace, item)
        : await materialCache.cachedBlob(item)
      if (!file) throw new Error('这份材料尚未同步到本机。登录学校后可继续下载。')
      if (!current()) return
      const url = URL.createObjectURL(file)
      const downloaded = { ...reading, title: item.title, url }
      rememberMaterial(downloaded)
      saveMaterialFile(downloaded)
    } catch (cause) {
      if (generation === epoch.current && contentGeneration === contentReadEpoch.current
        && startedSearch === currentSearch.current && startedAction === actionEpoch.current) {
        const code = (cause as { code?: string })?.code
        setError(code && messages[code] || errorText(cause))
      }
    } finally {
      setReadingMaterial(current => current === reading ? null : current)
    }
  }
  async function openCourseMaterialSource(source: CourseCitationLocation): Promise<CourseCitationDocument> {
    if (!context || !contextVerified) throw new Error('原学习身份当前不可访问。')
    const candidates = context.identities.filter(item => source.identity
      ? item.identity.kind === source.identity.kind && item.identity.environmentId === source.identity.environmentId
        && item.identity.spaceId === source.identity.spaceId && item.identity.principalId === source.identity.principalId
      : item.identity.kind === 'school')
    const original = source.sourceId?.startsWith('school:') ? candidates.find(item => item.key === source.sourceId)
      : candidates.length === 1 ? candidates[0] : undefined
    if (!original) throw new Error('原学习身份当前不可访问。')
    const read = (path: string) => learningSubjectRequest(original.identity, original.key, context.clientNamespace, path)
    if (source.pdfReading) {
      await learningSubjectRequest(original.identity, original.key, context.clientNamespace, 'course-pdf-reading', source.pdfReading)
    }
    const [{ courseReleaseSchema }, raw] = await Promise.all([
      import('@xunjie/contracts/courses'), read('releases/' + encodeURIComponent(source.releaseId)),
    ])
    const detail = courseReleaseSchema.parse(raw)
    const material = detail.materials.find(item => item.materialId === source.materialId
      && item.sha256 === source.materialSha256)
    if (detail.releaseId !== source.releaseId || source.contentDigest && detail.contentDigest !== source.contentDigest
      || !material)
      throw new Error('课程资料的固定版本已变化。')
    const file = await materialCache.blob(original.identity, detail, original.key, context.clientNamespace, material)
    const bytes = new Uint8Array(await file.arrayBuffer())
    const mediaType = material.mediaType.toLowerCase().split(';')[0]?.trim()
    if (mediaType === 'application/pdf') {
      if (!source.page) throw new Error('课程 PDF 出处缺少固定页码。')
      return { name: material.title, pdf: file, page: source.page }
    }
    if (!mediaType || !/^(?:text\/|application\/(?:json|xml|xhtml\+xml)$)/.test(mediaType)) throw new Error('这份课程资料不是可读文本。')
    const text = new TextDecoder().decode(bytes)
    if (source.from !== undefined && source.to !== undefined
      && (!Number.isInteger(source.from) || !Number.isInteger(source.to) || source.from < 0
        || source.to < source.from || source.to > text.length)) throw new Error('引用范围当前不可读取。')
    return { name: material.title, text: text.slice(source.from, source.to) }
  }

  async function disconnectSchool(schoolKey: string) {
    const authentication = ++authEpoch.current
    await protectActivity()
    await api('connections/revoke', { connectionId: schoolKey.slice(7) }, schoolKey)
    clearTeacherCache()
    if (authentication !== authEpoch.current) return
    if (currentView.current.key === schoolKey) await protectActivity()
    const current = currentView.current.context
    if (authentication !== authEpoch.current || !current) return
    const next = { ...current, account: null, identities: current.identities.filter(item => item.key !== schoolKey) }
    try { sessionStorage.setItem('xj.works-context.v1', JSON.stringify(next)) } catch { /* Optional hint. */ }
    if (next.identities.length) writeOfflineContext(next)
    else if (context) clearOfflineLearning(context.clientNamespace)
    setContext(next)
    if (currentView.current.key === schoolKey) {
      const nextKey = next.identities.some(item => item.key === 'personal') ? 'personal' : next.identities[0]?.key ?? ''
      const params = new URLSearchParams(currentSearch.current)
      params.delete('activity'); params.delete('artifact'); params.delete('course')
      if (nextKey) params.set('space', nextKey)
      else params.delete('space')
      const search = params.toString()
      approvedSearch.current = search ? '?' + search : ''
      navigate({ pathname: route.pathname, search })
      ++epoch.current
      setOpened(null); setTaskPreview(null); rememberMaterial(null); setCourseRequests([])
      setKey(nextKey); setBusy(false); setReload(value => value + 1)
    }
  }

  function confirmDisconnect() {
    if (!disconnectTarget || disconnectPending.current || busy) return
    const target = disconnectTarget
    disconnectPending.current = true
    setDisconnectError('')
    void action(async () => {
      try {
        await disconnectSchool(target.key)
        setDisconnectTarget(null)
      } catch (cause) {
        setDisconnectError(errorText(cause))
      } finally {
        disconnectPending.current = false
      }
    })
  }

  const schoolIdentities = context?.identities.filter(item => item.identity.kind === 'school') ?? []
  const menuSchool = schoolIdentities.find(item => item.key === context?.account?.key)
    ?? (schoolIdentities.length === 1 ? schoolIdentities[0] : undefined)
  function openSchoolForm(section: HTMLElement | null) {
    setError(''); setSchoolFormOpen(true)
    requestAnimationFrame(() => section?.querySelector<HTMLInputElement>('.product-school-connect-form input')?.focus())
  }
  async function authenticateSchoolClient() {
    if (!authorize) return false
    const returnUrl = schoolAuthorizationReturnUrl(authorize, new URLSearchParams(location.search).get('returnTo'))
    try { await api('connections/approve', { requestId: authorize }) }
    catch (cause) { throw schoolAuthorizationError(cause) }
    if (returnToSchoolClient(returnUrl)) return true
    const params = new URLSearchParams(location.search)
    params.delete('authorize'); params.delete('returnTo')
    navigate({ pathname: route.pathname, search: params.toString() }, { replace: true })
    setNotice('学校认证已完成，请返回原客户端完成登录。')
    return false
  }
  function startFirstRunSchool(endpoint: string) {
    return action(async () => {
      const request = { requestId: crypto.randomUUID(), schoolEndpoint: endpoint.trim() }
      schoolStartRequest.current = request
      const pending = await api('client/start', request) as PendingConnection
      schoolStartRequest.current = null
      rememberPendingConnection(pending)
      if (desktopSchoolAuthorization()?.openSchoolAuthorization) {
        void openSchoolAuthorization(pending.authorizationUrl).catch(cause => toast.error(errorText(schoolAuthorizationError(cause))))
      }
    })
  }
  async function enterFirstRunSchool(next: Context) {
    rememberPendingConnection(null); setSchoolFormOpen(false); setSchoolEndpoint('')
    const schoolName = next.account?.schoolName
    let teacher = false
    if (next.account?.key) {
      try { teacher = (await loadTeacherCatalog(next.clientNamespace, next.account.key)).available } catch { /* A failed probe keeps the student guide. */ }
    }
    if (teacher) {
      beginFirstRun('teacher', 'school', schoolName)
      location.replace('/?teacher=overview')
      return
    }
    beginFirstRun('student', 'school', schoolName)
    setFirstRun(readFirstRun())
    setWelcome('onboarding')
  }
  function connectFirstRunSchool(input: SchoolConnectInput) {
    return action(async generation => {
      const endpointError = schoolEntryError(input.endpoint)
      if (endpointError) throw new Error(endpointError)
      if (!input.loginName.trim() || !input.password) throw new Error('请填写学校账号和密码。')
      let connection: { connectionId?: string }
      try {
        connection = await api('client/connect', { requestId: crypto.randomUUID(), schoolEndpoint: input.endpoint.trim(),
          loginName: input.loginName.trim(), password: input.password }) as { connectionId?: string }
      } catch (cause) {
        if ((cause as { code?: string })?.code === 'forbidden') throw new Error('学校账号或密码不正确，或该账号无权登录。')
        throw cause
      }
      if (!connection.connectionId) throw new Error('学校没有返回登录结果，请重试。')
      try { localStorage.setItem('xj.school-endpoint.v1', input.endpoint.trim()) } catch { /* Optional hint. */ }
      try { sessionStorage.removeItem('xj.works-context.v1') } catch { /* Optional hint. */ }
      if (context) clearOfflineLearning(context.clientNamespace)
      const next = await refreshContext('school:' + connection.connectionId, generation)
      if (next) await enterFirstRunSchool(next)
    })
  }
  function completeFirstRunSchool() {
    return action(async generation => {
      if (!pendingConnection) return
      let connectionId = pendingConnection.connectionId
      if (!connectionId) {
        let connection: { connectionId: string }
        try { sessionStorage.removeItem('xj.works-context.v1') } catch { /* Optional hint. */ }
        if (context) clearOfflineLearning(context.clientNamespace)
        try { connection = await api('client/complete', { requestId: pendingConnection.requestId }) as { connectionId: string } }
        catch (cause) { throw schoolAuthorizationError(cause) }
        if (generation !== epoch.current) return
        connectionId = connection.connectionId
        rememberPendingConnection({ ...pendingConnection, connectionId })
      }
      const next = await refreshContext('school:' + connectionId, generation)
      if (next) await enterFirstRunSchool(next)
    })
  }
  function skipFirstRunSchool() {
    beginFirstRun('student', 'local')
    setFirstRun(readFirstRun())
    setWelcome('onboarding')
  }
  function completeFirstRunGuide() {
    const record = readFirstRun() ?? firstRun
    if (record) finishFirstRun(record.role, record.mode, record.schoolName)
    setFirstRun(readFirstRun())
    setWelcome('done')
  }
  function replayFirstRunGuide() {
    const record = readFirstRun()
    beginFirstRun('student', record?.mode ?? (context?.account ? 'school' : 'local'), record?.schoolName ?? context?.account?.schoolName)
    setFirstRun(readFirstRun())
    setWelcome('onboarding')
  }
  async function retrySchoolAuthorization(pending: PendingSchoolConnection) {
    const schoolEndpoint = new URL(pending.authorizationUrl).origin
    const request = schoolStartRequest.current?.schoolEndpoint === schoolEndpoint
      ? schoolStartRequest.current : { requestId: crypto.randomUUID(), schoolEndpoint }
    schoolStartRequest.current = request
    const next = await api('client/start', request) as PendingConnection
    schoolStartRequest.current = null
    rememberPendingConnection(next)
  }
  const pendingExpired = !!pendingConnection?.expired && !pendingConnection.connectionId
  function openSchoolLoginPage() {
    setSchoolConnectError(null)
    setSchoolEndpoint(current => {
      if (current) return current
      try { return localStorage.getItem('xj.school-endpoint.v1') ?? '' } catch { return '' }
    })
    setSchoolConnectOpen(true)
  }
  function connectSchool(input: SchoolConnectInput) {
    return action(async generation => {
      setSchoolConnectError(null)
      const endpointError = schoolEntryError(input.endpoint)
      if (endpointError) throw new Error(endpointError)
      if (!input.loginName.trim() || !input.password) throw new Error('请填写学校账号和密码。')
      const requestId = crypto.randomUUID()
      let connected: { connectionId?: string }
      try {
        connected = await api('client/connect', { requestId, schoolEndpoint: input.endpoint.trim(),
          loginName: input.loginName.trim(), password: input.password }) as { connectionId?: string }
      } catch (cause) {
        if ((cause as { code?: string })?.code === 'forbidden') throw new Error('学校账号或密码不正确，或该账号无权登录。')
        throw cause
      }
      if (!connected.connectionId) throw new Error('学校没有返回登录结果，请重试。')
      const next = await refreshContext('school:' + connected.connectionId, generation)
      if (!next) return
      try { localStorage.setItem('xj.school-endpoint.v1', input.endpoint.trim()) } catch { /* Optional hint. */ }
      rememberPendingConnection(null); setSchoolFormOpen(false)
      setSchoolConnectOpen(false); setSchoolEndpoint(input.endpoint.trim())
      toast.success('已登录学校。')
    }, { onError: setSchoolConnectError })
  }
  const schoolConnectionForm = pendingConnection ? <div className="product-school-pending">
    <p role={pendingExpired ? 'alert' : 'status'}>{pendingConnection.connectionId ? '学校认证已完成，请重新读取登录。' : pendingExpired
      ? '学校认证请求已过期。学校入口已经保留，重新发起后不需要再次填写。'
      : pendingConnection.authenticated ? '学校认证已完成，点击下方按钮完成登录。' : '请在学校页面完成认证，然后返回这里完成登录。'}</p>
    <div className="product-school-actions">
      {pendingExpired
        ? <button type="button" className="primary" disabled={busy} aria-busy={busy || undefined}
          onClick={() => void action(() => retrySchoolAuthorization(pendingConnection))}>重新发起认证</button>
        : <Button type="button" busy={busy} disabled={busy} onClick={() => void action(async generation => {
          let connectionId = pendingConnection.connectionId
          if (!connectionId) {
            let connection: { connectionId: string }
            // A new connection must not inherit the previous account's offline context.
            try { sessionStorage.removeItem('xj.works-context.v1') } catch { /* Optional hint. */ }
            if (context) clearOfflineLearning(context.clientNamespace)
            try { connection = await api('client/complete', { requestId: pendingConnection.requestId }) as { connectionId: string } }
            catch (cause) { throw schoolAuthorizationError(cause) }
            if (generation !== epoch.current) return
            connectionId = connection.connectionId
            rememberPendingConnection({ ...pendingConnection, connectionId })
          }
          if (await refreshContext('school:' + connectionId, generation)) {
            rememberPendingConnection(null); setSchoolFormOpen(false); setSchoolEndpoint('')
            toast.success('已登录学校。')
          }
        })}>{pendingConnection.connectionId ? '重新读取登录' : '已完成认证，登录学校'}</Button>}
      {!pendingConnection.connectionId && !pendingExpired && <a className="outline product-school-auth-link" href={pendingConnection.authorizationUrl} target="_blank" rel="noreferrer" onClick={event => {
        if (!desktopSchoolAuthorization()?.openSchoolAuthorization) return
        event.preventDefault()
        void openSchoolAuthorization(pendingConnection.authorizationUrl).catch(cause => toast.error(errorText(schoolAuthorizationError(cause))))
      }}>重新打开学校认证页面</a>}
    </div>
    {!pendingConnection.connectionId && <button type="button" className="product-school-text-action" disabled={busy} onClick={event => {
      rememberPendingConnection(null); openSchoolForm(event.currentTarget.closest<HTMLElement>('.product-school'))
    }}>重新填写学校入口</button>}
  </div> : schoolFormOpen ? <form className="product-school-form product-school-connect-form" onSubmit={event => { event.preventDefault(); void action(async () => {
    const request = schoolStartRequest.current?.schoolEndpoint === schoolEndpoint
      ? schoolStartRequest.current : { requestId: crypto.randomUUID(), schoolEndpoint }
    schoolStartRequest.current = request
    const pending = await api('client/start', request) as PendingConnection
    schoolStartRequest.current = null
    rememberPendingConnection(pending)
  }) }}>
    <label>学校入口<TextInput type="url" autoComplete="url" required placeholder="https://school.example.edu" value={schoolEndpoint} onChange={event => setSchoolEndpoint(event.target.value)} /></label>
    <div className="product-school-actions">
      <Button type="submit" busy={busy} disabled={busy}>登录</Button>
      <Button type="button" variant="outline" disabled={busy} onClick={event => {
        const section = event.currentTarget.closest<HTMLElement>('.product-school')
        setError(''); setSchoolFormOpen(false)
        requestAnimationFrame(() => section?.querySelector<HTMLButtonElement>('.product-school-add')?.focus())
      }}>取消</Button>
    </div>
  </form> : <Button type="button" variant="outline" className="product-school-add" disabled={busy}
    onClick={() => openSchoolLoginPage()}>
      <span className="product-school-add-icon"><Icon name="add" size={22} /></span>
      <span>登录学校</span>
    </Button>
  const schoolControls = context && <section className="product-school" tabIndex={-1} aria-busy={busy || undefined}><h2>学校登录</h2>
      {context.profile !== 'school' && (schoolIdentities.length > 0 ? <div className="product-school-list">
        {schoolIdentities.map(item => <SchoolConnectionRow key={item.key} name={context.account?.schoolName ?? item.identity.name} busy={busy}
          onLogout={item.key.startsWith('school:') ? event => {
            disconnectTrigger.current = event.currentTarget
            disconnectSection.current = event.currentTarget.closest<HTMLElement>('.product-school')
            setDisconnectError(''); setDisconnectTarget({ key: item.key, name: item.identity.name })
          } : undefined} />)}
      </div> : schoolConnectionForm)}
      {context.profile !== 'school' && schoolIdentities.length > 0 && (schoolFormOpen || pendingConnection) && schoolConnectionForm}
      {context.identities.some(item => item.key === 'school') ? <SchoolSessionRow busy={busy} onLogout={() => void action(async () => {
        const authentication = ++authEpoch.current
        await protectActivity()
        await api('logout', {}); clearTeacherCache(); if (authentication !== authEpoch.current) return
        // Authentication outlives a view switch; a later login still supersedes this response.
        if (currentView.current.key === 'school') await protectActivity()
        if (authentication !== authEpoch.current || !currentView.current.context) return
        ++authEpoch.current
        const signedOut = { ...currentView.current.context, account: null, identities: currentView.current.context.identities.filter(item => item.key !== 'school') }
        // The logout response already confirms this fact; clearing it must not depend on a later context request.
        try { sessionStorage.setItem('xj.works-context.v1', JSON.stringify(signedOut)) } catch { /* Optional hint. */ }
        if (signedOut.identities.length) writeOfflineContext(signedOut)
        else if (context) clearOfflineLearning(context.clientNamespace)
        setContext(signedOut)
        if (currentView.current.key === 'school') {
          const nextKey = signedOut.identities.some(item => item.key === 'personal') ? 'personal' : signedOut.identities[0]?.key ?? ''
          rememberActivity(null, nextKey); setTaskPreview(null); rememberMaterial(null); setCourseRequests([])
          setKey(nextKey)
          setReload(value => value + 1)
        }
      })} /> : null}
    </section>
  const preview = !modelsOpen && taskPreview && (taskPreview.activityId
    ? taskPreview.activityId === opened?.activityId : taskPreview.search === route.search) ? taskPreview : null
  // Persist a new request immediately, but only show recovery once it needs attention.
  const enteringCourse = busy && !!preview && courseStart?.releaseId === preview.releaseId
  const courseRecovery = enteringCourse ? null : preview
    ? courseRequests.find(request => request.releaseId === preview.releaseId) : courseRequests[0]
  const schoolActivities = visibleHome?.school ?? (schoolKey ? readCache.peek<ActivityList>(schoolKey, 'activities')?.activities : null)
  const previewActivities = schoolActivities ?? null
  const previewEntry = preview && courseTaskEntry(previewActivities, preview.courseId, preview.task.taskId, [preview.releaseId])
  const previewRelease = preview?.task.releases.find(release => release.releaseId === preview.releaseId)
  const previewProgress = previewRelease && previewEntry?.status
    ? courseTaskProgress(courseChecklist(preview?.detail ?? previewRelease).length, previewEntry.activity?.completedObjectives) : undefined
  const previewChecklist = preview?.detail ? courseChecklist(preview.detail) : []
  const previewChecklistDone = previewChecklist.length === 0 ? 0 : [...new Set(previewEntry?.activity?.completedObjectives ?? [])]
    .filter(index => Number.isInteger(index) && index >= 0 && index < previewChecklist.length).length
  const previewUpdated = !!preview?.updated
  // 「任务已更新」是一次性提示：这一版的内容已经摆到眼前，就把对应通知标记已读，
  // 卡片与收件箱随之销账，不再让提示常驻。
  const viewedReleaseId = preview?.detail?.releaseId ?? opened?.course?.releaseId
  useEffect(() => {
    if (!viewedReleaseId || !contextVerified || context?.readOnly) return
    const ids = schoolNotifications.inbox.notices.filter(notice =>
      notice.releaseId === viewedReleaseId && notice.kind === 'updated' && !notice.read).map(notice => notice.noticeId)
    if (ids.length) void schoolNotifications.markNoticesRead(ids).catch(() => {})
  }, [viewedReleaseId, schoolNotifications.inbox.notices, contextVerified, context?.readOnly])
  const openedObjectives = opened && (recordedProgress?.activity === opened ? recordedProgress.completed : opened.completedObjectives)
  const changePage = (page: 'home' | 'inbox' | 'agent' | 'tasks', options?: { experiment?: ExperimentReference; question?: string }) => void action(async generation => {
    const startedSearch = currentSearch.current
    await protectActivity()
    if (generation !== epoch.current || startedSearch !== currentSearch.current) return
    const { experiment, question } = options ?? {}
    if (question) {
      if (!context || !contextVerified || context.readOnly || !personalKey || !personalIdentity) return
      const outbox = new SessionOutbox(new AgentSessionsClient({ identity: personalIdentity, spaceKey: personalKey, namespace: context.clientNamespace }))
      try {
        if (outbox.start()) { toast.warning('还有一条提问待确认，请先在 Agent 对话中继续原请求。'); return }
        outbox.begin(question)
      } catch { toast.error('暂时无法保存提问，请保留输入后重试。'); return }
    }
    if (experiment && context) sessionStorage.setItem('xj.agent-experiment.' + context.clientNamespace, JSON.stringify(experiment))
    const params = new URLSearchParams(currentSearch.current)
    params.delete('activity'); params.delete('course'); params.delete('settings'); params.delete('artifact'); params.delete('session')
    params.delete('experiment'); params.delete('component')
    if (page === 'agent') params.set('view', 'agent')
    else if (page === 'inbox') params.set('view', 'inbox')
    else if (page === 'tasks') params.set('view', 'tasks')
    else params.delete('view')
    const nextKey = page === 'agent' ? personalKey ?? key : key
    if (nextKey) params.set('space', nextKey)
    else params.delete('space')
    const search = params.toString()
    approvedSearch.current = search ? '?' + search : ''
    navigate({ pathname: route.pathname, search })
    ++epoch.current; setBusy(false)
    setOpened(null); setTaskPreview(null); rememberMaterial(null)
    if (nextKey !== key) setKey(nextKey)
  })
  const goHome = () => changePage('home')
  const returnFromWorkspace = () => {
    if (!opened?.course || opened.course.courseId !== selectedCourseId) { goHome(); return }
    void action(async generation => {
      await protectActivity()
      if (generation !== epoch.current) return
      rememberActivity(null); rememberMaterial(null)
    })
  }
  const openAgent = () => { prepareAgent(); conversationHistory.revalidate(); changePage('agent') }
  const askHomeFromExperiment = (reference: ExperimentReference) => {
    prepareAgent()
    changePage('agent', { experiment: reference })
  }
  const openSettings = (tab: ProductSettingsTab | 'school' = 'account', fromPortrait = false) => action(async () => {
    if (tab === 'models' || tab === 'agent') void loadModelSettings().catch(() => {})
    // Open settings means both personal tabs are likely next; warm their reads in parallel.
    if (context && identity) void import('./personal-settings-prefetch').then(({ prefetchPersonalSettings }) =>
      prefetchPersonalSettings({ identity, spaceKey: key, namespace: context.clientNamespace, cache: readCache }))
      .catch(() => {})
    await protectActivity()
    const params = new URLSearchParams(currentSearch.current); params.set('settings', tab)
    const search = params.toString()
    approvedSearch.current = search ? '?' + search : ''
    const destination = { pathname: route.pathname, search }
    if (!fromPortrait) {
      navigate(destination)
      return
    }
    const showPortrait = async () => {
      setProfileOpen(false)
      await navigate(destination, { flushSync: true })
      document.querySelector<HTMLElement>('.product-settings-heading h1')?.focus({ preventScroll: true })
    }
    if (typeof document.startViewTransition === 'function'
      && CSS.supports('selector(:active-view-transition-type(portrait-navigation))')
      && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      await document.startViewTransition({ update: showPortrait, types: ['portrait-navigation'] }).updateCallbackDone
    } else {
      await showPortrait()
    }
  })
  const openPortraitSettings = async () => {
    if (openingPortrait.current) return
    openingPortrait.current = true
    try { await openSettings('portrait', true) }
    finally { openingPortrait.current = false }
  }
  const openModels = () => openSettings('models')
  const closeModels = () => {
    const params = new URLSearchParams(currentSearch.current); params.delete('settings')
    const search = params.toString()
    // Settings keeps the protected activity mounted; returning changes visibility only.
    approvedSearch.current = search ? '?' + search : ''
    navigate({ pathname: route.pathname, search })
  }
  const selectSettingsTab = (tab: ProductSettingsTab) => {
    // A tab-only switch bypasses openSettings; keep the personal pane warm here too.
    if (tab === 'agent' || tab === 'models') void loadModelSettings().catch(() => {})
    const params = new URLSearchParams(currentSearch.current); params.set('settings', tab)
    const search = params.toString()
    approvedSearch.current = search ? '?' + search : ''
    navigate({ pathname: route.pathname, search })
  }
  const settingsTab: ProductSettingsTab = settingsPage === 'privacy' ? 'about'
    : settingsPage === 'models' || settingsPage === 'agent' || settingsPage === 'channels'
      || settingsPage === 'portrait' || settingsPage === 'about' ? settingsPage : 'account'
  const conversationOpen = false
  const studentSessions = useMemo(() => conversationHistory.items.filter(item => item.scenario === 'student-assistant'), [conversationHistory.items])
  const archivedCount = studentSessions.filter(item => item.archived && !item.deleted).length
  const openSession = (id: string) => void action(async () => {
    await protectActivity()
    const params = new URLSearchParams(currentSearch.current)
    for (const name of ['activity', 'course', 'settings', 'artifact']) params.delete(name)
    params.set('view', 'agent'); params.set('session', id)
    if (personalKey) params.set('space', personalKey)
    const search = params.toString(); approvedSearch.current = '?' + search
    navigate({ pathname: route.pathname, search }); setOpened(null)
    if (personalKey && personalKey !== key) setKey(personalKey)
  })
  const sessionCreated = (session: AgentSession, firstMessage?: AcceptedFirstMessage) => {
    setAcceptedFirstMessage(firstMessage)
    conversationHistory.upsert(session)
    openSession(session.sessionId)
  }
  const refreshCreatedWorkspaces = () => {
    if (!personalKey) return
    void fetchActivities(personalKey).then(list => {
      if (activityView.current.readCache !== readCache) return
      readCache.set(personalKey, 'activities', list)
      setHomeData(previous => previous?.scope === homeScope ? { ...previous, personal: list.activities, projectTitles: list.projectTitles } : previous)
    }).catch(cause => setError(errorText(cause)))
  }
  async function changeConversationVisibility(id: string, remove: boolean) {
    const saved = await (remove ? conversationHistory.remove(id) : conversationHistory.setArchived(id, true))
    if (saved && remove && routeSessionId === id) openAgent()
    return saved
  }
  const schoolSessionActive = context ? context.identities.some(item => item.key === 'school') : undefined
  const authorizationExpiredTitle = authorizationState === 'missing'
    ? '这个认证请求已失效或不属于此客户端。' : '学校认证请求已过期。'
  const authorizationExpiredHelp = schoolSessionActive === undefined
    ? '返回客户端重新发起认证。学校入口会保留；当前学校登录状态仍在核对。'
    : schoolSessionActive
      ? '当前学校登录仍然有效。返回客户端重新发起认证后，可直接确认，不需要重新输入账号密码。'
      : '返回客户端重新发起认证。学校入口会保留，但需要重新登录学校账号。'
  const authorizationGate = authorize && authorizationState !== 'pending'
    ? <div className="content home-page"><section className="product-connection" aria-labelledby="authorization-status-title">
      <h2 id="authorization-status-title">学校认证</h2>
      {authorizationState === 'checking'
        ? <p role="status">正在核对学校认证请求…</p>
        : authorizationState === 'error'
          ? <><p role="alert">暂时无法核对学校认证请求，请重试。</p>
            <button type="button" className="outline" onClick={() => setAuthorizationAttempt(value => value + 1)}>重新核对</button>
            <button type="button" className="outline" onClick={() => setAuthorizationState('pending')}>继续登录</button></>
          : authorizationState === 'approved'
            ? <><p role="status">学校认证已完成，请返回客户端完成登录。</p>
              {authorizationReturnUrl && <a className="outline product-school-auth-link" href={authorizationReturnUrl}>返回客户端</a>}</>
            : <><p role="alert">{authorizationExpiredTitle}</p>
              <p>{authorizationExpiredHelp}</p>
              {authorizationReturnUrl && <a className="outline product-school-auth-link" href={authorizationReturnUrl}>返回客户端</a>}</>}
    </section></div> : null
  // 受信任渲染器只要主页框架：首启引导留给浏览器里的真实会话。
  if (!authorize && welcome !== 'done' && !homeDocumentSlot) {
    if (welcome === 'unknown') return <FirstRunBoot />
    if (welcome === 'connect') return <FirstRunFlow stage="connect" role="student" mode="school" busy={busy} error={error}
      pending={pendingConnection ? { authorizationUrl: pendingConnection.authorizationUrl, connectionId: pendingConnection.connectionId,
        authenticated: pendingConnection.authenticated, expired: pendingConnection.expired } : null}
      onStartSchool={startFirstRunSchool} onConnectSchool={connectFirstRunSchool} onCompleteSchool={completeFirstRunSchool}
      onReopenSchool={() => { if (pendingConnection) void openSchoolAuthorization(pendingConnection.authorizationUrl).catch(cause => toast.error(errorText(schoolAuthorizationError(cause)))) }}
      onRetrySchool={() => { if (pendingConnection) void action(() => retrySchoolAuthorization(pendingConnection)) }}
      onCancelPending={() => rememberPendingConnection(null)} onSkipSchool={skipFirstRunSchool} />
    return <FirstRunFlow stage="onboarding" role={firstRun?.role ?? 'student'} mode={firstRun?.mode ?? 'local'} schoolName={firstRun?.schoolName}
      onDone={completeFirstRunGuide} onSkip={completeFirstRunGuide} />
  }

  if (schoolConnectOpen) return <FirstRunFlow stage="connect" connectMode="settings" role="student" mode="school"
    busy={busy} error={schoolConnectError} initialSchoolEndpoint={schoolEndpoint}
    onSchoolEndpointChange={setSchoolEndpoint} onInputChange={() => setSchoolConnectError(null)} onConnectSchool={connectSchool} onSkipSchool={() => { setSchoolConnectError(null); setSchoolConnectOpen(false) }} />

  if (schoolLoginRequired) return authorizationGate ?? <SessionLogin entryRole="student" loginName={loginName} password={password}
    busy={busy} logoutFailed={false} accountRef={schoolAccount}
    description={authorize ? '使用学校账号登录并认证，完成后将返回客户端。' : '使用学校账号登录，继续你的学习。'}
    submitLabel={authorize ? '登录并认证' : undefined}
    onLoginNameChange={setLoginName} onPasswordChange={setPassword}
    onSubmit={() => void action(async generation => {
      ++authEpoch.current
      // Login may switch accounts; never let an old cached space list seed the new view.
      try { sessionStorage.removeItem('xj.works-context.v1') } catch { /* Optional hint. */ }
      await api('login', { loginName, password }); if (generation !== epoch.current) return
      setPassword('')
      if (authorize) {
        try { if (await authenticateSchoolClient()) return }
        catch (cause) {
          // Refresh establishes the signed-in view and retires the old action
          // generation. Keep the approval failure visible on that new view.
          if (await refreshContext('school', generation)) toast.error(errorText(cause))
          return
        }
      }
      await refreshContext('school', generation)
    })}
    onRetryLogout={() => void action(async generation => { await refreshContext(undefined, generation) })}
    onRestoreSession={() => void action(async generation => { await refreshContext(undefined, generation) })} />

  return <HomeNavigationProvider scope={homeScope}><ProductShell immersive={!modelsOpen && (opened ? !conversationOpen : !!routeActivityId && !agentOpen)} accountName={accountName}
    onLogout={menuSchool ? () => {
      disconnectTrigger.current = null
      disconnectSection.current = null
      setDisconnectError('')
      setDisconnectTarget({ key: menuSchool.key, name: context?.account?.schoolName ?? menuSchool.identity.name })
    } : undefined}
    active={modelsOpen ? 'settings' : agentOpen ? 'agent' : tasksOpen ? 'tasks' : inboxOpen ? 'inbox' : 'home'}
    onHome={goHome} onAgent={openAgent} onInbox={() => changePage('inbox')} inboxUnread={schoolNotifications.unread}
    onTasks={channelsClient ? () => changePage('tasks') : undefined}
    onSettings={() => openSettings()} onProfile={() => setProfileOpen(true)}
    onAgentIntent={prepareAgent}
    archivedCount={archivedCount} archiveOpen={archiveOpen} onArchiveOpenChange={setArchiveOpen}
    agentHistory={(close, visible) => <ProductConversationHistory sessions={studentSessions}
      activeId={routeSessionId} archiveOpen={archiveOpen} query={historyQuery} error={conversationHistory.error}
      ready={conversationHistory.ready} busy={conversationHistory.busy || busy} onRetry={() => void conversationHistory.retry()}
      scopeKey={personalKey ?? ''} visible={visible} readOnly={!!context?.readOnly || !contextVerified}
      onNew={() => { close(); setArchiveOpen(false); openAgent() }} onOpen={id => { close(); openSession(id) }}
      onArchiveOpenChange={setArchiveOpen} onQueryChange={setHistoryQuery}
      onArchive={id => changeConversationVisibility(id, false)} onDelete={id => changeConversationVisibility(id, true)}
      onRename={conversationHistory.rename} onPin={conversationHistory.setPinned}
      onRestore={id => conversationHistory.setArchived(id, false)}
      channelRail={channelsClient && personalKey ? <ProductChannelRail client={channelsClient} scopeKey={personalKey}
        enabled={!!contextVerified && !context?.readOnly && agentOpen} readOnly={!!context?.readOnly || !contextVerified}
        onOpenSession={id => { openSession(id) }} /> : undefined} />}>
    <DeferredConfirmationDialog open={!!disconnectTarget} title="退出登录？"
      description={<>退出后，将无法在此访问<strong>「{disconnectTarget?.name}」</strong>的学习内容。{disconnectTarget?.key === key && context?.identities.some(item => item.key === 'personal') && '你将返回本地学习空间。'}本机数据会保留，重新登录原账号后可继续学习。</>}
      confirmLabel="确认退出登录" busy={busy} error={disconnectError}
      onClose={() => { setDisconnectTarget(null); setDisconnectError('') }} onConfirm={confirmDisconnect}
      onReturnFocus={() => {
        requestAnimationFrame(() => {
          if (disconnectTrigger.current?.isConnected) disconnectTrigger.current.focus()
          else (disconnectSection.current?.querySelector<HTMLElement>('.product-school-add, input') ?? disconnectSection.current)?.focus()
        })
      }} />
    {profileOpen && <ProductProfile accountName={accountName} schoolName={context?.account?.schoolName}
      profileSource={context?.profile === 'local' && !context.readOnly && schoolConnection?.key.startsWith('school:')
        ? { ...schoolConnection, namespace: context.clientNamespace } : undefined}
      onClose={() => setProfileOpen(false)} onSettings={() => { setProfileOpen(false); openSettings() }}
      onOpenPortrait={openPortraitSettings} />}
    {modelsOpen && <ProductSettings accountName={accountName}
      accountState={context ? { status: 'ready' } : error
        ? { status: 'error', busy, message: error, onRetry: () => void action(async generation => { await refreshContext(undefined, generation) }) }
        : { status: 'loading' }} readOnly={!!context?.readOnly}
      accountFeedback={error && (schoolFormOpen || pendingConnection) ? <SettingsStatus tone="error"
        title="学校登录未完成" description={error} /> : undefined}
      initialTab={settingsTab} focusSchool={settingsPage === 'school'} onTabChange={selectSettingsTab}
      portraitSettings={context?.profile === 'local' && !context.readOnly && personalIdentity
        ? <StudentProfileSettings key={JSON.stringify([context.clientNamespace, personalIdentity.principalId, schoolKey,
          schoolIdentity?.environmentId, schoolIdentity?.spaceId, schoolIdentity?.principalId])} personal={personalIdentity}
            school={schoolConnection?.key.startsWith('school:') ? schoolConnection : undefined}
            namespace={context.clientNamespace} onOpenModels={() => selectSettingsTab('models')} />
        : context?.profile === 'school' ? <SettingsStatus title="请在循阶客户端查看学生画像"
            description="平台画像和课程画像保存在生成它们的设备上。" /> : undefined}
      schoolName={context?.account?.schoolName} isLocal={!!context && !context.account}
      onReplayGuide={() => { closeModels(); replayFirstRunGuide() }}
      channelsSettings={channelsClient && personalKey && contextVerified && !context?.readOnly ? <ProductChannelRail client={channelsClient} scopeKey={personalKey}
        variant="settings" enabled readOnly={false}
        onOpenSession={id => { closeModels(); openSession(id) }} /> : undefined}
      schoolControls={schoolControls ?? (error ? <button type="button" className="outline" onClick={() => void action(async generation => { await refreshContext(undefined, generation) })}>重新连接</button> : null)}
      localModelSettings={context?.profile === 'school'
        ? <Section title="本地模型"><SettingsStatus title="请在 Windows 客户端配置"
            description="请在 Windows x64 电脑上打开循阶客户端，进入「设置与帮助 → 模型 → 本地模型 → 配置本地模型」查看设备和推荐；Mac 端暂不支持本地模型。" /></Section>
        : context?.profile === 'local' && !context.readOnly && personalIdentity
        ? <Suspense fallback={<SettingsSkeleton variant="models" />}><LocalModelSettings key={context.clientNamespace + personalIdentity.principalId} identity={personalIdentity} namespace={context.clientNamespace} /></Suspense> : null}
      ocrSettings={OcrSettings && ocrNamespace && identity && <SettingsFailureBoundary key={ocrNamespace + key + identity.principalId} onBack={closeModels}>
        <Suspense fallback={null}><OcrSettings identity={identity} spaceKey={key} namespace={ocrNamespace} /></Suspense>
      </SettingsFailureBoundary>}
      modelSettings={context && identity ? <SettingsFailureBoundary key={context.clientNamespace + key + identity.principalId} onBack={closeModels}>
        <Suspense fallback={<DelayedSkeleton label="正在读取个人设置"><SettingsSkeleton variant={settingsTab === 'models' ? 'models' : 'agent'} /></DelayedSkeleton>}><PersonalModelSettings
        identity={identity} spaceKey={key} namespace={context.clientNamespace} selection={modelSelection}
        readOnly={context.readOnly} activityId={opened?.activityId} courseId={opened?.course?.courseId} cache={readCache} /></Suspense>
      </SettingsFailureBoundary> : null} />}
    {context && identity && opened && ActivityRoute ? <div style={{ display: modelsOpen ? 'none' : 'contents' }} inert={modelsOpen} aria-hidden={modelsOpen || undefined}>
      <Suspense fallback={<div className="content" role="status" aria-label="正在打开学习活动" />}>
      <ActivityRoute key={context.clientNamespace + key + opened.activityId}
        activity={opened} spaceKey={key} namespace={context.clientNamespace} authorized={activityAuthorized} readOnly={context.readOnly}
        viewActive={!modelsOpen} readCache={readCache} takeFirstWorks={takeFirstWorks} selection={modelSelection}
        courseMaterialsAvailable={!opened.course || !visibleHome?.courses || catalogAllowsRelease(visibleHome.courses, opened.course.releaseId)}
        materialSearchAvailable={!!ocrNamespace}
        requestedArtifactId={requestedArtifactId}
        requestedMessage={activityAuthorized && citedMessage?.source.activityId === opened.activityId ? citedMessage : undefined}
        nativeAvailable={context.profile === 'local'}
        workspaceRef={workspace} onBack={returnFromWorkspace} onModels={openModels}
        onAskHome={askHomeFromExperiment}
        requestedExperiment={requestedExperimentId && requestedExperimentKey ? { requestId: requestedExperimentId, bindingKey: requestedExperimentKey } : undefined}
        courseResources={opened.course ? (openCourseMaterial, query) => <>
          <CourseResources content={opened.course!} busy={busy} readingMaterial={readingMaterial} showMaterialsHeading={false} query={query}
            onDownload={item => void downloadMaterial(opened.course!, item)} onOpenMaterial={openCourseMaterial} />
          <CourseTools capabilities={opened.course!.capabilities} components={opened.course!.components} />
        </> : undefined}
        details={requirements => <>
          {opened.course ? <>
            {opened.course.deadlineAt && <header className="product-task-details-heading">
              <div className="product-task-details-meta">
                <span className="product-task-details-deadline">
                  <Icon name="clock-circle" size={13} variant="linear" tone="neutral" />
                  截止 {formatDeadline(opened.course.deadlineAt)}
                </span>
              </div>
            </header>}
            <CourseInstructions content={opened.course} busy={busy} taskSummary={legacyTaskSummary}
              objectiveProgress={opened.purpose ? undefined : {
                completed: openedObjectives ?? [],
                onChange: activityAuthorized && !context.readOnly && opened.status === 'open'
                  ? (index, completed) => void action(() => changeCourseProgress(opened, index, completed)) : undefined,
              }}
              requirementsContent={requirements} />
          </>
          : opened.lessonPreview?.instructions ? <CourseInstructions content={opened.lessonPreview.instructions} busy={busy} />
          : <><h2>学习目标</h2><p className="preserve-lines">{opened.goal || opened.question || '资料学习'}</p>
            {opened.question && opened.goal && <><h3>起始问题</h3><p className="preserve-lines">{opened.question}</p></>}
          </>}
        </>} />
    </Suspense></div> : modelsOpen ? null : unavailableRoute ? <div className="content home-page"><EmptyState art="connect" artWidth={190}
      title="这个活动属于另一个学校账号"
      description="活动在原学校账号下；登录原账号后就能打开，本机内容都还在。"
      actions={<><Button onClick={() => openSettings('school')}>去登录学校</Button><Button variant="outline" onClick={goHome}>返回首页</Button></>} /></div> : !context || !identity ? <div className="content home-page product-home">
      {!context && !error && <p role="status" aria-label="正在连接学习空间" />}
      {!context && error && <EmptyState art="connect" artWidth={190}
        title="还没有连上学习空间"
        description="本机学习服务没有响应。确认客户端在运行，再点重新连接。"
        actions={<button type="button" className="outline" onClick={() => void action(async generation => { await refreshContext(undefined, generation) })}>重新连接</button>} />}
      {schoolControls}
    </div> : routeActivityId ? <div className="content">{error
      ? <EmptyState tone="danger" icon={<Icon name="danger-triangle" size={24} />}
        title="这个活动暂时打不开"
        description="读取这次学习活动时出错了；可以重试，或先回首页。"
        actions={<><Button variant="outline" onClick={() => { setError(''); setReload(value => value + 1) }}>重试</Button><Button variant="outline" onClick={goHome}>返回首页</Button></>} />
      : <span role="status" aria-label="正在打开学习活动" />}</div>
    : agentOpen && (!personalKey || key !== personalKey) ? <div className="content home-page"><p>请在本机客户端开始个人学习；学校课程请从首页进入。</p><Button onClick={goHome}>返回首页</Button></div> : agentOpen ? <Suspense fallback={<div className="content" role="status" aria-label="正在准备对话" />}><ProductAgent
      key={context.clientNamespace + identity.principalId} identity={identity} spaceKey={key} namespace={context.clientNamespace}
      sessionId={routeSessionId} session={conversationHistory.items.find(item => item.sessionId === routeSessionId)}
      initialRead={firstSessionRead} studentDirectoryLoading={contextVerified && !conversationHistory.ready && !conversationHistory.error}
      acceptedFirstMessage={acceptedFirstMessage} onSession={sessionCreated} onWorkspace={(id, source) => void action(async () => {
        if (!source) return openActivity(id, false, personalKey)
        const original = context.identities.find(item => item.identity.environmentId === source.environmentId
          && item.identity.spaceId === source.spaceId && item.identity.principalId === source.principalId)
        if (!original) { toast.error('原实验所属学习空间当前不可访问。'); return }
        return openActivity(id, false, original.key, undefined, typeof source.requestId === 'string' && typeof source.bindingKey === 'string'
          ? { experiment: { requestId: source.requestId, bindingKey: source.bindingKey } } : undefined)
      })} onOpenCourseMaterial={openCourseMaterialSource} onWorkspaceMessage={openWorkspaceMessage}
      onWorkspaceCreated={refreshCreatedWorkspaces} onSettings={openModels} selection={modelSelection} readOnly={!!context.readOnly || !contextVerified}
      onOpenScheduledTask={taskId => { setTaskPanelId(taskId); changePage('tasks') }} /></Suspense>
    : tasksOpen ? channelsClient && personalKey ? <ProductTasksPage client={channelsClient} scopeKey={personalKey}
      sessions={studentSessions} courses={context?.profile === 'local' ? (visibleHome?.courses ?? []).map(course => ({ courseId: course.courseId, name: course.name })) : []}
      activities={[...visibleHome?.personal ?? [], ...visibleHome?.school ?? []]}
      readOnly={!!context.readOnly || !contextVerified} openTaskId={taskPanelId}
      onOpenTaskConsumed={() => setTaskPanelId(null)} onOpenSession={openSession} onOpenAgent={openAgent} />
      : <div className="content home-page"><p>定时任务只在个人本机空间可用。</p><Button onClick={goHome}>返回首页</Button></div>
    : inboxOpen ? schoolKey ? <div className="content content--inbox-workspace">
      <InboxWorkspace role="student" inbox={schoolNotifications.inbox} ready={schoolNotifications.ready}
        error={schoolNotifications.error} onRefresh={() => void schoolNotifications.refresh()}
        contacts={schoolNotifications.contacts} onReadNotices={schoolNotifications.markNoticesRead}
        onOpenThread={schoolNotifications.openThread} onSend={schoolNotifications.send}
        onOpenNotice={notice => void openSchoolNotice(notice)} focus={inboxFocus} />
    </div> : <InboxGate onConnectSchool={() => openSettings('school')} onHome={goHome} />
    : <>
      {(context.readOnly || authorize || courseRecovery && !preview) && <div className="content product-home-alerts">
        {context.readOnly && <p role="status" className="product-workspace-notice">这是还原校验副本，作品与学习对话只读，不会启动 Agent 或实验；请由维护者完成接管后继续。</p>}
        {authorize && <section className="product-connection" aria-labelledby="approve-title"><h2 id="approve-title">学校认证</h2>
          {authorizationState === 'checking'
            ? <p role="status">正在核对学校认证请求…</p>
            : authorizationState === 'error'
              ? <><p role="alert">暂时无法核对学校认证请求，请重试。</p>
                <div className="product-school-actions">
                  <button type="button" className="outline" onClick={() => setAuthorizationAttempt(value => value + 1)}>重新核对</button>
                  <button type="button" className="outline" disabled={busy || !schoolSessionActive}
                    onClick={() => void action(async () => { await authenticateSchoolClient() })}>仍然认证</button>
                </div></>
              : authorizationState === 'approved'
                ? <><p role="status">学校认证已完成，请返回客户端完成登录。</p>
                  {authorizationReturnUrl && <a className="outline product-school-auth-link" href={authorizationReturnUrl}>返回客户端</a>}</>
                : authorizationState !== 'pending'
                  ? <><p role="alert">{authorizationExpiredTitle}</p><p>{authorizationExpiredHelp}</p>
                    {authorizationReturnUrl && <a className="outline product-school-auth-link" href={authorizationReturnUrl}>返回客户端</a>}</>
                  : <><p>使用当前学校账号认证，完成后返回客户端登录学校。</p>
                    <button type="button" className="primary" disabled={busy || !schoolSessionActive}
                      onClick={() => void action(async () => { await authenticateSchoolClient() })}>认证并返回客户端</button></>}
        </section>}
        {courseRecovery && !preview && <div className="course-pending"><p>{busy ? '正在准备课程活动…' : '上次课程活动的请求结果尚未核对，将先查询原请求。'}</p>
          <button type="button" className="outline" disabled={busy} onClick={() => void action(() => startCourse(courseRecovery.releaseId))}>核对并继续原请求</button>
          <button type="button" className="outline" disabled={busy} onClick={() => discardCoursePending(courseRecovery)}>放弃这次请求</button></div>}
      </div>}
      {homeDocumentSlot ?? <ProductHome projectTitles={visibleHome?.projectTitles ?? legacyTitles} accountName={accountName} personalActivities={visibleHome?.personal ?? null} schoolActivities={visibleHome?.school ?? null}
        schoolNotices={schoolNotifications.inbox.notices}
        courses={visibleHome?.courses ?? null} selectedCourseId={selectedCourseId} personalKey={personalKey} schoolKey={schoolKey}
        courseSnapshotAt={visibleHome?.courseSnapshot ? visibleHome.courseSyncedAt : undefined}
        initialCategory={schoolKey ? 'school' : 'personal'} dashboardKey={(context.clientNamespace + ':home-dashboard')}
        busy={busy || !!selectedCourseId && key !== schoolKey} personalError={visibleHome?.personalError} courseError={visibleHome?.courseError}
        onActivityIntent={prepareActivity} onOpenActivity={(id, source, courseId) => void action(() => openActivity(id, source === personalKey, source, courseId))}
        onOpenCourse={selectCourse}
        onActivityStatus={contextVerified && !context.readOnly ? changeStatus : undefined}
        onOpenTask={(selection, origin) => void viewRelease(selection, selection.releaseId, origin)}
        onOpenTaskIntent={prefetchRelease}
        onStartConversation={openAgent} onConnectSchool={() => openSettings('school')}
        demoStatistics={import.meta.env.DEV || new URLSearchParams(route.search).has('demo')}
        onRefresh={() => void action(async generation => { await refreshContext(undefined, generation) })} />}
    </>}
    {(homeVisible || homeHandoff) && !authorize && contextVerified && !context?.readOnly && personalKey && <ProductHomeAssistant sending={homeHandoff} onOpen={prepareAgent} onSend={question => {
      prepareAgent()
      // 发送这一拍先让气泡留在原地交接正文；对话页挂上后再撤，撤之前它只负责退场。
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setHomeHandoff(true)
        window.clearTimeout(homeHandoffTimer.current)
        homeHandoffTimer.current = window.setTimeout(() => setHomeHandoff(false), 520)
      }
      changePage('agent', { question })
    }} />}
    {preview && <WorkspaceTaskIntro status={previewEntry?.status} name={preview.detail?.taskTitle ?? preview.task.title} course={preview.courseName}
      deadline={previewRelease?.deadlineAt ? `截止 ${formatDeadline(previewRelease.deadlineAt)}` : '无截止时间'}
      percent={previewProgress?.percent} done={previewProgress?.done}
      progressDetail={previewChecklist.length ? `${previewChecklistDone} / ${previewChecklist.length} 项` : undefined}
      progressSegments={previewChecklist.length || undefined}
      notice={previewUpdated ? '任务已更新' : undefined}
      contentKey={preview.releaseId}
      actionLabel={preview.activityId ? '正在进入学习工作区…'
        : courseRecovery?.releaseId === preview.releaseId ? '核对并继续原请求' : previewEntry?.action ?? '继续任务'}
      onStart={() => void action(() => startCourse(preview.releaseId), { onError: message => setCourseStartError(startErrorText(message)) })}
      dialog={{ onClose: closeTaskPreview, busy: enteringCourse || !!preview.activityId,
        origin: preview.origin,
        startError: courseStartError || undefined,
        onRetry: () => void action(() => startCourse(preview.releaseId), { onError: message => setCourseStartError(startErrorText(message)) }),
        onCancel: () => { courseStartAbort.current?.abort(); courseStartAbort.current = null },
        startDisabled: busy || !!preview.activityId || !preview.detail || !previewEntry || (!contextVerified && !previewEntry?.activity)
          || !!context?.readOnly,
      }}
      sidebar={preview.detail ? <>
        {preview.task.releases.length > 1 && <section className="ws-task-side-section">
          <h3>任务发布版本</h3>
          <SelectField className="course-version-select" label="任务发布版本"
            value={preview.releaseId} disabled={busy || !!preview.activityId}
            options={preview.task.releases.map((item, index) => ({ value: item.releaseId,
              label: `发布于 ${courseReleaseDate(item.publishedAt)}${index === 0 ? ' · 最新版本' : ''}` }))}
            onChange={id => void viewRelease(preview, id, preview.origin)} />
        </section>}
        <CourseResources content={preview.detail} busy={busy || !!preview.activityId} readingMaterial={readingMaterial}
          onOpenMaterial={materialId => void openTaskMaterial(preview.detail!, materialId)}
          onDownload={item => void downloadMaterial({ releaseId: preview.releaseId }, item)} />
        <CourseTools capabilities={preview.detail.capabilities} components={preview.detail.components} />
      </> : preview.loading ? <DelayedSkeleton label="正在读取任务资料"><CourseSidebarSkeleton /></DelayedSkeleton> : undefined}>
      {courseRecovery && <div className="course-pending"><p>上次课程任务的请求结果尚未核对。</p>
        <Button variant="outline" disabled={busy} onClick={() => discardCoursePending(courseRecovery)}>放弃这次请求</Button>
      </div>}
      <SkeletonSwap loading={!!preview.loading && !preview.detail} label="正在读取任务要求" skeleton={<CoursePreviewSkeleton />}>
        {preview.detail ? <>
          {preview.synced && <p className="detail">材料可离线阅读</p>}
          <CourseInstructions content={preview.detail} taskSummary={preview.task.summary} busy={busy || !!preview.activityId} />
        </>
          : preview.error ? <div className="course-preview-status" role="alert"><p>{preview.error}</p>
            <Button variant="outline" onClick={() => void viewRelease(preview, preview.releaseId, preview.origin)}>重新读取任务</Button></div>
            : null}
      </SkeletonSwap>
    </WorkspaceTaskIntro>}
    {taskPreviewFile && preview?.releaseId === taskPreviewFile.releaseId && <Suspense>
      <FilePreviewDialog file={taskPreviewFile.file} relativeAssets={taskPreviewFile.assets} returnFocus={taskPreviewFile.opener} open
        onOpenChange={open => { if (!open) setTaskPreviewFile(null) }} />
    </Suspense>}
  </ProductShell>
    <NotificationStack items={notificationItems} onDismiss={dismissNotification}
      onClear={() => setNotificationEvents([])} onOpenCentre={() => changePage('inbox')} />
  </HomeNavigationProvider>
}
