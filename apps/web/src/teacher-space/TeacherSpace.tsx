import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CourseTiles, HomeSectionHeading } from '@xunjie/ui/home'
import { EmptyState } from '@xunjie/ui/empty'
import { Button, ConfirmationDialog, SectionTabs, SelectField, type SectionTabItem } from '@xunjie/ui/foundation'
import { NotificationStack, toast } from '@xunjie/ui/feedback'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { teacherDesignPrefillSchema, type TeacherDesignPrefill, type TeacherReviewFeedback } from '@xunjie/contracts/teacher-agent'
import { LibraryPane } from './LibraryPane'
import { TeacherHomeAgent } from './TeacherHomeAgent'
import { useTeacherHomeAssistant } from './useTeacherHomeAssistant'
import { ProductShell } from '../components/ProductShell'
import { requestDesignExit } from './design-exit'
import { DelayedSkeleton } from '../components/SkeletonGate'
import { fileIconName, Icon } from '@xunjie/ui/icons'
import { SettingsSkeleton } from '../components/settings/SettingsSkeleton'
import { AnimatedSendIcon } from './AnimatedSendIcon'
import { useViewPolling } from '../product/useViewPolling'
import { FirstRunFlow } from '../first-run/FirstRunFlow'
import { beginFirstRun, finishFirstRun, readFirstRun, type FirstRunRecord } from '../first-run/first-run'
import { ChannelsTasksClient } from '../product/channels-tasks'
import { ProductChannelRail } from '../product/ProductChannelRail'
import { ProductConversationHistory } from '../product/ProductConversationHistory'
import { ProductSettings, type ProductSettingsTab } from '../product/ProductSettings'
import { SchoolConnectionRow } from '../product/SchoolConnectionRows'
import { SettingsFailureBoundary } from '../product/SettingsFailureBoundary'
import type { TeacherAgentSeed, TeacherDesignLink, TeacherReviewJump, TeacherReviewOrigin, TeacherReviewSender } from '../product/ProductAgent'
import type { TeacherDraftTarget } from '../product/session-drafts'
import type { ConversationScrollPosition } from '../product/conversation-scroll'
import { AgentSessionRequestError, type SessionSubject } from '../product/agent-sessions'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import { TeacherCourseAgent } from './TeacherCourseAgent'
import { TaskDesignPane } from './TaskDesignPane'
import { incorporateDesignPrefill, type ReviewState } from './design-review'
import { ComponentLibraryPane } from './ComponentLibraryPane'
import { invalidateTaskDesign, warmTaskList } from './task-design-cache'
import { warmLibraryList } from './library-cache'
import { StudentNote, studentNoteQuote } from './StudentNote'
import { readTeacherEntryRoute, TeacherContentSkeleton, TeacherEntrySkeleton } from './TeacherEntrySkeleton'
import { resetTeacherContext, startTeacherContext } from './teacher-startup'
import { useModelSelection, type ModelSelectionController } from '../product/ModelSelection'
import { LearningReadCache } from '../product/learning-read-cache'
import { submissionFeedbackSchema, teacherReviewFileSchema, teacherReviewListSchema } from '@xunjie/contracts/school-deliveries'
import { FilePreviewDialog } from '../product/file-preview/FilePreviewDialog'
import { previewKind, type PreviewFile, type RelativePreviewAsset } from '../product/file-preview/file-kind'
import { useDelayedFlag } from '../lib/useDelayedFlag'
import { TaskDesignClient, type TaskDraft } from './task-design'
import { useCourseInbox, type InboxEvent } from '../product/inbox'
import { buildInboxNotifications, dismissInboxEvents, inboxEventId, type InboxNotificationHandlers } from '../product/inbox-notifications'
import type { InboxNotice } from '@xunjie/contracts/course-inbox'
import { InboxWorkspace } from '../product/ProductInbox'
import './teacher-space.css'
import {
  latestTaskOf, loadTeacherCatalog, loadTeacherCohort, submissionLabel, teacherCohort, teacherReviewQueue,
  type SubmissionState, type TeacherCatalog, type TeacherCourse, type TeacherRelease, type TeacherSubmission, type TeacherTask,
} from './data'
import { clearTeacherCache, readTeacherCache, writeTeacherCache, type TeacherContext } from './teacher-cache'
import { orderSubmissions, submissionGroups, waitingText as submissionWaitingText, type ReviewView } from './review-order'

const emptyCohort = teacherCohort([])
const loadPersonalModelSettings = () => import('../product/PersonalModelSettings')
const preloadPersonalModelSettings = () => { void loadPersonalModelSettings().catch(() => {}) }
const PersonalModelSettings = lazy(() => loadPersonalModelSettings().then(module => ({ default: module.PersonalModelSettings })))

type TeacherView = 'overview' | 'assistant' | 'inbox' | 'workbench' | 'components'
type TeacherTab = 'agent' | 'review' | 'design' | 'library'
type InboxKind = 'pending' | 'revised' | 'draft' | 'stalled'
type InboxAction = 'review' | 'design' | 'workbench'

interface InboxPerson { name: string; time: string; submittedAt?: string }
interface InboxRow {
  key: string
  kind: InboxKind
  label: string
  title: string
  course?: string
  people?: InboxPerson[]
  objectLabel?: string
  objectMeta?: string
  statusSummary?: string
  waitingSince?: string
  action: InboxAction
  courseId?: string
  targetId?: string
  ariaLabel: string
}

interface CoursePulseRowData {
  course: TeacherCourse
  task: TeacherTask | null
  release: TeacherRelease | null
  submitted: number
  assigned: number
  missing: number
  statusCounts: Record<SubmissionState, number>
}

