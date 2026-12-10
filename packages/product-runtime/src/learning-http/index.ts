import { teacherReviewFeedbackHeader } from '@xunjie/contracts/teacher-agent';
import { modelImageInputSchema } from '@xunjie/contracts/model-connections';
import { routeArtifacts } from './artifacts-http.js';
import type { DeviceOcr } from './ocr-http.js';
import { artifactViewDocument } from './artifacts-view.js';
import { courseCatalogTag } from './course-catalog.js';
import { fetchGithubSkill, GithubSkillImportError } from './github-skill.js';
import { pluginPackageSchema, pluginReferenceSchema } from '@xunjie/contracts/agent-plugins';
import type { AgentPluginStore } from '../agent-plugins.js';
export { routeArtifacts };
import { materialSearchInputSchema } from '@xunjie/contracts/personal-materials';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { acceptsGzip } from '../http-encoding.js';
import { z } from 'zod';
import { componentBundleSchema } from '@xunjie/contracts/components';
import { teacherTaskPageFromRows, teacherTaskPageRequestSchema, type TeacherTaskSummary } from '@xunjie/contracts/teacher-agent';
import { agentBrowserClaimInputSchema, agentBrowserAcceptanceInputSchema,
  type AgentExecutionAssociation, type ExecutionDevice, type ExecutionPlatform } from '@xunjie/contracts/execution';
import { StorageError } from '@xunjie/storage';
import { parseSchoolDeviceSetupInput } from '../school-device-setup.js';
import type { RuntimeEnvironment } from '@xunjie/contracts/product-runtime';
import type { LearningTarget, SpaceIdentity } from '@xunjie/contracts/spaces';
import { spaceIdentitySchema } from '@xunjie/contracts/spaces';
import { modelSelectionSchema, type OnDeviceModelProbe } from '@xunjie/contracts/model-connections';
import type { OnDeviceInference } from '../on-device-inference.js';
import type { OnDeviceInstall } from '../on-device-install.js';
import { courseCatalogSchema, courseUpgradeProofSchema } from '@xunjie/contracts/courses';
import { schoolAcquisitionInputSchema, schoolSubmissionInputSchema } from '@xunjie/contracts/school-deliveries';
import type { StudentProfileHistory, StudentProfileRestoreResult, StudentProfileTarget, StudentProfilesView } from '@xunjie/contracts/learning-data';
import { teachingSkillImportSchema, teachingSkillSelectSchema, teachingSkillDisableSchema, teachingSkillTransportBytes,
  teachingSkillReferenceSchema, teachingSkillRemoveSchema, type SkillsLibraryPort } from '@xunjie/contracts/agent-skills';
import type { createSpaces } from '@xunjie/learning-space/spaces';
import type { createLearningData } from '@xunjie/learning-space/learning-data';
import type { createCourses } from '@xunjie/learning-space/courses';
import type { createNativeChannel } from '@xunjie/learning-space/learning-data/native-channel';
import type { createModelGateway } from '@xunjie/model-gateway';
import { routeModels } from '@xunjie/model-gateway/wire';
import { ModelCapabilityError } from '@xunjie/model-gateway/capabilities';
import { TeachingSkillImportError } from '@xunjie/learning-space/skill-packages';
import { routeAgentInspection, routeAgentSessions, type SessionHttpPort, type SessionInspectionPort } from './sessions-http.js';
import { createPersonalHistoryPages } from './personal-history.js';
import type { PersonalProjectsPort } from '@xunjie/contracts/student-learning';
import { agentSourceDescriptionSchema } from '@xunjie/contracts/agent-dependencies';
import type { AgentInput } from '@xunjie/contracts/agent-runtime';
import { inboxCommandSchema } from '@xunjie/contracts/course-inbox';
import { assistantChannelBindSchema, assistantChannelKindSchema,
  type AssistantChannelBinding, type AssistantChannelHome, type AssistantChannelKind, type AssistantChannelLogin } from '@xunjie/contracts/assistant-channels';
import { scheduledTaskCreateSchema, scheduledTaskUpdateSchema, type ScheduledTaskCreate, type ScheduledTaskCreateResult, type ScheduledTaskDraft,
  type ScheduledTaskRun, type ScheduledTaskView } from '@xunjie/contracts/scheduled-tasks';
import type { createCourseInbox } from '../course-inbox.js';
import type { createDesktopFiles } from '../desktop-files.js';

const loadOcrRoute = process.env.XUNJIE_BUNDLED_OCR === '0' ? undefined : () => import('./ocr-http.js');

/** Personal PDFs and notes are local files, so their upload bodies have no product byte cap. */
const UNBOUNDED_UPLOAD_BODY = Number.POSITIVE_INFINITY;

export async function readLearningBody(request: IncomingMessage, limit = 65536): Promise<Record<string, unknown>> {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new StorageError('invalid');
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new StorageError('invalid');
    chunks.push(Buffer.from(chunk));
  }
  try { return z.record(z.string(), z.unknown()).parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
  catch { throw new StorageError('invalid'); }
}
const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const gzipJson = promisify(gzip);
export function sendLearning(response: ServerResponse, code: number, value: unknown) {
  response.writeHead(code, jsonHeaders);
  response.end(JSON.stringify(value));
}
async function sendLearningList(request: IncomingMessage, response: ServerResponse, value: unknown) {
  const json = JSON.stringify(value);
  const compress = Buffer.byteLength(json) >= 4096 && acceptsGzip(request.headers['accept-encoding']);
  const body = compress ? await gzipJson(json, { level: 4 }) : json;
  response.writeHead(200, { ...jsonHeaders, vary: 'Accept-Encoding', ...(compress ? { 'content-encoding': 'gzip' } : {}) });
  response.end(body);
}
export function learningFailure(response: ServerResponse, error: unknown) {
  if (error instanceof TeachingSkillImportError) {
    sendLearning(response, 400, { error: 'invalid-skill', reason: error.reason });
    return;
  }
  if (error instanceof GithubSkillImportError) {
    const status = error.code === 'invalid-url' || error.code === 'invalid-package' || error.code === 'too-large' ? 400
      : error.code === 'not-found' ? 404 : error.code === 'rate-limit' ? 429 : 503;
    sendLearning(response, status, { error: `github-${error.code}` });
    return;
  }
  if (error instanceof ModelCapabilityError) {
    sendLearning(response, 422, { error: error.code, decision: error.decision });
    return;
  }
  const code = error instanceof StorageError ? error.code : error instanceof z.ZodError ? 'invalid' : 'unavailable';
  const status = code === 'forbidden' ? 403 : code === 'missing' ? 404 : code === 'invalid' ? 400
    : code === 'expired' ? 410
    : ['conflict', 'identity-conflict', 'incompatible', 'commit-unknown'].includes(code) ? 409 : 503;
  sendLearning(response, status, { error: code });
}

