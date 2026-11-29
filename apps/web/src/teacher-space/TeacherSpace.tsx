import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { CourseTiles, HomeSectionHeading, HomeStatus } from '@xunjie/ui/home'
import { Button, ConfirmationDialog, SelectField, type SelectChoice } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { Field } from '@xunjie/ui/settings'
import { ProductShell } from '../components/ProductShell'
import { Icon } from '../icons'
import { SettingsSkeleton } from '../components/settings/SettingsSkeleton'
import { AnimatedSendIcon, SEND_MOTION_DURATION } from './AnimatedSendIcon'
import { ProductSettings, type ProductSettingsTab } from '../product/ProductSettings'
import { SchoolConnectionRow } from '../product/SchoolConnectionRows'
import { SettingsFailureBoundary } from '../product/SettingsFailureBoundary'
import type { TeacherAgentSeed } from '../product/ProductAgent'
import type { ConversationScrollPosition } from '../product/conversation-scroll'
import type { SessionSubject } from '../product/agent-sessions'
import { TeacherCourseAgent } from './TeacherCourseAgent'
import { StudentNote, studentNoteQuote } from './StudentNote'
import { readTeacherEntryRoute, TeacherContentSkeleton, TeacherEntrySkeleton } from './TeacherEntrySkeleton'
import { startTeacherContext } from './teacher-startup'
import { useModelSelection, type ModelSelectionController } from '../product/ModelSelection'
import { LearningReadCache } from '../product/learning-read-cache'
import './teacher-space.css'
import {
  latestTaskOf, loadCourseMaterials, loadTeacherCatalog, readCourseMaterial, submissionLabel, teacherCohort,
  type CourseMaterialEntry, type SubmissionState, type TeacherCatalog, type TeacherCourse, type TeacherDraft, type TeacherRelease, type TeacherSubmission, type TeacherTask,
} from './data'
import { clearTeacherCache, readTeacherCache, writeTeacherCache, type TeacherContext } from './teacher-cache'
import { orderSubmissions, submissionGroups, waitingText as submissionWaitingText, type ReviewView } from './review-order'

const loadPersonalModelSettings = () => import('../product/PersonalModelSettings')
const preloadPersonalModelSettings = () => { void loadPersonalModelSettings().catch(() => {}) }
const PersonalModelSettings = lazy(() => loadPersonalModelSettings().then(module => ({ default: module.PersonalModelSettings })))

type TeacherView = 'overview' | 'workbench'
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