const dateText = (iso: string) => {
  const date = new Date(iso)
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`
}

const timeText = (iso: string) => {
  const date = new Date(iso)
  return `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const clockText = (iso: string) => {
  const date = new Date(iso)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

// Kubai clock 的时针原始指向 4 点整；从真实时刻反推旋转角，让图标本身读出提交时间。
const clockHands = (iso: string) => {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return { minute: 0, hour: 0 }
  return {
    minute: date.getMinutes() * 6,
    hour: (date.getHours() % 12) * 30 + date.getMinutes() * 0.5 - 120,
  }
}

const artifactKinds = (artifacts: TeacherSubmission['artifacts']) =>
  Array.from(new Set(artifacts.map(artifact => artifact.kind)))

const artifactKindText = (artifacts: TeacherSubmission['artifacts']) => artifactKinds(artifacts).join('、')

const artifactIconName = (kind: string) => {
  if (kind === 'CSV' || kind === 'Excel' || kind === '表格') return 'file-sheet'
  if (kind === '图片') return 'file-image'
  if (kind === '音频') return 'file-audio'
  if (kind === '视频') return 'file-video'
  if (kind === '压缩包') return 'file-archive'
  if (kind === 'Logisim 电路') return 'file-code'
  if (kind === 'PDF') return 'file-pdf'
  if (kind === 'Word') return 'file-word'
  if (kind === 'PPT' || kind === '演示文稿') return 'file-slides'
  if (kind === 'Markdown') return 'file-markdown'
  if (kind === 'HTML' || kind === '网页') return 'file-html'
  if (kind === '链接') return 'link'
  return 'file-text'
}

const artifactIcon = (artifact: TeacherSubmission['artifacts'][number]) => {
  const named = fileIconName(artifact.name)
  return named === 'file-unknown' ? artifactIconName(artifact.kind) : named
}

const waitingText = (iso?: string) => {
  if (!iso) return ''
  const time = new Date(iso).getTime()
  if (!Number.isFinite(time)) return ''
  const hours = Math.max(0, Math.floor((Date.now() - time) / 3_600_000))
  if (hours < 1) return '不足 1 小时'
  if (hours < 24) return `最久等待 ${hours} 小时`
  return `最久等待 ${Math.floor(hours / 24)} 天`
}

const releaseAgeText = (iso: string) => {
  const time = new Date(iso).getTime()
  if (!Number.isFinite(time)) return '发布日期未知'
  const days = Math.max(0, Math.floor((Date.now() - time) / 86_400_000))
  return days === 0 ? '今天发布' : `发布 ${days} 天`
}

const isFreshRelease = (iso: string) => {
  const time = new Date(iso).getTime()
  return Number.isFinite(time) && Date.now() - time < 2 * 86_400_000
}

const percentOf = (part: number, total: number) => total ? Math.round(part / total * 100) : null

const PULSE_STATES: SubmissionState[] = ['done', 'revised', 'pending', 'feedback']
const PULSE_STATE_LABELS: Record<SubmissionState, string> = {
  done: '已完成', revised: '待复核', pending: '待审阅', feedback: '已反馈',
}

const PULSE_SEGMENTS = 40
/** Allocate the 40 fixed-height segments by status share; the exact numbers stay beside the bar. */
function pulseMeter(item: CoursePulseRowData) {
  if (!item.task || item.assigned <= 0) return Array.from({ length: PULSE_SEGMENTS }, () => 'missing' as const)
  const groups = [...PULSE_STATES.map(state => ({ state, count: item.statusCounts[state] })), { state: 'missing' as const, count: item.missing }]
  const raw = groups.map(group => group.count / item.assigned * PULSE_SEGMENTS)
  const cells = raw.map(value => Math.floor(value))
  let remainder = PULSE_SEGMENTS - cells.reduce((sum, value) => sum + value, 0)
  const fractions = raw.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index)
  for (let index = 0; index < fractions.length && remainder > 0; index += 1) {
    cells[fractions[index]!.index] += 1
    remainder -= 1
  }
  return groups.flatMap((group, index) => Array.from({ length: cells[index] ?? 0 }, () => group.state))
}

/** One row is one task; pending and revised submissions stay in the same reviewing context. */
function reviewInboxRows(courses: TeacherCourse[], submissions: TeacherSubmission[]): InboxRow[] {
  const groups = new Map<string, { courseId: string; taskId: string; submissions: TeacherSubmission[] }>()
  for (const submission of submissions) {
    if (submission.state !== 'pending' && submission.state !== 'revised') continue
    const key = `${submission.courseId}:${submission.taskId}`
    let group = groups.get(key)
    if (!group) {
      group = { courseId: submission.courseId, taskId: submission.taskId, submissions: [] }
      groups.set(key, group)
    }
    group.submissions.push(submission)
  }
  return [...groups.values()].map<InboxRow>(group => {
    const pendingCount = group.submissions.filter(item => item.state === 'pending').length
    const revisedCount = group.submissions.length - pendingCount
    const statusSummary = [pendingCount ? `待审阅 ${pendingCount}` : '', revisedCount ? `待复核 ${revisedCount}` : ''].filter(Boolean).join(' · ')
    const waitingSince = group.submissions.map(item => item.submittedAt).sort()[0]
    return {
      key: `review:${group.courseId}:${group.taskId}`,
      kind: pendingCount ? 'pending' : 'revised',
      label: pendingCount ? '待审阅' : '待复核',
      title: taskTitleOf(courses, group.taskId),
      course: courseName(courses, group.courseId),
      people: group.submissions.map(({ studentName: name, submittedAt }) => ({ name, time: timeText(submittedAt), submittedAt })),
      objectLabel: `${group.submissions.length} 份提交`,
      statusSummary,
      waitingSince,
      action: 'review',
      courseId: group.courseId,
      targetId: group.taskId,
      ariaLabel: `${statusSummary}，${taskTitleOf(courses, group.taskId)}（${courseName(courses, group.courseId)}）`,
    }
  }).sort((a, b) => (a.waitingSince ?? '').localeCompare(b.waitingSince ?? ''))
}

export function TeacherSpace() {
  const initialCache = useMemo(() => readTeacherCache(), [])
  const initialRoute = useMemo(() => readTeacherEntryRoute(), [])
  const [context, setContext] = useState<TeacherContext | null>(initialCache?.context ?? null)
  const [catalog, setCatalog] = useState<TeacherCatalog | null>(initialCache?.catalog ?? null)
  const [error, setError] = useState('')
  const [view, setView] = useState<TeacherView>(initialRoute.view)
  const [courseId, setCourseId] = useState<string | null>(initialRoute.courseId)
  useEffect(() => {
    const url = new URL(location.href)
    url.searchParams.set('teacher', view)
    if (courseId) url.searchParams.set('course', courseId)
    else url.searchParams.delete('course')
    history.replaceState(history.state, '', url)
  }, [courseId, view])
  const [courseTab, setCourseTab] = useState<TeacherTab>('agent')
  const [courseTaskId, setCourseTaskId] = useState<string | null>(null)
  const [openComponentId, setOpenComponentId] = useState<string | null>(null)
  const [returnToTask, setReturnToTask] = useState<{ courseId: string; taskId?: string; draftId?: string; label?: string } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<ProductSettingsTab>('account')
  const [requestedSessionId, setRequestedSessionId] = useState<string>()
  const [unbindOpen, setUnbindOpen] = useState(false)
  const [unbindBusy, setUnbindBusy] = useState(false)
  const [unbindError, setUnbindError] = useState('')
  const [firstRun, setFirstRun] = useState<FirstRunRecord | null>(() => readFirstRun())
  const [firstRunDone, setFirstRunDone] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const authGeneration = useRef(0)

  useEffect(() => {
    const generation = ++authGeneration.current
    let cancelled = false
    startTeacherContext().then(value => {
      if (cancelled || generation !== authGeneration.current) return
      const changed = initialCache && (value.clientNamespace !== initialCache.context.clientNamespace
        || value.account?.key !== initialCache.context.account?.key)
      if (changed) { setCatalog(null); clearTeacherCache() }
      if (!value.account) { setCatalog(null); clearTeacherCache() }
      setError(''); setContext(value)
    }).catch(reason => {
      if (cancelled || generation !== authGeneration.current) return
      // A failed context check invalidates the painted cache; it must not keep
      // showing a previous account's workspace behind an error.
      authGeneration.current += 1
      clearTeacherCache(); setContext(null); setCatalog(null)
      setError(reason instanceof Error ? reason.message : '教学空间暂时无法连接。')
    })
    return () => { cancelled = true }
  }, [attempt, initialCache])

  useEffect(() => {
    if (!context?.account?.key) return
    const generation = authGeneration.current
    let cancelled = false
    loadTeacherCatalog(context.clientNamespace, context.account.key)
      .then(value => {
        if (cancelled || generation !== authGeneration.current) return
        setCatalog(value)
        if (value.available) writeTeacherCache(context, value)
        else clearTeacherCache()
      })
      .catch(reason => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '课程目录暂时无法读取。')
      })
    return () => { cancelled = true }
  }, [context, attempt])

  // A non-teacher account belongs to the student surface, including after logout.
  useEffect(() => {
    if (context && !context.account) location.replace('/')
  }, [context])
  const teacherGuidePending = !firstRunDone && firstRun?.status === 'pending' && firstRun.role === 'teacher'
  useEffect(() => {
    // A pending teacher guide is evidence of a successful teacher probe; finish it
    // before the catalog's stale or partial answer bounces the account to the student surface.
    if (teacherGuidePending) return
    if (catalog && !catalog.available) location.replace('/')
  }, [catalog, teacherGuidePending])

  const schoolIdentity = context?.identities?.find(item => item.key === context.account?.key && item.identity.kind === 'school')
  const agentSubject = useMemo<SessionSubject | undefined>(() => schoolIdentity && context
    ? { identity: schoolIdentity.identity, spaceKey: schoolIdentity.key, namespace: context.clientNamespace }
    : undefined, [schoolIdentity, context?.clientNamespace])
  const teacherChannels = useMemo(() => context?.profile === 'local' && !context.readOnly && agentSubject
    ? new ChannelsTasksClient({ ...agentSubject, teacherHome: true })
    : null, [context?.profile, context?.readOnly, agentSubject])
  // 会话目录跟着外壳走：侧栏展开区、收起轨道面板和对话页读同一份状态。
  const assistant = useTeacherHomeAssistant(agentSubject, view === 'assistant', requestedSessionId)
  const [notificationEvents, setNotificationEvents] = useState<InboxEvent[]>([])
  const [inboxFocus, setInboxFocus] = useState<{ threadId: string; nonce: number } | null>(null)
  const viewWasInbox = useRef(view === 'inbox')
  useEffect(() => {
    if (view === 'inbox' && !viewWasInbox.current) setNotificationEvents([])
    if (view !== 'inbox' && viewWasInbox.current) setInboxFocus(null)
    viewWasInbox.current = view === 'inbox'
  }, [view])
  // 收件箱的轮询同时喂侧栏徽标和页面，两者不会对不上。
  const courseInbox = useCourseInbox({
    identity: agentSubject?.identity, spaceKey: agentSubject?.spaceKey, namespace: context?.clientNamespace ?? '',
    enabled: Boolean(agentSubject), teacher: true,
    onAnnounce: events => setNotificationEvents(previous => {
      const known = new Set(previous.map(inboxEventId))
      return [...events.filter(event => !known.has(inboxEventId(event))), ...previous].slice(0, 4)
    }),
  })
  const [cohortState, setCohortState] = useState<{ subject: SessionSubject; catalog: TeacherCatalog; data?: typeof emptyCohort; error?: string }>()
  const [reviewRefresh, setReviewRefresh] = useState(0)
  const cohortScope = JSON.stringify([agentSubject, catalog?.courses.map(course => course.courseId)])
  const currentCohort = useRef({ agentSubject, catalog }); currentCohort.current = { agentSubject, catalog }
  useViewPolling(async () => {
    if (!agentSubject || !catalog) return
    const current = () => currentCohort.current.agentSubject === agentSubject && currentCohort.current.catalog === catalog
    try {
      const data = await loadTeacherCohort(agentSubject, catalog.courses)
      if (current()) setCohortState({ subject: agentSubject, catalog, data })
    } catch {
      if (current()) setCohortState({ subject: agentSubject, catalog, error: '课程名册与提交记录暂时无法读取。' })
    }
  }, cohortScope, 5000, !!agentSubject && !!catalog?.available && context !== initialCache?.context && !courseId, String(reviewRefresh))
  const review = agentSubject && cohortState?.subject === agentSubject && cohortState.catalog === catalog ? cohortState : undefined
  const cohort = review?.data ?? emptyCohort
  const cohortReady = !!review?.data || !agentSubject || catalog?.courses.length === 0
  const showCohortSkeleton = useDelayedFlag(!cohortReady && !review?.error)
  // Settings drafts and read caches should survive closing the page within this account.
  const settingsCache = useMemo(() => new LearningReadCache(), [context?.clientNamespace, agentSubject?.spaceKey])
  const selection = useModelSelection(agentSubject?.identity, agentSubject?.spaceKey ?? '', agentSubject?.namespace ?? '', true)

  const shellSchool = (context?.account?.schoolName ?? context?.account?.accountName ?? '学校').replace(/学习空间/g, '教学空间')
  const unbindSchool = async () => {
    if (!context?.account || unbindBusy) return
    setUnbindBusy(true); setUnbindError('')
    try {
      await revokeSchoolConnection(context.account.key, context.clientNamespace)
      clearTeacherCache()
      try { sessionStorage.removeItem('xj.works-context.v1') } catch { /* Optional reopening hint only. */ }
      location.replace('/')
    } catch (reason) {
      setUnbindError(reason instanceof Error ? reason.message : '操作尚未完成，请稍后重试。')
      setUnbindBusy(false)
    }
  }

  const retry = () => {
    authGeneration.current += 1
    clearTeacherCache(); resetTeacherContext(); setError(''); setContext(null); setCatalog(null)
    setAttempt(value => value + 1)
  }
  const entryRoute = { view: view === 'assistant' ? 'overview' as const : view, courseId }
  const errorContent = <div className="content teacher-page">
    <EmptyState tone="danger" role="alert" icon={<Icon name="danger-triangle" size={24} />}
      title="页面没有加载出来"
      description="读取账号或课程目录时出错了；重试会重新连一次。"
      actions={<Button type="button" onClick={retry}>重新加载</Button>} />
  </div>
  // 首帧骨架走 300/500 闸门：缓存或快请求直接出内容，慢请求才出现骨架。
  const entryLoading = !error && (!context || !context.account || !catalog || catalog.available === false)
  const showEntrySkeleton = useDelayedFlag(entryLoading)
  // 外壳是页面结构，不是加载态：首帧就画出来，只有内容区走 300/500 闸门。
  const entrySkeleton = <TeacherEntrySkeleton route={entryRoute}
    label={!context || (context.account && catalog?.available !== false) ? '正在打开教学空间' : '正在返回学生端'}
    content={showEntrySkeleton ? <TeacherContentSkeleton route={entryRoute} /> : null} />
  function openInbox() {
    requestDesignExit(() => { setSettingsOpen(false); setView('inbox'); setCourseId(null); setCourseTaskId(null) })
  }
  function openInboxNotice(notice: InboxNotice) {
    if (!notice.courseId) return
    requestDesignExit(() => {
      setCourseId(notice.courseId); setCourseTab('review'); setCourseTaskId(notice.taskId ?? null); setView('workbench')
    })
  }
  const notificationHandlers = useRef<InboxNotificationHandlers>({ openNotice: () => {}, openThread: () => {}, openInbox: () => {} })
  notificationHandlers.current = {
    openNotice: openInboxNotice,
    openThread: thread => { setInboxFocus({ threadId: thread.threadId, nonce: Date.now() }); openInbox() },
    openInbox,
  }
  const notificationItems = useMemo(() => buildInboxNotifications(notificationEvents, 'teacher', {
    openNotice: notice => notificationHandlers.current.openNotice(notice),
    openThread: thread => notificationHandlers.current.openThread(thread),
    openInbox: () => notificationHandlers.current.openInbox(),
  }), [notificationEvents])
  const inboxContent = <div className="content content--inbox-workspace">
    <InboxWorkspace role="teacher" inbox={courseInbox.inbox} ready={courseInbox.ready} error={courseInbox.error}
      onRefresh={courseInbox.refresh} contacts={courseInbox.contacts} onReadNotices={courseInbox.markNoticesRead}
      onOpenThread={courseInbox.openThread} onSend={courseInbox.send}
      onOpenNotice={openInboxNotice} focus={inboxFocus} />
  </div>
  const content = entryLoading
    ? entrySkeleton
    : error ? errorContent
      : context && context.account && catalog && catalog.available
        ? <>{review?.error && <div className="t-inline-error" role="alert">{review.error} <button type="button" className="outline" onClick={() => setReviewRefresh(value => value + 1)}>重试</button></div>}
          {view === 'assistant' && agentSubject
            ? <div className="content content--teacher-home"><TeacherHomeAgent subject={agentSubject} assistant={assistant} selection={selection}
              readOnly={!!context.readOnly}
              onOpenComponentDesigner={id => { setSettingsOpen(false); setOpenComponentId(id); setView('components') }}
              onOpenSource={target => { setSettingsOpen(false); setCourseId(target.courseId)
                setCourseTab('review'); setCourseTaskId(target.taskId ?? null); setView('workbench') }}
              onSettings={() => requestDesignExit(() => {
                preloadPersonalModelSettings(); setSettingsTab('models'); setSettingsOpen(true)
              })} /></div>
            : view === 'inbox' ? inboxContent
            : view === 'components' ? <div className="content teacher-page">
              {agentSubject ? <ComponentLibraryPane subject={agentSubject} courses={catalog.courses}
                selection={selection} onOpenModelSettings={() => requestDesignExit(() => {
                  preloadPersonalModelSettings(); setSettingsTab('models'); setSettingsOpen(true)
                })} readOnly={context.readOnly} initialComponentId={openComponentId}
                onConsumeInitialComponent={() => setOpenComponentId(null)}
                returnToTask={returnToTask}
                onReviewTaskUpdate={(courseId, taskId) => requestDesignExit(() => {
                  setReturnToTask(null)
                  setCourseId(courseId)
                  setCourseTab('design')
                  setCourseTaskId(taskId)
                  setView('workbench')
                })}
                onOpenTeacherSource={target => requestDesignExit(() => {
                  setSettingsOpen(false)
                  setCourseId(target.courseId)
                  setCourseTab('review')
                  setCourseTaskId(target.taskId ?? null)
                  setView('workbench')
                })}
                onReturnToTask={returnToTask ? () => requestDesignExit(() => {
                  const target = returnToTask
                  setReturnToTask(null)
                  setCourseId(target.courseId)
                  setCourseTab('design')
                  setCourseTaskId(target.taskId ?? target.draftId ?? null)
                  setView('workbench')
                }) : undefined} /> : <p role="alert" className="t-loading">无法确认当前学校账号，请重新登录学校。</p>}
            </div>
            : view === 'overview' && !courseId && !cohortReady
              ? !review?.error && <div role="status" aria-label="正在读取课程提交记录">{showCohortSkeleton && <TeacherContentSkeleton route={entryRoute} />}</div>
              : <TeacherWorkspace key={agentSubject?.spaceKey} catalog={catalog} cohort={cohort} cohortReady={cohortReady} view={view} courseId={courseId} courseTab={courseTab} courseTaskId={courseTaskId}
              agentSubject={agentSubject} readOnly={context.readOnly} onPublished={(courseId, task) => setCatalog(current => {
                if (!current) return current
                const next = { ...current, courses: current.courses.map(course => course.courseId !== courseId ? course : { ...course,
                  tasks: [task, ...course.tasks.filter(item => item.taskId !== task.taskId)] }) }
                writeTeacherCache(context, next)
                return next
              })} selection={selection} onOpenModelSettings={() => requestDesignExit(() => {
                preloadPersonalModelSettings(); setSettingsTab('models'); setSettingsOpen(true)
              })}
              onView={next => requestDesignExit(() => {
                setView(next); if (next === 'overview') setCourseId(null); setCourseTaskId(null)
              })}
              onCourse={(id, tab = 'agent', taskId = null) => requestDesignExit(() => {
                setCourseId(id); setCourseTab(tab); setCourseTaskId(taskId); setView('workbench')
              })}
              onBackToCourses={() => requestDesignExit(() => { setCourseId(null); setCourseTaskId(null) })}
              onOpenComponentLibrary={taskCtx => requestDesignExit(() => {
                setReturnToTask(taskCtx); setOpenComponentId(null); setCourseId(null); setCourseTaskId(null); setView('components')
              })}
              onOpenComponentDesigner={componentId => requestDesignExit(() => {
                setReturnToTask(courseId ? { courseId, taskId: courseTaskId ?? undefined } : null)
                setOpenComponentId(componentId); setCourseId(null); setCourseTaskId(null); setView('components')
              })} />}</>
        : errorContent

  // 身份一到就挂正式外壳；目录还在路上时只替换内容区，避免整个品牌行和侧栏再挂载一次。
  const showShell = Boolean(context?.account) && catalog?.available !== false

  useEffect(() => {
    if (!showShell) return
    // 设置首开不依赖用户点中某个标签后才加载重模块；空闲时先预热，点击时直接给内容。
    const timer = window.setTimeout(preloadPersonalModelSettings, 700)
    return () => window.clearTimeout(timer)
  }, [showShell])

  function finishTeacherGuide() {
    if (firstRun) finishFirstRun('teacher', firstRun.mode, firstRun.schoolName)
    setFirstRun(readFirstRun())
    setFirstRunDone(true)
  }
  function replayTeacherGuide() {
    beginFirstRun('teacher', firstRun?.mode ?? 'school', firstRun?.schoolName ?? context?.account?.schoolName)
    setFirstRun(readFirstRun())
    setFirstRunDone(false)
  }

  if (!firstRunDone && firstRun?.status === 'pending' && firstRun.role === 'teacher' && context?.account) {
    return <FirstRunFlow stage="onboarding" role="teacher" mode={firstRun.mode} schoolName={firstRun.schoolName}
      onDone={finishTeacherGuide} onSkip={finishTeacherGuide} />
  }

  // 教师助手的历史挂在侧栏「教师助手」下面：展开态就地展开，收起态走图标旁的面板。
  const assistantHistory = (close: () => void, visible: boolean) => <ProductConversationHistory
    sessions={assistant.history.items} activeId={assistant.activeId} archiveOpen={assistant.archiveOpen}
    query={assistant.query} error={assistant.history.error} ready={assistant.history.ready} busy={assistant.history.busy}
    scopeKey={assistant.history.client?.scope ?? ''} visible={visible} readOnly={!!context?.readOnly}
    onNew={() => { close(); assistant.startNew() }}
    onOpen={id => { close(); assistant.open(id) }}
    onArchiveOpenChange={assistant.setArchiveOpen} onQueryChange={assistant.setQuery}
    onArchive={id => assistant.history.setArchived(id, true)}
    onRestore={id => assistant.history.setArchived(id, false)}
    onRename={assistant.history.rename} onPin={assistant.history.setPinned}
    onDelete={async id => {
      const done = await assistant.history.remove(id)
      if (done) assistant.forget(id)
      return done
    }}
    onRetry={() => void assistant.history.retry()}
    channelRail={teacherChannels && agentSubject ? <ProductChannelRail client={teacherChannels} scopeKey={agentSubject.spaceKey}
      enabled={!context?.readOnly} readOnly={!!context?.readOnly}
      onOpenSession={id => { close(); assistant.open(id) }} /> : undefined} />

  return <>
    {showShell ? <ProductShell immersive={false} brandRole="教师" accountName={context!.account!.accountName}
      accountSubtitle="教师 · 教学空间"
      active={settingsOpen ? 'settings' : undefined}
      onHome={() => requestDesignExit(() => {
        setSettingsOpen(false); setView('overview'); setCourseId(null); setCourseTaskId(null)
      })}
      onAgent={() => {}}
      onSettings={() => requestDesignExit(() => { preloadPersonalModelSettings(); setSettingsOpen(true) })}
      onProfile={() => requestDesignExit(() => {
        preloadPersonalModelSettings(); setSettingsTab('account'); setSettingsOpen(true)
      })}
      onLogout={() => requestDesignExit(() => { setUnbindError(''); setUnbindOpen(true) })}
      navItems={[{ id: 'overview', label: '教学概览', icon: 'home-2', activeIcon: 'home-2' },
        { id: 'workbench', label: '工作台', icon: 'workbench', activeIcon: 'workbench' },
        { id: 'components', label: '组件库', icon: 'layers', activeIcon: 'layers' },
        { id: 'inbox', label: '收件箱', icon: 'bell', activeIcon: 'bell', badge: courseInbox.unread },
        { id: 'assistant', label: '教师助手', icon: 'sprout', activeIcon: 'sprout' }]}
      agentNavItem="assistant"
      agentHistory={assistantHistory}
      archiveOpen={assistant.archiveOpen} onArchiveOpenChange={assistant.setArchiveOpen}
      archivedCount={assistant.history.items.filter(item => item.archived && !item.deleted).length}
      onNewAgentConversation={assistant.startNew}
      onNavItem={id => requestDesignExit(() => {
        setSettingsOpen(false); setOpenComponentId(null); setReturnToTask(null); setView(id as TeacherView); setCourseId(null); setCourseTaskId(null)
      })}
      activeNavItem={settingsOpen ? undefined : view}>
      {settingsOpen ? <TeacherSettingsPage context={context!} account={context!.account!} tab={settingsTab}
        onTab={setSettingsTab} onClose={() => setSettingsOpen(false)} identity={agentSubject?.identity} spaceKey={agentSubject?.spaceKey ?? ''}
        selection={selection} cache={settingsCache} onReplayGuide={() => { setSettingsOpen(false); replayTeacherGuide() }}
        channelsSettings={teacherChannels && agentSubject ? <ProductChannelRail client={teacherChannels} scopeKey={agentSubject.spaceKey}
          variant="settings" enabled readOnly={false} onOpenSession={id => {
            setRequestedSessionId(id); setSettingsOpen(false); setView('assistant')
          }} /> : undefined} /> : content}
    </ProductShell> : content}
    {showShell && <NotificationStack items={notificationItems} onDismiss={id => setNotificationEvents(previous => dismissInboxEvents(previous, id))}
      onClear={() => setNotificationEvents([])} onOpenCentre={openInbox} />}
    {showShell && <ConfirmationDialog open={unbindOpen} title="退出登录？"
      description={<>退出后，将无法在此访问<strong>「{shellSchool}」</strong>的教学内容。本机数据会保留，重新登录原账号后可继续教学。</>}
      confirmLabel="确认退出登录" busy={unbindBusy} error={unbindError}
      onClose={() => { if (!unbindBusy) { setUnbindOpen(false); setUnbindError('') } }}
      onConfirm={() => void unbindSchool()} />}
  </>
}

