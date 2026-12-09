import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { studentProfileModelSchema } from '@xunjie/contracts/model-connections';
import { StorageError, type Migration, type OwnedStorage, type OwnedTransaction } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import { composeStudentProfileDocument, parseStudentProfileDocument, studentProfileHistorySchema,
  studentProfileRestoreInputSchema, studentProfileRestoreResultSchema, studentProfileTargetSchema, studentProfileText,
  isStudentAgentMarkdown,
  type LearningActivity, type StudentProfileDocument, type StudentProfileHistory, type StudentProfileRestoreResult,
  type StudentProfileTarget, type StudentProfilesView } from '@xunjie/contracts/learning-data';
import { spaceIdentitySchema } from '@xunjie/contracts/spaces';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { schoolSubmissionReceiptSchema } from '@xunjie/contracts/school-deliveries';
import { appendLearningEvents, lockLearningLog, type LearningEvent } from './learning-events.js';

export const studentProfileMigration: Migration = { version: 48, formerVersion: 46, name: 'student-learning-logs-and-profiles', sql: `
  CREATE TABLE learning_log_entries (
    activity_id uuid NOT NULL REFERENCES activities(id), ordinal integer NOT NULL CHECK (ordinal > 0),
    source_key text NOT NULL, markdown text NOT NULL,
    PRIMARY KEY (activity_id, ordinal), UNIQUE (activity_id, source_key)
  );
  CREATE TABLE learning_log_work_heads (
    activity_id uuid NOT NULL REFERENCES activities(id), object_id uuid NOT NULL, content_id uuid NOT NULL, source_text text NOT NULL,
    PRIMARY KEY(activity_id,object_id)
  );
  CREATE TABLE student_profile_cutoffs (
    request_id uuid PRIMARY KEY, activity_id uuid NOT NULL REFERENCES activities(id),
    subject_key text NOT NULL, course_id uuid NOT NULL, release_id uuid NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal >= 0), course_context jsonb NOT NULL
  );
  CREATE TABLE student_profile_batches (
    request_id uuid PRIMARY KEY REFERENCES student_profile_cutoffs(request_id), submission_id uuid UNIQUE NOT NULL,
    subject_key text NOT NULL, course_id uuid NOT NULL, course_number integer NOT NULL CHECK (course_number > 0),
    first_ordinal integer NOT NULL, received_at timestamptz NOT NULL,
    state text NOT NULL CHECK (state IN ('course', 'platform', 'complete')),
    problem text, retry_after timestamptz,
    UNIQUE(subject_key, course_id, course_number)
  );
  CREATE TABLE student_profile_versions (
    request_id uuid NOT NULL REFERENCES student_profile_batches(request_id), subject_key text NOT NULL,
    profile_key text NOT NULL, version integer NOT NULL CHECK (version > 0), markdown text NOT NULL,
    PRIMARY KEY(subject_key, profile_key, version), UNIQUE (request_id, profile_key)
  );
  CREATE TABLE student_profile_settings (
    subject_key text PRIMARY KEY, model_id uuid NOT NULL, model_version integer NOT NULL CHECK (model_version > 0)
  );
  CREATE TABLE student_profile_preferences (
    subject_key text PRIMARY KEY, markdown text NOT NULL, processed bigint NOT NULL CHECK (processed >= 0)
  );
  CREATE TABLE student_profile_visible_messages (
    ordinal bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, subject_key text NOT NULL, source_key text NOT NULL,
    message jsonb NOT NULL, UNIQUE(subject_key,source_key)
  );
` };

const subjectKey = (who: SpaceIdentity) => canonicalDigest([who.environmentId, who.spaceId, who.principalId]);
const agentProfileKey = (profileKey: string) => `agent:${profileKey}`;
const targetKey = (target: StudentProfileTarget) => target.kind === 'platform' ? 'platform' : target.courseId;
const restorePrefix = (subject: string, target: StudentProfileTarget) =>
  `profile-restore:${canonicalDigest([subject, target])}:`;
const restoreReceiptSchema = z.object({ formatVersion: z.literal(1), subject: z.string(), target: studentProfileTargetSchema,
  version: z.number().int().positive() }).strict();
