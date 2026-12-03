import { afterEach, expect, it, vi } from 'vitest'
import { latestTaskOf, loadTeacherCatalog, teacherCohort, type TeacherCourse } from './data'

afterEach(() => { vi.unstubAllGlobals() })

const release = (releaseId: string, publishedAt: string, objectives = ['目标']) => ({ releaseId, publishedAt, objectives })
const task = (taskId: string, releases = [release('release-' + taskId, '2026-11-20T00:00:00.000Z')]) => ({
  taskId, title: taskId, summary: '', releases,
})
const course = (courseId: string, tasks = [task('task-' + courseId)]): TeacherCourse => ({ courseId, name: courseId, tasks })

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