function TeacherWorkspace({ catalog, cohort, cohortReady, view, courseId, courseTab, courseTaskId, agentSubject, readOnly, onPublished, selection, onOpenModelSettings, onView, onCourse, onBackToCourses, onOpenComponentLibrary, onOpenComponentDesigner }: {
  agentSubject?: SessionSubject; readOnly?: boolean
  onPublished: (courseId: string, task: TeacherTask) => void
  catalog: TeacherCatalog; cohort: ReturnType<typeof teacherCohort>; cohortReady: boolean; selection: ModelSelectionController; onOpenModelSettings: () => void
  view: TeacherView; courseId: string | null; courseTab: TeacherTab; courseTaskId: string | null
  onView: (view: TeacherView) => void; onCourse: (id: string, tab?: TeacherTab, taskId?: string | null) => void; onBackToCourses: () => void
  onOpenComponentLibrary: (taskContext: { courseId: string; taskId?: string; draftId?: string; label?: string }) => void
  onOpenComponentDesigner: (componentId: string) => void
}) {
  const course = catalog.courses.find(item => item.courseId === courseId)
  if (course) return <CourseWorkspace key={JSON.stringify([agentSubject?.namespace, agentSubject?.spaceKey, course.courseId, courseTaskId])}
    course={course} courses={catalog.courses}
    agentSubject={agentSubject} readOnly={readOnly} onPublished={task => onPublished(course.courseId, task)} selection={selection} onOpenModelSettings={onOpenModelSettings} initialTab={courseTab} initialTaskId={courseTaskId} onBack={onBackToCourses} onSwitch={(id, tab) => onCourse(id, tab, null)}
    onOpenComponentLibrary={taskCtx => onOpenComponentLibrary({ courseId: course.courseId, ...taskCtx })}
    onOpenComponentDesigner={onOpenComponentDesigner} />
  return view === 'overview'
    ? <Overview courses={catalog.courses} cohort={cohort} onCourse={onCourse} onWorkbench={() => onView('workbench')} />
    : <Workbench courses={catalog.courses} cohort={cohortReady ? cohort : undefined} onCourse={onCourse} />
}

export function Overview({ courses, cohort, onCourse, onWorkbench }: {
  courses: TeacherCourse[]; cohort: ReturnType<typeof teacherCohort>
  onCourse: (id: string, tab?: 'review' | 'design', taskId?: string | null) => void; onWorkbench: () => void
}) {
  const [inboxFilter, setInboxFilter] = useState<'all' | 'review' | 'draft' | 'stalled'>('all')
  const submittedStudents = new Set(cohort.submissions.map(item => item.studentId))
  const stalled = cohort.students.filter(student => !submittedStudents.has(student.studentId))
  const reviewRows = reviewInboxRows(courses, cohort.submissions)
  const inboxRows: InboxRow[] = [
    ...reviewRows,
    ...stalled.map(student => ({
      key: `stalled:${student.studentId}`,
      kind: 'stalled' as const,
      label: '待跟进',
      title: student.name,
      objectLabel: '暂无提交记录',
      action: 'workbench' as const,
      ariaLabel: `查看课程：${student.name}暂无提交记录`,
    })),
    ...cohort.drafts.map(draft => ({
      key: `draft:${draft.draftId}`,
      kind: 'draft' as const,
      label: '待发布',
      title: draft.title,
      course: courseName(courses, draft.courseId),
      objectLabel: '未发布',
      objectMeta: `更新于 ${timeText(draft.updatedAt)}`,
      action: 'design' as const,
      courseId: draft.courseId,
      targetId: draft.draftId,
      ariaLabel: `设计${draft.title}（${courseName(courses, draft.courseId)}）`,
    })),
  ]
  const inboxGroups: { id: 'review' | 'stalled' | 'draft'; label: string; rows: InboxRow[] }[] = [
    { id: 'review', label: '作业审阅', rows: reviewRows },
    { id: 'stalled', label: '学生跟进', rows: inboxRows.filter(row => row.kind === 'stalled') },
    { id: 'draft', label: '任务草稿', rows: inboxRows.filter(row => row.kind === 'draft') },
  ]
  const inboxFilters: { id: 'all' | 'review' | 'draft' | 'stalled'; label: string; count: number }[] = [
    { id: 'all', label: '全部', count: inboxRows.length },
    ...inboxGroups.map(group => ({ id: group.id, label: group.label, count: group.rows.length })),
  ]
  const visibleGroups = (inboxFilter === 'all' ? inboxGroups : inboxGroups.filter(group => group.id === inboxFilter)).filter(group => group.rows.length > 0)
  const feedbackTotal = cohort.submissions.length
  const feedbackCovered = cohort.submissions.filter(item => item.state !== 'pending').length
  const coursePulse: CoursePulseRowData[] = courses.map(course => {
    const latest = latestTaskOf(course)
    const assigned = cohort.courseSizes[course.courseId] ?? 0
    const emptyCounts: Record<SubmissionState, number> = { done: 0, revised: 0, pending: 0, feedback: 0 }
    if (!latest) return { course, task: null, release: null, submitted: 0, assigned, missing: assigned, statusCounts: emptyCounts }
    const latestSubmissions = new Map<string, TeacherSubmission>()
    for (const item of cohort.submissions) {
      if (item.courseId === course.courseId && item.taskId === latest.task.taskId) latestSubmissions.set(item.studentId, item)
    }
    const statusCounts = { ...emptyCounts }
    for (const item of latestSubmissions.values()) statusCounts[item.state] += 1
    const submitted = latestSubmissions.size
    return {
      course, task: latest.task, release: latest.release, submitted, assigned,
      missing: Math.max(0, assigned - submitted), statusCounts,
    }
  })
  const openInboxRow = (row: InboxRow) => {
    if (row.action === 'workbench') onWorkbench()
    else if (row.courseId) onCourse(row.courseId, row.action, row.targetId)
  }

  return <div className="content teacher-page teacher-page--overview">
    <section className="t-board-summary" aria-labelledby="t-board-title">
      <div className="t-overview-card t-pulse-card">
        <div className="t-pulse-head">
          <div className="t-pulse-heading">
            <HomeSectionHeading title={<span id="t-board-title">课程进展</span>} />
          </div>
          <div className="t-pulse-key" aria-label="状态颜色">
            <span data-state="done"><i className="t-pulse-key-done" />已完成</span>
            <span data-state="revised"><i className="t-pulse-key-revised" />待复核</span>
            <span data-state="pending"><i className="t-pulse-key-pending" />待审阅</span>
            <span data-state="feedback"><i className="t-pulse-key-feedback" />已反馈</span>
          </div>
        </div>
        {coursePulse.length === 0 ? <p className="t-inbox-empty">当前没有在教课程。</p>
          : <div className="t-pulse-list">
            {coursePulse.map(item => <CoursePulseRow key={item.course.courseId} item={item}
              onOpen={() => onCourse(item.course.courseId)}
              onTask={() => item.task && onCourse(item.course.courseId, 'review', item.task.taskId)} />)}
          </div>}
      </div>
      <article className="t-overview-card t-module t-rhythm-card" aria-labelledby="t-rhythm-title">
        <header className="t-module-head t-rhythm-head">
          <h3 id="t-rhythm-title">提交与反馈</h3>
          <div className="t-rhythm-key" aria-label="图例：蓝色为已反馈，灰色为待反馈">
            <span><i className="t-rhythm-key-covered" aria-hidden="true" />已反馈</span>
            <span><i className="t-rhythm-key-pending" aria-hidden="true" />待反馈</span>
          </div>
        </header>
        <div className="t-rhythm">
          <FeedbackRing covered={feedbackCovered} total={feedbackTotal} />
          <WeekBars submissions={cohort.submissions} />
        </div>
      </article>
    </section>

    <section className="t-overview-card t-inbox-card" aria-labelledby="t-pending-title">
      <div className="t-inbox-head">
        <HomeSectionHeading title={<span id="t-pending-title">待处理</span>} count={`${inboxRows.length} 项`} />
        {inboxRows.length > 0 && <div className="t-inbox-filters" role="group" aria-label="筛选待处理事项">
          {inboxFilters.filter(filter => filter.id === 'all' || filter.count > 0).map(filter => <button key={filter.id} type="button"
            className={`t-inbox-filter${inboxFilter === filter.id ? ' on' : ''}`} aria-pressed={inboxFilter === filter.id}
            onClick={() => setInboxFilter(filter.id)}>{filter.label}<small>{filter.count}</small></button>)}
        </div>}
      </div>
      {inboxRows.length === 0 ? <EmptyState scale="row" title="没有待处理的事项"
        description="没有待审阅的提交、待发布的草稿，也没有要跟进的学生。" />
        : <div className="t-inbox-list" key={inboxFilter}>
          {visibleGroups.map(group => <section className="t-inbox-group" aria-label={group.label} key={group.id}>
            {inboxFilter === 'all' && <div className="t-inbox-group-head"><span>{group.label}</span></div>}
            <ul className="t-inbox-group-list">
              {group.rows.map(row => {
                const people = row.people ?? []
                const fullNames = people.map(person => person.name).join('、')
                const names = people.length > 3 ? `${people.slice(0, 2).map(person => person.name).join('、')} 等 ${people.length} 人` : fullNames
                const actionLabel = row.kind === 'draft' ? '继续设计' : row.kind === 'stalled' ? '查看课程' : '去处理'
                const timeLabel = row.kind === 'draft' ? row.objectMeta : row.kind === 'stalled' ? '—' : waitingText(row.waitingSince)
                const timeTitle = row.kind === 'draft' ? row.objectMeta : row.kind === 'stalled' ? '无提交时间' : row.waitingSince ? `最早未处理提交 ${timeText(row.waitingSince)}` : undefined
                const objectLabel = row.objectLabel ?? ''
                return <li key={row.key}>
                  <button type="button" className="t-inbox-item" data-kind={row.kind} aria-label={row.ariaLabel} onClick={() => openInboxRow(row)}>
                    <span className="t-inbox-item-main">
                      <strong className="t-inbox-item-name" title={row.title}>{row.title}</strong>
                      {row.course && <span className="t-inbox-item-course">{row.course}</span>}
                    </span>
                    <span className="t-inbox-item-context">
                      <span className="t-inbox-item-context-top"><strong>{objectLabel}</strong>{row.statusSummary && <small>{row.statusSummary}</small>}</span>
                      {people.length > 0 && <small className="t-inbox-item-context-sub" title={people.length > 3 ? fullNames : undefined}>{names}</small>}
                    </span>
                    <span className={`t-inbox-item-time t-inbox-item-time-${row.kind}`} title={timeTitle}>{timeLabel}</span>
                    <span className={`t-inbox-item-action${row.kind === 'draft' ? ' quiet' : ''}`}>{actionLabel}<Icon name="alt-arrow-right" size={15} /></span>
                  </button>
                </li>
              })}
            </ul>
          </section>)}
        </div>}
    </section>
  </div>
}

