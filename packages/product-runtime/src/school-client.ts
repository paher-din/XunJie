import { teacherTaskSummarySchema } from '@xunjie/contracts/teacher-agent';
import { teachingArtifactSchema, teachingArtifactRevisionSchema, teachingArtifactCandidateSchema, teachingArtifactReceiptSchema, teachingArtifactResourceSchema } from '@xunjie/contracts/teaching-artifacts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, unlink } from 'node:fs/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { spaceIdentitySchema, learningTargetSchema, schoolAccountSchema, memberPermissionsSchema } from '@xunjie/contracts/spaces';
import { activitySchema, courseActivityResultSchema, conversationArchiveStateSchema, conversationHistoryStateSchema, conversationHistoryUpdateSchema,
  conversationArchiveSetSchema, conversationArchiveImportSchema, type LearningActivity } from '@xunjie/contracts/learning-data';
import { courseCatalogSchema, courseMaterialContentSchema, courseMaterialPartSchema, courseReleaseSchema } from '@xunjie/contracts/courses';
import { courseCatalogTag } from './learning-http/course-catalog.js';
import { manifestAlgorithm, manifestDependencies, manifestResources, componentAlgorithmBundleSchema, componentBundleSchema, componentDependencyContentSchema,
  componentRuntimeResourceContentSchema, componentPreparationReportsSchema,
  componentPreparationReportReceiptSchema, componentPreparationReportSubmissionSchema } from '@xunjie/contracts/components';
import { executionQuerySchema, executionControlReceiptSchema, checkpointPageSchema, executionHistoryPageSchema, anyExecutionActionSchema, isCourseExecutionPlanV2, canonicalValue, executionDeviceSchema,
  executionArtifactSchema, type ExecutionQuery } from '@xunjie/contracts/execution';
import { questionDraftViewSchema } from '@xunjie/contracts/question-drafts';
import { pdfDocumentSchema, pdfReadingSchema, pdfSearchResultSchema } from '@xunjie/contracts/pdf-materials';
import { personalMaterialSchema, personalMaterialVersionContentSchema, personalMaterialReadResultSchema, materialSearchInputSchema, materialSearchResultSchema } from '@xunjie/contracts/personal-materials';
import { actionViewSchema, actionReceiverSchema } from '@xunjie/contracts/action-intents';
import { teachingInteractionSettingsSchema } from '@xunjie/contracts/teaching-agent';
import { sessionSkillSelectSchema, sessionSkillStateSchema, type SessionSkillsPort } from '@xunjie/contracts/agent-skills';
import { schoolAcquisitionInputSchema, schoolAcquisitionReceiptSchema, schoolSubmissionInputSchema,
  schoolSubmissionReceiptSchema, schoolSubmissionSchema, schoolSubmissionListSchema } from '@xunjie/contracts/school-deliveries';
import { studyTransferSchema } from '@xunjie/contracts/study-copies';
import { courseBindingStateSchema } from '@xunjie/contracts/courses';
import type { SpaceAuthority, LearningTarget } from '@xunjie/contracts/spaces';
import type { CourseBindingAuthority, CourseUpgradeProof } from '@xunjie/contracts/courses';
import type { createLearningData } from '@xunjie/learning-space';
import { routeArtifacts } from './learning-http/index.js';
import { modelDeviceTaskSchema } from '@xunjie/model-gateway/device-tasks';
import { routeModels } from '@xunjie/model-gateway/wire';
import { ModelCapabilityError } from '@xunjie/model-gateway/capabilities';
import { createLearningModelService, createLearningModelClient } from '@xunjie/model-gateway/service';
import { modelOriginSuccessionSchema, modelOriginRecoveryOperationSchema } from '@xunjie/model-gateway';
import type { createModelGateway } from '@xunjie/model-gateway';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { modelSelectionSchema, selectModelSchema, modelGrantInputSchema, modelGrantSchema, modelAttemptSchema, schoolModelSchema, modelCheckInputSchema, modelSegmentInputSchema, modelChatInputSchema, modelImageInputSchema,
  modelPortableResultSchema, modelSegmentBoundarySchema, modelSegmentProvenanceSchema, modelCapabilityInputSchema, modelCapabilityFailureSchema } from '@xunjie/contracts/model-connections';
import { storageErrorCodes } from '@xunjie/contracts/storage';
import type { RuntimeEnvironment } from '@xunjie/contracts/product-runtime';
import { acquireLock, atomicJson, exists, readJson } from './io.js';
import { boundedJsonResponse, runtimeResourcePathPattern, courseFileResponseLimit, withDownloadDeadline,
  executionArtifactRoute, executionArtifactResponseBytes } from './resource-response.js';
import { createStudyDownloads } from './study-downloads.js';
import { createOutboundConnection, RuntimeConnectionError } from './connections.js';
import { mergeOptionalSchoolChecks } from './optional-school-checks.js';
import type { InstalledConfiguration } from './runtime.js';
import { openProductRuntime } from './runtime.js';
import { schoolDeviceSetupResultSchema } from './school-device-setup.js';
import type { RecoveryManifest } from './recovery-types.js';
import type { RetirementProof } from './recovery.js';
import { resolveCredential } from './postgres.js';
import { createAgentConnection } from './agent-connections.js';
import { createAgentDependencyClient, type AgentSessionDependencies } from '@xunjie/agents/transport/session-dependencies';
import { createAgentSessionClient } from '@xunjie/agents/transport/session-service';
import { agentDependencyCallSchema, agentSourceDescriptionSchema, agentSourceReadArgsSchema, agentSourceReadResultSchemas,
  type AgentDependencyCall } from '@xunjie/contracts/agent-dependencies';
import { executionRecordEventSchema } from '@xunjie/contracts/execution-records';
import { agentSessionSchema, createAgentSessionSchema, updateAgentSessionSchema, markAgentSessionReadySchema } from '@xunjie/contracts/agent-sessions';
import { agentDispatchPermitSchema, type AgentDispatchPermit } from '@xunjie/contracts/agent-runtime';
import { sameAgentSubject, type AgentSessionPort } from '@xunjie/contracts/agent-service';
import { createLearningQuery, type LearningQuerySource } from '@xunjie/learning-space/learning-data/learning-query';
import { routeAgentSessions, type SessionHttpPort } from './learning-http/sessions-http.js';
import type { AgentSessionDirectory } from './agent-sessions.js';
import { routeExecutionHttp, type ExecutionCommandAuthorization } from './learning-http/execution-http.js';
import { createDownloadedCourses } from '@xunjie/learning-space';
import type { createStudyCopies } from '@xunjie/learning-space';

const connectionProfileSchema = z.object({ version: z.literal(1), localStudy: z.boolean(), connectionId: z.uuid(),
  identity: spaceIdentitySchema, target: learningTargetSchema, account: schoolAccountSchema }).strict();
const schoolRegistrationsReadyKey = 'school-registrations-ready';
type PendingStudyImport = { digest: string; activityIds: string[] };
const grantSchema = z.object({ token: z.string().min(40).max(200), identity: spaceIdentitySchema,
  target: learningTargetSchema, connectionId: z.uuid(), capabilities: z.tuple([z.literal('activity:read'), z.literal('activity:write')]),
  account: schoolAccountSchema.optional(), localStudy: z.object({ version: z.literal(1) }).strict().optional(),
  profile: z.unknown().optional(),
  deviceSetup: z.object({ version: z.number().int().positive() }).strict().optional() });
const connectionSchema = z.object({ requestId: z.uuid(), schoolEndpoint: z.url(), verifier: z.string(),
  clientId: z.uuid(), clientNamespace: z.string(), grant: grantSchema.optional(),
  setupPending: z.boolean().optional(),
  localStudy: z.object({ version: z.literal(1), imported: z.boolean(),
    exportDigest: z.string().optional(), cleanupPending: z.boolean().optional() }).strict().optional(),
  localBinding: z.object({ runtimeConnectionId: z.uuid(), target: learningTargetSchema }).strict().optional(),
  modelBinding: z.object({ runtimeConnectionId: z.uuid(), target: learningTargetSchema }).strict().optional(),
  agentBinding: z.object({ dependencyConnectionId: z.uuid(), executionConnectionId: z.uuid().optional(), target: learningTargetSchema }).strict().optional() });
type Connection = z.infer<typeof connectionSchema>;
const cleanupDestinationSchema = z.object({ connectionId: z.uuid(), schoolEndpoint: z.url().refine(value => {
  const url = new URL(value);
  return value === url.origin && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname));
}) }).strict();
const pairedModelScope = new AsyncLocalStorage<true>();
const modelTaskAuthorization = new AsyncLocalStorage<{
  identity: SpaceIdentity; authorize(fresh?: boolean): Promise<void>;
  authorizePermit?(identity: SpaceIdentity, permit: AgentDispatchPermit, attemptId: string, phase: 'receive' | 'dispatch' | 'active'): Promise<void>;
}>();

function sameExecutionIdentity(current: ExecutionQuery, retained: ExecutionQuery) {
  if (current.requestId !== retained.requestId || current.inputDigest !== retained.inputDigest
    || current.executionRef !== retained.executionRef
    || JSON.stringify(canonicalValue(current.scope)) !== JSON.stringify(canonicalValue(retained.scope)))
    throw new StorageError('identity-conflict');
}

/** Neither page may advance past facts the other owner has not returned yet. */
function mergeExecutionHistory(current: z.infer<typeof executionHistoryPageSchema>, retained: z.infer<typeof executionHistoryPageSchema>) {
  const entries = new Map(current.entries.map(entry => [entry.query.requestId, entry]));
  for (const entry of retained.entries) {
    const existing = entries.get(entry.query.requestId);
    if (existing) sameExecutionIdentity(existing.query, entry.query);
    else entries.set(entry.query.requestId, entry);
  }
  const cutoff = [current.nextCursor, retained.nextCursor].filter((id): id is string => id !== null).sort()[0];
  const visible = [...entries.values()].filter(entry => !cutoff || entry.query.requestId <= cutoff)
    .sort((a, b) => a.query.requestId.localeCompare(b.query.requestId));
  return { entries: visible.slice(0, 32), nextCursor: visible.length > 32 ? visible[31]!.query.requestId : cutoff ?? null };
}

