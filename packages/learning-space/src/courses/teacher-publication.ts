import { z } from 'zod';
import { StorageError, type Migration, type OwnedStorage, type OwnedTransaction } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import { teacherPublicationSettingsSchema } from '@xunjie/contracts/teacher-agent';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';

export const teacherPublicationMigration: Migration = { version: 14, name: 'teacher-task-publication', sql: `
  ALTER TABLE course_releases ADD COLUMN task_title text;
  UPDATE course_releases r SET task_title=t.title FROM course_tasks t WHERE r.task_id=t.task_id;
  ALTER TABLE teacher_task_drafts ADD COLUMN revision_of uuid REFERENCES course_releases(release_id);
  ALTER TABLE teacher_task_drafts ADD COLUMN author_id uuid REFERENCES principals(id);
  CREATE UNIQUE INDEX teacher_task_revision_author ON teacher_task_drafts(revision_of,author_id) WHERE revision_of IS NOT NULL;
  CREATE TABLE course_teachers (
    course_id uuid NOT NULL REFERENCES courses(course_id), teacher_id uuid NOT NULL REFERENCES principals(id),
    PRIMARY KEY(course_id,teacher_id)
  );
  CREATE TABLE course_teaching_roster (
    course_id uuid NOT NULL REFERENCES courses(course_id), teacher_id uuid NOT NULL REFERENCES principals(id),
    student_id uuid NOT NULL REFERENCES principals(id), joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(course_id,teacher_id,student_id)
  );
  CREATE TABLE teacher_course_publications (
    release_id uuid PRIMARY KEY REFERENCES course_releases(release_id), task_id uuid NOT NULL REFERENCES course_tasks(task_id),
    course_id uuid NOT NULL REFERENCES courses(course_id), teacher_id uuid NOT NULL REFERENCES principals(id),
    previous_release_id uuid REFERENCES course_releases(release_id),
    scope text NOT NULL CHECK(scope IN ('course','selected')), student_ids uuid[] NOT NULL DEFAULT '{}'
  );
  CREATE INDEX teacher_course_publications_by_task ON teacher_course_publications(task_id);
  CREATE TABLE course_release_notice_reads (
    release_id uuid NOT NULL REFERENCES teacher_course_publications(release_id), student_id uuid NOT NULL REFERENCES principals(id),
    PRIMARY KEY(release_id,student_id)
  );
  CREATE TABLE teacher_draft_uploads (
    asset_id uuid PRIMARY KEY, draft_id uuid NOT NULL REFERENCES teacher_task_drafts(draft_id),
    title text NOT NULL, media_type text NOT NULL, byte_length bigint NOT NULL DEFAULT 0, sha256 text
  );
  CREATE TABLE teacher_draft_upload_parts (
    asset_id uuid NOT NULL REFERENCES teacher_draft_uploads(asset_id), part_offset bigint NOT NULL,
    resource_id uuid NOT NULL, PRIMARY KEY(asset_id,part_offset)
  );
` };

export const courseMaterialDedupMigration: Migration = { version: 15, name: 'course-material-content-address', sql: `
  ALTER TABLE course_release_materials ADD COLUMN resource_id uuid;
  UPDATE course_release_materials SET resource_id=material_id WHERE resource_id IS NULL;
  ALTER TABLE course_release_materials ALTER COLUMN resource_id SET NOT NULL;
  CREATE INDEX course_release_materials_resource ON course_release_materials(resource_id);
` };

export type PublicationSettings = z.infer<typeof teacherPublicationSettingsSchema>;
export type TeacherPublication = PublicationSettings & { teacherId: string; previousReleaseId?: string };

const eligible = (publication: string, student: string) => `EXISTS (
  SELECT 1 FROM course_teaching_roster roster
  JOIN course_access access ON access.course_id=roster.course_id AND access.principal_id=roster.student_id AND access.active
  JOIN memberships member ON member.space_id=access.space_id AND member.principal_id=roster.student_id AND member.active
  WHERE roster.course_id=${publication}.course_id AND roster.teacher_id=${publication}.teacher_id AND roster.student_id=${student}
    AND (${publication}.scope='course' OR roster.student_id=ANY(${publication}.student_ids))
)`;

const latestPublication = `SELECT p.* FROM teacher_course_publications p
  JOIN course_releases r ON r.release_id=p.release_id
  WHERE p.task_id=t.task_id ORDER BY r.published_at DESC,r.release_id LIMIT 1`;

export const publicationVisibilityJoin = `LEFT JOIN LATERAL (${latestPublication}) current_publication ON true`;
export const publicationCatalogVisibility =
  `(current_publication.release_id IS NULL OR (r.release_id=current_publication.release_id AND ${eligible('current_publication', '$2')}))`;
