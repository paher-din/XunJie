import type { ReactNode } from 'react'
import { ShellFrame } from '@xunjie/ui/foundation'
import './teacher-entry-skeleton.css'

export type TeacherEntryView = 'overview' | 'inbox' | 'workbench' | 'components'
export interface TeacherEntryRoute {
  view: TeacherEntryView
  courseId: string | null
}

const overviewRoute: TeacherEntryRoute = { view: 'overview', courseId: null }

/** Read the route before the teacher chunk arrives, so the first painted shell matches the tab. */
export function readTeacherEntryRoute(search?: string): TeacherEntryRoute {
  const params = new URLSearchParams(search ?? (typeof location === 'undefined' ? '' : location.search))
  const view = params.get('teacher')
  return {
    view: params.has('course') ? 'workbench' : view === 'workbench' || view === 'inbox' || view === 'components' ? view : 'overview',
    courseId: params.get('course'),
  }
}

/**
 * 教师端首屏占位：用真实外壳的形状先给出空间感，不渲染任何可读的加载文案。
 * 身份和课程目录都就绪前一直停留在这一层，避免外壳重挂载造成闪烁。
 */
export function TeacherEntrySkeleton({ label = '正在打开教学空间', brandRole = '教师', route = overviewRoute, content }: {
  label?: string; brandRole?: string; route?: TeacherEntryRoute; content?: ReactNode
}) {
  const routeKey = !brandRole ? 'student' : route.courseId ? 'course' : route.view
  return <div className={`teacher-entry teacher-entry--${routeKey}`} role="status" aria-label={label}>
    <div className="teacher-entry-visual" aria-hidden="true">
      <ShellFrame className="product-shell teacher-entry-shell" collapsed={false} immersive={false} brandRole={brandRole}
        navigation={<nav className="side-nav teacher-entry-nav">
          <div className={'teacher-entry-nav-item' + (route.view === 'overview' ? ' is-active' : '')}><span className="teacher-entry-nav-icon" /><span className="teacher-entry-line" style={{ width: 58 }} /></div>
          <div className={'teacher-entry-nav-item' + (route.view === 'inbox' ? ' is-active' : '')}><span className="teacher-entry-nav-icon" /><span className="teacher-entry-line" style={{ width: 46 }} /></div>
          <div className={'teacher-entry-nav-item' + (route.view === 'workbench' ? ' is-active' : '')}><span className="teacher-entry-nav-icon" /><span className="teacher-entry-line" style={{ width: 42 }} /></div>
          <div className={'teacher-entry-nav-item' + (route.view === 'components' ? ' is-active' : '')}><span className="teacher-entry-nav-icon" /><span className="teacher-entry-line" style={{ width: 46 }} /></div>
        </nav>}
        bottom={<div className="side-bottom teacher-entry-bottom">
          <div className="teacher-entry-account"><span className="teacher-entry-avatar" /><span className="teacher-entry-line" style={{ width: 66 }} /></div>
          <span className="teacher-entry-tool"><span /></span>
          <span className="teacher-entry-tool"><span /></span>
        </div>}
        rail={<></>}
        toggle={<></>}>
        {content === undefined ? <TeacherContentSkeleton route={route} /> : content}
      </ShellFrame>
    </div>
  </div>
}

/** 学生入口共用同一套外壳形状，只是不显示教师身份。 */
export function LearningEntrySkeleton({ content }: { content?: ReactNode } = {}) {
  return <TeacherEntrySkeleton label="正在打开学习空间" brandRole="" content={content} />
}

/** 只给区域轮廓和文本行形状；状态语义由外层负责。 */
export function TeacherContentSkeleton({ route = overviewRoute }: { route?: TeacherEntryRoute }) {
  if (route.courseId) return <CourseContentSkeleton />
  if (route.view === 'inbox') return <InboxContentSkeleton />
  if (route.view === 'workbench' || route.view === 'components') return <WorkbenchContentSkeleton />
  return <OverviewContentSkeleton />
}

/** 收件箱同样先给两栏形状：左边留着详情，右边是清单行。 */
function InboxContentSkeleton() {
  return <div className="content content--inbox-workspace" aria-hidden="true">
    <div className="inbox-workspace">
      <section className="inbox-detail" />
      <aside className="inbox-rail">
        <div className="inbox-rail-head">
          <span className="teacher-entry-line" style={{ width: 72 }} />
          <span className="teacher-entry-line teacher-entry-line-title" style={{ width: 46 }} />
        </div>
        <div className="inbox-list">
          {[0, 1, 2, 3, 4].map(row => <div className="inbox-row" key={row}>
            <span className="inbox-row-top">
              <span className="teacher-entry-line" style={{ width: row % 2 ? 132 : 164 }} />
              <span className="teacher-entry-line" style={{ width: 28 }} />
            </span>
            <span className="inbox-row-meta">
              <span className="teacher-entry-line teacher-entry-line-faint" style={{ width: 188 - row * 14 }} />
            </span>
          </div>)}
        </div>
      </aside>
    </div>
  </div>
}