/** Production HTTP boundary derives identity from a real session or the local device, never identity headers. */
export function createLearningEntry(options: {
  environment: RuntimeEnvironment;
  target?: LearningTarget;
  spaces?: ReturnType<typeof createSpaces>;
  learning?: ReturnType<typeof createLearningData>;
  executions?: ReturnType<typeof createLearningData>['executions'];
  courses?: ReturnType<typeof createCourses>;
  saveCourseOriginal?(identity: SpaceIdentity, releaseId: string, materialId: string, content: unknown): Promise<void>;
  desktopFiles?: Pick<ReturnType<typeof createDesktopFiles>, 'original'>;
  nativeChannel?: ReturnType<typeof createNativeChannel>;
  models?: Awaited<ReturnType<typeof createModelGateway>>;
  probeOnDeviceModel?: () => Promise<OnDeviceModelProbe>;
  onDeviceInference?: OnDeviceInference;
  onDeviceInstall?: OnDeviceInstall;
  teacherCourseQuery?(identity: SpaceIdentity, courseId: string, query: string | undefined, offset: number, limit: number): Promise<readonly TeacherTaskSummary[]>;
  teacherDesign?(identity: SpaceIdentity, courseId: string, command: unknown): Promise<unknown>;
  teacherLibrary?(identity: SpaceIdentity, courseId: string, command: unknown): Promise<unknown>;
  teacherComponentLibrary?(identity: SpaceIdentity, command: unknown): Promise<unknown>;
  courseInbox?: ReturnType<typeof createCourseInbox>;
  authorizeTeacherCourse?(identity: SpaceIdentity, courseId: string): Promise<void>;
  teacherCatalog?(identity: SpaceIdentity): Promise<unknown>;
  teacherModelSelection?(identity: SpaceIdentity, input?: unknown): Promise<unknown>;
  readStudentProfiles?(identity: SpaceIdentity): Promise<StudentProfilesView>;
  studentProfileHistory?(identity: SpaceIdentity, target: StudentProfileTarget): Promise<StudentProfileHistory>;
  restoreStudentProfile?(identity: SpaceIdentity, input: unknown): Promise<StudentProfileRestoreResult>;
  studentProfileSettings?(identity: SpaceIdentity, input?: unknown): Promise<unknown>;
  skills?(identity: SpaceIdentity): Promise<SkillsLibraryPort>;
  plugins?: AgentPluginStore;
  assertAgentCommand?(identity: SpaceIdentity, activityId: string, association: AgentExecutionAssociation): Promise<void>;
  projects?: Pick<PersonalProjectsPort, 'readForActivity'>;
  agentSources?(identity: SpaceIdentity): Promise<z.infer<typeof agentSourceDescriptionSchema>>;
  agentSessions?(identity: SpaceIdentity, teacher?: boolean): Promise<SessionHttpPort>;
  /** Phone channels: QR login, binding rows and the outbox that survives a closed app. */
  channels?: {
    home(identity: SpaceIdentity): Promise<AssistantChannelHome>;
    startLogin(identity: SpaceIdentity, input: { kind: AssistantChannelKind; rebind: 'continue' | 'archive' | 'delete' | null }): Promise<AssistantChannelLogin>;
    login(identity: SpaceIdentity, loginId: string): AssistantChannelLogin | Promise<AssistantChannelLogin>;
    cancelLogin(identity: SpaceIdentity, loginId: string): void | Promise<void>;
    unbind(identity: SpaceIdentity, kind: AssistantChannelKind): Promise<AssistantChannelBinding>;
    sync(): Promise<void>;
  };
  /** Scheduled tasks share the page and the assistant tool; both write the same drafts. */
  tasks?: {
    home(identity: SpaceIdentity): Promise<{ tasks: ScheduledTaskView[]; runs: ScheduledTaskRun[] }>;
    read(identity: SpaceIdentity, taskId: string): Promise<{ task: ScheduledTaskView; runs: ScheduledTaskRun[] }>;
    create(identity: SpaceIdentity, input: ScheduledTaskCreate): Promise<ScheduledTaskCreateResult>;
    update(identity: SpaceIdentity, taskId: string, draft: ScheduledTaskDraft): Promise<ScheduledTaskView>;
    setPaused(identity: SpaceIdentity, taskId: string, paused: boolean): Promise<ScheduledTaskView>;
    remove(identity: SpaceIdentity, taskId: string): Promise<void>;
    runNow(identity: SpaceIdentity, taskId: string): Promise<ScheduledTaskRun>;
  };
  /** Host-only technical inspection; no student session route reaches this port. */
  agentInspection?: SessionInspectionPort['inspect'];
  authorizeTeacher?(identity: SpaceIdentity): Promise<unknown>;
  authorizeExperimentInput?(identity: SpaceIdentity, school: SpaceIdentity, loginId: string, input: AgentInput): Promise<void>;
  readCoursePdfCitation?(identity: SpaceIdentity, input: unknown): Promise<unknown>;
  locateWorkspaceMessage?(identity: SpaceIdentity, sourceId: string, input: unknown): Promise<{ position: number }>;
  bindAgent?(input: unknown): Promise<unknown>;
  bindModelDevice?(input: unknown): Promise<unknown>;
  courseExecutionDesign?(operation: 'compile' | 'prepare' | 'read', input: unknown): Promise<unknown>;
  deviceSetup?(identity: SpaceIdentity, input: unknown): Promise<unknown>;
  /** The trusted host checks enabled modules and explicit member/activity owners; absence never authorizes a move. */
  localStudyAllowed?(identity: SpaceIdentity): Promise<boolean>;
  prepareWorkspaceIndex?(identity: SpaceIdentity, activityId: string): Promise<void>;
  workspaceMaterialsChanged?(activityId?: string): void;
  deviceOcr?: DeviceOcr;
  restoredInstallation?(): Promise<boolean>;
  administratorToken: string;
  readOnly?: () => Promise<boolean>;
  /** Recovered installations require the current browser handshake for new member writes. */
  requiresNamespace?: boolean;
  executionEnvironment?: (identity: SpaceIdentity) => Promise<{ nodeClass: 'device' | 'school-execution-node';
    secureTransport: boolean; remoteAvailable: boolean; device: ExecutionDevice;
    adapters: { adapterId: string; adapterVersion: number; platforms: readonly ExecutionPlatform[] }[] }>;
  client?: {
    list(options?: { rememberCleanup?: boolean }): Promise<{ key: string; identity: SpaceIdentity }[]>;
    account?(): Promise<{ key: string; accountName: string; schoolName: string } | null>;
    start(input: { requestId: string; schoolEndpoint: string }): Promise<unknown>;
    connect?(input: { requestId: string; schoolEndpoint: string; loginName: string; password: string }): Promise<unknown>;
    complete(requestId: string): Promise<unknown>;
    configureLocal?(input: unknown): Promise<unknown>;
    configureModel?(input: unknown): Promise<unknown>;
    configureAgent?(input: unknown): Promise<unknown>;
    forward(connectionId: string, route: string, body?: unknown, expectedSubject?: string, search?: string): Promise<unknown>;
  };
}) {
  const { spaces, learning, environment } = options;
  const personalHistory = createPersonalHistoryPages();
  const isReadOnly = options.readOnly ?? (async () => false);
  // Recovery credentials are process-local, short-lived read capabilities. They cannot become
  // normal sessions after takeover and never mutate the restored account/session tables.
  const recoverySessions = new Map<string, { identity: SpaceIdentity; expiresAt: number }>();
  const personalProfile = environment.profile === 'local' || environment.profile === 'model';
  const cookieName = `xj_${environment.environmentId.replaceAll('-', '')}`;
  const endpoint = new URL(environment.services[0]!.endpoint);
  // The same product may be opened as 127.0.0.1, localhost or [::1] on a loopback listener.
  const allowedOrigins = new Set([endpoint.origin]);
  if (['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname)) {
    const port = endpoint.port ? `:${endpoint.port}` : '';
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) allowedOrigins.add(`${endpoint.protocol}//${host}${port}`);
  }
  const cookieFlags = `; Path=/; HttpOnly; SameSite=Strict${endpoint.protocol === 'https:' ? '; Secure' : ''}`;
  function session(request: IncomingMessage) {
    return request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1) ?? '';
  }
  async function allowsLocalStudy(identity: SpaceIdentity, target: LearningTarget) {
    return environment.profile === 'school' && !!learning && !!options.target
      && target.environmentId === options.target.environmentId && target.serviceId === options.target.serviceId
      && target.version === options.target.version && await options.localStudyAllowed?.(identity) === true;
  }
  async function connectionProfile(identity: SpaceIdentity, connectionId: string) {
    if (!spaces) throw new StorageError('forbidden');
    const target = await spaces.resolveBinding(identity);
    const localStudy = await allowsLocalStudy(identity, target);
    return { version: 1 as const, localStudy, connectionId, identity, target, account: await spaces.account(identity) };
  }
  async function current(request: IncomingMessage): Promise<SpaceIdentity> {
    if (!spaces) throw new StorageError('forbidden');
    if (request.headers['x-xj-space'] === 'personal') {
      if (!personalProfile || !options.target) throw new StorageError('forbidden');
      const readOnly = await isReadOnly();
      const personal = readOnly ? await spaces.readPersonal() : await spaces.personal();
      if (!readOnly) await spaces.bindMember(personal, options.target);
      return personal;
    }
    if (await isReadOnly()) {
      const saved = recoverySessions.get(session(request));
      if (!saved || saved.expiresAt <= Date.now()) throw new StorageError('forbidden');
      await spaces.authorize(saved.identity);
      return saved.identity;
    }
    const authorization = request.headers.authorization;
    return authorization?.startsWith('Bearer ')
      ? spaces.authenticate(authorization.slice(7), 'connection') : spaces.authenticate(session(request), 'session');
  }
  async function syncChannels() {
    if (environment.profile !== 'local') return;
    await options.channels?.sync().catch(error => {
      console.error('[channels]', '通道同步失败', error instanceof Error ? error.message : error ?? '');
    });
  }
  return async function handle(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const pathname = new URL(request.url ?? '/', endpoint).pathname;
    if (!pathname.startsWith('/api/learning/')) return false;
    try {
      if (request.headers.origin && !allowedOrigins.has(request.headers.origin) || request.headers['sec-fetch-site'] === 'cross-site') throw new StorageError('forbidden');
      let route = pathname.slice('/api/learning/'.length);
      const readOnly = await isReadOnly();
      if (readOnly && (request.method !== 'GET' && !['login', 'logout'].includes(route)
        || /^(?:native-channel|client|connections|manage|channels)(?:\/|$)/.test(route)
        || route === 'execution-environment' || /\/(?:algorithm|dependencies|resources)(?:\/|$)/.test(route)))
        throw new StorageError('maintenance');
      if (options.requiresNamespace && request.method === 'POST'
        && !/^(?:manage|connections|native-channel)\//.test(route)
        && !['login', 'logout'].includes(route)
        && request.headers['x-xj-namespace'] !== environment.clientNamespace) throw new StorageError('forbidden');
      const componentView = request.method === 'GET' && /^releases\/[0-9a-f-]{36}\/components\/[a-z][a-z0-9-]{0,47}\/view$/.test(route);
      const artifactView = request.method === 'GET' && /^artifacts\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/revisions\/[0-9a-f-]{36}\/view$/.test(route);
      // Fixed dependency and diagnostic routes only: no arbitrary path reaches a resource backend through these.
      const componentDependency = request.method === 'GET' && /^releases\/[0-9a-f-]{36}\/components\/[a-z][a-z0-9-]{0,47}\/dependencies\/[a-z][a-z0-9-]{0,47}$/.test(route);
      // A runtime file is addressed by the relative path its manifest declared; the segments are bounded and
      // traversal-free, and the owner still resolves the path against the pinned definition.
      const componentRuntimeResource = request.method === 'GET'
        && /^releases\/[0-9a-f-]{36}\/components\/[a-z][a-z0-9-]{0,47}\/resources\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,199}\/){0,8}[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,199}$/.test(route);
      const componentReports = request.method === 'GET' && /^releases\/[0-9a-f-]{36}\/components\/[a-z][a-z0-9-]{0,47}\/preparation-reports$/.test(route);
      const componentReport = request.method === 'POST' && /^releases\/[0-9a-f-]{36}\/components\/[a-z][a-z0-9-]{0,47}\/preparation-report$/.test(route);
      if (componentView || artifactView) {
        const query = new URL(request.url!, endpoint).searchParams;
        request.headers['x-xj-space'] = z.string().regex(/^(?:personal|school|school:[0-9a-f-]{36})$/).parse(query.get('space'));
        const expected = query.get('subject');
        if (!expected || !/^[0-9a-f.-]{110}$/.test(expected)) throw new StorageError('invalid');
        request.headers['x-xj-expected-subject'] = expected;
        if (artifactView) {
          const namespace = query.get('namespace');
          if (namespace !== environment.clientNamespace) throw new StorageError('forbidden');
          request.headers['x-xj-namespace'] = namespace;
          route = route.slice(0, -4) + 'resource';
        } else route = route.slice(0, -5);
      }
      if ((route.startsWith('artifacts/') || route.startsWith('workspaces/') || route.startsWith('pdf/') || route.startsWith('materials/') || route.startsWith('drafts/') || route.startsWith('intents/')
        || route.startsWith('executions/') || route.startsWith('models/') || route.startsWith('agent/') || route.startsWith('agent-settings')
        || route === 'conversation-archives' || route.startsWith('conversation-archives/')
        || route === 'conversation-history' || route.startsWith('conversation-history/')
        || route === 'skills' || route.startsWith('skills/') || route === 'plugins' || route.startsWith('plugins/') || route.startsWith('submissions/') || route === 'course-progress'
        || route.startsWith('activity-receipts/')) && request.headers['x-xj-namespace']
        && request.headers['x-xj-namespace'] !== environment.clientNamespace) throw new StorageError('forbidden');
      const method = request.method;
      if ((route === 'conversation-archives' && method !== 'GET')
        || ((route === 'conversation-archives/set' || route === 'conversation-archives/import') && method !== 'POST')
        || (route === 'conversation-history' && method !== 'GET')
        || (route === 'conversation-history/update' && method !== 'POST')) throw new StorageError('missing');
      let result: unknown;
      const remote = request.headers['x-xj-space'];
      if (readOnly && typeof remote === 'string' && remote.startsWith('school:')) throw new StorageError('forbidden');
      if (environment.profile === 'school' && (route.startsWith('client/') || typeof remote === 'string' && remote.startsWith('school:'))) throw new StorageError('forbidden');
      const teacher = request.headers['x-xj-teacher-agent'] === '1';
      if (route === 'student-profiles') {
        if (environment.profile !== 'local' || readOnly || teacher || method !== 'GET' || !options.readStudentProfiles
          || typeof remote !== 'string' || !remote.startsWith('school:')
          || request.headers['x-xj-namespace'] !== environment.clientNamespace) throw new StorageError('forbidden');
        const bound = (await options.client?.list({ rememberCleanup: false }))?.find(item => item.key === remote);
        const identity = bound?.identity;
        if (identity?.kind !== 'school' || request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        await sendLearningList(request, response, await options.readStudentProfiles(identity));
        return true;
      }
      if (route === 'student-profile-history') {
        if (environment.profile !== 'local' || readOnly || teacher || method !== 'GET' || !options.studentProfileHistory
          || typeof remote !== 'string' || !remote.startsWith('school:')
          || request.headers['x-xj-namespace'] !== environment.clientNamespace) throw new StorageError('forbidden');
        const bound = (await options.client?.list({ rememberCleanup: false }))?.find(item => item.key === remote);
        const identity = bound?.identity;
        if (identity?.kind !== 'school' || request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const query = new URL(request.url!, endpoint).searchParams;
        const scope = query.get('scope');
        const target = scope === 'platform' ? { kind: 'platform' as const }
          : scope === 'course' ? { kind: 'course' as const, courseId: z.uuid().parse(query.get('courseId')) }
            : null;
        if (!target) throw new StorageError('invalid');
        sendLearning(response, 200, await options.studentProfileHistory(identity, target));
        return true;
      }
      if (route === 'student-profile-restore') {
        if (environment.profile !== 'local' || readOnly || teacher || method !== 'POST' || !options.restoreStudentProfile
          || typeof remote !== 'string' || !remote.startsWith('school:')
          || request.headers['x-xj-namespace'] !== environment.clientNamespace) throw new StorageError('forbidden');
        const bound = (await options.client?.list({ rememberCleanup: false }))?.find(item => item.key === remote);
        const identity = bound?.identity;
        if (identity?.kind !== 'school' || request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        sendLearning(response, 200, await options.restoreStudentProfile(identity, await readLearningBody(request, 4096)));
        return true;
      }
      if (route === 'student-profile-settings') {
        if (environment.profile !== 'local' || readOnly || teacher || remote !== 'personal' || !options.studentProfileSettings
          || request.headers['x-xj-namespace'] !== environment.clientNamespace || (method !== 'GET' && method !== 'POST')) throw new StorageError('forbidden');
        const identity = await current(request);
        if (identity.kind !== 'personal' || request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const result = await options.studentProfileSettings(identity, method === 'POST' ? await readLearningBody(request, 4096) : undefined);
        sendLearning(response, 200, result);
        return true;
      }
      if (/^materials\/[0-9a-f-]{36}\/search$/.test(route) && (method !== 'POST' || environment.profile !== 'local'
        || !options.deviceOcr || readOnly || teacher || request.headers.authorization || !request.headers['x-xj-expected-subject']
        || request.headers['x-xj-namespace'] !== environment.clientNamespace)) throw new StorageError('forbidden');
      if (route === 'workspace-index/prepare') {
        if (!options.prepareWorkspaceIndex || environment.profile !== 'local' || method !== 'POST') throw new StorageError('missing');
        if (teacher || readOnly || request.headers['x-xj-namespace'] !== environment.clientNamespace) throw new StorageError('forbidden');
        const identity = remote === 'personal' ? await current(request)
          : typeof remote === 'string' && remote.startsWith('school:') ? (await options.client?.list())?.find(item => item.key === remote)?.identity : undefined;
        if (!identity || request.headers['x-xj-expected-subject'] !== [identity.environmentId, identity.spaceId, identity.principalId].join('.'))
          throw new StorageError('forbidden');
        const input = z.strictObject({ activityId: z.uuid() }).parse(await readLearningBody(request, 4096));
        await options.prepareWorkspaceIndex(identity, input.activityId);
        sendLearning(response, 202, { accepted: true });
        return true;
      }
      if (route.startsWith('ocr/')) {
        // The install owner is the user's desktop, including when the open workspace is a school course.
        if (!loadOcrRoute || environment.profile !== 'local' || !options.deviceOcr || readOnly || teacher || request.headers.authorization
          || request.headers['x-xj-namespace'] !== environment.clientNamespace) throw new StorageError('forbidden');
        const identity = remote === 'personal' || remote === 'school' ? await current(request)
          : typeof remote === 'string' && /^school:[0-9a-f-]{36}$/.test(remote)
            ? (await options.client?.list())?.find(item => item.key === remote)?.identity : undefined;
        if (!identity) throw new StorageError('forbidden');
        const { routeOcr } = await loadOcrRoute();
        await routeOcr(options.deviceOcr, identity, route, request, response, readLearningBody, sendLearning);
        return true;
      }
      let boundTeacher: SpaceIdentity | undefined;
      if (teacher) {
        const questionResponse = method === 'POST' && /^agent-sessions\/[0-9a-f-]{36}\/waits\/[0-9a-f-]{36}\/responses$/.test(route);
        const sessionRoute = questionResponse || route === 'agent-sessions/start' || /^agent-sessions\/[0-9a-f-]{36}\/(?:materials|pdf)(?:\/|$)/.test(route) || /^agent-sessions(?:\/[0-9a-f-]{36}(?:\/(?:skills|conversation|inputs(?:\/[0-9a-f-]{36}\/control)?|requests\/[0-9a-f-]{36}|runs\/[0-9a-f-]{36}\/(?:stop|continue)))?)?$/.test(route);
        const modelRoute = /^models\/(?:teacher-selection|images(?:\/read)?|connections(?:\/[0-9a-f-]{36}\/credential)?|providers(?:\/(?:test-connection|[0-9a-f-]{36}\/delete))?|profiles|directory|checks(?:\/[0-9a-f-]{36}(?:\/(?:dispatch|cancel))?)?|results\/[0-9a-f-]{36})$/.test(route);
        const skillRoute = /^skills(?:\/(?:import|document|disable|remove|github-package))?$/.test(route);
        const channelRoute = /^channels(?:\/|$)/.test(route);
        if (!sessionRoute && !modelRoute && !skillRoute && !/^plugins(?:\/(?:preview|install|enable))?$/.test(route)
          && !channelRoute
          && !['teacher-task-design', 'teacher-library', 'teacher-component-library', 'teacher-course-query', 'course-inbox', 'course-inbox/contacts'].includes(route)
          || !['GET', 'POST'].includes(method ?? ''))
          throw new StorageError('missing');
        if (channelRoute && (environment.profile !== 'local' || readOnly || !!request.headers.authorization))
          throw new StorageError('missing');
        if (typeof remote === 'string' && remote.startsWith('school:')) {
          const expected = request.headers['x-xj-expected-subject'];
          if (typeof expected !== 'string' || request.headers['x-xj-namespace'] !== environment.clientNamespace)
            throw new StorageError('forbidden');
          if (!personalProfile || !options.client || !options.authorizeTeacher) throw new StorageError('unavailable');
          const connectionId = z.uuid().parse(remote.slice(7));
          boundTeacher = (await options.client.list()).find(item => item.key === 'school:' + connectionId)?.identity;
          if (!boundTeacher || boundTeacher.kind !== 'school' || expected !==
            [boundTeacher.environmentId, boundTeacher.spaceId, boundTeacher.principalId].join('.')) throw new StorageError('forbidden');
          if (!sessionRoute && !['teacher-task-design', 'teacher-library'].includes(route))
            await options.authorizeTeacher(boundTeacher);
        } else {
          const teacherIdentity = await current(request);
          if (teacherIdentity.kind !== 'school' || !spaces || !await spaces.hasMemberPermission(teacherIdentity, 'course.manage'))
            throw new StorageError('forbidden');
        }
      }
      if (route.startsWith('models/on-device/')) {
        if (environment.profile !== 'local') throw new StorageError('missing');
        if (readOnly || remote !== 'personal' || request.headers['x-xj-namespace'] !== environment.clientNamespace) throw new StorageError('forbidden');
        const identity = await current(request);
        if (request.headers['x-xj-expected-subject'] !== [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const operation = route.slice('models/on-device/'.length);
        if (method === 'GET' && operation === 'probe' && options.probeOnDeviceModel) result = await options.probeOnDeviceModel();
        else if (method === 'POST' && operation === 'folders' && options.onDeviceInstall)
          result = await options.onDeviceInstall.browse(identity, await readLearningBody(request, 8192));
        else if (operation === 'install' && options.onDeviceInstall && method === 'GET') result = await options.onDeviceInstall.snapshot(identity);
        else if (operation === 'install' && options.onDeviceInstall && method === 'POST')
          result = await options.onDeviceInstall.command(identity, await readLearningBody(request, 8192));
        else if (method === 'GET' && operation === 'status' && (options.onDeviceInference || options.onDeviceInstall))
          result = await (options.onDeviceInference ?? options.onDeviceInstall!.inference(identity)).status();
        else if (method === 'POST' && (operation === 'decide' || operation === 'embed') && (options.onDeviceInference || options.onDeviceInstall))
          result = await (options.onDeviceInference ?? options.onDeviceInstall!.inference(identity))[operation](await readLearningBody(request, 65536));
        else throw new StorageError('missing');
        sendLearning(response, 200, result);
        return true;
      }
      if (/^plugins(?:\/(?:preview|install|enable))?$/.test(route)) {
        const plugins = options.plugins;
        if (!plugins) throw new StorageError('unavailable');
        const identity = boundTeacher ?? (typeof remote === 'string' && remote.startsWith('school:')
          ? (await options.client?.list())?.find(item => item.key === remote)?.identity : await current(request));
        if (!identity || request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        if (route === 'plugins' && method === 'GET') result = await plugins.list(identity);
        else if (method === 'POST' && !readOnly && route === 'plugins/preview')
          result = plugins.preview(pluginPackageSchema.parse(await readLearningBody(request, 3 * 1024 * 1024)));
        else if (method === 'POST' && !readOnly && route === 'plugins/install') {
          const body = pluginPackageSchema.extend({ digest: z.string().regex(/^[0-9a-f]{64}$/) })
            .parse(await readLearningBody(request, 3 * 1024 * 1024));
          result = await plugins.install(identity, { files: body.files }, body.digest);
        } else if (method === 'POST' && !readOnly && route === 'plugins/enable') {
          const { enabled, ...ref } = pluginReferenceSchema.extend({ enabled: z.boolean() }).parse(await readLearningBody(request));
          result = await plugins.enable(identity, ref, enabled);
        } else throw new StorageError('forbidden');
        sendLearning(response, 200, result);
        return true;
      }
      // The personal skill library lives on this device, including in a connected school's space;
      // the school protocol has no skill routes, so forwarding one can only end in `incompatible`.
      if (route === 'skills' || route.startsWith('skills/')) {
        const identity = boundTeacher ?? (typeof remote === 'string' && remote.startsWith('school:')
          ? (await options.client?.list())?.find(item => item.key === remote)?.identity : await current(request));
        if (!identity) throw new StorageError('forbidden');
        if (request.headers['x-xj-expected-subject'] && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const skills = await options.skills?.(identity);
        if (!skills) throw new StorageError('unavailable');
        if (route === 'skills' && method === 'GET') result = await skills.list(identity);
        else if (route === 'skills/github-package' && method === 'POST') {
          const { url, latest } = z.object({ url: z.string().trim().min(1).max(2000), latest: z.boolean().default(false) }).strict().parse(await readLearningBody(request));
          result = await fetchGithubSkill(url, { latest });
        }
        else if (route === 'skills/import' && method === 'POST') result = await skills.import(identity, teachingSkillImportSchema.parse(await readLearningBody(request, teachingSkillTransportBytes)));
        else if (route === 'skills/select' && method === 'POST') {
          const input = teachingSkillSelectSchema.parse(await readLearningBody(request));
          if (input.range.kind === 'session') throw new StorageError('invalid');
          result = await skills.select(identity, { ...input, range: input.range });
        }
        else if (route === 'skills/disable' && method === 'POST') result = await skills.disable(identity, teachingSkillDisableSchema.parse(await readLearningBody(request)));
        else if (route === 'skills/document' && method === 'POST') result = await skills.document(identity, teachingSkillReferenceSchema.parse(await readLearningBody(request)));
        else if (route === 'skills/remove' && method === 'POST') result = await skills.remove(identity, teachingSkillRemoveSchema.parse(await readLearningBody(request)));
        else throw new StorageError('missing');
        sendLearning(response, 200, result);
        return true;
      }
      if (route === 'teacher-task-design' && method === 'POST' && teacher) {
        if (!options.teacherDesign || readOnly) throw new StorageError('unavailable');
        const input = z.object({ courseId: z.uuid(), command: z.unknown() }).strict().parse(await readLearningBody(request, 12 * 1024 * 1024));
        const identity = boundTeacher ?? await current(request);
        if (request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        await options.authorizeTeacherCourse?.(identity, input.courseId);
        sendLearning(response, 200, await options.teacherDesign(identity, input.courseId, input.command));
        return true;
      }
      if (route === 'teacher-library' && method === 'POST' && teacher) {
        if (!options.teacherLibrary || readOnly) throw new StorageError('unavailable');
        const input = z.object({ courseId: z.uuid(), command: z.unknown() }).strict().parse(await readLearningBody(request, 2 * 1024 * 1024));
        const identity = boundTeacher ?? await current(request);
        if (request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        await options.authorizeTeacherCourse?.(identity, input.courseId);
        sendLearning(response, 200, await options.teacherLibrary(identity, input.courseId, input.command));
        return true;
      }
      if (route === 'teacher-component-library' && method === 'POST' && teacher) {
        if (!options.teacherComponentLibrary || readOnly) throw new StorageError('unavailable');
        const command = await readLearningBody(request, 24 * 1024 * 1024);
        const identity = boundTeacher ?? await current(request);
        if (request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        if (!boundTeacher) await options.authorizeTeacher?.(identity);
        sendLearning(response, 200, await options.teacherComponentLibrary(identity, command));
        return true;
      }
      if ((route === 'course-inbox' || route === 'course-inbox/contacts') && teacher) {
        if (!options.courseInbox) throw new StorageError('unavailable');
        if (readOnly) throw new StorageError('unavailable');
        const identity = boundTeacher ?? await current(request);
        const expected = request.headers['x-xj-expected-subject'];
        if (expected !== undefined && expected !== [identity.environmentId, identity.spaceId, identity.principalId].join('.'))
          throw new StorageError('forbidden');
        if (boundTeacher && typeof remote === 'string' && remote.startsWith('school:') && options.client) {
          const payload = method === 'POST' ? await readLearningBody(request) : undefined;
          sendLearning(response, 200, await options.client.forward(remote.slice(7), route, payload, expected, '?role=teacher'));
          return true;
        }
        if (route === 'course-inbox/contacts') {
          if (method !== 'GET') throw new StorageError('missing');
          sendLearning(response, 200, { contacts: await options.courseInbox.contacts(identity, 'teacher') });
          return true;
        }
        if (method === 'GET') sendLearning(response, 200, await options.courseInbox.read(identity, 'teacher'));
        else {
          const command = inboxCommandSchema.parse(await readLearningBody(request));
          sendLearning(response, 200, command.action === 'readNotices'
            ? await options.courseInbox.markNoticesRead(identity, 'teacher', command.noticeIds)
            : command.action === 'openThread'
              ? await options.courseInbox.openThread(identity, 'teacher', command.threadId)
              : await options.courseInbox.send(identity, 'teacher', command));
        }
        return true;
      }
      if (route === 'teacher-course-query' && method === 'POST' && teacher) {
        if (!options.teacherCourseQuery) throw new StorageError('unavailable');
        const input = teacherTaskPageRequestSchema.extend({ courseId: z.uuid() }).parse(await readLearningBody(request));
        const identity = boundTeacher ?? await current(request);
        if (request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const rows = await options.teacherCourseQuery(identity, input.courseId, input.query, input.offset, input.limit + 1);
        sendLearning(response, 200, teacherTaskPageFromRows(rows, input.offset, input.limit));
        return true;
      }
      if ((route === 'course-pdf-reading' || route === 'workspace-message-location') && method === 'POST') {
        const identity = typeof remote === 'string' && remote.startsWith('school:')
          ? (await options.client?.list())?.find(item => item.key === remote)?.identity : await current(request);
        if (!identity || request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const body = await readLearningBody(request);
        if (route === 'workspace-message-location') {
          if (!options.locateWorkspaceMessage || typeof remote !== 'string' || remote !== 'personal' && !remote.startsWith('school:'))
            throw new StorageError('forbidden');
          sendLearning(response, 200, await options.locateWorkspaceMessage(identity, remote === 'personal' ? 'local-personal' : remote, body));
        } else {
          if (!options.readCoursePdfCitation) throw new StorageError('unavailable');
          sendLearning(response, 200, await options.readCoursePdfCitation(identity, body));
        }
        return true;
      }
      if (/^agent-inspections(?:\/|$)/.test(route)) {
        if (method !== 'GET') throw new StorageError('missing');
        if (!options.agentInspection) throw new StorageError('unavailable');
        const identity = await current(request);
        const expected = request.headers['x-xj-expected-subject'];
        if (expected !== undefined && expected !== [identity.environmentId, identity.spaceId, identity.principalId].join('.'))
          throw new StorageError('forbidden');
        result = await routeAgentInspection({ inspect: options.agentInspection }, identity, route, method,
          new URL(request.url!, endpoint).search, request.headers['x-xj-agent-contract']);
        sendLearning(response, 200, result);
        return true;
      }
      if (/^agent-sessions(?:\/|$)/.test(route) || route === 'agent-sources') {
        if (request.headers['x-xj-agent-contract'] !== '3') throw new StorageError('incompatible');
        let identity: SpaceIdentity;
        if (boundTeacher) identity = boundTeacher;
        else if (typeof remote === 'string' && remote.startsWith('school:')) {
          const connectionId = z.uuid().parse(remote.slice(7));
          const connected = (await options.client?.list())?.find(item => item.key === 'school:' + connectionId);
          if (!connected) throw new StorageError('forbidden');
          identity = connected.identity;
        } else identity = await current(request);
        const expected = request.headers['x-xj-expected-subject'];
        if (expected !== undefined && expected !== [identity.environmentId, identity.spaceId, identity.principalId].join('.'))
          throw new StorageError('forbidden');
        if (route === 'agent-sources') {
          if (method !== 'GET') throw new StorageError('missing');
          if (!options.agentSources) throw new StorageError('unavailable');
          sendLearning(response, 200, agentSourceDescriptionSchema.parse(await options.agentSources(identity)));
          return true;
        }
        if (!options.agentSessions) throw new StorageError('unavailable');
        if (teacher && method === 'POST' && route.endsWith('/inputs')) response.setHeader(teacherReviewFeedbackHeader, '1');
        const host = await options.agentSessions(identity, !!boundTeacher);
        const body = method === 'POST' ? await readLearningBody(request, /\/(?:pdf|materials)(?:\/|$)/.test(route) ? UNBOUNDED_UPLOAD_BODY : 16_000_000) : undefined;
        const authorizeInput = async (input: AgentInput) => {
          if (identity.kind !== 'personal' || !spaces || !options.authorizeExperimentInput || !session(request)
            || !Array.isArray(input.context.experimentReferences)) return;
          const school = await spaces.schoolSession(session(request)).catch(error => {
            if (error instanceof StorageError && error.code === 'forbidden') return null;
            throw error;
          });
          if (school) await options.authorizeExperimentInput(identity, school.member, school.loginId, input);
        };
        const url = new URL(request.url!, endpoint);
        const pageHistory = method === 'GET' && route.endsWith('/conversation') && url.searchParams.has('history')
          && environment.profile === 'local' && !readOnly && !teacher && remote === 'personal' && identity.kind === 'personal'
          && !(await options.client?.list())?.length;
        result = await routeAgentSessions(host, identity, route, method ?? 'GET', body,
          url.search, '3', teacher, authorizeInput, pageHistory ? personalHistory : undefined);
        if (method === 'GET' && (route === 'agent-sessions' || route.endsWith('/conversation')))
          await sendLearningList(request, response, result);
        else sendLearning(response, 200, result);
        return true;
      }
      if (/^scheduled-tasks(?:\/|$)/.test(route)) {
        if (!['GET', 'POST'].includes(method ?? '') || environment.profile !== 'local' || readOnly || teacher
          || request.headers.authorization) throw new StorageError('missing');
        if (remote !== 'personal') throw new StorageError('forbidden');
        const identity = await current(request);
        if (identity.kind !== 'personal' || request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const body = method === 'POST' ? await readLearningBody(request, 65536) : {};
        if (route === 'scheduled-tasks') {
          if (!options.tasks) throw new StorageError('missing');
          if (method === 'GET') sendLearning(response, 200, await options.tasks.home(identity));
          else sendLearning(response, 200, await options.tasks.create(identity, scheduledTaskCreateSchema.parse(body)));
        } else if (/^scheduled-tasks\/[0-9a-f-]{36}$/.test(route)) {
          if (method !== 'GET' || !options.tasks) throw new StorageError('missing');
          sendLearning(response, 200, await options.tasks.read(identity, route.slice('scheduled-tasks/'.length)));
        } else if (/^scheduled-tasks\/[0-9a-f-]{36}\/(?:update|pause|resume|remove|run)$/.test(route)) {
          if (method !== 'POST' || !options.tasks) throw new StorageError('missing');
          const taskId = route.slice('scheduled-tasks/'.length, -route.split('/').at(-1)!.length - 1);
          const action = route.split('/').at(-1);
          if (action === 'update') {
            const input = scheduledTaskUpdateSchema.parse({ ...body, taskId });
            sendLearning(response, 200, await options.tasks.update(identity, taskId, input.draft));
          } else if (action === 'pause' || action === 'resume') {
            sendLearning(response, 200, await options.tasks.setPaused(identity, taskId, action === 'pause'));
          } else if (action === 'remove') {
            await options.tasks.remove(identity, taskId);
            sendLearning(response, 200, { removed: taskId });
          } else {
            sendLearning(response, 200, await options.tasks.runNow(identity, taskId));
          }
        } else throw new StorageError('missing');
        return true;
      }
      if (/^channels(?:\/|$)/.test(route)) {
        if (!['GET', 'POST'].includes(method ?? '') || environment.profile !== 'local' || readOnly
          || request.headers.authorization) throw new StorageError('missing');
        let identity: SpaceIdentity;
        if (teacher) {
          if (!boundTeacher) throw new StorageError('forbidden');
          identity = boundTeacher;
        } else {
          if (remote !== 'personal') throw new StorageError('forbidden');
          identity = await current(request);
          if (identity.kind !== 'personal' || request.headers['x-xj-expected-subject'] !==
            [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        }
        const body = method === 'POST' ? await readLearningBody(request, 65536) : {};
        if (route === 'channels') {
          if (method !== 'GET' || !options.channels) throw new StorageError('missing');
          sendLearning(response, 200, await options.channels.home(identity));
        } else if (route === 'channels/login' || route === 'channels/rebind') {
          if (method !== 'POST' || !options.channels) throw new StorageError('missing');
          const input = assistantChannelBindSchema.parse(body);
          sendLearning(response, 200, await options.channels.startLogin(identity, { kind: input.kind, rebind: input.rebind }));
        } else if (/^channels\/login\/[0-9a-f-]{36}$/.test(route)) {
          if (method !== 'GET' || !options.channels) throw new StorageError('missing');
          sendLearning(response, 200, await options.channels.login(identity, route.slice('channels/login/'.length)));
        } else if (/^channels\/login\/[0-9a-f-]{36}\/cancel$/.test(route)) {
          if (method !== 'POST' || !options.channels) throw new StorageError('missing');
          await options.channels.cancelLogin(identity, route.slice('channels/login/'.length, -'/cancel'.length));
          sendLearning(response, 200, { cancelled: true });
        } else if (route === 'channels/unbind') {
          if (method !== 'POST' || !options.channels) throw new StorageError('missing');
          const input = z.strictObject({ requestId: z.uuid(), kind: assistantChannelKindSchema }).parse(body);
          sendLearning(response, 200, await options.channels.unbind(identity, input.kind));
        } else throw new StorageError('missing');
        return true;
      }
      if (environment.profile === 'school' && learning && (/^(?:drafts|intents|materials|pdf|artifacts|executions|agent|agent-settings|conversation-archives|conversation-history)(?:\/|$)/.test(route)
        || route === 'activity-status' || route === 'course-progress' || route === 'activities' && method === 'POST')) {
        await learning.studyCopies.assertWritable(await current(request));
      }
      if (route === 'files/course-material' && method === 'POST') {
        if (!options.saveCourseOriginal || readOnly || request.headers.authorization) throw new StorageError('missing');
        if (request.headers['x-xj-namespace'] !== environment.clientNamespace) throw new StorageError('forbidden');
        const { releaseId, materialId } = z.strictObject({ releaseId: z.uuid(), materialId: z.uuid() }).parse(await readLearningBody(request));
        const expected = request.headers['x-xj-expected-subject'];
        if (typeof expected !== 'string') throw new StorageError('forbidden');
        let identity: SpaceIdentity;
        let content: unknown;
        if (typeof remote === 'string' && remote.startsWith('school:') && options.client) {
          const binding = (await options.client.list()).find(item => item.key === remote);
          if (!binding) throw new StorageError('forbidden');
          identity = binding.identity;
          if (expected !== [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
          content = await options.client.forward(remote.slice(7), `releases/${releaseId}/materials/${materialId}`, undefined, expected);
        } else {
          identity = await current(request);
          content = await options.courses?.readMaterial(identity, releaseId, materialId);
        }
        if (expected !== [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        await options.saveCourseOriginal(identity, releaseId, materialId, content);
        result = { saved: true };
      } else if (!boundTeacher && typeof remote === 'string' && remote.startsWith('school:') && options.client) {
        const expected = request.headers['x-xj-expected-subject'];
        if (expected !== undefined && typeof expected !== 'string') throw new StorageError('forbidden');
        result = await options.client.forward(remote.slice(7), route, method === 'POST' ? await readLearningBody(request,
          /^agent\/[0-9a-f-]{36}\/skills\/import$/.test(route) ? teachingSkillTransportBytes
            : route.startsWith('submissions/') ? 32*1024*1024
            : route.startsWith('artifacts/') ? 2000000 : route.startsWith('pdf/') || route.startsWith('materials/') ? UNBOUNDED_UPLOAD_BODY : route === 'models/images' ? 360000 : /^executions\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/result$/.test(route) ? 32*1024*1024
            : route.startsWith('intents/') || route.startsWith('executions/') ? 16000000
            : route.startsWith('workspaces/') || route.startsWith('drafts/')
              || /^agent\/[0-9a-f-]{36}\/skills\//.test(route) ? 8000000 : 65536) : undefined, expected, new URL(request.url!, endpoint).search);
        if (route === 'connections/revoke') await syncChannels();
      } else if (route === 'client/start' && method === 'POST' && options.client) {
        result = await options.client.start(z.object({ requestId: z.uuid(), schoolEndpoint: z.url() }).strict().parse(await readLearningBody(request)));
      } else if (route === 'client/connect' && method === 'POST' && options.client?.connect) {
        result = await options.client.connect(z.object({ requestId: z.uuid(), schoolEndpoint: z.url(),
          loginName: z.string().min(1).max(128), password: z.string().min(1).max(1024) }).strict().parse(await readLearningBody(request)));
      } else if (route === 'client/complete' && method === 'POST' && options.client) {
        result = await options.client.complete(z.object({ requestId: z.uuid() }).strict().parse(await readLearningBody(request)).requestId);
      } else if (route === 'manage/local-binding' && method === 'POST' && options.client?.configureLocal) {
        if (request.headers.authorization !== `Bearer ${options.administratorToken}`) throw new StorageError('forbidden');
        result = await options.client.configureLocal(await readLearningBody(request));
      } else if (route === 'manage/model-binding' && method === 'POST' && options.client?.configureModel) {
        if (request.headers.authorization !== `Bearer ${options.administratorToken}`) throw new StorageError('forbidden');
        result = await options.client.configureModel(await readLearningBody(request));
      } else if (route === 'manage/client-agent-binding' && method === 'POST' && options.client?.configureAgent) {
        if (request.headers.authorization !== `Bearer ${options.administratorToken}`) throw new StorageError('forbidden');
        result = await options.client.configureAgent(await readLearningBody(request));
      } else if (route === 'native-channel/cleanup' && method === 'POST') {
        if (!options.nativeChannel) throw new StorageError('forbidden');
        result = await options.nativeChannel.cleanup(await readLearningBody(request, 16000000));
      } else if (/^native-channel\/(register|claim|report|heartbeat)$/.test(route) && method === 'POST') {
        if (!options.nativeChannel || !request.headers.authorization?.startsWith('Bearer ')) throw new StorageError('forbidden');
        const token = request.headers.authorization.slice(7);
        const body = await readLearningBody(request, 16000000);
        result = route.endsWith('/register') ? await options.nativeChannel.register(token, body)
          : route.endsWith('/claim') ? await options.nativeChannel.claim(token, body)
          : route.endsWith('/heartbeat') ? await options.nativeChannel.heartbeat(token, body)
          : await options.nativeChannel.report(token, body);
      } else if (route === 'native-channel/nodes' && method === 'GET') {
        if (!options.nativeChannel) throw new StorageError('unavailable');
        result = await options.nativeChannel.nodes(await current(request));
      } else if (route === 'execution-environment' && method === 'GET') {
        const identity = await current(request);
        if (!options.executionEnvironment) throw new StorageError('unavailable');
        result = await options.executionEnvironment(identity);
      } else if (route === 'context' && method === 'GET') {
        const identities: { key: string; identity: SpaceIdentity }[] = [];
        if (personalProfile) {
          if (!spaces || !options.target) throw new StorageError('unavailable');
          const personal = readOnly ? await spaces.readPersonal() : await spaces.personal();
          if (!readOnly) await spaces.bindMember(personal, options.target);
          identities.push({ key: 'personal', identity: personal });
        }
        if (session(request) && spaces) {
          try { identities.push({ key: 'school', identity: readOnly ? await current(request) : await spaces.authenticate(session(request), 'session') }); }
          catch (error) { if (!(error instanceof StorageError) || error.code !== 'forbidden') throw error; }
        }
        const schoolSession = identities.find(item => item.key === 'school');
        const account = !readOnly && options.client?.account ? await options.client.account()
          : schoolSession && spaces ? { key: 'school', ...await spaces.account(schoolSession.identity) } : null;
        result = { profile: environment.profile, clientNamespace: environment.clientNamespace, readOnly, account,
          ...(options.prepareWorkspaceIndex && !readOnly ? { workspaceMaterialIndex: true } : {}),
          ...(environment.profile === 'local' && options.deviceOcr && !readOnly ? { deviceOcr: true } : {}),
          identities: [...identities, ...(!readOnly ? await options.client?.list() ?? [] : [])] };
      } else if (!spaces || !options.target) throw new StorageError('forbidden');
      else if (route === 'access' && method === 'GET') {
        const identity = await current(request);
        result = { identity, target: await spaces.resolveBinding(identity) };
      } else if (route === 'member-permissions' && method === 'GET') {
        const identity = await current(request);
        result = { canManageCourses: identity.kind === 'school' && await spaces.hasMemberPermission(identity, 'course.manage') };
      } else if (route === 'account' && method === 'GET') {
        result = await spaces.account(await current(request));
      } else if (route === 'connections/profile' && method === 'GET' && environment.profile === 'school' && !readOnly) {
        const authorization = request.headers.authorization;
        if (!authorization?.startsWith('Bearer ')) throw new StorageError('forbidden');
        const connection = await spaces.readConnection(authorization.slice(7));
        result = await connectionProfile(connection.identity, connection.connectionId);
      } else if (route === 'login' && method === 'POST') {
        const input = z.object({ loginName: z.string(), password: z.string() }).strict().parse(await readLearningBody(request));
        let login;
        if (readOnly) {
          const identity = await spaces.verifyPassword(input.loginName, input.password);
          for (const [token, saved] of recoverySessions) if (saved.expiresAt <= Date.now()) recoverySessions.delete(token);
          if (recoverySessions.size >= 1000) throw new StorageError('unavailable');
          login = { token: randomBytes(32).toString('base64url'), identity };
          recoverySessions.set(login.token, { identity, expiresAt: Date.now() + 8 * 3600000 });
        } else login = await spaces.login(input.loginName, input.password);
        response.setHeader('set-cookie', `${cookieName}=${login.token}${cookieFlags}; Max-Age=28800`);
        options.deviceOcr?.index?.reset();
        result = { identity: login.identity };
      } else if (route === 'logout' && method === 'POST') {
        await readLearningBody(request);
        if (readOnly) recoverySessions.delete(session(request));
        else await spaces.logout(session(request), personalProfile ? 'local-school-account' : 'browser');
        response.setHeader('set-cookie', `${cookieName}=${cookieFlags}; Max-Age=0`);
        options.deviceOcr?.index?.reset();
        if (environment.profile === 'local') await syncChannels();
        result = { loggedOut: true };
      } else if (route.startsWith('manage/') && method === 'POST') {
        const admin = request.headers.authorization === `Bearer ${options.administratorToken}`;
        let actor: SpaceIdentity | undefined;
        if (!admin) {
          const allowed = ['manage/course-execution-compile', 'manage/course-deployment-prepare', 'manage/course-deployment-read',
            'manage/course-import', 'manage/course-result', 'manage/course-access', 'manage/course-catalog', 'manage/teacher-course-read', 'manage/teacher-course-query', 'manage/teacher-task-design',
            'manage/component-import', 'manage/component-status', 'manage/component-read'];
          if (!spaces || !allowed.includes(route)) throw new StorageError('forbidden');
          actor = await current(request);
          if (actor.kind !== 'school' || !await spaces.hasMemberPermission(actor, 'course.manage')) throw new StorageError('forbidden');
        }
        if (['manage/course-execution-compile', 'manage/course-deployment-prepare', 'manage/course-deployment-read'].includes(route)) {
          if (!options.courseExecutionDesign) throw new StorageError('unavailable');
          let body = await readLearningBody(request, 8000000);
          if (actor) {
            const input = z.object({ identity: spaceIdentitySchema.optional(), input: z.unknown().optional(), requestId: z.uuid().optional() }).strict().parse(body);
            if (input.identity && (input.identity.environmentId !== actor.environmentId || input.identity.spaceId !== actor.spaceId
              || input.identity.principalId !== actor.principalId || input.identity.kind !== actor.kind || input.identity.name !== actor.name)) throw new StorageError('forbidden');
            body = { ...input, identity: actor };
          }
          result = await options.courseExecutionDesign(route.endsWith('-compile') ? 'compile' : route.endsWith('-prepare') ? 'prepare' : 'read', body);
        } else if (route === 'manage/model-device-binding') {
          if (!options.bindModelDevice) throw new StorageError('unavailable');
          result = await options.bindModelDevice(await readLearningBody(request));
        } else if (route === 'manage/model-binding') {
          if (!options.client?.configureModel) throw new StorageError('unavailable');
          result = await options.client.configureModel(await readLearningBody(request));
        } else if (route === 'manage/agent-binding') {
          if (!options.bindAgent) throw new StorageError('unavailable');
          result = await options.bindAgent(await readLearningBody(request));
        } else if (route === 'manage/component-import') {
          if (!options.courses) throw new StorageError('forbidden');
          // A format 3 definition pins its whole runtime file set: 16 MiB of raw resources is about 21.3 MiB
          // once base64-encoded, plus the manifest. The bound follows that contract rather than a script's size.
          result = await options.courses.components.register(await readLearningBody(request, 32 * 1024 * 1024));
        } else if (route === 'manage/component-status') {
          if (!options.courses) throw new StorageError('forbidden');
          result = await options.courses.components.setStatus(await readLearningBody(request));
        } else if (route === 'manage/component-read') {
          if (!options.courses) throw new StorageError('forbidden');
          const input = z.object({ componentId: z.uuid(), version: z.number().int().positive() }).strict().parse(await readLearningBody(request));
          result = await options.courses.components.read(input.componentId, input.version);
        } else if (route === 'manage/model-default') {
          if (!options.models) throw new StorageError('unavailable');
          result = await options.models.school.save(await spaces.schoolSpace(), await readLearningBody(request));
        } else if (route === 'manage/course-import') {
          if (!options.courses) throw new StorageError('forbidden');
          result = await options.courses.registerRelease(await readLearningBody(request, 64 * 1024 * 1024));
        } else if (route === 'manage/course-result') {
          if (!options.courses) throw new StorageError('forbidden');
          const input = z.object({ requestId: z.uuid() }).strict().parse(await readLearningBody(request));
          result = await options.courses.registrationResult(input.requestId);
        } else if (route === 'manage/course-access') {
          if (!options.courses) throw new StorageError('forbidden');
          result = await options.courses.setAccess(await readLearningBody(request) as never);
        } else if (route === 'manage/course-teaching-roster') {
          if (!admin || !options.courses) throw new StorageError('forbidden');
          result = await options.courses.teacherPublications.setRoster(await readLearningBody(request));
        } else if (route === 'manage/teacher-course-query') {
          if (!options.teacherCourseQuery || !actor) throw new StorageError('forbidden');
          const input = z.strictObject({ courseId: z.uuid(), query: z.string().trim().min(1).max(200).optional(),
            offset: z.number().int().nonnegative(), limit: z.number().int().min(1).max(21) }).parse(await readLearningBody(request));
          result = await options.teacherCourseQuery(actor, input.courseId, input.query, input.offset, input.limit);
        } else if (route === 'manage/teacher-task-design') {
          if (!options.teacherDesign || !actor) throw new StorageError('forbidden');
          const input = z.object({ courseId: z.uuid(), command: z.unknown() }).strict().parse(await readLearningBody(request, 12 * 1024 * 1024));
          result = await options.teacherDesign(actor, input.courseId, input.command);
        } else if (route === 'manage/teacher-course-read') {
          if (!options.courses || !options.authorizeTeacherCourse || !actor) throw new StorageError('forbidden');
          const input = z.object({ courseId: z.uuid(), releaseId: z.uuid(), materialId: z.uuid().optional(),
            offset: z.number().int().nonnegative().optional() }).strict()
            .refine(value => value.offset === undefined || value.materialId !== undefined)
            .parse(await readLearningBody(request));
          await options.authorizeTeacherCourse(actor, input.courseId);
          const published = options.courses.teacherPublished(actor, input.courseId, async () => {});
          result = input.materialId
            ? input.offset === undefined
              ? await published.material(input.releaseId, input.materialId)
              : await options.courses.readTeacherMaterialPart(actor, input.courseId, input.releaseId, input.materialId, input.offset)
            : await published.release(input.releaseId);
        } else if (route === 'manage/course-catalog') {
          if (!options.courses || !actor) throw new StorageError('forbidden');
          z.strictObject({ scope: z.literal('teacher-agent').optional() }).parse(await readLearningBody(request));
          result = options.teacherCatalog
            ? await options.teacherCatalog(actor)
            : await options.courses.listCourses(actor, true);
        } else {
          const body = await readLearningBody(request);
          if (route === 'manage/members') {
            const input = z.object({ requestId: z.uuid(), loginName: z.string(), password: z.string(),
              target: z.object({ environmentId: z.uuid(), serviceId: z.uuid(), version: z.literal(1) }).strict().optional() }).strict().parse(body);
            const identity = await spaces.createMember(input);
            await spaces.bindMember(identity, input.target ?? options.target);
            result = identity;
          } else if (route === 'manage/membership') {
            const input = z.object({ requestId: z.uuid(), principalId: z.uuid(), active: z.boolean() }).strict().parse(body);
            await spaces.setMembership(input); result = { updated: true };
          } else if (route === 'manage/member-permissions') {
            result = await spaces.setMemberPermission(body);
          } else if (route === 'manage/connection') {
            const input = z.object({ connectionId: z.uuid() }).strict().parse(body);
            await spaces.adminRevokeConnection(input.connectionId); result = { revoked: true };
          } else if (route === 'manage/native-reclaim') {
            if (!options.learning) throw new StorageError('forbidden');
            const input = z.object({ sessionRef: z.uuid() }).strict().parse(body);
            result = await options.learning.executions.reclaim(input.sessionRef);
          } else throw new StorageError('missing');
        }
      } else if (route === 'connections/status' && method === 'GET') {
        const requestId = z.uuid().parse(new URL(request.url!, endpoint).searchParams.get('requestId'));
        result = await spaces.connectionStatus(requestId);
      } else if (route === 'connections/start' && method === 'POST') {
        const input = z.object({ requestId: z.uuid(), clientId: z.uuid(), challenge: z.string() }).strict().parse(await readLearningBody(request));
        result = await spaces.beginConnection(input);
      } else if (route === 'connections/approve' && method === 'POST') {
        const input = z.object({ requestId: z.uuid() }).strict().parse(await readLearningBody(request));
        await spaces.approveConnection(session(request), input.requestId); result = { approved: true };
      } else if (route === 'connections/exchange' && method === 'POST') {
        const input = z.object({ requestId: z.uuid(), verifier: z.string() }).strict().parse(await readLearningBody(request));
        const grant = await spaces.exchangeConnection(input.requestId, input.verifier);
        const profile = await connectionProfile(grant.identity, grant.connectionId), target = profile.target;
        const localTarget = options.target && target.environmentId === options.target.environmentId
          && target.serviceId === options.target.serviceId && target.version === options.target.version;
        result = { ...grant, target, account: profile.account, profile,
          ...(profile.localStudy ? { localStudy: { version: 1 } } : {}),
          ...(profile.localStudy && options.deviceSetup && localTarget ? { deviceSetup: { version: 2 } } : {}) };
      } else if (route === 'connections/device-setup' && method === 'POST' && environment.profile === 'school' && options.deviceSetup) {
        const authorization = request.headers.authorization;
        if (!authorization?.startsWith('Bearer ')) throw new StorageError('forbidden');
        const body = parseSchoolDeviceSetupInput(await readLearningBody(request));
        const { connectionId } = body;
        const identity = await spaces.authenticateConnection(authorization.slice(7), connectionId);
        result = await options.deviceSetup(identity, body);
      } else if (route === 'connections/revoke' && method === 'POST') {
        const input = z.object({ connectionId: z.uuid() }).strict().parse(await readLearningBody(request));
        await spaces.revokeConnection(await current(request), input.connectionId); result = { revoked: true };
        await syncChannels();
      } else if (route === 'courses' && method === 'GET') {
        if (!options.courses) throw new StorageError('forbidden');
        const identity = await current(request);
        const catalog = courseCatalogSchema.parse(await options.courses.listCourses(identity));
        const submitted = learning ? await learning.schoolDeliveries.submittedReleases(identity) : [];
        const received = new Set(submitted.map(item =>
          [item.courseId, item.taskId, item.releaseId, item.contentDigest].join(':')));
        result = {
          courses: catalog.courses.map(course => ({
            ...course,
            tasks: course.tasks.map(task => ({
              ...task,
              releases: task.releases.map(release => ({
                ...release,
                submitted: received.has([course.courseId, task.taskId, release.releaseId, release.contentDigest].join(':')),
              })),
            })),
          })),
        };
      } else if ((route === 'course-inbox' || route === 'course-inbox/contacts') && (method === 'GET' || method === 'POST')) {
        if (!options.courseInbox || !options.courses || environment.profile !== 'school') throw new StorageError('forbidden');
        const identity = await current(request);
        const expected = request.headers['x-xj-expected-subject'];
        if (expected !== undefined && expected !== [identity.environmentId, identity.spaceId, identity.principalId].join('.'))
          throw new StorageError('forbidden');
        // A school teacher relays to the school: roster, publications and submissions live in the school space.
        const role = new URL(request.url!, endpoint).searchParams.get('role') === 'teacher' ? 'teacher' : 'student';
        if (role === 'teacher' && (!spaces || !await spaces.hasMemberPermission(identity, 'course.manage')))
          throw new StorageError('forbidden');
        if (route === 'course-inbox/contacts') {
          if (method !== 'GET') throw new StorageError('missing');
          result = { contacts: await options.courseInbox.contacts(identity, role) };
        } else if (method === 'GET') result = await options.courseInbox.read(identity, role);
        else {
          const command = inboxCommandSchema.parse(await readLearningBody(request));
          result = command.action === 'readNotices'
            ? await options.courseInbox.markNoticesRead(identity, role, command.noticeIds)
            : command.action === 'openThread'
              ? await options.courseInbox.openThread(identity, role, command.threadId)
              : await options.courseInbox.send(identity, role, command);
        }
      } else if (route.startsWith('releases/') && (method === 'GET' || componentReport)) {
        if (!options.courses) throw new StorageError('forbidden');
        const identity = await current(request);
        const expectedSubject = request.headers['x-xj-expected-subject'];
        if ((componentView || expectedSubject !== undefined)
          && expectedSubject !== [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const parts = route.slice('releases/'.length).split('/');
        if (parts.length === 1) result = await options.courses.readRelease(await current(request), parts[0]!);
        else if (parts.length === 3 && parts[1] === 'components') {
          result = await options.courses.readComponent(await current(request), parts[0]!, parts[2]!);
        }
        else if (parts.length === 4 && parts[1] === 'components' && parts[3] === 'algorithm') {
          result = await options.courses.readComponentAlgorithm(await current(request), parts[0]!, parts[2]!);
        }
        else if (parts.length === 3 && parts[1] === 'materials') {
          result = await options.courses.readMaterial(await current(request), parts[0]!, parts[2]!);
        } else if (parts.length === 5 && parts[1] === 'materials' && parts[3] === 'parts' && /^[0-9]+$/.test(parts[4]!)) {
          result = await options.courses.readMaterialPart(identity, parts[0]!, parts[2]!, Number(parts[4]));
        } else if (componentDependency && parts.length === 5 && parts[1] === 'components' && parts[3] === 'dependencies') {
          result = await options.courses.readComponentDependency(identity, parts[0]!, parts[2]!, parts[4]!);
        } else if (componentRuntimeResource && parts.length >= 5 && parts[1] === 'components' && parts[3] === 'resources') {
          result = await options.courses.readComponentRuntimeResource(identity, parts[0]!, parts[2]!, parts.slice(4).join('/'));
        } else if (componentReports && parts.length === 4 && parts[1] === 'components') {
          result = await options.courses.readComponentReports(identity, parts[0]!, parts[2]!);
        } else if (componentReport && parts.length === 4 && parts[1] === 'components') {
          result = await options.courses.submitComponentReport(identity, parts[0]!, parts[2]!, await readLearningBody(request));
        } else throw new StorageError('missing');
      } else if (route.startsWith('models/')) {
        const identity = boundTeacher ?? await current(request);
        if (request.headers['x-xj-expected-subject'] && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        if (!options.models && route === 'models/school-default' && method === 'GET') { sendLearning(response, 200, null); return true; }
        if (!options.models) throw new StorageError('unavailable');
        if (method !== 'GET' && method !== 'POST') throw new StorageError('missing');
        const modelRequest = new AbortController();
        const disconnect = () => { if (!response.writableEnded) modelRequest.abort(); };
        response.on('close', disconnect);
        if (request.aborted || response.destroyed) disconnect();
        try {
          const body = method === 'POST' ? await readLearningBody(request, route === 'models/images' ? 360000 : 65536) : undefined;
          if (teacher && route === 'models/images') {
            const scope = modelImageInputSchema.parse(body).attachmentScope;
            if (scope?.kind !== 'session' || !options.agentSessions) throw new StorageError('forbidden');
            const saved = await (await options.agentSessions(identity, !!boundTeacher)).sessions.read(identity, scope.sessionId);
            if ((saved.scenario !== 'teacher-assistant' && saved.scenario !== 'teacher-home-assistant')
              || saved.archived || saved.deleted) throw new StorageError('forbidden');
          }
          result = route === 'models/teacher-selection'
            ? await (options.teacherModelSelection ?? (() => { throw new StorageError('unavailable'); }))(identity,
              body)
            : route === 'models/school-default' && method === 'GET' ? await options.models.school.read(identity)
            : await routeModels(options.models, identity, route, body,
            personalProfile ? await (readOnly ? spaces.readPersonal() : spaces.personal()) : undefined, modelRequest.signal);
        } finally { response.off('close', disconnect); }
      } else if (!learning) throw new StorageError('forbidden');
      else if (route === 'study-transfer' && method === 'GET') {
        const identity = await current(request);
        const target = await spaces.resolveBinding(identity);
        if (!await allowsLocalStudy(identity, target)) throw new StorageError('forbidden');
        await learning.list(identity);
        result = await learning.studyCopies.exportScope(identity);
      } else if (route === 'study-transfer/ack' && method === 'POST') {
        const identity = await current(request);
        result = await learning.studyCopies.acknowledgeExport(identity,
          z.object({ digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(await readLearningBody(request)));
      } else if (route.startsWith('activity-receipts/') || route.startsWith('submissions/')) {
        const identity = await current(request), parts = route.split('/');
        const expected = request.headers['x-xj-expected-subject'];
        if (expected !== undefined && expected !== [identity.environmentId, identity.spaceId, identity.principalId].join('.'))
          throw new StorageError('forbidden');
        const activityId = z.uuid().parse(parts[1]);
        const receiptProjection = <T extends { courseSubmissionNumber?: number }>(receipt: T) => {
          if (request.headers['x-xj-course-submission-number'] === '1') return receipt;
          const { courseSubmissionNumber: _number, ...compatible } = receipt;
          return compatible;
        };
        if (parts[0] === 'activity-receipts') {
          if (parts.length === 2 && method === 'POST') result = await learning.schoolDeliveries.acquire(identity, activityId,
            schoolAcquisitionInputSchema.parse(await readLearningBody(request)));
          else if (parts.length === 3 && method === 'GET') result = await learning.schoolDeliveries.acquisitionReceipt(identity, activityId, z.uuid().parse(parts[2]));
          else throw new StorageError('missing');
        } else if (parts.length === 3 && parts[2] === 'fix' && method === 'POST') result = { tracked: false };
        else if (parts.length === 2 && method === 'POST') result = receiptProjection(await learning.schoolDeliveries.submit(identity, activityId,
          schoolSubmissionInputSchema.parse(await readLearningBody(request, 32*1024*1024))));
        else if (parts.length === 2 && method === 'GET') {
          const list = await learning.schoolDeliveries.list(identity, activityId);
          result = { submissions: list.submissions.map(receiptProjection) };
        } else if (parts.length === 4 && parts[2] === 'receipts' && method === 'GET') {
          const receipt = await learning.schoolDeliveries.receipt(identity, activityId, z.uuid().parse(parts[3]));
          result = receipt && receiptProjection(receipt);
        } else if (parts.length === 3 && method === 'GET') result = receiptProjection(await learning.schoolDeliveries.read(identity, activityId, z.uuid().parse(parts[2])));
        else throw new StorageError('missing');
      }
      else if (route.startsWith('artifacts/')) {
        const identity = await current(request);
        const expected = request.headers['x-xj-expected-subject'];
        if (expected !== undefined && expected !== [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        result = await routeArtifacts(learning.artifacts, identity, route, method, method === 'POST' ? await readLearningBody(request, 2000000) : undefined);
        const [,, artifactId,, revisionId] = route.split('/');
        if (options.desktopFiles && identity.kind === 'personal' && !readOnly && method === 'GET' &&
          /^artifacts\/[^/]+\/[^/]+\/revisions\/[^/]+(?:\/resource)?$/.test(route) && artifactId && revisionId) {
          const activityId = route.split('/')[1]!;
          await learning.artifacts.exposeRevision(identity, activityId, artifactId, revisionId).then(async path => {
            const artifact = await learning.artifacts.read(identity, activityId, artifactId);
            await options.desktopFiles!.original(identity, '会话产物', artifactId + '/' + revisionId, artifact.title, path);
          }).catch(() => {});
        }
      } else if (route === 'agent-settings' || route.startsWith('agent-settings/')) {
        const identity = await current(request);
        if (request.headers['x-xj-expected-subject'] && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const parts = route.split('/');
        if (parts.length === 1 && method === 'GET') result = await learning.agentPreferences.read(identity);
        else if (parts.length === 1 && method === 'POST') result = await learning.agentPreferences.save(identity, await readLearningBody(request));
        else if (parts.length === 3 && parts[1] === 'receipts' && method === 'GET') result = await learning.agentPreferences.receipt(identity, parts[2]!);
        else throw new StorageError('missing');
      } else if (route === 'conversation-history' || route.startsWith('conversation-history/')) {
        const identity = await current(request);
        if (request.headers['x-xj-expected-subject'] !== undefined && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        if (route === 'conversation-history' && method === 'GET') result = await learning.conversationHistory.read(identity);
        else if (route === 'conversation-history/update' && method === 'POST') result = await learning.conversationHistory.update(identity, await readLearningBody(request));
        else throw new StorageError('missing');
      } else if (route === 'conversation-archives' || route.startsWith('conversation-archives/')) {
        const identity = await current(request);
        if (request.headers['x-xj-expected-subject'] !== undefined && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        if (route === 'conversation-archives' && method === 'GET') result = await learning.conversationArchives.read(identity);
        else if (route === 'conversation-archives/set' && method === 'POST') result = await learning.conversationArchives.set(identity, await readLearningBody(request));
        else if (route === 'conversation-archives/import' && method === 'POST') result = await learning.conversationArchives.import(identity, await readLearningBody(request));
        else throw new StorageError('missing');
      } else if (route === 'course-activities' && method === 'POST') {
        result = await learning.createCourse(await current(request), await readLearningBody(request));
      } else if (route.startsWith('course-activity-results/') && method === 'GET') {
        result = await learning.courseResult(await current(request), route.slice('course-activity-results/'.length));
      } else if (route.startsWith('agent/')) {
        throw new StorageError('incompatible');
      } else if (route.startsWith('executions/')) {
        // The execution owner answers accept, query, report, stop and result under one identity.
        const identity = await current(request);
        if (request.headers['x-xj-expected-subject'] && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const parts = route.split('/');
        const executions = options.executions ?? learning.executions;
        const assertAgent = async (association: AgentExecutionAssociation) => {
          if (!options.assertAgentCommand) throw new StorageError('unavailable');
          return options.assertAgentCommand(identity, parts[1]!, association);
        };
        if (parts.length === 3 && parts[2] === 'agent-pending' && method === 'GET')
          result = await executions.agent.pendingBrowser(identity, parts[1]!);
        else if (parts.length === 4 && parts[2] === 'agent-stops' && method === 'GET')
          result = await executions.agent.browserStops(identity, parts[1]!, parts[3]!);
        else if (parts.length === 5 && parts[2] === 'agent' && parts[4] === 'claim' && method === 'POST') {
          const input = agentBrowserClaimInputSchema.parse(await readLearningBody(request));
          result = await executions.agent.claimBrowser(identity, parts[1]!, parts[3]!, input.browserId, assertAgent);
        } else if (parts.length === 5 && parts[2] === 'agent' && parts[4] === 'accept' && method === 'POST') {
          const input = agentBrowserAcceptanceInputSchema.parse(await readLearningBody(request));
          result = await executions.agent.acceptBrowser(identity, parts[1]!, parts[3]!, input.browserId, input.acceptance, assertAgent);
        } else if (parts.length === 2 && method === 'POST')
          result = await executions.accept(identity, parts[1]!, await readLearningBody(request, 8000000));
        else if ((parts.length === 3 || parts.length === 4) && parts[2] === 'history' && method === 'GET')
          result = await executions.history(identity, parts[1]!, parts[3]);
        else if (parts.length === 4 && parts[3] === 'artifact' && method === 'GET')
          result = await executions.artifact(identity, parts[1]!, parts[2]!);
        else if (parts.length === 4 && parts[3] === 'visibility' && method === 'GET')
          result = await learning.executionRecords.visibility(identity, parts[1]!, parts[2]!);
        else if (parts.length === 4 && parts[3] === 'displayed' && method === 'POST')
          result = await learning.executionRecords.markDisplayed(identity, parts[1]!, parts[2]!,
            z.object({ contentId: z.uuid() }).strict().parse(await readLearningBody(request)).contentId);
        else if (parts.length === 3 && parts[2] === 'sessions' && method === 'GET')
          result = await executions.sessions(identity, parts[1]!);
        else if ((parts.length === 3 || parts.length === 4) && parts[2] === 'checkpoints' && method === 'GET')
          result = await executions.checkpoints(identity, parts[1]!, parts[3]);
        else if (parts.length === 3 && method === 'GET') result = await executions.read(identity, parts[1]!, parts[2]!);
        else if (parts.length === 5 && parts[3] === 'controls' && method === 'GET')
          result = await executions.controlReceipt(identity, parts[1]!, parts[2]!, parts[4]!);
        else if (parts.length === 4 && parts[3] === 'control' && method === 'POST')
          result = await executions.control(identity, parts[1]!, parts[2]!, await readLearningBody(request, 65536));
        else if (parts.length === 4 && parts[3] === 'report' && method === 'POST')
          result = await executions.report(identity, parts[1]!, parts[2]!, await readLearningBody(request, 65536));
        else if (parts.length === 4 && parts[3] === 'stop' && method === 'POST')
          result = await executions.stop(identity, parts[1]!, parts[2]!, await readLearningBody(request));
        else if (parts.length === 4 && parts[3] === 'result' && method === 'POST')
          result = await executions.result(identity, parts[1]!, parts[2]!, await readLearningBody(request, 32*1024*1024));
        else throw new StorageError('missing');
      } else if (route.startsWith('intents/')) {
        const identity = await current(request);
        if (request.headers['x-xj-expected-subject'] && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        const parts = route.split('/');
        if (parts.length === 2 && method === 'GET') result = await learning.intents.list(identity, parts[1]!);
        else if (parts.length === 2 && method === 'POST') result = await learning.intents.prepare(identity, parts[1]!, await readLearningBody(request, 16000000));
        else if (parts.length === 3 && parts[2] === 'capabilities' && method === 'GET') result = await learning.intents.capabilities(identity, parts[1]!);
        else if (parts.length === 3 && method === 'GET') result = await learning.intents.read(identity, parts[1]!, parts[2]!);
        else if (parts.length === 4 && parts[3] === 'dispatch' && method === 'POST') result = await learning.intents.dispatch(identity, parts[1]!, parts[2]!);
        else if (parts.length === 4 && parts[3] === 'cancel' && method === 'POST') result = await learning.intents.cancel(identity, parts[1]!, parts[2]!);
        else throw new StorageError('missing');
      } else if (route.startsWith('pdf/')) {
        const parts = route.split('/'), identity = await current(request);
        if (request.headers['x-xj-expected-subject'] && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        if (parts.length === 2 && method === 'GET') result = await learning.pdf.list(identity, parts[1]!);
        else if (parts.length === 2 && method === 'POST') result = await learning.pdf.upload(identity, parts[1]!, await readLearningBody(request, UNBOUNDED_UPLOAD_BODY));
        else if (parts.length === 3 && parts[2] === 'read' && method === 'POST') result = await learning.pdf.read(identity, parts[1]!, await readLearningBody(request));
        else if (parts.length === 3 && parts[2] === 'find' && method === 'POST') result = await learning.pdf.find(identity, parts[1]!, await readLearningBody(request));
        else if (parts.length === 3 && parts[2] === 'course' && method === 'POST') result = await learning.pdf.importCourse(identity, parts[1]!, await readLearningBody(request));
        else if (parts.length === 4 && parts[2] === 'reads' && method === 'GET') result = await learning.pdf.reading(identity, parts[1]!, parts[3]!);
        else if (parts.length === 4 && parts[2] === 'documents' && method === 'GET') result = await learning.pdf.document(identity, parts[1]!, parts[3]!);
        else if (parts.length === 5 && parts[2] === 'documents' && parts[4] === 'remove' && method === 'POST')
          result = await learning.pdf.remove(identity, parts[1]!, parts[3]!, await readLearningBody(request));
        else if (parts.length === 4 && parts[2] === 'originals' && method === 'GET') {
          const original = await learning.pdf.original(identity, parts[1]!, parts[3]!);
          result = { document: original.document, dataBase64: Buffer.from(original.bytes).toString('base64') };
        } else throw new StorageError('missing');
        if (parts.length === 2 && options.desktopFiles && !readOnly && identity.kind === 'personal') {
          const documents = result as Awaited<ReturnType<typeof learning.pdf.list>> | Awaited<ReturnType<typeof learning.pdf.upload>>;
          for (const document of Array.isArray(documents) ? documents : [documents]) {
            if (document.courseSource) continue;
            await learning.pdf.exposeOriginal(identity, parts[1]!, document.documentId).then(path =>
              options.desktopFiles!.original(identity, '资料库', document.documentId, document.name, path)).catch(() => {});
          }
        }
      } else if (route.startsWith('materials/')) {
        const parts = route.split('/'), identity = await current(request);
        if (request.headers['x-xj-expected-subject'] && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        if (parts.length === 2 && method === 'GET') result = await learning.materials.list(identity, parts[1]!);
        else if (parts.length === 2 && method === 'POST') result = await learning.materials.receive(identity, parts[1]!, await readLearningBody(request, UNBOUNDED_UPLOAD_BODY));
        else if (parts.length === 3 && parts[2] === 'search' && method === 'POST')
          result = await learning.search.library(identity, parts[1]!, materialSearchInputSchema.pick({ query: true }).parse(await readLearningBody(request)).query);
        else if (parts.length === 3 && method === 'POST') result = await learning.materials.update(identity, parts[1]!, parts[2]!, await readLearningBody(request, UNBOUNDED_UPLOAD_BODY));
        else if (parts.length === 4 && parts[2] === 'requests' && method === 'GET') result = await learning.materials.receipt(identity, parts[1]!, parts[3]!);
        else if (parts.length === 4 && parts[3] === 'remove' && method === 'POST') result = await learning.materials.remove(identity, parts[1]!, parts[2]!, await readLearningBody(request));
        else if (parts.length === 6 && parts[3] === 'versions' && parts[5] === 'read' && method === 'POST')
          result = await learning.materials.readRange(identity, parts[1]!, parts[2]!, Number(parts[4]), await readLearningBody(request));
        else if (parts.length === 5 && parts[3] === 'versions' && method === 'GET')
          result = await learning.materials.versionContent(identity, parts[1]!, parts[2]!, Number(parts[4]));
        else throw new StorageError('missing');
        if ((parts.length === 2 || parts.length === 3 && parts[2] !== 'search' && method === 'POST')
          && options.desktopFiles && !readOnly && identity.kind === 'personal') {
          const materials = result as Awaited<ReturnType<typeof learning.materials.list>> | Awaited<ReturnType<typeof learning.materials.receive>>;
          for (const material of Array.isArray(materials) ? materials : [materials]) {
            await learning.materials.exposeOriginal(identity, parts[1]!, material.materialId, material.currentVersion).then(path =>
              options.desktopFiles!.original(identity, '资料库', material.materialId + '/' + material.currentVersion, material.name, path)).catch(() => {});
          }
        }
      } else if (route.startsWith('drafts/')) {
        const parts = route.split('/');
        const identity = await current(request);
        if (request.headers['x-xj-expected-subject'] && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        if (parts.length === 2 && method === 'GET') result = await learning.drafts.read(identity, parts[1]!);
        else if (parts.length === 2 && method === 'POST') result = await learning.drafts.sync(identity, parts[1]!,
          await readLearningBody(request, 8000000) as never);
        else if (parts.length === 4 && parts[2] === 'receipts' && method === 'GET') result = await learning.drafts.receipt(identity, parts[1]!, parts[3]!);
        else if (parts.length === 4 && parts[2] === 'revisions' && method === 'GET') result = await learning.drafts.revision(identity, parts[1]!, parts[3]!);
        else throw new StorageError('missing');
      } else if (route.startsWith('workspaces/')) {
        const parts = route.split('/');
        const identity = await current(request);
        if (request.headers['x-xj-expected-subject'] && request.headers['x-xj-expected-subject'] !==
          [identity.environmentId, identity.spaceId, identity.principalId].join('.')) throw new StorageError('forbidden');
        if (parts.length === 2 && method === 'GET') result = await learning.works.read(identity, parts[1]!);
        else if (parts.length === 2 && method === 'POST') result = await learning.works.sync(identity, parts[1]!, await readLearningBody(request, 8000000) as never);
        else if (parts.length === 4 && parts[2] === 'receipts' && method === 'GET') result = await learning.works.receipt(identity, parts[1]!, parts[3]!);
        else if (parts.length === 4 && parts[2] === 'contents' && method === 'GET') result = await learning.works.content(identity, parts[1]!, parts[3]!);
        else throw new StorageError('missing');
      } else if (route === 'activities' && method === 'GET') {
        const identity = await current(request);
        result = identity.kind === 'personal' && new URL(request.url!, endpoint).searchParams.get('view') === 'home'
          ? await learning.listForHome(identity) : await learning.list(identity);
      } else if (route === 'activities' && method === 'POST') {
        result = await learning.create(await current(request), await readLearningBody(request) as never);
      } else if (/^activities\/[0-9a-f-]{36}\/project$/.test(route) && method === 'GET') {
        if (!options.projects) throw new StorageError('unavailable');
        result = await options.projects.readForActivity(await current(request), z.uuid().parse(route.split('/')[1]));
      } else if (/^activities\/[0-9a-f-]{36}\/course-upgrade$/.test(route) && method === 'POST') {
        result = await learning.confirmsCourseUpgrade(await current(request), z.uuid().parse(route.split('/')[1]),
          courseUpgradeProofSchema.parse(await readLearningBody(request)));
      } else if (route.startsWith('activities/') && method === 'GET') result = await learning.open(await current(request), route.slice(11));
      else if (route === 'activity-status' && method === 'POST') result = await learning.setStatus(await current(request),
        z.object({ requestId: z.uuid(), activityId: z.uuid(), status: z.enum(['open', 'closed']) }).strict().parse(await readLearningBody(request)));
      else if (route === 'course-progress' && method === 'POST') result = await learning.setCourseProgress(await current(request), await readLearningBody(request));
      else if (route.startsWith('receipts/') && method === 'GET') result = await learning.receipt(await current(request), route.slice(9));
      else throw new StorageError('missing');
      if (method === 'POST' && options.workspaceMaterialsChanged) {
        const [resource, activityId, item, action, pdfAction] = route.split('/');
        if (resource === 'models' && (activityId === 'providers' || activityId === 'profiles')) options.workspaceMaterialsChanged();
        if (activityId && ((resource === 'materials' && (!action || action === 'remove'))
          || (resource === 'pdf' && (!item || item === 'course' || (item === 'documents' && pdfAction === 'remove')))))
          options.workspaceMaterialsChanged(activityId);
      }
      if (route === 'models/selection' && method === 'GET' && await options.restoredInstallation?.())
        result = { ...modelSelectionSchema.parse(result), restoredInstallation: true };
      if (route === 'courses' && method === 'GET') {
        const catalog = courseCatalogSchema.parse(result);
        const etag = courseCatalogTag(catalog.courses);
        response.setHeader('ETag', etag);
        if (!catalog.offline && request.headers['if-none-match'] === etag) {
          response.writeHead(304, { 'cache-control': 'no-store' });
          response.end();
        } else sendLearning(response, 200, catalog);
      } else if (componentView || artifactView) {
        const digest = new URL(request.url!, endpoint).searchParams.get('digest');
        const bundle = componentView ? componentBundleSchema.parse(result) : undefined;
        if (bundle && digest !== bundle.definition.digest) throw new StorageError('conflict');
        const document = bundle ? Buffer.from(bundle.contentBase64, 'base64') : artifactViewDocument(result, digest);
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
          'permissions-policy': 'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()',
          'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; sandbox allow-scripts; frame-ancestors 'self'" });
        response.end(document);
      } else if (method === 'GET' && (route === 'activities' || route === 'courses' || /^workspaces\/[\da-f-]{36}$/i.test(route))) {
        await sendLearningList(request, response, result);
      } else sendLearning(response, 200, result);
    } catch (error) { learningFailure(response, error); }
    return true;
  };
}
