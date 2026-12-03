import type { CourseTask } from '@xunjie/contracts/courses'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { progressPercent } from '../lib/tasks'

export const taskFilters = ['全部', '进行中', '未开始', '已提交', '已关闭'] as const
type TaskStatus = Exclude<(typeof taskFilters)[number], '全部'>

export interface CourseTaskSelection {
  courseId: string
  courseName: string
  task: CourseTask
  releaseId: string
}

function preferActivity(candidate: LearningActivity, current?: LearningActivity) {
  if (!current) return true
  if (candidate.status !== current.status) return candidate.status === 'open'
  return candidate.createdAt > current.createdAt
}

/** Repeated starts of a fixed release share a home entry. Distinct releases and personal activities keep their identities. */
export function schoolActivityEntries(activities: LearningActivity[]) {
  const entries = new Map<string, LearningActivity>()
  for (const activity of activities) {
    if (activity.purpose === 'preview' || activity.identity.kind !== 'school') continue
    const { course, identity } = activity
    const key = course
      ? JSON.stringify([identity.environmentId, identity.spaceId, identity.principalId, course.courseId, course.taskId, course.releaseId])
      : activity.activityId
    if (preferActivity(activity, entries.get(key))) entries.set(key, activity)
  }
  return [...entries.values()]
}

export function courseTaskEntry(activities: LearningActivity[] | null, courseId: string, taskId: string, releaseIds: string[]): {
  activity?: LearningActivity; status?: TaskStatus; action: string
} {
  let match: LearningActivity | undefined
  for (const activity of activities ?? []) {
    const binding = activity.course
    if (activity.purpose === 'preview' || binding?.courseId !== courseId || binding.taskId !== taskId
      || !releaseIds.includes(binding.releaseId)) continue
    if (preferActivity(activity, match)) match = activity
  }
  if (!match) return { status: activities ? '未开始' : undefined, action: '开始任务' }
  return match.status === 'open' ? { activity: match, status: '进行中', action: '继续任务' }
    : { activity: match, status: '已关闭', action: '查看活动' }
}

export function courseReleaseDate(value: string) {
  return new Date(value).toLocaleDateString('zh-CN')
}

export function courseTaskProgress(total: number, completedObjectives?: readonly number[]) {
  if (!total) return
  const completed = [...new Set(completedObjectives)].filter(index => Number.isInteger(index) && index >= 0 && index < total).length
  return {
    label: `任务进度 · 已勾选 ${completed}/${total} 项`,
    percent: progressPercent({ stepsDone: completed, stepsTotal: total }),
    done: completed === total,
  }
}
