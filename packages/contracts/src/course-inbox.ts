import { z } from 'zod';
import { submissionFeedbackSchema } from './school-deliveries.js';

export const INBOX_NOTICE_LIMIT = 300;
/** Students receive releases and feedback. Teachers receive submissions. */
export const inboxNoticeKindSchema = z.enum(['new', 'updated', 'submitted', 'feedback']);
export const inboxNoticeSchema = z.object({
  noticeId: z.uuid(),
  kind: inboxNoticeKindSchema,
  title: z.string().min(1).max(400),
  courseId: z.uuid(),
  courseName: z.string().min(1).max(200),
  taskId: z.uuid(),
  releaseId: z.uuid(),
  submissionId: z.uuid().optional(),
  feedback: submissionFeedbackSchema.optional(),
  studentId: z.uuid().optional(),
  studentName: z.string().min(1).max(200).optional(),
  /** The submission's ordinal for the same student and release. 1 is the first delivery. */
  attempt: z.number().int().min(1).optional(),
  late: z.boolean().optional(),
  at: z.iso.datetime(),
  read: z.boolean(),
}).strict();
export type InboxNotice = z.infer<typeof inboxNoticeSchema>;

/** A conversation with one person of one course; the person is the teacher for a student and the student for a teacher. */
export const inboxThreadSchema = z.object({
  threadId: z.uuid(),
  courseId: z.uuid(),
  courseName: z.string().min(1).max(200),
  personId: z.uuid(),
  personName: z.string().min(1).max(200),
  lastAt: z.iso.datetime(),
  preview: z.string().max(200),
  unread: z.number().int().nonnegative(),
}).strict();
export type InboxThread = z.infer<typeof inboxThreadSchema>;

export const inboxMessageSchema = z.object({
  messageId: z.uuid(),
  authorRole: z.enum(['teacher', 'student']),
  body: z.string().min(1).max(4000),
  createdAt: z.iso.datetime(),
}).strict();
export type InboxMessage = z.infer<typeof inboxMessageSchema>;

/** The people this principal may write to, discovered from the teaching roster. */
export const inboxContactSchema = z.object({
  courseId: z.uuid(),
  courseName: z.string().min(1).max(200),
  personId: z.uuid(),
  personName: z.string().min(1).max(200),
}).strict();
export type InboxContact = z.infer<typeof inboxContactSchema>;

export const courseInboxSchema = z.object({
  role: z.enum(['student', 'teacher']),
  notices: z.array(inboxNoticeSchema).max(INBOX_NOTICE_LIMIT),
  threads: z.array(inboxThreadSchema).max(500),
}).strict();
export type CourseInbox = z.infer<typeof courseInboxSchema>;

export const inboxContactsSchema = z.object({ contacts: z.array(inboxContactSchema).max(2000) }).strict();
export type InboxContacts = z.infer<typeof inboxContactsSchema>;

export const inboxThreadViewSchema = z.object({
  thread: inboxThreadSchema,
  messages: z.array(inboxMessageSchema).max(500),
}).strict();
export type InboxThreadView = z.infer<typeof inboxThreadViewSchema>;

export const inboxSendResultSchema = z.object({
  thread: inboxThreadSchema,
  message: inboxMessageSchema,
}).strict();
export type InboxSendResult = z.infer<typeof inboxSendResultSchema>;

/**
 * `send` names the relationship, never a thread: the conversation is decided by
 * (course, other person, me), so a client cannot pick the wrong one.
 */
export const inboxCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('readNotices'), noticeIds: z.array(z.uuid()).min(1).max(INBOX_NOTICE_LIMIT) }).strict(),
  z.object({ action: z.literal('openThread'), threadId: z.uuid() }).strict(),
  z.object({ action: z.literal('send'), requestId: z.uuid(), courseId: z.uuid(), personId: z.uuid(),
    body: z.string().trim().min(1).max(4000) }).strict(),
]);
export type InboxCommand = z.infer<typeof inboxCommandSchema>;

export const INBOX_MESSAGE_MAX = 4000;
export const INBOX_NOTICE_WINDOW_DAYS = 30;
export const INBOX_SUBMISSION_LIMIT = 200;

export const INBOX_NOTICE_LABELS: Record<InboxNotice['kind'], string> = {
  new: '任务发布', updated: '任务更新', feedback: '教师反馈', submitted: '学生提交',
};
export const INBOX_NOTICE_SEARCH_ALIASES: Record<InboxNotice['kind'], readonly string[]> = {
  new: ['发布', '新任务', '已发布'],
  updated: ['更新', '已更新'],
  feedback: ['反馈', '已反馈', '老师反馈'],
  submitted: ['提交', '已提交', '作业'],
};

export function inboxNoticeKindForQuery(value: string): InboxNotice['kind'] | null {
  const needle = value.trim().toLowerCase();
  if (!needle) return null;
  return (Object.keys(INBOX_NOTICE_LABELS) as InboxNotice['kind'][]).find(kind =>
    [INBOX_NOTICE_LABELS[kind], ...INBOX_NOTICE_SEARCH_ALIASES[kind]].some(alias => alias.toLowerCase() === needle)) ?? null;
}

/** Filter both inbox surfaces without changing the feed or the unread state. */
export function searchCourseInbox(inbox: Pick<CourseInbox, 'role' | 'notices' | 'threads'>, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return { notices: inbox.notices, threads: inbox.threads, kind: null };

  const kind = inboxNoticeKindForQuery(needle);
  const homework = inbox.role === 'student' && needle === '作业';
  // Teacher-side aliases are not category filters on a student feed.
  if (kind && (kind !== 'submitted' || inbox.role === 'teacher' || needle === INBOX_NOTICE_LABELS.submitted)) {
    return { notices: inbox.notices.filter(notice => notice.kind === kind), threads: [], kind };
  }

  const matches = (fields: string[]) => fields.some(value => value.toLowerCase().includes(needle));
  return {
    kind: null,
    notices: inbox.notices.filter(notice => (homework && (notice.kind === 'new' || notice.kind === 'updated'))
      || matches([notice.title, notice.courseName, notice.studentName ?? '',
        INBOX_NOTICE_LABELS[notice.kind], ...INBOX_NOTICE_SEARCH_ALIASES[notice.kind]])),
    threads: inbox.threads.filter(thread => matches([thread.personName, thread.courseName, thread.preview])),
  };
}
