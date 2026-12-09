import { studentProfileText, studentProfilesViewSchema } from '@xunjie/contracts/learning-data'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { learningSubjectRequest } from './learningTransport'

export interface StudentProfilesSource {
  identity: SpaceIdentity
  key: string
  namespace: string
}

export async function readStudentProfiles({ identity, key, namespace }: StudentProfilesSource, signal: AbortSignal) {
  const value = await learningSubjectRequest(identity, key, namespace, 'student-profiles', undefined, 15_000, signal)
  const view = studentProfilesViewSchema.parse(value)
  if (view.platform) view.platform.markdown = studentProfileText(view.platform.markdown)
  for (const course of view.courses) course.markdown = studentProfileText(course.markdown)
  view.courses.sort((left, right) => left.courseName.localeCompare(right.courseName, 'zh-CN'))
  return view
}
