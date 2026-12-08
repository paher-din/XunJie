import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import type { Migration, OwnedStorage, OwnedTransaction } from '@xunjie/storage';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { inboxContactSchema, inboxMessageSchema, inboxThreadSchema } from '@xunjie/contracts/course-inbox';
import type { InboxContact, InboxSendResult, InboxThread } from '@xunjie/contracts/course-inbox';

/** Which column of the teaching roster the caller occupies. The roster row is the whole authorization. */
export type InboxSide = 'teacher' | 'student';

const FINGERPRINT_MAX = 200;

export function inboxSendFingerprint(side: InboxSide, courseId: string, personId: string, body: string): string {
  const raw = `inbox-send:${side}:${courseId}:${personId}:${body}`;
  if (raw.length <= FINGERPRINT_MAX) return raw;
  return `inbox-send:${side}:${courseId}:${personId}:${createHash('sha256').update(body).digest('hex')}`;
}

/**
 * A conversation exists only where a teaching relationship exists: the composite foreign key
 * points at the roster triple, so deleting the relationship deletes its conversation too.
 */
export const courseInboxMigration: Migration = { version: 16, name: 'course-conversations', sql: `
  CREATE TABLE course_message_threads (
    thread_id uuid PRIMARY KEY,
    course_id uuid NOT NULL,
    teacher_id uuid NOT NULL,
    student_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(course_id,teacher_id,student_id),
    FOREIGN KEY(course_id,teacher_id,student_id)
      REFERENCES course_teaching_roster(course_id,teacher_id,student_id) ON DELETE CASCADE
  );
  CREATE TABLE course_messages (
    message_id uuid PRIMARY KEY,
    thread_id uuid NOT NULL REFERENCES course_message_threads(thread_id) ON DELETE CASCADE,
    author_role text NOT NULL CHECK(author_role IN ('teacher','student')),
    body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 4000),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX course_messages_by_thread ON course_messages(thread_id,created_at);
  CREATE TABLE course_message_reads (
    thread_id uuid NOT NULL REFERENCES course_message_threads(thread_id) ON DELETE CASCADE,
    principal_id uuid NOT NULL REFERENCES principals(id),
    last_read_at timestamptz NOT NULL,
    PRIMARY KEY(thread_id,principal_id)
  );
` };

const fail = (code: 'forbidden' | 'invalid' | 'missing' | 'corrupt'): never => { throw new StorageError(code); };
const uuid = z.uuid();

/** Shared projection so a thread reads identically in the list, after opening, and after sending. */
const threadProjection = `
  SELECT t.thread_id AS "threadId", t.course_id AS "courseId", c.name AS "courseName",
    person.id AS "personId", person.name AS "personName",
    latest.at AS "lastAt", left(latest.body, 160) AS "preview",
    (SELECT count(*)::int FROM course_messages msg WHERE msg.thread_id=t.thread_id AND msg.author_role<>$3
      AND (seen.last_read_at IS NULL OR msg.created_at>seen.last_read_at)) AS "unread"
  FROM course_message_threads t
  JOIN courses c ON c.course_id=t.course_id
  JOIN principals person ON person.id=CASE WHEN $3::text='teacher' THEN t.student_id ELSE t.teacher_id END
    AND person.space_id=c.space_id
  JOIN LATERAL (SELECT max(m.created_at) AS at, (array_agg(m.body ORDER BY m.created_at DESC))[1] AS body
    FROM course_messages m WHERE m.thread_id=t.thread_id) latest ON latest.at IS NOT NULL
  LEFT JOIN course_message_reads seen ON seen.thread_id=t.thread_id AND seen.principal_id=$2
  WHERE c.space_id=$1 AND (CASE WHEN $3::text='teacher' THEN t.teacher_id ELSE t.student_id END)=$2`;

