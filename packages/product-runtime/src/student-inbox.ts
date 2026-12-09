import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { courseInboxSchema, inboxContactsSchema, inboxSendResultSchema, inboxThreadViewSchema,
  type CourseInbox, type InboxContact, type InboxSendResult, type InboxThreadView } from '@xunjie/contracts/course-inbox';
import type { InboxPort } from '@xunjie/agents/student-assistant/tools/inbox-tool';

export interface StudentInboxSchool {
  account(): Promise<{ key: string } | null>;
  list(options?: { rememberCleanup?: boolean }): Promise<Array<{ key: string;
    identity: { environmentId: string; spaceId: string; principalId: string } }>>;
  forward(connectionId: string, route: string, body?: unknown, expectedSubject?: string, search?: string): Promise<unknown>;
}

/** One school inbox, read as either side of the same teacher/student relationship. */
export function createSchoolInbox(client: StudentInboxSchool, side: 'student' | 'teacher'): () => Promise<InboxPort | null> {
  return async () => {
    let current: { key: string } | null;
    try { current = await client.account(); }
    catch (error) { throw asStorage(error); }
    if (!current?.key.startsWith('school:')) return null;
    const connectionId = current.key.slice('school:'.length);
    let listed: Awaited<ReturnType<StudentInboxSchool['list']>>;
    try { listed = await client.list({ rememberCleanup: false }); }
    catch (error) { throw asStorage(error); }
    const identity = listed.find(item => item.key === current!.key)?.identity;
    if (!identity) return null;
    const expectedSubject = [identity.environmentId, identity.spaceId, identity.principalId].join('.');
    const search = side === 'teacher' ? '?role=teacher' : undefined;
    const call = async (route: string, body?: unknown) => {
      try { return await client.forward(connectionId, route, body, expectedSubject, search); }
      catch (error) { throw asStorage(error); }
    };
    return {
      async read(): Promise<CourseInbox> {
        return parse(courseInboxSchema, await call('course-inbox'));
      },
      async markNoticesRead(noticeIds): Promise<CourseInbox> {
        return parse(courseInboxSchema, await call('course-inbox', { action: 'readNotices', noticeIds }));
      },
      async openThread(threadId): Promise<InboxThreadView> {
        return parse(inboxThreadViewSchema, await call('course-inbox', { action: 'openThread', threadId }));
      },
      async send(input): Promise<InboxSendResult> {
        return parse(inboxSendResultSchema, await call('course-inbox', { action: 'send', ...input }));
      },
      async contacts(): Promise<InboxContact[]> {
        return parse(inboxContactsSchema, await call('course-inbox/contacts')).contacts;
      },
    };
  };
}

export function createStudentInbox(client: StudentInboxSchool) {
  return createSchoolInbox(client, 'student');
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new StorageError('corrupt');
  return parsed.data;
}

function asStorage(error: unknown): StorageError {
  if (error instanceof StorageError) return error;
  return new StorageError('unavailable');
}
