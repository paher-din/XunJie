import { StorageError } from '@xunjie/storage';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { INBOX_NOTICE_WINDOW_DAYS, INBOX_SUBMISSION_LIMIT } from '@xunjie/contracts/course-inbox';
import type { createCourses } from '@xunjie/learning-space';

export type InboxSide = 'teacher' | 'student';
type Courses = ReturnType<typeof createCourses>;

/** The parts of a learning-data owner this composition needs; absent on a runtime without submissions. */
export interface InboxDeliveries {
  teacherSubmissionFeed(identity: SpaceIdentity, input: { courseIds: string[]; sinceDays: number; limit: number }): Promise<{
    submissionId: string; courseId: string; taskId: string; releaseId: string; studentId: string;
    receivedAt: string; late: boolean; read: boolean; attempt: number }[]>;
  markSubmissionNoticesRead(identity: SpaceIdentity, submissionIds: string[]): Promise<void>;
}

/**
 * The inbox is one surface over two owners: courses hold publications, conversations and their read marks,
 * learning-data holds submissions and theirs. This composition is the only place both are visible.
 */
export function createCourseInbox(options: {
  courses: Courses;
  learning?: { schoolDeliveries: InboxDeliveries };
  teacherCatalog?(identity: SpaceIdentity): Promise<{ courses: readonly { courseId: string; name: string }[] }>;
}) {
  const { courses, learning } = options;

  async function teacherNotices(identity: SpaceIdentity, days: number, limit: number) {
    if (!learning) throw new StorageError('unavailable');
    if (!options.teacherCatalog) throw new StorageError('forbidden');
    const catalog = await options.teacherCatalog(identity);
    const feed = await learning.schoolDeliveries.teacherSubmissionFeed(identity, {
      courseIds: catalog.courses.map(course => course.courseId), sinceDays: days, limit });
    if (!feed.length) return { notices: [] };
    const facts = await courses.inbox.releaseFacts(identity, [...new Set(feed.map(item => item.releaseId))]);
    const names = await courses.teacherPublications.names(identity, [...new Set(feed.map(item => item.studentId))]);
    return { notices: feed.map(item => {
      const fact = facts.get(item.releaseId);
      return { noticeId: item.submissionId, kind: 'submitted' as const,
        title: fact?.title ?? '任务', courseId: item.courseId, courseName: fact?.courseName ?? '课程',
        taskId: item.taskId, releaseId: item.releaseId, submissionId: item.submissionId,
        studentId: item.studentId, studentName: names.get(item.studentId) ?? '学生',
        attempt: item.attempt, late: item.late, at: item.receivedAt, read: item.read };
    }) };
  }

  /** A teacher reads submissions; a student reads publication notices. Neither shape can carry the other's events. */
  async function read(identity: SpaceIdentity, side: InboxSide) {
    const notices = side === 'teacher'
      ? (await teacherNotices(identity, INBOX_NOTICE_WINDOW_DAYS, INBOX_SUBMISSION_LIMIT)).notices
      : (await courses.teacherPublications.notices(identity)).notices;
    const threads = await courses.inbox.threads(identity, side);
    return { role: side, notices, threads };
  }

  async function markNoticesRead(identity: SpaceIdentity, side: InboxSide, noticeIds: string[]) {
    if (side === 'teacher') {
      if (!learning) throw new StorageError('unavailable');
      await learning.schoolDeliveries.markSubmissionNoticesRead(identity, noticeIds);
    } else await courses.teacherPublications.notices(identity, noticeIds);
    return read(identity, side);
  }

  return {
    read,
    markNoticesRead,
    contacts: (identity: SpaceIdentity, side: InboxSide) => courses.inbox.contacts(identity, side),
    openThread: (identity: SpaceIdentity, side: InboxSide, threadId: string) =>
      courses.inbox.openThread(identity, side, threadId),
    send: (identity: SpaceIdentity, side: InboxSide, input: { requestId: string; courseId: string; personId: string; body: string }) =>
      courses.inbox.send(identity, side, input),
  };
}