async function threadRows(storage: OwnedStorage, identity: SpaceIdentity, side: InboxSide, threadId?: string) {
  const { rows } = await storage.read(`${threadProjection}${threadId ? ' AND t.thread_id=$4' : ''}
    ORDER BY latest.at DESC,t.thread_id LIMIT ${threadId ? 1 : 500}`,
  threadId ? [identity.spaceId, identity.principalId, side, threadId] : [identity.spaceId, identity.principalId, side]);
  return rows.map(row => inboxThreadSchema.parse({ ...row,
    lastAt: new Date(row.lastAt as string | Date).toISOString(), unread: Number(row.unread) }));
}

function personIdOf(identity: SpaceIdentity, side: InboxSide, other: string) {
  return side === 'teacher' ? { teacherId: identity.principalId, studentId: other } : { teacherId: other, studentId: identity.principalId };
}

/**
 * Course conversations. No write happens here outside `send` and the read mark that opening sets,
 * and every statement is scoped by the roster triple rather than by a caller-supplied thread id.
 */
export function createCourseInbox(storage: OwnedStorage) {
  async function threads(identity: SpaceIdentity, side: InboxSide): Promise<InboxThread[]> {
    return threadRows(storage, identity, side);
  }

  async function contacts(identity: SpaceIdentity, side: InboxSide): Promise<InboxContact[]> {
    const { rows } = side === 'teacher'
      ? await storage.read(`SELECT r.course_id AS "courseId", c.name AS "courseName",
          r.student_id AS "personId", p.name AS "personName"
        FROM course_teaching_roster r
        JOIN courses c ON c.course_id=r.course_id
        JOIN course_access ca ON ca.course_id=r.course_id AND ca.principal_id=r.student_id AND ca.active
        JOIN memberships m ON m.principal_id=r.student_id AND m.space_id=ca.space_id AND m.active
        JOIN principals p ON p.id=r.student_id AND p.space_id=c.space_id
        WHERE r.teacher_id=$2 AND c.space_id=$1 ORDER BY c.name,p.name,r.student_id LIMIT 2000`,
        [identity.spaceId, identity.principalId])
      : await storage.read(`SELECT r.course_id AS "courseId", c.name AS "courseName",
          r.teacher_id AS "personId", p.name AS "personName"
        FROM course_teaching_roster r
        JOIN courses c ON c.course_id=r.course_id
        JOIN course_teachers t ON t.course_id=r.course_id AND t.teacher_id=r.teacher_id
        JOIN course_access ca ON ca.course_id=r.course_id AND ca.principal_id=r.student_id AND ca.active
        JOIN principals p ON p.id=r.teacher_id AND p.space_id=c.space_id
        WHERE r.student_id=$2 AND c.space_id=$1 ORDER BY c.name,p.name,r.teacher_id LIMIT 2000`,
        [identity.spaceId, identity.principalId]);
    return rows.map(row => inboxContactSchema.parse({ ...row }));
  }

  async function messages(threadId: string) {
    const { rows } = await storage.read(`SELECT * FROM (
      SELECT message_id AS "messageId", author_role AS "authorRole", body, created_at AS "createdAt"
      FROM course_messages WHERE thread_id=$1 ORDER BY created_at DESC,message_id DESC LIMIT 500) recent
      ORDER BY "createdAt","messageId"`, [threadId]);
    return rows.map(row => inboxMessageSchema.parse({ ...row,
      createdAt: new Date(row.createdAt as string | Date).toISOString() }));
  }

  /** Opening a thread is what marks it read; the caller gets the thread and its messages in one round trip. */
  async function openThread(identity: SpaceIdentity, side: InboxSide, threadId: string) {
    uuid.parse(threadId);
    const [thread] = await threadRows(storage, identity, side, threadId);
    if (!thread) fail('missing');
    await storage.request({ requestId: randomUUID(), fingerprint: `inbox-read:${identity.principalId}:${threadId}` }, tx =>
      tx.query(`INSERT INTO course_message_reads(thread_id,principal_id,last_read_at) VALUES($1,$2,clock_timestamp())
        ON CONFLICT(thread_id,principal_id) DO UPDATE SET last_read_at=excluded.last_read_at`, [threadId, identity.principalId])
        .then(() => ({ read: true })));
    return { thread: inboxThreadSchema.parse(thread), messages: await messages(threadId) };
  }

  async function send(identity: SpaceIdentity, side: InboxSide, input: {
    requestId: string; courseId: string; personId: string; body: string;
  }): Promise<InboxSendResult> {
    const { teacherId, studentId } = personIdOf(identity, side, input.personId);
    const { rows: [self] } = await storage.read(`SELECT 1 FROM course_teaching_roster r JOIN courses c ON c.course_id=r.course_id
      WHERE r.course_id=$1 AND r.teacher_id=$2 AND r.student_id=$3 AND c.space_id=$4`,
    [input.courseId, teacherId, studentId, identity.spaceId]);
    if (!self) fail('forbidden');
    const saved = await storage.request({ requestId: input.requestId,
      fingerprint: inboxSendFingerprint(side, input.courseId, input.personId, input.body) }, async tx => {
      const threadId = await ensureThread(tx, input.courseId, teacherId, studentId);
      const { rows: [message] } = await tx.query(`INSERT INTO course_messages(message_id,thread_id,author_role,body)
        VALUES($1,$2,$3,$4) RETURNING message_id AS "messageId",author_role AS "authorRole",body,created_at AS "createdAt"`,
      [randomUUID(), threadId, side, input.body]);
      await tx.query(`INSERT INTO course_message_reads(thread_id,principal_id,last_read_at)
        SELECT $1,$2,created_at FROM course_messages WHERE message_id=$3
        ON CONFLICT(thread_id,principal_id) DO UPDATE SET last_read_at=GREATEST(course_message_reads.last_read_at,excluded.last_read_at)`,
      [threadId, identity.principalId, message!.messageId]);
      return { threadId, message };
    });
    const { threadId, message } = saved.result as { threadId: string; message: Record<string, unknown> };
    const [thread] = await threadRows(storage, identity, side, threadId);
    if (!thread) fail('corrupt');
    return { thread: inboxThreadSchema.parse(thread), message: inboxMessageSchema.parse({ ...message }) };
  }

  async function ensureThread(tx: OwnedTransaction, courseId: string, teacherId: string, studentId: string) {
    const { rows: [existing] } = await tx.query(`SELECT thread_id FROM course_message_threads
      WHERE course_id=$1 AND teacher_id=$2 AND student_id=$3`, [courseId, teacherId, studentId]);
    if (existing) return String(existing.thread_id);
    const threadId = randomUUID();
    await tx.query(`INSERT INTO course_message_threads(thread_id,course_id,teacher_id,student_id)
      VALUES($1,$2,$3,$4) ON CONFLICT(course_id,teacher_id,student_id) DO NOTHING`, [threadId, courseId, teacherId, studentId]);
    const { rows: [created] } = await tx.query(`SELECT thread_id FROM course_message_threads
      WHERE course_id=$1 AND teacher_id=$2 AND student_id=$3`, [courseId, teacherId, studentId]);
    if (!created?.thread_id) fail('missing');
    return String(created!.thread_id);
  }

  /** Release facts for a submission feed: the inbox names the task without reading its body. */
  async function releaseFacts(identity: SpaceIdentity, releaseIds: string[]) {
    if (!releaseIds.length) return new Map<string, { courseId: string; courseName: string; title: string }>();
    const { rows } = await storage.read(`SELECT p.release_id AS "releaseId", p.course_id AS "courseId",
      c.name AS "courseName", COALESCE(r.content->>'taskTitle',t.title) AS title
      FROM teacher_course_publications p JOIN course_releases r USING(release_id)
      JOIN course_tasks t ON t.task_id=p.task_id JOIN courses c ON c.course_id=p.course_id
      WHERE c.space_id=$1 AND p.teacher_id=$2 AND p.release_id=ANY($3::uuid[])`,
    [identity.spaceId, identity.principalId, releaseIds]);
    return new Map(rows.map(row => [String(row.releaseId),
      { courseId: String(row.courseId), courseName: String(row.courseName), title: String(row.title) }]));
  }

  return { threads, contacts, openThread, send, releaseFacts };
}