function Fraction({ numerator, denominator }: { numerator: number; denominator: number }) {
  return <span className="t-fraction">
    <span className="t-fraction-num">{numerator}</span>
    <span className="t-fraction-den">/{denominator}</span>
  </span>
}

function CoursePulseRow({ item, onOpen, onTask }: { item: CoursePulseRowData; onOpen: () => void; onTask: () => void }) {
  const percent = item.task ? percentOf(item.submitted, item.assigned) : null
  const meter = pulseMeter(item)
  const release = item.release?.publishedAt ? releaseAgeText(item.release.publishedAt) : '—'
  const justPublished = Boolean(item.task && item.submitted === 0 && item.release?.publishedAt && isFreshRelease(item.release.publishedAt))
  const percentLabel = percent == null ? '' : `，约 ${percent}%`
  const statusGroups = [
    ...PULSE_STATES.map(state => ({ state, label: PULSE_STATE_LABELS[state], count: item.statusCounts[state] })),
    { state: 'missing' as const, label: '未提交', count: item.missing },
  ]
  const statusSummary = statusGroups.map(group => `${group.label} ${group.count}`).join('，')
  const ariaLabel = `${item.course.name}：${item.task ? `任务${item.task.title}，已提交 ${item.submitted}/${item.assigned}${percentLabel}；${statusSummary}` : '尚未发布任务'}`
  return <div className="t-pulse-row">
    <span className="t-pulse-copy">
      <button type="button" className="t-pulse-course" title={item.course.name} onClick={onOpen}>{item.course.name}</button>
      {item.task
        ? <button type="button" className="t-pulse-task" title={item.task.title}
          aria-label={`打开任务：${item.task.title}（${item.course.name}）`} onClick={onTask}>
          <span className="t-pulse-task-title">{item.task.title}</span>
          <Icon name="alt-arrow-right" size={13} />
        </button>
        : <span className="t-pulse-empty">尚未发布任务</span>}
    </span>
    <button type="button" className="t-pulse-energy" aria-label={`打开${ariaLabel}`} onClick={onOpen}>
      <span className="t-pulse-meter" aria-hidden="true">
        {meter.map((state, index) => <span key={index} className="t-pulse-meter-cell" data-state={state} />)}
      </span>
      <span className="t-pulse-meta">
        <span className="t-pulse-meta-left">
          <small className="t-pulse-release">{justPublished ? '尚无提交' : release}</small>
          {item.task && <small className="t-pulse-counts" aria-hidden="true">
            {statusGroups.map(group => <span key={group.state} data-state={group.state}><i />{group.count}</span>)}
          </small>}
        </span>
        {item.task
          ? justPublished ? <b>刚发布</b> : <b>{percent != null && <i>{percent}% · </i>}<Fraction numerator={item.submitted} denominator={item.assigned} /></b>
          : <b>—</b>}
      </span>
    </button>
  </div>
}

function FeedbackRing({ covered, total }: { covered: number; total: number }) {
  const percent = percentOf(covered, total)
  const pending = Math.max(0, total - covered)
  const radius = 44
  const circumference = 2 * Math.PI * radius
  const offset = circumference * (1 - (percent ?? 0) / 100)
  const pendingLabel = pending > 0 ? `待反馈 ${pending}` : '全部反馈'
  const ariaLabel = percent == null ? '反馈覆盖：暂无提交' : `反馈覆盖 ${percent}%，${covered}/${total} 份提交已反馈，${pending} 份待反馈`
  return <div className="t-pulse-feedback">
    <div className="t-pulse-ring" role="img" aria-label={ariaLabel}>
      <svg viewBox="0 0 96 96" aria-hidden="true">
        <circle className="t-pulse-ring-track" cx="48" cy="48" r={radius} />
        {percent != null && <circle className="t-pulse-ring-value" cx="48" cy="48" r={radius}
          style={{ strokeDasharray: circumference, strokeDashoffset: offset }} />}
      </svg>
      <div className="t-pulse-ring-copy" aria-hidden="true">
        <b>{percent == null ? '—' : `${percent}%`}</b>
        <small className="t-pulse-ring-label">
          <span className="t-pulse-ring-label-base">已反馈</span>
          {percent != null && <span className="t-pulse-ring-label-peek">{pendingLabel}</span>}
        </small>
      </div>
    </div>
    <p className="t-pulse-feedback-total" aria-hidden="true"><b><Fraction numerator={covered} denominator={total} /></b></p>
  </div>
}

function WeekBars({ submissions }: { submissions: TeacherSubmission[] }) {
  const versions = submissions.flatMap(item => item.history.map(receipt => ({
    time: new Date(receipt.submittedAt).getTime(), covered: item.state !== 'pending' && item.version === receipt.version,
  })))
  const monday = new Date()
  monday.setHours(0, 0, 0, 0)
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
  const groups = [-2, -1, 0].map(week => {
    const start = new Date(monday)
    start.setDate(start.getDate() + week * 7)
    const end = new Date(start)
    end.setDate(start.getDate() + 7)
    const owns = versions.filter(item => item.time >= start.getTime() && item.time < end.getTime())
    const label = [start.getMonth() + 1, start.getDate()].map(value => String(value).padStart(2, '0')).join('-')
    return { label, total: owns.length, covered: owns.filter(item => item.covered).length }
  })
  const max = Math.max(1, ...groups.map(group => group.total))
  const description = groups.map(group => `${group.label} 提交 ${group.total}、已反馈 ${group.covered}`).join('；')
  return <div className="t-week-bars" role="img" aria-label={`近三周提交与反馈覆盖：${description}`}>
    {groups.map((group, index) => {
      const barHeight = group.total ? Math.max(12, Math.round(group.total / max * 80)) : 0
      const coveredHeight = group.total ? Math.max(10, Math.round(group.covered / group.total * 100)) : 0
      return <div key={index} className="t-week">
        <div className="t-week-plot">
          <b style={{ bottom: `calc(${barHeight}% + 6px)` }}><Fraction numerator={group.covered} denominator={group.total} /></b>
          <span className="t-week-bar" style={{ height: `${barHeight}%` }}>
            {group.covered > 0 && <i style={{ height: `${coveredHeight}%` }} />}
          </span>
        </div>
        <small>{group.label}</small>
      </div>
    })}
  </div>
}

function Workbench({ courses, cohort, onCourse }: { courses: TeacherCourse[]; cohort: ReturnType<typeof teacherCohort> | undefined; onCourse: (id: string) => void }) {
  const indexOf = (id: string) => Math.max(0, courses.findIndex(course => course.courseId === id))
  return <div className="content teacher-page">
    <section className="t-section t-section-flush">
      <HomeSectionHeading title="我的课程" count={`${courses.length} 门`} />
      {courses.length === 0 ? <EmptyState art="courses" artWidth={190}
        title="还没有可管理的课程"
        description="学校把课程分配到这个账号后，刷新页面就会出现。" />
        : <CourseTiles courses={courses.map(course => course.courseId)} toneOf={id => indexOf(id)}
          titleOf={id => courses[indexOf(id)]!.name}
          summaryOf={id => `${cohort?.submissions.filter(item => item.courseId === id && item.state === 'pending').length ?? '—'} 份待审阅 · ${courses[indexOf(id)]!.tasks.length} 个任务 · ${cohort?.courseSizes[id] ?? '—'} 名学生`}
          actionOf={() => '进入课程'} onOpen={id => onCourse(id)} />}
    </section>
  </div>
}

