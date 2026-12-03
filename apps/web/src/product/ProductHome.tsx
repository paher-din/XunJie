import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import type { Course } from '@xunjie/contracts/courses'
import { DASHBOARD_WIDGETS, DashboardSection, defaultDashboardLayout, type DashboardData, type DashboardLayout, type DashboardTask } from '@xunjie/ui/dashboard'
import { demoDashboard, demoTasks } from '../bridge/mockData'
import { ContinueTaskCard, CourseBreadcrumb, CourseTiles, CourseTilesSkeleton, HomeCourseRegion, HomeIntro, HomeSectionHeading, HomeStatus, type TaskCardOrigin } from '@xunjie/ui/home'
import { EmptyState } from '@xunjie/ui/empty'
import { Icon } from '@xunjie/ui/icons'
import { useHomeCourseNavigation } from '../lib/homeCourseNavigation'
import { schoolActivityEntries, type CourseTaskSelection } from './course-tasks'
import type { SchoolNotice } from './SchoolNotifications'
import './product-home.css'

const SchoolCourseTasks = lazy(() => import('./SchoolCourseTasks').then(module => ({ default: module.SchoolCourseTasks })))
export const localLearningAccountName = '本地学习空间'

export interface ProductHomeProps {
  notifications?: ReactNode
  schoolNotices?: SchoolNotice[]
  projectTitles?: Record<string, string>
  accountName: string
  personalActivities: LearningActivity[] | null
  schoolActivities: LearningActivity[] | null
  personalKey?: string
  schoolKey?: string
  initialCategory?: 'personal' | 'school'
  courses: Course[] | null
  selectedCourseId?: string | null
  dashboardKey: string
  includeLayoutTemplates?: boolean
  busy: boolean
  onOpenActivity: (id: string, sourceKey: string, courseId?: string) => void
  onActivityIntent?: () => void
  onActivityStatus?: (activity: LearningActivity, sourceKey: string) => Promise<void>
  onOpenCourse: (id: string | null) => void
  onOpenTask: (selection: CourseTaskSelection, origin?: TaskCardOrigin) => void
  onOpenTaskIntent?: (selection: CourseTaskSelection) => void
  onStartConversation: () => void
  onRefresh: () => void
  /** A failed read; null data without an error is still loading. */
  personalError?: string | null
  courseError?: string | null
  courseSnapshotAt?: string
  onConnectSchool?: () => void
  /** 开发与演示环境使用演示统计；正式构建保持空态，避免展示虚构学习事实。 */
  demoStatistics?: boolean
  /** A host-provided snapshot for previews and onboarding. It carries no demo badge. */
  dashboardData?: Partial<DashboardData>
  dashboardTasks?: DashboardTask[] | null
  dashboardLayout?: DashboardLayout
  dashboardPeriodLabel?: string
  dashboardPeriodTitle?: string
}

function activityTitle(activity: LearningActivity) {
  return activity.course?.taskTitle || activity.goal || activity.question || '资料学习'
}

function readLayout(key: string): DashboardLayout {
  if (!key) return defaultDashboardLayout()
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as DashboardLayout | null
    const all = saved && Array.isArray(saved.board) && Array.isArray(saved.tray) ? [...saved.board, ...saved.tray] : []
    if (all.length === Object.keys(DASHBOARD_WIDGETS).length && new Set(all).size === all.length
      && all.every(id => typeof id === 'string' && Object.hasOwn(DASHBOARD_WIDGETS, id))) return saved!
  } catch { /* Fall back without replacing the stored value. */ }
  return defaultDashboardLayout()
}