export const publicationReadability = `(
  (current_publication.release_id IS NULL OR ${eligible('current_publication', '$2')})
  AND (original.release_id IS NULL OR ${eligible('original', '$2')})
)`;

export function createTeacherPublications(storage: OwnedStorage) {
  async function setRoster(value: unknown) {
    const input = z.strictObject({ requestId: z.uuid(), courseId: z.uuid(), teacherId: z.uuid(),
      studentIds: z.array(z.uuid()), active: z.boolean() }).parse(value);
    return (await storage.request({ requestId: input.requestId, fingerprint: canonicalDigest(input) }, async tx => {
      const { rows: [teacher] } = await tx.query(`SELECT c.space_id FROM courses c JOIN memberships m
        ON m.space_id=c.space_id AND m.principal_id=$2 AND m.active
        JOIN member_permissions p ON p.space_id=c.space_id AND p.principal_id=m.principal_id
          AND p.permission='course.manage' AND p.enabled WHERE c.course_id=$1`, [input.courseId,input.teacherId]);
      if (!teacher) throw new StorageError('missing');
      await tx.query('INSERT INTO course_teachers VALUES($1,$2) ON CONFLICT DO NOTHING', [input.courseId,input.teacherId]);
      if (input.active) {
        const studentIds = [...new Set(input.studentIds)];
        if (studentIds.includes(input.teacherId)) throw new StorageError('invalid');
        const { rows } = await tx.query(`SELECT a.principal_id FROM accounts a JOIN memberships m
          ON m.principal_id=a.principal_id AND m.space_id=$1 AND m.active
          JOIN course_access ca ON ca.principal_id=a.principal_id AND ca.course_id=$2 AND ca.active
          WHERE a.principal_id=ANY($3::uuid[])`, [teacher.space_id,input.courseId,studentIds]);
        if (rows.length !== studentIds.length) throw new StorageError('invalid');
        await tx.query(`INSERT INTO course_teaching_roster(course_id,teacher_id,student_id)
          SELECT $1,$2,student FROM unnest($3::uuid[]) AS student ON CONFLICT DO NOTHING`,
        [input.courseId,input.teacherId,studentIds]);
      } else {
        await tx.query(`DELETE FROM course_teaching_roster WHERE course_id=$1 AND teacher_id=$2 AND student_id=ANY($3::uuid[])`,
        [input.courseId,input.teacherId,input.studentIds]);
      }
      return { courseId: input.courseId, teacherId: input.teacherId, studentIds: input.studentIds, active: input.active };
    })).result;
  }

  async function teaches(identity: SpaceIdentity, courseId: string) {
    const { rows } = await storage.read('SELECT 1 FROM course_teachers WHERE course_id=$1 AND teacher_id=$2',
      [courseId, identity.principalId]);
    return rows.length > 0;
  }

  async function roster(identity: SpaceIdentity, courseId: string, tx?: OwnedTransaction) {
    const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
    const { rows } = await query(`SELECT a.principal_id AS "principalId", p.name
      FROM course_teaching_roster r
      JOIN course_access ca ON ca.course_id=r.course_id AND ca.principal_id=r.student_id AND ca.active
      JOIN memberships m ON m.principal_id=r.student_id AND m.space_id=ca.space_id AND m.active
      JOIN accounts a ON a.principal_id=m.principal_id JOIN principals p ON p.id=a.principal_id
      WHERE r.course_id=$1 AND r.teacher_id=$2 AND m.space_id=$3 ORDER BY p.name,a.principal_id`,
    [courseId, identity.principalId, identity.spaceId]);
    return rows.map(row => ({ principalId: String(row.principalId), name: String(row.name) }));
  }

  async function assertAudience(identity: SpaceIdentity, courseId: string, settings: PublicationSettings, tx?: OwnedTransaction) {
    if (settings.scope === 'course') return !settings.studentIds?.length;
    const students = await roster(identity, courseId, tx);
    const selected = new Set(settings.studentIds);
    return !!selected.size && selected.size === settings.studentIds?.length
      && [...selected].every(id => students.some(student => student.principalId === id));
  }

  async function settings(releaseId: string) {
    const { rows: [row] } = await storage.read('SELECT scope,student_ids,teacher_id FROM teacher_course_publications WHERE release_id=$1',
      [releaseId]);
    return row ? { scope: row.scope as PublicationSettings['scope'], studentIds: row.student_ids as string[],
      teacherId: String(row.teacher_id) } : null;
  }

  async function names(identity: SpaceIdentity, principalIds: string[]) {
    const { rows } = await storage.read('SELECT id,name FROM principals WHERE space_id=$1 AND id=ANY($2::uuid[])',
      [identity.spaceId, principalIds]);
    return new Map(rows.map(row => [String(row.id), String(row.name)]));
  }

  async function publishedReleaseIds(identity: SpaceIdentity, courseId: string) {
    const { rows } = await storage.read('SELECT release_id FROM teacher_course_publications WHERE course_id=$1 AND teacher_id=$2',
      [courseId, identity.principalId]);
    return rows.map(row => String(row.release_id));
  }

  async function allows(principalId: string, releaseId: string, tx?: OwnedTransaction) {
    const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
    const { rows: [row] } = await query(`SELECT ${publicationReadability} AS allowed FROM course_releases r JOIN course_tasks t USING(task_id)
      ${publicationVisibilityJoin}
      LEFT JOIN teacher_course_publications original ON original.release_id=r.release_id
      WHERE r.release_id=$1`, [releaseId, principalId]);
    return row?.allowed === true;
  }

  async function latestEligibleRelease(identity: SpaceIdentity, taskId: string) {
    const { rows: [row] } = await storage.read(`SELECT current_publication.release_id
      FROM course_tasks t JOIN courses c USING(course_id) ${publicationVisibilityJoin}
      WHERE c.space_id=$1 AND t.task_id=$3 AND ${eligible('current_publication', '$2')}`,
    [identity.spaceId,identity.principalId,taskId]);
    return row ? String(row.release_id) : null;
  }

  async function notices(identity: SpaceIdentity, readIds?: string[]) {
    const from = `FROM teacher_course_publications p JOIN course_releases r USING(release_id)
      JOIN course_tasks t ON t.task_id=p.task_id JOIN courses c ON c.course_id=p.course_id
      ${publicationVisibilityJoin}
      JOIN course_teaching_roster roster ON roster.course_id=p.course_id AND roster.teacher_id=p.teacher_id AND roster.student_id=$2
      LEFT JOIN teacher_course_publications previous ON previous.release_id=p.previous_release_id
      LEFT JOIN course_releases old_release ON old_release.release_id=p.previous_release_id`;
    const visible = `c.space_id=$1 AND ${eligible('p', '$2')} AND ${eligible('current_publication', '$2')}`;
    if (readIds?.length) {
      await storage.request({ requestId: `course-notices:${identity.principalId}:${crypto.randomUUID()}`, fingerprint: 'read' }, tx =>
        tx.query(`INSERT INTO course_release_notice_reads(release_id,student_id)
          SELECT p.release_id,$2 ${from} WHERE ${visible} AND p.release_id=ANY($3::uuid[])
          ON CONFLICT DO NOTHING`, [identity.spaceId, identity.principalId, readIds]).then(() => ({ read: true })));
    }
    type NoticeRow = { noticeId: string; releaseId: string; courseId: string; courseName: string; taskId: string;
      title: string; kind: 'new' | 'updated'; at: Date; read: boolean };
    const { rows } = await storage.read<NoticeRow>(`SELECT p.release_id AS "noticeId",p.release_id AS "releaseId",
      p.course_id AS "courseId",c.name AS "courseName",p.task_id AS "taskId",
      COALESCE(r.content->>'taskTitle',t.title) AS title,
      CASE WHEN p.previous_release_id IS NOT NULL AND (
        (roster.joined_at<=old_release.published_at AND ${eligible('previous', '$2')})
        OR EXISTS (SELECT 1 FROM course_activity_associations a WHERE a.task_id=p.task_id AND a.principal_id=$2
          AND a.state='accepted' AND a.created_at<r.published_at)
        OR (previous.release_id IS NULL AND EXISTS (SELECT 1 FROM course_access a WHERE a.course_id=p.course_id
          AND a.principal_id=$2 AND a.active AND a.updated_at<=r.published_at)
          AND roster.joined_at<=r.published_at)
      ) THEN 'updated' ELSE 'new' END AS kind,
      greatest(r.published_at,roster.joined_at) AS "at",
      seen.release_id IS NOT NULL AS read
      ${from}
      LEFT JOIN course_release_notice_reads seen ON seen.release_id=p.release_id AND seen.student_id=$2
      WHERE ${visible} AND (p.release_id=current_publication.release_id OR seen.release_id IS NOT NULL
        OR r.published_at>=roster.joined_at)
      ORDER BY r.published_at DESC,r.release_id`, [identity.spaceId, identity.principalId]);
    return { notices: rows };
  }

  return { teaches, roster, settings, names, publishedReleaseIds, assertAudience, allows, latestEligibleRelease, notices, setRoster };
}