type RestoreReceipt = z.infer<typeof restoreReceiptSchema>;
type PresentationSource = Pick<ProfileVersion, 'profileKey' | 'requestId' | 'version'>;
function presentationKey(subject: string, { profileKey, requestId, version }: PresentationSource) {
  if (profileKey === 'platform') return `platform-presentation:${canonicalDigest([subject, requestId, version])}`;
  return `course-presentation:${canonicalDigest([subject, profileKey, requestId, version])}`;
}
const preferenceSettingsKey = (subject: string) => `preferences:${subject}`;
const batchInput = z.object({ requestId: z.uuid(), releaseId: z.uuid() }).strict();
export const profileSettingsInput = studentProfileModelSchema.nullable();
export type ProfileSettings = z.infer<typeof profileSettingsInput>;
export interface ProfileBatch {
  requestId: string; activityId: string; subjectKey: string; courseId: string; courseNumber: number;
  first: number; last: number; state: 'course' | 'platform';
  retryKey: string;
  submissionLabel?: string;
  context: { courseName: string; taskTitle: string; [key: string]: unknown };
}
export interface ProfileVersion { requestId: string; profileKey: string; version: number; markdown: string; courseName: string;
  courseNumber: number; submissionLabel?: string; publishedAt?: string | null }
export interface VisibleProfileMessage { key: string; role: 'student' | 'assistant'; text: string }

function batch(row: Record<string, unknown>): ProfileBatch {
  const { profileSubmissionLabel, ...context } = row.course_context as ProfileBatch['context'];
  return { requestId: String(row.request_id), activityId: String(row.activity_id), subjectKey: String(row.subject_key),
    courseId: String(row.course_id), courseNumber: Number(row.course_number), first: Number(row.first_ordinal),
    last: Number(row.ordinal), state: row.state as ProfileBatch['state'], retryKey: String(row.retry_after ?? ''),
    ...(typeof profileSubmissionLabel === 'string' ? { submissionLabel: profileSubmissionLabel } : {}), context: context as ProfileBatch['context'] };
}

