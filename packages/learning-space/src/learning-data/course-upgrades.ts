import { createHash } from 'node:crypto';
import { courseActivityBindingSchema, type CourseActivityBinding } from '@xunjie/contracts/courses';
import { activitySchema, type LearningActivity } from '@xunjie/contracts/learning-data';
import { StorageError, type Migration, type OwnedStorage, type OwnedTransaction } from '@xunjie/storage';

export const courseHistoryMigration: Migration = { version: 35, name: 'activity-course-binding-history',
  sql: 'ALTER TABLE activities ADD COLUMN course_history jsonb' };

function transferredChecks(activity: LearningActivity, next: CourseActivityBinding) {
  const previous = activity.course!;
  const from = previous.checklist ?? previous.objectives.map(text => ({ text, itemId: undefined }));
  const to = next.checklist ?? next.objectives.map(text => ({ text, itemId: undefined }));
  const checked = new Set(activity.completedObjectives);
  return to.flatMap((item, index) => {
    const source = from.findIndex(old => old.text === item.text && (old.itemId && item.itemId
      ? old.itemId === item.itemId
      : from.filter(entry => entry.text === item.text).length === 1 && to.filter(entry => entry.text === item.text).length === 1));
    return checked.has(source) ? [index] : [];
  });
}

export function sameTask(left: CourseActivityBinding | undefined, right: CourseActivityBinding | undefined) {
  return !!left && !!right && left.taskId === right.taskId && left.courseId === right.courseId;
}

/** Caller holds the activity row lock. Only official course fields and local checklist indices change. */
export async function replaceCourse(tx: OwnedTransaction, activity: LearningActivity, next: CourseActivityBinding) {
  const previous = activity.course;
  if (!previous || activity.purpose || !sameTask(previous, next) || previous.releaseId === next.releaseId)
    throw new StorageError('identity-conflict');
  const result = activitySchema.parse({ ...activity, goal: next.taskTitle, course: next,
    ...(activity.completedObjectives ? { completedObjectives: transferredChecks(activity, next) } : {}) });
  await tx.query(`UPDATE activities SET body=$2,course_history=coalesce(course_history,'{}'::jsonb) || jsonb_build_object($3::text,$4::jsonb)
    WHERE id=$1`, [activity.activityId, JSON.stringify(result), previous.releaseId, JSON.stringify(previous)]);
  return result;
}

export async function historicalCourse(storage: OwnedStorage, activity: LearningActivity,
  matches: (binding: CourseActivityBinding) => boolean) {
  if (activity.course && matches(activity.course)) return activity;
  const { rows } = await storage.read(`SELECT value FROM activities a CROSS JOIN LATERAL jsonb_each(a.course_history)
    WHERE a.id=$1`, [activity.activityId]);
  for (const row of rows) {
    const course = courseActivityBindingSchema.parse(row.value);
    if (sameTask(activity.course, course) && matches(course)) return { ...activity, course, completedObjectives: undefined };
  }
  throw new StorageError('corrupt');
}

/** Only an acknowledged export permits further official binding changes on the school registration. */
export async function allowRegistrationUpdate(tx: OwnedTransaction, activity: LearningActivity) {
  const i = activity.identity;
  const scopeKey = createHash('sha256').update(JSON.stringify([i.environmentId, i.spaceId, i.principalId])).digest('hex');
  await tx.query(`SELECT set_config('xunjie.study_copy_cleanup',scope_key,true) FROM study_copy_exports
    WHERE scope_key=$1 AND state='acknowledged' FOR SHARE`, [scopeKey]);
}
