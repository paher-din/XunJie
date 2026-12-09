import { historicalCourse } from './course-upgrades.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { StorageError, type Migration, type OwnedStorage, type OwnedTransaction } from '@xunjie/storage';
import { activitySchema, type LearningActivity, type WorkFile } from '@xunjie/contracts/learning-data';
import { spaceIdentitySchema, type SpaceIdentity } from '@xunjie/contracts/spaces';
import { INBOX_NOTICE_LIMIT, type InboxNotice } from '@xunjie/contracts/course-inbox';
import { canonicalValue } from '@xunjie/contracts/execution';
import { schoolAcquisitionInputSchema, schoolAcquisitionReceiptSchema, schoolDeliveryCourseSchema,
  schoolSubmissionInputSchema, schoolSubmissionReceiptSchema, schoolSubmissionSchema, schoolSubmissionListSchema,
  schoolSubmissionReviewSchema, submissionFeedbackSchema, type SubmissionFeedback,
  type SchoolAcquisitionInput, type SchoolAcquisitionReceipt, type SchoolSubmissionInput,
  type SchoolSubmissionReceipt, type SchoolSubmission, type SchoolSubmissionList,
  type SchoolSubmissionReview, type TeacherReviewSource } from '@xunjie/contracts/school-deliveries';

/** These records and their resource pins belong to the learning-data owner's normal backup. */
export const schoolDeliveryMigration: Migration = { version: 30, name: 'school-acquisitions-and-submissions', sql: `
CREATE TABLE school_acquisitions(request_id uuid PRIMARY KEY,activity_id uuid NOT NULL REFERENCES activities(id),body jsonb NOT NULL);
CREATE INDEX school_acquisitions_activity ON school_acquisitions(activity_id);
CREATE TABLE school_submissions(submission_id uuid PRIMARY KEY,request_id uuid NOT NULL UNIQUE,
  activity_id uuid NOT NULL REFERENCES activities(id),body jsonb NOT NULL);
CREATE INDEX school_submissions_activity ON school_submissions(activity_id);
` };

/** A teacher's read mark for one received submission; the submission itself stays immutable.
 *  `teacher_id` carries no foreign key: principals belong to the space owner, not this one. */
export const submissionNoticeMigration: Migration = { version: 41, formerVersion: 40, name: 'school-submission-inbox-reads', sql: `
CREATE TABLE course_submission_notice_reads(teacher_id uuid NOT NULL,
  submission_id uuid NOT NULL,read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(teacher_id,submission_id));
` };

export const submissionFeedbackMigration: Migration = { version: 44, name: 'school-submission-feedback', sql: `
CREATE TABLE school_submission_feedback(
  submission_id uuid PRIMARY KEY REFERENCES school_submissions(submission_id),
  teacher_id uuid NOT NULL, request_id uuid NOT NULL UNIQUE, feedback jsonb NOT NULL, is_read boolean NOT NULL DEFAULT false
);
` };

export const submissionNumberMigration: Migration = { version: 47, formerVersion: 45, name: 'school-course-submission-numbers', sql: `
  CREATE TABLE school_submission_numbers (
    environment_id uuid NOT NULL, space_id uuid NOT NULL, principal_id uuid NOT NULL, course_id uuid NOT NULL,
    last_number integer NOT NULL CHECK (last_number > 0),
    PRIMARY KEY (environment_id, space_id, principal_id, course_id)
  );
` };

const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const json = (value: unknown) => JSON.stringify(canonicalValue(value));
const hash = (value: unknown) => sha(json(value));
const same = (a: unknown, b: unknown) => hash(a) === hash(b);
type FeedbackCommand = Pick<SubmissionFeedback, 'text' | 'state' | 'revisionRequested'> & {
  submissionId: string; expectedRevision: number; requestId: string;
};
function feedbackFingerprint(teacher: Pick<SpaceIdentity, 'environmentId' | 'spaceId' | 'principalId'>, courseId: string, command: FeedbackCommand) {
  return hash(['sendFeedback', teacher.environmentId, teacher.spaceId, teacher.principalId, courseId, command.submissionId,
    command.expectedRevision, command.text, command.state, command.revisionRequested]);
}
function fail(code: 'invalid' | 'forbidden' | 'missing' | 'identity-conflict' | 'corrupt'): never { throw new StorageError(code); }
const scopeOf = (activity: LearningActivity) => ({ environmentId: activity.identity.environmentId,
  spaceId: activity.identity.spaceId, principalId: activity.identity.principalId, activityId: activity.activityId });
