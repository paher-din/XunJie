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

const studentProfileTextSchema = z.object({
  markdown: z.string(),
  version: z.number().int().positive(),
  courseName: z.string(),
  submissionLabel: z.string(),
}).strict();
export const studentProfilesViewSchema = z.object({
  platform: studentProfileTextSchema.nullable(),
  courses: z.array(studentProfileTextSchema.extend({ courseId: z.uuid() })),
}).strict();
export type StudentProfilesView = z.infer<typeof studentProfilesViewSchema>;
export const studentProfileTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('platform') }).strict(),
  z.object({ kind: z.literal('course'), courseId: z.uuid() }).strict(),
]);
export type StudentProfileTarget = z.infer<typeof studentProfileTargetSchema>;
export const studentProfileHistoryVersionSchema = z.object({
  version: z.number().int().positive(),
  submissionLabel: z.string(),
  courseName: z.string(),
  publishedAt: z.iso.datetime().nullable(),
  studentMarkdown: z.string().trim().min(1),
  professionalMarkdown: z.string().trim().min(1).nullable(),
}).strict();
export const studentProfileHistorySchema = z.object({
  target: studentProfileTargetSchema,
  latestVersion: z.number().int().positive(),
  effectiveVersion: z.number().int().positive(),
  versions: z.array(studentProfileHistoryVersionSchema).min(1),
}).strict();
export type StudentProfileHistory = z.infer<typeof studentProfileHistorySchema>;
export const studentProfileRestoreInputSchema = z.object({
  requestId: z.uuid(),
  target: studentProfileTargetSchema,
  version: z.number().int().positive(),
}).strict();
export type StudentProfileRestoreInput = z.infer<typeof studentProfileRestoreInputSchema>;
export const studentProfileRestoreResultSchema = z.object({
  requestId: z.uuid(),
  target: studentProfileTargetSchema,
  restoredVersion: z.number().int().positive(),
  latestVersion: z.number().int().positive(),
  effectiveVersion: z.number().int().positive(),
  restoredAt: z.iso.datetime(),
}).strict();
export type StudentProfileRestoreResult = z.infer<typeof studentProfileRestoreResultSchema>;

const profileEvidenceSchema = z.string().trim().min(1).max(500).refine(value =>
  /^[\[［【][^\]］】\r\n]*\d+\s*[\/／]\s*L\d+[^\]］】\r\n]*[\]］】]$/u.test(value),
  'Agent profile evidence must point to a submission learning entry');
export const studentAgentProfileSchema = z.object({
  version: z.literal(1),
  summary: z.string().trim().min(1).max(1200),
  observations: z.array(z.object({
    statement: z.string().trim().min(1).max(600),
    conditions: z.string().trim().min(1).max(400),
    basis: z.enum(['observed', 'needs-confirmation']),
    evidence: z.array(profileEvidenceSchema).min(1).max(6),
  }).strict()).max(12),
  guidance: z.array(z.object({
    trigger: z.string().trim().min(1).max(400),
    action: z.string().trim().min(1).max(600),
    evidence: z.array(profileEvidenceSchema).min(1).max(6),
    avoid: z.string().trim().min(1).max(400).optional(),
  }).strict()).max(8),
}).strict();
export type StudentAgentProfile = z.infer<typeof studentAgentProfileSchema>;

export interface StudentProfileDocument {
  student: string;
  agent: string;
}

const professionalHeading = '# 专业版';
const studentHeading = /^# 学生可见版[ \t]*\r?$/m;

export const studentAgentObservationsHeading = '## 学习观察';
export const studentAgentGuidanceHeading = '## 教学参考';
export const studentAgentNoObservations = '暂无有依据的学习观察。';
export const studentAgentNoGuidance = '暂无有依据的教学建议。';
export const professionalProfileWithoutEvidence = `## 学习证据不足\n\n${studentAgentNoObservations}`;
export const platformProfileDimensions = ['代码实现', '逻辑推理', '验证能力'] as const;
export const platformDimensionWithoutEvidence = '现有记录不足以判断这一项。';
const markdownProfileReference = /\[(?:[^\[\]\n]+[ \t])?(?:本机)?\d{3,}\s*\/\s*L\d+(?:\s*[-–—~～至]\s*L?\d+)?\]/u;

export function isThemedProfessionalProfile(value: string) {
  if (value.length > 14_000) return false;
  const text = value.trim().replace(/\r\n/g, '\n');
  if (text === professionalProfileWithoutEvidence) return true;
  const sections = text.split(/(?=^#{1,6}[ \t])/m);
  const fixedPlatformSections = platformProfileDimensions.every((title, index) => sections[index]?.split('\n', 1)[0]?.trimEnd() === `## ${title}`);
  const headings = new Set<string>();
  return sections.every((section, index) => {
    const [line, ...body] = section.split('\n');
    const title = /^##[ \t]+(.+)$/.exec(line ?? '')?.[1]?.trim();
    if (!title || /^(?:专业版|学生可见版|学习证据不足|学习观察|教学参考)$/u.test(title) || headings.has(title)) return false;
    headings.add(title);
    const content = body.join('\n').trim();
    return markdownProfileReference.test(content)
      || (fixedPlatformSections && index < platformProfileDimensions.length && content === platformDimensionWithoutEvidence);
  });
}

export function isStudentAgentMarkdown(value: string) {
  if (isThemedProfessionalProfile(value)) return true;
  if (value.length > 14_000) return false;
  const sections = value.trim().split(/(?=^#{1,6}[ \t])/m);
  return sections.length === 2 && [
    [studentAgentObservationsHeading, studentAgentNoObservations],
    [studentAgentGuidanceHeading, studentAgentNoGuidance],
  ].every(([heading, empty], index) => {
    const [title, ...body] = sections[index]!.trim().split(/\r?\n/);
    const items = body.map(line => line.trim()).filter(Boolean);
    return title === heading && (items.length === 1 && items[0] === empty || items.length > 0
      && items.every(item => item.startsWith('- ') && markdownProfileReference.test(item)));
  });
}

export function composeStudentProfileDocument({ agent, student }: StudentProfileDocument) {
  return `${professionalHeading}\n\n${agent.trim()}\n\n# 学生可见版\n\n${student.trim()}`;
}

export function parseStudentProfileDocument(markdown: string): StudentProfileDocument | null {
  const text = markdown.trim();
  if (!text.startsWith(professionalHeading + '\n') && !text.startsWith(professionalHeading + '\r\n')) return null;
  const match = studentHeading.exec(text);
  if (!match) throw new Error('missing student profile section');
  return { agent: text.slice(professionalHeading.length, match.index).trim(),
    student: text.slice(match.index + match[0].length).trim() };
}

export function studentProfileText(markdown: string) {
  const document = parseStudentProfileDocument(markdown);
  if (document) return document.student;
  const start = markdown.search(/<!--\s*XUNJIE_AGENT_PROFILE_START\s*-->/u);
  return (start < 0 ? markdown : markdown.slice(0, start)).trim();
}

export function parseStudentAgentProfile(value: string): StudentAgentProfile {
  return studentAgentProfileSchema.parse(JSON.parse(value));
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