/** Installed client retains only its own verifier and scoped grant, never the school's account database. */
export function createSchoolClient(root: string, environment: RuntimeEnvironment, local?: {
  target: LearningTarget;
  /** Actual model owner; independent of the learning-data target. */
  modelTarget?: LearningTarget;
  /** Explicit catalog owner for local bindings; downloaded catalogs otherwise live locally. */
  courseTarget?: LearningTarget;
  create?(authority: SpaceAuthority, courses: CourseBindingAuthority): ReturnType<typeof createLearningData>;
  studyCopies?: ReturnType<typeof createStudyCopies>;
  forgetPdfIndex?(identity: SpaceIdentity): Promise<void>;
  models?: Awaited<ReturnType<typeof createModelGateway>> | undefined;
  personal?(): Promise<SpaceIdentity>;
  sessions?: SessionHttpPort;
  executionCommandAuthorization?: ExecutionCommandAuthorization;
  dispatchPermit?(): AgentDispatchPermit | undefined;
  withAuthority?<T>(permit: AgentDispatchPermit, work: () => Promise<T>): Promise<T>;
  executions?: ReturnType<typeof createLearningData>['executions'];
  beforeProfileCutoff?(identity: SpaceIdentity, activityId: string): Promise<void>;
  profileBatchQueued?(): void;
  executionEnvironment?(identity: SpaceIdentity): Promise<unknown>;
}) {
  const ref = (id: string) => `school-client-${z.uuid().parse(id)}`;
  const path = (id: string) => join(root, 'credentials', ref(id));
  const cleanupPath = (id: string) => join(root, 'native-channel', z.uuid().parse(id), 'endpoint.json');
  const studyInitializations = new Map<string, Promise<void>>();
  const downloads = createStudyDownloads();
  const downloadScope = new AsyncLocalStorage<AbortSignal>();
  let nextDownloadScan = 0;
  const dispatchAuthorization = new AsyncLocalStorage<AgentDispatchPermit>();
  function confirmedProfile(connection: Connection) {
    const parsed = connectionProfileSchema.safeParse(connection.grant?.profile);
    if (!parsed.success) return null;
    const profile = parsed.data;
    if (!connection.grant || profile.connectionId !== connection.requestId
      || subject(profile.identity) !== subject(connection.grant.identity)
      || JSON.stringify(canonicalValue(profile.target)) !== JSON.stringify(canonicalValue(connection.grant.target)))
      throw new StorageError('identity-conflict');
    return profile;
  }
  const localStudyMode = (connection: Connection) => !!local?.studyCopies && !connection.localBinding && !connection.modelBinding
    && (confirmedProfile(connection)?.localStudy ?? connection.localStudy?.imported === true);
  async function refreshProfile(connection: Connection): Promise<Connection> {
    if (!connection.grant || !local?.studyCopies || connection.localBinding || connection.modelBinding
      || confirmedProfile(connection) || connection.localStudy?.imported) return connection;
    let profile: z.infer<typeof connectionProfileSchema>;
    try {
      const parsed = connectionProfileSchema.safeParse(await call(connection, 'connections/profile', undefined, true));
      if (!parsed.success) return connection; // An unknown protocol is not permission to move any owner.
      profile = parsed.data;
      confirmedProfile({ ...connection, grant: { ...connection.grant, profile } });
    } catch (error) {
      if (error instanceof StorageError && ['missing', 'unavailable'].includes(error.code)) return connection;
      throw error;
    }
    return update(connection.requestId, async () => {
      const current = await read(connection.requestId);
      if (!current.grant || current.grant.token !== connection.grant!.token
        || current.schoolEndpoint !== connection.schoolEndpoint) throw new StorageError('forbidden');
      confirmedProfile({ ...current, grant: { ...current.grant, profile } });
      current.grant.profile = profile;
      current.grant.account = profile.account;
      await atomicJson(path(current.requestId), current);
      return current;
    });
  }
  async function hasSchoolRegistrations(connection: Connection) {
    return await local!.studyCopies!.cached(connection.grant!.identity, schoolRegistrationsReadyKey) === true;
  }
  async function assertStudyIdentity(connection: Connection) {
    if (!connection.grant || !(await list({ rememberCleanup: false })).some(item => item.key === 'school:' + connection.requestId
      && subject(item.identity) === subject(connection.grant!.identity))) throw new StorageError('forbidden');
    if (!await local!.studyCopies!.hasIdentity(connection.grant.identity) && !await hasSchoolRegistrations(connection))
      throw new StorageError('unavailable');
  }
  function studyCourses(connection: Connection, verifyCatalog = true) {
    return createDownloadedCourses(local!.studyCopies!, async identity => {
      if (!connection.grant || subject(identity) !== subject(connection.grant.identity)) throw new StorageError('forbidden');
      await assertStudyIdentity(connection);
    }, (_identity, route) => call(connection, route, undefined, true),
    verifyCatalog ? local!.studyCopies!.assertCachedReleaseAccess : undefined);
  }
  const courseOriginalRoute = /^releases\/([0-9a-f-]{36})(?:\/materials\/([0-9a-f-]{36})(?:\/parts\/(\d+))?)?$/;
  async function readCourseForConnection(connection: Connection, route: string): Promise<unknown> {
    if (route === 'courses') return cacheSchoolRead(connection, route, true);
    const fixed = courseOriginalRoute.exec(route);
    if (!fixed) throw new StorageError('missing');
    const [, releaseId, materialId, part] = fixed;
    const identity = connection.grant!.identity, copies = local!.studyCopies!;
    await copies.assertCachedReleaseAccess(identity, releaseId!);
    const release = courseReleaseSchema.parse(await cacheSchoolRead(connection, 'releases/' + releaseId));
    if (!materialId) return release;
    if (!release.materials.some(material => material.materialId === materialId)) throw new StorageError('missing');
    const courses = createDownloadedCourses(copies, async requested => {
      if (subject(requested) !== subject(identity)) throw new StorageError('forbidden');
    }, (_requested, path) => call(connection, path, undefined, true));
    const content = await courses.readMaterial(identity, release.releaseId, materialId);
    if (part === undefined) return content;
    const offset = Number(part);
    if (!Number.isSafeInteger(offset) || offset >= content.byteLength) throw new StorageError('invalid');
    return { offset, contentBase64: Buffer.from(content.contentBase64, 'base64')
      .subarray(offset, offset + 1024 * 1024).toString('base64') };
  }
  function studyLearning(connection: Connection) {
    if (!local?.create || !connection.grant) throw new StorageError('unavailable');
    return local.create({ resolveBinding: async identity => {
      if (subject(identity) !== subject(connection.grant!.identity)) throw new StorageError('forbidden');
      await assertStudyIdentity(connection); return local.target;
    } }, studyCourses(connection));
  }
  async function cacheSchoolRead(connection: Connection, route: string, refresh = false): Promise<unknown> {
    const copies = local!.studyCopies!, identity = connection.grant!.identity;
    const retained = await copies.cached(identity, route);
    if (retained !== null && !refresh) return retained;
    try {
      const previous = route === 'courses' && retained !== null ? courseCatalogSchema.parse(retained) : null;
      const received = await call(connection, route, undefined, true, previous ? courseCatalogTag(previous.courses) : undefined);
      const value = route === 'courses' ? {
        ...courseCatalogSchema.parse(received ?? previous), checkedAt: new Date().toISOString(),
      } : received;
      await copies.cache(identity, route, value);
      return value;
    } catch (error) {
      // A downloaded copy is usable independently of a temporary school outage.
      if (retained !== null && error instanceof StorageError && error.code === 'unavailable') {
        return route === 'courses' ? { ...courseCatalogSchema.parse(retained), offline: true } : retained;
      }
      throw error;
    }
  }
  async function downloadActivity(connection: Connection, activity: LearningActivity) {
    const fixed = activity.course;
    if (!fixed) return;
    const release = courseReleaseSchema.parse(await cacheSchoolRead(connection, `releases/${fixed.releaseId}`));
    if (release.releaseId !== fixed.releaseId || release.contentDigest !== fixed.contentDigest || release.courseId !== fixed.courseId || release.taskId !== fixed.taskId)
      throw new StorageError('corrupt');
    const courses = studyCourses(connection, false);
    for (const material of fixed.materials) {
      const downloaded = await courses.readMaterial(activity.identity, fixed.releaseId, material.materialId);
      if (downloaded.sha256 !== material.sha256 || downloaded.byteLength !== material.byteLength
        || downloaded.mediaType !== material.mediaType) throw new StorageError('corrupt');
    }
    for (const binding of fixed.components ?? []) {
      const path = `releases/${fixed.releaseId}/components/${binding.key}`;
      await cacheSchoolRead(connection, path);
      await courses.readComponent(activity.identity, fixed.releaseId, binding.key);
      const manifest = binding.definition.manifest;
      if (manifestAlgorithm(manifest)) {
        await cacheSchoolRead(connection, path + '/algorithm');
        await courses.readComponentAlgorithm(activity.identity, fixed.releaseId, binding.key);
      }
      const declaredDeps = manifestDependencies(manifest);
      for (const resource of manifestResources(manifest)) {
        let value: { resourceId: string; sha256: string; byteLength: number; mediaType: string; contentBase64: string } | undefined;
        if (resource.kind === 'runtime') {
          const content = componentRuntimeResourceContentSchema.parse(await cacheSchoolRead(connection, path + '/resources/' + resource.path));
          if (content.path !== resource.path || content.role !== resource.role) throw new StorageError('corrupt');
          value = content;
        } else if (resource.kind === 'dependency') {
          const dependency = declaredDeps.find(item => item.resourceId === resource.resourceId)!;
          const content = componentDependencyContentSchema.parse(await cacheSchoolRead(connection, path + '/dependencies/' + dependency.dependencyId));
          if (content.dependencyId !== dependency.dependencyId) throw new StorageError('corrupt');
          value = content;
        }
        if (value) {
          const bytes = Buffer.from(value.contentBase64, 'base64');
          if (value.resourceId !== resource.resourceId || value.sha256 !== resource.sha256 || value.byteLength !== resource.byteLength
            || value.mediaType !== resource.mediaType || bytes.toString('base64') !== value.contentBase64 || bytes.byteLength !== resource.byteLength
            || createHash('sha256').update(bytes).digest('hex') !== resource.sha256) throw new StorageError('corrupt');
        }
      }
    }
  }

  function scheduleStudy(connection: Connection, key: string, work: () => Promise<void>, background = false) {
    return downloads.schedule(connection.requestId + '/' + key, signal => downloadScope.run(signal, async () => {
      signal.throwIfAborted();
      await assertStudyIdentity(connection);
      await work();
    }), background);
  }
  function prefetch(operation: Promise<void>) {
    // The host poll can retry a disconnected school without holding the foreground open or spinning on a bad file.
    void operation.catch(error => {
      if (error instanceof StorageError && error.code === 'unavailable')
        nextDownloadScan = Math.min(nextDownloadScan, Date.now() + 30_000);
    });
  }
  async function pollStudyDownloads() {
    if (!local?.studyCopies || Date.now() < nextDownloadScan) return;
    nextDownloadScan = Infinity;
    for (const member of await list({ rememberCleanup: false })) {
      const connection = await read(member.key.slice('school:'.length));
      if (!localStudyMode(connection) || !await local.studyCopies.hasIdentity(member.identity) && !await hasSchoolRegistrations(connection)) continue;
      prefetch(scheduleStudy(connection, 'resume', async () => {
        await studyForward(connection, 'activities');
        await finishStudyCleanup(await read(connection.requestId));
      }));
    }
  }
  function ensureRelease(connection: Connection, activity: LearningActivity, background = false): Promise<void> {
    const fixed = activity.course;
    if (!sameAgentSubject(connection.grant!.identity, activity.identity)) return Promise.reject(new StorageError('forbidden'));
    if (!fixed) return Promise.resolve();
    const key = 'study-release/' + fixed.releaseId;
    // Different registrations of the same published task can share its verified originals.
    const fingerprint = createHash('sha256').update(JSON.stringify(canonicalValue([
      fixed.courseId, fixed.taskId, fixed.contentDigest, fixed.materials, fixed.components ?? [],
    ]))).digest('hex');
    return scheduleStudy(connection, key + '/' + fingerprint, async () => {
      const copies = local!.studyCopies!;
      if (await copies.cached(activity.identity, key) === fingerprint) return;
      await downloadActivity(connection, activity);
      downloadScope.getStore()!.throwIfAborted();
      await copies.cache(activity.identity, key, fingerprint);
    }, background);
  }

  async function acknowledgeCourseDownload(connection: Connection, activity: LearningActivity,
    basis: string) {
    const fixed = activity.course;
    if (!fixed || activity.purpose) return;
    const hash = createHash('sha256').update(`school-acquisition/1/${activity.activityId}/${basis}`).digest('hex');
    const requestId = `${hash.slice(0,8)}-${hash.slice(8,12)}-5${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
    const key = `outbox/acquisition/${activity.activityId}/${basis}`;
    const identity = connection.grant!.identity, copies = local!.studyCopies!;
    if ((await copies.cached<{ receipt?: unknown }>(identity, key))?.receipt) return;
    const input = schoolAcquisitionInputSchema.parse({ requestId, releaseId: fixed.releaseId, contentDigest: fixed.contentDigest });
    await copies.cache(identity, key, input);
    const receipt = schoolAcquisitionReceiptSchema.parse(await call(connection, `activity-receipts/${activity.activityId}`, input, true));
    await copies.cache(identity, key, { input, receipt });
  }
  function syncRegistration(connection: Connection, activity: LearningActivity, previous: LearningActivity | null, background = false) {
    if (previous && previous.course?.releaseId === activity.course?.releaseId) {
      if (previous.course?.contentDigest !== activity.course?.contentDigest) return Promise.reject(new StorageError('corrupt'));
      return ensureRelease(connection, activity, background);
    }
    return scheduleStudy(connection, 'registration/' + activity.activityId + '/' + activity.course?.releaseId, async () => {
      await ensureRelease(connection, activity);
      if (previous?.course && activity.course) await acknowledgeCourseDownload(connection, activity, activity.course.releaseId);
      await local!.studyCopies!.importActivities(connection.grant!.identity, [activity]);
    }, background);
  }
  async function finishStudyCleanup(connection: Connection) {
    if (!connection.localStudy?.cleanupPending || !connection.localStudy.exportDigest) return;
    const digest = connection.localStudy.exportDigest;
    await scheduleStudy(connection, 'cleanup/' + digest, async () => {
      if (!(await read(connection.requestId)).localStudy?.cleanupPending) return;
      await call(connection, 'study-transfer/ack', { digest }, true);
      await update(connection.requestId, async () => {
        const current = await read(connection.requestId);
        if (!current.localStudy || current.localStudy.exportDigest !== digest) throw new StorageError('identity-conflict');
        current.localStudy.cleanupPending = false;
        await atomicJson(path(connection.requestId), current);
      });
    });
  }
  async function recordStudyImport(connection: Connection, digest: string) {
    await update(connection.requestId, async () => {
      const current = await read(connection.requestId);
      if (!current.grant || !sameAgentSubject(current.grant.identity, connection.grant!.identity)) throw new StorageError('forbidden');
      if (current.localStudy?.imported && current.localStudy.exportDigest === digest) return;
      current.localStudy = { version: 1, imported: true, exportDigest: digest, cleanupPending: true };
      current.setupPending = false;
      await atomicJson(path(current.requestId), current);
    });
  }
  function finishStudyImport(connection: Connection, pending: PendingStudyImport) {
    return scheduleStudy(connection, 'import/' + pending.digest, async () => {
      const identity = connection.grant!.identity, copies = local!.studyCopies!;
      const originals = await Promise.all(pending.activityIds.map(id => copies.sourceActivity(identity, id)));
      if (originals.some(activity => !activity)) throw new StorageError('corrupt');
      await Promise.all(originals.map(activity => ensureRelease(connection, activity!, true)));
      await studyLearning(connection).validate();
      downloadScope.getStore()!.throwIfAborted();
      // Only the completed, validated export permits cleanup of the student's old work at school.
      await copies.cache(identity, 'study-copy-ready', { digest: pending.digest });
      await recordStudyImport(connection, pending.digest);
      await copies.uncache(identity, 'study-copy-pending');
      await finishStudyCleanup(await read(connection.requestId));
    });
  }
  async function ensureStudy(connection: Connection) {
    if (!localStudyMode(connection)) return;
    const active = studyInitializations.get(connection.requestId);
    if (active) return active;
    if (connection.localStudy?.imported && await local!.studyCopies!.hasIdentity(connection.grant!.identity)) return;
    const operation = (async () => {
      const latest = await read(connection.requestId);
      const copies = local!.studyCopies!, identity = latest.grant!.identity;
      if (latest.localStudy?.imported && await copies.hasIdentity(identity)) return;
      if (await hasSchoolRegistrations(latest)) return;
      const ready = await copies.cached<{ digest: string }>(identity, 'study-copy-ready');
      if (ready && await copies.hasIdentity(identity)) {
        await recordStudyImport(latest, ready.digest);
        try { await finishStudyCleanup(await read(latest.requestId)); }
        catch (error) { if (!(error instanceof StorageError) || error.code !== 'unavailable') throw error; }
        return;
      }
      const pending = await copies.cached<PendingStudyImport>(identity, 'study-copy-pending');
      if (pending) {
        prefetch(finishStudyImport(latest, pending));
        return;
      }
      let transfer;
      try { transfer = studyTransferSchema.parse(await call(latest, 'study-transfer', undefined, true)); }
      catch (error) {
        if (!(error instanceof StorageError) || error.code !== 'conflict'
          || confirmedProfile(latest)?.localStudy !== true) throw error;
        // The one-time export returns conflict after it is acknowledged. A new device
        // can download the retained registrations under its own grant without acknowledging an export.
        const activities = z.array(activitySchema).parse(await call(latest, 'activities', undefined, true));
        await copies.importActivities(identity, activities);
        await copies.cache(identity, schoolRegistrationsReadyKey, true);
        for (const activity of activities) prefetch(ensureRelease(latest, activity, true));
        return;
      }
      const imported = await copies.importScope(identity, transfer);
      await copies.cache(identity, 'study-copy-pending', imported);
      prefetch(finishStudyImport(latest, imported));
    })();
    studyInitializations.set(connection.requestId, operation);
    try { await operation; } finally { studyInitializations.delete(connection.requestId); }
  }
  async function recipientRecovery() {
    const file = join(root, 'recovery-state.json');
    if (!local?.modelTarget || !await exists(file)) return undefined;
    // Only the local recovery controller writes this file. An active takeover has already
    // verified the authenticated snapshot, source retirement, receiver fences and owner data.
    const recovered = await readJson<{ phase: string; legacy?: boolean; manifest: RecoveryManifest; proof?: RetirementProof }>(file);
    const manifest = recovered.manifest, proof = recovered.proof;
    const modelOwner = { environmentId: local.modelTarget.environmentId, serviceId: local.modelTarget.serviceId };
    const owns = (service: { environmentId: string; serviceId: string }) => service.environmentId === modelOwner.environmentId
      && service.serviceId === modelOwner.serviceId;
    if (recovered.phase !== 'active' || recovered.legacy === true || !manifest || !proof
      || environment.environmentId !== modelOwner.environmentId || manifest.source?.environmentId !== modelOwner.environmentId
      || manifest.source.installationId === environment.installationId
      || !manifest.source.services?.some(owns) || !environment.services.some(owns)
      || !manifest.services?.some(service => service.serviceId === modelOwner.serviceId)
      || proof.sourceEnvironmentId !== manifest.source.environmentId || proof.sourceInstallationId !== manifest.source.installationId
      || proof.targetInstallationId !== environment.installationId || proof.backupId !== manifest.backupId
      || typeof proof.retiredAt !== 'string' || !Number.isFinite(Date.parse(proof.retiredAt))) throw new StorageError('identity-conflict');
    return { formatVersion: 1 as const, backupId: manifest.backupId, modelOwner,
      sourceInstallationId: manifest.source.installationId, targetInstallationId: environment.installationId };
  }
  async function rememberCleanupDestination(connection: Connection) {
    const destination = cleanupDestinationSchema.parse({ connectionId: connection.requestId, schoolEndpoint: connection.schoolEndpoint });
    const path = cleanupPath(connection.requestId);
    if (await exists(path)) {
      const original = cleanupDestinationSchema.parse(await readJson(path));
      if (original.connectionId !== destination.connectionId || original.schoolEndpoint !== destination.schoolEndpoint)
        throw new StorageError('identity-conflict');
      return;
    }
    await mkdir(join(root, 'native-channel', connection.requestId), { recursive: true, mode: 0o700 });
    await atomicJson(path, destination);
  }
  async function update<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const release = await acquireLock(root, ref(id));
    try { return await operation(); } finally { await release(); }
  }
  async function read(id: string) {
    let stored: string;
    try { stored = await resolveCredential(root, ref(id)); }
    catch { throw new StorageError('forbidden'); }
    const connection = connectionSchema.parse(JSON.parse(stored));
    if (connection.clientNamespace !== environment.clientNamespace) throw new StorageError('forbidden');
    return connection;
  }
  async function call(connection: Pick<Connection, 'schoolEndpoint' | 'grant'>, route: string, body?: unknown, authorized = false,
    ifNoneMatch?: string) {
    const fileLimit = body === undefined ? courseFileResponseLimit(route) : 0;
    async function send(signal: AbortSignal, progress?: (chunkBytes: number) => void) {
      const scope = downloadScope.getStore();
      const response = await fetch(new URL('/api/learning/' + route, connection.schoolEndpoint), {
        method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: scope ? AbortSignal.any([scope, signal]) : signal,
        headers: { 'content-type': 'application/json', ...(/^(?:agent-sessions(?:[/?]|$)|agent-sources$)/.test(route) ? { 'x-xj-agent-contract': '3' } : {}),
          ...(route.startsWith('submissions/') ? { 'x-xj-course-submission-number': '1' } : {}),
          ...(authorized ? { authorization: `Bearer ${connection.grant!.token}` } : {}),
          ...(ifNoneMatch ? { 'if-none-match': ifNoneMatch } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }).catch(() => { throw new StorageError('unavailable'); });
      if (response.ok && fileLimit) return boundedJsonResponse(response, fileLimit, progress);
      return readSchoolResponse(response, route, ifNoneMatch);
    }
    if (fileLimit) return withDownloadDeadline(send);
    const timeoutMs = /^study-transfer(?:\/ack)?$/.test(route) ? 120_000 : route.startsWith('pdf/') ? 45_000 : 10_000;
    return send(AbortSignal.timeout(timeoutMs));
  }
  async function readSchoolResponse(response: Response, route: string, ifNoneMatch?: string) {
    if (ifNoneMatch && response.status === 304) return null;
    if (!response.ok) {
      const value = await response.json().catch(() => null);
      const capability = modelCapabilityFailureSchema.safeParse(value);
      if (capability.success) throw new ModelCapabilityError(capability.data.decision);
      const failure = z.object({ error: z.enum(storageErrorCodes) }).safeParse(value);
      if (failure.success) throw new StorageError(failure.data.error);
      const code = response.status === 403 ? 'forbidden' : response.status === 404 ? 'missing'
        : 'unavailable';
      throw new StorageError(code);
    }
    if(executionArtifactRoute.test(route))return boundedJsonResponse(response,executionArtifactResponseBytes);
    if (route === 'manage/teacher-course-read' || route === 'manage/teacher-task-design')
      return boundedJsonResponse(response, 16*1024*1024);
    if (route.startsWith('agent-sessions')) return boundedJsonResponse(response, 16*1024*1024);
    if (route.startsWith('artifacts/')) return boundedJsonResponse(response, 2000000);
    if (route.startsWith('materials/')) return boundedJsonResponse(response, 3*1024*1024);
    if (route.startsWith('pdf/') || /^releases\/[0-9a-f-]{36}\/materials\//.test(route)) return boundedJsonResponse(response, 29*1024*1024);
    return response.json() as Promise<unknown>;
  }
  const subject = (identity: SpaceIdentity) => [identity.environmentId, identity.spaceId, identity.principalId, identity.kind].join('.');
  async function modelAccess(connection: Connection) {
    if (!connection.grant) throw new StorageError('forbidden');
    if (localStudyMode(connection)) {
      await ensureStudy(connection); await assertStudyIdentity(connection); return connection.grant.identity;
    }
    const value = z.object({ identity: spaceIdentitySchema, target: learningTargetSchema }).strict().parse(await call(connection, 'access', undefined, true));
    if (subject(value.identity) !== subject(connection.grant.identity)
      || JSON.stringify(value.target) !== JSON.stringify(connection.grant.target)) throw new StorageError('forbidden');
    return value.identity;
  }
  async function identityConnection(identity: SpaceIdentity, fresh = true) {
    for (const item of await list()) {
      if (subject(item.identity) !== subject(identity)) continue;
      const connection = await refreshProfile(await read(item.key.slice('school:'.length)));
      if (fresh) await modelAccess(connection); return connection;
    }
    throw new StorageError('forbidden');
  }
  async function dependencyClient(connection: Connection) {
    if (!connection.grant || !connection.agentBinding) throw new StorageError('unavailable');
    const config = await readJson<InstalledConfiguration>(join(root, 'installation.json'));
    const descriptor = config.connections.find(item => item.connectionId === connection.agentBinding!.dependencyConnectionId);
    if (!descriptor || !descriptor.requiredCapabilities.includes('agent.dependencies.v2')) throw new StorageError('incompatible');
    if (descriptor.target.environmentId !== connection.grant.target.environmentId || descriptor.target.serviceId !== connection.grant.target.serviceId)
      throw new StorageError('identity-conflict');
    const client = createAgentDependencyClient(createAgentConnection(root, descriptor.connectionId, 'agent.dependencies.v2', descriptor.target),
      { permit: () => local?.dispatchPermit?.() ?? dispatchAuthorization.getStore() });
    return client;
  }
  async function agentDependency(identity: SpaceIdentity, value: AgentDependencyCall) {
    if ((value as { version?: unknown }).version !== 2) throw new StorageError('incompatible');
    const parsed = agentDependencyCallSchema.safeParse(value);
    if (!parsed.success) throw new StorageError('invalid');
    if (!sameAgentSubject(parsed.data.identity, identity)) throw new StorageError('forbidden');
    const connection = await identityConnection(identity);
    if (localStudyMode(connection) || connection.localBinding) throw new StorageError('unavailable');
    return (await dependencyClient(connection)).invoke(parsed.data);
  }
  async function sourceDescription(connection: Connection) {
    if (!connection.grant) throw new StorageError('forbidden');
    if (localStudyMode(connection)) {
      await ensureStudy(connection);
      await assertStudyIdentity(connection);
      // Downloaded course bytes and learning state are owned by this device. The school
      // authenticates the member and delivers releases; it need not host an Agent API.
      return { identity: connection.grant.identity, learningTarget: local!.target,
        courseTarget: local!.courseTarget ?? local!.target };
    }
    const parsed = agentSourceDescriptionSchema.safeParse(await call(connection, 'agent-sources', undefined, true));
    if (!parsed.success) throw new StorageError('incompatible');
    const source = parsed.data;
    if (!sameAgentSubject(source.identity, connection.grant.identity)) throw new StorageError('forbidden');
    if (JSON.stringify(canonicalValue(source.learningTarget)) !== JSON.stringify(canonicalValue(connection.grant.target)))
      throw new StorageError('identity-conflict');
    return source;
  }
  async function identityForAgent(scope: { environmentId: string; spaceId: string; principalId: string; sessionId?: string }) {
    for (const item of await list()) if (item.identity.environmentId === scope.environmentId
      && item.identity.spaceId === scope.spaceId && item.identity.principalId === scope.principalId) {
      const connection = await identityConnection(item.identity);
      if (scope.sessionId) {
        if (localStudyMode(connection) || connection.localBinding) {
          if (!local?.sessions) throw new StorageError('unavailable');
          await local.sessions.sessions.read(item.identity, scope.sessionId);
        } else await (await sessionDirectory(item.identity)).read(item.identity, scope.sessionId);
      }
      return item.identity;
    }
    throw new StorageError('forbidden');
  }
  /** Actual learning owner and catalog owner are independent of the account grant target. */
  async function learningSources() {
    const sources = [];
    for (const item of await list()) {
      const connection = await identityConnection(item.identity);
      if (localStudyMode(connection) || connection.localBinding) {
        if (!local) throw new StorageError('unavailable');
        if (connection.localBinding) await checkLocal(connection, connection.localBinding.runtimeConnectionId);
        const source = await sourceDescription(connection);
        sources.push({ connectionId: connection.requestId, identity: connection.grant!.identity,
          learningTarget: local.target, courseTarget: source.courseTarget, local: true });
      } else {
        const source = await sourceDescription(connection);
        if (!sameAgentSubject(source.identity, connection.grant!.identity)) throw new StorageError('forbidden');
        sources.push({ ...source, connectionId: connection.requestId, local: false });
      }
    }
    return sources;
  }
  async function sessionDirectory(identity: SpaceIdentity): Promise<AgentSessionDirectory> {
    const original = await identityConnection(identity);
    const current = async (who: SpaceIdentity) => {
      if (!sameAgentSubject(who, identity)) throw new StorageError('forbidden');
      const connection = await identityConnection(who);
      if (connection.requestId !== original.requestId || connection.schoolEndpoint !== original.schoolEndpoint) throw new StorageError('identity-conflict');
      return connection;
    };
    const checked = (value: unknown, sessionId?: string) => {
      const session = agentSessionSchema.parse(value);
      if (!sameAgentSubject(session.identity, identity) || sessionId !== undefined && session.sessionId !== sessionId) throw new StorageError('identity-conflict');
      return session;
    };
    // A directory row retains the data owner's connection namespace. User metadata must
    // remain visible after an Agent rebind and must never resolve those ids locally.
    return {
      list: async (who: SpaceIdentity) => z.object({ items: agentSessionSchema.array() }).strict().parse(
        await call(await current(who), 'agent-sessions', undefined, true)).items.map(item => checked(item)),
      read: async (who: SpaceIdentity, sessionId: string) => checked(await call(await current(who), `agent-sessions/${z.uuid().parse(sessionId)}`, undefined, true), sessionId),
      update: async (who: SpaceIdentity, value: Parameters<SessionHttpPort['sessions']['update']>[1]) => {
        const input = updateAgentSessionSchema.parse(value);
        return checked(await call(await current(who), 'agent-sessions/update', input, true), input.sessionId);
      },
      create: async (who: SpaceIdentity, value: Parameters<SessionHttpPort['sessions']['create']>[1]) => {
        const input = createAgentSessionSchema.parse(value), connection = await current(who);
        return checked(connection.agentBinding ? await (await dependencyClient(connection)).sessions.create(who, input)
          : await call(connection, 'agent-sessions', input, true), input.sessionId);
      },
      markReady: async (who: SpaceIdentity, value: Parameters<ReturnType<typeof createAgentDependencyClient>['sessions']['markReady']>[1]) => {
        const input = markAgentSessionReadySchema.parse(value);
        const connection = await current(who);
        if (!original.agentBinding) throw new StorageError('unavailable');
        const caller = await dependencyClient({ ...connection, agentBinding: original.agentBinding });
        return checked(await caller.sessions.markReady(who, input), input.sessionId);
      },
    };
  }
  async function sessionAgent(identity: SpaceIdentity, sessionId: string): Promise<AgentSessionPort> {
    sessionId = z.uuid().parse(sessionId);
    const originalConnection = await identityConnection(identity);
    const directory = await sessionDirectory(identity), original = await directory.read(identity, sessionId);
    return createAgentSessionClient(async request => {
      if (!sameAgentSubject(request.identity, identity) || request.sessionId !== sessionId) throw new StorageError('identity-conflict');
      // These operations require service audience and a separate host grant. A user HTTP
      // proxy cannot become an initialization or dispatch capability.
      if (['initialize', 'assertDispatch'].includes(request.operation)) throw new StorageError('forbidden');
      const connection = await identityConnection(identity), current = await directory.read(identity, sessionId);
      if (connection.requestId !== originalConnection.requestId || connection.schoolEndpoint !== originalConnection.schoolEndpoint
        || JSON.stringify(canonicalValue(current.owner)) !== JSON.stringify(canonicalValue(original.owner))) throw new StorageError('identity-conflict');
      const prefix = `agent-sessions/${sessionId}`;
      switch (request.operation) {
        case 'submit': return call(connection, prefix + '/inputs', request.args.input, true);
        case 'conversation': return call(connection, prefix + '/conversation?after=' + request.args.after, undefined, true);
        case 'events': return call(connection, prefix + '/events?after=' + request.args.after, undefined, true);
        case 'turn': return call(connection, prefix + '/runs/' + request.args.turnId, undefined, true);
        case 'sessionSnapshot': return call(connection, prefix + '/snapshots/' + sessionId, undefined, true);
        case 'request': return call(connection, prefix + '/requests/' + request.args.requestId, undefined, true);
        case 'stop': return call(connection, prefix + '/runs/' + request.args.turnId + '/stop', { requestId: request.args.requestId }, true);
        case 'continueSession': return call(connection, prefix + '/runs/' + (request.args.expectedTurnId ?? sessionId) + '/continue',
          { requestId: request.args.requestId }, true);
        case 'answerQuestion': return call(connection, prefix + '/waits/' + request.args.response.questionId + '/responses', request.args.response, true);
        case 'inputControl': return call(connection, prefix + '/inputs/' + request.args.inputId + '/control', request.args.control, true);
        default: throw new StorageError('forbidden');
      }
    });
  }
  async function sessionSkills(identity: SpaceIdentity, sessionId: string): Promise<SessionSkillsPort> {
    sessionId = z.uuid().parse(sessionId);
    const originalConnection = await identityConnection(identity);
    if (localStudyMode(originalConnection) || originalConnection.localBinding) {
      if (!local?.sessions?.skills) throw new StorageError('unavailable');
      return local.sessions.skills(identity, sessionId);
    }
    const directory = await sessionDirectory(identity), original = await directory.read(identity, sessionId);
    const invoke = async (who: SpaceIdentity, id: string, body?: unknown) => {
      if (!sameAgentSubject(who, identity)) throw new StorageError('forbidden');
      if (id !== sessionId) throw new StorageError('identity-conflict');
      const connection = await identityConnection(identity), current = await directory.read(identity, sessionId);
      if (connection.requestId !== originalConnection.requestId || connection.schoolEndpoint !== originalConnection.schoolEndpoint
        || JSON.stringify(canonicalValue(current.owner)) !== JSON.stringify(canonicalValue(original.owner))) throw new StorageError('identity-conflict');
      if (current.deleted) throw new StorageError('missing');
      if (body !== undefined && current.archived) throw new StorageError('conflict');
      const result = sessionSkillStateSchema.safeParse(await call(connection,
        `agent-sessions/${sessionId}/skills` + (body === undefined ? '' : '/select'), body, true));
      if (!result.success) throw new StorageError('incompatible');
      return result.data;
    };
    return {
      resolveSession: (who, id) => invoke(who, id),
      selectSession: (who, id, input) => invoke(who, id, sessionSkillSelectSchema.parse(input)),
      // Fixed tool loads use the service dependency module, never the user's HTTP capability.
      async loadSession() { throw new StorageError('forbidden'); },
      async reconcileSession() { throw new StorageError('forbidden'); },
    };
  }
  const sessionDependency = (call: AgentDependencyCall) => agentDependency(call.identity, call);
  // Background indexing uses only an installed, still-granted study copy. It never contacts a school to obtain a PDF.
  async function deviceStudy(identity: SpaceIdentity) {
    const member = (await list({ rememberCleanup: false })).find(item => sameAgentSubject(identity, item.identity));
    if (!member) throw new StorageError('forbidden');
    const connection = await read(member.key.slice('school:'.length));
    if (localStudyMode(connection)) await assertStudyIdentity(connection);
    else if (connection.localBinding) await checkLocal(connection, connection.localBinding.runtimeConnectionId);
    else throw new StorageError('unavailable');
    return connection;
  }
  async function workspaceIndexOwner(identity: SpaceIdentity): Promise<import('@xunjie/learning-space/learning-data/workspace-material-index').WorkspaceIndexOwner> {
    const connection = await deviceStudy(identity);
    const owner = connection.localBinding ? localLearning(connection) : studyLearning(connection);
    return { open: owner.open, materials: owner.materials, pdf: owner.pdf, readMaterial: boundCourses(connection).readMaterial };
  }
  async function openDeviceStudy(identity: SpaceIdentity, activityId: string, repairLegacy = false) {
    const connection = await deviceStudy(identity);
    if (connection.localBinding) return localLearning(connection).open(identity, activityId);
    const activity = await studyLearning(connection).open(identity, activityId);
    const copies = local!.studyCopies!;
    if (repairLegacy && activity.course) {
      const fixed = activity.course, legacy = await copies.legacyPdfMaterials(identity, fixed.releaseId);
      const localCourses = createDownloadedCourses(copies, async who => { await deviceStudy(who); });
      for (const material of fixed.materials) {
        if (!legacy.has(material.materialId) || material.mediaType.split(';')[0]?.trim().toLowerCase() !== 'application/pdf') continue;
        try { await localCourses.readMaterial(identity, fixed.releaseId, material.materialId); }
        catch (error) { if (!(error instanceof StorageError) || !['missing', 'unavailable', 'corrupt'].includes(error.code)) throw error; }
      }
    }
    return activity;
  }
  async function createLessonPreview(identity: SpaceIdentity, title: string, preview: NonNullable<LearningActivity['lessonPreview']>) {
    const connection = await deviceStudy(identity);
    const owner = connection.localBinding ? localLearning(connection) : studyLearning(connection);
    return owner.createLessonPreview(identity, title, preview);
  }
  async function openActivity(identity: SpaceIdentity, activityId: string) {
    const connection = await identityConnection(identity);
    const expected = [identity.environmentId, identity.spaceId, identity.principalId].join('.');
    return activitySchema.parse(await forward(connection.requestId, `activities/${z.uuid().parse(activityId)}`, undefined, expected));
  }
  async function confirmsCourseUpgrade(identity: SpaceIdentity, activityId: string, proof: CourseUpgradeProof) {
    const connection = await identityConnection(identity);
    if (localStudyMode(connection)) return studyLearning(connection).confirmsCourseUpgrade(identity, activityId, proof);
    if (connection.localBinding) return localLearning(connection).confirmsCourseUpgrade(identity, activityId, proof);
    return z.boolean().parse(await call(connection, `activities/${z.uuid().parse(activityId)}/course-upgrade`, proof, true));
  }
  function boundCourses(connection: Connection) {
    if (localStudyMode(connection)) return studyCourses(connection);
    const binding = connection.localBinding;
    if (!binding) throw new StorageError('unavailable');
    const authorize = async (who: SpaceIdentity) => {
      if (!sameAgentSubject(who, connection.grant!.identity)) throw new StorageError('forbidden');
      await checkLocal(await read(connection.requestId), binding.runtimeConnectionId);
    };
    return {
      referenceText: async (who: SpaceIdentity, source: unknown) => { await authorize(who); return z.object({ text: z.string() }).strict().parse(
        await authorityCall(connection, binding.runtimeConnectionId, 'referenceText', source)); },
      verifyComponentReference: async (who: SpaceIdentity, source: unknown) => { await authorize(who);
        z.object({ verified: z.literal(true) }).strict().parse(await authorityCall(connection, binding.runtimeConnectionId, 'verifyComponentReference', source)); return undefined; },
      readComponent: async (who: SpaceIdentity, releaseId: string, key: string) => { await authorize(who); return componentBundleSchema.parse(
        await call(connection, `releases/${z.uuid().parse(releaseId)}/components/${z.string().regex(/^[a-z][a-z0-9-]{0,47}$/).parse(key)}`, undefined, true)); },
      readComponentAlgorithm: async (who: SpaceIdentity, releaseId: string, key: string) => { await authorize(who); return componentAlgorithmBundleSchema.parse(
        await call(connection, `releases/${z.uuid().parse(releaseId)}/components/${z.string().regex(/^[a-z][a-z0-9-]{0,47}$/).parse(key)}/algorithm`, undefined, true)); },
      readMaterial: async (who: SpaceIdentity, releaseId: string, materialId: string) => { await authorize(who); return courseMaterialContentSchema.parse(
        await call(connection, `releases/${z.uuid().parse(releaseId)}/materials/${z.uuid().parse(materialId)}`, undefined, true)); },
    };
  }
  async function dependenciesForSession(identity: SpaceIdentity, sessionId: string): Promise<AgentSessionDependencies> {
    const connection = await identityConnection(identity);
    sessionId = z.uuid().parse(sessionId);
    if (!localStudyMode(connection) && !connection.localBinding) {
      const client = await dependencyClient(connection);
      await client.authorize(identity, sessionId);
      return client.forSession(identity, sessionId);
    }
    if (!local?.sessions) throw new StorageError('unavailable');
    if (connection.localBinding) await checkLocal(connection, connection.localBinding.runtimeConnectionId);
    const session = await local.sessions.sessions.read(identity, sessionId);
    if (!sameAgentSubject(session.identity, identity) || session.deleted) throw new StorageError('forbidden');
    const learning = localStudyMode(connection) ? studyLearning(connection) : localLearning(connection);
    const courses = boundCourses(connection);
    const workspace = async () => {
      if (!session.workspace || session.scenario !== 'workspace-assistant') throw new StorageError('forbidden');
      const activity = await learning.open(identity, session.workspace.activityId);
      if (JSON.stringify(canonicalValue(activity.target)) !== JSON.stringify(canonicalValue(session.workspace.target))) throw new StorageError('identity-conflict');
      return activity;
    };
    const materialOwner = async () => {
      await identityConnection(identity);
      if (!local?.sessions?.materials) throw new StorageError('unavailable');
      return local.sessions.materials(identity, sessionId);
    };
    const materials: AgentSessionDependencies['materials'] = { search: async (...args) => (await materialOwner()).search(...args), personal: {
      list: async (...args) => (await materialOwner()).personal.list(...args),
      material: async (...args) => (await materialOwner()).personal.material(...args),
      original: async (...args) => (await materialOwner()).personal.original(...args),
      versionContent: async (...args) => (await materialOwner()).personal.versionContent(...args),
      readRange: async (...args) => (await materialOwner()).personal.readRange(...args),
    }, pdf: {
      list: async (...args) => (await materialOwner()).pdf.list(...args),
      document: async (...args) => (await materialOwner()).pdf.document(...args),
      original: async (...args) => (await materialOwner()).pdf.original(...args),
      reading: async (...args) => (await materialOwner()).pdf.reading(...args),
      read: async (...args) => (await materialOwner()).pdf.read(...args),
      find: async (...args) => (await materialOwner()).pdf.find(...args),
    } };
    return { learning, courses, workspace, materials,
      withAuthority: (permit, work) => local?.withAuthority
        ? local.withAuthority(permit, () => dispatchAuthorization.run(permit, work)) : dispatchAuthorization.run(permit, work),
      models: createLearningModelClient(async request => {
        if (!sameAgentSubject(request.identity, identity)) throw new StorageError('forbidden');
        if (!local?.models) throw new StorageError('unavailable');
        return createLearningModelService(local.models, async who => { await identityConnection(who); })(request);
      }),
      query: createLearningQuery({ sources: async () => [await querySource(identity)] }),
      // The remote kernel keeps its own Step tools; this projection only exposes data reads.
      tools: async () => [],
    };
  }
  async function querySource(identity: SpaceIdentity): Promise<LearningQuerySource> {
    const connection = await identityConnection(identity);
    const localOwner = localStudyMode(connection) || !!connection.localBinding;
    const described = await sourceDescription(connection);
    if (!sameAgentSubject(described.identity, identity)) throw new StorageError('forbidden');
    const expected = [identity.environmentId, identity.spaceId, identity.principalId].join('.');
    const readOnly = (who: SpaceIdentity, route: string) => {
      if (!sameAgentSubject(who, identity)) throw new StorageError('forbidden');
      return forward(connection.requestId, route, undefined, expected);
    };
    const learning = localOwner ? localStudyMode(connection) ? studyLearning(connection) : localLearning(connection) : {
      list: async (who: SpaceIdentity) => z.array(activitySchema).parse(await readOnly(who, 'activities')),
      open: async (who: SpaceIdentity, activityId: string) => activitySchema.parse(await readOnly(who, `activities/${z.uuid().parse(activityId)}`)),
      works: {
        read: async (who: SpaceIdentity, activityId: string) => readOnly(who, `workspaces/${z.uuid().parse(activityId)}`),
        content: async (who: SpaceIdentity, activityId: string, versionId: string) => readOnly(who, `workspaces/${z.uuid().parse(activityId)}/contents/${z.uuid().parse(versionId)}`),
      },
    };
    let records: NonNullable<LearningQuerySource['learning']['executionRecords']> | undefined;
    let conversations: LearningQuerySource['ownerConversationRead'];
    if (!localOwner && connection.agentBinding) {
      const source = await (await dependencyClient(connection)).source.describe(identity);
      if (!sameAgentSubject(source.identity, identity)
        || JSON.stringify(canonicalValue(source.learningTarget)) !== JSON.stringify(canonicalValue(described.learningTarget))
        || JSON.stringify(canonicalValue(source.courseTarget)) !== JSON.stringify(canonicalValue(described.courseTarget)))
        throw new StorageError('identity-conflict');
      const ownerRead = async (who: SpaceIdentity, args: z.infer<typeof agentSourceReadArgsSchema>) => {
        if (!sameAgentSubject(who, identity)) throw new StorageError('forbidden');
        const current = await identityConnection(who);
        if (current.requestId !== connection.requestId || current.schoolEndpoint !== connection.schoolEndpoint
          || JSON.stringify(canonicalValue(current.grant!.target)) !== JSON.stringify(canonicalValue(connection.grant!.target))
          || current.agentBinding?.dependencyConnectionId !== connection.agentBinding!.dependencyConnectionId)
          throw new StorageError('identity-conflict');
        return (await dependencyClient(current)).invoke({ version: 2, operation: 'source.read', identity: who, args });
      };
      records = {
        history: async (who, activityId, cursor) => agentSourceReadResultSchemas['records.history'].parse(await ownerRead(who,
          { method: 'records.history', activityId, ...(cursor ? { cursor } : {}) })),
        read: async (who, activityId, requestId) => agentSourceReadResultSchemas['records.read'].parse(await ownerRead(who,
          { method: 'records.read', activityId, requestId })),
      };
      if (source.conversationOwner) conversations = { owner: source.conversationOwner,
        list: async (who, cursor) => agentSourceReadResultSchemas['conversations.list'].parse(await ownerRead(who,
          { method: 'conversations.list', ...(cursor ? { cursor } : {}) })),
        read: async (who, objectId, version) => agentSourceReadResultSchemas['conversations.read'].parse(await ownerRead(who,
          { method: 'conversations.read', objectId, version })),
      };
    }
    return { sourceId: 'school:' + connection.requestId, identity: described.identity, target: localOwner ? local!.target : described.learningTarget,
      learning: { ...learning, ...(records ? { executionRecords: records } : {}) } as LearningQuerySource['learning'],
      ...(conversations ? { ownerConversationRead: conversations } : {}),
      courses: { owner: described.courseTarget,
        listCourses: (who: SpaceIdentity) => readOnly(who, 'courses'),
        readRelease: async (who: SpaceIdentity, releaseId: string) => courseReleaseSchema.parse(await readOnly(who, `releases/${z.uuid().parse(releaseId)}`)),
        readMaterial: async (who: SpaceIdentity, releaseId: string, materialId: string) =>
          courseMaterialContentSchema.parse(await readOnly(who, `releases/${z.uuid().parse(releaseId)}/materials/${z.uuid().parse(materialId)}`)),
      },
    };
  }
  async function configureAgent(value: unknown) {
    const input = z.object({ connectionId: z.uuid(), dependencyConnectionId: z.uuid(), executionConnectionId: z.uuid().optional(), target: learningTargetSchema }).strict().parse(value);
    const descriptor = environment.services.find(item => item.unit === 'teaching-agent');
    if (!local?.sessions || !descriptor || input.target.environmentId !== descriptor.environmentId || input.target.serviceId !== descriptor.serviceId)
      throw new StorageError('forbidden');
    const connection = await read(input.connectionId);
    if (!connection.grant) throw new StorageError('forbidden');
    const config = await readJson<InstalledConfiguration>(join(root, 'installation.json'));
    const dependency = config.connections.find(item => item.connectionId === input.dependencyConnectionId);
    if (!dependency || dependency.sourceServiceId !== descriptor.serviceId || dependency.sourceEnvironmentId !== descriptor.environmentId
      || !dependency.requiredCapabilities.includes('agent.dependencies.v2')) throw new StorageError('forbidden');
    if (input.executionConnectionId) {
      const execution = environment.services.find(item => item.unit === 'tool-execution');
      const publication = config.connections.find(item => item.connectionId === input.executionConnectionId);
      if (!execution || !publication || publication.sourceEnvironmentId !== execution.environmentId || publication.sourceServiceId !== execution.serviceId
        || publication.target.environmentId !== dependency.target.environmentId || publication.target.serviceId !== dependency.target.serviceId
        || !publication.requiredCapabilities.includes('agent.dependencies.v2')) throw new StorageError('forbidden');
    }
    const source = await createAgentDependencyClient(createAgentConnection(root, input.dependencyConnectionId, 'agent.dependencies.v2', dependency.target))
      .source.describe(connection.grant.identity);
    if (!sameAgentSubject(source.identity, connection.grant.identity) || source.learningTarget.environmentId !== dependency.target.environmentId
      || source.learningTarget.serviceId !== dependency.target.serviceId) throw new StorageError('identity-conflict');
    await update(input.connectionId, async () => {
      const current = await read(input.connectionId);
      if (JSON.stringify(current.grant) !== JSON.stringify(connection.grant)) throw new StorageError('identity-conflict');
      if (current.agentBinding && (current.agentBinding.dependencyConnectionId !== input.dependencyConnectionId
        || JSON.stringify(current.agentBinding.target) !== JSON.stringify(input.target)
        || current.agentBinding.executionConnectionId && current.agentBinding.executionConnectionId !== input.executionConnectionId))
        throw new StorageError('identity-conflict');
      current.agentBinding = { dependencyConnectionId: input.dependencyConnectionId, target: input.target,
        ...(input.executionConnectionId ? { executionConnectionId: input.executionConnectionId } : {}) };
      await atomicJson(path(input.connectionId), current);
    });
    return { configured: true, identity: connection.grant.identity, target: input.target };
  }
  async function publishExecutionRecord(identity: SpaceIdentity, activityId: string,
    event: import('@xunjie/contracts/execution-records').ExecutionRecordEvent) {
    const connection = await identityConnection(identity);
    if (localStudyMode(connection)) {
      const executor = environment.services.find(item => item.unit === 'tool-execution');
      if (!executor) throw new StorageError('forbidden');
      await studyLearning(connection).executionRecords.sync(identity, activityId, event, { sourceOwner: {
        environmentId: executor.environmentId, serviceId: executor.serviceId }, installationId: environment.installationId,
        role: 'tool-execution', assertAuthorized: () => assertStudyIdentity(connection) });
      return;
    }
    if (connection.localBinding && local?.create) {
      const executor = environment.services.find(item => item.unit === 'tool-execution');
      if (!executor) throw new StorageError('forbidden');
      await localLearning(connection).executionRecords.sync(identity, activityId, event, { sourceOwner: {
        environmentId: executor.environmentId, serviceId: executor.serviceId }, installationId: environment.installationId,
      role: 'tool-execution', assertAuthorized: async () => { await checkLocal(connection, connection.localBinding!.runtimeConnectionId); } });
      return;
    }
    if (!connection.agentBinding?.executionConnectionId) throw new StorageError('unavailable');
    const executor = environment.services.find(item => item.unit === 'tool-execution');
    const config = await readJson<InstalledConfiguration>(join(root, 'installation.json'));
    const descriptor = config.connections.find(item => item.connectionId === connection.agentBinding!.executionConnectionId);
    if (!descriptor || !descriptor.requiredCapabilities.includes('agent.dependencies.v2')) throw new StorageError('incompatible');
    const original = executionRecordEventSchema.parse(event), target = connection.grant!.target;
    if (!executor || descriptor.sourceEnvironmentId !== executor.environmentId || descriptor.sourceServiceId !== executor.serviceId
      || original.sourceOwner.environmentId !== executor.environmentId || original.sourceOwner.serviceId !== executor.serviceId
      || descriptor.target.environmentId !== target.environmentId || descriptor.target.serviceId !== target.serviceId)
      throw new StorageError('identity-conflict');
    // This executor connection is independent of the Agent's dependency connection. Keep the
    // original installation and full event fixed; recovery is proved by the receiving owner.
    const publish = createAgentConnection(root, descriptor.connectionId, 'agent.dependencies.v2', descriptor.target);
    const result = await publish({ version: 2, operation: 'execution.record', identity,
      args: { activityId: z.uuid().parse(activityId), event: original } });
    if (result !== null) throw new StorageError('incompatible');
  }
  const executionFactsSchema = z.object({ nodeClass: z.enum(['device','school-execution-node']), secureTransport: z.boolean(),
    remoteAvailable: z.boolean(), device: executionDeviceSchema,
    placements: z.array(z.object({ target: z.enum(['student-runtime','school-runtime']), adapterId: z.string(),
      adapterVersion: z.number(), available: z.boolean() })).optional(),
    adapters: z.array(z.object({ adapterId: z.string(), adapterVersion: z.number(), available: z.boolean().optional() }).passthrough()) }).passthrough();
  async function executionEnvironmentFor(identity: SpaceIdentity) {
    if (!local?.executionEnvironment) throw new StorageError('unavailable');
    const connection = await identityConnection(identity), here = executionFactsSchema.parse(await local.executionEnvironment(identity));
    if (localStudyMode(connection)) return { ...here, remoteAvailable: false,
      placements: here.adapters.map(adapter => ({ target: 'student-runtime', adapterId: adapter.adapterId,
        adapterVersion: adapter.adapterVersion, available: adapter.available !== false && !!here.device.native?.supported
          && here.device.native.installed && here.device.native.authorized && here.device.native.prepared === 'ready' })) };
    const school = executionFactsSchema.parse(await call(connection, 'execution-environment', undefined, true));
    const native = here.device.native;
    const remoteAvailable = !connection.localBinding && school.remoteAvailable;
    return { ...here, secureTransport: school.secureTransport, remoteAvailable,
      placements: [...here.adapters.map(adapter => ({ target: 'student-runtime' as const,
        adapterId: adapter.adapterId, adapterVersion: adapter.adapterVersion,
        available: adapter.available !== false && !!native?.supported && native.installed && native.authorized && native.prepared === 'ready' })),
      ...school.adapters.map(adapter => ({ target: 'school-runtime' as const,
        adapterId: adapter.adapterId, adapterVersion: adapter.adapterVersion,
        available: remoteAvailable && school.secureTransport && (school.placements?.find(item => item.target === 'school-runtime'
          && item.adapterId === adapter.adapterId && item.adapterVersion === adapter.adapterVersion)?.available
          ?? (school.nodeClass === 'school-execution-node' && adapter.available !== false)) }))] };
  }
  async function authorizeModel(identity: SpaceIdentity) {
    const task = modelTaskAuthorization.getStore();
    if (task) {
      if (subject(identity) !== subject(task.identity)) throw new StorageError('forbidden');
      return task.authorize();
    }
    await identityConnection(identity);
  }
  async function authorizeModelDispatch(identity: SpaceIdentity) {
    const task = modelTaskAuthorization.getStore();
    if (task) {
      if (subject(identity) !== subject(task.identity)) throw new StorageError('forbidden');
      return task.authorize(true);
    }
    await identityConnection(identity);
  }
  /** True only inside an authenticated paired task. A caller must use its directory otherwise. */
  async function authorizePermit(identity: SpaceIdentity, permit: AgentDispatchPermit, attemptId: string,
    phase: 'receive' | 'dispatch' | 'active'): Promise<boolean> {
    const task = modelTaskAuthorization.getStore();
    if (!task) return false;
    if (!sameAgentSubject(identity, task.identity) || !task.authorizePermit) throw new StorageError('forbidden');
    await task.authorizePermit(identity, agentDispatchPermitSchema.parse(permit), z.uuid().parse(attemptId), phase);
    return true;
  }
  async function schoolModel(identity: SpaceIdentity) {
    const connection = await identityConnection(identity);
    if (localStudyMode(connection)) return null;
    return schoolModelSchema.nullable().parse(await call(connection, 'models/school-default', undefined, true));
  }
  async function modelForward(connection: Connection, route: string, body?: unknown) {
    const identity = await modelAccess(connection), models = local?.models;
    if (!models) return call(connection, route, body, true);
    const personal = await local?.personal?.();
    const localCall = (input = body) => routeModels(models, identity, route, input, personal);
    const remoteCall = (input = body) => call(connection, route, input, true);
    // An independently paired school model has one Root pointer. The device's
    // personal selection remains local; importing choices must never replace Root's choice.
    if (connection.modelBinding && !connection.agentBinding) {
      if (route === 'models/selection') {
        if (body !== undefined) {
          const input = selectModelSchema.parse(body);
          if (input.source.kind === 'personal' && !input.source.grantId) {
            const holder = input.source.owner === 'device' ? personal : identity;
            if (holder && (await models.list(holder)).some(item => item.connectionId === input.source.connectionId)) {
              await publishModelChoices(connection);
              return remoteCall({ ...input, source: { ...input.source, owner: 'device' } });
            }
          }
          return remoteCall(input);
        }
        const localChoices = await publishModelChoices(connection);
        const selection = modelSelectionSchema.parse(await remoteCall());
        // The Root displays a remote device; this installed client still knows
        // whether an ungranted connection belongs to its actor or personal scope.
        return { ...selection, options: selection.options.map(choice => choice.kind === 'personal' && !choice.grantId
          ? localChoices?.options.find(local => local.kind === 'personal' && !local.grantId
            && local.connection.connectionId === choice.connection.connectionId) ?? choice : choice) };
      }
      if (/^models\/grants\/[^/]+\/revoke$/.test(route)) return remoteCall();
      if (route === 'models/grants' && body !== undefined) {
        const input = modelGrantInputSchema.parse(body);
        const holder = input.owner === 'device' ? personal : identity;
        // Preserve existing locally held configurations. Root-only choices are
        // granted by their recorded owner through the Root adapter.
        if (!holder || !(await models.list(holder)).some(item => item.connectionId === input.connectionId)) return remoteCall(input);
        const grant = await localCall(input);
        await publishModelChoices(connection);
        return grant;
      }
    }
    if (route === 'models/capabilities' && body !== undefined) {
      const input = modelCapabilityInputSchema.parse(body);
      if ('school' in input.source) return remoteCall(input);
      if ('selected' in input.source) {
        const selected = modelSelectionSchema.parse(await models.selection.read(identity, personal));
        if (selected.version !== input.source.selectionVersion) throw new StorageError('conflict');
        if (selected.selected?.kind === 'school') return remoteCall({ ...input, source: { school: {
          connectionId: selected.selected.connection.connectionId, version: selected.selected.connection.version } } });
      }
      return localCall(input);
    }
    type Binding = Awaited<ReturnType<typeof models.routing.bind>>;
    async function portableResult(resultRef: string) {
      try { return { ...await models!.results.read(identity, resultRef), destination: 'local' as const }; }
      catch (error) { if (!(error instanceof StorageError) || error.code !== 'missing') throw error; }
      return { ...modelPortableResultSchema.parse(await call(connection, 'models/results/' + resultRef, undefined, true)), destination: 'school' as const };
    }
    async function portableSegment(input: z.infer<typeof modelSegmentInputSchema>, binding: Binding) {
      let provenance = binding.provenance;
      if (!provenance) {
        const results = [];
        for (const item of input.portable) if (item.resultRef) {
          const { text: _text, ...reference } = await portableResult(item.resultRef); results.push(reference);
        }
        let boundary;
        if (input.previousSegmentId) {
          const old = await models!.routing.read(identity, 'segment', input.previousSegmentId);
          if (!old) throw new StorageError('missing');
          if (old.destination !== binding.destination) {
            const view = old.destination === 'local' ? await models!.segments.read(identity, input.previousSegmentId)
              : z.object({ sequence: z.number().int().nonnegative() }).parse(await call(connection, 'models/segments/' + input.previousSegmentId, undefined, true));
            const close = { requestId: input.requestId, expectedSequence: view.sequence };
            const closed = old.destination === 'local' ? await models!.segments.close(identity, input.previousSegmentId, close)
              : z.object({ boundary: modelSegmentBoundarySchema }).parse(await call(connection, 'models/segments/' + input.previousSegmentId + '/close', close, true));
            boundary = { ...closed.boundary, destination: old.destination };
          }
        }
        provenance = modelSegmentProvenanceSchema.parse({ ...(boundary ? { boundary } : {}), results });
        await models!.routing.provenance(identity, input.segmentId, provenance);
      }
      const forwarded = { ...input, portable: input.portable.map(item => provenance!.results.some(reference => reference.resultRef === item.resultRef && reference.destination !== binding.destination)
        ? { text: item.text } : item) };
      if (provenance.boundary && provenance.boundary.destination !== binding.destination) delete forwarded.previousSegmentId;
      return { provenance, input: forwarded };
    }
    async function routeBound(kind: 'attempt' | 'segment' | 'image', id: string, input: unknown,
      choose: () => Promise<Omit<Binding, 'fingerprint'>>) {
      const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      let binding = await models!.routing.read(identity, kind, id);
      if (binding && binding.fingerprint !== fingerprint) throw new StorageError('identity-conflict');
      binding ??= await models!.routing.bind(identity, kind, id, { ...await choose(), fingerprint });
      const portable = kind === 'segment' ? await portableSegment(modelSegmentInputSchema.parse(input), binding) : null;
      const forwarded = portable?.input ?? input;
      const result = await (binding.destination === 'local' ? localCall(forwarded) : remoteCall(binding.schoolSource
        ? { ...(forwarded as Record<string, unknown>), source: binding.schoolSource } : forwarded));
      return portable ? { ...(result as Record<string, unknown>), provenance: portable.provenance } : result;
    }
    if (/^models\/results\/[^/]+$/.test(route) && body === undefined) {
      const { destination: _destination, ...result } = await portableResult(route.split('/')[2]!); return result;
    }
    if (route === 'models/checks' && body === undefined) {
      const own = (await models.checks.list(identity)).filter(item => item.purpose === 'connection-check');
      // The school's check history is optional context. A school without a model
      // service must not take down the locally configured model settings.
      return mergeOptionalSchoolChecks(own, () => remoteCall());
    }
    if (/^models\/(?:checks|calls)\/[^/]+(?:\/(?:dispatch|cancel))?$/.test(route)) {
      const binding = await models.routing.read(identity, 'attempt', route.split('/')[2]!);
      if (!binding) throw new StorageError('missing');
      return binding.destination === 'local' ? localCall() : remoteCall();
    }
    if (/^models\/segments\/[^/]+(?:\/(?:tool-results|close))?$/.test(route)) {
      const binding = await models.routing.read(identity, 'segment', route.split('/')[2]!);
      if (!binding) throw new StorageError('missing');
      const result = await (binding.destination === 'local' ? localCall() : remoteCall());
      return binding.provenance ? { ...(result as Record<string, unknown>), provenance: binding.provenance } : result;
    }
    if (route === 'models/calls' && body !== undefined) {
      const input = modelChatInputSchema.parse(body);
      return routeBound('attempt', input.attemptId, input, async () => {
        const segment = await models.routing.read(identity, 'segment', input.segmentId);
        if (!segment) throw new StorageError('missing'); return { destination: segment.destination };
      });
    }
    if ((route === 'models/checks' || route === 'models/segments') && body !== undefined) {
      const input = route === 'models/checks' ? modelCheckInputSchema.parse(body) : modelSegmentInputSchema.parse(body);
      return routeBound('attemptId' in input ? 'attempt' : 'segment', 'attemptId' in input ? input.attemptId : input.segmentId, input, async () => {
        if ('school' in input.source) return { destination: 'school', schoolSource: input.source };
        if ('selected' in input.source) {
          if (input.source.pinId) {
            const fixed = await models.selection.pinned(identity, input.source.pinId, input.source.selectionVersion);
            return fixed.source.kind === 'school' ? { destination: 'school', schoolSource: { school: {
              connectionId: fixed.choice.connection.connectionId, version: fixed.choice.connection.version } } } : { destination: 'local' };
          }
          const selected = modelSelectionSchema.parse(await models.selection.read(identity, personal));
          if (selected.version !== input.source.selectionVersion) throw new StorageError('conflict');
          if (selected.selected?.kind === 'school') return { destination: 'school', schoolSource: { school: {
            connectionId: selected.selected.connection.connectionId, version: selected.selected.connection.version } } };
        }
        return { destination: 'local' };
      });
    }
    if (route === 'models/images') {
      const input = modelImageInputSchema.parse(body);
      if (input.attachmentScope)
        return localStudyMode(connection) || connection.localBinding ? localCall(input) : remoteCall(input);
      return routeBound('image', input.imageId, input, async () => {
        const selected = modelSelectionSchema.parse(await models.selection.read(identity, personal));
        return { destination: selected.selected?.kind === 'school' ? 'school' : 'local' };
      });
    }
    return localCall();
  }
  const view = (connection: Connection) => ({ connectionId: connection.requestId,
    requestId: connection.requestId, schoolEndpoint: connection.schoolEndpoint,
    authorizationUrl: new URL(`/?authorize=${connection.requestId}`, connection.schoolEndpoint).href,
    ...(connection.grant ? { identity: connection.grant.identity, target: connection.grant.target } : {}) });
  async function list(options: { rememberCleanup?: boolean } = {}) {
    const files = await readdir(join(root, 'credentials'));
    const result = [];
    for (const file of files.filter(name => /^school-client-[0-9a-f-]{36}$/.test(name))) {
      const connection = await read(file.slice('school-client-'.length));
      if (connection.grant && !connection.setupPending) {
        if (options.rememberCleanup !== false) await rememberCleanupDestination(connection);
        result.push({ key: `school:${connection.requestId}`, identity: connection.grant.identity, cleanupEndpoint: connection.schoolEndpoint,
          directLocalExecution: !!connection.agentBinding || localStudyMode(connection) });
      }
    }
    return result;
  }
  async function account() {
    const selected = (await list({ rememberCleanup: false }))[0];
    if (!selected) return null;
    const connectionId = selected.key.slice('school:'.length), connection = await read(connectionId);
    let profile = connection.grant?.account;
    if (!profile) {
      try {
        profile = schoolAccountSchema.parse(await call(connection, 'account', undefined, true));
        const fixed = profile;
        await update(connectionId, async () => {
          const current = await read(connectionId);
          if (!current.grant || subject(current.grant.identity) !== subject(selected.identity)) throw new StorageError('forbidden');
          current.grant.account = fixed;
          await atomicJson(path(connectionId), current);
        });
      } catch { /* The bound account remains visible while its school is offline. */ }
    }
    return { key: selected.key, accountName: profile?.accountName ?? selected.identity.name,
      schoolName: profile?.schoolName ?? selected.identity.name };
  }
  async function start(value: { requestId: string; schoolEndpoint: string }) {
    const input = z.object({ requestId: z.uuid(), schoolEndpoint: z.url() }).strict().parse(value);
    if ((await list({ rememberCleanup: false })).some(item => item.key !== 'school:' + input.requestId))
      throw new StorageError('conflict');
    const endpoint = new URL(input.schoolEndpoint);
    if (endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash
      || endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(endpoint.hostname))) throw new StorageError('invalid');
    const connection = await update(input.requestId, async () => {
      if (await exists(path(input.requestId))) {
        const existing = await read(input.requestId);
        if (existing.schoolEndpoint !== endpoint.origin) throw new StorageError('identity-conflict');
        return existing;
      }
      const created: Connection = { requestId: input.requestId, schoolEndpoint: endpoint.origin, verifier: randomBytes(48).toString('base64url'),
        clientId: randomUUID(), clientNamespace: environment.clientNamespace };
      await atomicJson(path(input.requestId), created);
      return created;
    });
    await call(connection, 'connections/start', { requestId: connection.requestId, clientId: connection.clientId,
      challenge: createHash('sha256').update(connection.verifier).digest('base64url') });
    return view(connection);
  }
  /** Sign in to the school and approve this device in one request, without a browser window. */
  async function signInAndApprove(connection: Connection, loginName: string, password: string) {
    const login = await fetch(new URL('/api/learning/login', connection.schoolEndpoint), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password }),
    }).catch(() => { throw new StorageError('unavailable'); });
    if (!login.ok) {
      const value = await login.json().catch(() => null);
      const failure = z.object({ error: z.enum(storageErrorCodes) }).safeParse(value);
      throw new StorageError(failure.success && failure.data.error === 'forbidden' ? 'forbidden' : 'unavailable');
    }
    const cookie = login.headers.getSetCookie().map(item => item.split(';', 1)[0]).filter(Boolean).join('; ');
    if (!cookie) throw new StorageError('unavailable');
    const approve = await fetch(new URL('/api/learning/connections/approve', connection.schoolEndpoint), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ requestId: connection.requestId }),
    }).catch(() => { throw new StorageError('unavailable'); });
    if (!approve.ok) {
      const value = await approve.json().catch(() => null);
      const failure = z.object({ error: z.enum(storageErrorCodes) }).safeParse(value);
      throw new StorageError(failure.success ? failure.data.error : 'unavailable');
    }
  }

  async function connect(value: { requestId: string; schoolEndpoint: string; loginName: string; password: string }) {
    const input = z.object({ requestId: z.uuid(), schoolEndpoint: z.url(), loginName: z.string().min(1).max(128),
      password: z.string().min(1).max(1024) }).strict().parse(value);
    await start({ requestId: input.requestId, schoolEndpoint: input.schoolEndpoint });
    await signInAndApprove(await read(input.requestId), input.loginName, input.password);
    return completeConnection(input.requestId);
  }

  async function complete(requestId: string) {
    const release = await acquireLock(root, 'school-account-binding');
    try {
      if ((await list({ rememberCleanup: false })).some(item => item.key !== 'school:' + requestId))
        throw new StorageError('conflict');
      return await completeConnection(requestId);
    } finally { await release(); }
  }
  async function completeConnection(requestId: string) {
    const connection = await read(requestId);
    const grant = grantSchema.parse(await call(connection, 'connections/exchange', { requestId, verifier: connection.verifier }));
    if (grant.connectionId !== requestId) throw new StorageError('forbidden');
    if (connection.grant && (JSON.stringify(connection.grant.identity) !== JSON.stringify(grant.identity)
      || JSON.stringify(connection.grant.target) !== JSON.stringify(grant.target))) throw new StorageError('forbidden');
    const current = await update(requestId, async () => {
      // Network exchange is outside the lock. Revocation or a new proof may have won while it was in flight.
      const current = await read(requestId);
      if (current.verifier !== connection.verifier) throw new StorageError('forbidden');
      current.grant = grant;
      current.setupPending = confirmedProfile(current)?.localStudy === true && !localStudyMode(current)
        && !!grant.deviceSetup && !!local?.sessions && !current.localBinding && !current.modelBinding && !current.agentBinding;
      if (current.setupPending && grant.deviceSetup?.version !== 2) throw new StorageError('incompatible');
      await rememberCleanupDestination(current);
      await atomicJson(path(requestId), current);
      return current;
    });
    if (current.setupPending) {
      const releaseSetup = await acquireLock(root, 'school-device-complete-'+requestId);
      try {
      if (!(await read(requestId)).setupPending) return view(await read(requestId));
      const agent = environment.services.find(item => item.unit === 'teaching-agent');
      const execution = environment.services.find(item => item.unit === 'tool-execution');
      if (!agent || !execution || !local?.sessions) throw new StorageError('unavailable');
      const configured = schoolDeviceSetupResultSchema.parse(await call(current, 'connections/device-setup', {
        version: 2,
        connectionId: requestId, installationId: environment.installationId,
        deviceModules: environment.services.filter(item => item.unit !== 'client'),
      }, true));
      if (configured.connectionId !== requestId || subject(configured.identity) !== subject(grant.identity)
        || configured.target.environmentId !== grant.target.environmentId || configured.target.serviceId !== grant.target.serviceId)
        throw new StorageError('forbidden');
      const runtime = openProductRuntime({ root });
      const stableId = (role: string) => {
        const bytes = createHash('sha256').update(requestId+':'+role).digest().subarray(0, 16);
        bytes[6] = (bytes[6]! & 15) | 80; bytes[8] = (bytes[8]! & 63) | 128;
        const hex = bytes.toString('hex'); return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
      };
      const dependencyConnectionId = stableId('agent'), executionConnectionId = stableId('execution');
      for (const [source, credential, role, id] of [[agent, configured.agent, 'agent', dependencyConnectionId],
        [execution, configured.execution, 'execution', executionConnectionId]] as const) {
        const config = await readJson<InstalledConfiguration>(join(root, 'installation.json'));
        const save = config.connections.some(item => item.connectionId === id) ? runtime.reconnect : runtime.connect;
        await save({ connectionId: id, sourceEnvironmentId: source.environmentId, sourceServiceId: source.serviceId,
          target: configured.target, requiredCapabilities: ['agent.dependencies.v2'], optionalCapabilities: [],
          credentialRef: 'school-'+role+'-'+requestId }, credential.token);
      }
      await configureAgent({ connectionId: requestId, dependencyConnectionId, executionConnectionId,
        target: { environmentId: agent.environmentId, serviceId: agent.serviceId, version: 1 } });
      await update(requestId, async () => {
        const ready = await read(requestId);
        if (!ready.grant || ready.grant.token !== grant.token) throw new StorageError('forbidden');
        ready.setupPending = false;
        await atomicJson(path(requestId), ready);
      });
      } finally { await releaseSetup(); }
    }
    return view(await read(requestId));
  }
  async function authorityCall(connection: Connection, runtimeConnectionId: string, operation: string, input?: unknown) {
    const config = await readJson<InstalledConfiguration>(join(root, 'installation.json'));
    const transport = config.connections.find(item => item.connectionId === runtimeConnectionId);
    const modelOperation = ['modelAccess', 'modelChoices', 'modelGrantTaskPermit', 'modelGrantRevokePermit', 'modelTaskPermit', 'pollModelTasks', 'completeModelTask'].includes(operation);
    const sourceTarget = modelOperation && connection.modelBinding ? local?.modelTarget ?? local?.target : local?.target;
    if (!local || !sourceTarget || !connection.grant || !transport || transport.sourceEnvironmentId !== sourceTarget.environmentId
      || transport.sourceServiceId !== sourceTarget.serviceId || transport.target.environmentId !== connection.grant.identity.environmentId
      || !transport.requiredCapabilities.includes('learning.authority')
      || new URL(transport.target.endpoint).origin !== connection.schoolEndpoint) throw new StorageError('forbidden');
    let value: unknown;
    try {
      value = await createOutboundConnection({ connection: transport, credential: () => resolveCredential(root, transport.credentialRef),
        allowInsecureLoopback: true, timeoutMs: 15000 }).request('learning.authority', { token: connection.grant.token, connectionId: connection.requestId, operation, input });
    } catch (error) {
      throw new StorageError(error instanceof RuntimeConnectionError && ['http_401', 'http_403', 'credential_unavailable'].includes(error.code) ? 'forbidden' : 'unavailable');
    }
    const failure = z.object({ error: z.enum(storageErrorCodes) }).safeParse(value);
    if (failure.success) throw new StorageError(failure.data.error);
    return value;
  }
  async function checkLocal(connection: Connection, runtimeConnectionId: string) {
    const result = z.object({ identity: spaceIdentitySchema, target: learningTargetSchema }).strict()
      .parse(await authorityCall(connection, runtimeConnectionId, 'access'));
    if (!local || JSON.stringify(result.identity) !== JSON.stringify(connection.grant!.identity)
      || JSON.stringify(result.target) !== JSON.stringify(local.target)
      || JSON.stringify(result.target) !== JSON.stringify(connection.grant!.target)) throw new StorageError('forbidden');
    return result;
  }
  async function checkModelAccess(connection: Connection, runtimeConnectionId: string) {
    const binding = connection.modelBinding;
    if (!local || !connection.grant || !binding || binding.runtimeConnectionId !== runtimeConnectionId) throw new StorageError('forbidden');
    const result = z.object({ identity: spaceIdentitySchema, target: learningTargetSchema }).strict()
      .parse(await authorityCall(connection, runtimeConnectionId, 'modelAccess'));
    if (JSON.stringify(result.identity) !== JSON.stringify(connection.grant.identity)
      || JSON.stringify(result.target) !== JSON.stringify(local.modelTarget ?? local.target)
      || JSON.stringify(result.target) !== JSON.stringify(binding.target)) throw new StorageError('forbidden');
    return result;
  }
  const publishedChoices = new Map<string, string>();
  async function publishModelChoices(connection: Connection) {
    if (connection.agentBinding || !connection.modelBinding || !connection.grant || !local?.models) return;
    // Serialize publications with binding changes and each other. A late projection
    // cannot be accepted after a newer grant projection from this same device.
    return update(connection.requestId, async () => {
      const current = await read(connection.requestId);
      if (!current.modelBinding || !current.grant) throw new StorageError('forbidden');
      await checkModelAccess(current, current.modelBinding.runtimeConnectionId);
      const personal = await local.personal?.();
      const identity = current.grant.identity;
      const projection = modelSelectionSchema.parse(await pairedModelScope.run(true, () => local.models!.selection.read(identity, personal)));
      const fingerprint = createHash('sha256').update(JSON.stringify([current.modelBinding,
        projection.options.map(option => JSON.stringify(option)).sort()])).digest('hex');
      if (publishedChoices.get(current.requestId) === fingerprint) return projection;
      z.object({ published: z.literal(true) }).strict().parse(await authorityCall(current,
        current.modelBinding.runtimeConnectionId, 'modelChoices', { requestId: randomUUID(), projection }));
      publishedChoices.set(current.requestId, fingerprint);
      return projection;
    });
  }
  async function pollModelTasks(isOpen: () => boolean) {
    if (!local?.models) return;
    for (const item of await list()) {
      if (!isOpen()) return;
      const connection = await read(item.key.slice('school:'.length));
      if (connection.agentBinding) continue;
      const binding = connection.modelBinding ?? connection.localBinding;
      if (!binding || !connection.grant) continue;
      const { runtimeConnectionId } = binding;
      const checkAccess = () => connection.modelBinding ? checkModelAccess(connection, runtimeConnectionId) : checkLocal(connection, runtimeConnectionId);
      try {
        const tasks = z.array(modelDeviceTaskSchema).max(16)
          .parse(await authorityCall(connection, runtimeConnectionId, 'pollModelTasks'));
        if (!tasks.length) { await publishModelChoices(connection); continue; }
        for (const task of tasks) {
          if (!isOpen()) return;
          if (task.operation === 'grant-revoke' || task.operation === 'grant-create') {
            let receipt;
            try {
              await checkAccess();
              z.object({ authorized: z.literal(true) }).strict().parse(
                await authorityCall(connection, runtimeConnectionId, 'modelGrantTaskPermit', { taskId: task.taskId }));
              let grant;
              if (task.operation === 'grant-create') {
                const grantOwner = task.ownerKind === 'device' ? await local.personal?.() : connection.grant.identity;
                if (!grantOwner) throw new StorageError('forbidden');
                await local.models.selection.createGrant(connection.grant.identity, grantOwner, task.input);
                grant = await local.models.selection.readGrant(connection.grant.identity, task.input.grantId);
              } else {
                const original = await local.models.selection.readGrant(connection.grant.identity, task.modelGrantId);
                grant = original.active
                  ? await local.models.selection.revoke(connection.grant.identity, task.modelGrantId, task.input) : original;
              }
              receipt = { ok: true, value: modelGrantSchema.parse(grant) };
            } catch (error) {
              // An uncertain owner write is still the original task. Re-read its
              // durable grant on the next poll instead of recording a final failure.
              if (error instanceof StorageError && ['unavailable', 'commit-unknown', 'maintenance', 'resource-busy'].includes(error.code)) continue;
              receipt = { ok: false, code: error instanceof StorageError ? error.code : 'invalid' };
            }
            await authorityCall(connection, runtimeConnectionId, 'completeModelTask', { taskId: task.taskId, receipt });
            continue;
          }
          if (task.operation === 'learning') {
            const identity = connection.grant.identity;
            const associationId = task.attemptId ?? task.taskId;
            // Configuration refresh cannot create an Agent origin or acquire a dispatch permit.
            if (task.formatVersion === 2) {
              let receipt;
              try {
                await checkAccess();
                z.object({ authorized: z.literal(true), successions: z.array(modelOriginSuccessionSchema).max(64).optional() }).strict().parse(
                  await authorityCall(connection, runtimeConnectionId, 'modelTaskPermit', { taskId: task.taskId }));
                if (subject(task.origin.identity) !== subject(identity) || subject(task.request.identity) !== subject(identity)) throw new StorageError('forbidden');
                if (task.origin.recoveryGeneration !== environment.installationId) throw new StorageError('stale-generation');
                receipt = await createLearningModelService(local.models!, async () => { await checkAccess(); })(task.request);
              } catch (error) { receipt = { ok: false as const, code: error instanceof StorageError ? error.code : 'invalid' as const }; }
              if (!isOpen()) return;
              await authorityCall(connection, runtimeConnectionId, 'completeModelTask', { taskId: task.taskId, receipt });
              continue;
            }
            let fixedOrigin: Record<string, unknown> = { formatVersion: 3, service: task.origin.service,
              installationId: task.origin.installationId, grantId: task.origin.grantId, identity: task.origin.identity,
              recoveryGeneration: task.origin.recoveryGeneration, sessionId: task.origin.sessionId,
              ...(task.attemptId ? { attemptId: task.attemptId } : {}), ...(task.origin.authority ? { authority: task.origin.authority } : {}) };
            const checkPermit = async () => z.object({ authorized: z.literal(true),
              successions: z.array(modelOriginSuccessionSchema).max(64).optional() }).strict().parse(
                await authorityCall(connection, runtimeConnectionId, 'modelTaskPermit', { taskId: task.taskId }));
            const recoveryOperation = modelOriginRecoveryOperationSchema.safeParse(task.request.operation);
            const checkJournal = () => local.models!.origins.assert(identity, associationId, fixedOrigin,
              recoveryOperation.success ? recoveryOperation.data : undefined);
            const assertOrigin = () => {
              if (subject(task.origin.identity) !== subject(identity) || subject(task.request.identity) !== subject(identity))
                throw new StorageError('forbidden');
              // A restored recipient gets a new installationId. Old tasks cannot become new effects.
              if (task.origin.recoveryGeneration !== environment.installationId) throw new StorageError('stale-generation');
            };
            let receipt;
            try {
              assertOrigin();
              await checkAccess();
              const permit = await checkPermit();
              if (task.attemptId && !task.origin.authority && recoveryOperation.success) {
                // Result reads retain the original operation facts. They never acquire a new
                // active dispatch permit or replace the task's authenticated source/session.
                const original = await local.models!.origins.read(identity, associationId);
                if (original.formatVersion !== 3) throw new StorageError('identity-conflict');
                fixedOrigin = { ...fixedOrigin, ...(original.runId ? { runId: original.runId } : {}),
                  ...(original.stepId ? { stepId: original.stepId } : {}), ...(original.operationId ? { operationId: original.operationId } : {}) };
              }
              const bindOrigin = async () => {
                const saved = await local.models!.origins.read(identity, associationId).catch(error => {
                  if (!(error instanceof StorageError) || error.code !== 'missing') throw error;
                  return undefined;
                });
                const start = permit.successions?.findIndex(fact => fact.sourceInstallationId === saved?.installationId) ?? -1;
                const successions = saved && saved.installationId !== task.origin.installationId && start >= 0
                  ? permit.successions!.slice(start) : undefined;
                const recipient = saved && saved.recoveryGeneration !== task.origin.recoveryGeneration && recoveryOperation.success
                  ? await recipientRecovery() : undefined;
                const recovery = recoveryOperation.success && (successions || recipient)
                  ? { operation: recoveryOperation.data, ...(successions ? { successions } : {}), ...(recipient ? { recipient } : {}) } : undefined;
                await local.models!.origins.bind(identity, associationId, fixedOrigin, recovery);
              };
              await bindOrigin();
              const assertCurrent = async () => {
                if (!isOpen()) throw new StorageError('maintenance');
                assertOrigin();
                const current = await read(connection.requestId);
                if (current.schoolEndpoint !== connection.schoolEndpoint
                  || JSON.stringify(current.grant) !== JSON.stringify(connection.grant)
                  || (connection.modelBinding ? JSON.stringify(current.modelBinding) !== JSON.stringify(connection.modelBinding)
                    : current.modelBinding !== undefined || JSON.stringify(current.localBinding) !== JSON.stringify(connection.localBinding))) throw new StorageError('forbidden');
                await checkJournal();
                await checkAccess();
                await checkPermit();
              };
              // One task is one accepted operation. Internal Gateway reads share its admission;
              // the physical send uses a separate fresh check, including in background deliver.
              let admitted: Promise<void> | undefined;
              const authorize = (fresh = false): Promise<void> => fresh ? assertCurrent()
                : admitted ??= assertCurrent().catch(error => { admitted = undefined; throw error; });
              // AsyncLocalStorage follows Gateway's background deliver into its
              // pre-SDK authorizeModel hook, including after this poll has returned its receipt.
              const taskPermit = task.origin.authority;
              const authorizeTaskPermit = async (who: SpaceIdentity, value: AgentDispatchPermit, attemptId: string) => {
                if (!taskPermit || !sameAgentSubject(who, task.origin.identity) || task.attemptId !== attemptId
                  || taskPermit.operationId !== attemptId || JSON.stringify(canonicalValue(value)) !== JSON.stringify(canonicalValue(taskPermit)))
                  throw new StorageError('identity-conflict');
                await assertCurrent();
              };
              receipt = await modelTaskAuthorization.run({ identity, authorize, authorizePermit: authorizeTaskPermit }, () => createLearningModelService(local.models!, async actor => {
                if (subject(actor) !== subject(task.origin.identity)) throw new StorageError('forbidden');
                await authorize();
              })(task.request));
            } catch (error) {
              receipt = { ok: false as const, code: error instanceof StorageError ? error.code : 'invalid' as const };
            }
            if (!isOpen()) return;
            await authorityCall(connection, runtimeConnectionId, 'completeModelTask', { taskId: task.taskId, receipt });
            continue;
          }
          const route = task.operation === 'receive' ? 'models/calls' : `models/calls/${task.attemptId}`
            + (task.operation === 'read' ? '' : `/${task.operation}`);
          let receipt;
          try {
            const input = task.operation === 'receive' ? task.input : task.operation === 'read' ? undefined : {};
            const identity = connection.grant.identity;
            const authorize = async () => {
              if (!isOpen()) throw new StorageError('maintenance');
              // The Gateway checks again immediately before SDK dispatch, including in its background task.
              await checkAccess();
            };
            if (task.operation !== 'receive' && (await local.models!.checks.read(identity, task.attemptId)).purpose === 'learning')
              throw new StorageError('forbidden');
            const value = await modelTaskAuthorization.run({ identity, authorize }, () => routeModels(local.models!, identity, route, input));
            receipt = { ok: true, value: modelAttemptSchema.parse(value) };
          } catch (error) {
            const code = error instanceof StorageError ? error.code : 'invalid';
            if (code !== 'forbidden' && code !== 'missing' && code !== 'conflict' && code !== 'invalid' && code !== 'unavailable') continue;
            receipt = { ok: false, code };
          }
          if (!isOpen()) return;
          await authorityCall(connection, runtimeConnectionId, 'completeModelTask', { taskId: task.taskId, receipt });
        }
      } catch {
        // An offline or fenced pairing leaves the task at the school for authenticated reconciliation.
      }
    }
  }
  async function configureLocal(value: unknown) {
    const input = z.object({ connectionId: z.uuid(), runtimeConnectionId: z.uuid(), target: learningTargetSchema }).strict().parse(value);
    if (!local || JSON.stringify(input.target) !== JSON.stringify(local.target)) throw new StorageError('forbidden');
    const connection = await read(input.connectionId);
    await checkLocal(connection, input.runtimeConnectionId);
    return update(input.connectionId, async () => {
      const current = await read(input.connectionId);
      if (current.grant?.token !== connection.grant?.token) throw new StorageError('forbidden');
      if (current.localBinding && JSON.stringify(current.localBinding) !== JSON.stringify({ runtimeConnectionId: input.runtimeConnectionId, target: input.target })) throw new StorageError('identity-conflict');
      current.localBinding = { runtimeConnectionId: input.runtimeConnectionId, target: input.target };
      await atomicJson(path(input.connectionId), current);
      return { identity: current.grant!.identity, target: input.target, configured: true };
    });
  }
  async function configureModel(value: unknown) {
    const input = z.object({ connectionId: z.uuid(), runtimeConnectionId: z.uuid(), target: learningTargetSchema }).strict().parse(value);
    if (!local || JSON.stringify(input.target) !== JSON.stringify(local.modelTarget ?? local.target)) throw new StorageError('forbidden');
    const connection = await read(input.connectionId);
    const binding = { runtimeConnectionId: input.runtimeConnectionId, target: input.target };
    await checkModelAccess({ ...connection, modelBinding: binding }, input.runtimeConnectionId);
    const configured = await update(input.connectionId, async () => {
      const current = await read(input.connectionId);
      if (current.schoolEndpoint !== connection.schoolEndpoint || JSON.stringify(current.grant) !== JSON.stringify(connection.grant)) throw new StorageError('forbidden');
      if (current.modelBinding && JSON.stringify(current.modelBinding) !== JSON.stringify(binding)) throw new StorageError('identity-conflict');
      current.modelBinding = binding;
      await atomicJson(path(input.connectionId), current);
      return { identity: current.grant!.identity, target: input.target, configured: true };
    });
    await publishModelChoices(await read(input.connectionId));
    return configured;
  }
  function localLearning(connection: Connection) {
    const binding = connection.localBinding!;
    const sameIdentity = (identity: SpaceIdentity) => {
      if (!sameAgentSubject(identity, connection.grant!.identity)) throw new StorageError('forbidden');
    };
    if (!local?.create) throw new StorageError('unavailable');
    return local.create({ async resolveBinding(identity) {
      sameIdentity(identity); return (await checkLocal(connection, binding.runtimeConnectionId)).target;
    } }, {
      async prepare(input) { sameIdentity(input.identity);
        const { identity: _identity, target: _target, ...request } = input;
        return courseBindingStateSchema.parse(await authorityCall(connection, binding.runtimeConnectionId, 'prepare', request)); },
      async confirm(input) { return courseBindingStateSchema.parse(await authorityCall(connection, binding.runtimeConnectionId, 'confirm', input)); },
      async authorize(identity, pointer) { sameIdentity(identity); await authorityCall(connection, binding.runtimeConnectionId, 'authorize', {
        associationId: pointer.associationId, releaseId: pointer.releaseId, contentDigest: pointer.contentDigest }); },
      async verifyComponentReference(identity, reference) { sameIdentity(identity);
        z.object({ verified: z.literal(true) }).strict().parse(await authorityCall(connection, binding.runtimeConnectionId, 'verifyComponentReference', reference)); },
      async verifyReference(identity, reference) { sameIdentity(identity);
        z.object({ verified: z.literal(true) }).strict().parse(await authorityCall(connection, binding.runtimeConnectionId, 'verifyReference', reference)); },
      async readMaterial(identity, releaseId, materialId) {
        sameIdentity(identity); await checkLocal(connection, binding.runtimeConnectionId);
        return courseMaterialContentSchema.parse(await call(connection, `releases/${releaseId}/materials/${materialId}`, undefined, true));
      },
    });
  }
  async function localForward(connection: Connection, route: string, body?: unknown,
    selectedLearning?: ReturnType<typeof createLearningData>) {
    const learning = selectedLearning ?? localLearning(connection);
    const identity = connection.grant!.identity;
    if (route === 'conversation-history') return learning.conversationHistory.read(identity);
    if (route === 'conversation-history/update') return learning.conversationHistory.update(identity, body);
    if (route === 'conversation-archives') return learning.conversationArchives.read(identity);
    if (route === 'conversation-archives/set') return learning.conversationArchives.set(identity, body);
    if (route === 'conversation-archives/import') return learning.conversationArchives.import(identity, body);
    if (route === 'agent-settings') return body === undefined ? learning.agentPreferences.read(identity) : learning.agentPreferences.save(identity, body);
    if (route.startsWith('agent-settings/receipts/')) return learning.agentPreferences.receipt(identity, route.slice('agent-settings/receipts/'.length));
    if (route === 'activities') return body === undefined ? learning.list(identity) : learning.create(identity, body as never);
    if (route.startsWith('activities/')) return learning.open(identity, route.slice(11));
    if (route === 'activity-status') return learning.setStatus(identity, body as never);
    if (route === 'course-progress') return learning.setCourseProgress(identity, body);
    if (route.startsWith('receipts/')) return learning.receipt(identity, route.slice(9));
    if (route === 'course-activities') return learning.createCourse(identity, body);
    if (route.startsWith('course-activity-results/')) return learning.courseResult(identity, route.slice('course-activity-results/'.length));
    const parts = route.split('/');
    if (parts[0] === 'materials') {
      if (parts.length === 3 && parts[2] === 'search' && body !== undefined)
        return learning.search.library(identity, parts[1]!, materialSearchInputSchema.pick({ query: true }).parse(body).query);
      if (parts.length === 2) return body === undefined ? learning.materials.list(identity, parts[1]!) : learning.materials.receive(identity, parts[1]!, body);
      if (parts.length === 3 && body !== undefined) return learning.materials.update(identity, parts[1]!, parts[2]!, body);
      if (parts.length === 4 && parts[2] === 'requests' && body === undefined) return learning.materials.receipt(identity, parts[1]!, parts[3]!);
      if (parts.length === 4 && parts[3] === 'remove' && body !== undefined) return learning.materials.remove(identity, parts[1]!, parts[2]!, body);
      if (parts.length === 6 && parts[3] === 'versions' && parts[5] === 'read' && body !== undefined)
        return learning.materials.readRange(identity, parts[1]!, parts[2]!, Number(parts[4]), body);
      if (parts.length === 5 && parts[3] === 'versions' && body === undefined) return learning.materials.versionContent(identity, parts[1]!, parts[2]!, Number(parts[4]));
      throw new StorageError('forbidden');
    }
    if (parts[0] === 'artifacts') return routeArtifacts(learning.artifacts, identity, route, body === undefined ? 'GET' : 'POST', body);
    if (parts[0] === 'pdf') {
      if (parts.length === 2) return body === undefined ? learning.pdf.list(identity, parts[1]!) : learning.pdf.upload(identity, parts[1]!, body);
      if (parts.length === 3 && body !== undefined && parts[2] === 'read') return learning.pdf.read(identity, parts[1]!, body);
      if (parts.length === 3 && body !== undefined && parts[2] === 'find') return learning.pdf.find(identity, parts[1]!, body);
      if (parts.length === 3 && body !== undefined && parts[2] === 'course') return learning.pdf.importCourse(identity, parts[1]!, body);
      if (parts.length === 4 && body === undefined && parts[2] === 'documents') return learning.pdf.document(identity, parts[1]!, parts[3]!);
      if (parts.length === 4 && body === undefined && parts[2] === 'reads') return learning.pdf.reading(identity, parts[1]!, parts[3]!);
      if (parts.length === 4 && body === undefined && parts[2] === 'originals') {
        const original = await learning.pdf.original(identity, parts[1]!, parts[3]!);
        return { document: original.document, dataBase64: Buffer.from(original.bytes).toString('base64') };
      }
      throw new StorageError('forbidden');
    }
    if (parts[0] === 'intents') {
      if (parts.length === 4 && body !== undefined && ['dispatch', 'cancel'].includes(parts[3]!)) {
        const original = await learning.intents.read(identity, parts[1]!, parts[2]!);
        if (original?.input.receiver.kind === 'question') throw new StorageError('incompatible');
      }
      if (parts.length === 2) return body === undefined ? learning.intents.list(identity, parts[1]!) : learning.intents.prepare(identity, parts[1]!, body);
      if (parts.length === 3 && parts[2] === 'capabilities' && body === undefined) return learning.intents.capabilities(identity, parts[1]!);
      if (parts.length === 3 && body === undefined) return learning.intents.read(identity, parts[1]!, parts[2]!);
      if (parts.length === 4 && body !== undefined && parts[3] === 'dispatch') return learning.intents.dispatch(identity, parts[1]!, parts[2]!);
      if (parts.length === 4 && body !== undefined && parts[3] === 'cancel') return learning.intents.cancel(identity, parts[1]!, parts[2]!);
      throw new StorageError('forbidden');
    }
    if (parts[0] === 'drafts') {
      if (parts.length === 2) return body === undefined ? learning.drafts.read(identity, parts[1]!) : learning.drafts.sync(identity, parts[1]!, body);
      if (parts[2] === 'receipts') return learning.drafts.receipt(identity, parts[1]!, parts[3]!);
      return learning.drafts.revision(identity, parts[1]!, parts[3]!);
    }
    if (parts[0] === 'executions') {
      if (['agent', 'agent-pending', 'agent-stops'].includes(parts[2]!))
        return routeExecutionHttp(local?.executions ?? learning.executions, local?.executionCommandAuthorization, identity, route, body);
      // A run is owned by the same activity the grant names; the fixed basis never travels elsewhere.
      if (parts.length === 2 && body !== undefined) return learning.executions.accept(identity, parts[1]!, body);
      if ((parts.length === 3 || parts.length === 4) && parts[2] === 'history' && body === undefined)
        return learning.executions.history(identity, parts[1]!, parts[3]);
      if (parts.length === 4 && parts[3] === 'artifact' && body === undefined)
        return learning.executions.artifact(identity, parts[1]!, parts[2]!);
      if (parts.length === 4 && parts[3] === 'visibility' && body === undefined)
        return learning.executionRecords.visibility(identity, z.uuid().parse(parts[1]), z.uuid().parse(parts[2]));
      if (parts.length === 4 && parts[3] === 'displayed' && body !== undefined)
        return learning.executionRecords.markDisplayed(identity, z.uuid().parse(parts[1]), z.uuid().parse(parts[2]),
          z.object({ contentId: z.uuid() }).strict().parse(body).contentId);
      if (parts.length === 3 && parts[2] === 'sessions' && body === undefined) return learning.executions.sessions(identity, parts[1]!);
      if ((parts.length === 3 || parts.length === 4) && parts[2] === 'checkpoints' && body === undefined)
        return learning.executions.checkpoints(identity, parts[1]!, parts[3]);
      if (parts.length === 3 && body === undefined) return learning.executions.read(identity, parts[1]!, parts[2]!);
      if (parts.length === 5 && parts[3] === 'controls' && body === undefined) return learning.executions.controlReceipt(identity, parts[1]!, parts[2]!, parts[4]!);
      if (parts.length === 4 && parts[3] === 'control' && body !== undefined) return learning.executions.control(identity, parts[1]!, parts[2]!, body);
      if (parts.length === 4 && body !== undefined && parts[3] === 'report') return learning.executions.report(identity, parts[1]!, parts[2]!, body);
      if (parts.length === 4 && body !== undefined && parts[3] === 'stop') return learning.executions.stop(identity, parts[1]!, parts[2]!, body);
      if (parts.length === 4 && body !== undefined && parts[3] === 'result') return learning.executions.result(identity, parts[1]!, parts[2]!, body);
      throw new StorageError('forbidden');
    }
    if (parts[0] !== 'workspaces') throw new StorageError('forbidden');
    if (parts.length === 2) return body === undefined ? learning.works.read(identity, parts[1]!) : learning.works.sync(identity, parts[1]!, body as never);
    if (parts[2] === 'receipts') return learning.works.receipt(identity, parts[1]!, parts[3]!);
    return learning.works.content(identity, parts[1]!, parts[3]!);
  }
  async function studyForward(connection: Connection, route: string, body?: unknown, search = ''): Promise<unknown> {
    await ensureStudy(connection);
    connection = await read(connection.requestId);
    await assertStudyIdentity(connection);
    const identity = connection.grant!.identity, copies = local!.studyCopies!, learning = studyLearning(connection);
    if (route.startsWith('models/')) return modelForward(connection, route, body);
    if (route === 'execution-environment') return executionEnvironmentFor(identity);
    if (route.startsWith('executions/')) {
      const parts = route.split('/'), activityId = z.uuid().parse(parts[1]);
      if (parts[3] === 'visibility' || parts[3] === 'displayed') return localForward(connection, route, body, learning);
      if (!local?.executions) throw new StorageError('unavailable');
      if (body === undefined && parts[2] === 'history') {
        const [current, retained] = await Promise.all([local.executions.history(identity, activityId, parts[3]),
          learning.executions.history(identity, activityId, parts[3])]);
        return mergeExecutionHistory(current, retained);
      }
      const requestId = body !== undefined && parts.length === 2
        ? anyExecutionActionSchema.parse((body as { action?: unknown }).action).requestId
        : z.uuid().safeParse(parts[2]).data;
      if (requestId) {
        const current = await local.executions.read(identity, activityId, requestId);
        if (body !== undefined) {
          // Archived facts are not dispatch authority. An old request must never become a new command.
          const retained = await learning.executions.read(identity, activityId, requestId);
          if (!current && await copies.hasExecutionRequest(identity, activityId, requestId)) throw new StorageError('forbidden');
          if (retained) {
            if (!current) throw new StorageError('forbidden');
            sameExecutionIdentity(current, retained);
          }
        } else if (parts.length === 3) {
          return current ?? learning.executions.read(identity, activityId, requestId);
        } else if (parts.length === 4 && parts[3] === 'artifact') {
          const artifact = await local.executions.artifact(identity, activityId, requestId);
          if (artifact !== null) return artifact;
          const retained = await learning.executions.read(identity, activityId, requestId);
          if (current && retained) sameExecutionIdentity(current, retained);
          return learning.executions.artifact(identity, activityId, requestId);
        }
      }
      return routeExecutionHttp(local.executions, local.executionCommandAuthorization, identity, route, body);
    }
    if (route === 'courses' || route.startsWith('releases/')) {
      if (body !== undefined) {
        // Device preparation diagnostics are local process data as well.
        if (route.endsWith('/preparation-report')) {
          const input = componentPreparationReportSubmissionSchema.parse(body), parts = route.split('/');
          const bundle = await studyCourses(connection).readComponent(identity, parts[1]!, parts[3]!);
          if (input.report.componentId !== bundle.definition.manifest.componentId
            || input.report.version !== bundle.definition.manifest.version || input.report.definitionDigest !== bundle.definition.digest)
            throw new StorageError('invalid');
          const requestKey = `${route}/${input.requestId}`;
          const previous = await copies.cached(identity, requestKey);
          if (previous !== null && JSON.stringify(canonicalValue(previous)) !== JSON.stringify(canonicalValue(input)))
            throw new StorageError('identity-conflict');
          await copies.cache(identity, requestKey, input);
          const collection = await copies.cached<{ reportId: string; report: unknown }[]>(identity, route + 's') ?? [];
          const existing = collection.find(item => item.reportId === input.reportId);
          if (existing && JSON.stringify(canonicalValue(existing.report)) !== JSON.stringify(canonicalValue(input.report)))
            throw new StorageError('identity-conflict');
          await copies.cache(identity, route + 's', [{ reportId: input.reportId, report: input.report },
            ...collection.filter(item => item.reportId !== input.reportId)].slice(0, 50));
          return componentPreparationReportReceiptSchema.parse({ reportId: input.reportId, report: input.report });
        }
        throw new StorageError('forbidden');
      }
      if (route.endsWith('/preparation-reports')) {
        const reports = await copies.cached<{ reportId: string; report: unknown }[]>(identity, route) ?? [];
        return componentPreparationReportsSchema.parse(reports.map(item => item.report));
      }
      return cacheSchoolRead(connection, route);
    }
    if (route === 'activities') {
      if (body !== undefined) throw new StorageError('forbidden');
      const requested = new URLSearchParams(search).get('releaseId');
      const selected = requested === null ? null : z.uuid().parse(requested);
      const localActivities = await learning.list(identity);
      const remote = await call(connection, route, undefined, true).then(value => z.array(activitySchema).parse(value)).catch(error => {
        if (!(error instanceof StorageError) || error.code !== 'unavailable') throw error;
        return null;
      });
      if (!remote) {
        for (const activity of localActivities) prefetch(ensureRelease(connection, activity, true));
        return localActivities;
      }
      if (remote.some(activity => !sameAgentSubject(identity, activity.identity))) throw new StorageError('forbidden');
      await copies.observePdfAccess(identity, localActivities.filter(a => a.course).map(a => a.activityId), remote.map(a => a.activityId));
      const existing = new Map(localActivities.map(activity => [activity.activityId, activity]));
      const added = remote.filter(activity => !existing.has(activity.activityId));
      if (added.length) await copies.importActivities(identity, added);
      // The list keeps the usable version of an existing workspace until its upgrade is durable.
      // A lookup for that new release must adopt the upgrade before deciding to register a second workspace.
      const upgrades = [];
      for (const activity of remote) {
        const previous = existing.get(activity.activityId);
        if (selected && activity.course?.releaseId === selected && previous?.course && previous.course.releaseId !== selected)
          upgrades.push(syncRegistration(connection, activity, previous));
        else prefetch(syncRegistration(connection, activity, previous ?? activity, true));
      }
      await Promise.all(upgrades);
      return added.length || upgrades.length ? learning.list(identity) : localActivities;
    }
    if (/^activities\/[0-9a-f-]{36}$/.test(route)) {
      const current = await learning.open(identity, route.slice('activities/'.length)).catch(error => {
        if (!(error instanceof StorageError) || error.code !== 'missing') throw error;
        return null;
      });
      if (current && !current.course) return current;
      const activity = await call(connection, route, undefined, true).then(async value => {
        const found = activitySchema.parse(value);
        if (!sameAgentSubject(found.identity, identity) || found.activityId !== route.slice('activities/'.length)) throw new StorageError('identity-conflict');
        if (current) await copies.observePdfAccess(identity, [current.activityId], [found.activityId]);
        return found;
      }).catch(async error => {
        if (!current || !(error instanceof StorageError) || !['forbidden','missing','unavailable'].includes(error.code)) throw error;
        if (error.code !== 'unavailable') await copies.observePdfAccess(identity, [current.activityId], []);
        return current;
      });
      await syncRegistration(connection, activity, current);
      if (current && current.course?.releaseId === activity.course?.releaseId) return current;
      return learning.open(identity, activity.activityId);
    }
    if (route === 'course-activities' || route.startsWith('course-activity-results/')) {
      const requestId = route === 'course-activities'
        ? z.object({ requestId: z.uuid() }).passthrough().parse(body).requestId : route.slice('course-activity-results/'.length);
      const cacheKey = 'course-activity-results/' + requestId;
      const known = await copies.cached(identity, cacheKey);
      if (known !== null) {
        const result = courseActivityResultSchema.parse(known);
        if (result.state === 'accepted') return route === 'course-activities' ? result.activity : result;
      }
      // A school with a frozen legacy export cannot create new registrations until it has the verified import receipt.
      if (route === 'course-activities') {
        if (!connection.localStudy?.imported) {
          const pending = await copies.cached<PendingStudyImport>(identity, 'study-copy-pending');
          if (pending) await finishStudyImport(connection, pending);
        }
        await finishStudyCleanup(await read(connection.requestId));
      }
      const value = await call(connection, route, body, true);
      const result = route === 'course-activities' ? { requestId, state: 'accepted' as const,
        activity: activitySchema.parse(value), error: null } : courseActivityResultSchema.nullable().parse(value);
      if (!result?.activity) return result;
      await ensureRelease(connection, result.activity);
      await copies.importActivities(identity, [result.activity]);
      const activity = await learning.open(identity, result.activity.activityId);
      if (!activity.course) throw new StorageError('corrupt');
      // Registration and download acknowledgement are distinct durable school operations.
      await acknowledgeCourseDownload(connection, activity, requestId);
      const localResult = { ...result, activity };
      await copies.cache(identity, cacheKey, localResult);
      return route === 'course-activities' ? activity : localResult;
    }
    if (route.startsWith('activity-receipts/') || route.startsWith('submissions/')) {
      const parts = route.split('/'), activityId = z.uuid().parse(parts[1]);
      await learning.open(identity, activityId);
      if (parts[0] === 'activity-receipts') {
        const input = body === undefined ? undefined : schoolAcquisitionInputSchema.parse(body);
        return call(connection, route, input, true);
      }
      if (parts[2] === 'fix' && body !== undefined) {
        await local?.beforeProfileCutoff?.(identity, activityId).catch(() => {});
        await learning.studentProfiles.submitLocally(identity, activityId, body);
        local?.profileBatchQueued?.();
        return { tracked: true };
      }
      async function registerProfileReceipt(receipt: ReturnType<typeof schoolSubmissionReceiptSchema.parse>) {
        await learning.studentProfiles.accept(identity, activityId, receipt);
        local?.profileBatchQueued?.();
      }
      if (body !== undefined) {
        if (parts.length !== 2) throw new StorageError('invalid');
        const input = schoolSubmissionInputSchema.parse(body);
        const key = `outbox/submission/${activityId}/${input.requestId}`;
        const retained = await copies.cached<{ input: unknown; receipt?: unknown }>(identity, key);
        if (retained && JSON.stringify(canonicalValue(retained.input)) !== JSON.stringify(canonicalValue(input)))
          throw new StorageError('identity-conflict');
        await copies.cache(identity, key, { input, ...(retained?.receipt ? { receipt: retained.receipt } : {}) });
        const known = retained?.receipt ? schoolSubmissionReceiptSchema.parse(retained.receipt) : schoolSubmissionReceiptSchema.nullable().parse(await call(connection,
          `submissions/${activityId}/receipts/${input.requestId}`, undefined, true));
        const receipt = known ?? schoolSubmissionReceiptSchema.parse(await call(connection, route, input, true));
        const contentDigest = createHash('sha256').update(JSON.stringify(canonicalValue({ works: input.works,
          artifacts: input.artifacts, evidence: input.evidence }))).digest('hex');
        if (receipt.requestId !== input.requestId || receipt.scope.activityId !== activityId
          || receipt.scope.principalId !== identity.principalId || receipt.scope.environmentId !== identity.environmentId
          || receipt.scope.spaceId !== identity.spaceId || receipt.contentDigest !== contentDigest) throw new StorageError('corrupt');
        await copies.cache(identity, key, { input, receipt });
        await registerProfileReceipt(receipt).catch(() => {});
        return receipt;
      }
      if (parts[2] === 'receipts') {
        const cached = await copies.cached<{ receipt?: unknown }>(identity, `outbox/submission/${activityId}/${parts[3]}`);
        if (cached?.receipt) {
          const receipt = schoolSubmissionReceiptSchema.parse(cached.receipt);
          await registerProfileReceipt(receipt).catch(() => {});
          return receipt;
        }
      }
      const value = await cacheSchoolRead(connection, route, true);
      if (parts.length === 2) {
        const list = schoolSubmissionListSchema.parse(value);
        for (const { feedback: _feedback, ...receipt } of list.submissions) await registerProfileReceipt(receipt).catch(() => {});
        return list;
      }
      if (parts[2] === 'receipts') {
        const receipt = schoolSubmissionReceiptSchema.nullable().parse(value);
        if (receipt) await registerProfileReceipt(receipt).catch(() => {});
        return receipt;
      }
      return schoolSubmissionSchema.parse(value);
    }
    return localForward(connection, route, body, learning);
  }
  async function recoverProfileReceipt(identity: SpaceIdentity, activityId: string, requestId: string) {
    const connection = await identityConnection(identity, false);
    if (!localStudyMode(connection)) return;
    await studyForward(connection, `submissions/${activityId}/receipts/${requestId}`);
  }
  async function teacherCatalog(identity: SpaceIdentity) {
    const cache = local?.studyCopies;
    try {
      const connection = await identityConnection(identity, false);
      let catalog;
      // 教师目录的 scope 是较新的学校接口；学校侧尚未升级时会以 invalid 拒绝，退回旧请求体继续读取。
      try {
        catalog = courseCatalogSchema.parse(await call(connection, 'manage/course-catalog', { scope: 'teacher-agent' }, true));
      } catch (error) {
        if (!(error instanceof StorageError) || error.code !== 'invalid') throw error;
        catalog = courseCatalogSchema.parse(await call(connection, 'manage/course-catalog', {}, true));
      }
      await cache?.cache(identity, 'teacher/catalog/current', catalog);
      return catalog;
    } catch (error) {
      const transient = !(error instanceof StorageError)
        || ['unavailable', 'maintenance', 'resource-busy'].includes(error.code);
      if (!transient) {
        await cache?.uncache(identity, 'teacher/catalog/current').catch(() => undefined);
        throw error;
      }
      const cached = await cache?.cached(identity, 'teacher/catalog/current');
      if (!cached) throw error;
      return courseCatalogSchema.parse(cached);
    }
  }
  async function teacherDesign(identity: SpaceIdentity, courseId: string, command: unknown) {
    return call(await identityConnection(identity, false), 'manage/teacher-task-design', { courseId, command }, true);
  }
  function teacherPublished(identity: SpaceIdentity, courseId: string) {
    async function readPublished(releaseId: string, materialId?: string, offset?: number) {
      const connection = await identityConnection(identity, false);
      return call(connection, 'manage/teacher-course-read', { courseId, releaseId,
        ...(materialId ? { materialId } : {}), ...(offset === undefined ? {} : { offset }) }, true);
    }
    return {
      list: (offset: number, limit: number) => queryCourse(offset, limit),
      find: (query: string, offset = 0, limit = 21) => queryCourse(offset, limit, query),
      async release(releaseId: string) {
        const release = courseReleaseSchema.parse(await readPublished(z.uuid().parse(releaseId)));
        if (release.courseId !== courseId || release.releaseId !== releaseId) throw new StorageError('identity-conflict');
        return release;
      },
      async material(releaseId: string, materialId: string) {
        const material = courseMaterialContentSchema.parse(await readPublished(z.uuid().parse(releaseId), z.uuid().parse(materialId)));
        if (material.materialId !== materialId) throw new StorageError('identity-conflict');
        return material;
      },
      async materialPart(releaseId: string, materialId: string, offset: number) {
        const part = courseMaterialPartSchema.parse(await readPublished(
          z.uuid().parse(releaseId), z.uuid().parse(materialId), z.number().int().nonnegative().parse(offset)));
        if (part.offset !== offset) throw new StorageError('identity-conflict');
        return part;
      },
    };
    async function queryCourse(offset: number, limit: number, query?: string) {
      return teacherTaskSummarySchema.array().parse(await call(await identityConnection(identity, false),
        'manage/teacher-course-query', { courseId, offset, limit, ...(query === undefined ? {} : { query }) }, true));
    }
  }
  async function forward(connectionId: string, route: string, body?: unknown, expectedSubject?: string, search = '', contractVersion?: unknown) {
    if (/^(agent|skills)(\/|$)/.test(route)) throw new StorageError('incompatible');
    if ((/^agent-sessions(\/|$)/.test(route) || route === 'agent-sources') && contractVersion !== '3') throw new StorageError('incompatible');
    if (route === 'agent-sources' && body !== undefined) throw new StorageError('missing');
    const id = '[0-9a-f-]{36}';
    const key = '[a-z][a-z0-9-]{0,47}';
    if (!new RegExp(`^(?:agent-sources|execution-environment|activities(?:/${id})?|activity-status|course-progress|receipts/${id}|courses|course-inbox(?:/contacts)?|releases/${id}` +
      `|artifacts/${id}(?:/(?:check|adopt|shelf|checks/${id}|candidates/${id}|receipts/${id}|${id}(?:/revisions/${id}(?:/resource)?)?))?` +
      `|agent-settings(?:/receipts/${id})?` +
      `|conversation-archives(?:/(?:set|import))?` +
      `|conversation-history(?:/update)?` +
      `|activity-receipts/${id}(?:/${id})?|submissions/${id}(?:/${id}|/fix|/receipts/${id})?` +
      `|agent-sessions(?:/(?:update|workspace|${id}(?:/(?:conversation|events|skills(?:/select)?|materials(?:/.*)?|pdf(?:/.*)?|inputs(?:/${id}/control)?|runs/${id}(?:/(?:stop|continue))?|snapshots/${id}|requests/${id}|waits/${id}/responses))?))?` +
      `|pdf/${id}(?:/read|/find|/course|/(?:documents|reads|originals)/${id})?` +
      `|materials/${id}(?:/search|/requests/${id}|/${id}(?:/remove|/versions/[1-9][0-9]*(?:/read)?)?)?` +
      `|releases/${id}/materials/${id}(?:/parts/(?:0|[1-9][0-9]*))?|releases/${id}/components/${key}(?:/algorithm|/dependencies/${key}|/preparation-reports?` +
      `|/resources/${runtimeResourcePathPattern})?` +
      `|course-activities|course-activity-results/${id}|workspaces/${id}(?:/(?:receipts|contents)/${id})?` +
      `|drafts/${id}(?:/(?:receipts|revisions)/${id})?|intents/${id}(?:/capabilities|/${id}(?:/(?:dispatch|cancel))?)?|executions/${id}(?:/(?:agent-pending|agent-stops/${id}|agent/${id}/(?:claim|accept)|sessions|history(?:/${id})?|checkpoints(?:/${id})?|${id}(?:/(?:report|stop|result|control|artifact|visibility|displayed)|/controls/${id})?))?` +
      `|models/(?:selection|connections(?:/${id}/credential)?|providers|profiles|directory|capabilities|images|results/${id}|grants(?:/${id}/revoke)?|segments(?:/${id}(?:/(?:tool-results|close))?)?|checks(?:/${id}(?:/(?:dispatch|cancel))?)?|calls(?:/${id}(?:/(?:dispatch|cancel))?)?)` +
      `|member-permissions|manage/course-catalog|connections/revoke)$`).test(route)) {
      throw new StorageError('forbidden');
    }
    const savedConnection = await read(connectionId);
    if (expectedSubject !== undefined && (!savedConnection.grant || expectedSubject !== [savedConnection.grant.identity.environmentId,
      savedConnection.grant.identity.spaceId, savedConnection.grant.identity.principalId].join('.'))) throw new StorageError('forbidden');
    const courseRead = body === undefined && !!local?.studyCopies && (route === 'courses' || courseOriginalRoute.test(route));
    const connection = route === 'connections/revoke' || courseRead ? savedConnection : await refreshProfile(savedConnection);
    if (!connection.grant) throw new StorageError('forbidden');
    if (expectedSubject !== undefined && expectedSubject !== [connection.grant.identity.environmentId, connection.grant.identity.spaceId,
      connection.grant.identity.principalId].join('.')) throw new StorageError('forbidden');
    if (/^materials\/[0-9a-f-]{36}\/search$/.test(route) && !localStudyMode(connection) && !connection.localBinding)
      throw new StorageError('forbidden');
    if (courseRead) return readCourseForConnection(connection, route);
    if (route === 'agent-sources') return sourceDescription(connection);
    if (route === 'conversation-archives' && body !== undefined
      || (route === 'conversation-archives/set' || route === 'conversation-archives/import') && body === undefined) throw new StorageError('invalid');
    if (route === 'conversation-archives/set') body = conversationArchiveSetSchema.parse(body);
    if (route === 'conversation-archives/import') body = conversationArchiveImportSchema.parse(body);
    if (route === 'conversation-history' && body !== undefined
      || route === 'conversation-history/update' && body === undefined) throw new StorageError('invalid');
    if (route === 'conversation-history/update') body = conversationHistoryUpdateSchema.parse(body);
    if (/^agent-sessions(\/|$)/.test(route)) {
      const identity = await modelAccess(connection);
      if (local?.sessions) {
        if (connection.localBinding) await checkLocal(connection, connection.localBinding.runtimeConnectionId);
        return routeAgentSessions(local.sessions, identity, route, body === undefined ? 'GET' : 'POST', body, search, '3');
      }
      if (localStudyMode(connection) || connection.localBinding) throw new StorageError('unavailable');
      const checked = (value: unknown) => {
        const session = agentSessionSchema.parse(value);
        if (!sameAgentSubject(session.identity, identity)) throw new StorageError('forbidden');
        return session;
      };
      const remote: SessionHttpPort = { sessions: {
        list: async () => z.object({ items: agentSessionSchema.array() }).strict().parse(
          await call(connection, 'agent-sessions', undefined, true)).items.map(checked),
        read: async (_who, sessionId) => checked(await call(connection, `agent-sessions/${sessionId}`, undefined, true)),
        create: async (_who, input) => checked(await call(connection, 'agent-sessions', input, true)),
        update: async (_who, input) => checked(await call(connection, 'agent-sessions/update', input, true)),
        workspace: async (_who, activityId, target) => checked(await call(connection, 'agent-sessions/workspace', { activityId, target }, true)),
      }, agent: async (_who, sessionId) => sessionAgent(identity, sessionId), skills: async (_who, sessionId) => sessionSkills(identity, sessionId) };
      return routeAgentSessions(remote, identity, route, body === undefined ? 'GET' : 'POST', body, search, '3');
    }
    const legacyQuestion = /^intents\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/(dispatch|cancel)$/.exec(route);
    if (legacyQuestion && body !== undefined) {
      const original = actionViewSchema.nullable().parse(await (localStudyMode(connection)
        ? studyLearning(connection).intents.read(connection.grant.identity, legacyQuestion[1]!, legacyQuestion[2]!)
        : connection.localBinding ? localLearning(connection).intents.read(connection.grant.identity, legacyQuestion[1]!, legacyQuestion[2]!)
        : call(connection, `intents/${legacyQuestion[1]}/${legacyQuestion[2]}`, undefined, true)));
      if (original?.input.receiver.kind === 'question') throw new StorageError('incompatible');
    }
    if (route === 'member-permissions') {
      if (body !== undefined) throw new StorageError('invalid');
      try { return memberPermissionsSchema.parse(await call(connection, route, undefined, true)); }
      catch (error) {
        if (!(error instanceof StorageError) || error.code !== 'missing') throw error;
        // Older schools expose the teaching permission only through their scoped catalog.
        try {
          await call(connection, 'manage/course-catalog', { scope: 'teacher-agent' }, true);
          return { canManageCourses: true };
        } catch (legacy) {
          if (legacy instanceof StorageError && legacy.code === 'forbidden') return { canManageCourses: false };
          throw legacy;
        }
      }
    }
    if (route === 'course-notifications') return call(connection, route, body, true);
    if (route === 'course-inbox' || route === 'course-inbox/contacts') return call(connection, route + search, body, true);
    if (localStudyMode(connection) && route !== 'connections/revoke' && !route.startsWith('manage/')) return studyForward(connection, route, body, search);
    if (route.startsWith('submissions/') && route.endsWith('/fix') && body !== undefined) return { tracked: false };
    // The learning-data owner evaluates the prediction against the student's saved work,
    // including when the executor is on a different device.
    if (route.startsWith('executions/') && (route.endsWith('/visibility') || route.endsWith('/displayed'))) {
      if (connection.localBinding) return localForward(connection, route, body);
      if (route.endsWith('/displayed')) {
        const input = z.object({ contentId: z.uuid() }).strict().parse(body);
        return z.object({ recorded: z.literal(true) }).parse(await call(connection, route, input, true));
      }
      if (body !== undefined) throw new StorageError('invalid');
      return z.object({ reveal: z.boolean(), phase: z.enum(['not-required', 'free-observation', 'pending', 'submitted']),
        reason: z.enum(['prediction-required', 'course-policy']).optional(), previouslyShown: z.literal(true).optional(),
        state: executionQuerySchema.shape.state, statusKnowledge: executionQuerySchema.shape.statusKnowledge,
        workIds: z.array(z.uuid()) }).nullable().parse(await call(connection, route, undefined, true));
    }
    if (route.startsWith('models/')) return modelForward(connection, route, body);
    if (connection.agentBinding || connection.localBinding) {
      const identity = await modelAccess(connection);
      if (route === 'execution-environment') {
        return executionEnvironmentFor(identity);
      }
      if (route.startsWith('executions/')) {
        if (!local?.executions) throw new StorageError('unavailable');
        const parts = route.split('/'), activityId = z.uuid().parse(parts[1]);
        const activity = activitySchema.parse(await (connection.localBinding ? localLearning(connection).open(identity, activityId)
          : call(connection, `activities/${activityId}`, undefined, true)));
        const plan = activity.course?.executionPlan;
        const hasSchoolTarget = plan && (isCourseExecutionPlanV2(plan)
          ? plan.placements.some(item => item.target === 'school-runtime') : plan.remote !== null);
        if (parts.length === 2 && body !== undefined) {
          const action = anyExecutionActionSchema.parse((body as { action?: unknown }).action);
          if (action.receiver.location === 'remote') {
            if (!hasSchoolTarget) throw new StorageError('forbidden');
            return call(connection, route, body, true);
          }
        } else if (hasSchoolTarget) {
          if (parts[2] === 'sessions') {
            const here = await local.executions.sessions(identity, activityId);
            const there = z.array(executionQuerySchema).parse(await call(connection, route, undefined, true));
            return [...here, ...there.filter(item => !here.some(local => local.requestId === item.requestId))];
          }
          if (parts[2] === 'history') {
            const here = await local.executions.history(identity, activityId, parts[3]);
            const there = executionHistoryPageSchema.parse(await call(connection, route, undefined, true));
            return mergeExecutionHistory(here, there);
          }
          if (parts[2] && /^[0-9a-f-]{36}$/.test(parts[2]) && !await local.executions.read(identity, activityId, parts[2]))
            return call(connection, route, body, true);
        }
        return routeExecutionHttp(local.executions, local.executionCommandAuthorization, identity, route, body);
      }
    }
    if (connection.localBinding && /^(artifacts|pdf|materials|conversation-archives|conversation-history|agent-settings|activities|activity-status|course-progress|receipts|course-activities|course-activity-results|workspaces|drafts|intents|executions)(\/|$)/.test(route)) {
      if (!local) throw new StorageError('unavailable');
      const value = await localForward(connection, route, body);
      if (route === 'conversation-history' || route.startsWith('conversation-history/')) {
        const result = conversationHistoryStateSchema.safeParse(value);
        if (!result.success) throw new StorageError('unavailable');
        return result.data;
      }
      if (route === 'conversation-archives' || route.startsWith('conversation-archives/')) {
        const result = conversationArchiveStateSchema.safeParse(value);
        if (!result.success) throw new StorageError('unavailable');
        return result.data;
      }
      return value;
    }
    if (!connection.localBinding && local && JSON.stringify(connection.grant.target) === JSON.stringify(local.target)
      && !['connections/revoke', 'courses'].includes(route) && !route.startsWith('releases/') && !route.startsWith('manage/')) throw new StorageError('unavailable');
    let value: unknown;
    try { value = await call(connection, route + search, body, true); }
    catch (error) {
      // The school may already have revoked this grant (or the membership).
      if (route !== 'connections/revoke' || !(error instanceof StorageError) || error.code !== 'forbidden') throw error;
      await update(connectionId, () => rm(path(connectionId), { force: true }));
      await downloads.cancel(connectionId + '/');
      await local?.forgetPdfIndex?.(connection.grant.identity);
      return { revoked: true };
    }
    if (route === 'connections/revoke') {
      await update(connectionId, () => rm(path(connectionId), { force: true }));
      await downloads.cancel(connectionId + '/');
      await local?.forgetPdfIndex?.(connection.grant.identity);
      return value;
    }
    if (route.startsWith('workspaces/')) return value;
    const parsed = <T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, candidate: unknown) => {
      const result = schema.safeParse(candidate);
      // A malformed school response is an upstream failure, not a user input error.
      if (!result.success) throw new StorageError('unavailable');
      return result.data;
    };
    if (route.startsWith('artifacts/')) {
      const parts = route.split('/');
      if (parts[2] === 'checks') return value === null ? null : parsed(teachingArtifactCandidateSchema, value);
      if (parts[2] === 'check' || parts[2] === 'candidates') return parsed(teachingArtifactCandidateSchema, value);
      if (body !== undefined) return parsed(teachingArtifactReceiptSchema, value);
      if (parts[2] === 'receipts') return value === null ? null : parsed(teachingArtifactReceiptSchema, value);
      if (parts.length === 2) return parsed(z.array(teachingArtifactSchema), value);
      if (parts.length === 3) return parsed(teachingArtifactSchema, value);
      if (parts[5] === 'resource') return parsed(teachingArtifactResourceSchema, value);
      return parsed(teachingArtifactRevisionSchema, value);
    }
    if (route === 'conversation-archives' || route.startsWith('conversation-archives/')) return parsed(conversationArchiveStateSchema, value);
    if (route === 'conversation-history' || route.startsWith('conversation-history/')) return parsed(conversationHistoryStateSchema, value);
    if (route.startsWith('pdf/')) {
      if (route.endsWith('/find')) return parsed(pdfSearchResultSchema, value);
      if (route.split('/').length === 2 && body === undefined) return parsed(z.array(pdfDocumentSchema), value);
      if (route.endsWith('/read') || route.includes('/reads/')) return value === null ? null : parsed(pdfReadingSchema, value);
      if (route.includes('/originals/')) return parsed(z.object({ document: pdfDocumentSchema, dataBase64: z.string() }).strict(), value);
      return parsed(pdfDocumentSchema, value);
    }
    if (route.startsWith('materials/')) {
      const parts = route.split('/');
      if (parts[2] === 'search') return parsed(materialSearchResultSchema, value);
      if (value === null) return null;
      if (parts.length === 2 && body === undefined) return parsed(z.array(personalMaterialSchema), value);
      if (parts.length === 6) return parsed(personalMaterialReadResultSchema, value);
      if (parts.length === 5) return parsed(personalMaterialVersionContentSchema, value);
      return parsed(personalMaterialSchema, value);
    }
    const check = (candidate: unknown) => {
      const activity = parsed(activitySchema, candidate);
      if (JSON.stringify(activity.identity) !== JSON.stringify(connection.grant!.identity)
        || JSON.stringify(activity.target) !== JSON.stringify(connection.grant!.target)) throw new StorageError('forbidden');
      return activity;
    };
    if (route === 'agent-settings' || route.startsWith('agent-settings/receipts/')) return value === null ? null : parsed(teachingInteractionSettingsSchema, value);
    if (route.startsWith('intents/')) {
      if (route.endsWith('/capabilities')) return parsed(z.array(actionReceiverSchema), value);
      const checkIntent = (candidate: unknown) => {
        const intent = parsed(actionViewSchema, candidate), scope = intent.input.scope, identity = connection.grant!.identity;
        if (scope.environmentId !== identity.environmentId || scope.spaceId !== identity.spaceId || scope.principalId !== identity.principalId
          || scope.activityId !== route.split('/')[1]) throw new StorageError('forbidden');
        return intent;
      };
      if (route.split('/').length === 2 && body === undefined) {
        if (!Array.isArray(value)) throw new StorageError('unavailable');
        return value.map(checkIntent);
      }
      return value === null ? null : checkIntent(value);
    }
    if (route.startsWith('drafts/')) return value === null ? null : parsed(questionDraftViewSchema, value);
    if (route === 'courses') return parsed(courseCatalogSchema, value);
    if (route.startsWith('executions/')) {
      if (value === null) return null;
      const identity = connection.grant!.identity;
      const checkScope = (scope: ExecutionQuery['scope']) => {
        if (scope.environmentId !== identity.environmentId || scope.spaceId !== identity.spaceId
          || scope.principalId !== identity.principalId || scope.activityId !== route.split('/')[1]) throw new StorageError('forbidden');
      };
      const checkQuery = (candidate: unknown) => {
        const query = parsed(executionQuerySchema, candidate);
        checkScope(query.scope);
        return query;
      };
      if (route.split('/')[2] === 'checkpoints') {
        const page = parsed(checkpointPageSchema, value);
        page.items.forEach(item => checkScope(item.scope));
        return page;
      }
      if (route.split('/')[2] === 'history') {
        const page = parsed(executionHistoryPageSchema, value);
        page.entries.forEach(item => { checkScope(item.action.scope); checkScope(item.query.scope); });
        return page;
      }
      if (route.endsWith('/artifact')) {
        const artifact = parsed(executionArtifactSchema, value);
        checkScope(artifact.scope);
        if (artifact.requestId !== route.split('/')[2]) throw new StorageError('forbidden');
        return artifact;
      }
      if (route.endsWith('/sessions')) return Array.isArray(value) ? value.map(checkQuery) : checkQuery(value);
      if (route.split('/')[3] === 'controls') {
        const receipt = parsed(executionControlReceiptSchema, value), parts = route.split('/');
        checkQuery(receipt.query);
        if (receipt.requestId !== parts[2] || receipt.controlId !== parts[4] || receipt.executionRef !== receipt.query.executionRef)
          throw new StorageError('forbidden');
        return receipt;
      }
      return checkQuery(value);
    }
    if (route.startsWith('releases/')) {
      const parts = route.split('/');
      if (parts[2] === 'components') {
        if (parts[4] === 'algorithm') return parsed(componentAlgorithmBundleSchema, value);
        if (parts[4] === 'dependencies') return parsed(componentDependencyContentSchema, value);
        if (parts[4] === 'resources') {
          const resource=parsed(componentRuntimeResourceContentSchema,value);
          if(resource.path!==parts.slice(5).join('/'))throw new StorageError('unavailable');
          return resource;
        }
        if (parts[4] === 'preparation-reports') return parsed(componentPreparationReportsSchema, value);
        if (parts[4] === 'preparation-report') return parsed(componentPreparationReportReceiptSchema, value);
        return parsed(componentBundleSchema, value);
      }
      if (parts[4] === 'parts') return parsed(courseMaterialPartSchema, value);
      return parts.length === 2 ? parsed(courseReleaseSchema, value) : parsed(courseMaterialContentSchema, value);
    }
    if (route.startsWith('course-activity-results/')) {
      if (value === null) return null;
      const result = parsed(courseActivityResultSchema, value);
      if (result.activity) check(result.activity);
      return result;
    }
    if (route === 'course-activities' || route === 'activity-status' || route === 'course-progress' || route.startsWith('activities/')) return check(value);
    if (route === 'activities') return Array.isArray(value) ? value.map(check) : check(value);
    if (route.startsWith('receipts/')) return value === null ? null : check(value);
    return value;
  }
  async function nativeChannelCall(connectionId: string, operation: 'register' | 'claim' | 'report' | 'heartbeat' | 'cleanup', input: unknown) {
    z.enum(['register', 'claim', 'report', 'heartbeat', 'cleanup']).parse(operation);
    if (operation === 'cleanup') {
      const destination = cleanupDestinationSchema.parse(await readJson(cleanupPath(connectionId)));
      if (destination.connectionId !== connectionId) throw new StorageError('forbidden');
      return call(destination, 'native-channel/cleanup', input);
    }
    const connection = await read(connectionId);
    if (!connection.grant) throw new StorageError('forbidden');
    await rememberCleanupDestination(connection);
    return call(connection, `native-channel/${operation}`, input, true);
  }
  return { list, account, start, connect, complete, configureLocal, configureModel, configureAgent, forward, recoverProfileReceipt, teacherCatalog, teacherPublished, teacherDesign, nativeChannelCall, workspaceIndexOwner,
    pollStudyDownloads, pauseDownloads: downloads.pause, resumeDownloads() { downloads.resume(); nextDownloadScan = 0; },
    authorizeModel, authorizeModelDispatch, authorizePermit, inRemoteModelTask: () => !!modelTaskAuthorization.getStore() || !!pairedModelScope.getStore(), schoolModel, pollModelTasks, agentDependency, sessionDependency, sessionDirectory, sessionAgent, sessionSkills, learningSources, openActivity, confirmsCourseUpgrade, openDeviceStudy, createLessonPreview, authorizeDeviceStudy: async (identity: SpaceIdentity) => { await deviceStudy(identity); }, dependenciesForSession, querySource, identityForAgent, publishExecutionRecord, executionEnvironmentFor
  };
}