function WorkbenchContentSkeleton() {
  return <div className="content teacher-page teacher-entry-content teacher-entry-content--workbench" aria-hidden="true">
    <section className="teacher-entry-workbench">
      <div className="teacher-entry-workbench-head">
        <span className="teacher-entry-line teacher-entry-line-title teacher-entry-workbench-title" />
        <span className="teacher-entry-chip" />
      </div>
      <div className="course-tiles teacher-entry-tiles">
        {[0, 1, 2].map(index => <div className="course-tile teacher-entry-tile" key={index}>
          <span className="course-cover-ph teacher-entry-cover" aria-hidden="true" />
          <span className="course-tile-body teacher-entry-tile-body">
            <span className="teacher-entry-line teacher-entry-line-title teacher-entry-tile-title" style={{ width: 112 - index * 8 }} />
            <span className="teacher-entry-line teacher-entry-line-faint teacher-entry-tile-summary" style={{ width: 168 - index * 12 }} />
            <span className="teacher-entry-tile-action"><span className="teacher-entry-line teacher-entry-tile-cta" /></span>
          </span>
        </div>)}
      </div>
    </section>
  </div>
}

/** 课程工作区路由在目录返回前先给出标签条、对话区和输入区的形状。 */
function CourseContentSkeleton() {
  return <div className="content teacher-page teacher-page--agent teacher-entry-content teacher-entry-content--course" aria-hidden="true">
    <div className="teacher-entry-coursebar">
      <span className="teacher-entry-course-back" />
      <span className="teacher-entry-course-tab is-active"><span className="teacher-entry-nav-icon" /><span className="teacher-entry-line" style={{ width: 84 }} /></span>
      <span className="teacher-entry-course-tab"><span className="teacher-entry-nav-icon" /><span className="teacher-entry-line" style={{ width: 52 }} /></span>
      <span className="teacher-entry-course-tab"><span className="teacher-entry-nav-icon" /><span className="teacher-entry-line" style={{ width: 52 }} /></span>
      <span className="teacher-entry-course-tab"><span className="teacher-entry-nav-icon" /><span className="teacher-entry-line" style={{ width: 44 }} /></span>
    </div>
    <div className="teacher-entry-thread">
      {[0, 1, 2, 3].map(index => <div className="teacher-entry-message" key={index}>
        <span className="teacher-entry-line teacher-entry-line-title" style={{ width: index % 2 ? 92 : 140 }} />
        <span className="teacher-entry-line" style={{ width: index % 2 ? 260 : 420 }} />
        {index === 0 && <span className="teacher-entry-line" style={{ width: 360 }} />}
      </div>)}
    </div>
    <div className="teacher-entry-composer"><span className="teacher-entry-line" style={{ width: 180 }} /></div>
  </div>
}

function OverviewContentSkeleton() {
  return <div className="content teacher-page teacher-page--overview teacher-entry-content teacher-entry-content--overview" aria-hidden="true">
    <section className="teacher-entry-summary">
      <div className="teacher-entry-panel teacher-entry-panel-pulse">
        <div className="teacher-entry-panel-head">
          <span className="teacher-entry-line teacher-entry-line-title" style={{ width: 92 }} />
          <div className="teacher-entry-legend">
            {[32, 32, 32, 32].map((width, index) => <span className="teacher-entry-line" key={index} style={{ width }} />)}
          </div>
        </div>
        {[0, 1, 2].map(row => <div className="teacher-entry-pulse-row" key={row}>
          <div className="teacher-entry-row-copy">
            <span className="teacher-entry-line" style={{ width: row === 1 ? 138 : 164 }} />
            <span className="teacher-entry-line teacher-entry-line-faint" style={{ width: row === 1 ? 96 : 118 }} />
          </div>
          <span className="teacher-entry-meter" />
          <span className="teacher-entry-line" style={{ width: 42 }} />
        </div>)}
      </div>
      <div className="teacher-entry-panel teacher-entry-panel-rhythm">
        <div className="teacher-entry-panel-head">
          <span className="teacher-entry-line teacher-entry-line-title" style={{ width: 76 }} />
        </div>
        <div className="teacher-entry-rhythm">
          <span className="teacher-entry-ring" />
          <div className="teacher-entry-bars">
            <span className="teacher-entry-bar" style={{ height: 40 }} />
            <span className="teacher-entry-bar" style={{ height: 64 }} />
            <span className="teacher-entry-bar" style={{ height: 52 }} />
          </div>
        </div>
      </div>
    </section>
    <section className="teacher-entry-panel teacher-entry-panel-inbox">
      <div className="teacher-entry-panel-head">
        <span className="teacher-entry-line teacher-entry-line-title" style={{ width: 64 }} />
        <span className="teacher-entry-line" style={{ width: 184 }} />
      </div>
      {[0, 1, 2].map(row => <div className="teacher-entry-inbox-row" key={row}>
        <div className="teacher-entry-row-copy">
          <span className="teacher-entry-line" style={{ width: row === 1 ? 212 : 178 }} />
          <span className="teacher-entry-line teacher-entry-line-faint" style={{ width: 102 }} />
        </div>
        <span className="teacher-entry-line" style={{ width: 88 }} />
        <span className="teacher-entry-line" style={{ width: 52 }} />
      </div>)}
    </section>
  </div>
}
