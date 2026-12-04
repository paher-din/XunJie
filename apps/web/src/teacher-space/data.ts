/** Teacher-space data: real school course catalog plus review attachments. */
import { teacherReviewListSchema, type SubmissionFeedback, type TeacherReviewList, type TeacherReviewSource } from '@xunjie/contracts/school-deliveries'
import { fileSizeLabel, previewKind } from '../product/file-preview/file-kind'
import { courseReviewSummarySchema, type CourseReviewSummary } from '@xunjie/contracts/teacher-agent'
import type { SessionSubject } from '../product/agent-sessions'
import { formatBytes } from '../lib/projectFiles'
import { TaskDesignClient, type TaskDraft } from './task-design'
import { warmTaskList } from './task-design-cache'
import { fetchTeacherCatalog, takeTeacherCatalogRequest } from './teacher-catalog-request'

export interface TeacherRelease {
  releaseId: string
  publishedAt: string
  objectives: string[]
}
export interface TeacherTask {
  taskId: string
  title: string
  summary: string
  releases: TeacherRelease[]
}

export interface TeacherCourse {
  courseId: string
  name: string
  tasks: TeacherTask[]
}

export type SubmissionState = 'pending' | 'feedback' | 'revised' | 'done'

export interface SubmissionVersion {
  version: number
  submittedAt: string
  note: string
  artifacts?: TeacherSubmission['artifacts']
  releaseId?: string
  late?: boolean
  review?: SubmissionFeedback
}

export interface TeacherSubmission {
  submissionId: string
  courseId: string
  taskId: string
  studentId: string
  studentName: string
  submittedAt: string
  state: SubmissionState
  version: number
  history: SubmissionVersion[]
  progress: { done: number; total: number } | null
  note: string
  artifacts: { name: string; kind: string; size: string; objectId?: string; submissionId?: string
    mediaType?: string; source?: TeacherReviewSource; evidenceId?: string }[]
  feedback: string
  review?: SubmissionFeedback
}

export interface TeacherDraft {
  draftId: string
  courseId: string
  title: string
  summary: string
  updatedAt: string
  objectives: string[]
}

export interface TeacherStudent {
  studentId: string
  name: string
}

export interface TeacherCatalog {
  available: boolean
  courses: TeacherCourse[]
}

export interface TeacherLatestTask {
  task: TeacherTask
  release: TeacherRelease
}

/** The newest published release is the task the course pulse should describe. */
export function latestTaskOf(course: TeacherCourse): TeacherLatestTask | null {
  let latest: TeacherLatestTask | null = null
  const publishedTime = (release: TeacherRelease | null) => {
    const time = release?.publishedAt ? new Date(release.publishedAt).getTime() : 0
    return Number.isFinite(time) ? time : 0
  }
  for (const task of course.tasks) {
    const release = task.releases.reduce<TeacherRelease | null>((newest, candidate) => {
      if (!newest) return candidate
      return publishedTime(candidate) > publishedTime(newest) ? candidate : newest
    }, null)
    if (!release) continue
    if (!latest || publishedTime(release) > publishedTime(latest.release)) {
      latest = { task, release }
    }
  }
  return latest
}

const catalogCache = new Map<string, Promise<TeacherCatalog>>

/** The school only returns the catalog to a member with course.manage; 403 means "not a teacher". */
export function loadTeacherCatalog(namespace: string, connectionKey: string): Promise<TeacherCatalog> {
  const cacheKey = namespace + ':' + connectionKey
  const cached = catalogCache.get(cacheKey)
  if (cached) return cached
  const request = (takeTeacherCatalogRequest(namespace, connectionKey) ?? fetchTeacherCatalog(namespace, connectionKey)).then(async response => {
    if (response.status === 403) {
      // Permission can be granted while this tab stays open. A denial is not a catalog fact.
      catalogCache.delete(cacheKey)
      return { available: false, courses: [] }
    }
    if (!response.ok) throw new Error('课程目录暂时无法读取。')
    const body = await response.json() as { courses?: unknown }
    return { available: true, courses: parseCourses(body.courses) }
  }).catch(error => {
    catalogCache.delete(cacheKey)
    throw error
  })
  catalogCache.set(cacheKey, request)
  // Only concurrent requests share this promise. A later retry or foreground refresh must
  // hit the current catalog so it can discover a release published elsewhere.
  void request.then(() => catalogCache.delete(cacheKey), () => catalogCache.delete(cacheKey))
  return request
}

