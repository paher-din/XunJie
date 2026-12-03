import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MemoryRouter, useInRouterContext } from 'react-router-dom'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { Button, SectionTabs } from '@xunjie/ui/foundation'
import { defaultDashboardLayout } from '@xunjie/ui/dashboard'
import { EmptyState } from '@xunjie/ui/empty'
import { Icon, IconText } from '@xunjie/ui/icons'
import { PromptInput, type PromptAttachment, type PromptModelOption } from '@xunjie/ui/chat'
import { FileTabs, WorkspaceStatusBar } from '@xunjie/ui/workspace'
import { ProductHome } from '../product/ProductHome'
import { ProductShell } from '../components/ProductShell'
import { HomeNavigationProvider } from '../lib/homeCourseNavigation'
import { courseChecklist, type CourseInstructionsContent } from '../product/course-content'
// 演示场景按需加载教师空间：它的课程 Agent 会带进整条对话栈，不能落在主入口包里。
const Overview = lazy(() => import('../teacher-space/TeacherSpace').then(module => ({ default: module.Overview })))
const ReviewPane = lazy(() => import('../teacher-space/TeacherSpace').then(module => ({ default: module.ReviewPane })))
import { storeDesign, storeTaskList } from '../teacher-space/task-design-cache'
import type { TaskDesignClient } from '../teacher-space/task-design'
import type { TeacherSubmission } from '../teacher-space/data'
import { TaskDesignPane } from '../teacher-space/TaskDesignPane'
import { designDraft, demoStudentName, demoSubject, demoTeacherName, studentCourses, studentDashboard,
  studentDashboardTasks, teacherCohortData, teacherCourses } from './demo-data'
import '../product/product.css'
import '../product/course-ui.css'
import '../product/activity-submission.css'
import '../teacher-space/teacher-space.css'
import './first-run-scenes.css'

export type SceneId =
  | 'student-home'
  | 'student-workspace'
  | 'student-submit'
  | 'teacher-overview'
  | 'teacher-design'
  | 'teacher-review'

const SCENE_WIDTH = 1440
const SCENE_HEIGHT = 900
const demoDashboardLayout = defaultDashboardLayout()

