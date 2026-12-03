// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest'
import { courseReleaseSchema } from '@xunjie/contracts/courses'
import { activitySchema } from '@xunjie/contracts/learning-data'
import { clearOfflineLearning, listOfflineActivities, readOfflineActivity, readOfflineContext, readOfflineRelease,
  writeOfflineActivity, writeOfflineContext, writeOfflineRelease } from './offline-learning-cache'

const identity = {
  environmentId: crypto.randomUUID(),
  spaceId: crypto.randomUUID(),
  principalId: crypto.randomUUID(),
  kind: 'school' as const,
  name: '离线学生',
}
const context = {
  clientNamespace: `xunjie.v1.${crypto.randomUUID()}`,
  profile: 'local',
  deviceOcr: true,
  identities: [{ key: 'school', identity }],
  account: { key: 'school', accountName: '离线学校', schoolName: '离线学校' },
}

beforeEach(() => localStorage.clear())

it('keeps a validated context, activity and release across a cold start', () => {
  const activity = activitySchema.parse({
    activityId: crypto.randomUUID(), identity, target: {
      environmentId: identity.environmentId,
      serviceId: crypto.randomUUID(),
      version: 1,
    },
    goal: '离线阅读', question: '', references: [], status: 'open', createdAt: new Date().toISOString(),
    course: {
      associationId: crypto.randomUUID(), courseId: crypto.randomUUID(), courseName: '课程',
      taskId: crypto.randomUUID(), taskTitle: '任务', releaseId: crypto.randomUUID(),
      contentDigest: 'a'.repeat(64), objectives: ['阅读'], requirements: '阅读材料',
      materials: [], starterWorks: [], capabilities: [],
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
  })
  const release = courseReleaseSchema.parse({
    formatVersion: 1, courseId: activity.course!.courseId, taskId: activity.course!.taskId,
    releaseId: activity.course!.releaseId, contentDigest: activity.course!.contentDigest,
    objectives: ['阅读'], requirements: '阅读材料', materials: [], starterWorks: [], capabilities: [],
    publishedAt: new Date().toISOString(), courseName: '课程', taskTitle: '任务',
    helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
  })

  writeOfflineContext(context)
  writeOfflineActivity(context.clientNamespace, 'school', activity)
  writeOfflineRelease(context.clientNamespace, 'school', identity, release)

  expect(readOfflineContext()).toEqual(context)
  expect(readOfflineActivity(context.clientNamespace, 'school', identity, activity.activityId)).toEqual(activity)
  expect(listOfflineActivities(context.clientNamespace, 'school', identity)).toEqual([activity])
  expect(readOfflineRelease(context.clientNamespace, 'school', identity, release.releaseId)).toEqual(release)
  const other = { ...identity, principalId: crypto.randomUUID() }
  expect(readOfflineActivity(context.clientNamespace, 'school', other, activity.activityId)).toBeNull()
  expect(listOfflineActivities(context.clientNamespace, 'school', other)).toEqual([])
  expect(readOfflineRelease(context.clientNamespace, 'school', other, release.releaseId)).toBeNull()

  localStorage.setItem(`xj.course-catalog.v1:${JSON.stringify([context.clientNamespace, context.identities])}`,
    JSON.stringify({ savedAt: new Date().toISOString(), courses: [] }))

  clearOfflineLearning(context.clientNamespace)
  expect(readOfflineContext()).toBeNull()
  expect(readOfflineActivity(context.clientNamespace, 'school', identity, activity.activityId)).toBeNull()
  expect(readOfflineRelease(context.clientNamespace, 'school', identity, release.releaseId)).toBeNull()
  expect([...Array(localStorage.length)].map((_, index) => localStorage.key(index)))
    .not.toContainEqual(expect.stringContaining(context.clientNamespace))
})

it('ignores damaged snapshots without hiding intact local activities', () => {
  localStorage.setItem('not-an-activity', '{}')
  const namespace = crypto.randomUUID()
  localStorage.setItem(`xj.offline-activity.v1:${encodeURIComponent(namespace)}:school:${crypto.randomUUID()}`, '{bad')
  expect(listOfflineActivities(namespace, 'school', identity)).toEqual([])
})