function parseCourses(value: unknown): TeacherCourse[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(item => {
    const course = item as { courseId?: unknown; name?: unknown; tasks?: unknown }
    if (typeof course.courseId !== 'string' || typeof course.name !== 'string' || !Array.isArray(course.tasks)) return []
    return [{
      courseId: course.courseId, name: course.name,
      tasks: course.tasks.flatMap(taskValue => {
        const task = taskValue as { taskId?: unknown; title?: unknown; summary?: unknown; releases?: unknown }
        if (typeof task.taskId !== 'string' || typeof task.title !== 'string') return []
        return [{
          taskId: task.taskId, title: task.title, summary: typeof task.summary === 'string' ? task.summary : '',
          releases: Array.isArray(task.releases) ? task.releases.flatMap(releaseValue => {
            const release = releaseValue as { releaseId?: unknown; publishedAt?: unknown; objectives?: unknown }
            if (typeof release.releaseId !== 'string') return []
            return [{
              releaseId: release.releaseId, publishedAt: typeof release.publishedAt === 'string' ? release.publishedAt : '',
              objectives: Array.isArray(release.objectives) ? release.objectives.filter((item): item is string => typeof item === 'string') : [],
            }]
          }) : [],
        }]
      }),
    }]
  })
}

/** Releases are immutable; the newest published release carries the task's current material set. */
export function latestReleaseOf(task: TeacherTask): TeacherRelease | null {
  const publishedTime = (release: TeacherRelease) => {
    const time = release.publishedAt ? new Date(release.publishedAt).getTime() : 0
    return Number.isFinite(time) ? time : 0
  }
  return task.releases.reduce<TeacherRelease | null>((latest, release) => !latest
    || publishedTime(release) > publishedTime(latest) ? release : latest, null)
}

export interface TeacherCohort {
  students: TeacherStudent[]
  submissions: TeacherSubmission[]
  drafts: TeacherDraft[]
  courseSizes: Record<string, number>
}

export function teacherCohort(courses: { courseId: string; summary: CourseReviewSummary; drafts: TaskDraft[] }[]): TeacherCohort {
  const students = new Map<string, TeacherStudent>()
  const submissions: TeacherSubmission[] = []
  const drafts: TeacherDraft[] = []
  const courseSizes: Record<string, number> = {}
  for (const { courseId, summary, drafts: courseDrafts } of courses) {
    courseSizes[courseId] = summary.students.length
    const names = new Map(summary.students.map(student => [student.principalId, student.name]))
    for (const student of summary.students) students.set(student.principalId, { studentId: student.principalId, name: student.name })
    const latest = new Map<string, TeacherSubmission>()
    for (const receipt of summary.receipts) {
      const name = names.get(receipt.studentId)
      if (name === undefined) continue
      const key = receipt.taskId + ':' + receipt.studentId
      const history = latest.get(key)?.history ?? []
      const artifacts = receipt.files.map(file => ({ name: file.name, kind: file.kind, size: file.bytes === null ? '' : formatBytes(file.bytes) }))
      const version = history.length + 1
      const previous = history.at(-1)?.review
      history.push({ version, submittedAt: receipt.receivedAt, note: '', artifacts, review: receipt.feedback })
      latest.set(key, { submissionId: receipt.submissionId, taskId: receipt.taskId, courseId, studentId: receipt.studentId,
        studentName: name, submittedAt: receipt.receivedAt, state: receipt.feedback?.state ?? (previous?.revisionRequested ? 'revised' : 'pending'), version, history,
        progress: null, note: '', artifacts, feedback: receipt.feedback?.text ?? '', review: receipt.feedback })
    }
    submissions.push(...latest.values())
    for (const draft of courseDrafts) drafts.push({ draftId: draft.draftId, courseId, updatedAt: draft.updatedAt,
      title: draft.fields.title, summary: draft.fields.summary, objectives: draft.fields.objectives })
  }
  return { students: [...students.values()], submissions, drafts, courseSizes }
}

