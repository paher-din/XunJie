import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { CourseInbox, InboxContact, InboxSendResult, InboxThreadView } from '@xunjie/contracts/course-inbox';

/** One published task the teacher may read. `releases` are immutable and newest last. */
export interface TeacherHomeTask {
  taskId: string; title: string; summary: string;
  releases: readonly { releaseId: string; publishedAt: string; deadlineAt?: string }[];
}
export interface TeacherHomeCourse { courseId: string; name: string; tasks: readonly TeacherHomeTask[] }

/** A submission receipt as the teacher review surface already sees it. */
export interface TeacherHomeSubmission {
  submissionId: string; studentId: string; taskId: string; releaseId: string;
  receivedAt: string; late?: boolean;
  feedback?: { state: string; revision: number; revisionRequested?: boolean; text?: string };
  files: readonly { name: string; kind: string; bytes: number | null }[];
  /** File handles that `attachment` can open; absent when the host only lists names. */
  attachments?: readonly { objectId: string; name: string; mediaType: string; source: 'work' | 'artifact' | 'evidence' | 'resource'; evidenceId?: string }[];
}

export interface TeacherHomeAttachment { objectId: string; name: string; mediaType: string; value: string; encoding?: string }


/**
 * Everything the teacher home scene reads goes through the host. The scene never picks an identity
 * and never reads a school directly, so a revoked course or roster simply stops answering.
 */
export interface TeacherHomePort {
  courses(identity: SpaceIdentity): Promise<readonly TeacherHomeCourse[]>;
  review(identity: SpaceIdentity, courseId: string): Promise<{
    students: readonly { principalId: string; name: string }[];
    receipts: readonly TeacherHomeSubmission[];
  }>;
  reviewSubmissions(identity: SpaceIdentity, courseId: string): Promise<readonly TeacherHomeSubmission[]>;
  attachment(identity: SpaceIdentity, courseId: string, input: {
    submissionId: string; objectId: string; source?: 'work' | 'artifact' | 'evidence' | 'resource'; evidenceId?: string;
  }): Promise<TeacherHomeAttachment>;
  inbox(identity: SpaceIdentity): Promise<CourseInbox>;
  markNoticesRead(identity: SpaceIdentity, noticeIds: string[]): Promise<CourseInbox>;
  openThread(identity: SpaceIdentity, threadId: string): Promise<InboxThreadView>;
  contacts(identity: SpaceIdentity): Promise<readonly InboxContact[]>;
  send(identity: SpaceIdentity, input: { requestId: string; courseId: string; personId: string; body: string }): Promise<InboxSendResult>;
}