const courseOf = (activity: LearningActivity) => schoolDeliveryCourseSchema.parse(activity.course && {
  courseId: activity.course.courseId, taskId: activity.course.taskId,
  releaseId: activity.course.releaseId, contentDigest: activity.course.contentDigest });
const fingerprint = (kind: 'acquire' | 'submit', activity: LearningActivity, input: unknown) => hash({ kind, scope: scopeOf(activity), input });
function assertActivity(storage: OwnedStorage, activity: LearningActivity, identity: SpaceIdentity, activityId: string) {
  if (identity.kind !== 'school' || activity.identity.kind !== 'school' || !activity.course || activity.purpose === 'preview'
    || !same(scopeOf(activity), { environmentId: identity.environmentId, spaceId: identity.spaceId,
      principalId: identity.principalId, activityId }) || !same(activity.target, { ...storage.owner, version: 1 })) fail('forbidden');
}
/** Stable namespace IDs make simultaneous retries stage the same originals. */
function resourceId(requestId: string, key: string) {
  const hex = sha(`school-delivery/1/${requestId}/${key}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
function textBytes(text: string) {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.toString('utf8') !== text) fail('invalid');
  return bytes;
}
function workBytes(file: WorkFile) {
  if (file.encoding === 'base64') {
    const bytes = Buffer.from(file.value, 'base64');
    if (bytes.toString('base64') !== file.value) fail('invalid');
    return bytes;
  }
  if (file.encoding === 'json') { try { JSON.parse(file.value); } catch { fail('invalid'); } }
  return textBytes(file.value);
}
type Original = { key: string; bytes: Buffer; mediaType: string };
function originals(input: SchoolSubmissionInput): Original[] {
  const values: Original[] = input.works.map(file => ({ key: `work/${file.objectId}`, bytes: workBytes(file), mediaType: file.mediaType }));
  for (const artifact of input.artifacts) values.push({ key: `artifact/${artifact.artifactId}/${artifact.revisionId}`,
    bytes: textBytes(json(artifact.payload)), mediaType: 'application/json' });
  for (const evidence of input.evidence) {
    values.push({ key: `evidence/${evidence.requestId}`, bytes: textBytes(evidence.text), mediaType: evidence.mediaType });
    for (const resource of evidence.resources ?? []) {
      const bytes = textBytes(resource.text);
      if (bytes.byteLength !== resource.byteLength || sha(bytes) !== resource.sha256) fail('invalid');
      values.push({ key: `evidence/${evidence.requestId}/resource/${resource.contentId}`, bytes, mediaType: resource.mediaType });
    }
  }
  return values;
}
const submissionInput = (fixed: SchoolSubmission): SchoolSubmissionInput => ({ requestId: fixed.requestId,
  works: fixed.works, artifacts: fixed.artifacts, evidence: fixed.evidence });
const submissionReceipt = (fixed: SchoolSubmission): SchoolSubmissionReceipt => {
  const { works: _works, artifacts: _artifacts, evidence: _evidence, ...receipt } = fixed;
  return schoolSubmissionReceiptSchema.parse(receipt);
};
const pin = (requestId: string, key: string) => `school-submission/${requestId}/${key}`;
const resourceScope = (activityId: string, requestId: string) => `school-submission/${activityId}/${requestId}`;
async function verifyOriginal(storage: OwnedStorage, activityId: string, requestId: string, value: Original, retained: boolean) {
  const id = resourceId(requestId, value.key), reference = await storage.resource(id), bytes = await storage.readResource(id);
  if (!same(reference.owner, storage.owner) || reference.resourceId !== id || reference.contentVersion !== 1
    || reference.scope !== resourceScope(activityId, requestId) || reference.mediaType !== value.mediaType
    || reference.byteLength !== value.bytes.byteLength || reference.sha256 !== sha(value.bytes)
    || !Buffer.from(bytes).equals(value.bytes)) fail('corrupt');
  if (retained) {
    const { rows: [row] } = await storage.read('SELECT resource_id FROM _storage_references WHERE reference_id=$1', [pin(requestId, value.key)]);
    if (row?.resource_id !== id) fail('corrupt');
  }
}
async function guardActivity(storage: OwnedStorage, tx: OwnedTransaction, expected: LearningActivity) {
  const { rows: [row] } = await tx.query('SELECT body FROM activities WHERE id=$1 FOR SHARE', [expected.activityId]);
  if (!row) fail('forbidden');
  const actual = activitySchema.parse(row.body);
  assertActivity(storage, actual, expected.identity, expected.activityId);
  if (actual.status !== 'open' || !same(courseOf(actual), courseOf(expected))) fail('forbidden');
}
async function checkCourse(storage: OwnedStorage, activity: LearningActivity, course: SchoolSubmission['course']) {
  return historicalCourse(storage, activity, binding => binding.releaseId === course.releaseId
    && binding.contentDigest === course.contentDigest && binding.courseId === course.courseId && binding.taskId === course.taskId);
}
async function projectAcquisition(storage: OwnedStorage, row: Record<string, unknown>, activity: LearningActivity) {
  try {
    const fixed = schoolAcquisitionReceiptSchema.parse(row.body);
    const input = { requestId: fixed.requestId, releaseId: fixed.course.releaseId, contentDigest: fixed.course.contentDigest };
    await checkCourse(storage, activity, fixed.course);
    const original = await storage.receipt(fixed.requestId, fingerprint('acquire', activity, input));
    if (row.request_id !== fixed.requestId || row.activity_id !== activity.activityId
      || !same(fixed.scope, scopeOf(activity))
      || !original || !same(original.result, fixed)) fail('corrupt');
    return fixed;
  } catch { return fail('corrupt'); }
}
async function projectSubmission(storage: OwnedStorage, row: Record<string, unknown>, activity: LearningActivity) {
  try {
    const fixed = schoolSubmissionSchema.parse(row.body), input = schoolSubmissionInputSchema.parse(submissionInput(fixed));
    const { requestId: _requestId, ...content } = input;
    await checkCourse(storage, activity, fixed.course);
    const original = await storage.receipt(fixed.requestId, fingerprint('submit', activity, input));
    if (row.submission_id !== fixed.submissionId || row.request_id !== fixed.requestId || row.activity_id !== activity.activityId
      || !same(fixed.scope, scopeOf(activity)) || fixed.contentDigest !== hash(content)
      || !original || !same(original.result, submissionReceipt(fixed))) fail('corrupt');
    for (const value of originals(input)) await verifyOriginal(storage, activity.activityId, input.requestId, value, true);
    return fixed;
  } catch { return fail('corrupt'); }
}

export function createSchoolDeliveries(storage: OwnedStorage, options: {
  activity(identity: SpaceIdentity, activityId: string): Promise<LearningActivity>;
}) {
  async function activity(identity: SpaceIdentity, activityId: string, writable = false) {
    spaceIdentitySchema.parse(identity); z.uuid().parse(activityId);
    const current = activitySchema.parse(await options.activity(identity, activityId));
    assertActivity(storage, current, identity, activityId);
    if (writable && current.status !== 'open') fail('forbidden');
    return current;
  }
  async function acquisitionReceipt(identity: SpaceIdentity, activityId: string, requestId: string): Promise<SchoolAcquisitionReceipt | null> {
    const current = await activity(identity, activityId); z.uuid().parse(requestId);
    const { rows: [row] } = await storage.read('SELECT * FROM school_acquisitions WHERE activity_id=$1 AND request_id=$2', [activityId, requestId]);
    return row ? projectAcquisition(storage, row, current) : null;
  }
  async function acquire(identity: SpaceIdentity, activityId: string, value: SchoolAcquisitionInput): Promise<SchoolAcquisitionReceipt> {
    const current = await activity(identity, activityId, true), input = schoolAcquisitionInputSchema.parse(value), course = courseOf(current);
    const fp = fingerprint('acquire', current, input);
    if (await storage.receipt(input.requestId, fp)) {
      const found = await acquisitionReceipt(identity, activityId, input.requestId);
      return found ?? fail('identity-conflict');
    }
    if (input.releaseId !== course.releaseId || input.contentDigest !== course.contentDigest) fail('identity-conflict');
    const saved = await storage.request({ requestId: input.requestId, fingerprint: fp }, async tx => {
      await activity(identity, activityId, true); await guardActivity(storage, tx, current);
      const result = schoolAcquisitionReceiptSchema.parse({ version: 1, state: 'accepted', requestId: input.requestId,
        scope: scopeOf(current), course, receivedAt: new Date().toISOString() });
      await tx.query('INSERT INTO school_acquisitions VALUES($1,$2,$3)', [input.requestId, activityId, JSON.stringify(result)]);
      return result;
    });
    return schoolAcquisitionReceiptSchema.parse(saved.result);
  }
  async function receipt(identity: SpaceIdentity, activityId: string, requestId: string): Promise<SchoolSubmissionReceipt | null> {
    const current = await activity(identity, activityId); z.uuid().parse(requestId);
    const { rows: [row] } = await storage.read('SELECT * FROM school_submissions WHERE activity_id=$1 AND request_id=$2', [activityId, requestId]);
    return row ? submissionReceipt(await projectSubmission(storage, row, current)) : null;
  }
  async function submit(identity: SpaceIdentity, activityId: string, value: SchoolSubmissionInput): Promise<SchoolSubmissionReceipt> {
    // Authorization precedes even the idempotency lookup: an old receipt is not an access grant.
    const current = await activity(identity, activityId, true), input = schoolSubmissionInputSchema.parse(value);
    const { releaseId, ...originalInput } = input;
    const fp = fingerprint('submit', current, originalInput);
    if (await storage.receipt(input.requestId, fp)) {
      const found = await receipt(identity, activityId, input.requestId);
      if (releaseId && found?.course.releaseId !== releaseId) fail('identity-conflict');
      return found ?? fail('identity-conflict');
    }
    if (releaseId && current.course!.releaseId !== releaseId) fail('identity-conflict');
    const resources = originals(input);
    for (const resource of resources) {
      await storage.stageResource({ uploadId: resourceId(input.requestId, resource.key), scope: resourceScope(activityId, input.requestId),
        bytes: resource.bytes, mediaType: resource.mediaType, contentVersion: 1 });
      await verifyOriginal(storage, activityId, input.requestId, resource, false);
    }
    const saved = await storage.request({ requestId: input.requestId, fingerprint: fp }, async tx => {
      await activity(identity, activityId, true); await guardActivity(storage, tx, current);
      for (const resource of resources) await tx.reference(pin(input.requestId, resource.key), resourceId(input.requestId, resource.key));
      const { requestId: _requestId, ...content } = originalInput;
      const course = courseOf(current);
      const { rows: [sequence] } = await tx.query(`INSERT INTO school_submission_numbers VALUES($1,$2,$3,$4,1)
        ON CONFLICT (environment_id, space_id, principal_id, course_id) DO UPDATE
        SET last_number=school_submission_numbers.last_number+1 RETURNING last_number`,
      [identity.environmentId, identity.spaceId, identity.principalId, course.courseId]);
      const receivedAt = new Date().toISOString();
      const deadlineAt = current.course!.deadlineAt;
      const fixed = schoolSubmissionSchema.parse({ version: 1, state: 'accepted', requestId: input.requestId,
        submissionId: resourceId(input.requestId, 'submission'), scope: scopeOf(current), course,
        receivedAt, courseSubmissionNumber: sequence!.last_number,
        late: !!deadlineAt && Date.parse(receivedAt) > Date.parse(deadlineAt), contentDigest: hash(content), ...content });
      await tx.query('INSERT INTO school_submissions VALUES($1,$2,$3,$4)', [fixed.submissionId, input.requestId, activityId, JSON.stringify(fixed)]);
      return submissionReceipt(fixed);
    });
    return schoolSubmissionReceiptSchema.parse(saved.result);
  }
  async function list(identity: SpaceIdentity, activityId: string): Promise<SchoolSubmissionList> {
    const current = await activity(identity, activityId);
    const { rows } = await storage.read(`SELECT s.*, f.feedback FROM school_submissions s
      LEFT JOIN school_submission_feedback f USING(submission_id)
      WHERE s.activity_id=$1 ORDER BY s.body->>'receivedAt',s.submission_id`, [activityId]);
    const submissions = [];
    for (const row of rows) submissions.push({ ...submissionReceipt(await projectSubmission(storage, row, current)),
      ...(row.feedback ? { feedback: row.feedback } : {}) });
    return schoolSubmissionListSchema.parse({ submissions });
  }
  async function read(identity: SpaceIdentity, activityId: string, submissionId: string): Promise<SchoolSubmission> {
    const current = await activity(identity, activityId); z.uuid().parse(submissionId);
    const { rows: [row] } = await storage.read('SELECT * FROM school_submissions WHERE activity_id=$1 AND submission_id=$2', [activityId, submissionId]);
    return row ? projectSubmission(storage, row, current) : fail('missing');
  }
  /** The same authorization path returns fixed originals to the teacher's reviewer. */
  async function review(identity: SpaceIdentity, activityId: string, submissionId: string): Promise<SchoolSubmissionReview> {
    const { courseSubmissionNumber: _number, ...fixed } = await read(identity, activityId, submissionId);
    return schoolSubmissionReviewSchema.parse(fixed);
  }
  /** Caller authorizes the teacher against the publisher of the requested task. */
  async function teacherTaskReceipts(identity: SpaceIdentity, courseId: string, taskId: string) {
    const { rows } = await storage.read(`SELECT s.body - ARRAY['works','artifacts','evidence','courseSubmissionNumber'] AS receipt
      FROM school_submissions s JOIN activities a ON a.id=s.activity_id
      WHERE a.space_environment_id=$1 AND a.space_id=$2
        AND s.body->'course'->>'courseId'=$3 AND s.body->'course'->>'taskId'=$4
      ORDER BY s.body->>'receivedAt' DESC,s.submission_id`, [identity.environmentId, identity.spaceId, courseId, taskId]);
    return rows.map(row => schoolSubmissionReceiptSchema.parse(row.receipt));
  }
  /** The course authority supplies this teacher's current roster and visible release IDs. */
  async function courseReviewReceipts(identity: SpaceIdentity, courseId: string, releaseIds: string[], studentIds: string[]) {
    if (!releaseIds.length || !studentIds.length) return [];
    const { rows } = await storage.read(`SELECT s.submission_id AS "submissionId", a.principal_id AS "studentId",
      s.body->'course'->>'taskId' AS "taskId", s.body->'course'->>'releaseId' AS "releaseId", s.body->>'receivedAt' AS "receivedAt", f.feedback,
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', w->>'name', 'kind', w->>'mediaType', 'bytes',
        CASE WHEN w->>'encoding'='base64' THEN (length(w->>'value') * 3 / 4) - (length(w->>'value') - length(rtrim(w->>'value','=')))
        ELSE octet_length(w->>'value') END)), '[]') FROM jsonb_array_elements(s.body->'works') w)
      || (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', f->'payload'->>'title', 'kind', '学习作品', 'bytes', NULL)), '[]')
          FROM jsonb_array_elements(s.body->'artifacts') f)
      || (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', e->>'executionRef', 'kind', e->>'mediaType', 'bytes', octet_length(e->>'text'))), '[]')
          FROM jsonb_array_elements(s.body->'evidence') e) AS files
      FROM school_submissions s JOIN activities a ON a.id=s.activity_id LEFT JOIN school_submission_feedback f USING(submission_id)
      WHERE a.space_environment_id=$1 AND a.space_id=$2 AND s.body->'course'->>'courseId'=$3
        AND s.body->'course'->>'releaseId'=ANY($4::text[]) AND a.principal_id=ANY($5::uuid[])
      ORDER BY s.body->>'receivedAt',s.submission_id`, [identity.environmentId, identity.spaceId, courseId, releaseIds, studentIds]);
    return rows.map(row => ({ ...row, feedback: row.feedback ?? undefined }));
  }

  /** The caller has already authorized course review for the teacher. */
  async function reviewSubmissions(identity: SpaceIdentity, courseId: string, releaseIds: string[], studentIds: string[]) {
    const { rows } = await storage.read(`SELECT s.body - ARRAY['works','artifacts','evidence','courseSubmissionNumber'] AS receipt, f.feedback,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'objectId', work->'objectId', 'name', work->'name', 'mediaType', work->'mediaType',
        'byteLength', CASE WHEN work->>'encoding'='base64'
          THEN length(work->>'value') / 4 * 3 - (length(work->>'value') - length(rtrim(work->>'value', '=')))
          ELSE octet_length(work->>'value') END) ORDER BY position)
        FROM jsonb_array_elements(s.body->'works') WITH ORDINALITY AS files(work, position)), '[]')
      || COALESCE((SELECT jsonb_agg(jsonb_build_object('source','artifact','objectId', artifact->'artifactId',
        'name', (artifact->'payload'->>'title') || '.json', 'mediaType', 'application/json'))
        FROM jsonb_array_elements(s.body->'artifacts') artifact), '[]')
      || COALESCE((SELECT jsonb_agg(jsonb_build_object('source','evidence','objectId', evidence->'requestId',
        'name', '执行记录', 'mediaType', evidence->'mediaType', 'byteLength', octet_length(evidence->>'text')))
        FROM jsonb_array_elements(s.body->'evidence') evidence), '[]')
      || COALESCE((SELECT jsonb_agg(jsonb_build_object('source','resource','evidenceId', evidence->'requestId',
        'objectId', resource->'contentId', 'name', resource->'name', 'mediaType', resource->'mediaType',
        'byteLength', resource->'byteLength'))
        FROM jsonb_array_elements(s.body->'evidence') evidence
        CROSS JOIN LATERAL jsonb_array_elements(evidence->'resources') resource), '[]') AS attachments
      FROM school_submissions s JOIN activities a ON a.id=s.activity_id LEFT JOIN school_submission_feedback f USING(submission_id)
      WHERE a.space_environment_id=$1 AND a.space_id=$2 AND s.body->'course'->>'courseId'=$3
        AND s.body->'course'->>'releaseId'=ANY($4::text[]) AND a.principal_id=ANY($5::uuid[])
      ORDER BY s.body->>'receivedAt',s.submission_id`, [identity.environmentId, identity.spaceId, courseId, releaseIds, studentIds]);
    return rows.map(row => ({ receipt: schoolSubmissionReceiptSchema.parse(row.receipt), attachments: row.attachments,
      feedback: row.feedback ?? undefined }));
  }
  const reviewScope = `FROM school_submissions s JOIN activities a ON a.id=s.activity_id
      WHERE s.submission_id=$1 AND a.space_environment_id=$2 AND a.space_id=$3 AND s.body->'course'->>'courseId'=$4
        AND s.body->'course'->>'releaseId'=ANY($5::text[]) AND a.principal_id=ANY($6::uuid[])`;
  async function sendFeedback(identity: SpaceIdentity, courseId: string, releaseIds: string[], studentIds: string[], command: FeedbackCommand) {
    const params = [command.submissionId, identity.environmentId, identity.spaceId, courseId, releaseIds, studentIds];
    // Recheck the current roster even on replay of a previously accepted request.
    if (!(await storage.read('SELECT 1 ' + reviewScope, params)).rows.length) fail('missing');
    const fingerprint = feedbackFingerprint(identity, courseId, command);
    const saved = await storage.request({ requestId: command.requestId, fingerprint }, async tx => {
      if (!(await tx.query('SELECT 1 ' + reviewScope + ' FOR UPDATE OF s', params)).rows.length) fail('missing');
      const { rows: [previous] } = await tx.query('SELECT feedback FROM school_submission_feedback WHERE submission_id=$1', [command.submissionId]);
      const revision = previous ? submissionFeedbackSchema.parse(previous.feedback).revision : 0;
      if (revision !== command.expectedRevision) throw new StorageError('conflict');
      const feedback = submissionFeedbackSchema.parse({ text: command.text, state: command.state, revisionRequested: command.revisionRequested,
        revision: revision + 1, reviewedAt: new Date().toISOString() });
      await tx.query(`INSERT INTO school_submission_feedback(submission_id,teacher_id,request_id,feedback) VALUES($1,$2,$3,$4)
        ON CONFLICT(submission_id) DO UPDATE SET teacher_id=excluded.teacher_id, request_id=excluded.request_id,
        feedback=excluded.feedback, is_read=false`, [command.submissionId, identity.principalId, command.requestId, JSON.stringify(feedback)]);
      return feedback;
    });
    return submissionFeedbackSchema.parse(saved.result);
  }
  async function feedbackNotices(identity: SpaceIdentity, readIds?: string[]) {
    const scope = `a.id=s.activity_id AND a.space_environment_id=$1 AND a.space_id=$2 AND a.principal_id=$3`;
    const params = [identity.environmentId, identity.spaceId, identity.principalId];
    if (readIds?.length) {
      await storage.request({ requestId: randomUUID(), fingerprint: hash({ identity, readIds }) }, async tx => {
        await tx.query(`UPDATE school_submission_feedback f SET is_read=true FROM school_submissions s, activities a
          WHERE f.submission_id=s.submission_id AND ${scope} AND f.request_id=ANY($4::uuid[]) AND NOT f.is_read`, [...params, readIds]);
        return true;
      });
    }
    const { rows } = await storage.read<InboxNotice>(`SELECT f.request_id AS "noticeId", s.body->'course'->>'courseId' AS "courseId",
      s.body->'course'->>'taskId' AS "taskId", s.body->'course'->>'releaseId' AS "releaseId", a.body->'course'->>'taskTitle' AS title,
      a.body->'course'->>'courseName' AS "courseName", s.submission_id AS "submissionId",
      'feedback' AS kind, f.feedback->>'reviewedAt' AS at, f.is_read AS read, f.feedback
      FROM school_submission_feedback f JOIN school_submissions s USING(submission_id) JOIN activities a ON ${scope}
      ORDER BY f.feedback->>'reviewedAt' DESC, f.request_id LIMIT $4`, [...params, INBOX_NOTICE_LIMIT]);
    return rows;
  }
  async function reviewAttachment(identity: SpaceIdentity, courseId: string, releaseIds: string[], studentIds: string[], selection: {
    submissionId: string; objectId: string; source?: TeacherReviewSource; evidenceId?: string;
  }) {
    const { submissionId, objectId, source = 'work', evidenceId } = selection;
    const { rows: [row] } = await storage.read('SELECT s.*, a.body AS activity ' + reviewScope,
      [submissionId, identity.environmentId, identity.spaceId, courseId, releaseIds, studentIds]);
    if (!row) fail('missing');
    const submission = await projectSubmission(storage, row, activitySchema.parse(row.activity));
    if (source === 'work') return submission.works.find(item => item.objectId === objectId) ?? fail('missing');
    const textFile = (name: string, mediaType: string, value: string) => ({ objectId, name, mediaType, value, encoding: 'utf8' });
    if (source === 'artifact') {
      const item = submission.artifacts.find(artifact => artifact.artifactId === objectId);
      return item ? textFile(item.payload.title + '.json', 'application/json', json(item.payload)) : fail('missing');
    }
    if (source === 'evidence') {
      const item = submission.evidence.find(evidence => evidence.requestId === objectId);
      return item ? textFile('执行记录', item.mediaType, item.text) : fail('missing');
    }
    const item = submission.evidence.find(evidence => evidence.requestId === evidenceId)?.resources
      ?.find(resource => resource.contentId === objectId);
    return item ? textFile(item.name, item.mediaType, item.text) : fail('missing');
  }
  async function submittedReleases(identity: SpaceIdentity) {
    spaceIdentitySchema.parse(identity);
    const { rows } = await storage.read(`SELECT DISTINCT
      s.body->'course'->>'courseId' AS course_id,
      s.body->'course'->>'taskId' AS task_id,
      s.body->'course'->>'releaseId' AS release_id,
      s.body->'course'->>'contentDigest' AS content_digest
      FROM school_submissions s JOIN activities a ON a.id=s.activity_id
      WHERE a.space_environment_id=$1 AND a.space_id=$2 AND a.principal_id=$3`,
      [identity.environmentId, identity.spaceId, identity.principalId]);
    return rows.map(row => schoolDeliveryCourseSchema.parse({
      courseId: row.course_id,
      taskId: row.task_id,
      releaseId: row.release_id,
      contentDigest: row.content_digest,
    }));
  }
  /**
   * The teacher's inbox feed: submissions received for the courses the caller already authorized.
   * `attempt` counts across all time for the same student and release so a revision stays a revision.
   */
  async function teacherSubmissionFeed(identity: SpaceIdentity, input: {
    courseIds: string[]; sinceDays: number; limit: number;
  }) {
    spaceIdentitySchema.parse(identity);
    if (!input.courseIds.length) return [];
    const { rows } = await storage.read(`WITH ranked AS (
      SELECT s.submission_id AS "submissionId", s.body->'course'->>'courseId' AS "courseId",
        s.body->'course'->>'taskId' AS "taskId", s.body->'course'->>'releaseId' AS "releaseId",
        s.body->'scope'->>'principalId' AS "studentId",
        (s.body->>'receivedAt')::timestamptz AS "receivedAt", COALESCE((s.body->>'late')::boolean,false) AS late,
        seen.submission_id IS NOT NULL AS read,
        row_number() OVER (PARTITION BY s.body->'scope'->>'principalId', s.body->'course'->>'releaseId'
          ORDER BY (s.body->>'receivedAt')::timestamptz, s.submission_id) AS attempt
      FROM school_submissions s JOIN activities a ON a.id=s.activity_id
      LEFT JOIN course_submission_notice_reads seen ON seen.teacher_id=$6 AND seen.submission_id=s.submission_id
      WHERE a.space_environment_id=$1 AND a.space_id=$2
        AND s.body->'course'->>'courseId'=ANY($3::text[]))
      SELECT * FROM ranked WHERE "receivedAt" >= now() - make_interval(days => $4::int)
      ORDER BY "receivedAt" DESC, "submissionId" DESC LIMIT $5`,
    [identity.environmentId, identity.spaceId, input.courseIds, input.sinceDays, input.limit, identity.principalId]);
    return rows.map(row => ({ submissionId: String(row.submissionId), courseId: String(row.courseId),
      taskId: String(row.taskId), releaseId: String(row.releaseId), studentId: String(row.studentId),
      receivedAt: new Date(row.receivedAt as string).toISOString(), late: row.late === true,
      read: row.read === true, attempt: Number(row.attempt) }));
  }
  /** Existence in this space is the only guard; a read mark can only ever hide the caller's own notice. */
  async function markSubmissionNoticesRead(identity: SpaceIdentity, submissionIds: string[]) {
    spaceIdentitySchema.parse(identity);
    if (!submissionIds.length) return;
    await storage.request({ requestId: randomUUID(), fingerprint: `submission-notices-read:${identity.principalId}:${hash(submissionIds)}` },
      tx => tx.query(`INSERT INTO course_submission_notice_reads(teacher_id,submission_id)
        SELECT $1,x FROM unnest($2::uuid[]) x WHERE EXISTS (
          SELECT 1 FROM school_submissions s JOIN activities a ON a.id=s.activity_id
          WHERE s.submission_id=x AND a.space_environment_id=$3 AND a.space_id=$4)
        ON CONFLICT DO NOTHING`, [identity.principalId, submissionIds, identity.environmentId, identity.spaceId])
        .then(() => ({ read: true })));
  }
  return { acquire, acquisitionReceipt, submit, receipt, list, read, review, reviewSubmissions, reviewAttachment,
    teacherTaskReceipts, courseReviewReceipts, submittedReleases, teacherSubmissionFeed, markSubmissionNoticesRead,
    sendFeedback, feedbackNotices };
}

/** Restore validation checks the same owner's original bytes, pins, immutable scope and request receipts. */
export async function validateSchoolDeliveries(storage: OwnedStorage) {
  for (const table of ['school_acquisitions', 'school_submissions'] as const) {
    const { rows } = await storage.read(`SELECT * FROM ${table}`);
    for (const row of rows) {
      try {
        const { rows: [parent] } = await storage.read('SELECT body FROM activities WHERE id=$1', [row.activity_id]);
        if (!parent) fail('corrupt');
        const activity = activitySchema.parse(parent.body);
        assertActivity(storage, activity, activity.identity, String(row.activity_id));
        if (table === 'school_acquisitions') await projectAcquisition(storage, row, activity);
        else await projectSubmission(storage, row, activity);
      } catch { fail('corrupt'); }
    }
  }
  const { rows } = await storage.read(`SELECT f.*, a.space_environment_id, a.space_id, s.body->'course'->>'courseId' AS course_id
    FROM school_submission_feedback f JOIN school_submissions s USING(submission_id) JOIN activities a ON a.id=s.activity_id`);
  for (const row of rows) {
    try {
      const feedback = submissionFeedbackSchema.parse(row.feedback);
      const requestId = String(row.request_id);
      const fingerprint = feedbackFingerprint({ environmentId: String(row.space_environment_id), spaceId: String(row.space_id),
        principalId: String(row.teacher_id) }, String(row.course_id), { ...feedback, requestId, submissionId: String(row.submission_id),
        expectedRevision: feedback.revision - 1 });
      const receipt = await storage.receipt(requestId, fingerprint);
      if (!receipt || !same(receipt.result, feedback)) fail('corrupt');
    } catch { fail('corrupt'); }
  }
}