const artifactIconName = (kind: string) =>
  kind === 'CSV' ? 'file-spreadsheet' : kind === '图片' ? 'file-image' : kind === 'Logisim 电路' ? 'file-code' : 'file-text'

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
  const groups = new Map<string, { courseId: string; taskId: string; people: Map<string, string>; submissions: TeacherSubmission[] }>()
  for (const submission of submissions) {
    if (submission.state !== 'pending' && submission.state !== 'revised') continue
    const key = `${submission.courseId}:${submission.taskId}`
    let group = groups.get(key)
    if (!group) {
      group = { courseId: submission.courseId, taskId: submission.taskId, people: new Map(), submissions: [] }
      groups.set(key, group)
    }
    group.submissions.push(submission)
    const prior = group.people.get(submission.studentName)
    if (!prior || submission.submittedAt > prior) group.people.set(submission.studentName, submission.submittedAt)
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
      people: [...group.people.entries()].map(([name, submittedAt]) => ({ name, time: timeText(submittedAt), submittedAt })),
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
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<ProductSettingsTab>('account')
  const [unbindOpen, setUnbindOpen] = useState(false)
  const [unbindBusy, setUnbindBusy] = useState(false)
  const [unbindError, setUnbindError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    startTeacherContext().then(value => {
      if (cancelled) return
      const changed = initialCache && (value.clientNamespace !== initialCache.context.clientNamespace
        || value.account?.key !== initialCache.context.account?.key)
      if (changed) { setCatalog(null); clearTeacherCache() }
      if (!value.account) { setCatalog(null); clearTeacherCache() }
      setError(''); setContext(value)
    }).catch(reason => {
      if (cancelled) return
      // A failed context check invalidates the painted cache; it must not keep
      // showing a previous account's workspace behind an error.
      clearTeacherCache(); setContext(null); setCatalog(null)
      setError(reason instanceof Error ? reason.message : '教学空间暂时无法连接。')
    })
    return () => { cancelled = true }
  }, [attempt, initialCache])

  useEffect(() => {
    if (!context?.account?.key) return
    let cancelled = false
    loadTeacherCatalog(context.clientNamespace, context.account.key)
      .then(value => {
        if (cancelled) return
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
  useEffect(() => {
    if (catalog && !catalog.available) location.replace('/')
  }, [catalog])

  const cohort = useMemo(() => teacherCohort(catalog?.courses ?? []), [catalog])
  const schoolIdentity = context?.identities?.find(item => item.key === context.account?.key && item.identity.kind === 'school')
  const agentSubject = useMemo<SessionSubject | undefined>(() => schoolIdentity && context
    ? { identity: schoolIdentity.identity, spaceKey: schoolIdentity.key, namespace: context.clientNamespace }
    : undefined, [schoolIdentity, context?.clientNamespace])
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

  const retry = () => { clearTeacherCache(); setError(''); setContext(null); setCatalog(null); setAttempt(value => value + 1) }
  const entryRoute = { view, courseId }
  const errorContent = <div className="content teacher-page">
    <div role="alert" className="t-inline-error"><p>{error}</p><button type="button" className="outline" onClick={retry}>重试</button></div>
  </div>
  const content = !context
    ? (error ? errorContent : <TeacherEntrySkeleton route={entryRoute} />)
    : !context.account
      ? <TeacherEntrySkeleton label="正在返回学生端" route={entryRoute} />
      : !catalog
        ? (error ? errorContent : <div role="status" aria-label="正在打开教学空间"><TeacherContentSkeleton route={entryRoute} /></div>)
        : !catalog.available
          ? <TeacherEntrySkeleton label="正在返回学生端" route={entryRoute} />
          : <TeacherWorkspace catalog={catalog} cohort={cohort} view={view} courseId={courseId} courseTab={courseTab} courseTaskId={courseTaskId}
            agentSubject={agentSubject} readOnly={context.readOnly} selection={selection} onOpenModelSettings={() => { preloadPersonalModelSettings(); setSettingsTab('models'); setSettingsOpen(true) }}
            onView={next => { setView(next); if (next === 'overview') setCourseId(null); setCourseTaskId(null) }}
            onCourse={(id, tab = 'agent', taskId = null) => { setCourseId(id); setCourseTab(tab); setCourseTaskId(taskId); setView('workbench') }}
            onBackToCourses={() => { setCourseId(null); setCourseTaskId(null) }} />
  // 身份一到就挂正式外壳；目录还在路上时只替换内容区，避免整个品牌行和侧栏再挂载一次。
  const showShell = Boolean(context?.account) && catalog?.available !== false

  useEffect(() => {
    if (!showShell) return
    // 设置首开不依赖用户点中某个标签后才加载重模块；空闲时先预热，点击时直接给内容。
    const timer = window.setTimeout(preloadPersonalModelSettings, 700)
    return () => window.clearTimeout(timer)
  }, [showShell])

  return <>
    {showShell ? <ProductShell immersive={false} brandRole="教师" accountName={context!.account!.accountName}
      accountSubtitle="教师 · 教学空间"
      active={settingsOpen ? 'settings' : undefined}
      onHome={() => { setSettingsOpen(false); setView('overview'); setCourseId(null); setCourseTaskId(null) }}
      onAgent={() => {}}
      onSettings={() => { preloadPersonalModelSettings(); setSettingsOpen(true) }}
      onProfile={() => { preloadPersonalModelSettings(); setSettingsTab('account'); setSettingsOpen(true) }}
      onUnbindSchool={() => { setUnbindError(''); setUnbindOpen(true) }}
      navItems={[{ id: 'overview', label: '教学概览', icon: 'home-2', activeIcon: 'home-2' },
        { id: 'workbench', label: '工作台', icon: 'workbench', activeIcon: 'workbench' }]}
      onNavItem={id => { setSettingsOpen(false); setView(id as TeacherView); setCourseId(null); setCourseTaskId(null) }}
      activeNavItem={settingsOpen ? undefined : view}>
      {settingsOpen ? <TeacherSettingsPage context={context!} account={context!.account!} tab={settingsTab}
        onTab={setSettingsTab} onClose={() => setSettingsOpen(false)} identity={agentSubject?.identity} spaceKey={agentSubject?.spaceKey ?? ''}
        selection={selection} cache={settingsCache} /> : content}
    </ProductShell> : content}
    {showShell && <ConfirmationDialog open={unbindOpen} title="断开学校连接？"
      description={<>断开后，将无法在此访问<strong>「{shellSchool}」</strong>的教学内容。本机数据会保留，重新绑定原账号后可继续教学。</>}
      confirmLabel="确认断开" busy={unbindBusy} error={unbindError}
      onClose={() => { if (!unbindBusy) { setUnbindOpen(false); setUnbindError('') } }}
      onConfirm={() => void unbindSchool()} />}
  </>
}

function TeacherWorkspace({ catalog, cohort, view, courseId, courseTab, courseTaskId, agentSubject, readOnly, selection, onOpenModelSettings, onView, onCourse, onBackToCourses }: {
  agentSubject?: SessionSubject; readOnly?: boolean
  catalog: TeacherCatalog; cohort: ReturnType<typeof teacherCohort>; selection: ModelSelectionController; onOpenModelSettings: () => void
  view: TeacherView; courseId: string | null; courseTab: TeacherTab; courseTaskId: string | null
  onView: (view: TeacherView) => void; onCourse: (id: string, tab?: TeacherTab, taskId?: string | null) => void; onBackToCourses: () => void
}) {
  const course = catalog.courses.find(item => item.courseId === courseId)
  if (course) return <CourseWorkspace key={course.courseId + ':' + (courseTaskId ?? '')} course={course} courses={catalog.courses} cohort={cohort}
    agentSubject={agentSubject} readOnly={readOnly} selection={selection} onOpenModelSettings={onOpenModelSettings} initialTab={courseTab} initialTaskId={courseTaskId} onBack={onBackToCourses} onSwitch={(id, tab) => onCourse(id, tab, null)} />
  return view === 'overview'
    ? <Overview courses={catalog.courses} cohort={cohort} onCourse={onCourse} onWorkbench={() => onView('workbench')} />
    : <Workbench courses={catalog.courses} cohort={cohort} onCourse={onCourse} />
}

function Overview({ courses, cohort, onCourse, onWorkbench }: {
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
    const assigned = cohort.students.length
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
      {inboxRows.length === 0 ? <p className="t-inbox-empty">当前没有待处理的提交、待发布草稿或需要跟进的学生。</p>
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

    <p className="t-data-note">课程与任务来自学校发布的真实目录；学生、提交、草稿为界面预览用的示例数据，接入审阅接口后替换。</p>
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
  const groups = [0, 1, 2].map(week => {
    const start = Date.UTC(2026, 10, 2 + week * 7)
    const end = start + 7 * 86400000
    const owns = submissions.filter(item => {
      const time = new Date(item.submittedAt).getTime()
      return time >= start && time < end
    })
    return { total: owns.length, covered: owns.filter(item => item.state !== 'pending').length }
  })
  const max = Math.max(1, ...groups.map(group => group.total))
  const description = groups.map((group, index) => `${['11-02', '11-09', '11-16'][index]} 提交 ${group.total}、已反馈 ${group.covered}`).join('；')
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
        <small>{['11-02', '11-09', '11-16'][index]}</small>
      </div>
    })}
  </div>
}

function Workbench({ courses, cohort, onCourse }: { courses: TeacherCourse[]; cohort: ReturnType<typeof teacherCohort>; onCourse: (id: string) => void }) {
  const indexOf = (id: string) => Math.max(0, courses.findIndex(course => course.courseId === id))
  return <div className="content teacher-page">
    <section className="t-section t-section-flush">
      <HomeSectionHeading title="我的课程" count={`${courses.length} 门`} />
      {courses.length === 0 ? <HomeStatus kind="empty" message="学校还没有可管理的课程。" />
        : <CourseTiles courses={courses.map(course => course.courseId)} toneOf={id => indexOf(id)}
          titleOf={id => courses[indexOf(id)]!.name}
          summaryOf={id => `${cohort.submissions.filter(item => item.courseId === id && item.state === 'pending').length} 份待审阅 · ${courses[indexOf(id)]!.tasks.length} 个任务 · ${cohort.students.length} 名学生`}
          actionOf={() => '进入课程'} onOpen={id => onCourse(id)} />}
    </section>
  </div>
}

function CourseWorkspace({ course, courses, cohort, agentSubject, readOnly, selection, onOpenModelSettings, initialTab, initialTaskId, onBack, onSwitch }: {
  agentSubject?: SessionSubject; readOnly?: boolean
  course: TeacherCourse; courses: TeacherCourse[]; cohort: ReturnType<typeof teacherCohort>; selection: ModelSelectionController; onOpenModelSettings: () => void
  initialTab: TeacherTab; initialTaskId?: string | null
  onBack: () => void
  onSwitch: (id: string, tab: TeacherTab) => void
}) {
  const [tab, setTab] = useState<TeacherTab>(initialTab)
  const [agentSeed, setAgentSeed] = useState<TeacherAgentSeed | null>(null)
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
  const pagesRef = useRef<HTMLDivElement>(null)
  const [glider, setGlider] = useState<{ left: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const pages = pagesRef.current
    if (!pages) return
    const measure = () => {
      const active = pages.querySelector<HTMLElement>('[data-tab-active]')
      if (active) setGlider({ left: Math.round(active.offsetLeft), width: Math.round(active.offsetWidth) })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(pages)
    return () => observer.disconnect()
  }, [tab, course.courseId])
  const [taskScope, setTaskScope] = useState<string | null>(initialTaskId ?? null)
  const [designOpenId, setDesignOpenId] = useState<string | null>(initialTab === 'design' ? initialTaskId ?? null : null)
  const [submissions, setSubmissions] = useState<TeacherSubmission[]>(() => cohort.submissions.filter(item => item.courseId === course.courseId))
  const [projects, setProjects] = useState<TeacherDraft[]>(() => cohort.drafts.filter(item => item.courseId === course.courseId))
  const scopedTask = taskScope ? course.tasks.find(item => item.taskId === taskScope) : undefined
  const scopedCount = scopedTask ? submissions.filter(item => item.taskId === scopedTask.taskId).length : 0
  const tabIds: Record<TeacherTab, string> = { agent: 't-tab-agent', review: 't-tab-review', design: 't-tab-design', library: 't-tab-library' }
  const tabOrder: TeacherTab[] = ['agent', 'review', 'design', 'library']
  const onTabKey = (current: TeacherTab) => (event: { key: string; preventDefault: () => void }) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const next = tabOrder[(tabOrder.indexOf(current) + (event.key === 'ArrowRight' ? 1 : tabOrder.length - 1)) % tabOrder.length]
    setTab(next)
    requestAnimationFrame(() => document.getElementById(tabIds[next])?.focus())
  }
  return <div className={'content teacher-page' + (tab === 'agent' ? ' teacher-page--agent' : '') + (tab === 'review' ? ' content--review-workspace' : '') + (tab === 'design' || tab === 'library' ? ' content--list-workspace' : '')}>
    <header className="t-tabbar">
      <button type="button" className="t-tabbar-back" aria-label="返回课程列表" onClick={onBack}>
        <Icon name="alt-arrow-left" size={16} />
      </button>
      <div className="t-tabbar-pages" role="tablist" aria-label="课程工作区" ref={pagesRef}>
      {glider && (
        <span className="t-btab-glider" aria-hidden="true" style={{ width: glider.width, transform: `translateX(${glider.left}px)` }}>
          <span className="t-btab-glider-edge" />
          <svg className="t-btab-glider-arc is-left" viewBox="0 0 13 14" width="13" height="14" aria-hidden="true">
            <path className="arc-fill" d="M 0 13 A 12 12 0 0 0 12 1 L 13 1 L 13 13 L 0 13 Z" />
            <path className="arc-fill" d="M 1 13 L 13 13 L 13 14 L 1 14 Z" />
            <path className="arc-line" d="M 12 1 A 12 12 0 0 1 0 13" />
          </svg>
          <svg className="t-btab-glider-arc is-right" viewBox="0 0 13 14" width="13" height="14" aria-hidden="true">
            <path className="arc-fill" d="M 13 13 A 12 12 0 0 1 1 1 L 0 1 L 0 13 L 13 13 Z" />
            <path className="arc-fill" d="M 0 13 L 12 13 L 12 14 L 0 14 Z" />
            <path className="arc-line" d="M 1 1 A 12 12 0 0 0 13 13" />
          </svg>
        </span>
      )}
      <div className="t-tabbar-course" ref={menuWrap} role="presentation" data-tab-active={tab === 'agent' ? '' : undefined}>
        <button type="button" role="tab" id="t-tab-agent" aria-selected={tab === 'agent'} aria-controls="t-panel-agent"
          aria-label={`${course.name} · 教师 Agent`}
          tabIndex={tab === 'agent' ? 0 : -1} className={'t-btab t-btab-course' + (tab === 'agent' ? ' on' : '')}
          onClick={() => { setCourseMenu(false); setTab('agent') }} onKeyDown={onTabKey('agent')}>
          <span className="t-tab-icon t-tab-icon-course" aria-hidden="true"><Icon name="course-agent" variant="linear" tone="neutral" size={16} /></span>
          <span className="t-btab-course-name">{course.name}</span>
        </button>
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
      </div>
      <button type="button" role="tab" id="t-tab-review" aria-selected={tab === 'review'} aria-controls="t-panel-review"
        tabIndex={tab === 'review' ? 0 : -1} className={'t-btab t-btab-review' + (tab === 'review' ? ' on' : '')}
        data-tab-active={tab === 'review' ? '' : undefined} onClick={() => setTab('review')} onKeyDown={onTabKey('review')}>
        <span className="t-tab-icon t-tab-icon-review" aria-hidden="true"><Icon name="student-review" variant="linear" tone="neutral" size={16} /></span>
        <span className="t-btab-label">作业审阅</span>
      </button>
      <button type="button" role="tab" id="t-tab-design" aria-selected={tab === 'design'} aria-controls="t-panel-design"
        tabIndex={tab === 'design' ? 0 : -1} className={'t-btab t-btab-design' + (tab === 'design' ? ' on' : '')}
        data-tab-active={tab === 'design' ? '' : undefined} onClick={() => setTab('design')} onKeyDown={onTabKey('design')}>
        <span className="t-tab-icon t-tab-icon-design" aria-hidden="true"><Icon name="task-design" variant="linear" tone="neutral" size={16} /></span>
        <span className="t-btab-label">任务设计</span>
      </button>
      <button type="button" role="tab" id="t-tab-library" aria-selected={tab === 'library'} aria-controls="t-panel-library"
        tabIndex={tab === 'library' ? 0 : -1} className={'t-btab t-btab-library' + (tab === 'library' ? ' on' : '')}
        data-tab-active={tab === 'library' ? '' : undefined} onClick={() => setTab('library')} onKeyDown={onTabKey('library')}>
        <span className="t-tab-icon t-tab-icon-library" aria-hidden="true"><Icon name="library" variant="linear" tone="neutral" size={16} /></span>
        <span className="t-btab-label">资料库</span>
      </button>
      </div>
    </header>
    {scopedTask && tab === 'review' && <div className="t-task-focus">
      <div className="t-task-focus-main">
        <span>当前任务</span>
        <strong>{scopedTask.title}</strong>
        <small>{scopedCount} 份提交</small>
      </div>
      <button type="button" className="t-task-focus-clear" onClick={() => setTaskScope(null)}>查看全部任务</button>
    </div>}
    {tab === 'agent' && <div id="t-panel-agent" role="tabpanel" aria-labelledby="t-tab-agent" className="t-agent-panel">
      {agentSubject ? <TeacherCourseAgent subject={agentSubject} courseId={course.courseId} selection={selection}
        readOnly={!!readOnly} onSettings={onOpenModelSettings} seed={agentSeed}
        onSeedApplied={() => setAgentSeed(null)} scrollMemory={agentScroll} />
        : <p role="alert" className="t-loading">无法确认当前学校账号，请重新连接学校。</p>}
    </div>}
    {tab === 'review' && <div id="t-panel-review" role="tabpanel" aria-labelledby="t-tab-review"><ReviewPane key={scopedTask?.taskId ?? 'all'} course={course} submissions={submissions} taskId={scopedTask?.taskId ?? null}
      onChange={next => setSubmissions(current => current.map(item => item.submissionId === next.submissionId ? next : item))} /></div>}
    {tab === 'design' && <div id="t-panel-design" role="tabpanel" aria-labelledby="t-tab-design"><DesignPane course={course} projects={projects} openId={designOpenId} onOpen={setDesignOpenId} onProjects={setProjects}
      onDiscuss={seed => { setAgentSeed(seed); setTab('agent') }} /></div>}
    {tab === 'library' && <div id="t-panel-library" role="tabpanel" aria-labelledby="t-tab-library">
      {agentSubject ? <LibraryPane course={course} namespace={agentSubject.namespace} spaceKey={agentSubject.spaceKey} />
        : <p role="alert" className="t-loading">无法确认当前学校账号，请重新连接学校。</p>}
    </div>}
  </div>
}

const MATERIAL_TYPE_LABELS: [RegExp, string][] = [
  [/pdf/, 'PDF'], [/markdown/, 'Markdown'], [/presentation|powerpoint/, '演示文稿'],
  [/spreadsheet|csv|excel/, '表格'], [/zip|compressed/, '压缩包'],
  [/^image\//, '图片'], [/^video\//, '视频'], [/^audio\//, '音频'], [/^text\//, '文本'],
]

function materialTypeText(mediaType: string) {
  const normalized = mediaType.toLowerCase()
  return MATERIAL_TYPE_LABELS.find(([pattern]) => pattern.test(normalized))?.[1] ?? (mediaType || '文件')
}

function materialSizeText(byteLength: number) {
  if (!byteLength) return '大小未知'
  if (byteLength < 1024) return `${byteLength} B`
  if (byteLength < 1024 * 1024) return `${(byteLength / 1024).toFixed(1)} KB`
  return `${(byteLength / 1024 / 1024).toFixed(1)} MB`
}

function materialFileName(title: string, mediaType: string) {
  if (/\.\w{1,8}$/.test(title)) return title
  const normalized = mediaType.toLowerCase()
  const extension = normalized.includes('pdf') ? '.pdf' : normalized.includes('markdown') ? '.md'
    : normalized.includes('presentation') ? '.pptx' : normalized.includes('spreadsheet') ? '.xlsx'
      : normalized.includes('zip') ? '.zip' : normalized.startsWith('image/') ? '.png'
        : normalized.startsWith('video/') ? '.mp4' : normalized.startsWith('audio/') ? '.mp3'
          : normalized.startsWith('text/') ? '.txt' : ''
  return title + extension
}

function materialIcon(mediaType: string) {
  const normalized = mediaType.toLowerCase()
  if (normalized.startsWith('image/')) return 'file-image' as const
  if (normalized.startsWith('video/')) return 'file-video-camera' as const
  if (/presentation|powerpoint/.test(normalized)) return 'file-presentation' as const
  return 'file-text' as const
}

/** 资料库里的本机行：与本机拖入的文件共存，刷新后仍只展示学校发布版本。 */
type LibraryMaterial = CourseMaterialEntry & { local?: boolean; file?: File }

const UPLOAD_GENERAL_LABEL = '课程通用材料'
const UPLOAD_GENERAL_VALUE = '__course_general__'
const UPLOAD_FILE_LIMIT = 50 * 1024 * 1024
const UPLOAD_FILE_LIMIT_TEXT = '50 MB'

function nextFrame(callback: () => void) {
  return typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame(callback) : window.setTimeout(callback, 0)
}

const FILE_MEDIA_TYPES: Record<string, string> = {
  md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', csv: 'text/csv', json: 'application/json',
  pdf: 'application/pdf', ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  zip: 'application/zip', mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', html: 'text/html',
}

function fileMediaType(file: File) {
  const extension = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : ''
  return file.type || FILE_MEDIA_TYPES[extension] || 'application/octet-stream'
}

/**
 * 资料库上传：沿用模型配置弹窗的壳与表单，只保留投放区和归属选择。
 * 第一项固定为课程通用材料（不指定任务），上传后落进课程通用组。
 */
function LibraryUploadPanel({ open, course, destination, onDestination, onFiles, onClose, notice }: {
  open: boolean; course: TeacherCourse; destination: string | null
  onDestination: (value: string | null) => void; onFiles: (files: File[]) => void; onClose: () => void; notice: string
}) {
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const zoneRef = useRef<HTMLButtonElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const destinationOptions: SelectChoice[] = [
    { value: UPLOAD_GENERAL_VALUE, label: UPLOAD_GENERAL_LABEL, icon: <Icon name="folder-with-files" size={16} /> },
    ...course.tasks.map((task, index) => ({
      value: task.taskId, label: task.title, icon: <Icon name="task-design" size={16} />,
      ...(index === 0 ? { dividerBefore: true } : {}),
    })),
  ]

  useEffect(() => {
    if (open) return
    setDragging(false)
    dragDepth.current = 0
  }, [open])

  const resetDrag = () => {
    dragDepth.current = 0
    setDragging(false)
  }

  return <Dialog.Root open={open} onOpenChange={next => { if (!next) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="overlay pc-overlay" />
      <Dialog.Content id="t-library-upload-panel" className="st-dialog t-upload-dialog" aria-describedby="t-upload-note"
        onOpenAutoFocus={event => { event.preventDefault(); zoneRef.current?.focus({ preventScroll: true }) }}
        onEscapeKeyDown={event => {
          // 归属下拉自己处理 Esc；Radix 只在最外层关闭弹窗。
          if (document.querySelector('.ui-select-popup:not([data-closed])')) event.preventDefault()
        }}
        onDragOver={event => { event.preventDefault() }}
        onDrop={event => { event.preventDefault() }}>
        <div className="st-dialog-head">
          <Dialog.Title className="st-dialog-title">上传资料</Dialog.Title>
          <Dialog.Close asChild>
            <button type="button" className="pc-x" aria-label="关闭上传面板"><Icon name="close" size={18} /></button>
          </Dialog.Close>
        </div>
        <div className="st-dialog-body t-upload-dialog-body">
          <button ref={zoneRef} type="button" className={'t-upload-zone' + (dragging ? ' is-dragging' : '')}
            aria-label="选择要上传的文件" aria-describedby="t-upload-zone-hint"
            onClick={() => fileRef.current?.click()}
            onDragEnter={event => {
              if (!event.dataTransfer.types.includes('Files')) return
              event.preventDefault(); dragDepth.current += 1; setDragging(true)
            }}
            onDragOver={event => {
              if (!event.dataTransfer.types.includes('Files')) return
              event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; if (!dragging) setDragging(true)
            }}
            onDragLeave={event => {
              event.preventDefault()
              dragDepth.current = Math.max(0, dragDepth.current - 1)
              if (!dragDepth.current) setDragging(false)
            }}
            onDrop={event => {
              event.preventDefault()
              event.stopPropagation()
              resetDrag()
              const files = Array.from(event.dataTransfer.files)
              if (files.length) onFiles(files)
            }}>
            <span className="t-upload-zone-icon" aria-hidden="true"><Icon name="upload-minimalistic" size={24} /></span>
            <span className="t-upload-zone-title">{dragging ? '松开即可加入资料库' : '拖入文件，或点击选择'}</span>
            <span className="t-upload-zone-hint" id="t-upload-zone-hint">单个文件不超过 {UPLOAD_FILE_LIMIT_TEXT}</span>
          </button>
          <input ref={fileRef} className="t-upload-input" type="file" multiple tabIndex={-1} hidden aria-hidden="true"
            onChange={event => {
              const files = Array.from(event.currentTarget.files ?? [])
              event.currentTarget.value = ''
              if (files.length) {
                onFiles(files)
                zoneRef.current?.focus({ preventScroll: true })
              }
            }} />
          <Field label="归属任务">
            <SelectField label="归属任务" value={destination ?? UPLOAD_GENERAL_VALUE} options={destinationOptions}
              onChange={value => onDestination(value === UPLOAD_GENERAL_VALUE ? null : value)} />
          </Field>
          <p className="t-upload-status" role="status" aria-live="polite">
            {notice && <><Icon name="check-circle" size={14} /><span>{notice}</span></>}
          </p>
        </div>
        <div className="st-dialog-foot t-upload-dialog-foot">
          <p className="t-upload-note" id="t-upload-note"><Icon name="info-circle" size={13} /><span>上传仅加入本机预览，不会同步到学校。</span></p>
          <Dialog.Close asChild><button type="button" className="primary">完成</button></Dialog.Close>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

/** 课程资料库：学校发布版本的只读资料，叠加本机预览中拖入的文件。 */
function LibraryPane({ course, namespace, spaceKey }: { course: TeacherCourse; namespace: string; spaceKey: string }) {
  const [entries, setEntries] = useState<CourseMaterialEntry[] | null>(null)
  const [localEntries, setLocalEntries] = useState<LibraryMaterial[]>([])
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [taskFilter, setTaskFilter] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [recentTasks, setRecentTasks] = useState<string[]>(() => readRecentTasks(course))
  const [uploadOpen, setUploadOpen] = useState(false)
  const [destination, setDestination] = useState<string | null>(null)
  const [uploadNotice, setUploadNotice] = useState('')
  const uploadTrigger = useRef<HTMLButtonElement | null>(null)
  const toolbarUpload = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let cancelled = false
    let inFlight = false
    const pull = async (initial: boolean) => {
      if (inFlight) return
      inFlight = true
      if (initial) { setEntries(null); setError('') }
      try {
        const value = await loadCourseMaterials(namespace, spaceKey, course)
        if (!cancelled) { setEntries(value); setError('') }
      } catch (reason) {
        if (!cancelled && initial) setError(reason instanceof Error ? reason.message : '课程资料暂时无法读取。')
      } finally { inFlight = false }
    }
    void pull(true)
    // 资料随发布版本变化，页面不在时不必轮询；回到前台或窗口重新聚焦时立即对齐。
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void pull(false) }, 60_000)
    const onForeground = () => { if (document.visibilityState === 'visible') void pull(false) }
    window.addEventListener('focus', onForeground)
    document.addEventListener('visibilitychange', onForeground)
    return () => {
      cancelled = true; window.clearInterval(timer)
      window.removeEventListener('focus', onForeground)
      document.removeEventListener('visibilitychange', onForeground)
    }
  }, [course, namespace, spaceKey, attempt])
  useEffect(() => {
    if (!uploadOpen) return
    // 弹窗打开时拦住页面级投放，避免文件被浏览器当作导航目标。
    const pageDrop = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    document.addEventListener('dragover', pageDrop)
    document.addEventListener('drop', pageDrop)
    return () => {
      document.removeEventListener('dragover', pageDrop)
      document.removeEventListener('drop', pageDrop)
    }
  }, [uploadOpen])
  const allEntries = useMemo<LibraryMaterial[]>(() => [...localEntries, ...(entries ?? [])], [localEntries, entries])
  const groups = useMemo(() => {
    const grouped = new Map<string, { taskId: string; taskTitle: string; publishedAt: string; items: LibraryMaterial[] }>()
    for (const entry of allEntries) {
      const group = grouped.get(entry.taskId) ?? { taskId: entry.taskId, taskTitle: entry.taskTitle, publishedAt: entry.publishedAt, items: [] }
      group.items.push(entry)
      if ((entry.publishedAt ?? '') > (group.publishedAt ?? '')) group.publishedAt = entry.publishedAt
      grouped.set(entry.taskId, group)
    }
    return [...grouped.values()].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
  }, [allEntries])
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleEntries = allEntries.filter(entry => (!taskFilter || entry.taskId === taskFilter)
    && (!normalizedQuery || `${entry.title} ${materialTypeText(entry.mediaType)}`.toLocaleLowerCase().includes(normalizedQuery)))
  const showTaskContext = !taskFilter && groups.length > 1
  const chooseTask = (id: string | null) => {
    setTaskFilter(id)
    if (!id || recentTasks.includes(id)) return
    const next = [id, ...recentTasks].slice(0, 3)
    setRecentTasks(next)
    rememberTask(course.courseId, next)
  }
  const loading = entries === null && !error
  const openUpload = (event?: MouseEvent<HTMLButtonElement>) => {
    uploadTrigger.current = event?.currentTarget ?? null
    setDestination(taskFilter)
    setUploadNotice('')
    setUploadOpen(true)
  }
  const closeUpload = () => {
    setUploadOpen(false)
    const trigger = uploadTrigger.current?.isConnected ? uploadTrigger.current : toolbarUpload.current
    nextFrame(() => trigger?.focus({ preventScroll: true }))
  }
  const uploadFiles = (files: File[]) => {
    setUploadNotice('')
    const target = destination ? course.tasks.find(task => task.taskId === destination) ?? null : null
    const taskId = target?.taskId ?? ''
    const taskTitle = target?.title ?? UPLOAD_GENERAL_LABEL
    const accepted: LibraryMaterial[] = []
    let oversized = 0
    let empty = 0
    files.forEach((file, index) => {
      if (!file.size) { empty += 1; return }
      if (file.size > UPLOAD_FILE_LIMIT) { oversized += 1; return }
      accepted.push({ materialId: `local-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`,
        title: file.name, mediaType: fileMediaType(file), byteLength: file.size, taskId, taskTitle,
        releaseId: 'local-preview', publishedAt: new Date().toISOString(), local: true, file })
    })
    if (oversized || empty) {
      const reasons = [oversized ? `${oversized} 份超过 ${UPLOAD_FILE_LIMIT_TEXT}` : '',
        empty ? `${empty} 份为空文件` : ''].filter(Boolean)
      toast.error(`未加入：${reasons.join('，')}。`)
    }
    if (!accepted.length) return
    setLocalEntries(current => [...accepted, ...current])
    if (taskId) chooseTask(taskId)
    else setTaskFilter(null)
    setQuery('')
    setUploadNotice(`已加入「${taskTitle}」· ${accepted.length} 份资料`)
  }
  const download = async (entry: LibraryMaterial) => {
    if (busyId) return
    if (entry.local && entry.file) {
      const url = URL.createObjectURL(entry.file)
      const link = document.createElement('a')
      link.href = url
      link.download = entry.title
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 0)
      return
    }
    setBusyId(entry.materialId)
    try {
      const data = await readCourseMaterial(course.courseId, entry, namespace, spaceKey)
      const buffer = new ArrayBuffer(data.bytes.byteLength)
      new Uint8Array(buffer).set(data.bytes)
      const url = URL.createObjectURL(new Blob([buffer], { type: data.mediaType || 'application/octet-stream' }))
      const link = document.createElement('a')
      link.href = url
      link.download = materialFileName(data.title, data.mediaType)
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : '资料暂时无法读取。')
    } finally { setBusyId(null) }
  }
  const clearEmptyFilters = () => {
    if (normalizedQuery) {
      setQuery('')
      nextFrame(() => searchInput.current?.focus({ preventScroll: true }))
    }
    if (taskFilter) setTaskFilter(null)
  }
  const emptyFilterLabel = normalizedQuery && taskFilter ? '清除筛选' : normalizedQuery ? '清空搜索' : '查看全部资料'
  return <div className="t-library" aria-busy={loading || undefined}>
    <div className="t-library-toolbar">
      <div className="t-library-scope">
        <TaskScopeBar tasks={course.tasks} recents={recentTasks} value={taskFilter} onSelect={chooseTask} />
      </div>
      <div className="t-library-tools">
        <div className="t-list-search">
          <Icon name="minimalistic-magnifier" size={15} />
          <input ref={searchInput} aria-label="搜索资料" placeholder="搜索资料" value={query}
            onChange={event => setQuery(event.target.value)} />
          {query && <button type="button" aria-label="清空资料搜索"
            onClick={() => { setQuery(''); searchInput.current?.focus() }}><Icon name="close" size={13} /></button>}
        </div>
        <Button ref={toolbarUpload} type="button" variant="primary" className="t-library-upload-button"
          aria-haspopup="dialog" aria-expanded={uploadOpen}
          aria-controls={uploadOpen ? 't-library-upload-panel' : undefined} onClick={openUpload}>
          <Icon name="upload-minimalistic" size={15} />上传资料
        </Button>
        <LibraryUploadPanel open={uploadOpen} course={course} destination={destination}
          onDestination={value => { setDestination(value); setUploadNotice('') }} onFiles={uploadFiles}
          onClose={closeUpload} notice={uploadNotice} />
      </div>
    </div>
    {loading && <p role="status" className="t-library-notice">正在读取课程资料…</p>}
    {error && <div role="alert" className="t-library-error">
      <p>{error}</p>
      <Button type="button" variant="outline" onClick={() => setAttempt(value => value + 1)}>重试</Button>
    </div>}
    {!loading && !error && allEntries.length === 0 && <div className="t-library-empty">
      <span className="t-library-empty-icon" aria-hidden="true"><Icon name="folder-with-files" size={22} /></span>
      <strong>这门课程还没有资料</strong>
      <p>上传第一份资料，或等任务发布后随版本固定的资料出现在这里。</p>
      <Button type="button" variant="outline" onClick={openUpload}
        aria-haspopup="dialog" aria-expanded={uploadOpen}
        aria-controls={uploadOpen ? 't-library-upload-panel' : undefined}>
        <Icon name="upload-minimalistic" size={15} />上传资料
      </Button>
    </div>}
    {allEntries.length > 0 && !visibleEntries.length && <div className="t-library-empty">
      <span className="t-library-empty-icon" aria-hidden="true"><Icon name={normalizedQuery ? 'folder-search' : 'folder-with-files'} size={22} /></span>
      <strong>{normalizedQuery ? '没有匹配的资料' : '这个任务还没有资料'}</strong>
      <p>{normalizedQuery ? `没有找到与“${query.trim()}”相关的资料。` : '换一个任务，或查看全部资料。'}</p>
      <Button type="button" variant="outline" onClick={clearEmptyFilters}>{emptyFilterLabel}</Button>
    </div>}
    {visibleEntries.length > 0 && <div className="t-library-list">
      {visibleEntries.map(entry => <button key={entry.materialId} type="button" className="t-library-row"
        aria-label={`下载资料：${entry.title}`} disabled={!!busyId} onClick={() => { void download(entry) }}>
        <span className="t-library-row-icon" aria-hidden="true"><Icon name={materialIcon(entry.mediaType)} size={18} /></span>
        <span className="t-library-row-main">
          <strong>{entry.title}</strong>
          <small>
            {entry.local && <span className="t-library-row-local" title="仅在本机预览中显示">本机</span>}
            {materialTypeText(entry.mediaType)} · {materialSizeText(entry.byteLength)}
            {showTaskContext && entry.taskTitle && <><span className="t-library-row-sep">·</span><span className="t-library-row-task">{entry.taskTitle}</span></>}
          </small>
        </span>
        <span className="t-library-row-action" aria-hidden="true">
          {busyId === entry.materialId ? <small>读取中…</small> : <Icon name="download-minimalistic" size={16} />}
        </span>
      </button>)}
    </div>}
  </div>
}

