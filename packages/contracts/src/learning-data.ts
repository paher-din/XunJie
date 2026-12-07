import { z } from 'zod';
import { courseActivityBindingSchema, courseChecklistSchema } from './courses.js';
import { standaloneActivitySchema, standaloneHomeActivityListSchema } from './activity-list.js';
import { componentBindingsSchema } from './components.js';
export { createActivitySchema, type CreateActivity } from './activity-list.js';

/** UTF-8 text preserves original newline separators; binary and component state remain typed. */
export const workFileSchema = z.object({ objectId: z.uuid(), name: z.string().min(1).max(240)
  .refine(name => !name.startsWith('/') && !name.split('/').some(p => !p || p === '.' || p === '..') && !/[\\\x00-\x1f]/.test(name)),
  kind: z.enum(['text', 'code', 'resource', 'state']), contentId: z.uuid(),
  encoding: z.enum(['utf8', 'base64', 'json']), mediaType: z.string().min(1).max(200), value: z.string().max(2000000),
}).strict();
export type WorkFile = z.infer<typeof workFileSchema>;
export const workFilesSchema = z.array(workFileSchema).max(64).refine(files =>
  new Set(files.map(f => f.objectId)).size === files.length && new Set(files.map(f => f.name)).size === files.length
  && files.reduce((n, f) => n + f.value.length, 0) <= 1000000);
export const workViewSchema = z.object({ revision: z.number().int().nonnegative(), files: workFilesSchema }).strict();
export type WorkView = z.infer<typeof workViewSchema>;
export const workSyncSchema = z.object({ requestId: z.uuid(), baseRevision: z.number().int().nonnegative(), files: workFilesSchema }).strict();
export type WorkSync = z.infer<typeof workSyncSchema>;

/** Learning-data owner wire. Course releases and works have their own subsequent contracts. */
const courseObjectiveIndexSchema = z.number().int().min(0).max(19);
export const courseProgressInputSchema = z.object({ requestId: z.uuid(), activityId: z.uuid(),
  objectiveIndex: courseObjectiveIndexSchema, completed: z.boolean() }).strict();

export const activitySchema = standaloneActivitySchema.extend({
  course: courseActivityBindingSchema.optional(),
  lessonPreview: z.strictObject({ courseId: z.uuid(), draftId: z.uuid(), revision: z.number().int().positive(),
    components: componentBindingsSchema, sourceReleases: z.record(z.string(), z.uuid()),
    instructions: z.strictObject({ taskContent: z.string(), requirements: z.string(), objectives: z.array(z.string()), checklist: courseChecklistSchema.optional() }).optional() }).optional(),
  completedObjectives: z.array(courseObjectiveIndexSchema).max(20).refine(indexes => new Set(indexes).size === indexes.length).optional(),
}).refine(activity => {
  const { completedObjectives, course, purpose } = activity;
  return (!activity.lessonPreview || (purpose === 'preview' && !course))
    && (completedObjectives === undefined || (!!course && !purpose && completedObjectives.every(index => index < course.objectives.length)));
});
export type LearningActivity = z.infer<typeof activitySchema>;
export function activityComponentBindings(activity: LearningActivity) {
  return activity.course?.components ?? activity.lessonPreview?.components ?? [];
}

export const homeActivityListSchema = standaloneHomeActivityListSchema.extend({
  activities: z.array(activitySchema),
});

export const courseActivityResultSchema = z.object({ requestId: z.uuid(),
  state: z.enum(['pending', 'accepted', 'rejected']), activity: activitySchema.nullable(),
  error: z.string().nullable() }).strict();
export type CourseActivityResult = z.infer<typeof courseActivityResultSchema>;

/** Conversation visibility is independent of the activity's open/closed lifecycle. */
export const conversationArchiveStateSchema = z.object({ archivedIds: z.array(z.uuid()) }).strict();
export type ConversationArchiveState = z.infer<typeof conversationArchiveStateSchema>;
export const conversationArchiveSetSchema = z.object({ requestId: z.uuid(), activityId: z.uuid(), archived: z.boolean() }).strict();
export type ConversationArchiveSet = z.infer<typeof conversationArchiveSetSchema>;
export const conversationArchiveImportSchema = z.object({ requestId: z.uuid(), activityIds: z.array(z.uuid()) }).strict();
export type ConversationArchiveImport = z.infer<typeof conversationArchiveImportSchema>;

/** Labels and visibility do not change the activity or any teaching records. */
export const conversationHistoryItemSchema = z.object({ activityId: z.uuid(), title: z.string().nullable(),
  pinned: z.boolean(), deleted: z.boolean(), archived: z.boolean() }).strict();
export type ConversationHistoryItem = z.infer<typeof conversationHistoryItemSchema>;
export const conversationHistoryStateSchema = z.object({ items: z.array(conversationHistoryItemSchema) }).strict();
export type ConversationHistoryState = z.infer<typeof conversationHistoryStateSchema>;
export const conversationHistoryUpdateSchema = z.discriminatedUnion('action', [
  z.object({ requestId: z.uuid(), activityId: z.uuid(), action: z.literal('rename'),
    title: z.string().trim().min(1).max(200) }).strict(),
  z.object({ requestId: z.uuid(), activityId: z.uuid(), action: z.literal('pin'), pinned: z.boolean() }).strict(),
  z.object({ requestId: z.uuid(), activityId: z.uuid(), action: z.literal('delete') }).strict(),
]);
export type ConversationHistoryUpdate = z.infer<typeof conversationHistoryUpdateSchema>;
