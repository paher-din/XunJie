import { allowRegistrationUpdate, courseHistoryMigration, replaceCourse, sameTask } from './course-upgrades.js';
import { createTeachingArtifacts, teachingArtifactMigration, validateTeachingArtifacts, type ArtifactAdoptionGuard } from './teaching-artifacts.js';
import { createHash, randomUUID } from 'node:crypto';
import { studyCopyMigration, createStudyCopies, validateStudyCopies } from './study-copies.js';
import { schoolDeliveryMigration, submissionNoticeMigration, submissionFeedbackMigration, submissionNumberMigration, createSchoolDeliveries, validateSchoolDeliveries } from './school-deliveries.js';
import { createStudentProfiles, studentProfileMigration } from './student-profiles.js';
export type { StudentProfiles, ProfileBatch, ProfileVersion, ProfileSettings } from './student-profiles.js';
export { profileSettingsInput } from './student-profiles.js';
export { generalLearningFieldNotes } from './learning-events.js';
export type { LearningEvent } from './learning-events.js';
import { agentSessionMigration, validateAgentSessions } from './agent-sessions.js';
import { sessionMaterialMigration, validateSessionMaterials } from './session-materials.js';
import { personalProjectMigration, readPersonalProjectTitles, validatePersonalProjects } from './personal-projects.js';
import { learningSkillsMigration, validateSkills } from './skills.js';
import { agentExecutionOriginMigration, agentExecutionAuthorityMigration } from './agent-executions.js';
import { activityAgentRouteMigration, validateActivityAgentRoutes } from './agent-routes.js';
import { agentPreferenceMigration, createAgentPreferences, validateAgentPreferences } from './agent-preferences.js';
import { conversationArchiveMigration, createConversationArchives, validateConversationArchives } from './conversation-archives.js';
import { conversationHistoryMigration, createConversationHistory, validateConversationHistory } from './conversation-history.js';
import { assistantChannelMigration, assistantChannelOutboxMigration, createAssistantChannels,
  validateAssistantChannels } from './assistant-channels.js';
import { createScheduledTasks, validateScheduledTasks } from './scheduled-tasks.js';
import { chunkChannelMigrationSql, createChunkChannel } from '@xunjie/storage/chunk-channel';
import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import type { OwnedStorage, Migration } from '@xunjie/storage';
import { createActivitySchema, activitySchema, courseActivityResultSchema, courseProgressInputSchema } from '@xunjie/contracts/learning-data';
import type { CreateActivity, LearningActivity, CourseActivityResult } from '@xunjie/contracts/learning-data';
import { teachingDependencyCallSchema } from '@xunjie/contracts/teaching-agent';
import { isTeachingDependencyRead } from './dependency-semantics.js';
import { createCourseActivitySchema, courseActivityBindingSchema } from '@xunjie/contracts/courses';
import type { CourseActivityBinding, CourseBindingAuthority, CourseUpgradeProof } from '@xunjie/contracts/courses';
import { spaceIdentitySchema, type SpaceIdentity, type SpaceAuthority } from '@xunjie/contracts/spaces';
import { createWorks, workMigration, validateWorks } from './works.js';
import type { PdfIndexNotice } from './pdf-index.js';
import { workspaceIndexMigration } from './workspace-index-store.js';
import { pdfIndexMigration } from './pdf-index-schema.js';
import { createPdfMaterials, pdfMaterialMigration, validatePdfMaterials } from './pdf-materials.js';
import { createPersonalMaterials, personalMaterialMigration, sessionPresentationsMigration, validatePersonalMaterials } from './personal-materials.js';
import { workspaceHistoryIndexMigration } from './workspace-history-index.js';
export { createWorkspaceHistoryIndex } from './workspace-history-index.js';
import { createIndexedMaterialReader, createMaterialSearch, type PdfPageLookup } from './material-search.js';
import { createQuestionDrafts, questionDraftMigration, validateQuestionDrafts } from './drafts.js';
import { createActionIntents, actionIntentMigration, validateActionIntents } from './intents.js';
import type { ActionIntentOptions } from './intents.js';
import { createExecutions, executionActionTextMigration, executionMigration, agentExecutionMigration, validateExecutions } from './executions.js';
import { createExecutionRecords, executionRecordMigration, validateExecutionRecords } from './execution-records.js';
import { nativeSessionMigration, validateNativeSessions } from './native-sessions.js';
import { nativeChannelMigration, nativeChannelTargetMigration, nativeChannelObservationMigration, nativeChannelCancellationMigration, nativeChannelCleanupMigration, validateNativeChannel } from './native-channel.js';
import type { createNativeChannel } from './native-channel.js';
import { channelExecutionMigration, channelCheckpointMigration, validateChannelExecutions } from './channel-executions.js';
import { sessionRecoveryMigration } from './session-checkpoints.js';
import { teacherWorkspaceMigration, teacherWorkspaceRecoveryMigration, teacherWorkspaceSettingsMigration,
  validateTeacherWorkspace } from './teacher-workspace.js';