function CourseWorkspace({ course, courses, agentSubject, readOnly, onPublished, selection, onOpenModelSettings, initialTab, initialTaskId, onBack, onSwitch, onOpenComponentLibrary, onOpenComponentDesigner }: {
  agentSubject?: SessionSubject; readOnly?: boolean
  onPublished: (task: TeacherTask) => void
  course: TeacherCourse; courses: TeacherCourse[]; selection: ModelSelectionController; onOpenModelSettings: () => void
  initialTab: TeacherTab; initialTaskId?: string | null
  onBack: () => void
  onSwitch: (id: string, tab: TeacherTab) => void
  onOpenComponentLibrary?: (context: { taskId?: string; draftId?: string; label?: string }) => void
  onOpenComponentDesigner?: (componentId: string) => void
}) {
  const reviewStorageKey = JSON.stringify(['xj.teacher-pending-design', agentSubject?.namespace,
    agentSubject?.identity.environmentId, agentSubject?.identity.spaceId, agentSubject?.identity.principalId, course.courseId])
  const [restoredReview] = useState(() => {
    if (!agentSubject || initialTaskId || readOnly) return
    try {
      const item = JSON.parse(sessionStorage.getItem(reviewStorageKey) ?? 'null') as { id?: string; result?: unknown; origin?: TeacherReviewOrigin; aliases?: string[] } | null
      const result = teacherDesignPrefillSchema.safeParse(item?.result).data
      return result?.courseId === course.courseId && typeof item?.id === 'string' ? { id: item.id, result, origin: item.origin, aliases: item.aliases } : undefined
    } catch { return undefined }
  })
  const [tab, setTab] = useState<TeacherTab>(restoredReview ? 'design' : initialTab)
  const [agentSeed, setAgentSeed] = useState<TeacherAgentSeed | null>(null)
  const [agentHost] = useState(() => {
    const node = document.createElement('div')
    node.className = 't-agent-host'
    return node
  })
  const [wideAgentSlot, setWideAgentSlot] = useState<HTMLDivElement | null>(null)
  const [compactHistoryHost, setCompactHistoryHost] = useState<HTMLDivElement | null>(null)
  const [sideAgentSlot, setSideAgentSlot] = useState<HTMLDivElement | null>(null)
  const [agentTask, setAgentTask] = useState<{ key: string; target?: TeacherAgentSeed['target'] } | undefined>(() => {
    const key = restoredReview?.origin?.taskKey
    const target = restoredReview?.result.target
    return key ? { key, target: target && { ...target, title: restoredReview?.result.fields.title ?? '未命名任务' } } : undefined
  })
  const [historySession, setHistorySession] = useState<AgentSession | null>()
  const [historyFilter, setHistoryFilter] = useState<'all' | 'task'>('all')
  const focusExpandedAgent = useRef(false)
  const activeAgentSlot = tab === 'agent' ? wideAgentSlot : tab === 'design' ? sideAgentSlot : null
  useLayoutEffect(() => {
    if (!activeAgentSlot) return
    activeAgentSlot.appendChild(agentHost)
    if (focusExpandedAgent.current && activeAgentSlot === wideAgentSlot) {
      focusExpandedAgent.current = false
      agentHost.querySelector<HTMLElement>('.t-agent-history-trigger')?.focus({ preventScroll: true })
    }
    return () => { if (agentHost.parentNode === activeAgentSlot) agentHost.remove() }
  }, [activeAgentSlot, agentHost, wideAgentSlot])
  const [courseMenu, setCourseMenu] = useState(false)
  // 同一门课的页签切换保留阅读位置；换课程时 CourseWorkspace 重挂载，新 ref 从底部开始。
  const agentScroll = useRef<ConversationScrollPosition | null>(null)
  const menuWrap = useRef<HTMLDivElement>(null)
  const menuTrigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!courseMenu) return
    const outside = (event: PointerEvent) => { if (!menuWrap.current?.contains(event.target as Node)) setCourseMenu(false) }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setCourseMenu(false)
      menuTrigger.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [courseMenu])
  const [designOpenId, setDesignOpenId] = useState<string | null>(restoredReview?.id ?? (initialTab === 'design' ? initialTaskId ?? null : null))
  const [designPrefill, setDesignPrefill] = useState<TeacherDesignPrefill | undefined>(restoredReview?.result)
  const [reviewOrigin, setReviewOrigin] = useState(restoredReview?.origin)
  const [reviewAliases, setReviewAliases] = useState(restoredReview?.aliases ?? [])
  const [reviewJump, setReviewJump] = useState<TeacherReviewJump>()
  const annotationSender = useRef<TeacherReviewSender | null>(null)
  useEffect(() => {
    try {
      if (designPrefill && designOpenId) sessionStorage.setItem(reviewStorageKey, JSON.stringify({ id: designOpenId, result: designPrefill, origin: reviewOrigin, aliases: reviewAliases }))
      else sessionStorage.removeItem(reviewStorageKey)
    } catch { /* History still carries the original result. */ }
  }, [designOpenId, designPrefill, reviewOrigin, reviewAliases, reviewStorageKey])
  const [designAgentOpen, setDesignAgentOpen] = useState({ sequence: 0, preview: undefined as TeacherDesignLink | undefined })
  const designSavesSeen = useRef(new Set<string>())
  const [designReadRevision, setDesignReadRevision] = useState(0)
  const [submissions, setSubmissions] = useState<TeacherSubmission[]>([])
  const [reviewState, setReviewState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [reviewAttempt, setReviewAttempt] = useState(0)
  const reviewGeneration = useRef(0)
  const reviewClient = useMemo(() => agentSubject ? new TaskDesignClient(agentSubject, course.courseId) : undefined,
    [agentSubject, course.courseId])
  const showReviewLoading = useDelayedFlag(tab === 'review' && reviewState === 'loading')
  useEffect(() => () => { reviewGeneration.current++ }, [reviewClient])
  useViewPolling(async () => {
    if (!reviewClient) return
    const generation = reviewGeneration.current
    try {
      const raw = await reviewClient.request({ action: 'reviewSubmissions' })
      if (generation !== reviewGeneration.current) return
      setSubmissions(teacherReviewQueue(course.courseId, teacherReviewListSchema.parse(raw)))
      setReviewState('ready')
    } catch (cause) {
      if (generation === reviewGeneration.current) setReviewState(previous =>
        previous === 'ready' && (cause as { code?: string }).code !== 'forbidden' ? previous : 'error')
    }
  }, JSON.stringify([agentSubject, course.courseId]), 3000, tab === 'review' && !!reviewClient, String(reviewAttempt))
  const [libraryRevision, setLibraryRevision] = useState(0)
  const [taskReferences, setTaskReferences] = useState<TeacherDraftTarget[]>([])
  useEffect(() => {
    if (!agentSubject) return
    let live = true
    void warmTaskList(agentSubject, course.courseId).then(drafts => {
      if (!live) return
      setTaskReferences([
        ...drafts.map(draft => ({ kind: 'draft' as const, draftId: draft.draftId, revision: draft.revision,
          title: draft.fields.title || '未命名任务' })),
        ...course.tasks.flatMap(task => {
          const release = task.releases[0]
          return release ? [{ kind: 'release' as const, taskId: task.taskId, releaseId: release.releaseId, title: task.title }] : []
        }),
      ])
    }).catch(() => {})
    return () => { live = false }
  }, [agentSubject, course, libraryRevision])
  // 页签第一次打开后就保活：切走只 hidden，不卸载。审阅里写了一半的反馈、资料库的搜索与阅读位置、
  // Agent 的会话位置都留在原位，切回来不重挂、不重读、不重播骨架。
  const [visitedTabs, setVisitedTabs] = useState<Set<TeacherTab>>(() => new Set([initialTab]))
  useEffect(() => {
    setVisitedTabs(current => current.has(tab) ? current : new Set(current).add(tab))
  }, [tab])
  // 课程一打开就预热「任务设计」列表与「资料库」：切页签时命中缓存直接出内容，失败静默留给页签自己报错。
  useEffect(() => {
    if (!agentSubject) return
    const warm = () => {
      void warmTaskList(agentSubject, course.courseId).catch(() => {})
      void warmLibraryList(agentSubject, course.courseId)
    }
    if (typeof window.requestIdleCallback !== 'function') {
      const timer = window.setTimeout(warm, 600)
      return () => window.clearTimeout(timer)
    }
    const handle = window.requestIdleCallback(warm, { timeout: 2500 })
    return () => window.cancelIdleCallback(handle)
  }, [agentSubject, course.courseId])
  const warmDesignList = () => { if (agentSubject) void warmTaskList(agentSubject, course.courseId).catch(() => {}) }
  const warmLibrary = () => { if (agentSubject) void warmLibraryList(agentSubject, course.courseId) }
  const activateTab = (id: string) => { setCourseMenu(false); setTab(id as TeacherTab) }
  const visibleReviewIds = tab === 'design' && designPrefill
    ? new Set([designPrefill.prefillId, ...reviewAliases]) : undefined
  const locateReview = (id: string, changeId?: string) =>
    setReviewJump(previous => ({ prefillId: id, changeId, sequence: (previous?.sequence ?? 0) + 1 }))
  const openDraftReview = (result: TeacherDesignPrefill, changeId?: string, origin?: TeacherReviewOrigin) => {
    if (result.courseId !== course.courseId || readOnly) return
    if (designPrefill && (designPrefill.prefillId === result.prefillId || reviewAliases.includes(result.prefillId))) {
      setTab('design')
      locateReview(designPrefill.prefillId, changeId)
      return
    }
    const target = result.target
    const id = target?.kind === 'draft' ? target.draftId : target?.kind === 'release' ? target.taskId : result.prefillId
    const open = () => {
      setDesignOpenId(id); setDesignPrefill(result); setReviewOrigin(origin); setReviewAliases([]); setTab('design')
      if (changeId) locateReview(result.prefillId, changeId)
    }
    if (id === designOpenId && !designPrefill) open()
    else requestDesignExit(open)
  }
  const showLivePrefill = (result: TeacherDesignPrefill, origin: TeacherReviewOrigin, feedback?: TeacherReviewFeedback) => {
    if (tab !== 'design' || !sideAgentSlot || readOnly || !agentSubject || !designOpenId || result.courseId !== course.courseId) return false
    const target = result.target
    const bound = agentTask?.key === designOpenId ? agentTask.target : undefined
    const sameTarget = target?.kind === 'draft' ? target.draftId === designOpenId || bound?.kind === 'draft' && bound.draftId === target.draftId
      : target?.kind === 'release' ? target.taskId === designOpenId || bound?.kind === 'release' && bound.taskId === target.taskId
      : !!feedback && designPrefill?.prefillId === feedback.prefillId && origin.sessionId === reviewOrigin?.sessionId
    if (!sameTarget || visibleReviewIds?.has(result.prefillId)) return false
    if (!designPrefill) { setDesignPrefill(result); setReviewOrigin(origin); setReviewAliases([]); return true }
    const key = JSON.stringify(['xj.teacher-review', agentSubject, course.courseId, designPrefill.prefillId])
    let decisions: ReviewState = {}
    try {
      if (sessionStorage.getItem(key + ':save')) return false
      decisions = JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}
    } catch { return false }
    const combined = incorporateDesignPrefill(designPrefill, result, decisions, feedback)
    if (!combined) return false
    setDesignPrefill(combined)
    setReviewAliases(ids => [...ids, result.prefillId])
    return true
  }
  const tabs: SectionTabItem[] = [
    {
      id: 'agent', tabId: 't-tab-agent', panelId: 't-panel-agent',
      label: course.name, title: course.name, ariaLabel: `${course.name} · 教师 Agent`,
      icon: <Icon name="course-agent" variant="linear" tone="neutral" size={16} />,
      iconClassName: 't-tab-icon-course', tone: 'green',
      className: 't-tabbar-course', buttonClassName: 't-btab-course', itemRef: menuWrap,
      accessory: <>
        <button type="button" ref={menuTrigger} className={'t-tab-toggle' + (courseMenu ? ' open' : '')}
          aria-haspopup="menu" aria-expanded={courseMenu} aria-label={`切换课程，当前${course.name}`}
          onClick={() => setCourseMenu(value => !value)}>
          <Icon name="alt-arrow-down" size={14} />
        </button>
        <div className={'t-tab-menu' + (courseMenu ? ' on' : '')} role="menu" aria-label="切换课程" inert={!courseMenu}
          onKeyDown={event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault()
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
            const index = items.indexOf(document.activeElement as HTMLButtonElement)
            const step = event.key === 'ArrowDown' ? 1 : -1
            const next = index < 0 ? (step > 0 ? items[0] : items[items.length - 1]) : items[(index + step + items.length) % items.length]
            next?.focus()
          }}>
          {courses.map(item => <button key={item.courseId} type="button" role="menuitemradio" aria-checked={item.courseId === course.courseId}
            className={'t-tab-menu-item' + (item.courseId === course.courseId ? ' on' : '')}
            onClick={() => {
              setCourseMenu(false)
              if (item.courseId !== course.courseId) onSwitch(item.courseId, tab)
              else menuTrigger.current?.focus({ preventScroll: true })
            }}>
            <span className="t-tab-menu-label">{item.name}</span>
            {item.courseId === course.courseId && <Icon name="check" size={14} />}
          </button>)}
        </div>
      </>,
    },
    {
      id: 'review', tabId: 't-tab-review', panelId: 't-panel-review', label: '作业审阅',
      icon: <Icon name="student-review" variant="linear" tone="neutral" size={16} />,
      iconClassName: 't-tab-icon-review', tone: 'amber',
    },
    {
      id: 'design', tabId: 't-tab-design', panelId: 't-panel-design', label: '任务设计',
      icon: <Icon name="task-design" variant="linear" tone="neutral" size={16} />,
      iconClassName: 't-tab-icon-design', tone: 'blue',
      buttonProps: { onPointerEnter: warmDesignList, onFocus: warmDesignList },
    },
    {
      id: 'library', tabId: 't-tab-library', panelId: 't-panel-library', label: '资料库',
      icon: <Icon name="library" variant="linear" tone="neutral" size={16} />,
      iconClassName: 't-tab-icon-library', tone: 'teal',
      buttonProps: { onPointerEnter: warmLibrary, onFocus: warmLibrary },
    },
  ]
  return <div className={'content teacher-page' + (tab === 'agent' ? ' teacher-page--agent' : '') + (tab === 'review' ? ' content--review-workspace' : '') + (tab === 'design' || tab === 'library' ? ' content--list-workspace' : '')}>
    <SectionTabs as="header" className="t-tabbar" ariaLabel="课程工作区" activeId={tab} onActivate={activateTab} items={tabs}
      leading={<button type="button" className="ui-tabs-back t-tabbar-back" aria-label="返回课程列表" onClick={onBack}>
        <Icon name="alt-arrow-left" size={16} />
      </button>} />
    {(tab === 'agent' || visitedTabs.has('agent')) && <div hidden={tab !== 'agent'} id="t-panel-agent" ref={setWideAgentSlot} role="tabpanel" aria-labelledby="t-tab-agent" className="t-agent-panel">
      {!agentSubject && <p role="alert" className="t-loading">无法确认当前学校账号，请重新登录学校。</p>}
    </div>}
    {agentSubject && (tab === 'agent' || visitedTabs.has('agent') || activeAgentSlot || agentTask) && createPortal(
      <TeacherCourseAgent key={agentTask?.key ?? 'course'} subject={agentSubject} courseId={course.courseId} selection={selection}
        taskKey={agentTask?.key} target={agentTask?.target} initialSession={historySession} tasks={taskReferences} viewActive={!!activeAgentSlot}
        wide={tab === 'agent'} compactHistoryHost={compactHistoryHost} historyFilter={historyFilter} onHistoryFilterChange={setHistoryFilter} onOpenHistoryTask={(target, session) => {
          const key = target ? target.kind === 'draft' ? target.draftId : target.taskId : session?.teacherTaskId
          setHistorySession(session ?? null)
          setAgentTask(key ? { key, target } : undefined)
        }}
        readOnly={!!readOnly} onSettings={onOpenModelSettings} seed={agentSeed}
        onOpenTask={target => {
          const id = target.kind === 'draft' ? target.draftId : target.taskId
          if (designOpenId === id) { setTab('design'); return }
          requestDesignExit(() => {
            setDesignOpenId(id)
            setDesignPrefill(undefined)
            setDesignAgentOpen(current => ({ sequence: current.sequence + 1, preview: undefined }))
            setTab('design')
          })
        }}
        onOpenComponentDesigner={onOpenComponentDesigner}
        onDesignSaved={(link, toolCallId) => {
          if (link.courseId !== course.courseId || designSavesSeen.current.has(toolCallId)) return
          designSavesSeen.current.add(toolCallId)
          invalidateTaskDesign(agentSubject, course.courseId, link.draftId, link.taskId)
          setDesignReadRevision(value => value + 1)
          setLibraryRevision(value => value + 1)
          setAgentTask(current => current?.target?.kind === 'draft' && current.target.draftId === link.draftId && link.revision
            ? { ...current, target: { ...current.target, revision: link.revision } } : current)
        }}
        onOpenDesign={link => requestDesignExit(() => {
          if (link.courseId !== course.courseId) return
          const id = link.taskId && course.tasks.some(task => task.taskId === link.taskId) ? link.taskId : link.draftId
          invalidateTaskDesign(agentSubject, course.courseId, id)
          setDesignOpenId(id)
          setDesignPrefill(undefined)
          setDesignAgentOpen(current => ({ sequence: current.sequence + 1, preview: link.previewId ? link : undefined }))
          setTab('design')
        })}
        onOpenPrefill={openDraftReview} onLivePrefill={showLivePrefill}
        annotationSender={annotationSender} visibleReviewIds={visibleReviewIds}
        onUndoDesign={async (link, id) => {
          if (!reviewClient || readOnly || !link.revision || !link.beforeRevision || link.courseId !== course.courseId) return
          const [before, saved] = await Promise.all([
            reviewClient.request<TaskDraft>({ action: 'read', draftId: link.draftId, revision: link.beforeRevision }),
            reviewClient.request<TaskDraft>({ action: 'read', draftId: link.draftId, revision: link.revision }),
          ])
          openDraftReview(teacherDesignPrefillSchema.parse({ status: 'prefilled', prefillId: id, courseId: course.courseId,
            target: { kind: 'draft', draftId: link.draftId, revision: link.revision }, before: saved.fields, fields: before.fields }))
        }}
        onSeedApplied={() => setAgentSeed(null)} scrollMemory={agentScroll} />, agentHost)}
    {(tab === 'review' || visitedTabs.has('review')) && <div hidden={tab !== 'review'} id="t-panel-review" role="tabpanel" aria-labelledby="t-tab-review">
      {!reviewClient || reviewState === 'error' ? <EmptyState tone="danger" role="alert" icon={<Icon name="danger-triangle" size={24} />}
        title="提交列表没有读出来"
        description="学校这次没有返回提交；重试会重新请求一次。"
        actions={reviewClient ? <Button type="button" onClick={() => { setReviewState('loading'); setReviewAttempt(value => value + 1) }}>重试</Button> : undefined} />
        : reviewState === 'ready' ? <ReviewPane course={course}
        submissions={submissions} client={reviewClient}
        onChange={readOnly ? undefined : updated => {
          reviewGeneration.current++
          setSubmissions(current => current.map(item => item.submissionId === updated.submissionId ? updated : item))
        }}
        onOpenDesign={() => setTab('design')} />
        : showReviewLoading ? <div className="t-loading" role="status">正在读取课程提交</div> : null}
    </div>}
    {(tab === 'design' || visitedTabs.has('design')) && <div hidden={tab !== 'design'} id="t-panel-design" role="tabpanel" aria-labelledby="t-tab-design">
      {agentSubject ? <TaskDesignPane key={designAgentOpen.sequence} course={course} subject={agentSubject} readOnly={readOnly}
        openId={designOpenId} agentPreview={designAgentOpen.preview} agentPrefill={designPrefill} reviewJump={reviewJump} reviewSessionId={reviewOrigin?.sessionId}
        onReviewSend={async command => {
          if (!annotationSender.current) throw new AgentSessionRequestError('conflict', 409, '备课会话尚未准备好，请重试。')
          await annotationSender.current(command)
        }} refreshRevision={designReadRevision} onOpen={id => {
          setDesignOpenId(id)
          setDesignPrefill(undefined)
          setDesignAgentOpen(current => ({ ...current, preview: undefined }))
        }}
        assistantSlot={setSideAgentSlot} assistantHistorySlot={setCompactHistoryHost} onExpandAssistant={() => {
          focusExpandedAgent.current = true
          setTab('agent')
        }}
        onSaved={draft => {
          setLibraryRevision(n => n + 1)
          if (designPrefill && !designPrefill.target && designOpenId === designPrefill.prefillId) {
            setDesignPrefill({ ...designPrefill, target: { kind: 'draft', draftId: draft.draftId, revision: draft.revision } })
            setDesignOpenId(draft.draftId)
          }
          setAgentTask(current => current?.key === designOpenId
            ? { ...current, target: { kind: 'draft', draftId: draft.draftId, revision: draft.revision, title: draft.fields.title } } : current)
        }} onPublished={onPublished} onDiscuss={seed => {
          if (!designOpenId) return
          if (agentTask?.key !== designOpenId) setHistorySession(undefined)
          setAgentTask({ key: designOpenId, target: seed.target })
          setAgentSeed(seed.text || seed.fields?.length ? seed : null)
        }} onOpenComponentLibrary={onOpenComponentLibrary} />
        : <p role="alert" className="t-loading">无法确认当前学校账号，请重新登录学校。</p>}
    </div>}
    {tab === 'library' || visitedTabs.has('library') ? <div hidden={tab !== 'library'} id="t-panel-library" role="tabpanel" aria-labelledby="t-tab-library">
      {agentSubject ? <LibraryPane key={JSON.stringify([agentSubject, course.courseId])} course={course} subject={agentSubject} revision={libraryRevision} readOnly={!!readOnly} />
        : <p role="alert" className="t-loading">无法确认当前学校账号，请重新登录学校。</p>}
    </div> : null}
  </div>
}