const separateReviewReads = new WeakSet<SessionSubject>()

async function readCourseReview(client: TaskDesignClient): Promise<CourseReviewSummary> {
  if (!separateReviewReads.has(client.subject)) {
    try {
      return courseReviewSummarySchema.parse(await client.request({ action: 'courseReview' }))
    } catch (error) {
      // Older schools report an unknown read command as invalid.
      if ((error as { code?: string })?.code !== 'invalid') throw error
    }
  }
  const [roster, queue] = await Promise.all([client.request({ action: 'roster' }), client.request({ action: 'reviewSubmissions' })])
  const students = courseReviewSummarySchema.shape.students.parse(roster)
  const { submissions } = teacherReviewListSchema.parse(queue)
  separateReviewReads.add(client.subject)
  return { students, receipts: submissions.map(row => ({
    submissionId: row.submissionId, studentId: row.studentId, taskId: row.taskId, releaseId: row.releaseId,
    receivedAt: row.submittedAt, feedback: row.feedback,
    files: row.attachments.map(file => ({ name: file.name, kind: file.mediaType, bytes: file.byteLength ?? null })),
  })) }
}

export async function loadTeacherCohort(subject: SessionSubject, courses: TeacherCourse[]) {
  return teacherCohort(await Promise.all(courses.map(async ({ courseId }) => {
    const client = new TaskDesignClient(subject, courseId)
    const [summary, drafts] = await Promise.all([
      readCourseReview(client),
      warmTaskList(subject, courseId),
    ])
    return { courseId, summary, drafts }
  })))
}

export const submissionLabel: Record<SubmissionState, string> = {
  pending: '待审阅', feedback: '已反馈', revised: '待复核', done: '已完成',
}

const attachmentKinds = {
  image: '图片', pdf: 'PDF', docx: 'Word', 'legacy-word': 'Word', presentation: 'PPT', spreadsheet: 'Excel',
  markdown: 'Markdown', html: 'HTML', text: '文本', unsupported: '文件',
}

export function teacherReviewQueue(courseId: string, { submissions }: TeacherReviewList): TeacherSubmission[] {
  const groups = new Map<string, TeacherSubmission>()
  for (const row of submissions) {
    const key = row.taskId + ':' + row.studentId
    const previous = groups.get(key)
    const version = (previous?.version ?? 0) + 1
    const artifacts = row.attachments.map(attachment => ({
      ...attachment, submissionId: row.submissionId,
      kind: attachmentKinds[previewKind(attachment.name, attachment.mediaType)],
      size: attachment.byteLength === undefined ? '' : fileSizeLabel(attachment.byteLength),
    }))
    groups.set(key, {
      courseId, taskId: row.taskId, studentId: row.studentId, studentName: row.studentName,
      submittedAt: row.submittedAt, submissionId: row.submissionId, state: row.feedback?.state ?? (previous?.review?.revisionRequested ? 'revised' : 'pending'), version,
      history: [...(previous?.history ?? []), { version, submittedAt: row.submittedAt, note: '', artifacts,
        releaseId: row.releaseId, late: row.late, review: row.feedback }],
      progress: { done: 0, total: 0 }, note: '', artifacts, feedback: row.feedback?.text ?? '', review: row.feedback,
    })
  }
  return Array.from(groups.values())
}