import { componentDeletionMigration, componentPresentationMigration, createTeacherComponentLibrary, teacherComponentLibraryMigration, validateTeacherComponentLibrary } from './teacher-component-library.js';
import type { NativeSessionHostOptions } from './native-sessions.js';
export type { ActionIntentOptions } from './intents.js';
export type { NativeSessionHostOptions } from './native-sessions.js';
export { collectExecutionBoundary, validateExecutionBoundary, executionMaintenanceFormatVersion, executionMaintenanceKind } from './maintenance.js';
export type { ExecutionBoundaryMaterial, UnresolvedCommand, UnresolvedDisposition } from './maintenance.js';
export { createMaterialSearch } from './material-search.js';
export { createSkills, learningSkillsMigration, validateSkills } from './skills.js';
export { createTeacherWorkspace, teacherWorkspaceMigration, teacherWorkspaceRecoveryMigration,
  teacherWorkspaceSettingsMigration, validateTeacherWorkspace, type TeacherWorkspaceDependencies } from './teacher-workspace.js';
export { createTeacherComponentLibrary, teacherComponentLibraryMigration, teacherComponentLibrarySourceSpecs,
  validateTeacherComponentLibrary, type TeacherComponentLibrary } from './teacher-component-library.js';
export type { SkillsOwner } from './skills.js';

export const learningMigrations: readonly Migration[] = [{ version: 1, name: 'course-free-activities', sql: `
  CREATE TABLE activities (id uuid PRIMARY KEY,space_environment_id uuid NOT NULL,space_id uuid NOT NULL,
    principal_id uuid NOT NULL,body jsonb NOT NULL);
  CREATE INDEX activities_scope ON activities(space_environment_id,space_id,principal_id);
  CREATE TABLE activity_requests (request_id uuid PRIMARY KEY,space_environment_id uuid NOT NULL,
    space_id uuid NOT NULL,principal_id uuid NOT NULL);
` }, workMigration, { version: 3, name: 'course-activity-coordination', sql: `
  CREATE TABLE course_activity_requests (request_id uuid PRIMARY KEY,space_environment_id uuid NOT NULL,
    space_id uuid NOT NULL,principal_id uuid NOT NULL,release_id uuid NOT NULL,association_id uuid NOT NULL,
    activity_id uuid NOT NULL,input_digest text NOT NULL,state text NOT NULL CHECK(state IN ('pending','accepted','rejected')),
    binding jsonb,result jsonb,error text,updated_at timestamptz NOT NULL DEFAULT clock_timestamp());
  CREATE INDEX course_activity_requests_scope ON course_activity_requests(space_environment_id,space_id,principal_id);
` }, questionDraftMigration, actionIntentMigration, executionMigration, nativeSessionMigration, sessionRecoveryMigration, nativeChannelMigration,
executionActionTextMigration, channelExecutionMigration, nativeChannelTargetMigration, nativeChannelObservationMigration,
nativeChannelCancellationMigration, nativeChannelCleanupMigration, channelCheckpointMigration, agentExecutionMigration, activityAgentRouteMigration,
{ version: 19, name: 'learning-owner-agent-chunk-channel', sql: chunkChannelMigrationSql }, agentExecutionOriginMigration, agentPreferenceMigration, agentExecutionAuthorityMigration, pdfMaterialMigration, personalMaterialMigration, teachingArtifactMigration, conversationArchiveMigration, conversationHistoryMigration, executionRecordMigration, studyCopyMigration, schoolDeliveryMigration,
agentSessionMigration, sessionMaterialMigration, personalProjectMigration, learningSkillsMigration, courseHistoryMigration,
teacherWorkspaceMigration, { version: 37, name: 'shared-material-originals', sql: `
  -- NULL preserves the document-id locator and frozen wire representation of historical PDFs.
  ALTER TABLE pdf_documents ADD COLUMN resource_id uuid;
  ALTER TABLE study_copy_cache ADD COLUMN resource_id uuid;
` }, teacherWorkspaceSettingsMigration, teacherWorkspaceRecoveryMigration, pdfIndexMigration, submissionNoticeMigration,
workspaceHistoryIndexMigration, workspaceIndexMigration, submissionFeedbackMigration, assistantChannelMigration,
assistantChannelOutboxMigration, submissionNumberMigration, studentProfileMigration, teacherComponentLibraryMigration, componentPresentationMigration, componentDeletionMigration,
{ version: 52, name: 'saved-course-originals', sql: `
  CREATE TABLE saved_course_originals (
    save_id text PRIMARY KEY,
    identity jsonb NOT NULL,
    release_id uuid NOT NULL,
    material_id uuid NOT NULL,
    title text NOT NULL,
    resource_id uuid NOT NULL
  );
` }, sessionPresentationsMigration];
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scope = (identity: SpaceIdentity) => [identity.environmentId, identity.spaceId, identity.principalId];