const REVIEW_LIST_COLLAPSED = 'xj.teacher-review-list-collapsed.v2'

const filters: { id: ReviewView; label: string }[] = [
  { id: 'inbox', label: '待处理' }, { id: 'all', label: '全部' }, { id: 'pending', label: '待审阅' }, { id: 'revised', label: '待复核' },
  { id: 'feedback', label: '已反馈' }, { id: 'done', label: '已完成' },
]
const revisionHelp = '学生会在这次提交的反馈中看到修订要求。'
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)

export function ReviewPane({ course, submissions, client, initialView, onChange, onOpenDesign }: {
  course: TeacherCourse; submissions: TeacherSubmission[]; client: TaskDesignClient
  initialView?: ReviewView
  onChange?: (submission: TeacherSubmission) => void
  onOpenDesign?: () => void
}) {
  const [filePreview, setFilePreview] = useState<PreviewFile | null>(null)
  const [filePreviewAssets, setFilePreviewAssets] = useState<RelativePreviewAsset[]>([])
  const attachmentTrigger = useRef<HTMLButtonElement>(null)
  const [attachmentBusy, setAttachmentBusy] = useState<string | null>(null)
  const readAttachment = async ({ submissionId, objectId, source, evidenceId }: TeacherSubmission['artifacts'][number]) => {
    const file = teacherReviewFileSchema.parse(await client.request({ action: 'reviewAttachment', submissionId, objectId, source, evidenceId }))
    if (file.objectId !== objectId) throw new Error('attachment-mismatch')
    const blob = file.encoding === 'base64'
      ? new Blob([Uint8Array.from(atob(file.value), ch => ch.charCodeAt(0))], { type: file.mediaType })
      : new Blob([file.value], { type: file.mediaType })
    return { blob, name: file.name, mediaType: file.mediaType }
  }
  const openAttachment = async (attachment: TeacherSubmission['artifacts'][number], siblings: TeacherSubmission['artifacts']) => {
    const { submissionId, objectId } = attachment
    if (attachmentBusy || !submissionId || !objectId) return
    setAttachmentBusy(objectId)
    try {
      const file = await readAttachment(attachment)
      const assets = previewKind(file.name, file.mediaType) === 'html'
        ? await Promise.allSettled(siblings.filter(item => item !== attachment && item.submissionId === submissionId
          && /^(?:text\/|image\/|application\/(?:json|javascript|xml))/.test(item.mediaType ?? '')).map(readAttachment)) : []
      setFilePreviewAssets(assets.flatMap(result => result.status === 'fulfilled' ? [result.value] : []))
      setFilePreview(file)
    } catch {
      toast.error('附件暂时无法读取，请稍后重试。')
    } finally { setAttachmentBusy(null) }
  }
  const taskTitles = new Map(course.tasks.map(task => [task.taskId, task.title]))
  const hasPending = submissions.some(item => item.state === 'pending')
  const hasRevised = submissions.some(item => item.state === 'revised')
  // 默认进处理队列；待审阅与待复核都属待处理，不能被漏在默认视图外。
  const startingView: ReviewView = initialView ?? (hasPending || hasRevised ? 'inbox' : 'all')
  const matchesFilter = (item: TeacherSubmission, value: ReviewView) => value === 'all' || (value === 'inbox'
    ? item.state === 'pending' || item.state === 'revised'
    : item.state === value)
  const visibleFor = (items: TeacherSubmission[], status: ReviewView, search: string) => {
    const normalizedQuery = search.trim().toLocaleLowerCase()
    return orderSubmissions(items.filter(item => matchesFilter(item, status)
      && (!normalizedQuery || `${item.studentName} ${taskTitles.get(item.taskId) ?? ''}`.toLocaleLowerCase().includes(normalizedQuery))), status)
  }
  const initialVisible = visibleFor(submissions, startingView, '')
  const [filter, setFilter] = useState<ReviewView>(startingView)
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | undefined>(() => initialVisible[0]?.submissionId)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [revisionChecks, setRevisionChecks] = useState<Record<string, boolean>>({})
  /** 审阅对象默认是学生最新一份；从这里可以回到同一位学生更早的提交。 */
  const [versionPicks, setVersionPicks] = useState<Record<string, number>>({})
  const [saved, setSaved] = useState<{ id: string; message: string } | null>(null)
  const [sendMotion, setSendMotion] = useState(0)
  const [sendLocked, setSendLocked] = useState(false)
  const writing = useRef(false)
  const mounted = useRef(true)
  const draftBases = useRef(new Map<string, number>())
  const selectionEpoch = useRef(0)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const detailRef = useRef<HTMLElement>(null)
  const rowHandoff = useRef<{ id: string; avatar: DOMRect } | null>(null)
  const navStep = useRef(0)
  const flipRows = useRef<Map<string, DOMRect> | null>(null)
  const [flipTick, setFlipTick] = useState(0)
  const feedbackRef = useRef<HTMLTextAreaElement>(null)
  const [listCollapsed, setListCollapsed] = useState(() => {
    try { return window.localStorage.getItem(REVIEW_LIST_COLLAPSED) === '1' } catch { return false }
  })
  const toggleList = () => {
    setListCollapsed(current => {
      const next = !current
      try { window.localStorage.setItem(REVIEW_LIST_COLLAPSED, next ? '1' : '0') } catch { /* Keep the toggle usable when storage is unavailable. */ }
      return next
    })
  }
  const visible = visibleFor(submissions, filter, query)
  const groups = submissionGroups(visible, filter)
  const showGroupTitles = groups.length > 1
  const inboxCleared = filter === 'inbox' && !query.trim() && visible.length === 0
  const selected = visible.find(item => item.submissionId === selectedId) ?? visible[0]
  const selectedIndex = selected ? visible.findIndex(item => item.submissionId === selected.submissionId) : -1
  // 学生说明的时间线只讲当前这位学生的版本历史；审阅队列仍是一位学生一行。
  const noteTimeline = [...(selected?.history ?? [])]
    .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))
    .map(item => ({
      version: item.version,
      timeLabel: timeText(item.submittedAt),
      note: item.note,
    }))
  const versionTotal = selected?.history.length ?? 1
  const reviewVersion = selected ? Math.min(versionPicks[selected.submissionId] ?? selected.version, selected.version) : 0
  const reviewEntry = selected?.history.find(item => item.version === reviewVersion)
  const reviewAttachments = reviewEntry?.artifacts ?? selected?.artifacts ?? []
  const reviewNote = reviewEntry?.note ?? selected?.note ?? ''
  const reviewAt = reviewEntry?.submittedAt ?? selected?.submittedAt ?? ''
  const selectedKinds = artifactKinds(reviewAttachments)
  const selectedClock = clockHands(reviewAt)
  const progress = selected?.progress
  const segmentedProgress = !!progress && progress.total > 0 && progress.total <= 8
  const historical = !!selected && reviewVersion !== selected.version
  const feedback = historical ? reviewEntry?.review?.text ?? '' : selected ? drafts[selected.submissionId] ?? selected.feedback : ''
  const draftChanged = !!selected && !historical && !!feedback.trim() && feedback !== selected.feedback
  const noteQuoted = !!reviewNote.trim() && feedback.includes(studentNoteQuote(reviewNote))
  const revisionChecked = historical ? !!reviewEntry?.review?.revisionRequested
    : selected ? revisionChecks[selected.submissionId] ?? !!selected.review?.revisionRequested : false
  const finishReview = selected?.state === 'feedback' && !revisionChecked && feedback.trim() === selected.feedback
  const primaryLabel = finishReview ? '完成审阅' : selected?.state === 'revised' && !revisionChecked ? '完成复核' : selected?.review ? '更新反馈' : '发送反馈'
  const primaryDisabled = historical || !onChange || !selected || !feedback.trim()
    || (!finishReview && !!selected.review && feedback.trim() === selected.feedback && revisionChecked === selected.review.revisionRequested)
  const rememberRevision = () => {
    if (selected && !draftBases.current.has(selected.submissionId)) draftBases.current.set(selected.submissionId, selected.review?.revision ?? 0)
  }
  // 把学生说明带回反馈框：老师说“关于你写的……”，比另起一段更自然。
  const pickVersion = (version: number) => {
    if (!selected || version < 1 || version > versionTotal) return
    selectionEpoch.current++
    setVersionPicks(current => ({ ...current, [selected.submissionId]: version }))
  }
  const quoteNoteIntoFeedback = (note: string) => {
    if (!selected || sendLocked) return
    const text = note.trim()
    if (!text) return
    const quoted = studentNoteQuote(text)
    if (feedback.includes(quoted)) {
      toast.info('这段学生说明已经在反馈里了。')
      return
    }
    const next = feedback.trimEnd() ? `${feedback.trimEnd()}\n\n${quoted}\n\n` : `${quoted}\n\n`
    rememberRevision()
    setDrafts(current => ({ ...current, [selected.submissionId]: next }))
    setSaved(null)
    toast.success('已引用到教师反馈')
    window.setTimeout(() => {
      const field = feedbackRef.current
      if (!field) return
      field.focus()
      field.setSelectionRange(field.value.length, field.value.length)
    }, 0)
  }
  // 换到另一份提交时从详情顶部开始读，不沿用上一份的阅读位置。
  // 放在 layout 阶段：先归零再让浏览器画新内容，不会先闪一下旧滚动位。
  useLayoutEffect(() => {
    if (detailRef.current) detailRef.current.scrollTop = 0
  }, [selected?.submissionId])
  // 审阅行 → 详情：头像从行里那张飞过去，正文等它落位后再进来。
  useLayoutEffect(() => {
    const root = detailRef.current
    const step = navStep.current
    navStep.current = 0
    if (!root) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false
    const handoff = rowHandoff.current
    if (!handoff || handoff.id !== selected?.submissionId) {
      rowHandoff.current = null
      // 上一份/下一份：头像不动，正文沿翻页方向 ±6px 入场。
      if (!step || reduced) return
      const parts = root.querySelectorAll<HTMLElement>('.t-facts, .t-submission-content')
      const dir = step > 0 ? 6 : -6
      parts.forEach(part => {
        part.style.transition = 'none'
        part.style.opacity = '0'
        part.style.transform = `translateX(${dir}px)`
      })
      const raf = window.requestAnimationFrame(() => {
        parts.forEach(part => {
          part.style.transition = 'opacity 150ms var(--ease-s) 40ms, transform 150ms var(--ease-s) 40ms'
          part.style.opacity = '1'
          part.style.transform = ''
        })
      })
      const cleanup = window.setTimeout(() => {
        parts.forEach(part => {
          part.style.transition = ''
          part.style.opacity = ''
          part.style.transform = ''
        })
      }, 240)
      return () => { window.cancelAnimationFrame(raf); window.clearTimeout(cleanup) }
    }
    rowHandoff.current = null
    const avatar = root.querySelector<HTMLElement>('.t-detail-avatar')
    if (!avatar || reduced) return
    root.classList.add('is-handoff')
    const list = document.querySelector<HTMLElement>('.t-review-list')
    list?.classList.add('is-handoff')
    const timer = window.setTimeout(() => {
      root.classList.remove('is-handoff')
      list?.classList.remove('is-handoff')
    }, 620)
    const to = avatar.getBoundingClientRect()
    if (!to.width || !to.height) return () => {
      window.clearTimeout(timer)
      root.classList.remove('is-handoff')
      list?.classList.remove('is-handoff')
    }
    const scale = handoff.avatar.width / to.width
    const dx = handoff.avatar.left - to.left
    const dy = handoff.avatar.top - to.top
    const heading = root.querySelector<HTMLElement>('.t-detail-heading')
    avatar.style.transition = 'none'
    avatar.style.transformOrigin = 'top left'
    avatar.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`
    if (heading) {
      heading.style.transition = 'none'
      heading.style.opacity = '0'
      heading.style.transform = 'translateX(-6px)'
    }
    const raf = window.requestAnimationFrame(() => {
      avatar.style.transition = 'transform 240ms var(--ease-s)'
      avatar.style.transform = ''
      if (heading) {
        heading.style.transition = 'opacity 240ms var(--ease-s), transform 240ms var(--ease-s)'
        heading.style.opacity = '1'
        heading.style.transform = ''
      }
    })
    const cleanup = window.setTimeout(() => {
      avatar.style.transition = ''
      avatar.style.transformOrigin = ''
      avatar.style.transform = ''
      if (heading) {
        heading.style.transition = ''
        heading.style.opacity = ''
        heading.style.transform = ''
      }
    }, 300)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(cleanup)
      window.cancelAnimationFrame(raf)
      root.classList.remove('is-handoff')
      list?.classList.remove('is-handoff')
    }
  }, [selected?.submissionId])

  // 行换组前先记旧位置；换完用 FLIP 从旧位置走回去，跨组不瞬移。
  const snapshotRows = () => {
    const rects = new Map<string, DOMRect>()
    document.querySelectorAll<HTMLElement>('.t-submission-row[data-submission-id]').forEach(row => {
      const id = row.dataset.submissionId
      if (id) rects.set(id, row.getBoundingClientRect())
    })
    flipRows.current = rects
    setFlipTick(tick => tick + 1)
  }
  useLayoutEffect(() => {
    const before = flipRows.current
    if (!before) return
    flipRows.current = null
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return
    document.querySelectorAll<HTMLElement>('.t-submission-row[data-submission-id]').forEach(row => {
      const id = row.dataset.submissionId
      const previous = id ? before.get(id) : null
      if (!previous) return
      const next = row.getBoundingClientRect()
      const dx = previous.left - next.left
      const dy = previous.top - next.top
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
      row.style.transition = 'none'
      row.style.transform = `translate(${dx}px, ${dy}px)`
      row.style.zIndex = '2'
      window.requestAnimationFrame(() => {
        row.style.transition = 'transform 350ms var(--ease-s)'
        row.style.transform = ''
        window.setTimeout(() => { row.style.transition = ''; row.style.zIndex = '' }, 380)
      })
    })
  }, [flipTick])
  // 反馈框按内容长高，换行不出现原生拖拽手柄；超过上限后改为内部滚动。
  useLayoutEffect(() => {
    const field = feedbackRef.current
    if (!field) return
    field.style.height = 'auto'
    // 上限取 36 + 26×11：纸高始终落在 26px 格线上，撕口与最后一条格线同距
    const limit = 322
    const height = Math.min(field.scrollHeight, limit)
    field.style.height = `${height}px`
    field.style.overflowY = field.scrollHeight > limit ? 'auto' : 'hidden'
  }, [feedback, selected?.submissionId])

  const selectSubmission = (id: string) => {
    selectionEpoch.current++
    setSelectedId(id)
    setSaved(null)
  }
  const changeView = (nextFilter: ReviewView, nextQuery: string) => {
    selectionEpoch.current++
    const nextVisible = visibleFor(submissions, nextFilter, nextQuery)
    setFilter(nextFilter)
    setQuery(nextQuery)
    setSaved(null)
    setSelectedId(current => nextVisible.some(item => item.submissionId === current) ? current : nextVisible[0]?.submissionId)
  }
  const selectRelative = (step: number) => {
    const next = visible[selectedIndex + step]
    if (!next) return
    navStep.current = step
    selectSubmission(next.submissionId)
  }
  const save = async () => {
    if (!selected || !onChange || primaryDisabled || writing.current) return
    writing.current = true
    setSendLocked(true)
    setSaved(null)
    const epoch = selectionEpoch.current
    const id = selected.submissionId
    try {
      const review = submissionFeedbackSchema.parse(await client.mutate({ action: 'sendFeedback', submissionId: id,
        expectedRevision: draftBases.current.get(id) ?? selected.review?.revision ?? 0,
        text: feedback.trim(), revisionRequested: revisionChecked,
        state: finishReview || (!revisionChecked && (selected.state === 'revised' || selected.state === 'done')) ? 'done' : 'feedback' }))
      if (!mounted.current) return
      const updated = { ...selected, feedback: review.text, state: review.state, review,
        history: selected.history.map(entry => entry.version === selected.version ? { ...entry, review } : entry) }
      snapshotRows()
      onChange(updated)
      draftBases.current.delete(id)
      setDrafts(current => { const next = { ...current }; delete next[id]; return next })
      setRevisionChecks(current => { const next = { ...current }; delete next[id]; return next })
      setSendMotion(value => value + 1)
      if (epoch === selectionEpoch.current) {
        const rows = visibleFor(submissions.map(item => item.submissionId === id ? updated : item), filter, query)
        setSelectedId(rows.some(item => item.submissionId === id) ? id : rows[Math.min(selectedIndex, rows.length - 1)]?.submissionId)
        setSaved({ id, message: '已发送' })
      }
      toast.success(review.state === 'done' ? '审阅已完成' : '反馈已发送给学生')
    } catch (cause) {
      if (!mounted.current) return
      const code = (cause as { code?: string }).code
      if (code === 'conflict') {
        draftBases.current.delete(id)
        toast.error('这份反馈已更新。请核对最新反馈后再发送。')
      } else if (code === 'incompatible') {
        toast.error('学校未接受当前版本的作业反馈。评语仍在本页，请联系管理员更新学校服务后再发送。')
      } else toast.error('学校暂时未确认反馈。草稿已保留，可以重试。')
    } finally {
      writing.current = false
      if (mounted.current) setSendLocked(false)
    }
  }

  if (submissions.length === 0) return <div className="t-review-empty">
    <EmptyState art="review" artWidth={190}
      title="还没有学生提交"
      description="学生提交后会出现在左侧；也可以先去任务设计确认任务已发布。"
      actions={<Button type="button" onClick={() => onOpenDesign?.()}>去任务设计</Button>} />
  </div>

  return <div className={'t-review' + (listCollapsed ? ' is-list-collapsed' : '')}>
    <button type="button" className="t-review-tab-toggle"
      aria-label={listCollapsed ? `展开提交清单（${visible.length} / ${submissions.length}）` : '收起提交清单'}
      title={listCollapsed ? `展开提交清单（${visible.length} / ${submissions.length}）` : '收起提交清单'}
      aria-expanded={!listCollapsed} aria-controls="t-review-list-body" onClick={toggleList}>
      <Icon name="review-list" size={20} />
    </button>
    <aside className={'t-review-list' + (listCollapsed ? ' is-collapsed' : '')} aria-label="提交清单">
      <div className="t-review-list-head">
        <h2>提交清单</h2>
        <div className="t-review-list-head-end">
          <span className="t-review-list-count">{visible.length} / {submissions.length}</span>
          <button type="button" className="t-review-list-toggle"
            aria-label={listCollapsed ? `展开提交清单（${visible.length} / ${submissions.length}）` : '收起提交清单'}
            title={listCollapsed ? `展开提交清单（${visible.length} / ${submissions.length}）` : '收起提交清单'}
            aria-expanded={!listCollapsed} aria-controls="t-review-list-body" onClick={toggleList}>
            <Icon name="review-list" size={20} />
          </button>
        </div>
      </div>
      <div className="t-review-list-body-clip">
        <div id="t-review-list-body" className="t-review-list-body">
          <div className="t-review-tools">
            <div className="t-review-search">
              <Icon name="minimalistic-magnifier" size={15} />
              <input aria-label="搜索学生或任务" placeholder="搜索学生或任务" value={query} onChange={event => changeView(filter, event.target.value)} />
              {query && <button type="button" aria-label="清空搜索" onClick={() => changeView(filter, '')}><Icon name="close" size={13} /></button>}
            </div>
            <SelectField className="t-review-filter" label="按状态筛选" value={filter}
              options={filters.map(item => ({
                value: item.id,
                label: `${item.label} ${item.id === 'all' ? submissions.length : submissions.filter(entry => matchesFilter(entry, item.id)).length}`,
              }))}
              onChange={value => changeView(value as ReviewView, query)} />
          </div>
          <div className="t-submission-list">
            {visible.length === 0 ? <div className="t-list-empty-wrap">
              <EmptyState scale="row" title={inboxCleared ? '待处理已清空' : '没有匹配的提交'} />
            </div> : groups.map(group => <div key={group.id} className="t-submission-group">
              {showGroupTitles && <div className="t-review-group">
                <span className="t-review-group-dot" data-state={group.id} aria-hidden="true" />
                <span>{group.label}</span>
                <small key={group.items.length} className="t-review-group-count">{group.items.length}</small>
              </div>}
              {group.items.map(item => {
                const hasDraft = (drafts[item.submissionId] ?? item.feedback) !== item.feedback
                const queued = item.state === 'pending' || item.state === 'revised'
                const taskTitle = taskTitles.get(item.taskId)
                return <button key={item.submissionId} type="button" data-submission-id={item.submissionId}
                  className={'t-submission-row' + (selected?.submissionId === item.submissionId ? ' on' : '')} aria-current={selected?.submissionId === item.submissionId ? 'true' : undefined}
                  onClick={event => {
                    const avatar = event.currentTarget.querySelector<HTMLElement>('.t-submission-avatar')
                    if (avatar) rowHandoff.current = { id: item.submissionId, avatar: avatar.getBoundingClientRect() }
                    navStep.current = 0
                    selectSubmission(item.submissionId)
                  }}>
                  <span className="t-submission-avatar" aria-hidden="true">{item.studentName.slice(0, 1)}</span>
                  <span className="t-submission-main">
                    <span className="t-submission-title">
                      <strong>{item.studentName}</strong>
                      {taskTitle && <span className="t-submission-task" title={taskTitle}>{taskTitle}</span>}
                      {hasDraft && <span className="t-draft-mark" title="有未保存反馈">草稿</span>}
                    </span>
                    <small title={`提交于 ${timeText(item.submittedAt)}`}>
                      {queued ? submissionWaitingText(item.submittedAt) : `提交 ${timeText(item.submittedAt).split(' ')[0]}`}
                      <span>·</span>v{item.version}
                    </small>
                  </span>
                  <span className={`t-state t-state-${item.state}`}>{submissionLabel[item.state]}</span>
                </button>
              })}
            </div>)}
          </div>
        </div>
      </div>
    </aside>
    {selected ? <section ref={detailRef} className="t-review-detail" aria-label="提交详情" aria-busy={sendLocked || undefined}>
      <p className="t-sr-only" role="status">{selected.studentName}的提交，{taskTitleOf([course], selected.taskId)}，{submissionLabel[selected.state]}，第 {selectedIndex + 1} 份，共 {visible.length} 份</p>
      <div className="t-review-cover">
        <header className="t-detail-head">
          <div className="t-detail-ident">
            <span className={'t-detail-avatar' + ((selected.state === 'pending' || selected.state === 'revised') ? ' has-open' : '')} aria-hidden="true">
              {selected.studentName.slice(0, 1)}
              {(selected.state === 'pending' || selected.state === 'revised') && <span className="t-detail-avatar-mark" data-state={selected.state} />}
            </span>
            <div className="t-detail-heading">
              <div className="t-detail-title">
                <h2>{selected.studentName}的提交</h2>
                <span className="t-detail-task" title={taskTitleOf([course], selected.taskId)}>
                  <span>{taskTitleOf([course], selected.taskId)}</span>
                </span>
              </div>
            </div>
          </div>
          <div className="t-detail-head-side">
            <span className={`t-state t-state--lead t-state-${selected.state}`}><span className="t-state-dot" aria-hidden="true" />{submissionLabel[selected.state]}</span>
            <div className="t-detail-nav" role="group" aria-label="切换提交">
              <button type="button" aria-label="上一份提交" disabled={selectedIndex <= 0} onClick={() => selectRelative(-1)}><Icon name="alt-arrow-left" size={15} /></button>
              <span className="t-detail-nav-count" aria-label={`第 ${selectedIndex + 1} 份，共 ${visible.length} 份`}>
                <strong>{selectedIndex + 1}</strong><span>/</span>{visible.length}
              </span>
              <button type="button" aria-label="下一份提交" disabled={selectedIndex < 0 || selectedIndex >= visible.length - 1} onClick={() => selectRelative(1)}><Icon name="alt-arrow-right" size={15} /></button>
            </div>
          </div>
        </header>
        <div className="t-facts" role="group" aria-label="提交概况">
          <div className="t-fact">
            <span className="t-fact-label">提交时间</span>
            <span className="t-fact-icon t-fact-icon--time t-fact-clock" aria-hidden="true" style={{
              '--t-clock-minute': `${selectedClock.minute}deg`,
              '--t-clock-hour': `${selectedClock.hour}deg`,
            } as CSSProperties}>
              <Icon name="clock" size={18} />
            </span>
            <span className="t-fact-value">{dateText(reviewAt)}</span>
            <span className="t-fact-note">{clockText(reviewAt)}</span>
          </div>
          <div className="t-fact t-fact--version">
            <span className="t-fact-label">提交版本</span>
            <span className="t-fact-icon t-fact-icon--version" aria-hidden="true"><Icon name="layers" size={18} /></span>
            <span className="t-fact-value">
              {versionTotal > 1 && <button type="button" className="t-fact-step" aria-label="查看这位学生上一次提交"
                disabled={reviewVersion <= 1} onClick={() => pickVersion(reviewVersion - 1)}><Icon name="alt-arrow-left" size={13} /></button>}
              <span>第 {reviewVersion} 次提交</span>
              {versionTotal > 1 && <button type="button" className="t-fact-step" aria-label="查看这位学生下一次提交"
                disabled={reviewVersion >= versionTotal} onClick={() => pickVersion(reviewVersion + 1)}><Icon name="alt-arrow-right" size={13} /></button>}
            </span>
            <span className="t-fact-note">共 {versionTotal} 次{reviewEntry?.late ? ' · 逾期提交' : ''}</span>
          </div>
          {progress && progress.total > 0 && <div className="t-fact t-fact--progress">
            <span className="t-fact-label">目标进度</span>
            <span className="t-fact-icon t-fact-icon--progress" aria-hidden="true"><Icon name="target" size={18} /></span>
            <span className="t-fact-value">{progress.done}<span className="t-fact-sub"> / {progress.total}</span></span>
            <span className="t-fact-bar">
              <span className={'t-fact-track' + (segmentedProgress ? ' is-segmented' : '')} role="progressbar" aria-label="目标进度" aria-valuemin={0}
                aria-valuemax={progress.total} aria-valuenow={progress.done}>
                {segmentedProgress
                  ? Array.from({ length: progress.total }, (_, index) => (
                    <span key={index} className={'t-fact-seg' + (index < progress.done ? ' is-on' : '')} aria-hidden="true" />
                  ))
                  : <span className="t-fact-fill" style={{
                    width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%`,
                  }} />}
              </span>
            </span>
          </div>}
          <button type="button" className="t-fact t-fact-action" disabled={!reviewAttachments.length}
            aria-label={`查看提交附件，共 ${reviewAttachments.length} 个${reviewAttachments.length ? `：${artifactKindText(reviewAttachments)}` : ''}`}
            onClick={() => {
              const section = document.getElementById('t-submission-files-section')
              if (!section) return
              const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false
              section.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
              section.focus({ preventScroll: true })
            }}>
            <span className="t-fact-label">附件</span>
            <span className="t-fact-icon t-fact-icon--files" aria-hidden="true"><Icon name={reviewAttachments.length > 1 ? 'file-multi' : 'submission-paperclip'} size={18} /></span>
            <span className="t-fact-value">{reviewAttachments.length}<span className="t-fact-sub"> 个</span>
              {reviewAttachments.length > 0 && <span className="t-fact-jump" aria-hidden="true"><Icon name="alt-arrow-down" size={13} /></span>}
            </span>
            <span className="t-fact-note t-fact-types">
              {selectedKinds.length ? <>
                {selectedKinds.slice(0, 2).map(kind => <span className="t-fact-type" key={kind}>
                  <Icon name={artifactIconName(kind)} size={12} />
                  <span>{kind}</span>
                </span>)}
                {selectedKinds.length > 2 && <span className="t-fact-type t-fact-type--more">+{selectedKinds.length - 2}</span>}
              </> : '本次没有附件'}
            </span>
          </button>
        </div>
      </div>
      <div className="t-submission-content">
        {noteTimeline.some(item => item.note.trim()) && <StudentNote key={selected.submissionId} studentName={selected.studentName} note={reviewNote}
          timeline={noteTimeline} currentVersion={reviewVersion} quoted={noteQuoted} feedbackLocked={sendLocked || historical || !onChange}
          onQuote={quoteNoteIntoFeedback} />}
        <section className="t-detail-section" id="t-submission-files-section" aria-labelledby="t-submission-files" tabIndex={-1}>
          <h3 id="t-submission-files"><Icon name="submission-paperclip" size={16} />提交附件<span>{reviewAttachments.length}</span></h3>
          {reviewAttachments.length ? <ul className={'t-artifacts' + (reviewAttachments.length > 1 ? ' is-paired' : '')}>
            {reviewAttachments.map(artifact => <li key={JSON.stringify([artifact.source, artifact.evidenceId, artifact.objectId ?? artifact.name])}>
              <button type="button" className="t-artifact-open" disabled={attachmentBusy !== null}
                aria-busy={attachmentBusy === artifact.objectId || undefined}
                aria-label={`打开附件 ${artifact.name}`}
                onClick={event => {
                  attachmentTrigger.current = event.currentTarget
                  void openAttachment(artifact, reviewAttachments)
                }}>
                <span className="t-artifact-icon"><Icon name={artifactIcon(artifact)} size={18} /></span>
                <span className="t-artifact-copy"><strong>{artifact.name}</strong><small>{artifact.kind}{artifact.size ? ' · ' + artifact.size : ''}</small></span>
                <span className="t-artifact-action">查看</span>
              </button>
            </li>)}
          </ul> : <p className="t-detail-empty-copy">本次提交没有附件。</p>}
        </section>
      </div>
      {(onChange || reviewEntry?.review) && <section className={'t-feedback' + (sendLocked ? ' is-locked' : '')} aria-labelledby="t-feedback-title">
        <div className="t-feedback-head">
          <div className="t-feedback-title">
            <Icon name="feedback-message" size={16} />
            <h3 id="t-feedback-title">教师反馈</h3>
            {draftChanged && !sendLocked && <span className="t-feedback-status">未发送</span>}
          </div>
          {saved?.id === selected.submissionId && <span role="status" className="t-saved">
            <Icon name="check-circle" size={13} />{saved.message}
          </span>}
        </div>
        <div className={'t-feedback-sheet' + (sendLocked ? ' is-locked' : '')}>
          <textarea ref={feedbackRef} aria-label="教师反馈" value={feedback} rows={2} maxLength={8000} readOnly={sendLocked || historical || !onChange}
            placeholder={historical ? '这次提交没有教师反馈。' : '写清做得好的地方，以及下一步怎么改。'}
            aria-keyshortcuts="Meta+Enter Control+Enter"
            onChange={event => {
              const value = event.target.value
              rememberRevision()
              setDrafts(current => ({ ...current, [selected.submissionId]: value }))
              setSaved(null)
            }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || !(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return
              event.preventDefault()
              void save()
            }} />
          {!historical && onChange && <div className="t-feedback-footer">
            <div className="t-feedback-actions">
              <div className={'t-revision-control' + (revisionChecked ? ' is-checked' : '')}>
                <label className="t-revision-check">
                  <input type="checkbox" checked={revisionChecked} disabled={sendLocked} onChange={event => {
                    rememberRevision()
                    setRevisionChecks(current => ({ ...current, [selected.submissionId]: event.target.checked }))
                    setSaved(null)
                  }} />
                  <span className="t-revision-check-box" aria-hidden="true">{revisionChecked && <Icon name="check" size={12} />}</span>
                  <span>请学生修订</span>
                </label>
                <span className="t-tip" tabIndex={0} aria-label={revisionHelp} data-tip={revisionHelp}>
                  <Icon name="info-circle" size={16} />
                </span>
              </div>
              {!primaryDisabled && !sendLocked && <span className="t-send-keys" aria-hidden="true">
                <kbd>{IS_MAC ? '⌘' : 'Ctrl'}</kbd><kbd>↵</kbd>
              </span>}
              <Button type="button" variant="primary" className="t-send-btn"
                disabled={primaryDisabled || sendLocked} aria-busy={sendLocked || undefined}
                aria-keyshortcuts="Meta+Enter Control+Enter"
                onClick={() => void save()}>
                {finishReview || primaryLabel === '完成复核'
                  ? <Icon name="check" size={14} />
                  : <AnimatedSendIcon key={selected.submissionId} playKey={sendMotion} />}
                <span>{sendLocked ? '正在发送…' : primaryLabel}</span>
              </Button>
            </div>
          </div>}
        </div>
      </section>}
      <FilePreviewDialog file={filePreview} relativeAssets={filePreviewAssets} returnFocus={attachmentTrigger.current} open={!!filePreview}
        onOpenChange={next => { if (!next) { setFilePreview(null); setFilePreviewAssets([]) } }} />
    </section> : <section ref={detailRef} className="t-review-detail t-review-detail--empty" aria-label="提交详情">
      {inboxCleared
        ? <EmptyState art="review" artWidth={140} title="这一轮批完了"
          description="学生有新提交时会自动出现在这里。"
          actions={<Button type="button" variant="outline" onClick={() => changeView('all', '')}>查看全部提交</Button>} />
        : <EmptyState icon={<Icon name="folder-search" size={24} />} title="没有符合条件的提交"
          description="当前筛选下没有提交；清除筛选可以看这轮的全部提交。"
          actions={<Button type="button" variant="outline" onClick={() => changeView('all', '')}>清除筛选</Button>} />}
    </section>}
  </div>
}