const REVIEW_LIST_COLLAPSED = 'xj.teacher-review-list-collapsed.v2'

const filters: { id: ReviewView; label: string }[] = [
  { id: 'inbox', label: '待处理' }, { id: 'all', label: '全部' }, { id: 'pending', label: '待审阅' }, { id: 'revised', label: '待复核' },
  { id: 'feedback', label: '已反馈' }, { id: 'done', label: '已完成' },
]
const revisionHelp = '打开后，发送反馈会允许学生修订任务提交。'

type ReviewSendPhase = 'idle' | 'leaving' | 'entering'
type ReviewSendRecord = {
  original: TeacherSubmission
  updated: TeacherSubmission
  nextId?: string
  message: string
  feedback: string
  revisionChecked: boolean
  scrollTop: number
  filter: ReviewView
  query: string
  toastId: string
  committed: boolean
}
const SEND_SWITCH_DELAY = SEND_MOTION_DURATION + 120
const SEND_LEAVE_DURATION = 240
const SEND_ENTER_DURATION = 350
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)

function ReviewPane({ course, submissions, taskId, onChange }: {
  course: TeacherCourse; submissions: TeacherSubmission[]; taskId?: string | null; onChange: (submission: TeacherSubmission) => void
}) {
  const scoped = taskId ? submissions.filter(item => item.taskId === taskId) : submissions
  const taskTitles = new Map(course.tasks.map(task => [task.taskId, task.title]))
  const hasPending = scoped.some(item => item.state === 'pending')
  const hasRevised = scoped.some(item => item.state === 'revised')
  // 默认进处理队列；待审阅与待复核都属待处理，不能被漏在默认视图外。
  const initialFilter: ReviewView = hasPending || hasRevised ? 'inbox' : 'all'
  const matchesFilter = (item: TeacherSubmission, value: ReviewView) => value === 'all' || (value === 'inbox'
    ? item.state === 'pending' || item.state === 'revised'
    : item.state === value)
  const visibleFor = (items: TeacherSubmission[], status: ReviewView, search: string) => {
    const normalizedQuery = search.trim().toLocaleLowerCase()
    return orderSubmissions(items.filter(item => matchesFilter(item, status)
      && (!normalizedQuery || `${item.studentName} ${taskTitles.get(item.taskId) ?? ''}`.toLocaleLowerCase().includes(normalizedQuery))), status)
  }
  const initialVisible = visibleFor(scoped, initialFilter, '')
  const [filter, setFilter] = useState<ReviewView>(initialFilter)
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | undefined>(() => initialVisible[0]?.submissionId)
  const [drafts, setDrafts] = useState<Record<string, string>>(() => Object.fromEntries(scoped.map(item => [item.submissionId, item.feedback])))
  const [revisionChecks, setRevisionChecks] = useState<Record<string, boolean>>({})
  /** 审阅对象默认是学生最新一份；从这里可以回到同一位学生更早的提交。 */
  const [versionPicks, setVersionPicks] = useState<Record<string, number>>({})
  const [saved, setSaved] = useState<{ id: string; message: string } | null>(null)
  const [sendMotion, setSendMotion] = useState(0)
  const [sendLocked, setSendLocked] = useState(false)
  const [sendFlash, setSendFlash] = useState(false)
  const [sendPhase, setSendPhase] = useState<ReviewSendPhase>('idle')
  const [sendReset, setSendReset] = useState(0)
  const detailRef = useRef<HTMLElement>(null)
  const feedbackRef = useRef<HTMLTextAreaElement>(null)
  const pendingSend = useRef<ReviewSendRecord | null>(null)
  const sendTimer = useRef<number | null>(null)
  const enterTimer = useRef<number | null>(null)
  const activeToast = useRef<string | null>(null)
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
  const visible = visibleFor(scoped, filter, query)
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
  const reviewNote = reviewEntry?.note ?? selected?.note ?? ''
  const reviewAt = reviewEntry?.submittedAt ?? selected?.submittedAt ?? ''
  const selectedKinds = selected ? artifactKinds(selected.artifacts) : []
  const selectedClock = clockHands(reviewAt)
  const segmentedProgress = !!selected && selected.progress.total > 0 && selected.progress.total <= 8
  const feedback = selected ? drafts[selected.submissionId] ?? selected.feedback : ''
  const draftChanged = !!selected && !!feedback.trim() && feedback !== selected.feedback
  const noteQuoted = !!reviewNote.trim() && feedback.includes(studentNoteQuote(reviewNote))
  const revisionChecked = selected ? !!revisionChecks[selected.submissionId] : false
  const primaryState: SubmissionState | null = selected
    ? revisionChecked ? 'feedback' : selected.state === 'revised' ? 'done' : selected.state === 'done' ? 'done' : 'feedback'
    : null
  const primaryLabel = selected?.state === 'revised' ? (revisionChecked ? '发送反馈' : '完成复核') : selected?.state === 'pending' ? '发送反馈' : selected ? '更新反馈' : ''
  const primaryDisabled = !selected || !feedback.trim()
    || (!revisionChecked && (selected.state === 'feedback' || selected.state === 'done') && feedback === selected.feedback)
  const detailMotionClass = sendPhase === 'idle' ? '' : sendPhase === 'leaving' ? ' is-send-leaving' : ' is-send-entering'
  // 把学生说明带回反馈框：老师说“关于你写的……”，比另起一段更自然。
  const pickVersion = (version: number) => {
    if (!selected || version < 1 || version > versionTotal) return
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
  useEffect(() => {
    if (detailRef.current) detailRef.current.scrollTop = 0
  }, [selected?.submissionId])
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

  const cancelSendTimers = () => {
    if (sendTimer.current !== null) { window.clearTimeout(sendTimer.current); sendTimer.current = null }
    if (enterTimer.current !== null) { window.clearTimeout(enterTimer.current); enterTimer.current = null }
  }

  const applySendRecord = (record: ReviewSendRecord, selectId: string | undefined, animate: boolean) => {
    pendingSend.current = null
    record.committed = true
    if (detailRef.current) detailRef.current.scrollTop = 0
    onChange(record.updated)
    setSelectedId(selectId)
    setSaved({ id: record.updated.submissionId, message: record.message })
    setRevisionChecks(current => ({ ...current, [record.updated.submissionId]: false }))
    setSendFlash(false)
    if (!animate) {
      setSendPhase('idle')
      setSendLocked(false)
      return
    }
    setSendPhase('entering')
    enterTimer.current = window.setTimeout(() => {
      enterTimer.current = null
      setSendPhase('idle')
      setSendLocked(false)
    }, SEND_ENTER_DURATION)
  }

  const finishSend = (record: ReviewSendRecord, animate = true) => {
    if (pendingSend.current !== record || record.committed) return
    cancelSendTimers()
    applySendRecord(record, record.nextId, animate)
  }

  const undoSend = (record: ReviewSendRecord) => {
    cancelSendTimers()
    pendingSend.current = null
    activeToast.current = null
    if (record.committed) onChange(record.original)
    setFilter(record.filter)
    setQuery(record.query)
    setSelectedId(record.original.submissionId)
    setDrafts(current => ({ ...current, [record.original.submissionId]: record.feedback }))
    setRevisionChecks(current => ({ ...current, [record.original.submissionId]: record.revisionChecked }))
    setSaved(null)
    setSendPhase('idle')
    setSendLocked(false)
    setSendFlash(false)
    setSendReset(value => value + 1)
    const restoreScroll = () => {
      if (detailRef.current) detailRef.current.scrollTop = record.scrollTop
    }
    window.requestAnimationFrame(() => window.requestAnimationFrame(restoreScroll))
  }

  const settleMotion = () => {
    if (enterTimer.current !== null) {
      window.clearTimeout(enterTimer.current)
      enterTimer.current = null
    }
    setSendPhase(current => current === 'idle' ? current : 'idle')
    setSendLocked(false)
  }

  /** Commit an in-flight send immediately when the teacher navigates away from the queue item. */
  const flushPendingSend = (selectId?: string) => {
    const record = pendingSend.current
    if (!record) return false
    cancelSendTimers()
    pendingSend.current = null
    record.committed = true
    if (detailRef.current) detailRef.current.scrollTop = 0
    onChange(record.updated)
    setSelectedId(selectId ?? record.nextId)
    setSaved(null)
    setRevisionChecks(current => ({ ...current, [record.updated.submissionId]: false }))
    setSendPhase('idle')
    setSendFlash(false)
    setSendLocked(false)
    setSendReset(value => value + 1)
    return true
  }

  const selectSubmission = (id: string) => {
    if (pendingSend.current) flushPendingSend(id)
    else {
      settleMotion()
      setSelectedId(id)
    }
    setSaved(null)
  }
  const changeView = (nextFilter: ReviewView, nextQuery: string) => {
    let nextScoped = scoped
    if (pendingSend.current) {
      nextScoped = scoped.map(item => item.submissionId === pendingSend.current!.updated.submissionId ? pendingSend.current!.updated : item)
      flushPendingSend()
    } else {
      settleMotion()
    }
    const nextVisible = visibleFor(nextScoped, nextFilter, nextQuery)
    setFilter(nextFilter)
    setQuery(nextQuery)
    setSaved(null)
    // 搜索或切换筛选时，原选中仍在结果里就保持；否则落到队列第一条。
    setSelectedId(current => nextVisible.some(item => item.submissionId === current) ? current : nextVisible[0]?.submissionId)
  }
  const selectRelative = (step: number) => {
    const next = visible[selectedIndex + step]
    if (next) selectSubmission(next.submissionId)
  }
  const save = (state: SubmissionState, intent: 'review' | 'revise' = 'review') => {
    if (!selected || !feedback.trim() || sendLocked) return
    const next = { ...selected, feedback, state }
    const nextScoped = scoped.map(item => item.submissionId === next.submissionId ? next : item)
    const nextVisible = visibleFor(nextScoped, filter, query)
    const message = intent === 'revise' ? '已退回修改，等待学生重新提交'
      : state === 'done' ? '复核已完成'
        : selected.state === 'feedback' || selected.state === 'done' ? '反馈已更新' : '反馈已记录在此预览'
    // 仍留在当前视图就保持选中；移出视图后接原位置的下一条，避免跳回队首。
    const kept = nextVisible.find(item => item.submissionId === next.submissionId)
    const nextId = kept?.submissionId ?? nextVisible[Math.min(selectedIndex, nextVisible.length - 1)]?.submissionId
    const isSend = primaryLabel !== '完成复核'

    if (!isSend) {
      if (detailRef.current) detailRef.current.scrollTop = 0
      onChange(next)
      setSelectedId(nextId)
      setSaved({ id: next.submissionId, message })
      setRevisionChecks(current => ({ ...current, [next.submissionId]: false }))
      toast.success(message)
      return
    }

    const toastId = `review-send-${next.submissionId}-${Date.now()}`
    const record: ReviewSendRecord = {
      original: selected,
      updated: next,
      nextId,
      message,
      feedback,
      revisionChecked,
      scrollTop: detailRef.current?.scrollTop ?? 0,
      filter,
      query,
      toastId,
      committed: false,
    }
    pendingSend.current = record
    if (activeToast.current) toast.dismiss(activeToast.current)
    activeToast.current = toastId
    setSendLocked(true)
    setSendFlash(true)
    setSaved(null)
    setRevisionChecks(current => ({ ...current, [next.submissionId]: false }))
    setSendMotion(value => value + 1)
    toast.success('已发送', {
      id: toastId,
      duration: 8000,
      closeButton: false,
      action: { label: '撤回', onClick: () => undoSend(record) },
    })

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      finishSend(record, false)
      return
    }
    sendTimer.current = window.setTimeout(() => {
      if (pendingSend.current !== record) return
      setSendPhase('leaving')
      setSendFlash(false)
      sendTimer.current = window.setTimeout(() => finishSend(record), SEND_LEAVE_DURATION)
    }, SEND_SWITCH_DELAY)
  }

  useEffect(() => () => {
    cancelSendTimers()
    const record = pendingSend.current
    if (record && !record.committed) {
      record.committed = true
      onChange(record.updated)
    }
    pendingSend.current = null
  }, [])

  if (scoped.length === 0) return <div className="t-review-empty">
    <Icon name="folder-search" size={28} />
    <h3>{taskId ? '这个任务还没有提交' : '还没有学生提交'}</h3>
    <p>{taskId ? '学生提交后，会按状态出现在这里。' : '发布任务后，学生的提交会按状态进入这里。'}</p>
  </div>

  return <div className={'t-review' + (listCollapsed ? ' is-list-collapsed' : '')}>
    <button type="button" className="t-review-tab-toggle"
      aria-label={listCollapsed ? `展开提交清单（${visible.length} / ${scoped.length}）` : '收起提交清单'}
      title={listCollapsed ? `展开提交清单（${visible.length} / ${scoped.length}）` : '收起提交清单'}
      aria-expanded={!listCollapsed} aria-controls="t-review-list-body" onClick={toggleList}>
      <Icon name="review-list" size={20} />
    </button>
    <aside className={'t-review-list' + (listCollapsed ? ' is-collapsed' : '')} aria-label="提交清单">
      <div className="t-review-list-head">
        <h2>提交清单</h2>
        <div className="t-review-list-head-end">
          <span className="t-review-list-count">{visible.length} / {scoped.length}</span>
          <button type="button" className="t-review-list-toggle"
            aria-label={listCollapsed ? `展开提交清单（${visible.length} / ${scoped.length}）` : '收起提交清单'}
            title={listCollapsed ? `展开提交清单（${visible.length} / ${scoped.length}）` : '收起提交清单'}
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
                label: `${item.label} ${item.id === 'all' ? scoped.length : scoped.filter(entry => matchesFilter(entry, item.id)).length}`,
              }))}
              onChange={value => changeView(value as ReviewView, query)} />
          </div>
          <div className="t-submission-list">
            {visible.length === 0 ? <div className="t-list-empty">
              <strong>{inboxCleared ? '待处理已清空' : '没有符合条件的提交'}</strong>
              <span>{inboxCleared ? '新的提交与复核会回到这里。' : '换个关键词或状态试试。'}</span>
              {inboxCleared && <button type="button" className="t-list-empty-link" onClick={() => changeView('all', '')}>查看全部提交</button>}
            </div> : groups.map(group => <div key={group.id} className="t-submission-group">
              {showGroupTitles && <div className="t-review-group">
                <span className="t-review-group-dot" data-state={group.id} aria-hidden="true" />
                <span>{group.label}</span>
                <small>{group.items.length}</small>
              </div>}
              {group.items.map(item => {
                const hasDraft = (drafts[item.submissionId] ?? item.feedback) !== item.feedback
                const queued = item.state === 'pending' || item.state === 'revised'
                const taskTitle = taskTitles.get(item.taskId)
                return <button key={item.submissionId} type="button"
                  className={'t-submission-row' + (selected?.submissionId === item.submissionId ? ' on' : '')} aria-current={selected?.submissionId === item.submissionId ? 'true' : undefined}
                  onClick={() => selectSubmission(item.submissionId)}>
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
    {selected ? <section ref={detailRef} className={'t-review-detail' + detailMotionClass} aria-label="提交详情" aria-busy={sendPhase !== 'idle' || undefined}>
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
            <span className="t-fact-note">共 {versionTotal} 次</span>
          </div>
          <div className="t-fact">
            <span className="t-fact-label">目标进度</span>
            <span className="t-fact-icon t-fact-icon--progress" aria-hidden="true"><Icon name="target" size={18} /></span>
            <span className="t-fact-value">{selected.progress.done}<span className="t-fact-sub"> / {selected.progress.total}</span></span>
            <span className="t-fact-bar">
              <span className={'t-fact-track' + (segmentedProgress ? ' is-segmented' : '')} role="progressbar" aria-label="目标进度" aria-valuemin={0}
                aria-valuemax={selected.progress.total} aria-valuenow={selected.progress.done}>
                {segmentedProgress
                  ? Array.from({ length: selected.progress.total }, (_, index) => (
                    <span key={index} className={'t-fact-seg' + (index < selected.progress.done ? ' is-on' : '')} aria-hidden="true" />
                  ))
                  : <span className="t-fact-fill" style={{
                    width: `${selected.progress.total ? Math.round((selected.progress.done / selected.progress.total) * 100) : 0}%`,
                  }} />}
              </span>
            </span>
          </div>
          <button type="button" className="t-fact t-fact-action" disabled={!selected.artifacts.length}
            aria-label={`查看提交附件，共 ${selected.artifacts.length} 个${selected.artifacts.length ? `：${artifactKindText(selected.artifacts)}` : ''}`}
            onClick={() => {
              const section = document.getElementById('t-submission-files-section')
              if (!section) return
              const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false
              section.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
              section.focus({ preventScroll: true })
            }}>
            <span className="t-fact-label">附件</span>
            <span className="t-fact-icon t-fact-icon--files" aria-hidden="true"><Icon name="submission-paperclip" size={18} /></span>
            <span className="t-fact-value">{selected.artifacts.length}<span className="t-fact-sub"> 个</span>
              {selected.artifacts.length > 0 && <span className="t-fact-jump" aria-hidden="true"><Icon name="alt-arrow-down" size={13} /></span>}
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
        <StudentNote key={selected.submissionId} studentName={selected.studentName} note={reviewNote}
          timeline={noteTimeline} currentVersion={reviewVersion} quoted={noteQuoted} feedbackLocked={sendLocked}
          onQuote={quoteNoteIntoFeedback} />
        <section className="t-detail-section" id="t-submission-files-section" aria-labelledby="t-submission-files" tabIndex={-1}>
          <h3 id="t-submission-files"><Icon name="submission-paperclip" size={16} />提交附件<span>{selected.artifacts.length}</span></h3>
          {selected.artifacts.length ? <ul className={'t-artifacts' + (selected.artifacts.length > 1 ? ' is-paired' : '')}>
            {selected.artifacts.map(artifact => <li key={artifact.name}>
              <span className="t-artifact-icon"><Icon name={artifactIconName(artifact.kind)} size={18} /></span>
              <span className="t-artifact-copy"><strong>{artifact.name}</strong><small>{artifact.kind} · {artifact.size}</small></span>
            </li>)}
          </ul> : <p className="t-detail-empty-copy">本次提交没有附件。</p>}
        </section>
      </div>
      <section className={'t-feedback' + (sendLocked ? ' is-locked' : '')} aria-labelledby="t-feedback-title">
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
          <textarea ref={feedbackRef} aria-label="教师反馈" value={feedback} rows={2} readOnly={sendLocked}
            placeholder="写清做得好的地方，以及下一步怎么改。"
            aria-keyshortcuts="Meta+Enter Control+Enter"
            onChange={event => {
              const value = event.target.value
              setDrafts(current => ({ ...current, [selected.submissionId]: value }))
              setSaved(null)
            }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || !(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return
              event.preventDefault()
              if (!primaryDisabled && primaryState) save(primaryState, revisionChecked ? 'revise' : 'review')
            }} />
          <div className="t-feedback-footer">
            <div className="t-feedback-actions">
              <div className={'t-revision-control' + (revisionChecked ? ' is-checked' : '')}>
                <label className="t-revision-check">
                  <input type="checkbox" checked={revisionChecked} disabled={sendLocked} onChange={event => {
                    setRevisionChecks(current => ({ ...current, [selected.submissionId]: event.target.checked }))
                    setSaved(null)
                  }} />
                  <span className="t-revision-check-box" aria-hidden="true">{revisionChecked && <Icon name="check" size={12} />}</span>
                  <span>允许修订</span>
                </label>
                <span className="t-feedback-tip" tabIndex={0} aria-label={revisionHelp} data-tip={revisionHelp}>
                  <Icon name="info-circle" size={16} />
                </span>
              </div>
              {!primaryDisabled && !sendLocked && <span className="t-send-keys" aria-hidden="true">
                <kbd>{IS_MAC ? '⌘' : 'Ctrl'}</kbd><kbd>↵</kbd>
              </span>}
              <Button type="button" variant="primary" className={'t-send-btn' + (sendFlash ? ' is-sending' : '')}
                disabled={primaryDisabled || sendLocked} aria-busy={sendFlash || undefined}
                aria-keyshortcuts="Meta+Enter Control+Enter"
                onClick={() => primaryState && save(primaryState, revisionChecked ? 'revise' : 'review')}>
                {primaryLabel === '完成复核'
                  ? <Icon name="check" size={14} />
                  : <AnimatedSendIcon playKey={sendMotion} resetKey={sendReset} />}
                <span className="t-send-label">
                  <span className="t-send-label-idle" aria-hidden={sendFlash ? 'true' : undefined}>{primaryLabel}</span>
                  <span className="t-send-label-done" aria-hidden={sendFlash ? undefined : 'true'}>已发送</span>
                </span>
              </Button>
            </div>
          </div>
        </div>
      </section>
      <p className="t-preview-note"><Icon name="info-circle" size={13} />审阅写接口尚未接入学校，这里的反馈与状态只保存在本次预览。</p>
    </section> : <section ref={detailRef} className={'t-review-detail t-review-detail--empty' + detailMotionClass} aria-label="提交详情" aria-busy={sendPhase !== 'idle' || undefined}>
      <Icon name="folder-search" size={28} />
      <h2>{inboxCleared ? '待处理已清空' : '没有匹配的提交'}</h2>
      <p>{inboxCleared ? '新的提交与复核会回到这里。' : '调整搜索词或状态，找到需要审阅的内容。'}</p>
      <Button type="button" variant="outline" onClick={() => changeView('all', '')}>查看全部提交</Button>
    </section>}
  </div>
}

type DesignFilter = 'all' | 'published' | 'draft'
type DesignCheck = { id: 'title' | 'summary' | 'objectives'; label: string; done: boolean }
type DesignEntry = {
  id: string; kind: 'published' | 'draft'; title: string; summary: string; updatedAt: string; objectiveCount: number
  task?: TeacherTask; release?: TeacherRelease; project?: TeacherDraft
}

const designSignature = (draft: Pick<TeacherDraft, 'title' | 'summary' | 'objectives'>) => JSON.stringify({
  title: draft.title, summary: draft.summary, objectives: draft.objectives,
})

const TASK_RECENTS_KEY = 'xj.teacher-task-recents.v1'
const recentTasksKey = (courseId: string) => `${TASK_RECENTS_KEY}:${courseId}`
function readRecentTasks(course: TeacherCourse) {
  let stored: unknown = []
  try { stored = JSON.parse(window.localStorage.getItem(recentTasksKey(course.courseId)) ?? '[]') } catch { stored = [] }
  const known = course.tasks.map(task => task.taskId)
  const recent = Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string' && known.includes(id)) : []
  const unique = [...new Set(recent)]
  for (const id of known) {
    if (unique.length >= 3) break
    if (!unique.includes(id)) unique.push(id)
  }
  return unique.slice(0, 3)
}
function rememberTask(courseId: string, ids: string[]) {
  try { window.localStorage.setItem(recentTasksKey(courseId), JSON.stringify(ids)) } catch { /* private mode can reject writes */ }
}

function TaskFilterTab({ task, active, onSelect }: { task: TeacherTask; active: boolean; onSelect(): void }) {
  const label = useRef<HTMLSpanElement>(null)
  const [truncated, setTruncated] = useState(false)
  useLayoutEffect(() => {
    const node = label.current
    if (!node) return
    const measure = () => setTruncated(node.scrollWidth > node.clientWidth + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [task.title])
  return <button type="button" className={'t-task-filter-tab' + (active ? ' on' : '')} aria-pressed={active}
    data-task-title={truncated ? task.title : undefined} onClick={onSelect}>
    <span ref={label} className="t-task-filter-label">{task.title}</span>
  </button>
}

/** Three recent task shortcuts plus a menu that can reach every task. */
function TaskScopeBar({ tasks, recents, value, onSelect }: {
  tasks: TeacherTask[]; recents: string[]; value: string | null; onSelect: (id: string | null) => void
}) {  const [open, setOpen] = useState(false)
  const more = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const quick = recents.flatMap(id => tasks.filter(task => task.taskId === id))
  const remaining = tasks.filter(task => !recents.includes(task.taskId))
  useEffect(() => {
    if (!open) return
    const first = menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    if (first) first.focus({ preventScroll: true })
    else menu.current?.focus({ preventScroll: true })
    const outside = (event: PointerEvent) => { if (!more.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  const choose = (id: string) => {
    setOpen(false)
    onSelect(id)
    trigger.current?.focus({ preventScroll: true })
  }
  const showMore = tasks.length > 3
  return <div className="t-task-scope">
    <div className="t-task-scope-pills" role="group" aria-label="按任务筛选资料">
      <button type="button" className={'t-task-filter-all' + (value === null ? ' on' : '')} aria-pressed={value === null}
        onClick={() => onSelect(null)}>全部</button>
      {quick.map(task => <TaskFilterTab key={task.taskId} task={task} active={value === task.taskId}
        onSelect={() => onSelect(task.taskId)} />)}
      {showMore && <div className="t-task-more" ref={more}>
        <button ref={trigger} type="button" className={'t-task-more-trigger' + (open ? ' open' : '')}
          disabled={!tasks.length} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? 't-task-scope-more' : undefined}
          onClick={() => setOpen(current => !current)}>
          <span>更多</span><Icon name="alt-arrow-down" size={14} />
        </button>
        <div id="t-task-scope-more" ref={menu} className={'t-task-more-menu' + (open ? ' on' : '')} role="menu" aria-label="更多任务"
          tabIndex={-1} inert={!open} onKeyDown={event => {
            if (event.key === 'Tab') { setOpen(false); return }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
            event.preventDefault()
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
            const index = items.indexOf(document.activeElement as HTMLButtonElement)
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
              : index < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
            items[next]?.focus()
          }}>
          {remaining.length ? remaining.map(task => <button key={task.taskId} type="button" role="menuitemradio" aria-checked={false}
            className="t-task-more-item" onClick={() => choose(task.taskId)}>
            <span className="t-task-more-label">{task.title}</span>
          </button>) : <button type="button" role="menuitemradio" aria-checked={false} disabled className="t-task-more-item">
            <span className="t-task-more-label">没有更多任务</span>
          </button>}
        </div>
      </div>}
    </div>
  </div>
}

function DesignPane({ course, projects, openId, onOpen, onProjects, onDiscuss }: {
  course: TeacherCourse; projects: TeacherDraft[]; openId: string | null
  onOpen: (id: string | null) => void; onProjects: (projects: TeacherDraft[]) => void
  onDiscuss: (seed: TeacherAgentSeed) => void
}) {
  const [filter, setFilter] = useState<DesignFilter>('all')
  const [query, setQuery] = useState('')
  const draft = openId ? projects.find(project => project.draftId === openId) ?? null : null
  const entries = useMemo<DesignEntry[]>(() => [
    ...course.tasks.flatMap(task => {
      const release = task.releases[0]
      if (!release) return []
      return [{ id: task.taskId, kind: 'published' as const, title: task.title, summary: task.summary,
        updatedAt: release.publishedAt, objectiveCount: release.objectives.length, task, release }]
    }),
    ...projects.map(project => ({ id: project.draftId, kind: 'draft' as const, title: project.title || '未命名任务',
      summary: project.summary, updatedAt: project.updatedAt, objectiveCount: project.objectives.filter(item => item.trim()).length, project })),
  ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [course.tasks, projects])
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleEntries = entries.filter(entry => (filter === 'all' || entry.kind === filter)
    && (!normalizedQuery || `${entry.title} ${entry.summary}`.toLocaleLowerCase().includes(normalizedQuery)))

  const newDraft = () => {
    const project: TeacherDraft = { draftId: 'draft-' + Date.now(), courseId: course.courseId, title: '', summary: '', updatedAt: new Date().toISOString(), objectives: [''] }
    setFilter('all')
    onProjects([project, ...projects])
    onOpen(project.draftId)
  }

  if (draft) return <DraftDesigner key={draft.draftId} course={course} draft={draft} onBack={() => onOpen(null)}
    onChange={patch => onProjects(projects.map(item => item.draftId === draft.draftId ? { ...item, ...patch } : item))}
    onDiscuss={onDiscuss} />

  return <div className="t-projects">
    <div className="t-project-toolbar">
      <div className="t-project-filters" role="group" aria-label="按状态筛选任务">
        {([['all', '全部'], ['published', '已发布'], ['draft', '草稿']] as const).map(([id, label]) => <button key={id} type="button"
          className={filter === id ? 'on' : ''} aria-pressed={filter === id} onClick={() => setFilter(id)}>
          {label}<small>{id === 'all' ? entries.length : entries.filter(entry => entry.kind === id).length}</small>
        </button>)}
      </div>
      <div className="t-project-tools">
        <div className="t-list-search">
          <Icon name="minimalistic-magnifier" size={15} />
          <input aria-label="搜索任务" placeholder="搜索任务" value={query} onChange={event => setQuery(event.target.value)} />
          {query && <button type="button" aria-label="清空任务搜索" onClick={() => setQuery('')}><Icon name="close" size={13} /></button>}
        </div>
        <Button type="button" variant="primary" className="t-project-new" onClick={newDraft}><Icon name="add" size={15} />新建任务</Button>
      </div>
    </div>
    {visibleEntries.length ? <div className="t-project-list">
      {visibleEntries.map(entry => {
        const content = <>
          <span className="t-project-title"><strong>{entry.title}</strong><span className={`t-state ${entry.kind === 'published' ? 't-state-done' : 't-state-draft'}`}>{entry.kind === 'published' ? '已发布' : '草稿'}</span></span>
          <span className="t-project-summary">{entry.summary || '尚未填写任务说明'}</span>
          <small className="t-project-meta">{entry.kind === 'published' ? `发布于 ${dateText(entry.updatedAt)}` : `更新于 ${dateText(entry.updatedAt)}`}<span>·</span>{entry.objectiveCount} 个学习目标</small>
        </>
        return <article key={entry.id} className="t-project-row">
          <span className={`t-project-mark ${entry.kind === 'published' ? 'is-published' : ''}`}><Icon name={entry.kind === 'published' ? 'check-circle' : 'pen-new-square'} size={17} /></span>
          {entry.kind === 'draft' ? <button type="button" className="t-project-main" aria-label={`继续设计：${entry.title}`}
            onClick={() => entry.project && onOpen(entry.project.draftId)}>{content}</button>
            : <div className="t-project-main">{content}</div>}
          {entry.kind === 'published' && entry.task && entry.release ? <div className="t-project-actions">
            <Button type="button" variant="outline" aria-label={`和 Agent 讨论${entry.title}`} onClick={() => onDiscuss({
              text: `帮我梳理任务「${entry.title}」的目标、要求和公开材料。`,
              target: { kind: 'release', taskId: entry.task!.taskId, releaseId: entry.release!.releaseId, title: entry.title },
            })}><Icon name="chat-round-dots" size={15} />和 Agent 讨论</Button>
          </div> : <span className="t-project-row-arrow" aria-hidden="true"><Icon name="alt-arrow-right" size={16} /></span>}
        </article>
      })}
    </div> : <div className="t-projects-empty">
      <span className="t-projects-empty-icon"><Icon name={entries.length ? 'folder-search' : 'checklist'} size={24} /></span>
      <h3>{entries.length ? '没有匹配的任务' : '从第一份任务开始'}</h3>
      <p>{entries.length ? '换个关键词或状态，查看其他设计。' : '整理任务说明与学习目标，再发布给学生。'}</p>
      <Button type="button" variant="outline" onClick={() => {
        if (entries.length) { setFilter('all'); setQuery('') }
        else newDraft()
      }}>{entries.length ? '清除筛选' : '新建任务'}</Button>
    </div>}
  </div>
}

function DesignChecklist({ checks, onSelect }: { checks: DesignCheck[]; onSelect?: (id: DesignCheck['id']) => void }) {
  return <ul className="t-design-checklist">{checks.map(check => {
    const content = <><Icon name={check.done ? 'check-circle' : 'info-circle'} size={15} /><span>{check.label}</span><small>{check.done ? '已完成' : '待完善'}</small></>
    return <li key={check.id} className={check.done ? 'is-done' : ''}>{onSelect
      ? <button type="button" onClick={() => onSelect(check.id)}>{content}</button> : <div>{content}</div>}</li>
  })}</ul>
}

function DraftDesigner({ course, draft, onBack, onChange, onDiscuss }: {
  course: TeacherCourse; draft: TeacherDraft; onBack: () => void
  onChange: (patch: Partial<TeacherDraft>) => void; onDiscuss: (seed: TeacherAgentSeed) => void
}) {
  const [publishOpen, setPublishOpen] = useState(false)
  const [scope, setScope] = useState<'course' | 'selected'>('course')
  const [publishedNote, setPublishedNote] = useState('')
  const [savedSignature, setSavedSignature] = useState(() => designSignature(draft))
  const cancelPublishRef = useRef<HTMLButtonElement>(null)
  const publishButtonRef = useRef<HTMLButtonElement>(null)
  const signature = designSignature(draft)
  const dirty = signature !== savedSignature
  const objectiveCount = draft.objectives.filter(item => item.trim()).length
  const checks: DesignCheck[] = [
    { id: 'title', label: '填写任务标题', done: !!draft.title.trim() },
    { id: 'summary', label: '说明问题与交付结果', done: !!draft.summary.trim() },
    { id: 'objectives', label: '至少添加 1 个学习目标', done: objectiveCount > 0 },
  ]
  const completedCount = checks.filter(check => check.done).length
  const ready = completedCount === checks.length

  const updateDraft = (patch: Partial<TeacherDraft>) => {
    setPublishedNote('')
    onChange({ ...patch, updatedAt: new Date().toISOString() })
  }
  const saveDraft = () => {
    if (!dirty) return
    onChange({ updatedAt: new Date().toISOString() })
    setSavedSignature(signature)
    setPublishedNote('草稿已保存在此预览')
  }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLocaleLowerCase() !== 's') return
      event.preventDefault()
      saveDraft()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dirty, signature])
  const focusCheck = (id: DesignCheck['id']) => {
    if (id === 'objectives' && draft.objectives.length === 0) updateDraft({ objectives: [''] })
    setTimeout(() => document.getElementById(`t-draft-${id === 'objectives' ? 'objective-0' : id}-${draft.draftId}`)?.focus(), 0)
  }
  const moveObjective = (from: number, to: number) => {
    if (to < 0 || to >= draft.objectives.length) return
    const next = draft.objectives.slice()
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved!)
    updateDraft({ objectives: next })
    setTimeout(() => document.getElementById(`t-draft-objective-${to}-${draft.draftId}`)?.focus(), 0)
  }

  return <div className="t-designer">
    <header className="t-designer-head">
      <div className="t-designer-heading">
        <button type="button" className="t-back-link" onClick={onBack}><Icon name="alt-arrow-left" size={15} />任务列表</button>
        <div className="t-designer-title"><h2>{draft.title.trim() || '未命名任务'}</h2><span className="t-state t-state-draft">草稿</span></div>
      </div>
      <div className="t-designer-actions">
        {(dirty || publishedNote) && <span role="status" className={`t-designer-save-state${publishedNote ? ' is-saved' : ''}`}>
          {publishedNote && <Icon name="check-circle" size={14} />}{publishedNote || '有未保存的更改'}
        </span>}
        <Button type="button" variant="outline" onClick={() => onDiscuss({
          text: `帮我看看这份任务草稿的目标和评价证据。\n\n任务：${draft.title.trim() || '未命名任务'}${draft.summary.trim() ? '\n说明：' + draft.summary : ''}${objectiveCount ? '\n目标：' + draft.objectives.filter(item => item.trim()).join('、') : ''}`,
        })}><Icon name="chat-round-dots" size={15} />和 Agent 讨论</Button>
        <Button type="button" variant="outline" disabled={!dirty} aria-keyshortcuts="Meta+S Control+S" onClick={saveDraft}>保存草稿</Button>
        <Button ref={publishButtonRef} type="button" variant="primary" onClick={() => setPublishOpen(true)}>发布任务</Button>
      </div>
    </header>
    <div className="t-designer-body">
      <div className="t-designer-main">
        <section className="t-editor-section" aria-labelledby={`t-basic-title-${draft.draftId}`}>
          <header className="t-editor-section-head"><div><h3 id={`t-basic-title-${draft.draftId}`}>基本信息</h3><p>让学生清楚理解要解决的问题，以及最终需要交付什么。</p></div></header>
          <label className="t-field" htmlFor={`t-draft-title-${draft.draftId}`}><span className="t-field-heading">任务标题<small>必填</small></span>
            <input id={`t-draft-title-${draft.draftId}`} value={draft.title} placeholder="例如：设计并验证 4 位 ALU"
              onChange={event => updateDraft({ title: event.target.value })} />
          </label>
          <label className="t-field" htmlFor={`t-draft-summary-${draft.draftId}`}><span className="t-field-heading">任务说明<small>必填</small></span>
            <textarea id={`t-draft-summary-${draft.draftId}`} rows={5} value={draft.summary} placeholder="说明学生要解决的真实问题、需要完成的实践，以及最终交付的成果。"
              onChange={event => updateDraft({ summary: event.target.value })} />
            <span className="t-field-hint">先写问题和情境，再写交付要求；具体评价方式由学习目标承接。</span>
          </label>
        </section>
        <section className="t-editor-section" aria-labelledby={`t-goals-title-${draft.draftId}`}>
          <header className="t-editor-section-head"><div><h3 id={`t-goals-title-${draft.draftId}`}>学习目标</h3><p>用可观察的表现描述学生完成实践后应能做到什么。</p></div><span>{objectiveCount} 项</span></header>
          <div className="t-objective-list">
            {draft.objectives.map((objective, index) => <div key={index} className="t-objective-row">
              <span className="t-objective-index" aria-hidden="true">{index + 1}</span>
              <input id={`t-draft-objective-${index}-${draft.draftId}`} aria-label={`学习目标 ${index + 1}`} value={objective}
                placeholder="例如：能用波形数据比较两种电路结构" onChange={event => {
                  const next = draft.objectives.slice(); next[index] = event.target.value; updateDraft({ objectives: next })
                }} />
              <div className="t-objective-actions">
                <button type="button" className="t-icon-btn" aria-label={`上移目标 ${index + 1}`} title="上移" disabled={index === 0}
                  onClick={() => moveObjective(index, index - 1)}><Icon name="arrow-up" size={14} /></button>
                <button type="button" className="t-icon-btn" aria-label={`下移目标 ${index + 1}`} title="下移" disabled={index === draft.objectives.length - 1}
                  onClick={() => moveObjective(index, index + 1)}><Icon name="arrow-down" size={14} /></button>
                <button type="button" className="t-icon-btn t-icon-btn-danger" aria-label={`删除目标 ${index + 1}`} title="删除" disabled={draft.objectives.length === 1}
                  onClick={() => updateDraft({ objectives: draft.objectives.filter((_, item) => item !== index) })}><Icon name="trash-bin-trash" size={14} /></button>
              </div>
            </div>)}
          </div>
          <Button type="button" variant="outline" className="t-add-objective" onClick={() => {
            const index = draft.objectives.length
            updateDraft({ objectives: [...draft.objectives, ''] })
            setTimeout(() => document.getElementById(`t-draft-objective-${index}-${draft.draftId}`)?.focus(), 0)
          }}><Icon name="add" size={14} />添加学习目标</Button>
        </section>
      </div>
      <aside className="t-designer-rail" aria-label="任务发布信息">
        <section className="t-readiness">
          <header><h3>发布准备</h3><span>{completedCount} / {checks.length}</span></header>
          <DesignChecklist checks={checks} onSelect={focusCheck} />
          <p>{ready ? '内容已齐备，可以打开发布设置。' : '点击待完善项，直接回到对应内容。'}</p>
        </section>
        <dl className="t-design-facts">
          <div><dt>所属课程</dt><dd>{course.name}</dd></div>
          <div><dt>发放范围</dt><dd>发布时选择</dd></div>
          <div><dt>评价证据</dt><dd>说明、附件、目标进度</dd></div>
        </dl>
      </aside>
    </div>
    <Dialog.Root open={publishOpen} onOpenChange={setPublishOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="t-publish-overlay" />
        <Dialog.Content className="t-publish-dialog" onOpenAutoFocus={event => { event.preventDefault(); cancelPublishRef.current?.focus() }}
          onCloseAutoFocus={event => { event.preventDefault(); publishButtonRef.current?.focus() }}>
          <div className="t-publish-head"><div><Dialog.Title>发布任务</Dialog.Title><Dialog.Description>核对任务内容与发放范围。发布后，学生会在课程首页看到这个任务。</Dialog.Description></div>
            <Dialog.Close asChild><button type="button" className="t-icon-btn" aria-label="关闭发布对话框"><Icon name="close" size={16} /></button></Dialog.Close>
          </div>
          <div className="t-publish-summary"><span><Icon name="clipboard-check" size={20} /></span><div><strong>{draft.title.trim() || '未命名任务'}</strong><small>{course.name} · {objectiveCount} 个学习目标</small></div></div>
          <section className="t-publish-check" aria-labelledby={`t-publish-check-${draft.draftId}`}>
            <h3 id={`t-publish-check-${draft.draftId}`}>发布前检查<span>{completedCount} / {checks.length}</span></h3>
            <DesignChecklist checks={checks} />
            {!ready && <p role="alert">还有 {checks.length - completedCount} 项待完善，返回草稿补充后即可发布。</p>}
          </section>
          <fieldset className="t-scope"><legend>发放范围</legend>
            <label><input type="radio" name={`scope-${draft.draftId}`} checked={scope === 'course'} onChange={() => setScope('course')} /><span><strong>本课程全部学生</strong><small>12 人</small></span></label>
            <label className="is-disabled"><input type="radio" name={`scope-${draft.draftId}`} disabled checked={scope === 'selected'} onChange={() => setScope('selected')} /><span><strong>指定学生</strong><small>学生名单接入后可用</small></span></label>
          </fieldset>
          <p className="t-preview-note"><Icon name="info-circle" size={13} />发布仅用于当前预览，不会同步到学校。</p>
          <div className="t-dialog-actions">
            <Dialog.Close asChild><Button ref={cancelPublishRef} type="button" variant="outline">返回编辑</Button></Dialog.Close>
            <Button type="button" variant="primary" disabled={!ready || scope !== 'course'} onClick={() => {
              setPublishOpen(false)
              setPublishedNote('已按本课程全部学生发布（预览）')
            }}>确认发布</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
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
  if (!connectionId) throw new Error('当前设备没有可解绑的学校连接。')
  const response = await fetch('/api/learning/connections/revoke', { method: 'POST', credentials: 'same-origin', redirect: 'error',
    headers: { 'content-type': 'application/json', 'x-xj-space': key, 'x-xj-namespace': namespace },
    body: JSON.stringify({ connectionId }) })
  if (!response.ok) {
    const value = await response.json().catch(() => ({})) as { error?: string }
    throw new Error(value.error === 'forbidden' ? '当前账号已失效，请重新登录学校。' : '操作尚未完成，请稍后重试。')
  }
}

function TeacherSettingsPage({ context, account, tab, onTab, onClose, identity, spaceKey, selection, cache }: {
  context: TeacherContext; account: { key: string; accountName: string; schoolName?: string }
  tab: ProductSettingsTab; onTab: (tab: ProductSettingsTab) => void; onClose: () => void
  identity?: SpaceIdentity; spaceKey: string; selection: ReturnType<typeof useModelSelection>; cache: LearningReadCache
}) {
  const settingsIdentity = identity
  const settingsKey = spaceKey
  const [mode, setMode] = useState<'disconnect' | 'replace' | null>(null)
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
      if (mode === 'replace') location.assign('/?settings=school')
      else location.replace('/')
    } catch (reason) { setError(reason instanceof Error ? reason.message : '操作尚未完成，请稍后重试。'); setBusy(false) }
  }

  const closeDialog = () => { if (!busy) { setMode(null); setError('') } }

  return <>
    <ProductSettings accountName={account.accountName} schoolName={school} readOnly={context.readOnly}
      spaceLabel="教学空间" accountState={{ status: 'ready' }} hiddenTabs={['portrait']} initialTab={tab} onTabChange={onTab}
      schoolControls={<TeacherSchoolConnection school={school} busy={busy}
        onRebind={() => { setError(''); setMode('replace') }}
        onDisconnect={() => { setError(''); setMode('disconnect') }} />}
      modelSettings={settingsIdentity ? <SettingsFailureBoundary key={context.clientNamespace + settingsKey + settingsIdentity.principalId} onBack={onClose}><Suspense
        fallback={<SettingsSkeleton variant={tab === 'models' ? 'models' : 'skills'} />}><PersonalModelSettings identity={settingsIdentity}
        spaceKey={settingsKey} namespace={context.clientNamespace} selection={selection} readOnly={context.readOnly} cache={cache} teacher />
      </Suspense></SettingsFailureBoundary> : null} />
    <ConfirmationDialog open={!!mode} title={mode === 'replace' ? '换绑学校？' : '断开学校连接？'}
      description={<>{mode === 'replace' && '先解绑当前账号，再绑定新的学校账号。'}断开后，将无法在此访问<strong>「{school}」</strong>的教学内容。本机数据会保留，重新绑定原账号后可继续教学。</>}
      confirmLabel={mode === 'replace' ? '确认解绑并换绑' : '确认断开'} busy={busy} error={error}
      onClose={closeDialog} onConfirm={() => void revoke()} />
  </>
}

function TeacherSchoolConnection({ school, busy, onRebind, onDisconnect }: {
  school: string; busy: boolean; onRebind: () => void; onDisconnect: () => void
}) {
  return <section className="product-school" tabIndex={-1} aria-busy={busy || undefined}>
    <h2>学校连接</h2>
    <div className="product-school-list"><SchoolConnectionRow name={school} busy={busy}
      onRebind={() => onRebind()} onDisconnect={() => onDisconnect()} /></div>
  </section>
}