export type SavedCourseOriginal = {
  identity: SpaceIdentity; releaseId: string; materialId: string; title: string; resourceId: string;
};

export function createSavedCourseOriginals(storage: OwnedStorage) {
  return {
    async retain({ identity, releaseId, materialId, title, resourceId }: SavedCourseOriginal) {
      const subject = scope(identity);
      const saveId = 'saved-course-original:' + canonicalDigest([...subject, identity.kind, releaseId, materialId]);
      const pin = 'desktop-course-original:' + canonicalDigest([...subject, resourceId]);
      await storage.request({ requestId: saveId, fingerprint: canonicalDigest([title, resourceId]) }, async tx => {
        await tx.reference(pin, resourceId);
        await tx.query(`INSERT INTO saved_course_originals (save_id,identity,release_id,material_id,title,resource_id)
          VALUES ($1,$2,$3,$4,$5,$6)`, [saveId, identity, releaseId, materialId, title, resourceId]);
        return null;
      });
    },
    async list(): Promise<SavedCourseOriginal[]> {
      const { rows } = await storage.read<Omit<SavedCourseOriginal, 'identity'> & { identity: unknown }>(
        `SELECT identity,release_id AS "releaseId",material_id AS "materialId",title,resource_id AS "resourceId"
          FROM saved_course_originals ORDER BY save_id`);
      return rows.map(row => ({ ...row, identity: spaceIdentitySchema.parse(row.identity) }));
    },
  };
}

const fail = (code: 'missing' | 'forbidden' | 'identity-conflict' | 'invalid'): never => { throw new StorageError(code); };
const definitive = (error: unknown) => error instanceof StorageError
  && ['forbidden', 'missing', 'corrupt', 'invalid'].includes(error.code);

function operationId(value: string) {
  const bytes = createHash('sha256').update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 15) | 64; bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function requestResult(row: Record<string, unknown>): CourseActivityResult {
  return courseActivityResultSchema.parse({ requestId: row.request_id, state: row.state,
    activity: row.state === 'accepted' ? row.result : null, error: row.error ?? null });
}

export async function validateLearningData(storage: OwnedStorage) {
  await validateTeacherComponentLibrary(storage);
  await validateTeacherWorkspace(storage);
  await validateSkills(storage);
  await validatePersonalProjects(storage);
  await validateAgentSessions(storage);
  await validateSessionMaterials(storage);
  await validateStudyCopies(storage);
  await validateSchoolDeliveries(storage);
  await validateTeachingArtifacts(storage);
  await validateConversationArchives(storage);
  await validateConversationHistory(storage);
  await validateAssistantChannels(storage);
  await validateScheduledTasks(storage);
  await validatePdfMaterials(storage);
  await validatePersonalMaterials(storage);
  await validateAgentPreferences(storage);
  await createChunkChannel(storage).validate(value => {
    const call = teachingDependencyCallSchema.safeParse(value);
    return call.success && isTeachingDependencyRead(call.data);
  });
  await validateActivityAgentRoutes(storage);
  await validateWorks(storage);
  await validateQuestionDrafts(storage);
  await validateActionIntents(storage);
  await validateExecutionRecords(storage);
  await validateExecutions(storage);
  await validateNativeSessions(storage);
  await validateNativeChannel(storage);
  await validateChannelExecutions(storage);
  const { rows } = await storage.read('SELECT id,body,space_environment_id,space_id,principal_id FROM activities');
  for (const row of rows) {
    const a = activitySchema.parse(row.body);
    if (a.activityId !== row.id || a.identity.environmentId !== row.space_environment_id || a.identity.spaceId !== row.space_id
      || a.identity.principalId !== row.principal_id || a.target.environmentId !== storage.owner.environmentId
      || a.target.serviceId !== storage.owner.serviceId) throw new StorageError('corrupt');
  }
  const { rows: requests } = await storage.read(`SELECT request_id,space_environment_id,space_id,principal_id,release_id,
    association_id,activity_id,state,binding,result,error FROM course_activity_requests`);
  for (const row of requests) {
    const state = requestResult(row);
    if (row.binding !== null && row.binding !== undefined) {
      const binding = courseActivityBindingSchema.parse(row.binding);
      if (binding.releaseId !== row.release_id) throw new StorageError('corrupt');
    }
    if (state.state === 'accepted') {
      const activity = state.activity;
      if (!activity || activity.activityId !== row.activity_id || !activity.course
        || activity.course.releaseId !== row.release_id
        || activity.identity.environmentId !== row.space_environment_id || activity.identity.spaceId !== row.space_id
        || activity.identity.principalId !== row.principal_id) throw new StorageError('corrupt');
    }
    if (state.state === 'rejected' && !state.error) throw new StorageError('corrupt');
  }
}

