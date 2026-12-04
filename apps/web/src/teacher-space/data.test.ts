import { afterEach, expect, it, vi } from 'vitest'
import { latestTaskOf, loadTeacherCatalog, loadTeacherCohort, teacherCohort, type TeacherCourse } from './data'

afterEach(() => { vi.unstubAllGlobals() })

const release = (releaseId: string, publishedAt: string, objectives = ['目标']) => ({ releaseId, publishedAt, objectives })
const task = (taskId: string, releases = [release('release-' + taskId, '2026-11-20T00:00:00.000Z')]) => ({
  taskId, title: taskId, summary: '', releases,
})
const course = (courseId: string, tasks = [task('task-' + courseId)]): TeacherCourse => ({ courseId, name: courseId, tasks })

function schoolSubject() {
  return { namespace: crypto.randomUUID(), spaceKey: 'school:bound', identity: {
    kind: 'school' as const, name: '学校', environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID(),
  } }
}

it('reads the roster and review queue when the school lacks the combined course summary', async () => {
  const subject = schoolSubject(), studentId = crypto.randomUUID(), taskId = crypto.randomUUID(), releaseId = crypto.randomUUID()
  const courses = [course(crypto.randomUUID())]
  const actions: string[] = []
  const review = { text: '保留已发送的评语', revision: 1, state: 'done', revisionRequested: false, reviewedAt: new Date().toISOString() }
  const receipt = { submissionId: crypto.randomUUID(), studentId, studentName: '学生', taskId, releaseId,
    submittedAt: review.reviewedAt, late: false, feedback: review, attachments: [
      { objectId: crypto.randomUUID(), name: '报告.txt', mediaType: 'text/plain', byteLength: 8 },
    ] }
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { command: { action } } = JSON.parse(String(init.body))
    actions.push(action)
    if (action === 'courseReview') return Response.json({ error: 'invalid' }, { status: 400 })
    if (action === 'roster') return Response.json([{ principalId: studentId, name: '学生' }])
    if (action === 'reviewSubmissions') return Response.json({ submissions: [receipt] })
    if (action === 'list') return Response.json([])
    throw new Error('Unexpected action ' + action)
  })
  const cohort = await loadTeacherCohort(subject, courses)
  expect(cohort.courseSizes[courses[0]!.courseId]).toBe(1)
  expect(cohort.submissions).toMatchObject([{ state: 'done', review, feedback: review.text,
    submissionId: receipt.submissionId, artifacts: [{ name: '报告.txt', size: '8 B' }] }])
  await loadTeacherCohort(subject, courses)
  expect(actions.filter(action => action === 'courseReview')).toHaveLength(1)
  expect(actions.filter(action => action === 'reviewSubmissions')).toHaveLength(2)
})

it('keeps a school permission error visible without falling back to other reads', async () => {
  const actions: string[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { command: { action } } = JSON.parse(String(init.body))
    actions.push(action)
    return action === 'list' ? Response.json([]) : Response.json({ error: 'forbidden' }, { status: 403 })
  })
  await expect(loadTeacherCohort(schoolSubject(), [course(crypto.randomUUID())])).rejects.toMatchObject({ code: 'forbidden' })
  expect(actions).not.toContain('roster')
  expect(actions).not.toContain('reviewSubmissions')
})

it('picks the newest usable release across tasks and ignores unreleased or invalid dates', () => {
  expect(latestTaskOf(course('empty', [task('draft', [])]))).toBeNull()
  const older = task('older', [release('old', '2026-11-18T00:00:00.000Z')])
  const invalid = task('invalid', [release('bad', 'not-a-date')])
  const newest = task('newest', [
    release('stale', '2026-11-19T00:00:00.000Z'),
    release('latest', '2026-11-21T00:00:00.000Z'),
  ])
  expect(latestTaskOf(course('mixed', [older, invalid, newest]))).toMatchObject({
    task: { taskId: 'newest' }, release: { releaseId: 'latest' },
  })
  const tie = course('tie', [
    task('first', [release('one', '2026-11-20T00:00:00.000Z')]),
    task('second', [release('two', '2026-11-20T00:00:00.000Z')]),
  ])
  expect(latestTaskOf(tie)).toMatchObject({ task: { taskId: 'first' }, release: { releaseId: 'one' } })
})

it('counts only enrolled students and keeps the actual files of each submitted version', () => {
  const student = { principalId: 'member', name: '本班学生' }
  const receipts = ['第一版.txt', '第二版.txt'].map((name, index) => ({ submissionId: String(index), taskId: 'task',
    studentId: student.principalId, releaseId: 'release', receivedAt: new Date(index).toISOString(),
    files: [{ name, kind: 'text/plain', bytes: 6 }] }))
  const cohort = teacherCohort([
    { courseId: 'course-a', summary: { students: [student], receipts }, drafts: [] },
    { courseId: 'course-b', summary: { students: [], receipts: [] }, drafts: [] },
  ])
  expect(cohort.courseSizes).toEqual({ 'course-a': 1, 'course-b': 0 })
  expect(cohort.students).toEqual([{ studentId: 'member', name: '本班学生' }])
  expect(cohort.drafts).toEqual([])
  expect(cohort.submissions).toHaveLength(1)
  expect(cohort.submissions[0]).toMatchObject({ version: 2, state: 'pending', progress: null,
    artifacts: [{ name: '第二版.txt', size: '6 B' }], history: [{ artifacts: [{ name: '第一版.txt' }] }, { artifacts: [{ name: '第二版.txt' }] }] })
})

it('does not turn a catalog 403 into a session-long denial', async () => {
  const namespace = 'catalog-' + Math.random()
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response('{}', { status: 403 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ courses: [{ courseId: 'c', name: '课程', tasks: [] }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }))
  vi.stubGlobal('fetch', fetchMock)
  await expect(loadTeacherCatalog(namespace, 'school:connection')).resolves.toEqual({ available: false, courses: [] })
  await expect(loadTeacherCatalog(namespace, 'school:connection')).resolves.toMatchObject({ available: true })
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('deduplicates concurrent catalog reads but refreshes a completed read', async () => {
  const namespace = 'catalog-refresh-' + Math.random()
  let release!: (response: Response) => void
  const first = new Promise<Response>(resolve => { release = resolve })
  const fetchMock = vi.fn()
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce(new Response(JSON.stringify({ courses: [
      { courseId: 'c', name: '课程', tasks: [{ taskId: 't', title: '任务', summary: '', releases: [] }] },
    ] }), { status: 200, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchMock)
  const one = loadTeacherCatalog(namespace, 'school:connection')
  const two = loadTeacherCatalog(namespace, 'school:connection')
  expect(fetchMock).toHaveBeenCalledTimes(1)
  release(new Response(JSON.stringify({ courses: [] }), { status: 200, headers: { 'content-type': 'application/json' } }))
  await Promise.all([one, two])
  await expect(loadTeacherCatalog(namespace, 'school:connection')).resolves.toMatchObject({
    courses: [{ tasks: [{ taskId: 't' }] }],
  })
  expect(fetchMock).toHaveBeenCalledTimes(2)
})