function courseName(courses: TeacherCourse[], id: string) {
  return courses.find(course => course.courseId === id)?.name ?? '课程'
}
function taskTitleOf(courses: TeacherCourse[], id: string) {
  for (const course of courses) {
    const task = course.tasks.find(item => item.taskId === id)
    if (task) return task.title
  }
  return '任务'
}

async function revokeSchoolConnection(key: string, namespace: string) {
  const connectionId = key.startsWith('school:') ? key.slice(7) : ''
  if (!connectionId) throw new Error('当前设备没有可退出登录的学校账号。')
  const response = await fetch('/api/learning/connections/revoke', { method: 'POST', credentials: 'same-origin', redirect: 'error',
    headers: { 'content-type': 'application/json', 'x-xj-space': key, 'x-xj-namespace': namespace },
    body: JSON.stringify({ connectionId }) })
  if (!response.ok) {
    const value = await response.json().catch(() => ({})) as { error?: string }
    throw new Error(value.error === 'forbidden' ? '当前账号已失效，请重新登录学校。' : '操作尚未完成，请稍后重试。')
  }
}

function TeacherSettingsPage({ context, account, tab, onTab, onClose, identity, spaceKey, selection, cache, onReplayGuide, channelsSettings }: {
  context: TeacherContext; account: { key: string; accountName: string; schoolName?: string }
  tab: ProductSettingsTab; onTab: (tab: ProductSettingsTab) => void; onClose: () => void
  identity?: SpaceIdentity; spaceKey: string; selection: ReturnType<typeof useModelSelection>; cache: LearningReadCache
  onReplayGuide: () => void
  channelsSettings?: ReactNode
}) {
  const settingsIdentity = identity
  const settingsKey = spaceKey
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const school = (account.schoolName ?? account.accountName).replace(/学习空间/g, '教学空间')

  useEffect(() => {
    if (!settingsIdentity) return
    let cancelled = false
    // The account surface opens first; warm both personal tabs while it is being read.
    void import('../product/personal-settings-prefetch').then(({ prefetchPersonalSettings }) => {
      if (cancelled) return
      return prefetchPersonalSettings({ identity: settingsIdentity, spaceKey: settingsKey,
        namespace: context.clientNamespace, cache, teacher: true })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [cache, context.clientNamespace, settingsIdentity, settingsKey])

  const revoke = async () => {
    setBusy(true); setError('')
    try {
      await revokeSchoolConnection(account.key, context.clientNamespace)
      clearTeacherCache()
      try { sessionStorage.removeItem('xj.works-context.v1') } catch { /* Optional reopening hint only. */ }
      location.replace('/')
    } catch (reason) { setError(reason instanceof Error ? reason.message : '操作尚未完成，请稍后重试。'); setBusy(false) }
  }

  const closeDialog = () => { if (!busy) { setLogoutOpen(false); setError('') } }

  return <>
    <ProductSettings accountName={account.accountName} schoolName={school} readOnly={context.readOnly}
      spaceLabel="教学空间" accountState={{ status: 'ready' }} hiddenTabs={['portrait']} initialTab={tab} onTabChange={onTab} onReplayGuide={onReplayGuide}
      channelsSettings={channelsSettings}
      schoolControls={<TeacherSchoolConnection school={school} busy={busy}
        onLogout={() => { setError(''); setLogoutOpen(true) }} />}
      modelSettings={settingsIdentity ? <SettingsFailureBoundary key={context.clientNamespace + settingsKey + settingsIdentity.principalId} onBack={onClose}><Suspense
        fallback={<DelayedSkeleton label="正在读取个人设置"><SettingsSkeleton variant={tab === 'models' ? 'models' : 'skills'} /></DelayedSkeleton>}><PersonalModelSettings identity={settingsIdentity}
        spaceKey={settingsKey} namespace={context.clientNamespace} selection={selection} readOnly={context.readOnly} cache={cache} teacher />
      </Suspense></SettingsFailureBoundary> : null} />
    <ConfirmationDialog open={logoutOpen} title="退出登录？"
      description={<>退出后，将无法在此访问<strong>「{school}」</strong>的教学内容。本机数据会保留，重新登录原账号后可继续教学。</>}
      confirmLabel="确认退出登录" busy={busy} error={error}
      onClose={closeDialog} onConfirm={() => void revoke()} />
  </>
}

function TeacherSchoolConnection({ school, busy, onLogout }: {
  school: string; busy: boolean; onLogout: () => void
}) {
  return <section className="product-school" tabIndex={-1} aria-busy={busy || undefined}>
    <h2>学校登录</h2>
    <div className="product-school-list"><SchoolConnectionRow name={school} busy={busy}
      onLogout={() => onLogout()} /></div>
  </section>
}
