import type { Course, CourseReleaseSummary, CourseTask } from '@xunjie/contracts/courses'
import type { DashboardData, DashboardTask } from '@xunjie/ui/dashboard'
import type { SessionSubject } from '../product/agent-sessions'
import { teacherCohort, type TeacherCourse, type TeacherTask } from '../teacher-space/data'
import type { TaskDraft, TeacherDraftFields } from '../teacher-space/task-design'

/** Stable UUID-shaped ids keep the demo parseable by the same contracts as school data. */
const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`
const digest = (seed: string) => seed.repeat(64).slice(0, 64)

const iso = (month: number, day: number, hour = 9, minute = 0) =>
  `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`

function release(value: number, objectives: string[], publishedAt: string, deadlineAt?: string, submitted?: boolean): CourseReleaseSummary {
  return {
    releaseId: id(value),
    contentDigest: digest(String(value % 9 + 1)),
    objectives,
    publishedAt,
    ...(deadlineAt ? { deadlineAt } : {}),
    ...(submitted ? { submitted: true } : {}),
  }
}

const aluObjectives = [
  '说明 4 位 ALU 的数据通路与进位链',
  '完成 ADD、SUB、AND、OR 四种运算',
  '补齐 Z、C、V 标志位并验证边界输入',
  '提交电路文件与一份可复现的实验记录',
]

const course = (value: number, name: string, tasks: CourseTask[]): Course => ({
  courseId: id(value), name, tasks,
})

const task = (value: number, title: string, summary: string, releases: CourseReleaseSummary[]): CourseTask => ({
  taskId: id(value), title, summary, releases,
})

/** The student home uses the same catalog shape the school returns. */
export const studentCourses: Course[] = [
  course(1100, '数字逻辑与部件设计', [
    task(1101, '设计并验证 4 位 ALU', '把加法、减法、逻辑运算和标志位组织成一条可验证的数据通路。', [
      release(2101, aluObjectives, iso(11, 18), iso(12, 20, 23, 59)),
    ]),
    task(1102, '交通灯状态机', '为带行人请求的路口设计一个可综合的状态机。', [
      release(2102, ['画出状态迁移图', '处理行人请求', '验证全部状态'], iso(11, 25), iso(12, 28, 23, 59)),
    ]),
    task(1103, '组合逻辑译码器', '把二进制输入映射为七段数码管输出，并覆盖全部输入组合。', [
      release(2103, ['完成真值表', '实现译码逻辑', '验证 16 组输入'], iso(11, 4), iso(11, 18, 23, 59), true),
    ]),
  ]),
  course(1200, '程序设计基础', [
    task(1201, '递归与迭代', '用两种方式解决同一问题，比较可读性、栈开销与边界条件。', [
      release(2201, ['识别递归基', '跟踪调用栈', '比较递归与迭代'], iso(11, 21), iso(12, 18, 23, 59)),
    ]),
    task(1202, '校园图书检索系统', '从数据组织到检索，构建一个可用的小系统。', [
      release(2202, ['设计书目结构', '实现关键词检索', '完成一次可用性验收'], iso(11, 12), iso(12, 12, 23, 59)),
    ]),
    task(1203, '个人记账工具', '记录、分类并汇总日常收支。', [
      release(2203, ['完成数据模型', '实现分类汇总', '写出使用说明'], iso(10, 30), iso(11, 24, 23, 59), true),
    ]),
  ]),
  course(1300, '数据结构', [
    task(1301, '排序算法可视化', '让算法的每一步变化都看得见。', [
      release(2301, ['生成输入数据', '记录比较与交换', '呈现最终结果'], iso(11, 16), iso(12, 16, 23, 59)),
    ]),
    task(1302, '迷宫路径探索', '用搜索算法找到出口，并解释搜索过程。', [
      release(2302, ['表示迷宫', '实现搜索', '解释路径'], iso(11, 9), iso(12, 9, 23, 59)),
    ]),
  ]),
]

const taskRows: DashboardTask[] = [
  { name: '设计并验证 4 位 ALU', status: '进行中', lastStudiedAt: iso(12, 2, 21, 18) },
  { name: '递归与迭代', status: '进行中', lastStudiedAt: iso(12, 3, 10, 42) },
  { name: '交通灯状态机', status: '未开始', lastStudiedAt: null },
  { name: '排序算法可视化', status: '未开始', lastStudiedAt: null },
  { name: '组合逻辑译码器', status: '已完成', lastStudiedAt: iso(11, 17, 16, 30) },
  { name: '个人记账工具', status: '已完成', lastStudiedAt: iso(11, 23, 15, 10) },
  { name: '校园图书检索系统', status: '进行中', lastStudiedAt: iso(12, 1, 19, 5) },
  { name: '迷宫路径探索', status: '未开始', lastStudiedAt: null },
]

function activityDays(): DashboardData['activity'] {
  const days: DashboardData['activity'] = []
  const start = new Date(2026, 8, 1)
  const end = new Date(2026, 11, 3)
  let seed = 20260901
  for (const cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)) {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    const r = seed / 4294967296
    const hours = r < 0.33 ? 0 : Number(((r - 0.33) * 3.8 + 0.4).toFixed(1))
    days.push({ date: `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`, hours })
  }
  return days
}

function punchMatrix(): number[][] {
  let seed = 20261203
  return Array.from({ length: 7 }, () => Array.from({ length: 24 }, (_, hour) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    const peak = hour >= 19 && hour <= 23 ? 0.78 : hour >= 14 && hour <= 17 ? 0.42 : 0.05
    return seed / 2147483648 < peak ? Number((((seed / 2147483648) * 1.4) + 0.2).toFixed(1)) : 0
  }))
}

/** Curated learning facts for the first-run scene; never written to product storage. */
export const studentDashboard: DashboardData = {
  semesterStart: '2026-09-01',
  activity: activityDays(),
  compositionTotalHours: 46.8,
  composition: [
    { label: '任务实操', percent: 46, tone: 'a' },
    { label: '问答互动', percent: 22, tone: 'b' },
    { label: '概念学习', percent: 19, tone: 'c' },
    { label: '测验挑战', percent: 13, tone: 'd' },
  ],
  badges: [
    { icon: '初', label: '初次点亮', unlocked: true, tone: 0 },
    { icon: '7', label: '连续 7 天', unlocked: true, tone: 1 },
    { icon: '问', label: '提问达人', unlocked: true, tone: 2 },
    { icon: 'Bug', label: '调试猎手', unlocked: true, tone: 3 },
    { icon: '21', label: '连续 21 天', unlocked: false, tone: 1 },
    { icon: '综', label: '综合项目', unlocked: false, tone: 2 },
    { icon: '师', label: '助人解惑', unlocked: false, tone: 0 },
    { icon: '夜', label: '深夜学者', unlocked: false, tone: 3 },
    { icon: '全', label: '全勤月', unlocked: false, tone: 1 },
  ],
  radar: [
    { axis: '数字逻辑', value: 0.82 },
    { axis: '程序实现', value: 0.74 },
    { axis: '数据结构', value: 0.58 },
    { axis: '调试验证', value: 0.69 },
    { axis: '项目协作', value: 0.46 },
    { axis: '表达复盘', value: 0.53 },
  ],
  milestones: [
    { name: '完成组合逻辑译码器', note: '11月17日 · 已提交', state: 'done' },
    { name: '验证 4 位 ALU 的进位链', note: '12月2日 · 已完成', state: 'done' },
    { name: '补齐 Z / C / V 标志位', note: '进行中 · 当前里程碑', state: 'now' },
    { name: '提交 ALU 实验记录', note: '预计 12月6日', state: 'next' },
    { name: '交通灯状态机', note: '预计 12月中旬', state: 'next' },
    { name: '期末项目：小型处理器', note: '预计 1月上旬', state: 'next' },
  ],
  mastery: [
    { label: '组合逻辑', percent: 88 },
    { label: '时序逻辑', percent: 71 },
    { label: '进位与标志位', percent: 63 },
    { label: '状态机设计', percent: 49 },
    { label: '硬件调试', percent: 42 },
  ],
  xp: { level: 8, total: 1460, today: 90, nextLevelRemaining: 240, nextLevelProgress: 76 },
  punch: punchMatrix(),
}

export const studentDashboardTasks = taskRows

const teacherTask = (value: number, title: string, summary: string, objectives: string[], publishedAt: string): TeacherTask => ({
  taskId: id(value), title, summary,
  releases: [{ releaseId: id(value + 1000), publishedAt, objectives }],
})

export const teacherCourses: TeacherCourse[] = [
  {
    courseId: id(3100), name: '数字逻辑与部件设计', tasks: [
      teacherTask(3101, '设计并验证 4 位 ALU', '把加法、减法、逻辑运算和标志位组织成一条可验证的数据通路。',
        aluObjectives, iso(11, 20, 14, 10)),
      teacherTask(3102, '交通灯状态机', '为带行人请求的路口设计一个可综合的状态机。',
        ['画出状态迁移图', '处理行人请求', '验证全部状态'], iso(11, 12, 9, 30)),
      teacherTask(3103, '实验 3：时序逻辑', '用触发器与计数器完成一个可观察的时序电路。',
        ['理解时钟与复位', '完成计数逻辑', '记录波形'], iso(11, 5, 16, 20)),
    ],
  },
  {
    courseId: id(3200), name: '计算机组成原理', tasks: [
      teacherTask(3201, '单周期 CPU 的数据通路', '从取指到写回，把一条指令走通。',
        ['划分数据通路', '连接控制信号', '验证一条 ADD 指令'], iso(11, 18, 10, 5)),
    ],
  },
  {
    courseId: id(3300), name: '程序设计基础', tasks: [
      teacherTask(3301, '递归与迭代', '用两种方式解决同一问题，比较可读性、栈开销与边界条件。',
        ['识别递归基', '跟踪调用栈', '比较递归与迭代'], iso(11, 15, 15, 40)),
    ],
  },
]

export const teacherCohortData = teacherCohort(teacherCourses.map(course => ({
  courseId: course.courseId,
  summary: { students: [{ principalId: 'demo-student-1', name: '林知远' }, { principalId: 'demo-student-2', name: '周予安' }], receipts: [] },
  drafts: [],
})))

/** A draft that is ready to publish, used by the design scene. */
const designFields: TeacherDraftFields = {
  title: '设计并验证 4 位 ALU',
  summary: '用 4 位行波进位加法器搭出可执行加减运算的 ALU，并补齐 Z、C、V 标志位。先在设计稿中说明数据通路，再用 8 组输入完成验证。',
  requirements: '1. 使用 Logisim 完成 4 位 ALU，支持 ADD、SUB、AND、OR 四种运算。\n2. 进位与溢出判断必须来自电路本身，不能用手工规则代替。\n3. 用 8 组输入覆盖正数、负数、零和边界进位，记录每组结果。\n4. 提交电路文件与一份可复现的实验记录。',
  objectives: [
    '说明数据通路与进位链',
    '完成 ADD / SUB 并验证 4 组输入',
    '补齐 Z / C / V 标志位',
    '记录一次失败与修正',
  ],
  checklist: [
    { itemId: id(4101), text: '说明数据通路与进位链' },
    { itemId: id(4102), text: '完成 ADD / SUB 并验证 4 组输入' },
    { itemId: id(4103), text: '补齐 Z / C / V 标志位' },
    { itemId: id(4104), text: '记录一次失败与修正' },
  ],
  publicMaterials: [],
  assessment: '',
  helpPolicy: { version: 1, questions: 'allowed', scope: 'course', workspaceOps: 'allowed', answers: 'full' },
}

export const designDraft: TaskDraft = {
  draftId: id(5101),
  revision: 4,
  courseId: teacherCourses[0]!.courseId,
  updatedAt: iso(12, 3, 9, 42),
  fields: designFields,
}

export const demoSubject: SessionSubject = {
  identity: {
    environmentId: id(6101), spaceId: id(6102), principalId: id(6103),
    kind: 'school', name: '复旦大学',
  },
  spaceKey: 'school:demo-teacher-space',
  namespace: 'demo',
}

export const demoStudentSubject: SessionSubject = {
  identity: {
    environmentId: id(6201), spaceId: id(6202), principalId: id(6203),
    kind: 'school', name: '复旦大学',
  },
  spaceKey: 'school:demo-student-space',
  namespace: 'demo',
}

export const demoStudentName = '林知远'
export const demoTeacherName = '陈序'
export const demoSchoolName = '复旦大学'
