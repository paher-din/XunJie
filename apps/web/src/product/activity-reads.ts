import { standaloneActivitySchema, standaloneHomeActivityListSchema } from '@xunjie/contracts/activity-list'
import type { LearningActivity } from '@xunjie/contracts/learning-data'

let courseContracts: Promise<typeof import('@xunjie/contracts/learning-data')> | undefined
export function loadCourseActivities() {
  return courseContracts ??= import('@xunjie/contracts/learning-data')
}

function hasCourse(value: unknown) {
  return typeof value === 'object' && value !== null && (('course' in value && value.course !== undefined) || 'lessonPreview' in value)
}

export async function parseActivity(value: unknown): Promise<LearningActivity> {
  const schema = hasCourse(value) ? (await loadCourseActivities()).activitySchema : standaloneActivitySchema
  return schema.parse(value)
}

export async function parseActivityList(value: unknown): Promise<{ activities: LearningActivity[]; projectTitles?: Record<string, string> }> {
  // Older owners return an array. Each wire format still goes through its complete validator.
  if (Array.isArray(value)) {
    const schema = value.some(hasCourse) ? (await loadCourseActivities()).activitySchema : standaloneActivitySchema
    return { activities: value.map(item => schema.parse(item)) }
  }
  const includesCourse = value && typeof value === 'object' && 'activities' in value
    && Array.isArray(value.activities) && value.activities.some(hasCourse)
  const schema = includesCourse ? (await loadCourseActivities()).homeActivityListSchema : standaloneHomeActivityListSchema
  return schema.parse(value)
}