/** A real desktop canvas, then one transform to the guide's window. */
function SceneCanvas({ children }: { children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const node = host.current
    if (!node) return
    const measure = () => {
      const box = node.getBoundingClientRect()
      setScale(Math.min(box.width / SCENE_WIDTH, box.height / SCENE_HEIGHT))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return <div ref={host} className="fr-scene-host">
    <div className="fr-scene-canvas" style={{ width: SCENE_WIDTH, height: SCENE_HEIGHT, transform: `translate(-50%, -50%) scale(${scale})` }}>
      {children}
    </div>
  </div>
}

function SceneRouter({ children }: { children: ReactNode }) {
  return useInRouterContext() ? <>{children}</> : <MemoryRouter initialEntries={['/']}>{children}</MemoryRouter>
}

function StudentShell({ children }: { children: ReactNode }) {
  return <ProductShell immersive={false} accountName={demoStudentName} accountSubtitle="学生 · 学习空间" brandRole="学生"
    active="home" onHome={() => {}} onAgent={() => {}} onSettings={() => {}} onProfile={() => {}}>
    {children}
  </ProductShell>
}

const studentActivities = [{
  activityId: '00000000-0000-4000-8000-000000009001', status: 'open', createdAt: '2026-12-03T10:42:00+08:00',
  goal: '完成 4 位 ALU 的进位链与标志位验证',
  identity: { environmentId: '00000000-0000-4000-8000-000000006201', spaceId: '00000000-0000-4000-8000-000000006202', principalId: '00000000-0000-4000-8000-000000006203', kind: 'school', name: '复旦大学' },
  course: { courseId: studentCourses[0]!.courseId, taskId: studentCourses[0]!.tasks[0]!.taskId, releaseId: studentCourses[0]!.tasks[0]!.releases[0]!.releaseId, taskTitle: '设计并验证 4 位 ALU', courseName: '数字逻辑与部件设计' },
}] as unknown as LearningActivity[]

function StudentHome() {
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null)
  return <StudentShell>
    <SceneRouter>
      <HomeNavigationProvider scope="first-run-demo">
        <ProductHome accountName={demoStudentName} personalActivities={[]} schoolActivities={studentActivities}
          schoolKey="school:demo-student-space" personalKey="personal:demo" courses={studentCourses}
          selectedCourseId={selectedCourseId} dashboardKey="xj.first-run.demo.dashboard"
          dashboardData={studentDashboard} dashboardTasks={studentDashboardTasks} dashboardLayout={demoDashboardLayout}
          dashboardPeriodLabel="本学期" dashboardPeriodTitle="按本学期的课程、任务与学习记录汇总" busy={false}
          onOpenActivity={() => {}} onOpenCourse={setSelectedCourseId} onOpenTask={() => {}}
          onStartConversation={() => {}} onRefresh={() => {}} />
      </HomeNavigationProvider>
    </SceneRouter>
  </StudentShell>
}

const demoDetails: CourseInstructionsContent = {
  objectives: [
    '说明 4 位 ALU 的数据通路与进位链',
    '完成 ADD、SUB、AND、OR 四种运算',
    '补齐 Z、C、V 标志位并验证边界输入',
    '提交电路文件与一份可复现的实验记录',
  ],
  requirements: '1. 使用 Logisim 完成 4 位 ALU，支持 ADD、SUB、AND、OR。\n2. 进位与溢出判断必须来自电路本身。\n3. 用 8 组输入覆盖正数、负数、零和边界进位。\n4. 提交电路文件与实验记录。',
  taskContent: '先在设计稿里画出数据通路，说明进位链如何穿过 4 位全加器。搭好电路后，用 8 组输入验证加减法与标志位，并记录一次失败与修正。',
  checklist: [
    { itemId: 'demo-1', text: '说明数据通路与进位链' },
    { itemId: 'demo-2', text: '完成 ADD / SUB 并验证 4 组输入' },
    { itemId: 'demo-3', text: '补齐 Z / C / V 标志位' },
    { itemId: 'demo-4', text: '记录一次失败与修正' },
  ],
}

function CourseInstructions({ completed }: { completed: number[] }) {
  const checklist = courseChecklist(demoDetails)
  return <div className="course-content-main">
    <section className="course-content-section"><h3>学习内容</h3>
      <p className="preserve-lines">{demoDetails.taskContent}</p>
    </section>
    <section className="course-content-section"><h3>学习清单</h3>
      <ul className="course-points course-objectives">
        {checklist.map((item, index) => <li key={item.itemId}>
          <label><input type="checkbox" checked={completed.includes(index)} readOnly /><span>{item.text}</span></label>
        </li>)}
      </ul>
    </section>
    <section className="course-content-section"><h3>任务要求</h3>
      <p className="preserve-lines">{demoDetails.requirements}</p>
    </section>
  </div>
}

const verilogLines: { n: number; parts: [string, string?][] }[] = [
  { n: 1, parts: [['module ', 'kw'], ['alu_4bit (']] },
  { n: 2, parts: [['  input  wire [3:0] a, b,', 'td']] },
  { n: 3, parts: [['  input  wire [2:0] op,', 'td']] },
  { n: 4, parts: [['  output reg  [3:0] y,', 'td']] },
  { n: 5, parts: [['  output reg        z, c, v', 'td']] },
  { n: 6, parts: [[');']] },
  { n: 7, parts: [['']] },
  { n: 8, parts: [['  wire [4:0] sum = {1\'b0, a} + {1\'b0, b};']] },
  { n: 9, parts: [['  wire [4:0] dif = {1\'b0, a} - {1\'b0, b};']] },
  { n: 10, parts: [['']] },
  { n: 11, parts: [['  always @(*) begin', 'kw']] },
  { n: 12, parts: [['    c = 1\'b0; v = 1\'b0;']] },
  { n: 13, parts: [['    case (op)', 'kw']] },
  { n: 14, parts: [['      3\'b000: y = sum[3:0];', 'td']] },
  { n: 15, parts: [['      3\'b001: y = dif[3:0];', 'td']] },
  { n: 16, parts: [['      3\'b010: y = a & b;', 'td']] },
  { n: 17, parts: [['      3\'b011: y = a | b;', 'td']] },
  { n: 18, parts: [['      default: y = 4\'b0000;', 'td']] },
  { n: 19, parts: [['    endcase', 'kw']] },
  { n: 20, parts: [['    z = (y == 4\'b0000);']] },
  { n: 21, parts: [['    c = sum[4];']] },
  { n: 22, parts: [['    v = (a[3] == b[3]) && (y[3] != a[3]);']] },
  { n: 23, parts: [['  end', 'kw']] },
  { n: 24, parts: [['endmodule', 'kw']] },
]

function CodeEditor() {
  return <div className="ws-editor" aria-label="alu_4bit.v 代码">
    {verilogLines.map(line => <div className="ws-editor-row" key={line.n}>
      <span className="ln">{line.n}</span>
      <span className="code">{line.parts.map(([text, kind], index) => kind
        ? <span key={index} className={kind}>{text}</span>
        : <span key={index}>{text}</span>)}</span>
    </div>)}
  </div>
}

const model: PromptModelOption = { id: 'deepseek-flash', name: 'DeepSeek Flash', note: '日常问答', icon: 'chat-round-dots' }

function WorkspaceDetails({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <aside id="activity-details" className="product-task-details" aria-label="目标与要求"
    aria-hidden={open ? undefined : true} inert={open ? undefined : true}>
    <div className="product-task-details-bar">
      <span className="product-task-details-label">目标与要求</span>
      {open && <button type="button" className="product-task-details-collapse" aria-label="收起目标与要求" onClick={onClose}>
        <Icon name="panel-left-close" size={16} variant="linear" tone="neutral" />
      </button>}
    </div>
    <div className="product-task-details-body">
      <header className="product-task-details-heading">
        <h2>设计并验证 4 位 ALU</h2>
        <p className="detail">数字逻辑与部件设计</p>
        <p className="detail">截止 12月20日 23:59</p>
      </header>
      <CourseInstructions completed={[0, 1]} />
    </div>
  </aside>
}

function WorkspaceCodePane() {
  return <div className="ws-center">
    <div className="ws-split-root">
      <div className="ws-pane">
        <div className="ws-pane-body">
          <div className="ws-toolpane">
            <div className="learning-workspace">
              <div className="cw-filestrip">
                <FileTabs files={[{ id: 'alu', name: 'alu_4bit.v' }, { id: 'notes', name: '实验记录.md' }]}
                  activeId="alu" onOpen={() => {}} />
              </div>
              <CodeEditor />
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
}

function WorkspaceDiscussion() {
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<PromptAttachment[]>([
    { id: 'alu', name: 'alu_4bit.v', size: 4280, kind: 'code' },
    { id: 'notes', name: '实验记录.md', size: 6180, kind: 'document' },
  ])
  return <aside className="product-discussion" aria-label="问题与引用" data-open="true">
    <header className="product-discussion-header">
      <h2><Icon name="chat-round-dots" size={17} />与 Agent 对话</h2>
      <Button type="button" variant="outline"><Icon name="close" size={14} />收起对话</Button>
    </header>
    <div className="chat-viewport">
      <div className="chat-wrap">
        <div className="session-conversation">
          <div className="chat-message user"><div className="bubble">第 4 位全加器的进位为什么没有传到 V？</div></div>
          <div className="chat-message agent">
            <div className="agentmark">循阶 Agent</div>
            <p>V 看的是第 3 位符号位有没有被结果改变，不是最高位的进位。先把 a[3]、b[3] 和 y[3] 放进同一张表，再检查你写的 <code>v</code> 表达式：同号相加却得到异号，才是溢出。</p>
            <p className="detail">引用 alu_4bit.v · 第 22 行</p>
          </div>
        </div>
      </div>
    </div>
    <div className="product-discussion-input">
      <div className="activity-prompt-composer">
        <PromptInput value={draft} onChange={setDraft} onSend={() => {}} canSend={!!draft.trim()}
          attachments={attachments} showAttachments onAddFiles={() => {}} onRemoveAttachment={id => setAttachments(items => items.filter(item => item.id !== id))}
          attachmentTitle="添加任务附件" model={model} models={[model]} onModelChange={() => {}}
          effort="标准" efforts={['快速', '标准', '深入']} onEffortChange={() => {}} effortTitle="思考强度"
          sendLabel="发送消息" />
      </div>
    </div>
  </aside>
}

function StudentWorkspace({ modal = false }: { modal?: boolean }) {
  const [tool, setTool] = useState<'work' | 'materials'>('work')
  const [detailsOpen, setDetailsOpen] = useState(true)
  return <div className="ws ws-organized product-workspace" data-scene-workspace>
    <header className="ws-topbar ui-tabs">
      <div className="ui-tabs-leading">
        <button type="button" className="ui-tabs-back" aria-label="返回活动列表"><Icon name="alt-arrow-left" size={16} /></button>
      </div>
      <button type="button" className="ws-topbar-task ui-tab" data-open={detailsOpen ? 'true' : undefined}
        title="设计并验证 4 位 ALU" aria-labelledby="activity-title" aria-expanded={detailsOpen} aria-controls="activity-details"
        onClick={() => setDetailsOpen(value => !value)}>
        <span className="ui-tab-icon" aria-hidden="true"><Icon name="clipboard-check" size={16} tone="neutral" variant="linear" /></span>
        <span id="activity-title" role="heading" aria-level={1} className="ws-topbar-task-name">设计并验证 4 位 ALU</span>
      </button>
      <div className="ws-head-tabs">
        <SectionTabs ariaLabel="工作区工具" activeId={tool} onActivate={id => setTool(id as 'work' | 'materials')} items={[
          { id: 'work', label: '作品', tone: 'blue', icon: <Icon name="code-square" size={16} tone="neutral" variant="linear" /> },
          { id: 'materials', label: '学习资料', tone: 'teal', icon: <Icon name="file-text" size={16} tone="neutral" variant="linear" /> },
        ]} />
      </div>
      <div className="ws-topbar-right">
        <div className="ws-topbar-status">
          <WorkspaceStatusBar closed={false} workLabel="已保存" workDescription="作品已保存到本机（v12）" attention={false} />
        </div>
        <div className="ws-head-utilities">
          <button type="button" className="ws-btn solid">提交作品</button>
          <button type="button" className="ws-btn ghost ws-topbar-ask" title="询问 Agent"><IconText name="chat-round-dots">询问 Agent</IconText></button>
          <button type="button" className="ws-btn ghost" aria-label="活动"><Icon name="menu-dots" size={18} /></button>
        </div>
      </div>
    </header>
    <div className="ws-body">
      <div className="product-task-details-shell" data-open={detailsOpen ? 'true' : 'false'}>
        <WorkspaceDetails open={detailsOpen} onClose={() => setDetailsOpen(false)} />
      </div>
      <WorkspaceCodePane />
      <WorkspaceDiscussion />
    </div>
    {modal && <SubmissionDialog />}
  </div>
}

function SubmissionDialog() {
  return <>
    <div className="xj-confirm-overlay" data-state="open" aria-hidden="true" />
    <div className="xj-confirm-dialog activity-submission-dialog" data-state="open" role="dialog" aria-modal="true" aria-labelledby="demo-submit-title">
      <h2 id="demo-submit-title" className="xj-confirm-title">提交作品</h2>
      <p className="xj-confirm-description">将本次选定的作品版本交给学校。之后的修改不会改变这次提交。</p>
      <section className="activity-submission-section" aria-label="本次提交清单">
        <h3>本次作品</h3>
        <div className="activity-submission-files">
          <details><summary>alu_4bit.v</summary><pre>module alu_4bit (
  input  wire [3:0] a, b,
  input  wire [2:0] op,
  output reg  [3:0] y, z, c, v
);</pre></details>
          <details><summary>实验记录.md</summary><pre># ALU 实验记录

## 8 组输入
| a | b | op | y | Z | C | V |
| 7 | 1 | ADD | 8 | 0 | 1 | 1 |
| -2 | -3 | ADD | -5 | 0 | 0 | 0 |

## 一次失败
最高位进位先接到了 V；改为比较 a[3]、b[3] 与 y[3] 后，溢出判断正确。</pre></details>
        </div>
        <fieldset>
          <legend>附上实验结果</legend>
          <label className="activity-submission-choice activity-submission-result">
            <input type="checkbox" defaultChecked readOnly />
            <span className="activity-submission-result-copy"><strong>8 组输入的真值表</strong><span>ADD / SUB 共 8 组，含 15 + 1 的进位边界</span></span>
            <time dateTime="2026-12-03T10:36:00+08:00">12月3日 10:36</time>
          </label>
          <label className="activity-submission-choice activity-submission-result">
            <input type="checkbox" defaultChecked readOnly />
            <span className="activity-submission-result-copy"><strong>进位链波形</strong><span>第 4 位全加器的 carry 与 sum</span></span>
            <time dateTime="2026-12-03T10:38:00+08:00">12月3日 10:38</time>
          </label>
        </fieldset>
        <Button type="button" variant="primary" className="fr-submit-confirm">确认提交</Button>
      </section>
      <section className="activity-submission-section" aria-label="我的提交记录">
        <header><h3>提交记录</h3><button type="button" className="ws-btn ghost">刷新记录</button></header>
        <EmptyState scale="row" title="还没有提交记录" description="学校确认接收后才会记在这里，按时间从新到旧排。" />
      </section>
      <div className="xj-confirm-actions"><Button type="button" variant="outline">返回作品</Button></div>
    </div>
  </>
}

function TeacherShell({ active, children }: { active: 'overview' | 'workbench'; children: ReactNode }) {
  return <ProductShell immersive={false} brandRole="教师" accountName={demoTeacherName} accountSubtitle="教师 · 教学空间"
    onHome={() => {}} onAgent={() => {}} onSettings={() => {}} onProfile={() => {}}
    navItems={[{ id: 'overview', label: '教学概览', icon: 'home-2', activeIcon: 'home-2' },
      { id: 'inbox', label: '收件箱', icon: 'inbox', activeIcon: 'inbox' },
      { id: 'workbench', label: '工作台', icon: 'workbench', activeIcon: 'workbench' }]}
    onNavItem={() => {}} activeNavItem={active}>
    {children}
  </ProductShell>
}

function TeacherTabs({ active, courseName }: { active: 'review' | 'design'; courseName: string }) {
  const pages = useRef<HTMLDivElement>(null)
  const [glider, setGlider] = useState<{ left: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const node = pages.current
    if (!node) return
    const measure = () => {
      const current = node.querySelector<HTMLElement>('[data-tab-active]')
      if (current) setGlider({ left: Math.round(current.offsetLeft), width: Math.round(current.offsetWidth) })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [active])
  return <header className="t-tabbar">
    <button type="button" className="t-tabbar-back" aria-label="返回课程列表"><Icon name="alt-arrow-left" size={16} /></button>
    <div className="t-tabbar-pages" role="tablist" aria-label="课程工作区" ref={pages}>
      {glider && <span className="t-btab-glider" aria-hidden="true" style={{ width: glider.width, transform: `translateX(${glider.left}px)` }}>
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
      </span>}
      <div className="t-tabbar-course" role="presentation">
        <button type="button" role="tab" className="t-btab t-btab-course" aria-selected={false} tabIndex={-1}>
          <span className="t-tab-icon t-tab-icon-course" aria-hidden="true"><Icon name="course-agent" variant="linear" tone="neutral" size={16} /></span>
          <span className="t-btab-course-name">{courseName}</span>
        </button>
        <button type="button" className="t-tab-toggle" aria-label={`切换课程，当前${courseName}`}><Icon name="alt-arrow-down" size={14} /></button>
      </div>
      <button type="button" role="tab" className="t-btab t-btab-review" aria-selected={active === 'review'} tabIndex={-1}
        data-tab-active={active === 'review' ? '' : undefined}>
        <span className="t-tab-icon t-tab-icon-review" aria-hidden="true"><Icon name="student-review" variant="linear" tone="neutral" size={16} /></span>
        <span className="t-btab-label">作业审阅</span>
      </button>
      <button type="button" role="tab" className="t-btab t-btab-design" aria-selected={active === 'design'} tabIndex={-1}
        data-tab-active={active === 'design' ? '' : undefined}>
        <span className="t-tab-icon t-tab-icon-design" aria-hidden="true"><Icon name="task-design" variant="linear" tone="neutral" size={16} /></span>
        <span className="t-btab-label">任务设计</span>
      </button>
      <button type="button" role="tab" className="t-btab t-btab-library" aria-selected={false} tabIndex={-1}>
        <span className="t-tab-icon t-tab-icon-library" aria-hidden="true"><Icon name="library" variant="linear" tone="neutral" size={16} /></span>
        <span className="t-btab-label">资料库</span>
      </button>
    </div>
  </header>
}

function TeacherOverview() {
  return <TeacherShell active="overview">
    <Suspense fallback={null}><Overview courses={teacherCourses} cohort={teacherCohortData} onCourse={() => {}} onWorkbench={() => {}} /></Suspense>
  </TeacherShell>
}

function TeacherDesign() {
  // Seed the real design cache before TaskDesignPane mounts: the shipped editor then paints
  // from the same snapshot a teacher would see, without reaching a school service.
  useMemo(() => {
    storeTaskList(demoSubject, teacherCourses[0]!.courseId, [designDraft])
    storeDesign(demoSubject, teacherCourses[0]!.courseId, designDraft.draftId, { release: null, draft: designDraft, versions: [] })
  }, [])
  return <TeacherShell active="workbench">
    <div className="content teacher-page content--list-workspace">
      <TeacherTabs active="design" courseName={teacherCourses[0]!.name} />
      <TaskDesignPane course={teacherCourses[0]!} subject={demoSubject} openId={designDraft.draftId}
        onOpen={() => {}} onPublished={() => {}} onDiscuss={() => {}} />
    </div>
  </TeacherShell>
}

function TeacherReview() {
  const course = teacherCourses[0]!
  const extraArtifacts = [
    { name: '真值表.csv', kind: 'CSV', size: '3.8 KB' },
    { name: '波形截图.png', kind: '图片', size: '842 KB' },
  ] as TeacherSubmission['artifacts']
  const submissions = teacherCohortData.submissions
    .filter(item => item.courseId === course.courseId)
    .map(item => {
      const artifacts = [...item.artifacts, ...extraArtifacts.map(artifact => ({ ...artifact, submissionId: item.submissionId }))]
      return {
        ...item,
        artifacts,
        history: item.history.map((version, index) => index === item.history.length - 1 ? { ...version, artifacts } : version),
      }
    })
  return <TeacherShell active="workbench">
    <div className="content teacher-page content--review-workspace">
      <TeacherTabs active="review" courseName={course.name} />
      <Suspense fallback={null}><ReviewPane course={course} submissions={submissions} client={null as unknown as TaskDesignClient}
        initialView="all" onChange={() => {}} onOpenDesign={() => {}} onClearScope={() => {}} /></Suspense>
    </div>
  </TeacherShell>
}

function SceneBody({ id }: { id: SceneId }) {
  switch (id) {
    case 'student-home': return <StudentHome />
    case 'student-workspace': return <StudentWorkspace />
    case 'student-submit': return <StudentWorkspace modal />
    case 'teacher-overview': return <TeacherOverview />
    case 'teacher-design': return <TeacherDesign />
    case 'teacher-review': return <TeacherReview />
  }
}

const sceneAlt: Record<SceneId, string> = {
  'student-home': '学生首页：学习看板、继续学习与我的课程',
  'student-workspace': '学生任务工作区：学习目标、代码文件与右侧 Agent 对话',
  'student-submit': '学生提交作品面板：本次作品、实验结果与确认提交',
  'teacher-overview': '教师教学概览：课程进展、提交与反馈、待处理',
  'teacher-design': '教师任务设计：基本信息、任务要求、学习清单与发布准备',
  'teacher-review': '教师作业审阅：学生提交、作品附件与教师反馈',
}

export function ProductScene({ id }: { id: SceneId }) {
  return <div className="fr-window fr-scene-window" data-scene={id} role="img" aria-label={sceneAlt[id]}>
    <SceneCanvas><SceneBody id={id} /></SceneCanvas>
  </div>
}
