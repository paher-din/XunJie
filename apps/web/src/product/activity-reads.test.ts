import { expect, it } from 'vitest'
import { activitySchema, homeActivityListSchema } from '@xunjie/contracts/learning-data'
import { parseActivity, parseActivityList } from './activity-reads'

const id = () => crypto.randomUUID()
const environmentId = id()
const activity = {
  activityId: id(), identity: { environmentId, spaceId: id(), principalId: id(), kind: 'personal', name: '本机' },
  target: { environmentId, serviceId: id(), version: 1 }, goal: '阅读', question: '', references: [],
  status: 'open', createdAt: '2026-01-01T00:00:00Z',
}
const course = {
  associationId: id(), courseId: id(), courseName: '课程', taskId: id(), taskTitle: '练习',
  releaseId: id(), contentDigest: 'a'.repeat(64), objectives: ['比较'], requirements: '说明结果',
  materials: [], starterWorks: [], capabilities: [], helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
}

it('reads original arrays and titled home lists using the same wire values as the owner', async () => {
  for (const activities of [[activity], [activity, { ...activity, activityId: id(), course, completedObjectives: [0] }]]) {
    const value = { activities, projectTitles: { [activity.activityId]: '我的项目' } }
    expect(await parseActivityList(activities)).toEqual({ activities: activities.map(item => activitySchema.parse(item)) })
    expect(await parseActivityList(value)).toEqual(homeActivityListSchema.parse(value))
  }
})

it('rejects invalid progress, unexpected fields and malformed course bindings on every read', async () => {
  for (const invalid of [{ ...activity, completedObjectives: [] }, { ...activity, privateNote: 'invalid' },
    { ...activity, course: null }, { ...activity, course, completedObjectives: [1] }]) {
    expect(activitySchema.safeParse(invalid).success).toBe(false)
    await expect(parseActivity(invalid)).rejects.toThrow()
    await expect(parseActivityList([activity, invalid])).rejects.toThrow()
    await expect(parseActivityList({ activities: [invalid], projectTitles: {} })).rejects.toThrow()
  }
})