/** Only this module writes activities. Authority supplies a narrow, current member binding. */
export function createLearningData(storage: OwnedStorage, authority: SpaceAuthority, courses?: CourseBindingAuthority & {
    latestEligibleRelease?(identity: SpaceIdentity, binding: CourseActivityBinding): Promise<string | null>;
  },
  actions: ActionIntentOptions = {}, native?: NativeSessionHostOptions, channel?: ReturnType<typeof createNativeChannel>,
  assertArtifactAdoption?: ArtifactAdoptionGuard, pdfIndex?: { notice: PdfIndexNotice; lookup?: PdfPageLookup; wake(identity: SpaceIdentity): void },
  captureLearningEvents = false) {
  async function access(identity: SpaceIdentity) {
    const target = await authority.resolveBinding(identity);
    if (target.environmentId !== storage.owner.environmentId || target.serviceId !== storage.owner.serviceId || target.version !== 1) fail('forbidden');
    return target;
  }
  async function courseAuthorize(identity: SpaceIdentity, activity: LearningActivity) {
    if (!activity.course) return;
    const courseAuthority = courses;
    if (!courseAuthority) return fail('forbidden');
    await courseAuthority.authorize(identity, activity.course);
  }
  async function currentCourse(identity: SpaceIdentity, activity: LearningActivity) {
    const previous = activity.course;
    if (previous && !activity.purpose && courses?.latestEligibleRelease) {
      const releaseId = await courses.latestEligibleRelease(identity, previous);
      if (releaseId && releaseId !== previous.releaseId) {
        const { target, activityId } = activity;
        const requestId = operationId(`upgrade:${activityId}:${previous.releaseId}:${releaseId}`);
        const associationId = operationId(`course-association:${requestId}`);
        const inputDigest = fingerprint({ identity, target, activityId, releaseId });
        const prepared = await courses.prepare({ associationId, requestId, identity, target, activityId, releaseId, inputDigest });
        if (!prepared.binding || prepared.binding.associationId !== associationId || prepared.binding.releaseId !== releaseId
          || !sameTask(previous, prepared.binding)) return fail('identity-conflict');
        const confirmed = await courses.confirm({ associationId, requestId, inputDigest });
        const next = confirmed.binding;
        if (confirmed.state !== 'accepted' || !next || next.associationId !== associationId || next.releaseId !== releaseId
          || !sameTask(previous, next)) return fail('forbidden');
        await courses.authorize(identity, next);
        await storage.request({ requestId: `course-upgrade:${requestId}`, fingerprint: inputDigest }, async tx => {
          const { rows: [row] } = await tx.query('SELECT body FROM activities WHERE id=$1 FOR UPDATE', [activityId]);
          if (!row) return fail('missing');
          const locked = activitySchema.parse(row.body);
          if (locked.course?.releaseId === previous.releaseId) {
            await allowRegistrationUpdate(tx, locked);
            await replaceCourse(tx, locked, next);
          }
          return null;
        });
        activity = await readForInspection(identity, activityId);
      }
    }
    await courseAuthorize(identity, activity);
    return activity;
  }
  async function open(identity: SpaceIdentity, activityId: string): Promise<LearningActivity> {
    return currentCourse(identity, await readForInspection(identity, activityId));
  }
  /** Only the activity owner's official course transition can advance an execution context. */
  async function confirmsCourseUpgrade(identity: SpaceIdentity, activityId: string, proof: CourseUpgradeProof) {
    const current = await open(identity, activityId);
    if (!current.course || current.purpose || current.course.releaseId === proof.previousReleaseId
      || canonicalDigest([current.target, current.course]) !== proof.currentDigest) return false;
    const { rows: [row] } = await storage.read(`SELECT course_history->$7::text AS previous FROM activities
      WHERE id=$1 AND space_environment_id=$2 AND space_id=$3 AND principal_id=$4
      AND body->'target'=$5::jsonb AND body->'course'=$6::jsonb`, [activityId, ...scope(identity),
      JSON.stringify(current.target), JSON.stringify(current.course), proof.previousReleaseId]);
    return !!row?.previous && canonicalDigest(row.previous) === proof.previousDigest;
  }
  /**
   * Host-only fixed activity metadata for a controlled inspection authorization decision. It does
   * not grant course access; the product host separately rechecks the course/member facts and
   * never exposes this method through a student route.
   */
  async function readForInspection(identity: SpaceIdentity, activityId: string): Promise<LearningActivity> {
    await access(identity); z.uuid().parse(activityId);
    const { rows: [row] } = await storage.read(`SELECT body FROM activities
      WHERE space_environment_id=$1 AND space_id=$2 AND principal_id=$3 AND id=$4`, [...scope(identity), activityId]);
    if (!row) return fail('missing');
    return activitySchema.parse(row.body);
  }
  async function list(identity: SpaceIdentity): Promise<LearningActivity[]> {
    await access(identity);
    const { rows } = await storage.read(`SELECT body FROM activities WHERE space_environment_id=$1 AND space_id=$2 AND principal_id=$3
      ORDER BY id`, scope(identity));
    const visible: LearningActivity[] = [];
    for (const row of rows) {
      const activity = activitySchema.parse(row.body);
      if (activity.purpose === 'preview') continue;
      if (!activity.course) { visible.push(activity); continue; }
      try { visible.push(await currentCourse(identity, activity)); }
      catch (error) {
        // Revoked eligibility hides the course projection. A lost or corrupt version still
        // appears in the owner's own list; opening it reports the missing/corrupt basis.
        if (!(error instanceof StorageError)) throw error;
        if (error.code === 'forbidden') continue;
        if (error.code === 'missing' || error.code === 'corrupt') { visible.push(activity); continue; }
        throw error;
      }
    }
    return visible;
  }
  async function listForHome(identity: SpaceIdentity) {
    const activities = await list(identity);
    const projectTitles = await readPersonalProjectTitles(storage, identity, activities);
    return { activities, projectTitles };
  }
  async function create(identity: SpaceIdentity, value: CreateActivity): Promise<LearningActivity> {
    const target = await access(identity);
    const input = createActivitySchema.parse(value);
    const receipt = await storage.request({ requestId: input.requestId, fingerprint: fingerprint({ identity, target, input }) }, async tx => {
      const activity: LearningActivity = { activityId: randomUUID(), identity, target, goal: input.goal, question: input.question,
        references: input.references, status: 'open', createdAt: new Date().toISOString() };
      await tx.query('INSERT INTO activities VALUES ($1,$2,$3,$4,$5)', [activity.activityId, ...scope(identity), JSON.stringify(activity)]);
      await tx.query('INSERT INTO activity_requests VALUES ($1,$2,$3,$4)', [input.requestId, ...scope(identity)]);
      return activity;
    });
    return activitySchema.parse(receipt.result);
  }
  async function createLessonPreview(identity: SpaceIdentity, goal: string, lessonPreview: NonNullable<LearningActivity['lessonPreview']>) {
    const target = await access(identity);
    const activityId = operationId(JSON.stringify(['lesson-preview', ...scope(identity), lessonPreview.courseId, lessonPreview.draftId, lessonPreview.revision]));
    const existing = await storage.receipt('lesson-preview:' + activityId);
    if (existing) return { activityId }; // A draft revision has one private workspace, also across host updates.
    const receipt = await storage.request({ requestId: 'lesson-preview:' + activityId, fingerprint: fingerprint({ goal, lessonPreview }) }, async tx => {
      const activity = activitySchema.parse({ activityId, identity, target, goal, question: '', references: [], status: 'open',
        createdAt: new Date().toISOString(), purpose: 'preview', lessonPreview });
      await tx.query('INSERT INTO activities VALUES ($1,$2,$3,$4,$5)', [activityId, ...scope(identity), JSON.stringify(activity)]);
      return { activityId };
    });
    return receipt.result;
  }
  async function markRejected(requestId: string, inputDigest: string, error: unknown) {
    const code = error instanceof StorageError ? error.code : 'unavailable';
    await storage.request({ requestId: `${requestId}:reject:${code}`, fingerprint: inputDigest }, async tx => {
      const { rows: [row] } = await tx.query('SELECT * FROM course_activity_requests WHERE request_id=$1 FOR UPDATE', [requestId]);
      if (!row) return fail('missing');
      if (row.state === 'pending') {
        await tx.query(`UPDATE course_activity_requests SET state='rejected',error=$2,updated_at=clock_timestamp()
          WHERE request_id=$1`, [requestId, code]);
        return { requestId, state: 'rejected', activity: null, error: code };
      }
      return requestResult(row);
    }).catch(() => undefined);
  }
  /** Two-owner protocol: register -> prepare -> persist pending -> confirm -> visible commit. */
  async function createCourse(identity: SpaceIdentity, value: unknown): Promise<LearningActivity> {
    const target = await access(identity);
    const courseAuthority = courses;
    if (!courseAuthority) return fail('forbidden');
    const input = createCourseActivitySchema.parse(value);
    const inputDigest = fingerprint({ identity, target, releaseId: input.releaseId, ...(input.purpose ? { purpose: input.purpose } : {}) });
    const associationId = operationId(`course-association:${input.requestId}`);
    const activityId = operationId(`course-activity:${input.requestId}`);
    const registered = await storage.request({ requestId: `${input.requestId}:register`, fingerprint: inputDigest }, async tx => {
      await tx.query(`INSERT INTO course_activity_requests(request_id,space_environment_id,space_id,principal_id,release_id,
        association_id,activity_id,input_digest,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending')
        ON CONFLICT(request_id) DO NOTHING`, [input.requestId, ...scope(identity), input.releaseId, associationId, activityId, inputDigest]);
      const { rows: [row] } = await tx.query('SELECT * FROM course_activity_requests WHERE request_id=$1', [input.requestId]);
      if (!row || row.space_environment_id !== identity.environmentId || row.space_id !== identity.spaceId
        || row.principal_id !== identity.principalId || row.release_id !== input.releaseId
        || row.association_id !== associationId || row.activity_id !== activityId || row.input_digest !== inputDigest) return fail('identity-conflict');
      return requestResult(row);
    });
    const state = courseActivityResultSchema.parse(registered.result);
    if (state.state === 'rejected') throw new StorageError((state.error ?? 'missing') as 'missing');
    const { rows: [current] } = await storage.read(`SELECT state,error FROM course_activity_requests
      WHERE request_id=$1 AND space_environment_id=$2 AND space_id=$3 AND principal_id=$4`, [input.requestId, ...scope(identity)]);
    if (!current) return fail('missing');
    if (current.state === 'accepted') return open(identity, activityId);
    if (current.state === 'rejected') throw new StorageError((current.error ?? 'missing') as 'missing');
    let prepared;
    try {
      prepared = await courseAuthority.prepare({ associationId, requestId: input.requestId, identity, target, activityId,
        releaseId: input.releaseId, inputDigest });
    } catch (error) { if (definitive(error)) await markRejected(input.requestId, inputDigest, error); throw error; }
    if (!prepared.binding || prepared.state === 'rejected') {
      const error = new StorageError((prepared.error ?? 'missing') as 'missing');
      await markRejected(input.requestId, inputDigest, error); throw error;
    }
    await storage.request({ requestId: `${input.requestId}:bind`, fingerprint: fingerprint({ associationId, binding: prepared.binding }) }, async tx => {
      const { rows: [row] } = await tx.query('SELECT state FROM course_activity_requests WHERE request_id=$1 FOR UPDATE', [input.requestId]);
      if (!row) return fail('missing');
      if (row.state !== 'pending') return null;
      await tx.query(`UPDATE course_activity_requests SET binding=$2,updated_at=clock_timestamp() WHERE request_id=$1`,
        [input.requestId, JSON.stringify(prepared.binding)]);
      return null;
    });
    try { await courseAuthority.confirm({ associationId, requestId: input.requestId, inputDigest }); }
    catch (error) { if (definitive(error)) await markRejected(input.requestId, inputDigest, error); throw error; }
    const receipt = await storage.request({ requestId: input.requestId, fingerprint: inputDigest }, async tx => {
      const { rows: [row] } = await tx.query('SELECT * FROM course_activity_requests WHERE request_id=$1 FOR UPDATE', [input.requestId]);
      if (!row) return fail('missing');
      if (row.state === 'accepted') return activitySchema.parse(row.result);
      if (row.state === 'rejected') throw new StorageError((row.error ?? 'missing') as 'missing');
      const activity: LearningActivity = { activityId, identity, target, goal: prepared.binding!.taskTitle, question: '',
        references: [], status: 'open', createdAt: new Date().toISOString(), course: prepared.binding!, ...(input.purpose ? { purpose: input.purpose } : {}) };
      await tx.query('INSERT INTO activities VALUES ($1,$2,$3,$4,$5)', [activityId, ...scope(identity), JSON.stringify(activity)]);
      await tx.query('INSERT INTO activity_requests VALUES ($1,$2,$3,$4)', [input.requestId, ...scope(identity)]);
      await tx.query(`UPDATE course_activity_requests SET state='accepted',result=$2,error=NULL,updated_at=clock_timestamp()
        WHERE request_id=$1`, [input.requestId, JSON.stringify(activity)]);
      return activity;
    });
    // Confirm readability through the same public path before reporting success.
    return open(identity, activitySchema.parse(receipt.result).activityId);
  }
  async function courseResult(identity: SpaceIdentity, requestId: string): Promise<CourseActivityResult | null> {
    await access(identity); z.uuid().parse(requestId);
    const { rows: [row] } = await storage.read(`SELECT * FROM course_activity_requests
      WHERE request_id=$1 AND space_environment_id=$2 AND space_id=$3 AND principal_id=$4`, [requestId, ...scope(identity)]);
    if (!row) return null;
    const result = requestResult(row);
    if (result.activity) return { ...result, activity: await open(identity, result.activity.activityId) };
    return result;
  }
  async function receipt(identity: SpaceIdentity, requestId: string): Promise<LearningActivity | null> {
    await access(identity); z.uuid().parse(requestId);
    const { rows } = await storage.read(`SELECT request_id FROM activity_requests
      WHERE request_id=$1 AND space_environment_id=$2 AND space_id=$3 AND principal_id=$4`, [requestId, ...scope(identity)]);
    if (!rows.length) return null;
    const result = await storage.receipt(requestId);
    if (!result) return null;
    const activity = activitySchema.parse(result.result);
    await courseAuthorize(identity, activity);
    return activity;
  }
  async function setStatus(identity: SpaceIdentity, value: { requestId: string; activityId: string; status: 'open' | 'closed' }) {
    await access(identity);
    const input = z.object({ requestId: z.uuid(), activityId: z.uuid(), status: z.enum(['open', 'closed']) }).strict().parse(value);
    const { rows: [preview] } = await storage.read(`SELECT body FROM activities WHERE space_environment_id=$1
      AND space_id=$2 AND principal_id=$3 AND id=$4`, [...scope(identity), input.activityId]);
    if (!preview) return fail('missing');
    const before = activitySchema.parse(preview.body);
    // External eligibility and resource reads stay outside the activity transaction.
    await courseAuthorize(identity, before);
    const receipt = await storage.request({ requestId: input.requestId, fingerprint: fingerprint({ identity, input }) }, async tx => {
      const { rows: [row] } = await tx.query(`SELECT body FROM activities WHERE space_environment_id=$1
        AND space_id=$2 AND principal_id=$3 AND id=$4 FOR UPDATE`, [...scope(identity), input.activityId]);
      if (!row) return fail('missing');
      const existing = activitySchema.parse(row.body);
      const activity = activitySchema.parse({ ...existing, status: input.status });
      await tx.query('UPDATE activities SET body=$2 WHERE id=$1', [input.activityId, JSON.stringify(activity)]);
      await tx.query('INSERT INTO activity_requests VALUES ($1,$2,$3,$4)', [input.requestId, ...scope(identity)]);
      return activity;
    });
    const activity = activitySchema.parse(receipt.result);
    // Cached receipts must not bypass the current course projection either.
    await courseAuthorize(identity, activity);
    if (activity.status === 'closed') await executions.closeActivity(identity, activity.activityId);
    return activity;
  }
  async function setCourseProgress(identity: SpaceIdentity, value: unknown) {
    const input = courseProgressInputSchema.parse(value);
    const before = await open(identity, input.activityId);
    const course = before.course;
    if (!course || before.purpose === 'preview') return fail('forbidden');
    if (input.objectiveIndex >= (course.checklist ?? course.objectives).length) return fail('invalid');
    await storage.request({ requestId: input.requestId, fingerprint: fingerprint({ identity, input }) }, async tx => {
      const { rows: [row] } = await tx.query(`SELECT body FROM activities WHERE space_environment_id=$1
        AND space_id=$2 AND principal_id=$3 AND id=$4 FOR UPDATE`, [...scope(identity), input.activityId]);
      if (!row) return fail('missing');
      const existing = activitySchema.parse(row.body);
      if (existing.status !== 'open' || existing.course?.releaseId !== course.releaseId) return fail('forbidden');
      const completed = new Set(existing.completedObjectives);
      if (input.completed) completed.add(input.objectiveIndex);
      else completed.delete(input.objectiveIndex);
      const activity = activitySchema.parse({ ...existing, completedObjectives: [...completed].sort((a, b) => a - b) });
      await tx.query('UPDATE activities SET body=$2 WHERE id=$1', [activity.activityId, JSON.stringify(activity)]);
      await tx.query('INSERT INTO activity_requests VALUES ($1,$2,$3,$4)', [input.requestId, ...scope(identity)]);
      return activity;
    });
    return open(identity, input.activityId);
  }
  const works = createWorks(storage, open, captureLearningEvents);
  const pdf = createPdfMaterials(storage, open, courses, pdfIndex?.notice);
  const materials = createPersonalMaterials(storage, open);
  const indexedPages = pdfIndex?.lookup ? createIndexedMaterialReader(pdfIndex.lookup, (who, scope, id) => {
    if (typeof scope === 'string') return pdf.reading(who, scope, id);
    if (scope.kind !== 'workspace') throw new StorageError('forbidden');
    return pdf.reading(who, scope.activityId, id);
  }) : undefined;
  const search = createMaterialSearch({ open, ...(courses ? { courses } : {}), pdf, personal: materials,
    ...(indexedPages ? { indexedPages } : {}),
    async library(identity, activityId) {
      if ((await open(identity, activityId)).purpose === 'preview') throw new StorageError('forbidden');
      const [notes, documents] = await Promise.all([materials.list(identity, activityId), pdf.list(identity, activityId)]);
      return { pdfDocuments: documents.filter(d => !d.removedAt && !d.courseSource).map(({ documentId, sha256 }) => ({ documentId, sha256 })),
        personalReferences: notes.filter(note => !note.removedAt).map(note => {
          const version = note.versions.find(v => v.version === note.currentVersion);
          if (!version) throw new StorageError('corrupt');
          return { source: { kind: 'personal-material', activityId, materialId: note.materialId,
            version: version.version, sha256: version.sha256 } };
        }) };
    } });
  const drafts = createQuestionDrafts(storage, { activity: open, works, courses });
  const intents = createActionIntents(storage, { activity: open, works, drafts, ...actions });
  const executionRecords = createExecutionRecords(storage, { activity: open, works, captureLearningEvents });
  const executions = createExecutions(storage, { activity: open, works, ...(channel ? { channel } : {}),
    ...(native ? { native: { ...native, activity: open, works,
      authorizeComponent: async (identity, activity, action) => {
        if (!activity.course || !courses?.verifyComponentReference) throw new StorageError('forbidden');
        await courses.verifyComponentReference(identity, { releaseId: activity.course.releaseId,
          key: action.execution.instance.key, definitionDigest: action.execution.instance.definitionDigest });
      } } } : {}) });
  return { create, createCourse, createLessonPreview, courseResult, list, listForHome, open, readForInspection, confirmsCourseUpgrade, receipt, setStatus, setCourseProgress, artifacts: createTeachingArtifacts(storage, open, assertArtifactAdoption), works, pdf, materials, search, indexedPages, drafts, intents, executions, executionRecords,
    studyCopies: createStudyCopies(storage, pdfIndex), schoolDeliveries: createSchoolDeliveries(storage, { activity: open }),
    agentPreferences: createAgentPreferences(storage, access),
    studentProfiles: createStudentProfiles(storage, open),
    conversationArchives: createConversationArchives(storage, access),
    conversationHistory: createConversationHistory(storage, access),
    assistantChannels: createAssistantChannels(storage),
    scheduledTasks: createScheduledTasks(storage),
    validate: () => validateLearningData(storage) };
}