export function ProductHome({ projectTitles = {}, accountName, personalActivities: personalData, schoolActivities: schoolData, courses, selectedCourseId = null,
  personalKey, schoolKey, initialCategory = schoolKey ? 'school' : 'personal', dashboardKey, includeLayoutTemplates,
  busy, onOpenActivity, onActivityIntent, onActivityStatus, onOpenCourse, onOpenTask, onOpenTaskIntent, onStartConversation, onRefresh,
  personalError, courseError, courseSnapshotAt, onConnectSchool, notifications, schoolNotices, demoStatistics = false,
  dashboardData, dashboardTasks, dashboardLayout, dashboardPeriodLabel, dashboardPeriodTitle }: ProductHomeProps) {
  const [categoryFilter, setCategory] = useState(initialCategory)
  const category = selectedCourseId ? 'school' : categoryFilter
  const [layout, setLayout] = useState(() => dashboardLayout ?? readLayout(dashboardKey))
  useEffect(() => setLayout(dashboardLayout ?? readLayout(dashboardKey)), [dashboardKey, dashboardLayout])
  const changeLayout = (next: DashboardLayout) => {
    setLayout(next)
    try { localStorage.setItem(dashboardKey, JSON.stringify(next)) } catch { /* Keep this view usable when storage is unavailable. */ }
  }
  const now = new Date()
  const hour = now.getHours()
  const greeting = hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好'
  const personalActivities = useMemo(() => personalData?.filter(activity => activity.identity.kind === 'personal' && !activity.course) ?? null, [personalData])
  const schoolActivities = useMemo(() => {
    if (!schoolKey) return []
    return schoolData ? schoolActivityEntries(schoolData) : null
  }, [schoolKey, schoolData])
  const coursesById = useMemo(() => new Map(courses?.map((course, index) => [course.courseId, { course, index }])), [courses])
  const activitiesById = useMemo(() => new Map(personalActivities?.map((activity, index) => [activity.activityId, { activity, index }])), [personalActivities])
  const currentActivities = category === 'school' ? schoolActivities : personalActivities
  const recent = currentActivities?.reduce<LearningActivity | undefined>((previous, activity) =>
    activity.status === 'open' && (!previous || activity.createdAt > previous.createdAt) ? activity : previous, undefined)
  const sourceKey = category === 'school' ? schoolKey : personalKey
  const error = category === 'school' ? courseError : personalError
  const selectedCourse = courses?.find(course => course.courseId === selectedCourseId)
  const navigation = useHomeCourseNavigation(selectedCourseId,
    category === 'school' ? courses !== null || !!courseError : personalActivities !== null || !!personalError, onOpenCourse)
  const count = selectedCourseId ? selectedCourse ? `${selectedCourse.tasks.length} 个任务` : ''
    : category === 'school' && courses ? `${courses.length} 门`
      : category === 'personal' && personalActivities ? `${personalActivities.length} 个活动` : ''
  const assignedTaskCount = courses?.reduce((total, course) => total + course.tasks.length, 0)

  return <div className="content home-page product-home">
    <HomeIntro title={<>{greeting}，{accountName}</>} date={<span className="product-home-date">{notifications}<span>{now.getMonth() + 1} 月 {now.getDate()} 日</span></span>} />
    <DashboardSection data={dashboardData ?? (demoStatistics ? demoDashboard : {})}
      tasks={dashboardTasks !== undefined ? dashboardTasks : demoStatistics ? demoTasks : null}
      taskCount={demoStatistics ? assignedTaskCount : undefined} now={now} layout={layout} onLayoutChange={changeLayout} includeLayoutTemplates={includeLayoutTemplates}
      periodLabel={dashboardPeriodLabel ?? (demoStatistics ? '演示统计' : '学习概览')}
      periodTitle={dashboardPeriodTitle ?? (demoStatistics ? '完成率、学习时长等为演示数据，课程和任务入口来自真实服务' : undefined)}
      taskCountLabel={demoStatistics && assignedTaskCount !== undefined ? `真实分配 ${assignedTaskCount} 个任务` : undefined}
      editHint={demoStatistics ? '编辑模式：点卡片右上角 ✕ 移出看板；下方托盘可添加其他组件。排布会自动记住。' : '添加或移出看板组件；暂无统计的数据会显示空态。'}
      continueSlot={recent ? <ContinueTaskCard tag="继续学习" title={(projectTitles[recent.activityId] || activityTitle(recent))}
        description={recent.goal && recent.goal !== (projectTitles[recent.activityId] || activityTitle(recent)) ? recent.goal : undefined}
        meta="最近创建的进行中活动" metaClassName="db-side" action="继续学习"
        onOpen={() => onOpenActivity(recent.activityId, sourceKey!)} onOpenIntent={onActivityIntent} /> : <div className="product-home-continue-empty">
          {currentActivities === null
            ? sourceKey && !error ? <HomeStatus kind="loading" message="最近的学习活动" />
              : <EmptyState scale="card" headingLevel={3} title="学习活动尚未加载" description="连上学校或打开本机空间后，这里会显示最近一次学习。" />
            : <EmptyState scale="card" headingLevel={3} title="没有进行中的学习" description="打开任务或学习项目后，最近一次进行中的学习会显示在这里。"
              actions={<button type="button" className="outline" disabled={busy} onClick={onStartConversation}>开始对话</button>} />}
        </div>} />
    <HomeCourseRegion selected={!!selectedCourseId} regionRef={navigation.regionRef}>
      <HomeSectionHeading title={selectedCourseId ? '课程与任务' : '我的课程'} count={error ? '' : count} headingRef={navigation.headingRef} />
      {courseSnapshotAt && <p className="product-home-course-snapshot">
        本机资料 · 上次同步 {new Date(courseSnapshotAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
      </p>}
      {selectedCourseId ? <CourseBreadcrumb title={selectedCourse?.name ?? '课程'} onBack={keyboard => navigation.setCourse(null, keyboard)} />
        : <div className="product-home-categories" role="group" aria-label="课程分类">
        <button type="button" className={category === 'school' ? 'active' : ''} aria-pressed={category === 'school'} onClick={() => setCategory('school')}>学校</button>
        <button type="button" className={category === 'personal' ? 'active' : ''} aria-pressed={category === 'personal'} onClick={() => setCategory('personal')}>个人</button>
      </div>}
      {!sourceKey ? <div className="empty product-home-empty">{category === 'school' ? '尚未绑定学校，绑定后可在这里查看课程。' : '请在本机客户端开始个人学习。'}
        {category === 'school' && onConnectSchool && <button type="button" className="outline" disabled={busy} onClick={onConnectSchool}>连接学校</button>}</div>
        : error ? <EmptyState tone="danger" role="alert" headingLevel={3} icon={<Icon name="danger-triangle" size={24} />}
          title={category === 'school' ? '学校课程没有加载出来' : '个人学习记录没有加载出来'}
          description={category === 'school' ? '读取课程目录时出错了；重试会再读一次。' : '读取个人学习记录时出错了；重试会再读一次。'}
          actions={<button type="button" className="outline" disabled={busy} onClick={onRefresh}>重试</button>} />
        : category === 'school' ? courses === null ? <CourseTilesSkeleton label="正在读取学校课程" />
          : selectedCourseId ? selectedCourse ? <Suspense fallback={<HomeStatus kind="loading" message="课程任务" />}><SchoolCourseTasks key={selectedCourse.courseId} course={selectedCourse} activities={schoolActivities}
              busy={busy} onOpen={onOpenTask} onOpenTaskIntent={onOpenTaskIntent} notices={schoolNotices}
              onOpenActivity={id => onOpenActivity(id, sourceKey, selectedCourse.courseId)}
              onStatus={onActivityStatus && (activity => onActivityStatus(activity, sourceKey))} /></Suspense> : <EmptyState art="locked" headingLevel={3}
              title="这门课程打不开" description="这门课不在你的课程列表里，可能已被撤下或收回资格。"
              actions={<button type="button" className="outline" onClick={() => onOpenCourse(null)}>返回课程列表</button>} />
          : courses.length === 0 ? <EmptyState art="courses" headingLevel={3}
            title="还没有课程" description="学校还没有给你开通课程。开通后会出现在这里。"
            actions={<button type="button" className="outline" onClick={() => setCategory('personal')}>去看个人学习</button>} />
            : <CourseTiles courses={courses.map(course => course.courseId)} toneOf={id => coursesById.get(id)!.index}
              titleOf={id => coursesById.get(id)!.course.name}
              summaryOf={id => `${coursesById.get(id)!.course.tasks.length} 个任务`}
              onOpen={navigation.setCourse} />
          : personalActivities === null ? <CourseTilesSkeleton label="正在读取个人学习" />
            : personalActivities.length === 0 ? <EmptyState headingLevel={3} icon={<Icon name="chat-round-dots" size={24} />}
              title="还没有个人学习活动" description="个人学习不依附课程；在对话里建好学习项目后会收在这里。"
              actions={<button type="button" className="outline" disabled={busy} onClick={onStartConversation}>开始对话</button>} />
              : <CourseTiles courses={personalActivities.map(activity => activity.activityId)} idKind="activity"
                toneOf={id => activitiesById.get(id)!.index}
                titleOf={id => projectTitles[id] || activityTitle(activitiesById.get(id)!.activity)}
                summaryOf={id => activitiesById.get(id)!.activity.status === 'closed' ? '已关闭' : '进行中'}
                actionOf={id => activitiesById.get(id)!.activity.status === 'closed' ? '查看活动' : '继续学习'}
                onOpen={id => onOpenActivity(id, personalKey!)} onOpenIntent={onActivityIntent} />}
    </HomeCourseRegion>
  </div>
}

export default ProductHome