export function createStudentProfiles(storage: OwnedStorage, authorize: (identity: SpaceIdentity, activityId: string) => Promise<LearningActivity>) {
  function profileVersion(row: Record<string, unknown>): ProfileVersion {
    return { requestId: String(row.request_id), profileKey: String(row.profile_key), version: Number(row.version),
      markdown: String(row.markdown), courseName: (row.course_context as ProfileBatch['context']).courseName,
      courseNumber: Number(row.course_number), publishedAt: row.published_at ? new Date(row.published_at as string).toISOString() : null,
      ...(typeof (row.course_context as ProfileBatch['context']).profileSubmissionLabel === 'string'
        ? { submissionLabel: String((row.course_context as ProfileBatch['context']).profileSubmissionLabel) } : {}) };
  }

  async function fix(identity: SpaceIdentity, activityId: string, value: unknown, queue = false) {
    const input = batchInput.parse(value), activity = await authorize(identity, activityId);
    const course = activity.course;
    if (!course || activity.purpose === 'preview') throw new StorageError('forbidden');
    const subject = subjectKey(identity);
    return (await storage.request({ requestId: `${queue ? 'profile-local-submit' : 'profile-cutoff'}:${input.requestId}`,
      fingerprint: canonicalDigest({ activityId, subject, input }) }, async tx => {
      if (queue) await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`profile-course:${subject}:${course.courseId}`]);
      await lockLearningLog(tx, activityId);
      const { rows: [existing] } = await tx.query('SELECT * FROM student_profile_cutoffs WHERE request_id=$1', [input.requestId]);
      if (existing) {
        if (existing.activity_id !== activityId || existing.subject_key !== subject || existing.course_id !== course.courseId
          || existing.release_id !== input.releaseId) throw new StorageError('identity-conflict');
        const ordinal = Number(existing.ordinal);
        if (queue) await queueLocalBatch(tx, input.requestId, subject, course.courseId, activityId, ordinal);
        return { ordinal };
      }
      if (course.releaseId !== input.releaseId || activity.status !== 'open') throw new StorageError('conflict');
      const { rows: [head] } = await tx.query('SELECT COALESCE(MAX(ordinal),0) AS ordinal FROM learning_log_entries WHERE activity_id=$1', [activityId]);
      const ordinal = Number(head!.ordinal);
      const { courseName, taskTitle, taskContent, objectives, requirements, checklist, releaseId, helpPolicy, components } = course;
      const fields = components?.map(({ key, definition: { manifest } }) => ({ key, componentId: manifest.componentId, version: manifest.version,
        fieldNotes: manifest.learningFieldNotes ?? (manifest.formatVersion === 3 && manifest.runtime.adapterId === 'icarus-alu' ? {
          f: '四位输出。保留前导零及 X、Z 四态信号。', cout: '一位进位输出。',
          counterexampleTotal: '反例输入总数，可能大于保留报告实际列出的条数。',
          reason: '学生对预测的解释，保留原话。',
        } : {}) }));
      await tx.query('INSERT INTO student_profile_cutoffs VALUES($1,$2,$3,$4,$5,$6,$7)',
        [input.requestId, activityId, subject, course.courseId, releaseId, ordinal,
          JSON.stringify({ courseName, taskTitle, taskContent, objectives, requirements, checklist, releaseId, helpPolicy, components: fields })]);
      if (queue) await queueLocalBatch(tx, input.requestId, subject, course.courseId, activityId, ordinal);
      return { ordinal };
    })).result;
  }

  async function queueLocalBatch(tx: OwnedTransaction, requestId: string, subject: string, courseId: string, activityId: string, ordinal: number) {
    if ((await tx.query('SELECT 1 FROM student_profile_batches WHERE request_id=$1', [requestId])).rows.length) return;
    const { rows: [sequence] } = await tx.query(`SELECT COALESCE(MAX(b.course_number),0)+1 AS number,
      COALESCE(MAX(c.ordinal) FILTER (WHERE c.activity_id=$3),0) AS previous
      FROM student_profile_batches b JOIN student_profile_cutoffs c USING(request_id) WHERE b.subject_key=$1 AND b.course_id=$2`,
    [subject, courseId, activityId]);
    const number = Number(sequence!.number);
    const first = Math.min(Number(sequence!.previous), ordinal) + 1;
    const label = `本机${String(number).padStart(3, '0')}`;
    await tx.query(`UPDATE student_profile_cutoffs SET course_context=course_context || jsonb_build_object('profileSubmissionLabel',$2::text)
      WHERE request_id=$1`, [requestId, label]);
    await tx.query(`INSERT INTO student_profile_batches(request_id,submission_id,subject_key,course_id,course_number,first_ordinal,received_at,state)
      VALUES($1,$1,$2,$3,$4,$5,clock_timestamp(),'course')`, [requestId, subject, courseId, number, first]);
  }

  async function accept(identity: SpaceIdentity, activityId: string, value: unknown) {
    const receipt = schoolSubmissionReceiptSchema.parse(value), subject = subjectKey(identity);
    if (receipt.scope.activityId !== activityId || receipt.scope.environmentId !== identity.environmentId
      || receipt.scope.spaceId !== identity.spaceId || receipt.scope.principalId !== identity.principalId) throw new StorageError('corrupt');
    // Older browser journals and submissions from another device have no local cutoff.
    if (!(await storage.read('SELECT 1 FROM student_profile_cutoffs WHERE request_id=$1', [receipt.requestId])).rows.length) return;
    const { courseSubmissionNumber, ...original } = receipt;
    const requestId = `profile-accepted:${receipt.requestId}`;
    const fingerprint = canonicalDigest(original);
    // Existing registered receipts used the full receipt as their fingerprint.
    if (await storage.receipt(requestId)) {
      await storage.receipt(requestId, fingerprint).catch(error => {
        if (!(error instanceof StorageError) || error.code !== 'identity-conflict') throw error;
        return storage.receipt(requestId, canonicalDigest(receipt));
      });
      return;
    }
    await storage.request({ requestId, fingerprint }, async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`profile-course:${subject}:${receipt.course.courseId}`]);
      await lockLearningLog(tx, activityId);
      const { rows: [cutoff] } = await tx.query('SELECT * FROM student_profile_cutoffs WHERE request_id=$1', [receipt.requestId]);
      if (!cutoff) throw new StorageError('corrupt');
      if (cutoff.activity_id !== activityId || cutoff.subject_key !== subject || cutoff.course_id !== receipt.course.courseId
        || cutoff.release_id !== receipt.course.releaseId) throw new StorageError('corrupt');
      const { rows: [local] } = await tx.query('SELECT submission_id FROM student_profile_batches WHERE request_id=$1', [receipt.requestId]);
      if (local) {
        if (local.submission_id !== receipt.requestId && local.submission_id !== receipt.submissionId) throw new StorageError('identity-conflict');
        await tx.query('UPDATE student_profile_batches SET submission_id=$2 WHERE request_id=$1', [receipt.requestId, receipt.submissionId]);
        return null;
      }
      const { rows: [previous] } = await tx.query(`SELECT COALESCE(MAX(c.ordinal),0) AS ordinal FROM student_profile_cutoffs c
        JOIN student_profile_batches b USING(request_id) WHERE c.activity_id=$1`, [activityId]);
      const first = Math.min(Number(previous!.ordinal), Number(cutoff.ordinal)) + 1;
      const { rows: [sequence] } = await tx.query(`SELECT COALESCE(MAX(course_number),0)+1 AS next,
        COALESCE(bool_or(course_number=$3),false) AS collision FROM student_profile_batches WHERE subject_key=$1 AND course_id=$2`,
      [subject, receipt.course.courseId, courseSubmissionNumber ?? null]);
      const number = courseSubmissionNumber !== undefined && !sequence!.collision ? courseSubmissionNumber : Number(sequence!.next);
      // Older schools return a valid accepted receipt without a course number. Keep that receipt intact.
      // The local namespace gives its evidence a stable citation even if the school later starts numbering.
      if (number !== courseSubmissionNumber) {
        const label = courseSubmissionNumber === undefined ? `本机${String(number).padStart(3, '0')}` : String(courseSubmissionNumber).padStart(3, '0');
        await tx.query(`UPDATE student_profile_cutoffs SET course_context=course_context || jsonb_build_object('profileSubmissionLabel',$2::text)
          WHERE request_id=$1`, [receipt.requestId, label]);
      }
      await tx.query(`INSERT INTO student_profile_batches(request_id,submission_id,subject_key,course_id,course_number,first_ordinal,received_at,state)
        VALUES($1,$2,$3,$4,$5,$6,$7,'course')`,
      [receipt.requestId, receipt.submissionId, subject, receipt.course.courseId, number, first, receipt.receivedAt]);
      return null;
    });
  }

  async function versions(subject: string): Promise<ProfileVersion[]> {
    const { rows } = await storage.read(`SELECT DISTINCT ON(v.profile_key) v.*, c.course_context, b.course_number,
        published.committed_at AS published_at
      FROM student_profile_versions v JOIN student_profile_batches b USING(request_id) JOIN student_profile_cutoffs c USING(request_id)
      LEFT JOIN _storage_requests published ON published.request_id='profile-publish:' || v.request_id || ':' || v.profile_key
      WHERE v.subject_key=$1 ORDER BY v.profile_key,v.version DESC`, [subject]);
    return rows.map(profileVersion);
  }

  async function allVersions(subject: string, profileKey: string): Promise<ProfileVersion[]> {
    const { rows } = await storage.read(`SELECT v.*, c.course_context, b.course_number, published.committed_at AS published_at
      FROM student_profile_versions v JOIN student_profile_batches b USING(request_id) JOIN student_profile_cutoffs c USING(request_id)
      LEFT JOIN _storage_requests published ON published.request_id='profile-publish:' || v.request_id || ':' || v.profile_key
      WHERE v.subject_key=$1 AND v.profile_key=$2 ORDER BY v.version DESC`, [subject, profileKey]);
    return rows.map(profileVersion);
  }

  async function restoreReceipt(subject: string, target: StudentProfileTarget) {
    const { rows: [row] } = await storage.read(`SELECT request_id,result,committed_at FROM _storage_requests
      WHERE starts_with(request_id,$1) AND committed_at IS NOT NULL
      ORDER BY committed_at DESC,request_id DESC LIMIT 1`, [restorePrefix(subject, target)]);
    if (!row) return undefined;
    const parsed = restoreReceiptSchema.safeParse(row.result);
    if (!parsed.success || parsed.data.subject !== subject || canonicalDigest(parsed.data.target) !== canonicalDigest(target))
      return undefined;
    return { ...parsed.data, committedAt: new Date(row.committed_at as string).toISOString() };
  }

  async function effectiveVersion(subject: string, target: StudentProfileTarget): Promise<ProfileVersion | undefined> {
    const profileKey = targetKey(target);
    const latest = (await allVersions(subject, profileKey))[0];
    if (!latest) return undefined;
    const restored = await restoreReceipt(subject, target);
    if (!restored || !latest.publishedAt || Date.parse(restored.committedAt) <= Date.parse(latest.publishedAt)) return latest;
    return (await allVersions(subject, profileKey)).find(version => version.version === restored.version) ?? latest;
  }

  async function effectiveVersions(subject: string): Promise<ProfileVersion[]> {
    const latest = await versions(subject);
    const selected = new Map<string, ProfileVersion>();
    for (const version of latest) {
      if (version.profileKey.startsWith('agent:')) {
        selected.set(version.profileKey, version);
        continue;
      }
      const target = version.profileKey === 'platform' ? { kind: 'platform' as const }
        : { kind: 'course' as const, courseId: version.profileKey };
      selected.set(version.profileKey, await effectiveVersion(subject, target) ?? version);
    }
    return [...selected.values()];
  }

  return {
    fix, accept, versions, effectiveVersions,
    submitLocally: (identity: SpaceIdentity, activityId: string, value: unknown) => fix(identity, activityId, value, true),
    async savePresentation(identity: SpaceIdentity, source: PresentationSource, value: string) {
      const subject = subjectKey(identity);
      const markdown = z.string().trim().min(1).max(30_000).parse(value);
      const requestId = `${presentationKey(subject, source)}:${randomUUID()}`;
      return (await storage.request({ requestId, fingerprint: canonicalDigest(markdown) }, async tx => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['student-profile:' + subject]);
        const { rows: [previous] } = await tx.query(`SELECT request_id,version,markdown FROM student_profile_versions
          WHERE subject_key=$1 AND profile_key=$2 ORDER BY version DESC LIMIT 1`, [subject, source.profileKey]);
        if (previous?.request_id !== source.requestId || Number(previous.version) !== source.version) throw new StorageError('conflict');
        if (parseStudentProfileDocument(String(previous.markdown))) throw new StorageError('conflict');
        return markdown;
      })).result;
    },
    async view(identity: SpaceIdentity): Promise<StudentProfilesView> {
      const subject = subjectKey(identity);
      const result: StudentProfilesView = { platform: null, courses: [] };
      const rows = await versions(subject);
      if (!rows.length) return result;
      const keys = rows.map(row => presentationKey(subject, row));
      const { rows: edits } = await storage.read<{ key: string; result: unknown }>(`SELECT DISTINCT ON (source.key) source.key, receipt.result
        FROM unnest($1::text[]) AS source(key) JOIN _storage_requests AS receipt
          ON (receipt.request_id=source.key OR starts_with(receipt.request_id,source.key || ':'))
        WHERE receipt.committed_at IS NOT NULL
        ORDER BY source.key, receipt.committed_at DESC, receipt.request_id DESC`, [keys]);
      const presentations = new Map(edits.map(edit => [edit.key, edit.result]));
      for (const row of rows) {
        if (row.profileKey.startsWith('agent:')) continue;
        const { version, courseName } = row;
        const edited = presentations.get(presentationKey(subject, row));
        const markdown = typeof edited === 'string' ? edited : studentProfileText(row.markdown);
        const profile = { markdown, version, courseName,
          submissionLabel: row.submissionLabel ?? String(row.courseNumber).padStart(3, '0') };
        if (row.profileKey === 'platform') result.platform = profile;
        else result.courses.push({ ...profile, courseId: row.profileKey });
      }
      return result;
    },
    async outstandingReceipts() {
      const { rows } = await storage.read(`SELECT c.activity_id,c.request_id,a.body->'identity' AS identity FROM student_profile_cutoffs c
        JOIN activities a ON a.id=c.activity_id JOIN study_copy_cache o ON o.cache_key='outbox/submission/' || c.activity_id || '/' || c.request_id
        LEFT JOIN student_profile_batches b USING(request_id) WHERE b.request_id IS NULL
        ORDER BY o.value->'receipt' IS NULL,c.request_id`);
      return rows.map(row => ({ activityId: String(row.activity_id), requestId: String(row.request_id), identity: spaceIdentitySchema.parse(row.identity) }));
    },
    async logHeads() {
      const { rows } = await storage.read('SELECT activity_id,MAX(ordinal) AS ordinal FROM learning_log_entries GROUP BY activity_id');
      return rows.map(row => ({ activityId: String(row.activity_id), last: Number(row.ordinal) }));
    },
    async documentHeads() {
      const { rows } = await storage.read(`SELECT subject_key, profile_key, MAX(version) AS version FROM student_profile_versions
        WHERE profile_key NOT LIKE 'agent:%' GROUP BY subject_key, profile_key`);
      return rows.map(row => ({ subject: String(row.subject_key), key: String(row.profile_key), version: Number(row.version) }));
    },
    async documentAt({ subject, key, version }: { subject: string; key: string; version: number }) {
      const { rows: [row] } = await storage.read('SELECT markdown FROM student_profile_versions WHERE subject_key=$1 AND profile_key=$2 AND version=$3',
        [subject, key, version]);
      const markdown = String(row?.markdown ?? '');
      return parseStudentProfileDocument(markdown) ? markdown : undefined;
    },
    async profileHistory(identity: SpaceIdentity, targetValue: StudentProfileTarget): Promise<StudentProfileHistory> {
      const subject = subjectKey(identity), target = studentProfileTargetSchema.parse(targetValue);
      const profileKey = targetKey(target);
      const versions = await allVersions(subject, profileKey);
      if (!versions.length) throw new StorageError('missing');
      const legacy = (await allVersions(subject, agentProfileKey(profileKey)))[0];
      const effective = await effectiveVersion(subject, target) ?? versions[0]!;
      const keys = versions.map(version => presentationKey(subject, version));
      const { rows: edits } = await storage.read<{ key: string; result: unknown }>(`SELECT DISTINCT ON (source.key) source.key, receipt.result
        FROM unnest($1::text[]) AS source(key) JOIN _storage_requests AS receipt
          ON (receipt.request_id=source.key OR starts_with(receipt.request_id,source.key || ':'))
        WHERE receipt.committed_at IS NOT NULL
        ORDER BY source.key, receipt.committed_at DESC, receipt.request_id DESC`, [keys]);
      const presentations = new Map(edits.map(edit => [edit.key, edit.result]));
      return studentProfileHistorySchema.parse({ target, latestVersion: versions[0]!.version,
        effectiveVersion: effective.version, versions: versions.map(version => {
          const document = parseStudentProfileDocument(version.markdown);
          const edited = presentations.get(presentationKey(subject, version));
          return { version: version.version, submissionLabel: version.submissionLabel ?? String(version.courseNumber).padStart(3, '0'),
            courseName: version.courseName, publishedAt: version.publishedAt,
            studentMarkdown: typeof edited === 'string' ? edited : document?.student ?? studentProfileText(version.markdown),
            professionalMarkdown: document?.agent ?? (legacy && isStudentAgentMarkdown(legacy.markdown) ? legacy.markdown : null) };
        }) });
    },
    async restore(identity: SpaceIdentity, value: unknown): Promise<StudentProfileRestoreResult> {
      const subject = subjectKey(identity), input = studentProfileRestoreInputSchema.parse(value);
      const profileKey = targetKey(input.target);
      const receipt = await storage.request({ requestId: restorePrefix(subject, input.target) + input.requestId,
        fingerprint: canonicalDigest([subject, input]) }, async tx => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['student-profile:' + subject]);
        const { rows: [selected] } = await tx.query(`SELECT markdown FROM student_profile_versions
          WHERE subject_key=$1 AND profile_key=$2 AND version=$3`, [subject, profileKey, input.version]);
        if (!selected) throw new StorageError('missing');
        if (!parseStudentProfileDocument(String(selected.markdown))) throw new StorageError('conflict');
        return restoreReceiptSchema.parse({ formatVersion: 1, subject, target: input.target, version: input.version });
      });
      const latest = (await allVersions(subject, profileKey))[0];
      if (!latest) throw new StorageError('missing');
      const effective = await effectiveVersion(subject, input.target) ?? latest;
      return studentProfileRestoreResultSchema.parse({ requestId: input.requestId, target: input.target,
        restoredVersion: input.version, latestVersion: latest.version, effectiveVersion: effective.version,
        restoredAt: receipt.committedAt });
    },
    async append(activity: LearningActivity, events: readonly LearningEvent[]) {
      if (!events.length || !activity.course || activity.purpose === 'preview') return;
      const fingerprint = canonicalDigest([activity.activityId, events.map(event => event.key)]);
      await storage.request({ requestId: `profile-events:${fingerprint}`, fingerprint },
        async tx => { await appendLearningEvents(tx, activity, events); return null; });
    },
    async read(activity: LearningActivity) {
      if (!activity.course || activity.purpose === 'preview') return {};
      const latest = await effectiveVersions(subjectKey(activity.identity));
      return {
        course: latest.find(row => row.profileKey === activity.course!.courseId),
        courseAgent: latest.find(row => row.profileKey === agentProfileKey(activity.course!.courseId)),
        platform: latest.find(row => row.profileKey === 'platform'),
        platformAgent: latest.find(row => row.profileKey === agentProfileKey('platform')),
      };
    },
    async pending(submissionId?: string) {
      const { rows } = await storage.read(`SELECT b.*, c.activity_id,c.ordinal,c.course_context FROM student_profile_batches b
        JOIN student_profile_cutoffs c USING(request_id) WHERE b.state <> 'complete'
        AND ($1::uuid IS NULL AND b.problem IS DISTINCT FROM 'output-needs-review' AND (b.retry_after IS NULL OR b.retry_after <= now()) OR b.submission_id=$1)
        AND NOT EXISTS (SELECT 1 FROM student_profile_batches prev WHERE prev.subject_key=b.subject_key AND prev.state <> 'complete'
          AND (prev.received_at,prev.course_number,prev.request_id) < (b.received_at,b.course_number,b.request_id))
        ORDER BY b.received_at,b.course_number,b.request_id LIMIT 1`, [submissionId ?? null]);
      return rows[0] ? batch(rows[0]) : null;
    },
    async submissionState(submissionId: string) {
      const { rows: [row] } = await storage.read('SELECT state FROM student_profile_batches WHERE submission_id=$1', [submissionId]);
      return row?.state as 'course' | 'platform' | 'complete' | undefined;
    },
    async history(current: ProfileBatch) {
      const { rows } = await storage.read(`SELECT b.*,c.activity_id,c.ordinal,c.course_context FROM student_profile_batches b
        JOIN student_profile_cutoffs c USING(request_id) JOIN student_profile_batches current ON current.request_id=$1
        WHERE b.subject_key=current.subject_key AND b.course_id=current.course_id
          AND (b.received_at,b.course_number,b.request_id) < (current.received_at,current.course_number,current.request_id)
        ORDER BY b.received_at,b.course_number,b.request_id`, [current.requestId]);
      return rows.map(batch);
    },
    async log(activityId: string, first = 1, last = 2147483647) {
      const { rows } = await storage.read('SELECT markdown FROM learning_log_entries WHERE activity_id=$1 AND ordinal BETWEEN $2 AND $3 ORDER BY ordinal',
        [activityId, first, last]);
      return rows.map(row => String(row.markdown)).join('\n');
    },
    async publish(current: ProfileBatch, profile: StudentProfileDocument) {
      const key = current.state === 'course' ? current.courseId : 'platform';
      await storage.request({ requestId: `profile-publish:${current.requestId}:${key}`, fingerprint: canonicalDigest([current.requestId, key]) }, async tx => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['student-profile:' + current.subjectKey]);
        const { rows: [stage] } = await tx.query('SELECT state FROM student_profile_batches WHERE request_id=$1 FOR UPDATE', [current.requestId]);
        if (stage?.state !== current.state) throw new StorageError('conflict');
        await tx.query(`INSERT INTO student_profile_versions SELECT $1,$2,$3,COALESCE(MAX(version),0)+1,$4
          FROM student_profile_versions WHERE subject_key=$2 AND profile_key=$3`,
          [current.requestId, current.subjectKey, key, composeStudentProfileDocument(profile)]);
        await tx.query('UPDATE student_profile_batches SET state=$2,problem=NULL,retry_after=NULL WHERE request_id=$1',
          [current.requestId, current.state === 'course' ? 'platform' : 'complete']);
        return null;
      });
    },
    async defer(current: ProfileBatch, problem: 'input-over-limit' | 'model-unavailable' | 'output-needs-review', retryAfter: string | null) {
      const failure = canonicalDigest([current, problem, retryAfter]);
      await storage.request({ requestId: `profile-defer:${current.requestId}:${failure}`, fingerprint: failure }, async tx => {
        await tx.query('UPDATE student_profile_batches SET problem=$2,retry_after=$3 WHERE request_id=$1 AND state=$4',
          [current.requestId, problem, retryAfter, current.state]);
        return null;
      });
    },
    async settings(identity: SpaceIdentity, purpose: 'learning' | 'preferences' = 'learning'): Promise<ProfileSettings> {
      const subject = subjectKey(identity);
      const key = purpose === 'preferences' ? preferenceSettingsKey(subject) : subject;
      const { rows: [row] } = await storage.read('SELECT model_id,model_version FROM student_profile_settings WHERE subject_key=$1', [key]);
      return row ? { connectionId: String(row.model_id), version: Number(row.model_version) } : null;
    },
    async configure(identity: SpaceIdentity, value: ProfileSettings, requestId: string, includePreferences?: boolean) {
      const subject = subjectKey(identity);
      const preferenceKey = preferenceSettingsKey(subject);
      const fingerprint = canonicalDigest(includePreferences === undefined ? [subject, value] : [subject, value, includePreferences]);
      return (await storage.request({ requestId: `profile-settings:${requestId}`, fingerprint }, async tx => {
        if (value) await tx.query(`INSERT INTO student_profile_settings VALUES($1,$2,$3) ON CONFLICT(subject_key)
          DO UPDATE SET model_id=EXCLUDED.model_id,model_version=EXCLUDED.model_version`, [subject, value.connectionId, value.version]);
        else await tx.query('DELETE FROM student_profile_settings WHERE subject_key=$1', [subject]);
        if (value && includePreferences) await tx.query(`INSERT INTO student_profile_settings VALUES($1,$2,$3) ON CONFLICT(subject_key)
          DO UPDATE SET model_id=EXCLUDED.model_id,model_version=EXCLUDED.model_version`, [preferenceKey, value.connectionId, value.version]);
        else if (includePreferences !== undefined) await tx.query('DELETE FROM student_profile_settings WHERE subject_key=$1', [preferenceKey]);
        await tx.query('UPDATE student_profile_batches SET retry_after=NULL,problem=NULL WHERE state<>\'complete\'');
        return value;
      })).result;
    },
    async recordVisible(identity: SpaceIdentity, messages: readonly VisibleProfileMessage[]) {
      if (!messages.length) return;
      const subject = subjectKey(identity);
      const fingerprint = canonicalDigest([subject, messages.map(item => item.key)]);
      await storage.request({ requestId: `profile-visible:${fingerprint}`, fingerprint }, async tx => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['preferences:' + subject]);
        for (const { key, ...message } of messages) await tx.query(`INSERT INTO student_profile_visible_messages(subject_key,source_key,message)
          VALUES($1,$2,$3) ON CONFLICT(subject_key,source_key) DO NOTHING`, [subject, key, JSON.stringify(message)]);
        return null;
      });
    },
    async preferenceInput(identity: SpaceIdentity) {
      const subject = subjectKey(identity);
      const { rows: [current] } = await storage.read('SELECT markdown,processed FROM student_profile_preferences WHERE subject_key=$1', [subject]);
      const { rows } = await storage.read(`SELECT ordinal,message FROM student_profile_visible_messages WHERE subject_key=$1
        AND ordinal>$2 ORDER BY ordinal LIMIT 40`, [subject, current?.processed ?? 0]);
      return { previous: String(current?.markdown ?? ''), messages: rows.map(row => row.message as Omit<VisibleProfileMessage, 'key'>),
        through: String(rows.at(-1)?.ordinal ?? current?.processed ?? 0) };
    },
    async publishPreferences(identity: SpaceIdentity, through: string, markdown: string) {
      const subject = subjectKey(identity);
      await storage.request({ requestId: `profile-preferences:${subject}:${through}`, fingerprint: canonicalDigest([subject, through]) }, async tx => {
        await tx.query(`INSERT INTO student_profile_preferences VALUES($1,$2,$3) ON CONFLICT(subject_key)
          DO UPDATE SET markdown=EXCLUDED.markdown,processed=EXCLUDED.processed WHERE student_profile_preferences.processed<EXCLUDED.processed`,
        [subject, markdown, through]);
        return null;
      });
    },
  };
}
export type StudentProfiles = ReturnType<typeof createStudentProfiles>;
