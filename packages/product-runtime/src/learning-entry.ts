import { courseReviewSummarySchema, teacherDesignCommandSchema, teacherDesignPrefillSchema, teacherDesignProposalSchema,
  teacherDraftSchema, teacherSessionMaterialImportSchema, teacherSessionMaterialSaveSchema, type TeacherAttachment } from '@xunjie/contracts/teacher-agent';
import { teacherReviewFileSchema, teacherReviewListSchema } from '@xunjie/contracts/school-deliveries';
import { componentImportSchema, manifestSession } from '@xunjie/contracts/components';
import { courseCatalogSchema, courseMaterialContentSchema } from '@xunjie/contracts/courses';
import { teacherComponentDetailSchema, teacherComponentLibraryListSchema } from '@xunjie/contracts/teacher-component-library';
import { teacherLibraryCommandSchema, teacherLibraryListSchema, teacherLibraryUploadReplySchema } from '@xunjie/contracts/teacher-library';
import { createSkillDescriptionTranslator } from '@xunjie/model-gateway/skill-description';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { createFileBackend, openStorage, provisionStorage, StorageError } from '@xunjie/storage';
import { contentResourceId } from '@xunjie/storage/identity';
import pg from 'pg';
import { z } from 'zod';
import type { OwnedStorage, StorageBinding, DatabaseConnection } from '@xunjie/storage';
import { createSpaces, spaceMigrations, createLearningData, learningMigrations, validateLearningData, createCourses, spaceCourseMigrations, linuxSessionEntry, productNativeAdapters, createNativeChannel, collectExecutionBoundary, validateExecutionBoundary, collectLearningSources, validateLearningSources, createTeacherWorkspace, createTeacherComponentLibrary } from '@xunjie/learning-space';
import { createCourseInbox } from './course-inbox.js';
import { createChannelRouter, type ChannelRoster, type ChannelSubject } from './assistant-channels/router.js';
import { createScheduledTaskService } from './scheduled-tasks/service.js';
import { startScheduledTaskScheduler } from './scheduled-tasks/scheduler.js';
import { createLearningEntry } from './learning-http/index.js';
import { createDesktopFiles } from './desktop-files.js';
import { probeOnDeviceModel } from './on-device-model.js';
import { openOnDeviceInstall, type OnDeviceInstall } from './on-device-install.js';
import { selectWorkspaceTurnModel } from './workspace-model-routing.js';
import { createOnDeviceInference } from './on-device-inference.js';
import { createDevicePdfIndex, pdfIndexCacheTables, type PdfIndexNotice } from '@xunjie/learning-space/learning-data/pdf-index';
import { createWorkspaceMaterialIndex } from '@xunjie/learning-space/learning-data/workspace-material-index';
import { workspaceEmbedding } from './workspace-embedding.js';
import { createLearningAuthority } from './learning-http/authority.js';
import type { RuntimeEnvironment } from '@xunjie/contracts/product-runtime';
import type { ExecutionDevice } from '@xunjie/contracts/execution';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { ActionIntentOptions, NativeSessionIsolation } from '@xunjie/learning-space';
import { createModelGateway, modelMigrations } from '@xunjie/model-gateway';
import { modelDeviceTaskSchema } from '@xunjie/model-gateway/device-tasks';
import { spaceIdentitySchema } from '@xunjie/contracts/spaces';
import type { InstalledConfiguration } from './runtime.js';
import { databaseBinding, resolveCredential, storeCredential } from './postgres.js';
import { atomicJson, exists, alive, processIdentity, readJson } from './io.js';
import { removeCommandDirectory } from './command-directory.js';
import { createStorageRecoveryOwner } from './storage-recovery.js';
import { createStorageRecoveryTarget } from './storage-recovery.js';
import type { RuntimeResources } from './postgres.js';
import { RecoveryError } from './recovery.js';
import type { OwnerBoundaryMaterial, RecoveryOwner } from './recovery-types.js';
import { createSchoolClient } from './school-client.js';
import { createSchoolDeviceSetup, createSchoolExecutionRecordSource, authorizeSchoolDeviceGrant } from './school-device-setup.js';
import { verifyWindowsSessionHelper } from './prerequisites.js';
import { createNativeChannelClients } from './native-channel-clients.js';
import { isInstallationRetired } from './retired-installations.js';
import { isRecoverySuccessor, hasRecoverySuccession } from './recovery-successions.js';
import { withModelOriginRecovery, createModelRecipientRecovery } from './model-origin-authority.js';
import { createStandaloneAgentApplication } from './agent-application.js';
import { createAgentConnection } from './agent-connections.js';
import type { CapabilityHandler } from './connections.js';
import { createConnectionAuthority, RuntimeConnectionError } from './connections.js';
import { createMemberAgentBindings } from '@xunjie/learning-space';
import { learningModelRequestSchema, createLearningModelService, createLearningModelClient } from '@xunjie/model-gateway/service';
import { modelImageInputSchema } from '@xunjie/contracts/model-connections';
import { createPairedLearningModels } from '@xunjie/model-gateway/paired-learning';
import { createExecutionOwner, executionOwnerMigrations, validateExecutionOwner, createCourseExecutionDesign } from '@xunjie/learning-space';
import type { PairedModelOrigin } from '@xunjie/model-gateway/paired-learning';
import { teachingAgentBindingInputSchema } from '@xunjie/contracts/teaching-agent';
import { AsyncLocalStorage } from 'node:async_hooks';
import { validateDeployment } from './deployment.js';
import { createExecutionRouting, createSchoolExecutionHandler, executionRoutingRequestSchema } from './execution-routing.js';
import { collectAgentRuntimeBoundary, collectAgentRuntimeReceiverBoundary, validateAgentRuntimeBoundary } from '@xunjie/agent-runtime/maintenance';
import { readSessionToolCall, type ScenarioInput } from '@xunjie/agent-runtime';
import { latestComponentBuild, latestComponentDetail } from './component-build-history.js';
import { createAgentSessions } from '@xunjie/learning-space/learning-data/agent-sessions';
import { createSessionMaterials } from '@xunjie/learning-space/learning-data/session-materials';
import { createPersonalProjects } from '@xunjie/learning-space/learning-data/personal-projects';
import { createProjectMaterials } from '@xunjie/learning-space/learning-data/project-materials';
import { createLearningQuery, learningObjectVersion, type LearningQuerySource, type LearningQuerySourceResult, type OwnerConversationRead, type OwnerConversation } from '@xunjie/learning-space/learning-data/learning-query';
import { createSavedCourseOriginals, createWorkspaceHistoryIndex, profileSettingsInput,
  type SavedCourseOriginal } from '@xunjie/learning-space/learning-data';
import { createStudentProfileAnalyzer, ProfileInputOverLimit, profileModel } from './student-profile-analyzer.js';
import { recordProfileConversation } from './student-profile-conversation.js';
import { createLearningMarkdownFiles } from './student-profile-markdown.js';
import { profileMaterials, studentProfileMaterials } from './student-profile-context.js';
import type { AgentConversation } from '@xunjie/contracts/agent-service';
import { createWorkspaceHistory, type HistoryWorkspace } from './workspace-history.js';
import { workspaceHistoryModel } from './workspace-history-model.js';
import { readFixedExperiment } from '@xunjie/learning-space/learning-data/execution-visibility';
import { createProductAgent } from './product-agent.js';
import { createAgentPluginStore } from './agent-plugins.js';
import { createLearningSpaceTaskOwner } from './workspace-agent-tasks.js';
import { createAgentSessionClient, createAgentSessionService } from '@xunjie/agents/transport/session-service';
import { agentSessionsCapability } from '@xunjie/contracts/agent-service';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import type { AgentDispatchPermit, AgentInput } from '@xunjie/contracts/agent-runtime';
import { isTerminalExecutionState, agentExecutionAssociationSchema } from '@xunjie/contracts/execution';
import type { CreationQuestionsPort } from '@xunjie/agents/student-assistant/creation-policy';
import { personalProjectContentSchema } from '@xunjie/contracts/student-learning';
import { agentServiceMigrations, validateAgentServiceStorage, collectAgentServiceSources, validateAgentServiceSources } from '@xunjie/agents/transport/session-storage';
import { createAgentSessionHandler } from './session-handler.js';
import { createWorkspaceAgentAuthority } from './workspace-agent-authority.js';
import { createSkills } from '@xunjie/learning-space/learning-data/skills';
import { teachingSkillReferencesSchema, type TeachingSkillReference } from '@xunjie/contracts/agent-skills';
import { actionInputSchema } from '@xunjie/contracts/action-intents';
import { createSkillTools, selectedSkillInstruction, skillToolNames } from '@xunjie/agents/capabilities/skills/index';
import { commandToolName } from '@xunjie/agents/capabilities/command';
import { commandHostSupportsTool, releaseCommandSandbox } from './command-host.js';
import { createAgentSessionApplication, type AgentSessionDirectory } from './agent-sessions.js';
import { readTeacherChatConfig, teacherChatGateway, teacherCourseGrants } from './teacher-chat.js';
import { createTeacherAssistant } from '@xunjie/agents/teacher-assistant/index';
import { createTeacherHomeAssistant } from '@xunjie/agents/teacher-home-assistant/index';
import type { TeacherHomePort } from '@xunjie/agents/teacher-home-assistant/ports';
import { createAgentDependencyChannel, createAgentDependencyClient, type AgentSessionDependencies } from '@xunjie/agents/transport/session-dependencies';
import { workFileSchema } from '@xunjie/contracts/learning-data';
import type { AgentSession } from '@xunjie/contracts/agent-sessions';
import { agentDependenciesCapability, isAgentDependencyRead, type AgentDependencyCall } from '@xunjie/contracts/agent-dependencies';
import { createWorkspaceTools, profileToolNames, resolveWorkspace, simulateComponentAgentRun, workspaceToolNames, type WorkspaceToolOptions } from '@xunjie/agents/workspace-assistant/index';
import { createLearningTools, inboxToolName, learningToolNames, type LearningToolsHost } from '@xunjie/agents/student-assistant/tools/learning-tools';
import { createSchoolInbox, createStudentInbox } from './student-inbox.js';
import { createUserQuestions } from '@xunjie/agents/capabilities/user-questions/index';
import { createDocumentTools, attachedSearchDocuments } from '@xunjie/agents/capabilities/documents/index';
import { createStudentFacts } from '@xunjie/agents/capabilities/student-facts/index';
import type { ChunkConnectionSource } from '@xunjie/storage/chunk-channel';
import { sameAgentSubject } from '@xunjie/contracts/agent-service';
import { experimentReferenceSchema } from '@xunjie/contracts/experiment-references';
import { coursePdfCitationSourceSchema, learningReferenceSchema, workspaceMessageSourceSchema } from '@xunjie/contracts/student-learning';

const modelTaskContext = { identity: spaceIdentitySchema,
  binding: z.object({ grantId: z.uuid(), installationId: z.uuid() }).strict() };
const modelTaskRequest = z.discriminatedUnion('operation', [
  z.object({ ...modelTaskContext, operation: z.literal('enqueue'), task: modelDeviceTaskSchema }).strict(),
  z.object({ ...modelTaskContext, operation: z.literal('read'), taskId: z.uuid() }).strict(),
]);

/** The Turn's pins: student messages carry them in `skills`, workspace actions in `draft.skills`. */
function explicitSkillReferencesFor(scenario: AgentSession['scenario'], origin?: Pick<NonNullable<ScenarioInput['originInput']>, 'context'>): TeachingSkillReference[] {
  if (!origin) return [];
  if (scenario === 'workspace-assistant') {
    const parsed = actionInputSchema.safeParse(origin.context.action);
    return parsed.success ? parsed.data.draft.skills ?? [] : [];
  }
  // Course chat names the request-scoped pins `teacherSkills`; home and student chats use `skills`.
  const parsed = teachingSkillReferencesSchema.safeParse(scenario === 'teacher-assistant'
    ? origin.context.teacherSkills : origin.context.skills);
  return parsed.success ? parsed.data : [];
}

/** Normal product composition; no test hosts, account fixtures or legacy SQLite dependencies. */
export async function createProductLearningApplication(context: {
  root: string; environment: RuntimeEnvironment; configuration: InstalledConfiguration;
  filesRoot?: string;
  /** A host can isolate device components from the signed-in Windows user's default installation. */
  ocr?: { root: string; url?: string };
  readOnly?: () => Promise<boolean>;
}, actions: ActionIntentOptions = {}) {
  const { root, environment, configuration } = context;
  const filesMarker = join(root, 'desktop-files.json');
  const filesRoot = environment.profile === 'local'
    ? await exists(filesMarker) ? (await readJson<{ version: number; root?: string }>(filesMarker)).root ?? join(homedir(), 'XunJie') : context.filesRoot
    : undefined;
  if (context.filesRoot && filesRoot && !await exists(filesMarker)) await atomicJson(filesMarker, { version: 1, root: filesRoot });
  const desktopFiles = filesRoot ? createDesktopFiles(filesRoot) : undefined;
  const deployment = validateDeployment(environment, configuration);
  const enabled = new Set(deployment.modules);
  const sessionAuthority = new AsyncLocalStorage<AgentDispatchPermit>();
  const remoteBrowserModelScope = new AsyncLocalStorage<true>();
  type CatalogRead = ReturnType<ReturnType<typeof createSchoolClient>['teacherCatalog']>;
  const teacherCatalogReads = new AsyncLocalStorage<{ open: boolean; reads: Map<string, CatalogRead> }>();
  function withTeacherCatalogRead<T>(operation: () => Promise<T>): Promise<T> {
    const scope = { open: true, reads: new Map<string, CatalogRead>() };
    return teacherCatalogReads.run(scope, async () => {
      try { return await operation(); }
      finally { scope.open = false; scope.reads.clear(); }
    });
  }
  function withLearningRequestScope(handle: ReturnType<typeof createLearningEntry>): ReturnType<typeof createLearningEntry> {
    return (request, response) => {
      const invoke = () => request.headers.authorization?.startsWith('Bearer ')
        ? remoteBrowserModelScope.run(true, () => handle(request, response)) : handle(request, response);
      return request.headers['x-xj-teacher-agent'] === '1' ? withTeacherCatalogRead(invoke) : invoke();
    };
  }
  const sessionDependencies = new Map<string, AgentSessionDependencies>();
  const courseDesignAuthority = new AsyncLocalStorage<() => Promise<void>>();
  const retained = (unit: import('@xunjie/contracts/product-runtime').RuntimeModule) =>
    enabled.has(unit) || environment.services.some(service => service.unit === unit);
  const matchesInstallation = (binding: { installationId: string; target: { environmentId: string; serviceId: string } }, installationId?: string) =>
    installationId ? isRecoverySuccessor(root, { sourceEnvironmentId: binding.target.environmentId,
      sourceServiceId: binding.target.serviceId, sourceInstallationId: binding.installationId }, installationId) : Promise.resolve(false);
  const readOnly = context.readOnly ?? (async () => await exists(join(root, 'recovery-state.json'))
    && (await readJson<{ phase: string }>(join(root, 'recovery-state.json'))).phase !== 'active');
  const isolatedAtStartup = await readOnly();
  const requiresNamespace = await exists(join(root, 'recovery-state.json'));
  const modelOnly = environment.profile === 'model';
  const client = environment.profile === 'school' || environment.profile === 'agent' ? undefined : createSchoolClient(root, environment);
  let schoolClient: ReturnType<typeof createSchoolClient> | undefined;
  const lifecycle = client && enabled.has('tool-execution') ? await createNativeChannelClients({ root, environment, resources: configuration.resources,
    client: { list: () => (schoolClient ?? client).list(),
      nativeChannelCall: (id, operation, input) => (schoolClient ?? client).nativeChannelCall(id, operation, input) } }) : undefined;
  const database = await databaseBinding(root, configuration.database);
  if (!database && (environment.profile === 'school' || environment.profile === 'agent' || modelOnly)) throw new Error('This product profile requires PostgreSQL.');
  if (!database) return { activeWork: async () => lifecycle?.activeWork() ?? false, owners: [], isolatedReads: true as const, ...(lifecycle ? { lifecycle } : {}), handle: createLearningEntry({ environment,
    administratorToken: await resolveCredential(root, 'control'), client, readOnly, requiresNamespace }) };
  const { credentialRef, ...connection } = database;
  const admin = { ...connection, password: await resolveCredential(root, credentialRef) };
  const opened: OwnedStorage[] = [];
  const owners: RecoveryOwner[] = [];
  let sessionAgent: ReturnType<typeof createProductAgent> | undefined;
  let sessionInspection: ReturnType<typeof createProductAgent>['inspect'] | undefined;
  let standaloneAgent: ReturnType<typeof createStandaloneAgentApplication> | undefined;
  let localInstall: OnDeviceInstall | undefined;
  try {
    async function owner(unit: 'space-course' | 'learning-data' | 'model-connection' | 'teaching-agent' | 'tool-execution', migrations: typeof spaceMigrations) {
      let descriptor = environment.services.find(item => item.unit === unit);
      if (!descriptor) {
        descriptor = { environmentId: environment.environmentId, serviceId: randomUUID(), unit,
          endpoint: environment.services[0]!.endpoint, protocolVersion: 1, capabilities: unit === 'space-course'
            ? ['spaces.access'] : unit === 'learning-data' ? ['activity:read', 'activity:write'] : [] };
        environment.services.push(descriptor);
        await atomicJson(join(root, 'environment.json'), environment);
      }
      if (!configuration.requiredServiceIds.includes(descriptor.serviceId)) {
        configuration.requiredServiceIds.push(descriptor.serviceId);
        // A desktop start may be testing a replacement resource directory.
        // Only the supervising CLI commits that binding after a healthy launch.
        const path = join(root, 'installation.json');
        await atomicJson(path, { ...await readJson<InstalledConfiguration>(path), requiredServiceIds: configuration.requiredServiceIds });
      }
      if (descriptor.endpoint !== environment.services[0]!.endpoint || (unit === 'model-connection' && descriptor.capabilities.length)) {
        descriptor.endpoint = environment.services[0]!.endpoint;
        if (unit === 'model-connection') descriptor.capabilities = [];
        await atomicJson(join(root, 'environment.json'), environment);
      }
      const ref = `storage-${descriptor.serviceId}`;
      const backend = createFileBackend({ id: unit, root: join(root, 'learning-resources', unit),
        ...(filesRoot && unit === 'learning-data' ? { readableRoot: join(filesRoot, '原件') } : {}) });
      let binding: StorageBinding;
      if (await exists(join(root, 'credentials', ref))) {
        binding = JSON.parse(await resolveCredential(root, ref)) as StorageBinding;
        if (binding.owner.environmentId !== environment.environmentId || binding.owner.serviceId !== descriptor.serviceId)
          throw new Error('Business owner identity mismatch.');
        // An existing binding is opened with its restricted credentials. Privileged provisioning
        // is reserved for a missing migration suffix, never a normal reopen or an identity change.
      } else {
        const passwordRef = `owner-${descriptor.serviceId}`;
        if (!await exists(join(root, 'credentials', passwordRef))) await storeCredential(root, passwordRef, randomBytes(32).toString('base64url'));
        binding = await provisionStorage({ admin, owner: { environmentId: environment.environmentId, serviceId: descriptor.serviceId },
          password: await resolveCredential(root, passwordRef), migrations });
        await storeCredential(root, ref, JSON.stringify(binding));
      }
      if (binding.owner.environmentId !== environment.environmentId || binding.owner.serviceId !== descriptor.serviceId) throw new Error('Business owner identity mismatch.');
      let storage: OwnedStorage;
      try { storage = await openStorage({ binding, backend, migrations }); }
      catch (error) {
        if (!(error instanceof StorageError) || error.code !== 'incompatible') throw error;
        const probe = new pg.Client(binding.connection);
        let missingSuffix = false;
        try {
          await probe.connect();
          const schema = '"' + binding.schema.replaceAll('"', '""') + '"';
          const { rows: [state] } = await probe.query(`SELECT environment_id,service_id FROM ${schema}._storage_identity`);
          const { rows } = await probe.query(`SELECT version FROM ${schema}._storage_migrations ORDER BY version`);
          missingSuffix = state?.environment_id === binding.owner.environmentId && state?.service_id === binding.owner.serviceId
            && rows.length > 0 && rows.length < migrations.length && rows.every((row, index) => row.version === index + 1);
        } finally { await probe.end(); }
        if (!missingSuffix) throw error;
        // Provisioning verifies every recorded checksum and requires closed writes and dispatch.
        binding = await provisionStorage({ admin, owner: binding.owner, password: binding.connection.password, migrations });
        storage = await openStorage({ binding, backend, migrations });
      }
      opened.push(storage);
      return { storage, binding, backend, migrations };
    }
    if (environment.profile === 'agent' && !enabled.has('space-course')) {
      if (!retained('teaching-agent')) return { owners: [], isolatedReads: true as const, async handle() { return false; } };
      const module = await owner('teaching-agent', agentServiceMigrations);
      const application = createStandaloneAgentApplication({ root, environment, configuration,
        storage: module.storage, binding: module.binding, enabled: enabled.has('teaching-agent') });
      await application.start();
      return { ...application,
        async poll(isOpen: () => boolean) {
          if (isOpen()) await application.agent.observe();
        },
      };
    }
    const space = retained('space-course') ? await owner('space-course', spaceCourseMigrations) : undefined;
    if (!space) throw new Error('This composition requires a configured identity/course dependency.');
    const data = retained('learning-data') ? await owner('learning-data', learningMigrations) : undefined;
    const savedCourseOriginals = data && desktopFiles ? createSavedCourseOriginals(data.storage) : undefined;
    async function publishCourseOriginal({ identity, releaseId, materialId, title, resourceId }: SavedCourseOriginal) {
      if (!data || !desktopFiles) throw new StorageError('unavailable');
      const path = await data.storage.exposeResource(resourceId, title);
      await desktopFiles.original(identity, '资料库', releaseId + '/' + materialId, title, path);
    }
    async function saveCourseOriginal(identity: SpaceIdentity, releaseId: string, materialId: string, value: unknown) {
      if (!data || !savedCourseOriginals) throw new StorageError('unavailable');
      const content = courseMaterialContentSchema.parse(value);
      const bytes = Buffer.from(content.contentBase64, 'base64');
      if (materialId !== content.materialId || bytes.length !== content.byteLength
        || createHash('sha256').update(bytes).digest('hex') !== content.sha256)
        throw new StorageError('corrupt');
      const resourceId = contentResourceId(content.sha256, content.byteLength);
      await data.storage.stageResource({ uploadId: resourceId, scope: 'content', mediaType: 'application/octet-stream',
        bytes, contentVersion: 1 });
      const original = { identity, releaseId, materialId, title: content.title, resourceId };
      await savedCourseOriginals.retain(original);
      await publishCourseOriginal(original);
    }
    let courseFileRefresh: Promise<void> | undefined;
    async function restoreCourseOriginals() {
      if (!savedCourseOriginals) return;
      const log = (error: unknown) => console.error('[desktop-files]', '已保存课程资料重建失败',
        error instanceof Error ? error.message : error);
      for (const original of await savedCourseOriginals.list()) {
        if (await readOnly()) return;
        await publishCourseOriginal(original).catch(log);
      }
    }
    // An isolated pre-WP06 restore must keep exactly the authenticated backup's owner set through takeover.
    // Its first normal restart after activation initializes the new, empty model owner.
    const deferModel = !environment.services.some(service => service.unit === 'model-connection')
      && await exists(join(root, 'recovery-state.json'))
      && (await readJson<{ phase: string }>(join(root, 'recovery-state.json'))).phase !== 'active';
    const model = deferModel || !retained('model-connection') ? undefined : await owner('model-connection', modelMigrations);
    const spaces = createSpaces(space.storage, { credentialNamespace: environment.installationId });
    /** One person's plugin library spans the personal space and connected school spaces. */
    const plugins = createAgentPluginStore(join(root, 'agent-plugins'), {
      ...(filesRoot ? { filesRoot: join(filesRoot, '插件', environment.environmentId) } : {}),
      async owners(identity) {
        if (environment.profile === 'school' || identity.kind === 'school' && identity.environmentId === environment.environmentId)
          return [identity];
        const personal = await spaces.readPersonal().catch(() => null);
        if (!personal) return [identity];
        const connected = client ? await (schoolClient ?? client).list({ rememberCleanup: false }).catch(() => []) : [];
        return [identity, personal, ...connected.map(item => item.identity)];
      },
    });
    const agentBindings = createMemberAgentBindings(space.storage, spaces.authorize);
    let materialIndex: ReturnType<typeof createWorkspaceMaterialIndex> | undefined;
    const modelGateway = model ? await createModelGateway(model.storage, {
      onConnectionSaved: () => materialIndex?.wake(),
      ...(configuration.learningAdmissionPolicy ? { learningAdmissionPolicy: configuration.learningAdmissionPolicy } : {}),
      holder: environment.profile === 'school' ? 'school' : 'device',
      ...(environment.profile === 'local' ? { shareDeviceConfigurations: true,
        installedFiles: {
          ownsProvider: (scope, id) => localInstall?.ownsProvider(scope, id) ?? false,
          reconcileRemoval: async (scope, id) => { await localInstall?.reconcileRemoval(scope, id); },
        },
        inRemoteModelTask: () => !!remoteBrowserModelScope.getStore() || !!(schoolClient ?? client)?.inRemoteModelTask() } : {}),
      ...(environment.profile === 'school' ? {} : { deviceOwner: (identity: SpaceIdentity) => identity.kind === 'school' && identity.environmentId === environment.environmentId
        ? Promise.resolve(null) : spaces.readPersonal() }),
      async authorize(identity) {
        if (identity.environmentId === environment.environmentId) return spaces.authorize(identity);
        if (!client || identity.kind !== 'school') throw new StorageError('forbidden');
        await (schoolClient ?? client).authorizeModel(identity);
      },
      async authorizeDispatch(identity) {
        if (identity.environmentId === environment.environmentId) return spaces.authorize(identity);
        if (!client || identity.kind !== 'school') throw new StorageError('forbidden');
        await (schoolClient ?? client).authorizeModelDispatch(identity);
      },
      async authorizePermit(identity, permit, context) {
        if (client && await (schoolClient ?? client).authorizePermit(identity, permit, context.attemptId, context.phase)) return;
        await assertSessionModel(identity, permit, context.attemptId);
      },
      async schoolDefault(identity) { return client ? (schoolClient ?? client).schoolModel(identity) : null; }, dispatcher: {
      id: JSON.stringify([hostname(), process.pid, await processIdentity(process.pid), environment.installationId]),
      async hasEnded(id) {
        const [host, pid, birth, installationId] = JSON.parse(id) as [string, number, string | null, string?];
        if (host !== hostname() || (installationId !== undefined && installationId !== environment.installationId)
          || !Number.isSafeInteger(pid) || pid < 1) return false;
        if (!alive(pid)) return true;
        const current = await processIdentity(pid);
        return birth !== null && current !== null && current !== birth;
      },
    } }) : undefined;
    const checkSchoolExecutionRuntime = async ({ placement: planned, binding }: Pick<Parameters<
      NonNullable<Parameters<typeof createCourseExecutionDesign>[1]['prepareSchoolRuntime']>>[0], 'placement' | 'binding'>) => {
        if (!enabled.has('tool-execution') || environment.profile !== 'school' || !independentExecution)
          return { ready: false, detail: '本部署未提供学校执行模块。' };
        const isolation = await independentExecution.executions.linuxEntryIsolation();
        const manifest = binding.definition.manifest;
        const declared = manifestSession(manifest);
        const ready = isolation !== null && new URL(environment.services[0]!.endpoint).protocol === 'https:';
        return { ready: !!declared && ready && planned.target === 'school-runtime'
          && productNativeAdapters.some(item => item.adapterId === declared.adapterId && item.adapterVersion === declared.adapterVersion),
        detail: ready ? '学校执行模块已核验运行资源与隔离入口。' : '学校执行模块尚未完成运行资源和隔离入口准备。' };
      };
    const courses = createCourses(space.storage, spaces, { checkSchoolRuntime: checkSchoolExecutionRuntime });
    const executionDesign = createCourseExecutionDesign(space.storage, {
      authorize: async identity => { await courseDesignAuthority.getStore()?.(); await spaces.authorize(identity); },
      prepareSchoolRuntime: checkSchoolExecutionRuntime,
    });
    const courseExecutionDesign = async (operation: 'compile' | 'prepare' | 'read', value: unknown) => {
      const input = z.object({ identity: spaceIdentitySchema, input: z.unknown().optional(), requestId: z.uuid().optional() }).strict().parse(value);
      if (operation === 'compile') return executionDesign.compileExecutionDesign(input.identity, input.input);
      if (operation === 'prepare') return executionDesign.prepareCourseDeployment(input.identity, input.input);
      return executionDesign.readCourseDeployment(input.identity, z.uuid().parse(input.requestId));
    };
    // A personal install supervises real local sessions. A school host also supervises them: the
    // same native contract runs on the school execution node, and the node identity is derived from
    // the installation so a restart or an address change never reassigns an existing run. On Linux
    // the owner only starts a session through the installed restricted entry; without a passing
    // probe it refuses the run instead of calling a plain child process "confined".
    const models = enabled.has('model-connection') ? modelGateway : undefined;
    if (!enabled.has('model-connection')) modelGateway?.closeWrites();
    const windowsHelper = enabled.has('tool-execution') && environment.profile === 'local' ? await verifyWindowsSessionHelper(configuration.resources) : undefined;
    let linuxEntry: ReturnType<typeof linuxSessionEntry> | undefined;
    if (enabled.has('tool-execution') && environment.profile === 'school' && process.platform === 'linux') {
      try { linuxEntry = linuxSessionEntry(); }
      catch {
        // Invalid native configuration disables that entry while browser work remains available.
        linuxEntry = { entry: '/usr/local/lib/xunjie/native-session-unavailable', sudo: '/usr/bin/sudo',
          workRoot: '/var/lib/xunjie-native', runUser: 'xunjie', nodeRoot: '/opt/xunjie' };
      }
    }
    const supervised = enabled.has('tool-execution') && (environment.profile === 'local' || environment.profile === 'school');
    const placement = { nodeClass: environment.profile === 'school' ? 'school-execution-node' as const : 'device' as const,
      secureTransport: new URL(environment.services[0]!.endpoint).protocol === 'https:' };
    const native = supervised ? { nodePath: process.execPath, placement, readOnly,
      ...(windowsHelper ? { windowsHelper } : {}),
      ...(linuxEntry ? { linuxEntry } : {}),
      sessionRoot: join(root, 'native-sessions'),
      nodeId: environment.profile === 'school' ? `school-${environment.installationId}` : `local-${process.platform}` } : undefined;
    let learning: ReturnType<typeof createLearningData> | undefined;
    let deviceIndex: ReturnType<typeof createDevicePdfIndex> | undefined;
    const indexNotice: PdfIndexNotice = (who, scope, id) => deviceIndex?.notice(who, scope, id);
    const indexLookup: ReturnType<typeof createDevicePdfIndex>['lookup'] = async (owner, source, ...args) => {
      if (!deviceIndex || !learning || await readOnly()) throw new StorageError('missing');
      if (source.startsWith('course/') && owner.identity.environmentId !== environment.environmentId)
        await learning.studyCopies.assertCachedReleaseAccess(owner.identity, source.split('/')[1]!);
      return deviceIndex.lookup(owner, source, ...args);
    };
    const pdfIndexHooks = environment.profile === 'local' && process.platform === 'win32' && process.arch === 'x64'
      ? { notice: indexNotice, lookup: indexLookup, wake: (who: SpaceIdentity) => deviceIndex?.wake(who) } : undefined;
    let teacherWorkspace: ReturnType<typeof createTeacherWorkspace> | undefined;
    function connectedSchool() { if (!client) throw new StorageError('unavailable'); return schoolClient ?? client; }
    const executionModule = retained('tool-execution') && configuration.deployment
      ? await owner('tool-execution', executionOwnerMigrations) : undefined;
    const independentExecution = executionModule && enabled.has('tool-execution') ? createExecutionOwner(executionModule.storage, {
      installationId: environment.installationId,
      publishRecord: async (identity, activityId, event) => {
        if (identity.environmentId === environment.environmentId) {
          if (!learning) throw new StorageError('unavailable');
          await learning.executionRecords.sync(identity, activityId, event, { sourceOwner: executionModule.storage.owner,
            installationId: environment.installationId, role: 'tool-execution', nodeClass: placement.nodeClass });
        } else {
          if (!schoolClient) throw new StorageError('unavailable');
          await schoolClient.publishExecutionRecord(identity, activityId, event);
        }
      },
      activity: (identity, id) => identity.environmentId === environment.environmentId
        ? learning!.open(identity, id) : connectedSchool().openActivity(identity, id),
      confirmsCourseUpgrade: async (current, previous) => {
        const proof = { currentDigest: canonicalDigest([current.target, current.course]),
          previousReleaseId: previous.releaseId, previousDigest: canonicalDigest(previous) };
        const owner = current.identity.environmentId === environment.environmentId ? learning : connectedSchool();
        return owner?.confirmsCourseUpgrade(current.identity, current.activityId, proof) ?? false;
      },
      migratedActivity: async (identity, id) => learning?.studyCopies.sourceActivity(identity, id) ?? null,
      sourceFile: async (identity, id, contentId) => {
        if (identity.environmentId === environment.environmentId) return learning!.works.content(identity, id, contentId);
        const source = await connectedSchool().querySource(identity);
        if (!source.learning.works) throw new StorageError('unavailable');
        return workFileSchema.omit({ name: true }).parse(await source.learning.works.content(identity, id, contentId));
      },
      ...(native ? { native } : {}),
    }) : undefined;
    const nativeChannel = data && enabled.has('learning-data') && enabled.has('tool-execution')
      && !configuration.deployment && environment.profile === 'school' ? createNativeChannel(data.storage, {
      installationActive: async installationId => !await isInstallationRetired(root, installationId),
      authenticate: (token, connectionId) => spaces.authenticateConnection(token, connectionId),
      authorizeConnection: (identity, connectionId) => spaces.authorizeConnection(identity, connectionId),
      authorize: (identity, activityId) => learning!.open(identity, activityId),
      assertAgentDispatch: async (identity, activityId, association) => {
        try { await assertWorkspaceCommand(identity, activityId, association); }
        catch (error) {
          // A registered background operation may be claimed after its dispatch Step closed.
          if (!(error instanceof StorageError) || error.code !== 'stale-generation') throw error;
          await workspaceAuthority.assertTaskDispatch(identity, activityId, association);
        }
      },
    }) : undefined;
    const agent = retained('teaching-agent') ? await owner('teaching-agent', agentServiceMigrations) : undefined;
    const deviceExecutions = independentExecution ? createExecutionRouting({ local: independentExecution.executions,
      call: async (identity, activityId, args) => {
        if (!directory) throw new StorageError('unavailable');
        const session = (await directory.list(identity)).find(item => item.workspace?.activityId === activityId);
        if (!session) throw new StorageError('forbidden');
        const dependencies = await connectedSchool().dependenciesForSession(identity, session.sessionId);
        const request = executionRoutingRequestSchema.parse({ ...z.record(z.string(), z.unknown()).parse(args[1]), method: args[0] });
        const invoke = async () => {
          const owner = dependencies.learning.executions;
          if (request.method === 'read') return owner.read(identity, activityId, request.requestId);
          if (request.method === 'artifact') return owner.artifact(identity, activityId, request.requestId);
          if (request.method === 'controlReceipt') return owner.controlReceipt(identity, activityId, request.requestId, request.controlId);
          const scope = { ...request.context, assertDispatch: async () => {
            if ('dispatchAuthorized' in request && request.dispatchAuthorized) return assertWorkspaceCommand(identity, activityId, request.context);
            throw new StorageError('forbidden');
          } };
          if (request.method === 'agent.dispatch') return owner.agent.dispatch(identity, activityId, scope, request.action);
          if (request.method === 'agent.control') return owner.agent.control(identity, activityId, scope, request.requestId, request.control);
          if (request.method === 'agent.read') return owner.agent.read(identity, activityId, scope, request.requestId);
          if (request.method === 'agent.original') return owner.agent.original(identity, activityId, scope, request.requestId);
          if (request.method === 'agent.status') return owner.agent.status(identity, activityId, scope, request.requestId);
          if (request.method === 'agent.cleanupStatus') return owner.agent.cleanupStatus(identity, activityId, scope, request.requestId);
          return owner.agent.cleanup(identity, activityId, scope, request.requestId, request.stop);
        };
        const permit = sessionAuthority.getStore();
        return permit ? dependencies.withAuthority(permit, invoke) : invoke();
      } }) : undefined;
    const workspaceAuthority = createWorkspaceAgentAuthority({
      async sessions(identity) { if (!directory) throw new StorageError('unavailable'); return directory.list(identity); },
      agent: sessionRuntimeFor, activity: (identity, activityId) => workspaceOpen(identity, activityId),
    });
    const assertWorkspaceCommand = workspaceAuthority.assertDispatch;
    async function assertSessionModel(identity: SpaceIdentity, permit: AgentDispatchPermit, attemptId: string) {
      if (permit.operationId !== attemptId) throw new StorageError('forbidden');
      // Each provider admission/dispatch check gets a fresh school decision.
      return withTeacherCatalogRead(() => assertSessionPermit(identity, permit));
    }
    async function assertSessionPermit(identity: SpaceIdentity, permit: AgentDispatchPermit) {
      if (!directory) throw new StorageError('forbidden');
      const session = await directory.read(identity, permit.sessionId);
      if (session.workspace) {
        const activity = await workspaceOpen(identity, session.workspace.activityId);
        if (activity.status !== 'open' || activity.course?.helpPolicy?.questions === 'disabled') throw new StorageError('forbidden');
      }
      const port = sessionAgent ? await sessionAgent.agent(identity, session.sessionId)
        : createAgentSessionClient(createAgentConnection(root, session.owner.connectionId, agentSessionsCapability, session.owner.target));
      await port.assertDispatch(identity, permit);
    }
    const receivers = [...(actions.receivers ?? [])];
    const assertArtifactAdoption = workspaceAuthority.assertArtifactAdoption;
    learning = data && enabled.has('learning-data') ? createLearningData(data.storage, spaces, courses,
      { ...actions, receivers }, executionModule ? undefined : native, executionModule ? undefined : nativeChannel, assertArtifactAdoption,
      pdfIndexHooks, environment.profile === 'local') : undefined;
    const profiles = environment.profile === 'local' && !isolatedAtStartup ? learning?.studentProfiles : undefined;
    const profileAnalyzer = profiles && models ? createStudentProfileAnalyzer(profiles, {
      personal: spaces.readPersonal, model: (identity, setting) => profileModel(models, identity, setting),
    }) : undefined;
    const profileMarkdown = profiles ? createLearningMarkdownFiles(root, profiles) : undefined;
    let nextProfileRecovery = 0, profileRecovery: Promise<void> | undefined;
    const dataDescriptor = data ? environment.services.find(item => item.serviceId === data.storage.owner.serviceId)! : undefined;
    const sourceAuthority = dataDescriptor ? createConnectionAuthority({ root, service: { ...dataDescriptor,
      capabilities: [agentDependenciesCapability] }, handlers: {} }) : undefined;
    let modelDispatchOpen = !isolatedAtStartup;
    const paired = model && models ? createPairedLearningModels(model.storage, models, {
      authorize: spaces.authorize,
      authorizeBinding: async (identity, binding) => { await spaces.authorizeConnection(identity, binding.connectionId); },
      recipientSuccessions: createModelRecipientRecovery(root, environment.services[0]!, async (identity, connectionId) => {
        await spaces.authorizeConnection(identity, connectionId);
      }),
      async authorizeOrigin(identity, origin, request) {
        await spaces.authorize(identity);
        if (origin.formatVersion !== 3) throw new StorageError('incompatible');
        if (!sourceAuthority || !directory) throw new StorageError('unavailable');
        try { await sourceAuthority.assertSourceAuthorized({ sourceEnvironmentId: origin.service.environmentId,
          sourceServiceId: origin.service.serviceId, sourceInstallationId: origin.installationId, grantId: origin.grantId }, 'agent.dependencies.v2'); }
        catch { throw new StorageError('forbidden'); }
        const session = await directory.read(identity, origin.sessionId), fixed = session.owner;
        if (fixed.target.environmentId !== origin.service.environmentId || fixed.target.serviceId !== origin.service.serviceId
          || !await matchesInstallation(fixed, origin.installationId)) throw new StorageError('forbidden');
        const read = ['selection.read', 'selection.snapshot', 'selection.resolve', 'selection.pinned', 'selection.pin', 'segments.read',
          'segments.create', 'segments.settle', 'segments.close', 'checks.read', 'checks.progress', 'checks.summary',
          'checks.requestPayload', 'checks.capacity', 'images.read', 'checks.cancel'].includes(request.operation);
        const attached = request.operation === 'images.upload' && origin.segmentId
          ? modelImageInputSchema.parse(request.args[0]).attachmentScope : undefined;
        const scope = session.workspace ? { kind: 'workspace', activityId: session.workspace.activityId }
          : { kind: 'session', sessionId: session.sessionId };
        const sessionAttachment = attached && canonicalDigest(attached) === canonicalDigest(scope);
        if (!read && !sessionAttachment) {
          if (!origin.authority || origin.authority.sessionId !== session.sessionId) throw new StorageError('forbidden');
          await assertSessionPermit(identity, origin.authority);
        }
        if (request.operation === 'checks.receive' || request.operation === 'checks.dispatch') {
          if (!origin.authority) throw new StorageError('forbidden');
          const attemptId = request.operation === 'checks.receive' ? (request.args[0] as { attemptId: string }).attemptId : String(request.args[0]);
          await assertSessionModel(identity, origin.authority, attemptId);
        }
      },
      assertWritable() { if (!modelDispatchOpen) throw new StorageError('maintenance'); },
    }) : undefined;
    const localModelService = models ? createLearningModelService(models, spaces.authorize) : undefined;
    function modelsForPeer(identity: SpaceIdentity, session: AgentSession, source: Readonly<ChunkConnectionSource>, call: Readonly<AgentDependencyCall>) {
      if (!models || !localModelService) throw new StorageError('unavailable');
      return createLearningModelClient(async request => {
        // Draft uploads belong to the learning subject, before a model segment is selected.
        if (identity.kind !== 'school' || !paired || request.operation === 'images.readAttachment') return localModelService(request);
        if (!source.sourceInstallationId) throw new StorageError('forbidden');
        const read = ['selection.read', 'selection.snapshot', 'selection.resolve', 'selection.pinned', 'selection.pin', 'segments.read',
          'segments.create', 'segments.settle', 'segments.close', 'checks.read', 'checks.progress', 'checks.summary',
          'checks.requestPayload', 'checks.capacity', 'images.read'].includes(request.operation);
        const stable = { request, source: { environmentId: source.sourceEnvironmentId, serviceId: source.sourceServiceId,
          installationId: source.sourceInstallationId, grantId: source.grantId }, sessionId: session.sessionId };
        const authority = 'permit' in call ? call.permit : undefined;
        const segmentId = request.operation === 'images.upload' && typeof request.args[1] === 'string' ? request.args[1] : undefined;
        const origin: PairedModelOrigin = { formatVersion: 3, operationId: read ? randomUUID() : operationId('agent-paired-model:' + canonicalDigest(stable)),
          service: { environmentId: source.sourceEnvironmentId, serviceId: source.sourceServiceId },
          installationId: source.sourceInstallationId, grantId: source.grantId, sessionId: session.sessionId,
          ...(authority ? { authority } : {}), ...(segmentId ? { segmentId } : {}) };
        return paired.request(request, origin);
      });
    }
    async function authorizeSessionIdentity(identity: SpaceIdentity) {
      if (identity.environmentId === environment.environmentId) await spaces.authorize(identity);
      else {
        if (!client) throw new StorageError('forbidden');
        await (schoolClient ?? client).authorizeModel(identity);
      }
    }
    const deviceOcr = process.env.XUNJIE_BUNDLED_OCR !== '0' && environment.profile === 'local' && learning
      && process.platform === 'win32' && process.arch === 'x64'
      ? (await import('./ocr-component/installer.js')).createOcrInstaller(context.ocr) : undefined;
    const workspaceOpen = (identity: SpaceIdentity, activityId: string) => identity.environmentId === environment.environmentId
      ? learning!.open(identity, activityId) : connectedSchool().openActivity(identity, activityId);
    async function resolveSessionOwner(identity: SpaceIdentity, scenario?: AgentSession['scenario']): Promise<AgentSession['owner']> {

        const teacherScene = scenario === 'teacher-assistant' || scenario === 'teacher-home-assistant';
        const selected = !teacherScene && identity.environmentId === environment.environmentId
          ? await agentBindings.read(identity) : null;
        if (selected) {
          if (agent && selected.target.environmentId === agent.storage.owner.environmentId && selected.target.serviceId === agent.storage.owner.serviceId)
            return { ...selected, target: { ...selected.target, capabilities: [...new Set([...selected.target.capabilities, agentSessionsCapability])] } };
          if (!selected.target.capabilities.includes(agentSessionsCapability)) throw new StorageError('incompatible');
          return selected;
        }
        if (!agent || !enabled.has('teaching-agent')) throw new StorageError('unavailable');
        const descriptor = environment.services.find(item => item.serviceId === agent.storage.owner.serviceId)!;
        return { version: 1, connectionId: agent.storage.owner.serviceId, installationId: environment.installationId,
          target: { ...descriptor, capabilities: [...new Set([...descriptor.capabilities, agentSessionsCapability])] } };
    }
    const isBoundTeacher = (identity: SpaceIdentity) => identity.kind === 'school' && identity.environmentId !== environment.environmentId;
    /** 一个教师请求里只向学校读一次目录：鉴权与业务读取共用同一份在途结果。 */
    async function readSchoolTeacherCatalog(identity: SpaceIdentity) {
      const scope = teacherCatalogReads.getStore();
      if (!scope?.open) return connectedSchool().teacherCatalog(identity);
      const key = [identity.environmentId, identity.spaceId, identity.principalId].join('.');
      let pending = scope.reads.get(key);
      if (!pending) {
        pending = connectedSchool().teacherCatalog(identity);
        scope.reads.set(key, pending);
      }
      return pending;
    }
    async function authorizeTeacher(identity: SpaceIdentity) {
      if (identity.kind !== 'school') throw new StorageError('forbidden');
      if (isBoundTeacher(identity)) return readSchoolTeacherCatalog(identity);
      if (!await spaces.hasMemberPermission(identity, 'course.manage')) throw new StorageError('forbidden');
      return undefined;
    }
    async function authorizeTeacherCourse(identity: SpaceIdentity, courseId: string) {
      if (!agent || !models || !enabled.has('teaching-agent') || !enabled.has('model-connection') || !enabled.has('learning-data'))
        throw new StorageError('unavailable');
      await (teacherWorkspace ? teacherWorkspace.authorize(identity, courseId) : authorizeTeacherCourseAuthority(identity, courseId));
    }
    async function authorizeTeacherCourseAuthority(identity: SpaceIdentity, courseId: string) {
      const catalog = await authorizeTeacher(identity);
      if (catalog) {
        if (!catalog.courses.some(course => course.courseId === courseId)) throw new StorageError('forbidden');
        return;
      }
      if (!await courses.courseInSchool(identity, courseId)) throw new StorageError('forbidden');
      if (!await courses.teacherPublications.teaches(identity, courseId)
        && !(await teacherCourseGrants(root, identity)).has(courseId)) throw new StorageError('forbidden');
    }
    const localDirectory = data ? createAgentSessions(data.storage, { authorize: authorizeSessionIdentity,
      openActivity: workspaceOpen, resolveOwner: resolveSessionOwner, authorizeTeacherCourse }) : undefined;
    async function directoryFor(identity: SpaceIdentity): Promise<AgentSessionDirectory> {
      if (identity.environmentId === environment.environmentId) {
        if (!localDirectory) throw new StorageError('unavailable');
        return localDirectory;
      }
      const source = await connectedSchool().querySource(identity);
      if (localDirectory && data && source.target.environmentId === data.storage.owner.environmentId && source.target.serviceId === data.storage.owner.serviceId)
        return localDirectory;
      return connectedSchool().sessionDirectory(identity);
    }
    async function directoryForSession(identity: SpaceIdentity, sessionId: string) {
      if (isBoundTeacher(identity) && localDirectory) {
        const session = await localDirectory.readForInspection(sessionId).catch(error => {
          if (error instanceof StorageError && error.code === 'missing') return null;
          throw error;
        });
        if ((session?.scenario === 'teacher-assistant' || session?.scenario === 'teacher-home-assistant')
          && sameAgentSubject(session.identity, identity)) return localDirectory;
      }
      return directoryFor(identity);
    }
    const directory: AgentSessionDirectory | undefined = localDirectory || client && agent ? {
      async create(identity, input) {
        if ((input.scenario === 'teacher-assistant' || input.scenario === 'teacher-home-assistant') && localDirectory)
          return localDirectory.create(identity, input);
        return (await directoryFor(identity)).create(identity, input);
      },
      read: async (identity, id) => (await directoryForSession(identity, id)).read(identity, id),
      list: async identity => (await directoryFor(identity)).list(identity),
      update: async (identity, input) => (await directoryForSession(identity, input.sessionId)).update(identity, input),
      markReady: async (identity, input) => (await directoryForSession(identity, input.sessionId)).markReady(identity, input),
    } : undefined;
    if (data && deviceOcr && learning) {
      const openIndexWorkspace = (who: SpaceIdentity, id: string) => who.environmentId === environment.environmentId
        ? learning!.open(who, id) : connectedSchool().openDeviceStudy(who, id);
      const indexSessions = createAgentSessions(data.storage, {
        async authorize(who) {
          if (who.environmentId === environment.environmentId) await spaces.authorize(who);
          else await connectedSchool().authorizeDeviceStudy(who);
        },
        openActivity: openIndexWorkspace, resolveOwner: resolveSessionOwner,
      });
      deviceIndex = createDevicePdfIndex(data.storage, {
        temporaryDirectory: join(root, 'temporary', 'pdf-index'), runtime: deviceOcr.runtime, writable: async () => !await readOnly(),
        openScope: (who, scope) => scope.kind === 'workspace'
          ? openIndexWorkspace(who, scope.activityId) : indexSessions.read(who, scope.sessionId),
        async prepareScope({ identity, scope }) {
          if (scope.kind === 'workspace' && identity.environmentId !== environment.environmentId)
            await connectedSchool().openDeviceStudy(identity, scope.activityId, true);
        },
      });
      deviceOcr.onReady(() => deviceIndex?.wake());
    }
    if (environment.profile === 'local' && !isolatedAtStartup && enabled.has('learning-data') && enabled.has('model-connection')
      && data && learning && models) {
      materialIndex = createWorkspaceMaterialIndex(data.storage, {
        writable: async () => !await readOnly(), temporaryDirectory: join(root, 'temporary', 'material-index'),
        owner: async who => who.environmentId !== environment.environmentId ? connectedSchool().workspaceIndexOwner(who)
          : { open: learning!.open, materials: learning!.materials, pdf: learning!.pdf, readMaterial: courses.readMaterial },
        model: async () => workspaceEmbedding(models, await spaces.readPersonal()),
        ...(deviceOcr ? { async ocr() {
          const engine = await deviceOcr.runtime();
          if (!engine) deviceOcr.prepare();
          return engine;
        } } : {}),
      });
      deviceOcr?.onReady(materialIndex.wake);
    }
    const sessionMaterials = data && directory ? createSessionMaterials(data.storage, { courses,
      ...(pdfIndexHooks ? { pdfIndexNotice: indexNotice, pdfIndexLookup: indexLookup } : {}),
      openScope: (identity, scope) => scope.kind === 'session' ? directory.read(identity, scope.sessionId) : workspaceOpen(identity, scope.activityId),
    }) : undefined;
    const sessionSkills = data && directory ? createSkills(data.storage, { authorize: authorizeSessionIdentity,
      activity: workspaceOpen, session: directory.read,
      async assertWritable() { if (!enabled.has('learning-data') || await readOnly()) throw new StorageError('maintenance'); },
      async personalOwners(identity) {
        if (environment.profile === 'school' || identity.kind === 'school' && identity.environmentId === environment.environmentId) return [identity];
        const personal = await spaces.readPersonal().catch(() => null);
        const connected = client ? await (schoolClient ?? client).list({ rememberCleanup: false }).catch(() => []) : [];
        return [identity, ...(personal ? [personal] : []), ...connected.map(item => item.identity)];
      },
    }) : undefined;
    async function desktopSkills(identity: SpaceIdentity) {
      if (!sessionSkills) throw new StorageError('unavailable');
      if (!desktopFiles || await readOnly()) return sessionSkills;
      const publish = async (ref: TeachingSkillReference) => {
        const { fixed, files } = await sessionSkills.publishLibraryVersion(identity, ref);
        await desktopFiles.package(identity, '技能', fixed.skillId, String(fixed.version), fixed.metadata.name, files);
      };
      return { ...sessionSkills,
        async list(...args: Parameters<typeof sessionSkills.list>) {
          const result = await sessionSkills.list(...args);
          for (const item of result.skills) if (item.origin === 'personal') await publish(item).catch(() => {});
          return result;
        },
        async import(...args: Parameters<typeof sessionSkills.import>) {
          const result = await sessionSkills.import(...args);
          await publish(result).catch(() => {});
          return result;
        },
        async document(...args: Parameters<typeof sessionSkills.document>) {
          const result = await sessionSkills.document(...args);
          await publish(args[1]).catch(() => {});
          return result;
        },
      };
    }
    const personalProjects = data && learning ? createPersonalProjects(data.storage, { authorize: spaces.authorize, learning }) : undefined;
    async function projectWorkspaceRequest(identity: SpaceIdentity, activityId: string, target: import('@xunjie/contracts/spaces').LearningTarget) {
      if (identity.kind !== 'personal' || !personalProjects) return undefined;
      const project = await personalProjects.readForActivity(identity, activityId);
      if (!project) return undefined;
      if (canonicalDigest(project.target) !== canonicalDigest(target)) throw new StorageError('identity-conflict');
      return { requestId: operationId('personal-project-session:' + project.operationId), sessionId: project.workspaceSessionId,
        scenario: 'workspace-assistant' as const, workspace: { activityId, target }, title: project.content.title };
    }
    async function conversationSnapshot(identity: SpaceIdentity, session: AgentSession) {
      if (session.deleted || session.state !== 'ready') throw new StorageError('missing');
      const activity = session.workspace ? await workspaceOpen(identity, session.workspace.activityId) : undefined;
      const provenance = activity ? { activity: { activityId: activity.activityId, target: activity.target }, ...(activity.course ? { course: {
        courseId: activity.course.courseId, courseName: activity.course.courseName, taskId: activity.course.taskId, taskTitle: activity.course.taskTitle,
        releaseId: activity.course.releaseId, contentDigest: activity.course.contentDigest, helpPolicy: activity.course.helpPolicy,
      } } : {}) } : undefined;
      const port = await sessionRuntimeFor(session), conversation = await port.conversation(identity, session.sessionId);
      if (conversation.sessionId !== session.sessionId) throw new StorageError('identity-conflict');
      const owner = { environmentId: session.owner.target.environmentId, serviceId: session.owner.target.serviceId, version: 1 as const };
      return { conversation, activity, provenance, owner, version: learningObjectVersion({ conversation, provenance }) };
    }
    async function captureProfileConversation(session: AgentSession, conversation: AgentConversation, activityId = session.workspace?.activityId) {
      if (!profiles || session.scenario === 'teacher-assistant' || session.owner.target.environmentId !== environment.environmentId) return;
      const activity = activityId ? await workspaceOpen(session.identity, activityId) : undefined;
      if (activity && (!data || activity.target.environmentId !== data.storage.owner.environmentId
        || activity.target.serviceId !== data.storage.owner.serviceId)) return;
      const personal = await spaces.readPersonal();
      await recordProfileConversation(profiles, session, conversation, activity,
        personal && await profiles.settings(personal, 'preferences') ? personal : null);
      profileAnalyzer?.wake();
    }
    async function conversationEntry(identity: SpaceIdentity, session: AgentSession): Promise<OwnerConversation> {
      const { conversation, provenance, owner, version } = await conversationSnapshot(identity, session);
      const text = conversation.messages.map(message => `${message.role}: ${message.text}`).join('\n');
      return { objectId: session.sessionId, owner, version, title: session.title ?? text.slice(0, 80), text,
        ...(provenance ? { provenance } : {}) };
    }
    function conversationProvider(workspacesOnly = false): OwnerConversationRead {
      return { owner: { ...(agent ?? data)!.storage.owner, version: 1 },
        async list(identity) {
          if (!directory) throw new StorageError('unavailable');
          const entries = [];
          for (const session of await directory.list(identity)) {
            if (session.deleted || session.state !== 'ready' || workspacesOnly && session.scenario !== 'workspace-assistant') continue;
            entries.push(await conversationEntry(identity, session));
          }
          return { entries, nextCursor: null };
        },
        async read(identity, objectId, version) {
          if (!directory) throw new StorageError('unavailable');
          const session = await directory.read(identity, objectId);
          if (workspacesOnly && session.scenario !== 'workspace-assistant') throw new StorageError('forbidden');
          const entry = await conversationEntry(identity, session);
          if (entry.version !== version) throw new StorageError('conflict');
          return entry;
        },
      };
    }
    async function localQuerySource(identity: SpaceIdentity, sourceId: string): Promise<LearningQuerySource> {
      if (!data || !learning || !personalProjects) throw new StorageError('unavailable');
      await authorizeSessionIdentity(identity);
      return { sourceId, identity, target: { ...data.storage.owner, version: 1 }, learning, personalProjects,
        courses: { owner: { ...space!.storage.owner, version: 1 }, listCourses: courses.listCourses,
          readRelease: courses.readRelease, readMaterial: courses.readMaterial },
        ownerConversationRead: conversationProvider() };
    }
    async function querySources(): Promise<LearningQuerySourceResult> {
      const personal = await spaces.readPersonal();
      if (!personal || !data || !learning || !personalProjects) throw new StorageError('unavailable');
      await spaces.authorize(personal);
      const owner = { ...data.storage.owner, version: 1 as const };
      const sources: LearningQuerySource[] = [{ sourceId: 'local-personal', identity: personal, target: owner, learning, personalProjects,
        courses: { owner: { ...space!.storage.owner, version: 1 }, listCourses: courses.listCourses,
          readRelease: courses.readRelease, readMaterial: courses.readMaterial },
        ownerConversationRead: conversationProvider(),
      }];
      const unavailable: LearningQuerySourceResult['unavailable'][number][] = [];
      for (const account of client ? await connectedSchool().list({ rememberCleanup: false }) : []) {
        try {
          const source = await connectedSchool().querySource(account.identity);
          const localOwner = source.target.environmentId === data.storage.owner.environmentId && source.target.serviceId === data.storage.owner.serviceId;
          // Shared schools without a service grant still authorize their student's workspace conversations on the session endpoint.
          sources.push({ ...source, ownerConversationRead: localOwner ? conversationProvider()
            : source.ownerConversationRead ?? conversationProvider(true) });
        }
        catch (error) {
          if (!(error instanceof StorageError)) throw error;
          for (const kind of ['activity', 'course', 'personal-project', 'work', 'record', 'conversation'] as const)
            unavailable.push({ sourceId: account.key, kind, code: error.code });
        }
      }
      return { sources, unavailable };
    }
    async function pdfReadingReceipt(requestId: string, fingerprint: string, write: boolean) {
      if (!data) throw new StorageError('unavailable');
      if (write) await data.storage.request({ requestId, fingerprint }, async () => true);
      return (await data.storage.receipt(requestId, fingerprint))?.result === true;
    }
    const learningQuery = createLearningQuery({ sources: querySources, pdfReadingReceipt });
    const historyScope = (session: AgentSession) => canonicalDigest([session.identity.environmentId,
      session.identity.spaceId, session.identity.principalId, session.identity.kind, session.sessionId, session.workspace, session.owner]);
    const workspaceHistory = environment.profile === 'local' && !isolatedAtStartup && enabled.has('learning-data') && enabled.has('model-connection')
      && data && directory && models ? createWorkspaceHistory(createWorkspaceHistoryIndex(data.storage), {
        async model() {
          const personal = await spaces.readPersonal();
          return personal && workspaceHistoryModel(models, personal);
        },
        async catalog() {
          const sources = await querySources();
          let partial = sources.unavailable.some(item => item.kind === 'conversation');
          const sessions: HistoryWorkspace[] = [];
          for (const source of sources.sources) {
            if (!source.ownerConversationRead) { partial = true; continue; }
            try {
              for (const session of await directory.list(source.identity)) {
                if (session.scenario !== 'workspace-assistant' || !session.workspace || session.deleted || session.state !== 'ready'
                  || !sameAgentSubject(session.identity, source.identity) || canonicalDigest(session.workspace.target) !== canonicalDigest(source.target)) continue;
                try {
                  const activity = await source.learning.open(source.identity, session.workspace.activityId);
                  if (activity.course?.helpPolicy.questions === 'disabled') continue;
                } catch (error) {
                  if (!(error instanceof StorageError && ['missing', 'forbidden'].includes(error.code))) partial = true;
                  continue;
                }
                sessions.push({ scope: historyScope(session), sourceId: source.sourceId, identity: source.identity, sessionId: session.sessionId });
              }
            } catch { partial = true; }
          }
          return { sessions, partial };
        },
        async read(workspace) {
          const { identity, sessionId, sourceId } = workspace;
          const session = await directory.read(identity, sessionId);
          if (session.scenario !== 'workspace-assistant' || !session.workspace || historyScope(session) !== workspace.scope) return null;
          const { conversation, activity, provenance, owner, version } = await conversationSnapshot(identity, session);
          if (!activity || !provenance || activity.course?.helpPolicy.questions === 'disabled') return null;
          const { name: _name, ...subject } = identity;
          return { conversation, helpPolicy: provenance.course?.helpPolicy, title: (session.title ?? activity.course?.taskTitle ?? activity.goal).slice(0, 200),
            activityId: activity.activityId, reference: { sourceId, identity: subject, owner, kind: 'conversation',
              objectId: sessionId, version, provenanceDigest: learningObjectVersion(provenance) } };
        },
      }) : undefined;
    async function locateWorkspaceMessage(identity: SpaceIdentity, sourceId: string, input: unknown) {
      const fixed = workspaceMessageSourceSchema.parse(input), ref = fixed.reference;
      if (!directory || ref.sourceId !== sourceId || !sameAgentSubject(identity, { ...ref.identity, name: identity.name }))
        throw new StorageError('forbidden');
      const source = sourceId === 'local-personal' ? await localQuerySource(identity, sourceId) : await connectedSchool().querySource(identity);
      const session = await directory.read(identity, ref.objectId);
      if (source.sourceId !== sourceId || session.scenario !== 'workspace-assistant' || session.workspace?.activityId !== fixed.activityId
        || canonicalDigest(source.target) !== canonicalDigest(session.workspace.target)) throw new StorageError('forbidden');
      const { activity, owner, provenance, conversation } = await conversationSnapshot(identity, session);
      if (!activity || !provenance || activity.course?.helpPolicy.questions === 'disabled'
        || canonicalDigest(owner) !== canonicalDigest(ref.owner) || ref.provenanceDigest !== learningObjectVersion(provenance))
        throw new StorageError('forbidden');
      // Appending turns may change the conversation version. Only the original message and passage must still match.
      const position = conversation.messages.findIndex(message => message.messageId === fixed.messageId && message.role === fixed.role
        && message.text.slice(fixed.offset, fixed.offset + fixed.quote.length) === fixed.quote);
      if (position < 0) throw new StorageError('missing');
      return { position };
    }
    async function readCoursePdfCitation(identity: SpaceIdentity, input: unknown) {
      const fixed = coursePdfCitationSourceSchema.parse(input);
      const source = identity.environmentId === environment.environmentId
        ? await localQuerySource(identity, fixed.reference.sourceId) : await connectedSchool().querySource(identity);
      const query = createLearningQuery({ sources: async () => [source], pdfReadingReceipt });
      const detail = await query.readLearning({ reference: fixed.reference, page: fixed.page,
        readingId: fixed.readingId, range: fixed.range });
      if (!detail.pdf) throw new StorageError(detail.missing.includes('pdf-out-of-range') ? 'missing' : 'unavailable');
      return detail.pdf;
    }
    async function verifyTeacherAttachment(session: AgentSession, item: TeacherAttachment) {
      if (!sessionMaterials || item.scope.sessionId !== session.sessionId || session.deleted) throw new StorageError('forbidden');
      if (item.kind === 'pdf') {
        const fixed = await sessionMaterials.pdf.document(session.identity, item.scope, item.objectId);
        if (fixed.requestId !== item.requestId || fixed.sha256 !== item.sha256 || item.version !== item.sha256)
          throw new StorageError('forbidden');
      } else {
        const fixed = await sessionMaterials.personal.material(session.identity, item.scope, item.objectId);
        if (fixed.removedAt || fixed.requestId !== item.requestId ||
          !fixed.versions.some(version => version.version === item.version && version.sha256 === item.sha256))
          throw new StorageError('forbidden');
      }
    }
    async function delegateTeacherDesign(identity: SpaceIdentity, courseId: string, value: unknown) {
      await authorizeTeacherCourseAuthority(identity, courseId);
      const command = teacherDesignCommandSchema.parse(value);
      const verify = async ({ attachment }: { attachment: TeacherAttachment }) => {
        if (!directory) throw new StorageError('unavailable');
        const session = await directory.read(identity, attachment.scope.sessionId);
        if (session.scenario !== 'teacher-assistant' || session.courseId !== courseId) throw new StorageError('forbidden');
        await verifyTeacherAttachment(session, attachment);
      };
      if (!isBoundTeacher(identity)) {
        if (command.action === 'courseReview' || command.action === 'reviewSubmissions' || command.action === 'reviewAttachment' || command.action === 'sendFeedback') {
          if (!learning) throw new StorageError('unavailable');
          const [catalog, publications, students] = await Promise.all([courses.listTeacherCourses(identity),
            courses.teacherPublications.publishedReleaseIds(identity, courseId), courses.teacherPublications.roster(identity, courseId)]);
          const course = courseCatalogSchema.parse(catalog).courses.find(item => item.courseId === courseId);
          const catalogReleases = course?.tasks.flatMap(task => task.releases.map(release => release.releaseId)) ?? [];
          const releaseIds = [...new Set([...publications, ...catalogReleases])];
          const studentIds = students.map(student => student.principalId);
          if (command.action === 'courseReview') {
            const receipts = await learning.schoolDeliveries.courseReviewReceipts(identity, courseId, releaseIds, studentIds);
            return courseReviewSummarySchema.parse({ students, receipts });
          }
          if (command.action === 'reviewAttachment')
            return learning.schoolDeliveries.reviewAttachment(identity, courseId, releaseIds, studentIds, command);
          if (command.action === 'sendFeedback')
            return learning.schoolDeliveries.sendFeedback(identity, courseId, releaseIds, studentIds, command);
          const rows = await learning.schoolDeliveries.reviewSubmissions(identity, courseId, releaseIds, studentIds);
          const names = new Map(students.map(student => [student.principalId, student.name]));
          return teacherReviewListSchema.parse({ submissions: rows.map(({ receipt, attachments, feedback }) => ({
            submissionId: receipt.submissionId, taskId: receipt.course.taskId, studentId: receipt.scope.principalId,
            studentName: names.get(receipt.scope.principalId) ?? '学生', submittedAt: receipt.receivedAt, attachments,
            releaseId: receipt.course.releaseId, late: receipt.late === true, feedback,
          })) });
        }
        if (command.action === 'submissionReceipts') {
          if (!learning) throw new StorageError('unavailable');
          const release = await courses.teacherPublished(identity, courseId, async () => {}).release(command.releaseId);
          const settings = await courses.teacherPublications.settings(release.releaseId);
          if (!settings) return { receipts: [] };
          if (settings.teacherId !== identity.principalId) throw new StorageError('forbidden');
          const receipts = await learning.schoolDeliveries.teacherTaskReceipts(identity, courseId, release.taskId);
          const names = await courses.teacherPublications.names(identity, [...new Set(receipts.map(item => item.scope.principalId))]);
          return { receipts: receipts.map(item => ({ submissionId: item.submissionId, releaseId: item.course.releaseId,
            studentName: names.get(item.scope.principalId) ?? '学生', receivedAt: item.receivedAt, late: item.late ?? false })) };
        }
        return courses.teacherDesign(identity, courseId, command, verify);
      }
      const evidence = command.action === 'propose' ? command.proposal.evidence : command.action === 'recordConflict' ? command.evidence
        : command.action === 'adopt' ? teacherDesignProposalSchema.parse(await connectedSchool().teacherDesign(identity, courseId,
          { action: 'proposal', proposalId: command.proposalId })).proposal.evidence : [];
      // Private device attachments can inform chat, but the school cannot verify them as persisted evidence.
      if (evidence.some(source => 'kind' in source)) throw new StorageError('forbidden');
      return connectedSchool().teacherDesign(identity, courseId, command);
    }
    async function verifyTeacherWorkspaceEvidence(identity: SpaceIdentity, courseId: string,
      evidence: z.infer<typeof teacherDesignProposalSchema>['proposal']['evidence']) {
      for (const source of evidence) {
        if ('kind' in source) {
          if (!directory) throw new StorageError('unavailable');
          const session = await directory.read(identity, source.attachment.scope.sessionId);
          if (session.scenario !== 'teacher-assistant' || session.courseId !== courseId) throw new StorageError('forbidden');
          await verifyTeacherAttachment(session, source.attachment);
          continue;
        }
        const release = await (isBoundTeacher(identity)
          ? connectedSchool().teacherPublished(identity, courseId).release(source.releaseId)
          : courses.teacherPublished(identity, courseId, async () => {}).release(source.releaseId));
        if (release.taskId !== source.taskId) throw new StorageError('invalid');
        if (source.materialId && !release.materials.some(material => material.materialId === source.materialId))
          throw new StorageError('missing');
      }
    }
    async function teacherWorkspaceCatalog(identity: SpaceIdentity) {
      return courseCatalogSchema.parse(isBoundTeacher(identity)
        ? await readSchoolTeacherCatalog(identity)
        : await courses.listTeacherCourses(identity));
    }
    async function teacherDesign(identity: SpaceIdentity, courseId: string, value: unknown) {
      const action = (value as { action?: unknown } | null)?.action;
      if (action === 'importSessionMaterial' || action === 'createWithSessionMaterials' || action === 'saveWithSessionMaterials') {
        const originalBytes = sessionMaterials?.personal.originalBytes;
        if (!teacherWorkspace || !directory || !sessionMaterials || !originalBytes) throw new StorageError('unavailable');
        const load = async (source: TeacherAttachment) => {
          const session = await directory.read(identity, source.scope.sessionId);
          if (session.scenario !== 'teacher-assistant' || session.courseId !== courseId) throw new StorageError('forbidden');
          await verifyTeacherAttachment(session, source);
          return source.kind === 'pdf'
            ? sessionMaterials.pdf.original(identity, source.scope, source.objectId).then(({ document, bytes }) =>
              ({ title: document.name, mediaType: 'application/pdf', sha256: document.sha256, bytes }))
            : originalBytes(identity, source.scope, source.objectId, Number(source.version))
              .then(({ version, bytes }) => ({ title: version.name, mediaType: version.mediaType, sha256: version.sha256, bytes }));
        };
        return action === 'importSessionMaterial'
          ? teacherWorkspace.importSessionMaterial(identity, courseId, teacherSessionMaterialImportSchema.parse(value), load)
          : teacherWorkspace.saveWithSessionMaterials(identity, courseId, teacherSessionMaterialSaveSchema.parse(value), load);
      }
      const command = teacherDesignCommandSchema.parse(value);
      const execute = (input: unknown) => teacherWorkspace ? teacherWorkspace.execute(identity, courseId, input) : delegateTeacherDesign(identity, courseId, input);
      if (command.action !== 'tryActivities') {
        const result = await execute(command);
        if (desktopFiles && teacherWorkspace && (command.action === 'uploadMaterial' || command.action === 'uploadChunk' && command.complete)) {
          const uploadId = command.action === 'uploadChunk' ? command.uploadId : command.requestId;
          await teacherWorkspace.exposeDraftUpload(identity, courseId, command.draftId, uploadId).then(path =>
            desktopFiles.original(identity, '资料库', uploadId, command.title, path)).catch(() => {});
        }
        return result;
      }
      const draft = teacherDraftSchema.parse(await execute({ action: 'read', draftId: command.draftId, revision: command.revision }));
      const tools = draft.fields.activityTools;
      if (!tools?.length) throw new StorageError('invalid');
      const components = await Promise.all(tools.map(async tool => {
        const { manifest } = componentImportSchema.parse(await execute({ action: 'readActivityComponent', tool }));
        return { key: tool.key, definition: { manifest, digest: createHash('sha256').update(JSON.stringify(manifest)).digest('hex') },
          configuration: { title: tool.title, placement: tool.placement, ...(tool.parameters ? { parameters: tool.parameters } : {}) }, materialIds: [] };
      }));
      const preview = { courseId, draftId: draft.draftId, revision: draft.revision, components,
        instructions: { taskContent: draft.fields.summary, requirements: draft.fields.requirements, objectives: draft.fields.objectives, checklist: draft.fields.checklist },
        sourceReleases: Object.fromEntries(tools.flatMap(tool => tool.sourceReleaseId ? [[tool.key, tool.sourceReleaseId]] : [])) };
      if (isBoundTeacher(identity)) return connectedSchool().createLessonPreview(identity, draft.fields.title, preview);
      if (!learning) throw new StorageError('unavailable');
      return learning.createLessonPreview(identity, draft.fields.title, preview);
    }
    const teacherComponentLibrary = data
      ? createTeacherComponentLibrary(data.storage, {
        authorize: authorizeTeacher,
        simulateAgent: simulateComponentAgentRun,
        readPreparationReports: (_identity, componentId, version) => courses.readComponentReportsByVersion(componentId, version),
        listDeployments: (_identity, definitionDigest) => courses.listComponentDeployments(definitionDigest),
      })
      : undefined;
    async function teacherLibrary(identity: SpaceIdentity, courseId: string, value: unknown) {
      if (!teacherWorkspace) throw new StorageError('unavailable');
      const command = teacherLibraryCommandSchema.parse(value);
      const result = await teacherWorkspace.library(identity, courseId, command);
      if (desktopFiles) {
        const upload = command.action === 'uploadChunk' && command.complete ? teacherLibraryUploadReplySchema.safeParse(result) : undefined;
        const list = command.action === 'list' ? teacherLibraryListSchema.safeParse(result) : undefined;
        const items = list?.success ? list.data.items.filter(item => item.source === 'manual' && item.kind === 'file')
          : upload?.success && upload.data.item ? [upload.data.item] : [];
        for (const item of items) await teacherWorkspace.exposeLibraryFile(identity, courseId, item.itemId, item.version)
          .then(path => desktopFiles.original(identity, '资料库', item.itemId + '/' + item.version, item.title, path)).catch(() => {});
      }
      return result;
    }
    async function readTeacherComponentLibrary(identity: SpaceIdentity, command: unknown) {
      if (!teacherComponentLibrary) throw new StorageError('unavailable');
      const result = await teacherComponentLibrary.execute(identity, command);
      if (desktopFiles) {
        const detail = teacherComponentDetailSchema.safeParse(result);
        const list = teacherComponentLibraryListSchema.safeParse(result);
        for (const item of detail.success ? [detail.data.item] : list.success ? list.data.items : []) {
          for (const version of item.versions) await teacherComponentLibrary.exposeVersion(identity, item.componentId, version.version)
            .then(({ manifest, files }) => desktopFiles.package(identity, '课程组件', item.componentId,
              String(version.version), item.title, files, manifest)).catch(() => {});
        }
      }
      return result;
    }
    if (data && learning) teacherWorkspace = createTeacherWorkspace(data.storage, {
      authorize: authorizeTeacherCourseAuthority,
      catalog: teacherWorkspaceCatalog,
      readRelease: async (identity, courseId, releaseId) => (isBoundTeacher(identity)
        ? connectedSchool().teacherPublished(identity, courseId).release(releaseId)
        : courses.teacherPublished(identity, courseId, async () => {}).release(releaseId)),
      readReleaseMaterial: async (identity, courseId, releaseId, materialId) => (isBoundTeacher(identity)
        ? connectedSchool().teacherPublished(identity, courseId).material(releaseId, materialId)
        : courses.teacherPublished(identity, courseId, async () => {}).material(releaseId, materialId)),
      readReleaseMaterialPart: async (identity, courseId, releaseId, materialId, offset) => (isBoundTeacher(identity)
        ? connectedSchool().teacherPublished(identity, courseId).materialPart(releaseId, materialId, offset)
        : courses.readTeacherMaterialPart(identity, courseId, releaseId, materialId, offset)),
      roster: async (identity, courseId) => z.array(z.object({ principalId: z.uuid(), name: z.string() }))
        .parse(await delegateTeacherDesign(identity, courseId, { action: 'roster' })),
      delegate: delegateTeacherDesign,
      verifyEvidence: verifyTeacherWorkspaceEvidence,
      ...(teacherComponentLibrary ? { componentLibrary: teacherComponentLibrary } : {}),
    });
    const experimentGrantKey = (identity: SpaceIdentity, sessionId: string, originRequestId: string | null,
      { activityId, requestId, executionRef, inputDigest, source }: z.infer<typeof experimentReferenceSchema>) =>
      canonicalDigest({ subject: [identity.environmentId, identity.spaceId, identity.principalId], sessionId, originRequestId,
        ref: { activityId, requestId, executionRef, inputDigest, source } });
    const experimentGrantId = (key: string) => operationId('agent-experiment-access:' + key);
    const experimentLoginKey = (identity: SpaceIdentity, sessionId: string, loginId: string,
      ref: z.infer<typeof experimentReferenceSchema>) => canonicalDigest({ experiment: experimentGrantKey(identity, sessionId, null, ref), loginId });
    async function authorizeExperimentInput(identity: SpaceIdentity, school: SpaceIdentity, loginId: string, input: AgentInput) {
      if (!data || !directory || identity.kind !== 'personal' || school.kind !== 'school'
        || school.environmentId !== environment.environmentId) return;
      const session = await directory.read(identity, input.sessionId);
      if (session.scenario !== 'student-assistant' || session.deleted || session.archived) throw new StorageError('forbidden');
      const refs = input.context.experimentReferences;
      for (const value of Array.isArray(refs) ? refs.slice(0, 4) : []) {
        const parsed = experimentReferenceSchema.safeParse(value);
        if (!parsed.success) continue;
        const fixed = parsed.data.source;
        if (fixed.kind !== 'component' || fixed.environmentId !== school.environmentId
          || fixed.spaceId !== school.spaceId || fixed.principalId !== school.principalId) continue;
        const key = experimentGrantKey(identity, input.sessionId, input.requestId, parsed.data);
        await data.storage.request({ requestId: experimentGrantId(key), fingerprint: key }, async () => ({ version: 1 }));
        const loginKey = experimentLoginKey(identity, input.sessionId, loginId, parsed.data);
        await data.storage.request({ requestId: experimentGrantId(loginKey), fingerprint: loginKey }, async () => ({ version: 1 }));
      }
    }
    async function readExperiment(identity: SpaceIdentity, sessionId: string, value: unknown, originRequestId?: string) {
      const ref = experimentReferenceSchema.parse(value);
      const fixed = ref.source;
      if (fixed.kind !== 'component' || fixed.origin !== 'execution-result' || fixed.activityId !== ref.activityId
        || fixed.requestId !== ref.requestId || fixed.executionRef !== ref.executionRef) throw new StorageError('invalid');
      const sameSubject = identity.environmentId === fixed.environmentId && identity.spaceId === fixed.spaceId
        && identity.principalId === fixed.principalId;
      let source: LearningQuerySource | undefined;
      if (sameSubject) source = await localQuerySource(identity, 'current-subject');
      else if (identity.kind === 'personal' && fixed.environmentId === environment.environmentId) {
        if (!originRequestId) throw new StorageError('forbidden');
        const key = experimentGrantKey(identity, sessionId, originRequestId, ref);
        if (!await data?.storage.receipt(experimentGrantId(key), key)) throw new StorageError('forbidden');
        const fixedIdentity = await spaces.lookup(fixed.spaceId, fixed.principalId);
        if (fixedIdentity.kind === 'school') {
          const logins = await spaces.activeSchoolSessions(fixedIdentity);
          let allowed = false;
          for (const loginId of logins) {
            const loginKey = experimentLoginKey(identity, sessionId, loginId, ref);
            if (await data?.storage.receipt(experimentGrantId(loginKey), loginKey)) { allowed = true; break; }
          }
          if (!allowed) throw new StorageError('forbidden');
          source = await localQuerySource(fixedIdentity, 'fixed-subject');
        }
      } else if (identity.kind === 'personal') {
        source = (await querySources()).sources.find(candidate =>
          candidate.identity.environmentId === fixed.environmentId && candidate.identity.spaceId === fixed.spaceId
          && candidate.identity.principalId === fixed.principalId);
      }
      if (!source?.learning.executionRecords) throw new StorageError('forbidden');
      const activity = await source.learning.open(source.identity, ref.activityId);
      const { identity: actor, learning } = source;
      const { read: readRecord, wasDisplayed } = learning.executionRecords!;
      return { ref, ...await readFixedExperiment({ activity, reference: ref, works: learning.works,
        readRecord: requestId => readRecord(actor, activity.activityId, requestId),
        ...(wasDisplayed ? { wasDisplayed: record => wasDisplayed(actor, activity.activityId, record) } : {}) }) };
    }
    async function experimentMaterials(input: ScenarioInput): Promise<import('@xunjie/agent-runtime').ContextMaterial[]> {
      const refs = (input.inputs ?? []).flatMap(entry => Array.isArray(entry.context.experimentReferences)
        ? entry.context.experimentReferences.map(raw => ({ raw, originRequestId: entry.requestId, inputId: entry.inputId })) : []).slice(0, 4);
      return Promise.all(refs.map(async ({ raw, originRequestId, inputId }, index) => {
        const sourceId = 'experiment:' + canonicalDigest(raw);
        const base = { materialId: 'M-' + canonicalDigest(sourceId).slice(0, 24), sourceId, inputId,
          kind: 'system-observation' as const, author: 'system' as const, label: '工作区实验 ' + (index + 1), range: null };
        try {
          const { ref, reveal, facts } = await readExperiment(input.identity, input.sessionId, raw, originRequestId);
          return { ...base, version: ref.executionRef, digest: canonicalDigest(facts), content: JSON.stringify(facts),
            readState: 'included', source: { ...ref, kind: 'experiment-reference', statusOnly: !reveal,
              ...(originRequestId ? { originRequestId } : {}) }, citationAllowed: reveal };
        } catch {
          const fixed = experimentReferenceSchema.safeParse(raw);
          return { ...base, version: fixed.success ? fixed.data.executionRef : null,
            digest: canonicalDigest(null), content: null, readState: 'failed',
            source: fixed.success ? { ...fixed.data, kind: 'experiment-reference', statusOnly: true,
              ...(originRequestId ? { originRequestId } : {}) } : {},
            citationAllowed: false, readReason: '原实验当前不可访问或无法核实，请从工作区核对。' };
        }
      }));
    }
    const projectMaterials = data && sessionMaterials ? createProjectMaterials(data.storage, {
      openActivity: workspaceOpen, materials: sessionMaterials,
      async assertDispatch() {
        // Local business write from a tool that already passed kernel tool-call authorization;
        // the new Step loop cannot resurrect an old Turn, so only the personal owner is rechecked.
        const personal = await spaces.readPersonal();
        if (!personal || personal.kind !== 'personal' || !data) throw new StorageError('forbidden');
      },
      async authorizeReference(identity, reference) {
        if (reference.kind !== 'personal-material' && reference.kind !== 'pdf') {
          await learningQuery.readLearning({ reference, range: { offset: 0, length: 1 } }); return;
        }
        if (reference.owner.environmentId !== data.storage.owner.environmentId || reference.owner.serviceId !== data.storage.owner.serviceId
          || canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId, identity.kind])
            !== canonicalDigest([reference.identity.environmentId, reference.identity.spaceId, reference.identity.principalId, reference.identity.kind]))
          throw new StorageError('forbidden');
        if (reference.kind === 'personal-material') {
          const original = await sessionMaterials.personal.original(identity, reference.scope, reference.objectId, Number(reference.version));
          if (original.version.sha256 !== reference.sha256) throw new StorageError('identity-conflict');
        } else {
          const original = await sessionMaterials.pdf.document(identity, reference.scope, reference.objectId);
          if (original.sha256 !== reference.sha256) throw new StorageError('identity-conflict');
        }
      },
    }) : undefined;
    const creationQuestions: CreationQuestionsPort = {
      async findByProposal({ sessionId, identity, proposalKey }) {
        if (!sessionAgent) throw new StorageError('unavailable');
        const snapshot = await sessionAgent.runtime.sessionSnapshot(identity, sessionId);
        return snapshot.questions.flatMap(question => {
          const presentation = question.presentation as Record<string, unknown>;
          if (presentation.purpose !== 'create_personal_project' || presentation.proposalKey !== proposalKey) return [];
          const answer = question.answer as { kind?: unknown; optionId?: unknown; text?: unknown } | null;
          const options = Array.isArray(presentation.options) ? (presentation.options as { id?: unknown; label?: unknown }[])
            .filter(option => typeof option.id === 'string' && typeof option.label === 'string')
            .map(option => ({ id: option.id as string, label: option.label as string })) : [];
          return [{ questionId: question.questionId, version: question.version, state: question.state,
            purpose: 'create_personal_project' as const, proposalKey,
            personalProjectContent: personalProjectContentSchema.parse(presentation.personalProjectContent),
            question: typeof presentation.question === 'string' ? presentation.question : '',
            options, allowText: presentation.allowText === true, skippable: presentation.skippable === true,
            createdAt: question.createdAt,
            answer: answer && answer.kind === 'choice' && typeof answer.optionId === 'string' ? { kind: 'choice' as const, optionId: answer.optionId }
              : answer && answer.kind === 'text' && typeof answer.text === 'string' ? { kind: 'text' as const, text: answer.text }
              : answer && answer.kind === 'skip' ? { kind: 'skip' as const } : null,
            sourceInputId: typeof presentation.sourceInputId === 'string' ? z.uuid().parse(presentation.sourceInputId) : null,
            answerInputId: answer ? operationId('agent-answer-input:' + question.questionId + ':' + question.version) : null }];
        });
      },
    };
    async function studentToolsHost(): Promise<LearningToolsHost> {

          const personal = await spaces.readPersonal();
          if (!personal || !data || !directory || !personalProjects || !projectMaterials) throw new StorageError('unavailable');
          const historySource = async (identity: import('@xunjie/contracts/spaces').SpaceIdentity,
            sessionId: string, source: import('@xunjie/agent-runtime').Facts): Promise<boolean> => {
            const string = (key: string) => typeof source[key] === 'string' ? source[key] as string : null;
            const scope = source.scope && typeof source.scope === 'object' && !Array.isArray(source.scope)
              ? source.scope as { kind?: unknown; sessionId?: unknown; activityId?: unknown } : null;
            const fixedScope = scope?.kind === 'workspace' && typeof scope.activityId === 'string'
              ? { kind: 'workspace' as const, activityId: scope.activityId }
              : { kind: 'session' as const, sessionId: scope?.kind === 'session' && typeof scope.sessionId === 'string'
                ? scope.sessionId : sessionId };
            const kind = string('kind');
            if (kind === 'student-answer') return true;
            // Generic tool evidence is produced by this session's own tool execution and
            // carries no external object that needs reauthorization. Dropping it makes the
            // model forget successful writes and repeat them on the next Step.
            if (kind === 'tool-evidence') return true;
            if (kind === 'project-receipt') return !!(await personalProjects.read(identity, z.uuid().parse(source.projectId)));
            if (kind === 'material-list' && Array.isArray(source.references)) {
              for (const ref of source.references) {
                if (!ref || typeof ref !== 'object' || Array.isArray(ref) || !await historySource(identity, sessionId, ref)) return false;
              }
              return true;
            }
            if (kind === 'tool-call') {
              const nested = source.source;
              return !!nested && typeof nested === 'object' && !Array.isArray(nested)
                && historySource(identity, sessionId, nested as import('@xunjie/agent-runtime').Facts);
            }
            if (kind === 'experiment-reference') {
              const { kind: _kind, statusOnly, originRequestId: _origin, ...fixed } = source;
              const result = await readExperiment(identity, sessionId, fixed, string('originRequestId') ?? undefined);
              return result.reveal || statusOnly === true;
            }
            const pdfSource = coursePdfCitationSourceSchema.safeParse(source);
            if (pdfSource.success) {
              const fixed = pdfSource.data;
              const detail = await learningQuery.readLearning({ reference: fixed.reference, page: fixed.page,
                readingId: fixed.readingId, range: fixed.range });
              return !!detail.pdf && detail.provenance?.course?.helpPolicy.questions !== 'disabled';
            }
            const learningRef = learningReferenceSchema.safeParse(source);
            if (learningRef.success) {
              const detail = await learningQuery.readLearning({ reference: learningRef.data, range: { offset: 0, length: 1 } });
              return !detail.missing.some(reason => reason === 'prediction-required' || reason === 'course-policy')
                && detail.provenance?.course?.helpPolicy.questions !== 'disabled';
            }
            if (kind === 'personal-material') {
              const materialId = string('materialId') ?? string('objectId');
              if (!materialId) return false;
              const fixed = await sessionMaterials!.personal.material(identity, fixedScope, materialId);
              const version = Number(source.version);
              return !fixed.removedAt && (!Number.isInteger(version) || fixed.versions.some(item =>
                item.version === version && (!string('sha256') || item.sha256 === string('sha256'))));
            }
            if (kind === 'pdf') {
              const documentId = string('documentId') ?? string('objectId');
              if (!documentId) return false;
              const fixed = await sessionMaterials!.pdf.document(identity, fixedScope, documentId);
              const sha = string('sha256') ?? string('documentSha256');
              return !sha || fixed.sha256 === sha;
            }
            if (kind === 'work') {
              const activityId = string('activityId'), contentId = string('contentId');
              if (!activityId || !contentId) return false;
              const file = await learning!.works.content(identity, activityId, contentId);
              return (!string('objectId') || file.objectId === string('objectId'))
                && (!string('contentId') || file.contentId === contentId);
            }
            if (kind === 'course-material' || kind === 'course-field') {
              if (!string('sourceId') || !string('objectId') || !string('version')) return false;
              await learningQuery.readLearning({ reference: source as never, range: { offset: 0, length: 1 } });
              return true;
            }
            return false;
          };
          return { localPersonalIdentity: personal, localLearningTarget: { ...data.storage.owner, version: 1 }, query: learningQuery,
            ...(workspaceHistory ? { async searchWorkspaceHistory(identity, input, signal) {
              if (!sameAgentSubject(identity, personal) || !sameAgentSubject(identity, await spaces.readPersonal())) throw new StorageError('forbidden');
              return workspaceHistory.search(input, signal);
            } } : {}),
            projects: personalProjects, questions: creationQuestions,
            workspaceSessions: {
              async ensure(identity, input) {
                const session = await sessionAgent!.sessions.create(identity, { requestId: input.requestId, sessionId: input.sessionId,
                  scenario: 'workspace-assistant', workspace: { activityId: input.activityId, target: input.target }, title: input.title });
                return { sessionId: session.sessionId, activityId: session.workspace!.activityId, target: session.workspace!.target, ready: session.state === 'ready' };
              },
              async receipt(identity, sessionId) {
                try {
                  const session = await directory.read(identity, sessionId);
                  return session.workspace ? { sessionId, activityId: session.workspace.activityId, target: session.workspace.target, ready: session.state === 'ready' } : null;
                } catch (error) { if (error instanceof StorageError && error.code === 'missing') return null; throw error; }
              },
            }, materials: projectMaterials, historySource,
            ...(taskService ? { tasks: (identity: SpaceIdentity, sessionId: string) => taskService.port(identity, sessionId) } : {}),
            ...(schoolClient ? { inbox: createStudentInbox(schoolClient) } : {}) };
    }
    const studentFacts = learning && directory ? createStudentFacts({ activity: workspaceOpen,
      async sources(identity) {
        const source = identity.environmentId === environment.environmentId ? await localQuerySource(identity, 'local-owner')
          : await connectedSchool().querySource(identity);
        return [{ sourceId: source.sourceId, identity, target: source.target, learning: source.learning,
          sessions: directory, core: sessionRuntimeFor }];
      },
    }) : undefined;
    async function workspaceOptions(session: AgentSession, source?: Readonly<ChunkConnectionSource>): Promise<WorkspaceToolOptions> {

          if (!session.workspace) throw new StorageError('forbidden');
          const identity = session.identity;
          const dependencies = identity.environmentId === environment.environmentId ? undefined
            : await connectedSchool().dependenciesForSession(identity, session.sessionId);
          if (dependencies) sessionDependencies.set(session.sessionId, dependencies);
          const workspaceModels = dependencies?.models ?? models;
          return { workspace: async () => workspaceOpen(identity, session.workspace!.activityId),
            learning: identity.environmentId === environment.environmentId ? { ...learning!, executions: independentExecution?.executions ?? learning!.executions }
              : { ...dependencies!.learning, executions: deviceExecutions ?? dependencies!.learning.executions },
            courses: identity.environmentId === environment.environmentId ? courses : dependencies!.courses,
            ...(materialIndex ? { materialIndex } : {}),
            ...(studentFacts ? { studentFacts } : {}),
            ...(identity.kind === 'personal' && personalProjects ? { project: personalProjects.readForActivity } : {}),
            executionOrigin: () => source ? (() => {
              if (!source.sourceInstallationId) throw new StorageError('forbidden');
              return { sourceEnvironmentId: source.sourceEnvironmentId, sourceServiceId: source.sourceServiceId,
                sourceInstallationId: source.sourceInstallationId, grantId: source.grantId };
            })() : undefined, environment: () => executionEnvironment(identity), ...(workspaceModels ? { models: workspaceModels } : {}) };
    }
    if (agent && !data) {
      const dependencies = createAgentDependencyClient(call => connectedSchool().agentDependency(call.identity, call));
      standaloneAgent = createStandaloneAgentApplication({ root, environment, configuration,
        storage: agent.storage, binding: agent.binding, enabled: enabled.has('teaching-agent'), dependencies,
        ...(models ? { models } : {}) });
      if (enabled.has('teaching-agent')) sessionAgent = standaloneAgent.agent;
    }
    const externalInference = environment.profile === 'local' && models ? createOnDeviceInference() : undefined;
    if (environment.profile === 'local' && models && !externalInference && process.platform === 'win32' && process.arch === 'x64')
      localInstall = await openOnDeviceInstall(root, configuration.resources.localModelCatalog ?? process.env.XJ_ON_DEVICE_MODEL_CATALOG, models);
    if (agent && models && directory && sessionMaterials && personalProjects && projectMaterials && enabled.has('teaching-agent')) {
      const gatewayForSession = async (identity: SpaceIdentity, sessionId: string) => {
        const session = await directory.read(identity, sessionId);
        if (session.scenario !== 'teacher-assistant' && session.scenario !== 'teacher-home-assistant')
          return identity.environmentId === environment.environmentId
          ? models : (await connectedSchool().dependenciesForSession(identity, sessionId)).models;
        const localOnly = isBoundTeacher(identity);
        const configured = localOnly ? undefined : (await readTeacherChatConfig(root))?.connectionId;
        return teacherChatGateway(models, {
          read: who => models.selection.readTeacher(who, configured, localOnly),
          pin: (who, pinId, version) => models.selection.pinTeacher(who, pinId, version, configured, localOnly),
        });
      };
      const teacherHomeInbox = schoolClient ? createSchoolInbox(schoolClient, 'teacher') : undefined;
      const teacherInboxPort = async (identity: SpaceIdentity) => {
        if (!isBoundTeacher(identity)) return undefined;
        if (!teacherHomeInbox) throw new StorageError('unavailable');
        const port = await teacherHomeInbox();
        if (!port) throw new StorageError('forbidden');
        return port;
      };
      const teacherHomePort: TeacherHomePort = {
        async courses(identity) {
          const catalog = courseCatalogSchema.parse(await teacherWorkspaceCatalog(identity));
          return catalog.courses.map(course => ({ courseId: course.courseId, name: course.name,
            tasks: course.tasks.map(task => ({ taskId: task.taskId, title: task.title, summary: task.summary,
              releases: task.releases.map(release => ({ releaseId: release.releaseId, publishedAt: release.publishedAt,
                ...(release.deadlineAt ? { deadlineAt: release.deadlineAt } : {}) })) })) }));
        },
        async review(identity, courseId) {
          const summary = courseReviewSummarySchema.parse(
            await delegateTeacherDesign(identity, courseId, { action: 'courseReview' }));
          return { students: summary.students, receipts: summary.receipts.map(item => ({
            submissionId: item.submissionId, studentId: item.studentId, taskId: item.taskId, releaseId: item.releaseId,
            receivedAt: item.receivedAt, ...(item.feedback ? { feedback: item.feedback } : {}),
            files: item.files.map(file => ({ name: file.name, kind: file.kind, bytes: file.bytes })) })) };
        },
        async reviewSubmissions(identity, courseId) {
          const list = teacherReviewListSchema.parse(
            await delegateTeacherDesign(identity, courseId, { action: 'reviewSubmissions' }));
          return list.submissions.map(item => ({
            submissionId: item.submissionId, studentId: item.studentId, taskId: item.taskId, releaseId: item.releaseId,
            receivedAt: item.submittedAt, late: item.late, ...(item.feedback ? { feedback: item.feedback } : {}),
            files: item.attachments.map(file => ({ name: file.name, kind: file.mediaType, bytes: file.byteLength ?? null })),
            attachments: item.attachments.map(file => ({ objectId: file.objectId, name: file.name, mediaType: file.mediaType,
              source: file.source ?? 'work', ...(file.evidenceId ? { evidenceId: file.evidenceId } : {}) })) }));
        },
        async attachment(identity, courseId, input) {
          const file = teacherReviewFileSchema.parse(
            await delegateTeacherDesign(identity, courseId, { action: 'reviewAttachment', ...input }));
          return { objectId: file.objectId, name: file.name, mediaType: file.mediaType, value: file.value,
            ...(file.encoding ? { encoding: file.encoding } : {}) };
        },
        async inbox(identity) {
          const port = await teacherInboxPort(identity);
          return port ? port.read() : courseInbox.read(identity, 'teacher');
        },
        async markNoticesRead(identity, noticeIds) {
          const port = await teacherInboxPort(identity);
          return port ? port.markNoticesRead(noticeIds) : courseInbox.markNoticesRead(identity, 'teacher', noticeIds);
        },
        async openThread(identity, threadId) {
          const port = await teacherInboxPort(identity);
          return port ? port.openThread(threadId) : courseInbox.openThread(identity, 'teacher', threadId);
        },
        async contacts(identity) {
          const port = await teacherInboxPort(identity);
          return port ? port.contacts() : courseInbox.contacts(identity, 'teacher');
        },
        async send(identity, input) {
          const port = await teacherInboxPort(identity);
          return port ? port.send(input) : courseInbox.send(identity, 'teacher', input);
        },
      };
      sessionAgent = createProductAgent({ storage: agent.storage, directory, plugins,
        ...(sessionSkills ? { async commandSkillFiles({ input, context, skill, toolNames }) {
          const session = await directory.read(context.identity, context.sessionId);
          return sessionSkills.readCommandSkillFiles(context.identity, context.sessionId, skill, {
            references: explicitSkillReferencesFor(session.scenario, input.originInput ?? input.resumedInput),
            toolNames, assertDispatch: () => context.assertActive(),
          });
        } } : {}),
        models: gatewayForSession,
        async validateTeacherMaterials(session, references) {
          for (const item of references) await verifyTeacherAttachment(session, item);
        },
        async teacherScene(session) {
          const gateway = await gatewayForSession(session.identity, session.sessionId);
          const documents = (attachments: readonly import('@xunjie/contracts/teacher-agent').TeacherAttachment[]) =>
            createDocumentTools({ materials: sessionMaterials, models: gateway, attachments,
              scope: { kind: 'session', sessionId: session.sessionId },
              source: { sourceId: 'local-personal', owner: { ...data!.storage.owner, version: 1 } } });
          const componentLibrary = teacherComponentLibrary ? {
            latestDetail: (turnId: string, planId: string, originId: string | null, baseId: string | null) =>
              latestComponentDetail(agent.storage, session.sessionId, turnId, planId, originId, baseId),
            latestBuild: (turnId: string, designId: string, resumeOriginId?: string) =>
              latestComponentBuild(agent.storage, session.sessionId, turnId, designId, resumeOriginId),
            async latestPart(turnId: string, designId: string) {
              const { rows } = await agent.storage.read(`SELECT c.tool_call_id FROM agent_tool_calls c
                JOIN agent_steps s USING(step_id) JOIN agent_turns t USING(turn_id)
                WHERE t.session_id=$1 AND t.turn_id=$2 AND c.name='build_course_component'
                  AND c.state='closed' AND c.result->>'kind'='completed' AND c.result->>'outcome'='success'
                  AND c.result#>>'{data,partDraft}'='true' AND c.result#>>'{data,designId}'=$3
                ORDER BY s.step_no DESC, c.call_index DESC LIMIT 1`, [session.sessionId, turnId, designId]);
              return rows[0] ? String(rows[0].tool_call_id) : undefined;
            },
            async latestStage(inputId: string) {
              const { rows } = await agent.storage.read(`SELECT c.tool_call_id FROM agent_tool_calls c
                JOIN agent_steps s USING(step_id) JOIN agent_turns t USING(turn_id)
                WHERE t.session_id=$1 AND c.name='design_course_component' AND c.state='closed'
                  AND c.result->>'kind'='completed' AND c.result->>'outcome'='success'
                  AND c.result#>>'{data,originId}'=$2 AND c.result#>>'{data,view,stage}' IN ('plan','detail')
                ORDER BY c.created_at DESC, c.call_index DESC LIMIT 1`, [session.sessionId, inputId]);
              if (!rows[0]) return undefined;
              const stageId = String(rows[0].tool_call_id);
              // Only reuse source retained by the build tool for this session and confirmed plan.
              const { rows: [build] } = await agent.storage.read(`SELECT c.tool_call_id, c.result#>>'{data,componentDraft}' AS retained,
                  c.result#>>'{data,libraryDraft,draftId}' AS saved,
                  left(split_part(c.result->>'summary', E'\n请直接调用', 1), 240) AS issue
                FROM agent_tool_calls c JOIN agent_steps s USING(step_id) JOIN agent_turns t USING(turn_id)
                JOIN agent_tool_calls d ON d.tool_call_id::text=c.input->>'designId'
                JOIN agent_tool_calls selected ON selected.tool_call_id=$2
                WHERE t.session_id=$1 AND c.name='build_course_component' AND c.state='closed'
                  AND c.result->>'kind'='completed' AND selected.result#>>'{data,view,stage}'='detail'
                  AND (c.result#>>'{data,componentDraft}'='true' OR c.result#>'{data,browserReview}' IS NOT NULL)
                  AND (d.tool_call_id=selected.tool_call_id OR
                    (d.result#>>'{data,originId}'=$3 AND d.result#>>'{data,planId}'=selected.result#>>'{data,planId}'))
                ORDER BY c.created_at DESC, c.call_index DESC LIMIT 1`, [session.sessionId, stageId, inputId]);
              return { stageId, ...(build && (build.retained === 'true' || build.saved)
                ? { draft: { id: String(build.tool_call_id), issue: String(build.issue), saved: !!build.saved } } : {}) };
            },
            read: async (componentId: string) => (await teacherComponentLibrary.execute(session.identity, { action: 'read', componentId })) as import('@xunjie/contracts/teacher-component-library').TeacherComponentDetail,
            list: (query?: string) => teacherComponentLibrary.list(session.identity, { status: 'all', ...(query ? { query } : {}) }),
            saveDraft: async (payload: {
              toolCallId: string;
              previous?: { componentId: string; draftId: string; updatedAt: string; sourceToolCallId: string };
              bundle: import('@xunjie/contracts/components').ComponentImport;
              summary?: string;
              tags?: string[];
              authoredSource?: import('@xunjie/contracts/teacher-component-library').TeacherComponentAuthoredSource;
              metadata?: import('@xunjie/contracts/teacher-component-library').TeacherComponentDraftMetadata;
            }) => {
              const previous = payload.previous;
              const detail = teacherComponentDetailSchema.parse(await teacherComponentLibrary.execute(session.identity, {
                ...(previous ? { action: 'saveDraft', componentId: previous.componentId, draftId: previous.draftId,
                  expectedDraft: { updatedAt: previous.updatedAt, sourceToolCallId: previous.sourceToolCallId } }
                  : { action: 'createDraft', origin: 'authored' }),
                requestId: operationId(`chat-component-draft:${session.sessionId}:${payload.toolCallId}`),
                title: payload.bundle.manifest.title,
                ...(payload.summary ? { summary: payload.summary } : {}),
                ...(payload.tags ? { tags: payload.tags } : {}),
                ...(payload.authoredSource ? { authoredSource: payload.authoredSource } : {}),
                bundle: payload.bundle,
                ...(payload.metadata ? { metadata: payload.metadata } : {}),
              }));
              if (!detail.draft) throw new StorageError('conflict');
              return { componentId: detail.item.componentId, draftId: detail.draft.draftId, updatedAt: detail.draft.updatedAt };
            },
          } : undefined;
          const readComponentCall = (callId: string) => readSessionToolCall(agent.storage, session.sessionId, callId);
          const verifyAttachment = (attachment: import('@xunjie/contracts/teacher-agent').TeacherAttachment) =>
            verifyTeacherAttachment(session, attachment);
          if (session.scenario === 'teacher-home-assistant') {
            const homeToolNames = ['teacher_courses', inboxToolName,
              ...(commandHostSupportsTool() ? [commandToolName] : [])];
            const skills = sessionSkills ? createSkillTools({ owner: { ...data!.storage.owner, version: 1 },
              skills: sessionSkills, toolNames: async () => homeToolNames }) : undefined;
            const contextExtension = async (input: ScenarioInput) => sessionSkills
              ? selectedSkillInstruction(await sessionSkills.resolveSession(input.identity, input.sessionId,
                [...homeToolNames, ...skillToolNames]), '教师', explicitSkillReferencesFor(session.scenario, input.originInput))
              : undefined;
            return createTeacherHomeAssistant({
              port: teacherHomePort,
              models: gateway,
              documents,
              verifyAttachment,
              readComponentCall,
              ...(componentLibrary ? { componentLibrary } : {}),
              ...(skills ? { skills } : {}),
              ...(skills ? { contextExtension } : {}),
            });
          }
          if (!session.courseId) throw new StorageError('corrupt');
          const course = isBoundTeacher(session.identity) ? connectedSchool().teacherPublished(session.identity, session.courseId)
            : courses.teacherPublished(session.identity, session.courseId, async () => {
              await directory.read(session.identity, session.sessionId);
            });
          return createTeacherAssistant({ course, courseId: session.courseId, documents, models: gateway,
            canSaveAttachmentEvidence: !isBoundTeacher(session.identity),
            commandTool: commandHostSupportsTool(),
            verifyAttachment,
            readComponentCall,
            design: command => teacherDesign(session.identity, session.courseId!, command),
            library: command => teacherLibrary(session.identity, session.courseId!, command),
            async readPrefill(id) {
              await directory.read(session.identity, session.sessionId);
              const { rows: [row] } = await agent.storage.read(`SELECT c.result->'data' AS data FROM agent_tool_calls c
                JOIN agent_steps s ON s.step_id=c.step_id JOIN agent_turns t ON t.turn_id=s.turn_id
                WHERE t.session_id=$1 AND c.tool_call_id=$2 AND c.name='prefill_task_design' AND c.state='closed'`,
              [session.sessionId, id]);
              const result = teacherDesignPrefillSchema.safeParse(row?.data).data;
              return result?.courseId === session.courseId ? result : undefined;
            },
            ...(componentLibrary ? { componentLibrary } : {}),
            ...(sessionSkills ? { skills: { owner: { ...data!.storage.owner, version: 1 },
              scope: selections => ({
                resolveSession: (identity, sessionId, names) => sessionSkills.resolveSession(identity, sessionId, names, selections),
                loadSession: (identity, sessionId, value, guard) =>
                  sessionSkills.loadSession(identity, sessionId, value, { ...guard, references: selections }),
              }),
            } } : {}),
          });
        },
        async budgetForSession(session) {
          if (session.scenario === 'teacher-assistant' || session.scenario === 'teacher-home-assistant')
            return (await readTeacherChatConfig(root))?.budget;
        },
        authorize: authorizeSessionIdentity,
        inspectSession: sessionId => localDirectory!.readForInspection(sessionId),
        async authorizeInspection(identity, target) {
          if (identity.environmentId !== environment.environmentId || identity.kind !== 'school'
            || !await spaces.hasMemberPermission(identity, 'course.manage')) throw new StorageError('forbidden');
          // A school manager may inspect only the local personal learner. The exact target
          // Attempt/Turn must itself prove a managed course relation; `course.manage` alone
          // never opens a home Session or a private Turn in a mixed Session.
          const personal = await spaces.readPersonal().catch(() => null);
          if (!personal || !sameAgentSubject(target.session.identity, personal) || !learning)
            throw new StorageError('forbidden');
          if (!target.attempt?.attemptId || !target.attempt.stepId || !target.attempt.turnId)
            throw new StorageError('forbidden');
          const managed = await courses.listCourses(identity, true);
          const managedCourseIds = new Set(managed.courses.map(course => course.courseId));
          // Every source in the returned Attempt must be inside the manager's current
          // course authority. One approved activity can never authorize a mixed Attempt.
          for (const activityId of target.activityIds) {
            let courseId = await courses.courseForActivity(target.session.identity, activityId);
            let accessIdentity = target.session.identity;
            if (!courseId) {
              // A device study copy retains its original accepted course association.
              const source = await learning.studyCopies.sourceActivity(target.session.identity, activityId)
                .catch(() => null);
              if (source?.course) { courseId = source.course.courseId; accessIdentity = source.identity; }
            }
            if (!courseId || !managedCourseIds.has(courseId)
              || !await courses.hasAccess(accessIdentity, courseId)) throw new StorageError('forbidden');
          }
          for (const courseId of target.courseIds) {
            if (!managedCourseIds.has(courseId)
              || !await courses.hasAccess(target.session.identity, courseId)) throw new StorageError('forbidden');
          }
        },
        workspaceRequest: projectWorkspaceRequest,
        commandRoot: root,
        readOnly: true,
        remote: sessionRuntimeFor,
        async deleted(session) {
          await sessionMaterials.releaseDeleted(session.identity, { requestId: operationId('delete-session-materials:' + session.sessionId), sessionId: session.sessionId });
          await releaseCommandSandbox(root, session.sessionId);
          await removeCommandDirectory(root, session.sessionId);
        },
        async scene(session) {
          const gateway = await gatewayForSession(session.identity, session.sessionId);
          const documentsForInput = (input?: ScenarioInput) => createDocumentTools({ materials: sessionMaterials, models: gateway,
            ...(input ? { pdfDocuments: attachedSearchDocuments(input) } : {}),
            scope: session.scenario === 'student-assistant' ? { kind: 'session', sessionId: session.sessionId }
              : { kind: 'workspace', activityId: z.uuid().parse(session.workspace?.activityId) },
            source: { sourceId: 'local-personal', owner: { ...data!.storage.owner, version: 1 } } });
          const documents = documentsForInput();
          // Only names actually assembled for this scene, never a wildcard of all potential tools.
          const sceneNames = session.scenario === 'student-assistant' ? learningToolNames : workspaceToolNames;
          const scheduledName = session.scenario === 'student-assistant' && taskService ? 'schedule' : null;
          const inboxName = session.scenario === 'student-assistant' && schoolClient ? inboxToolName : null;
          const tutoringProfiles = session.scenario === 'workspace-assistant' && session.identity.kind === 'school' ? profiles : undefined;
          const homeProfiles = session.scenario === 'student-assistant' && session.identity.kind === 'personal' && client ? profiles : undefined;
          const toolNames = [...new Set([...sceneNames, ...skillToolNames, ...(tutoringProfiles || homeProfiles ? Object.values(profileToolNames) : []),
            ...documents.map(tool => tool.definition.name), 'student_ask',
            ...(commandHostSupportsTool() ? [commandToolName] : []),
            ...(scheduledName ? [scheduledName] : []), ...(inboxName ? [inboxName] : [])])];
          const skills = sessionSkills ? createSkillTools({ owner: { ...data!.storage.owner, version: 1 }, skills: sessionSkills,
            toolNames: async () => toolNames }) : undefined;
          const contextExtension = async (input: ScenarioInput) => {
            const parts: string[] = [];
            if (sessionSkills) {
              const skill = selectedSkillInstruction(await sessionSkills.resolveSession(input.identity, input.sessionId, toolNames),
                '学生', explicitSkillReferencesFor(session.scenario, input.originInput));
              if (skill) parts.push(skill);
            }
            return parts.length ? parts.join('\n\n') : undefined;
          };
          if (session.scenario === 'student-assistant') {
            return { student: await studentToolsHost(), documentsForInput, materialSearchOwner: sessionMaterials, ...(skills ? { skills } : {}),
              contextExtension, experimentMaterials, ...(homeProfiles ? { async homeStudentProfiles(input, keys) {
                if (input.sessionId !== session.sessionId || !sameAgentSubject(session.identity, input.identity)
                  || !sameAgentSubject(input.identity, await spaces.readPersonal()) || await readOnly()) return [];
                const [school] = await connectedSchool().list({ rememberCleanup: false });
                if (school?.identity.kind !== 'school') return [];
                const permitted = new Set(['platform']);
                if (!keys || keys.some(key => key !== 'platform')) {
                  const source = await connectedSchool().querySource(school.identity);
                  for (const activity of await source.learning.list(school.identity)) {
                    if (sameAgentSubject(activity.identity, school.identity) && activity.course && activity.purpose !== 'preview'
                      && activity.course.helpPolicy?.questions !== 'disabled') permitted.add(activity.course.courseId);
                  }
                }
                const selected = (keys ?? [...permitted]).filter(key => permitted.has(key));
                return profileMaterials(homeProfiles, school.identity, { sessionId: session.sessionId }, selected);
              } } : {}) };
          }
          const workspace = await workspaceOptions(session);
          return { workspace, documents, ...(skills ? { skills } : {}),
            ...(tutoringProfiles ? {
              studentProfileMaterials: activity => studentProfileMaterials(tutoringProfiles, activity),
            } : {}),
            ...(session.identity.kind === 'personal' && session.identity.environmentId === environment.environmentId && (externalInference || localInstall) ? {
              selectTurnModel: (input, selection, signal) => selectWorkspaceTurnModel(input, selection, signal,
                () => externalInference ?? localInstall!.inference(session.identity), () => resolveWorkspace(workspace, input)),
            } : {}),
            contextExtension };
        },
        taskOwner: createLearningSpaceTaskOwner({ storage: executionModule?.storage ?? data!.storage,
          executions: independentExecution?.executions ?? learning!.executions,
          sessionIdOfTurn: taskSessionIdOfTurn,
        }),
      });
      sessionInspection = sessionAgent.inspect;
    }
    async function sessionRuntimeFor(session: AgentSession) {
      if (sessionAgent && agent && session.owner.target.environmentId === agent.storage.owner.environmentId
        && session.owner.target.serviceId === agent.storage.owner.serviceId) return sessionAgent.local;
      if (session.identity.environmentId !== environment.environmentId && data) {
        const source = await connectedSchool().querySource(session.identity);
        if (source.target.environmentId !== data.storage.owner.environmentId || source.target.serviceId !== data.storage.owner.serviceId)
          return connectedSchool().sessionAgent(session.identity, session.sessionId);
      }
      if (session.owner.delivery === 'client') throw new StorageError('unavailable');
      if (!session.owner.target.capabilities.includes(agentSessionsCapability)) throw new StorageError('incompatible');
      return createAgentSessionClient(createAgentConnection(root, session.owner.connectionId, agentSessionsCapability, session.owner.target));
    }
    const directoryApplication = directory ? createAgentSessionApplication({ directory, runtime: sessionRuntimeFor,
      deferInitialization: session => session.owner.delivery === 'client',
      workspaceRequest: projectWorkspaceRequest,
    }) : undefined;
    const translateSkillDescription = model && models ? createSkillDescriptionTranslator(model.storage, models) : undefined;
    /** Set right after the channel router exists; the session wrapper below closes over this binding. */
    let channelRouter: ReturnType<typeof createChannelRouter> | undefined;
    const baseSessions = (sessionAgent?.sessions ?? directoryApplication)!;
    const fileConversations = new Map<string, { seq: number; title: string }>();
    let fileRefresh: Promise<void> | undefined;
    let nextFileRefresh = 0;
    async function syncConversationFile(session: AgentSession) {
      if (!desktopFiles || !sessionAgent || !agent || session.identity.kind !== 'personal'
        || session.identity.environmentId !== environment.environmentId
        || session.owner.target.serviceId !== agent.storage.owner.serviceId
        || session.owner.target.environmentId !== environment.environmentId || await readOnly()) return;
      if (session.deleted) {
        await desktopFiles.removeConversation(session.identity, session.sessionId);
        fileConversations.delete(session.sessionId);
        return;
      }
      if (session.state !== 'ready') return;
      const cursor = fileConversations.get(session.sessionId);
      const title = session.title ?? '会话';
      if (cursor?.title === title) {
        const pending = await sessionAgent.local.events(session.identity, session.sessionId, cursor.seq);
        if (!pending.length) return;
      }
      const conversation = await sessionAgent.local.conversation(session.identity, session.sessionId, 0);
      await desktopFiles.conversation(session.identity, title, conversation);
      fileConversations.set(session.sessionId, { seq: conversation.lastSeq, title });
    }
    function refreshConversationFiles() {
      if (!desktopFiles || !localDirectory || fileRefresh || Date.now() < nextFileRefresh) return;
      nextFileRefresh = Date.now() + 15_000;
      fileRefresh = (async () => {
        if (await readOnly()) return;
        const identity = await spaces.readPersonal();
        for (const session of await localDirectory.list(identity))
          await syncConversationFile(session).catch(() => {});
      })().catch(() => {}).finally(() => { fileRefresh = undefined; });
    }
    const sessionHttp = directory && directoryApplication ? {
      authorizeTeacherCourse,
      ...(desktopFiles ? { async recordDesktopConversation(session: AgentSession, readFull: () => Promise<import('@xunjie/contracts/agent-service').AgentConversation>) {
        if (session.deleted || remoteBrowserModelScope.getStore() || await readOnly()) return;
        const conversation = await readFull(), title = session.title ?? '会话';
        const cursor = fileConversations.get(session.sessionId);
        if (cursor && cursor.seq >= conversation.lastSeq && cursor.title === title) return;
        await desktopFiles.conversation(session.identity, title, conversation);
        fileConversations.set(session.sessionId, { seq: conversation.lastSeq, title });
      } } : {}),
      ...(desktopFiles && sessionMaterials ? { desktopFiles: {
        original: desktopFiles.original,
        async exposePersonal(identity: SpaceIdentity, scope: { kind: 'session'; sessionId: string }, id: string, version: number) {
          if (await readOnly()) throw new StorageError('maintenance');
          return sessionMaterials.personal.exposeOriginal(identity, scope, id, version);
        },
        async exposePdf(identity: SpaceIdentity, scope: { kind: 'session'; sessionId: string }, id: string) {
          if (await readOnly()) throw new StorageError('maintenance');
          return sessionMaterials.pdf.exposeOriginal(identity, scope, id);
        },
      } } : {}),
      ...(profiles ? { recordProfileConversation: captureProfileConversation } : {}),
      ...(workspaceHistory ? { workspaceHistoryExit: (session: AgentSession) => workspaceHistory.leave(historyScope(session)) } : {}),
      sessions: baseSessions ? {
        ...baseSessions,
        async update(identity: SpaceIdentity, input: Parameters<typeof baseSessions.update>[1]) {
          const next = await baseSessions.update(identity, input);
          // Archiving or deleting the conversation a channel writes to leaves it without a place
          // to answer, so the channel immediately adopts a fresh empty one.
          if (channelRouter && (next.archived || next.deleted)) await channelRouter.sessionClosed(identity, next.sessionId);
          if (desktopFiles) {
            await fileRefresh;
            if (next.deleted && !remoteBrowserModelScope.getStore())
              await desktopFiles.removeConversation(next.identity, next.sessionId).catch(() => {});
            else await syncConversationFile(next).catch(() => {});
          }
          return next;
        },
      } : baseSessions,
      async agent(identity: SpaceIdentity, id: string) {
        const session = await directory.read(identity, id);
        if (session.deleted) throw new StorageError('missing');
        if (session.state !== 'ready') throw new StorageError('unavailable');
        return sessionRuntimeFor(session);
      },
      ...(translateSkillDescription && sessionSkills ? { async skillDescription(identity: SpaceIdentity, sessionId: string, reference: { skillId: string; version: number }) {
        const catalog = await sessionSkills.resolveSession(identity, sessionId);
        const entry = catalog.catalog.find(item => item.skillId === reference.skillId && item.version === reference.version && !item.disabled);
        if (!entry) throw new StorageError('missing');
        return translateSkillDescription(identity, entry.description, reference);
      } } : {}),
      ...(sessionMaterials ? { materials: async () => sessionMaterials } : {}),
      ...(sessionSkills ? { async skills(identity: SpaceIdentity, sessionId: string) {
        if (identity.environmentId !== environment.environmentId && (await directory.read(identity, sessionId)).scenario !== 'teacher-assistant') {
          const source = await connectedSchool().querySource(identity);
          if (source.target.environmentId !== data!.storage.owner.environmentId || source.target.serviceId !== data!.storage.owner.serviceId)
            return connectedSchool().sessionSkills(identity, sessionId);
        }
        return sessionSkills;
      } } : {}),
    } : undefined;
    async function channelSubjects(): Promise<ChannelRoster> {
      const active: ChannelSubject[] = [];
      const unchecked: SpaceIdentity[] = [];
      try {
        const personal = await spaces.readPersonal();
        if (personal.kind === 'personal') active.push({ identity: personal, scenario: 'student-assistant' });
      } catch (error) {
        if (!(error instanceof StorageError) || error.code !== 'missing') throw error;
      }
      if (!schoolClient) return { active, unchecked };
      for (const item of await schoolClient.list({ rememberCleanup: false })) {
        if (item.identity.kind !== 'school') continue;
        try {
          await authorizeTeacher(item.identity);
          active.push({ identity: item.identity, scenario: 'teacher-home-assistant' });
        } catch (error) {
          if (error instanceof StorageError && error.code === 'forbidden') continue;
          console.error('[channels]', '教师通道暂时无法核对权限', error instanceof Error ? error.message : error ?? '');
          unchecked.push(item.identity);
        }
      }
      return { active, unchecked };
    }
    async function authorizeChannel(identity: SpaceIdentity): Promise<void> {
      if (identity.kind === 'personal') {
        await spaces.authorize(identity);
        return;
      }
      await authorizeTeacher(identity);
    }
    channelRouter = learning && models && directory && sessionHttp ? createChannelRouter({
      channels: learning.assistantChannels,
      sessions: sessionHttp.sessions,
      agent: async (identity, sessionId) => {
        const session = await directory!.read(identity, sessionId);
        if (session.deleted) throw new StorageError('missing');
        return sessionRuntimeFor(session);
      },
      images: models.images,
      subjects: channelSubjects,
      authorize: authorizeChannel,
      log: (message, error) => console.error('[channels]', message, error instanceof Error ? error.message : error ?? ''),
    }) : undefined;
    // Task facts can live at a different owner from their Agent Turns. Resolve the retained
    // directory/owner association instead of looking for a remote Turn in this host's database.
    async function taskSessionIdOfTurn(turnId: string, identity?: SpaceIdentity, activityId?: string): Promise<string> {
      if (identity && localDirectory) {
        const sessions = (await localDirectory.list(identity)).filter(session => !session.deleted
          && (activityId === undefined || session.workspace?.activityId === activityId));
        for (const session of sessions) {
          try {
            const port = await sessionRuntimeFor(session);
            await port.turn(identity, session.sessionId, turnId);
            return session.sessionId;
          } catch (error) {
            if (!(error instanceof StorageError) || error.code !== 'missing') throw error;
          }
        }
        throw new StorageError('missing');
      }
      if (!agent) throw new StorageError('missing');
      const { rows: [row] } = await agent.storage.read('SELECT session_id FROM agent_turns WHERE turn_id=$1', [turnId]);
      if (!row) throw new StorageError('missing');
      return String(row.session_id);
    }
    const taskOwnerForDependency = data && learning ? (() => {
      const owner = createLearningSpaceTaskOwner({ storage: executionModule?.storage ?? data.storage,
        executions: independentExecution?.executions ?? learning.executions,
        sessionIdOfTurn: taskSessionIdOfTurn,
      });
      return {
        read: (identity: SpaceIdentity, sessionId: string, taskId: string) => owner.read(taskId, { sessionId, identity }),
        list: (identity: SpaceIdentity, sessionId: string, turnId: string) => owner.listByOriginTurn(sessionId, turnId),
        cancel: async (_identity: SpaceIdentity, sessionId: string, taskId: string) => { await owner.cancel(taskId, { sessionId }); },
      };
    })() : undefined;
    const dependencyChannel = data && learning && localDirectory && sessionMaterials ? createAgentDependencyChannel(data.storage, {
      sessions: localDirectory, learning: { ...learning, executions: independentExecution?.executions ?? learning.executions }, courses,
      ...(taskOwnerForDependency ? { tasks: taskOwnerForDependency } : {}),
      materials: sessionMaterials,
      executionRecordSource: createSchoolExecutionRecordSource({ root, spaces, bindings: agentBindings }),
      async authorize(identity, source) {
        await source.assertAuthorized?.();
        await authorizeSchoolDeviceGrant(root, spaces, identity, source.grantId);
        await spaces.authorize(identity);
      },
      resolveOwner: resolveSessionOwner,
      isOwnerSuccessor: (owner, source) => matchesInstallation(owner, source.sourceInstallationId),
      async assertDispatch(identity, permit) {
        const saved = await localDirectory.read(identity, permit.sessionId), port = await sessionRuntimeFor(saved);
        await port.assertDispatch(identity, permit);
      },
      async source(identity) { return localQuerySource(identity, 'owner:' + data.storage.owner.serviceId); },
      pdfReadingReceipt,
      modelsForSession: modelsForPeer,
      async tools(identity, session, source, call) {
        // The data owner serves the tools it can actually execute; the kernel-local question is merged on the host.
        if (session.scenario === 'student-assistant') return createLearningTools(await studentToolsHost());
        if (!session.workspace) throw new StorageError('forbidden');
        const wire = 'context' in call.args ? call.args.context : undefined;
        if (!wire) throw new StorageError('invalid');
        return createWorkspaceTools(await workspaceOptions(session, source), {
          identity, sessionId: session.sessionId, turnId: wire.turnId, stepId: wire.stepId,
          inputIds: wire.inputIds, sessionState: wire.sessionState ?? {},
        });
      },
    }, { successor: async (original, current) => !!original.sourceInstallationId && !!current.sourceInstallationId
      && isRecoverySuccessor(root, { ...original, sourceInstallationId: original.sourceInstallationId }, current.sourceInstallationId) }) : undefined;
    const modules = [[space, async () => { await spaces.validate(); await courses.validate(); await agentBindings.validate(); }],
      ...(data ? [[data, () => validateLearningData(data.storage)] as const] : []),
      ...(model && modelGateway ? [[model, modelGateway.validate] as const] : []),
      ...(agent && !standaloneAgent ? [[agent, () => validateAgentServiceStorage(agent.storage)] as const] : []),
      ...(executionModule ? [[executionModule, () => validateExecutionOwner(executionModule.storage)] as const] : [])] as const;
    for (const [module, validate] of modules) {
      const recoveryOwner = createStorageRecoveryOwner({ storage: module.storage, binding: module.binding, migrations: module.migrations,
        ...(module === data ? { derivedTables: [...pdfIndexCacheTables, 'workspace_history_vectors', 'workspace_history_heads',
          'workspace_index_documents', 'workspace_index_chunks'] } : {}),
        resources: configuration.resources, resourceRoots: [
          ...(module === data && filesRoot ? [join(filesRoot, '原件')] : []),
          join(root, 'learning-resources',
          module === space ? 'space-course' : module === data ? 'learning-data' : module === model ? 'model-connection'
            : module === executionModule ? 'tool-execution' : 'teaching-agent')],
        installationId: environment.installationId,
        // Only the learning-data owner holds execution facts; the component owner reports its own
        // fixed material through the generic storage boundary.
        ...(module === data || module === executionModule ? { boundary: async (storage: OwnedStorage, { boundaryAt }: { boundaryAt: string }) => {
          const boundary = await collectExecutionBoundary(storage);
          return { kind: boundary.kind, settled: boundary.commands.settled,
            unresolved: boundary.unresolved.map(command => ({ requestId: command.requestId, inputDigest: command.inputDigest,
              executionRef: command.executionRef, activityId: command.activityId, location: command.location,
              state: command.state, statusKnowledge: command.statusKnowledge, stopRequested: command.stopRequested,
              disposition: command.disposition,
              ...(command.node?.nodeId ? { nodeId: command.node.nodeId } : {}),
              ...(command.node?.executorInstanceId ? { executorInstanceId: command.node.executorInstanceId } : {}) })),
            blocking: boundary.blocking, retained: { resources: 0, checkpoints: boundary.checkpoints },
            evidence: boundary };
        } } : module === agent ? { boundary: collectAgentRuntimeBoundary, receiverBoundary: collectAgentRuntimeReceiverBoundary } : {}),
        // #221: every business owner emits a read-only fixed-source closure at this same closed
        // boundary, so an isolated restore can prove it holds the originals without recomputation.
        ...(module === data ? { sources: collectLearningSources }
          : module === agent ? { sources: collectAgentServiceSources } : {}),
        validateService: validate });
      const participant = recoveryOwner.participant;
      let dispatchClosing: Promise<void> | undefined;
      function closeDispatch() {
        nativeChannel?.closeDispatch();
        learning?.executions.closeNativeDispatch();
        learning?.intents.closeDispatch();
        // Both coordinator actions join one storage gate. A second queued close could occupy
        // the bound connection while channel drain opens another connection to a changed endpoint.
        return dispatchClosing ??= participant.closeDispatch().catch(error => { dispatchClosing = undefined; throw error; });
      }
      owners.push(module === executionModule && independentExecution ? { ...recoveryOwner, participant: { ...participant,
        async closeWrites() { await independentExecution.executions.shutdown(); await participant.closeWrites(); },
        async closeDispatch() { independentExecution.executions.closeNativeDispatch(); await participant.closeDispatch(); },
        async drain() { await independentExecution.executions.shutdown(); await participant.drain(); },
        async resume() { await participant.resume(); await independentExecution.executions.recoverNative(); },
      } } : module === data && learning ? { ...recoveryOwner, participant: { ...participant,
        async closeWrites() {
          // The coordinator closes writes and dispatch concurrently. Keep this owner's generation
          // and acknowledgement writes open until every claimed device instance has exited.
          try {
            await closeDispatch();
            await nativeChannel?.drain();
            learning!.executions.closeNativeDispatch();
            await learning!.executions.shutdown();
            await participant.closeWrites();
          } finally { dispatchClosing = undefined; }
        },
        closeDispatch,
        async drain() { await learning!.intents.drain(); await learning!.executions.shutdown(); await participant.drain(); },
        async resume() {
          try { await participant.resume(); nativeChannel?.resume(); learning!.intents.resume(); await learning!.executions.recoverNative(); }
          finally { dispatchClosing = undefined; }
        },
      } } : module === model && models ? { ...recoveryOwner, participant: { ...participant,
        async closeWrites() { modelDispatchOpen = false; models.closeWrites(); await models.checks.drain(); await participant.closeWrites(); await participant.closeDispatch(); },
        async closeDispatch() { modelDispatchOpen = false; models.checks.closeDispatch(); },
        async drain() { await models.checks.drain(); await participant.drain(); },
        async resume() { await participant.resume(); models.resume(); modelDispatchOpen = true; },
      } } : module === agent && sessionAgent ? (() => {
        const activeAgent = sessionAgent;
        return { ...recoveryOwner, participant: { ...participant,
          async closeWrites() { activeAgent.closeWrites(); await participant.closeWrites(); },
          async closeDispatch() { activeAgent.closeDispatch(); await participant.closeDispatch(); },
          async drain() { await activeAgent.drain(); await participant.drain(); },
          async resume() { await participant.resume(); await activeAgent.resume(); },
        } };
      })() : recoveryOwner);
    }
    if (standaloneAgent) owners.push(...standaloneAgent.owners);
    const targetOwner = data ?? model ?? space;
    if (!targetOwner) throw new RecoveryError('missing-business-owner');
    const localTarget = { ...targetOwner.storage.owner, version: 1 as const };
    schoolClient = environment.profile === 'school' ? undefined : createSchoolClient(root, environment, {
      target: localTarget, ...(model ? { modelTarget: { ...model.storage.owner, version: 1 as const } } : {}), ...(data ? { create: (authority, courseAuthority) => createLearningData(data.storage, authority, courseAuthority,
        actions, undefined, undefined, assertArtifactAdoption, pdfIndexHooks, environment.profile === 'local')
      } : {}),
      ...(profiles && directory ? { async beforeProfileCutoff(identity, activityId) {
        for (const session of await directory.list(identity)) {
          if (session.deleted || session.state !== 'ready' || session.workspace?.activityId !== activityId
            || session.owner.target.environmentId !== environment.environmentId) continue;
          const port = await sessionRuntimeFor(session);
          await captureProfileConversation(session, await port.conversation(identity, session.sessionId));
        }
      }, profileBatchQueued: () => profileAnalyzer?.wake() } : {}),
      ...(environment.profile === 'local' && learning ? { studyCopies: learning.studyCopies } : {}),
      ...(deviceIndex ? { forgetPdfIndex: deviceIndex.forget } : {}),
      models, personal: spaces.personal,
      ...(sessionHttp ? { sessions: sessionHttp } : {}),
      executionCommandAuthorization: assertWorkspaceCommand,
      ...(independentExecution ? { executions: independentExecution.executions } : {}),
      executionEnvironment: identity => executionEnvironment(identity) });
    // The isolation answer is host-wide, so the owner measures it once. Status reports the state
    // machine rather than a prose message: `starting` until the unit answers, then `ready` with a
    // structured fact or `unavailable` when this host must refuse native sessions.
    const probeState: { value?: NativeSessionIsolation | null } = {};
    let measuring = false;
    function measureIsolation() {
      const executor = independentExecution?.executions ?? learning?.executions;
      if (!linuxEntry || !executor || measuring) return;
      measuring = true;
      void executor.linuxEntryIsolation().then(value => { probeState.value = value; }, () => { probeState.value = null; });
    }
    if (!isolatedAtStartup) measureIsolation();
    const localIsolationReady = environment.profile === 'local' && (process.platform === 'darwin'
      ? await exists('/usr/bin/sandbox-exec') : process.platform === 'win32' && windowsHelper !== undefined);
    const executionEnvironment = async (identity: SpaceIdentity) => {
      if (!await readOnly()) measureIsolation();
      const registered = nativeChannel ? (await nativeChannel.nodes(identity)).sort((left, right) => left.nodeId.localeCompare(right.nodeId))[0] : undefined;
      if (registered) return { nodeClass: 'device' as const, secureTransport: placement.secureTransport,
        remoteAvailable: placement.secureTransport && probeState.value !== undefined && probeState.value !== null, device: { platform: registered.platform,
          browser: { worker: false, webassembly: false, sandboxedFrame: false },
          native: { supported: true, installed: true, authorized: true, prepared: 'ready' as const } },
        adapters: productNativeAdapters.map(adapter => ({ adapterId: adapter.adapterId,
          adapterVersion: adapter.adapterVersion, platforms: adapter.platforms ?? [],
          available: registered.adapters.some(declaration => declaration.adapterId === adapter.adapterId
            && declaration.adapterVersion === adapter.adapterVersion) })),
        placements: productNativeAdapters.flatMap(adapter => [{ target: 'student-runtime' as const,
          adapterId: adapter.adapterId, adapterVersion: adapter.adapterVersion,
          available: registered.adapters.some(item => item.adapterId === adapter.adapterId && item.adapterVersion === adapter.adapterVersion) },
        { target: 'school-runtime' as const, adapterId: adapter.adapterId, adapterVersion: adapter.adapterVersion,
          available: placement.secureTransport && probeState.value !== undefined && probeState.value !== null }]) };
      const device: ExecutionDevice = { platform: null,
        browser: { worker: false, webassembly: false, sandboxedFrame: false }, native: null };
      // A school host cannot observe a browser client's native installation or architecture.
      if (environment.profile === 'local') {
        device.platform = process.platform === 'darwin' && process.arch === 'arm64' ? 'macos-arm64'
          : process.platform === 'win32' && process.arch === 'x64' ? 'windows-x64'
          : process.platform === 'linux' && process.arch === 'x64' ? 'linux-x64' : null;
        device.native = { supported: localIsolationReady, installed: true, authorized: true,
          prepared: localIsolationReady ? 'ready' : 'none' };
      }
      return { ...placement, remoteAvailable: placement.nodeClass === 'school-execution-node'
        && placement.secureTransport && probeState.value !== undefined && probeState.value !== null, device,
        adapters: productNativeAdapters.map(adapter => ({ adapterId: adapter.adapterId,
          adapterVersion: adapter.adapterVersion, platforms: adapter.platforms ?? [] })) };
    };
    if (standaloneAgent) await standaloneAgent.start();
    const dependencyCapability: CapabilityHandler = async (value, source) => {
      if (!dependencyChannel) throw new StorageError('unavailable');
      try { return await dependencyChannel.handle(value, source); }
      catch (error) { return { error: error instanceof StorageError ? error.code : 'invalid' }; }
    };
    const serviceCapabilities: Record<string, Record<string, CapabilityHandler>> = {
      ...standaloneAgent?.serviceCapabilities,
      [space.storage.owner.serviceId]: { 'courses.execution-design': (value, source) => {
        const input = z.object({ operation: z.enum(['compile', 'prepare', 'read']), request: z.unknown() }).strict().parse(value);
        return courseDesignAuthority.run(async () => { await source.assertAuthorized?.(); }, () => courseExecutionDesign(input.operation, input.request));
      } },
    };
    if (data && dependencyChannel) serviceCapabilities[data.storage.owner.serviceId] = { [agentDependenciesCapability]: dependencyCapability };
    if (agent && data && directory && sessionAgent) serviceCapabilities[agent.storage.owner.serviceId] = {
      [agentSessionsCapability]: createAgentSessionHandler({ storage: agent.storage, agent: sessionAgent.local,
        async authorize(call, source) {
          if (source.sourceEnvironmentId !== data.storage.owner.environmentId || source.sourceServiceId !== data.storage.owner.serviceId)
            throw new StorageError('forbidden');
          const session = await directory.read(call.identity, call.sessionId);
          if (session.owner.target.environmentId !== agent.storage.owner.environmentId || session.owner.target.serviceId !== agent.storage.owner.serviceId)
            throw new StorageError('forbidden');
        },
        successor: async (original, current) => !!original.sourceInstallationId && !!current.sourceInstallationId
          && isRecoverySuccessor(root, { ...original, sourceInstallationId: original.sourceInstallationId }, current.sourceInstallationId),
      }),
    };
    const deviceSetup = environment.profile === 'school' && dataDescriptor && enabled.has('learning-data')
      && !enabled.has('teaching-agent') && !enabled.has('model-connection') && !enabled.has('tool-execution')
      ? createSchoolDeviceSetup({ root, spaces, bindings: agentBindings,
        target: { ...dataDescriptor, capabilities: ['runtime.status', agentDependenciesCapability] },
        authority: createConnectionAuthority({ root, service: { ...dataDescriptor, capabilities: [agentDependenciesCapability] },
          handlers: { [agentDependenciesCapability]: dependencyCapability } }),
        assertWritable: async () => { if (await readOnly()) throw new StorageError('maintenance'); },
      }) : undefined;
    /** A bound school teacher reads its catalog from the school; the local catalog only knows local spaces. */
    const teacherCatalog = async (identity: SpaceIdentity) => {
      if (isBoundTeacher(identity)) return readSchoolTeacherCatalog(identity);
      const catalog = await courses.listTeacherCourses(identity);
      const granted = await teacherCourseGrants(root, identity);
      const allowed = await Promise.all(catalog.courses.map(async course =>
        granted.has(course.courseId) || await courses.teacherPublications.teaches(identity, course.courseId)));
      return { courses: catalog.courses.filter((_, index) => allowed[index]) };
    };
    const courseInbox = createCourseInbox({ courses, ...(learning ? { learning } : {}), teacherCatalog });
    const taskService = sessionHttp && learning ? createScheduledTaskService({
      tasks: learning.scheduledTasks,
      sessions: sessionHttp.sessions,
      agent: async (identity, sessionId) => sessionRuntimeFor(await directory!.read(identity, sessionId)),
      identity: () => spaces.readPersonal(),
      authorize: identity => spaces.authorize(identity),
      push: (identity, sessionId, text, runId) => channelRouter?.push(identity, sessionId, text, runId) ?? Promise.resolve('none'),
      inbox: courseInbox,
      activities: identity => learning.listForHome(identity),
      log: (message, error) => console.error('[tasks]', message, error instanceof Error ? error.message : error ?? ''),
    }) : undefined;
    let stopScheduler: (() => void) | undefined;
    const startScheduler = () => {
      if (stopScheduler || !taskService || environment.profile !== 'local') return;
      stopScheduler = startScheduledTaskScheduler(taskService).stop;
    };
    const entry = { owners, isolatedReads: true as const,
      ...(environment.profile === 'local' && data && schoolClient ? {
        async hasLocalPersonalAccount() {
          if ((await schoolClient!.list({ rememberCleanup: false })).length) return false;
          return (await spaces.readPersonal()).kind === 'personal';
        },
        async readLocalPersonalHome() {
          if (!learning || (await schoolClient!.list({ rememberCleanup: false })).length) return;
          const identity = await spaces.readPersonal();
          if (identity.kind !== 'personal') return;
          const list = await learning.listForHome(identity);
          if (list.activities.some(activity => !sameAgentSubject(activity.identity, identity))) return;
          if ((await schoolClient!.list({ rememberCleanup: false })).length || !sameAgentSubject(await spaces.readPersonal(), identity)) return;
          return { identity, ...list };
        },
      } : {}),
      async activeWork() {
        if (lifecycle?.activeWork()) return true;
        const checks = [
          agent?.storage.read("SELECT 1 FROM agent_turns WHERE state='active' LIMIT 1"),
          model?.storage.read('SELECT 1 FROM model_attempts WHERE NOT physical_ended LIMIT 1'),
          ...[data, executionModule].map(module => module?.storage.read(`SELECT 1 WHERE
            EXISTS (SELECT 1 FROM execution_commands WHERE state IN ('queued','running','paused'))
            OR EXISTS (SELECT 1 FROM native_sessions WHERE state IN ('queued','running','paused'))`)),
        ];
        return (await Promise.all(checks)).some(result => !!result?.rows.length);
      },
      lifecycle: {
      async pause() {
        stopScheduler?.(); stopScheduler = undefined;
        await Promise.all([workspaceHistory?.pause(), materialIndex?.pause(), schoolClient?.pauseDownloads(),
          profileAnalyzer?.pause(), profileMarkdown?.drain(), profileRecovery, courseFileRefresh]);
        if (standaloneAgent) await standaloneAgent.lifecycle.pause(); else sessionAgent?.closeDispatch();
        await lifecycle?.pause();
      },
      async resume() {
        await lifecycle?.resume();
        schoolClient?.resumeDownloads();
        workspaceHistory?.resume();
        profileAnalyzer?.resume();
        materialIndex?.resume();
        if (standaloneAgent) await standaloneAgent.lifecycle.resume(); else await sessionAgent?.resume();
        if (!isolatedAtStartup) {
          if (savedCourseOriginals && !courseFileRefresh) {
            courseFileRefresh = restoreCourseOriginals().catch(error =>
              console.error('[desktop-files]', '已保存课程资料读取失败', error instanceof Error ? error.message : error))
              .finally(() => { courseFileRefresh = undefined; });
          }
          startScheduler();
        }
      },
      async close() {
        stopScheduler?.();
        await Promise.all([workspaceHistory?.pause(), materialIndex?.close(), schoolClient?.pauseDownloads(),
          profileAnalyzer?.pause(), profileMarkdown?.drain(), profileRecovery, fileRefresh, courseFileRefresh]);
        await deviceIndex?.close();
        await deviceOcr?.close();
        await localInstall?.close();
        if (standaloneAgent) await standaloneAgent.lifecycle.close(); else await sessionAgent?.close();
        await lifecycle?.close();
      },
    },
      async authorizedSource(targetServiceId: string, source: { sourceEnvironmentId: string; sourceServiceId: string; sourceInstallationId?: string; grantId: string; capabilities: readonly string[] }) {
        if (!learning || targetServiceId !== dataDescriptor?.serviceId || !source.sourceInstallationId || !source.capabilities.includes(agentDependenciesCapability)) return;
        await learning.executions.agent.adoptAuthorization({ sourceEnvironmentId: source.sourceEnvironmentId, sourceServiceId: source.sourceServiceId,
          sourceInstallationId: source.sourceInstallationId, grantId: source.grantId }, (from, to) => isRecoverySuccessor(root, from, to.sourceInstallationId));
      },
      serviceCapabilities,
      capabilities: { 'learning.authority': createLearningAuthority(spaces, courses, models?.deviceTasks,
        paired && models ? withModelOriginRecovery(root, paired, models) : paired) },
      ...(learning || independentExecution ? { hasReceivedBrowserExecution: async (activityId: string, requestId: string) =>
        !!(await independentExecution?.executions.hasReceivedBrowserCommand(activityId, requestId))
          || !!(await learning?.executions.hasReceivedBrowserCommand(activityId, requestId)) } : {}),
      ...(models ? { async modelTask(value: unknown) {
        const input = modelTaskRequest.parse(value);
        return input.operation === 'enqueue' ? models.deviceTasks.enqueue(input.identity, input.binding, input.task)
          : models.deviceTasks.read(input.identity, input.binding, input.taskId);
      } } : {}),
      async poll(isOpen: () => boolean) {
        if (isOpen()) {
          refreshConversationFiles();
          workspaceHistory?.poll();
          profileMarkdown?.poll();
          if (profiles && schoolClient && !profileRecovery && Date.now() >= nextProfileRecovery) {
            nextProfileRecovery = Date.now() + 60_000;
            const client = schoolClient;
            profileRecovery = (async () => {
              const unresolved = await profiles.outstandingReceipts();
              // A receipt probe only confirms an original submission. It never resends the request.
              for (const item of unresolved) {
                if (!isOpen()) break;
                await client.recoverProfileReceipt(item.identity, item.activityId, item.requestId).catch(() => {});
              }
            })().catch(() => {}).finally(() => { profileRecovery = undefined; });
          }
          profileAnalyzer?.poll();
        }
        if (isOpen()) await schoolClient?.pollStudyDownloads();
        if (independentExecution && isOpen()) await independentExecution.poll(isOpen);
        // The host poll drives the only task observer; there is no unattended bridge timer.
        if (sessionAgent && isOpen()) await sessionAgent.observe();
        if (learning && isOpen()) await learning.executions.agent.reconcileAuthorization(async (identity, activityId, origin) => {
          const activity = await learning!.open(identity, activityId);
          if (activity.status !== 'open') throw new StorageError('forbidden');
          if (!origin) return;
          if (!sourceAuthority) throw new StorageError('unavailable');
          try { await sourceAuthority.assertSourceAuthorized(origin, agentDependenciesCapability); }
          catch (error) {
            if (error instanceof RuntimeConnectionError && error.code === 'unauthorized') {
              if (await hasRecoverySuccession(root, origin)) throw new StorageError('unavailable');
              throw new StorageError('forbidden');
            }
            throw error;
          }
          const session = (await directory?.list(identity))?.find(item => item.workspace?.activityId === activityId);
          const fixed = session?.owner;
          if (!session || session.deleted || session.archived || !fixed || fixed.target.environmentId !== origin.sourceEnvironmentId
            || fixed.target.serviceId !== origin.sourceServiceId || !await matchesInstallation(fixed, origin.sourceInstallationId))
            throw new StorageError('forbidden');
        }, isOpen);
        if (schoolClient && models && isOpen()) await schoolClient.pollModelTasks(isOpen);
      },
      courseInbox,
      handle: withLearningRequestScope(createLearningEntry({ environment, spaces, ...(learning ? { learning, readCoursePdfCitation } : {}), courses,
        ...(data && desktopFiles ? { saveCourseOriginal, desktopFiles } : {}),
        ...(profiles ? { readStudentProfiles: profiles.view, studentProfileHistory: profiles.profileHistory,
          restoreStudentProfile: profiles.restore } : {}),
        ...(profiles && models ? { async studentProfileSettings(identity: SpaceIdentity, input?: unknown) {
          if (input === undefined) return profiles.settings(identity);
          const data = z.object({ requestId: z.uuid(), model: profileSettingsInput,
            submissionId: z.uuid().optional(), includePreferences: z.boolean().optional() }).strict().parse(input);
          if (data.submissionId) {
            if (!data.model || !profileAnalyzer || data.includePreferences !== undefined) throw new StorageError('invalid');
            try { await profileAnalyzer.runSubmission(identity, data.submissionId, data.model, data.requestId); }
            catch (error) {
              if (!(error instanceof ProfileInputOverLimit)) throw error;
              return { submissionId: data.submissionId, state: 'input-over-limit' };
            }
            return { submissionId: data.submissionId, state: await profiles.submissionState(data.submissionId) };
          }
          if (data.model) await profileModel(models, identity, data.model);
          const saved = await profiles.configure(identity, data.model, data.requestId, data.includePreferences);
          profileAnalyzer?.reconfigure();
          return saved;
        } } : {}),
        ...(environment.profile === 'local' && directory ? { locateWorkspaceMessage } : {}),
        ...(materialIndex ? { workspaceMaterialsChanged: materialIndex.wake, async prepareWorkspaceIndex(who: SpaceIdentity, activityId: string) {
          const owner = who.environmentId === environment.environmentId ? learning! : await connectedSchool().workspaceIndexOwner(who);
          const activity = await owner.open(who, activityId);
          if (!sameAgentSubject(who, activity.identity) || activity.status !== 'open' || activity.purpose === 'preview') throw new StorageError('forbidden');
          materialIndex!.focus(who, activityId);
        } } : {}),
        ...(deviceOcr ? { deviceOcr: { installer: deviceOcr, openActivity: workspaceOpen, index: deviceIndex! } } : {}),
        ...(environment.profile === 'local' ? { probeOnDeviceModel: localInstall?.probe ?? (() => probeOnDeviceModel(root)),
          ...(externalInference ? { onDeviceInference: externalInference } : {}), ...(localInstall ? { onDeviceInstall: localInstall } : {}) } : {}),
        ...(channelRouter ? { channels: channelRouter } : {}),
        ...(taskService ? { tasks: taskService } : {}),
        ...(sessionHttp ? { async agentSessions(_identity: SpaceIdentity, teacher?: boolean) {
          if (!teacher) return sessionHttp;
          if (!localDirectory || !sessionAgent) throw new StorageError('unavailable');
          return { ...sessionHttp, sessions: { ...sessionHttp.sessions, list: localDirectory.list, read: localDirectory.read } };
        }, authorizeExperimentInput } : {}),
        authorizeTeacher,
        teacherDesign,
        teacherLibrary,
        ...(teacherComponentLibrary ? { teacherComponentLibrary: readTeacherComponentLibrary } : {}),
        authorizeTeacherCourse: authorizeTeacherCourseAuthority,
        courseInbox,
        teacherCatalog,
        async teacherCourseQuery(identity, courseId, query, offset, limit) {
          await authorizeTeacherCourseAuthority(identity, courseId);
          const source = isBoundTeacher(identity) ? connectedSchool().teacherPublished(identity, courseId)
            : courses.teacherPublished(identity, courseId, async () => {});
          return query === undefined ? source.list(offset, limit) : source.find(query, offset, limit);
        },
        ...(sessionInspection ? { agentInspection: sessionInspection } : {}),
        async agentSources(identity) {
          if (identity.environmentId !== environment.environmentId) {
            const source = await connectedSchool().querySource(identity);
            if (!source.courses) throw new StorageError('unavailable');
            return { identity: source.identity, learningTarget: source.target, courseTarget: source.courses.owner };
          }
          await spaces.authorize(identity);
          return { identity, learningTarget: await spaces.resolveBinding(identity), courseTarget: { ...space!.storage.owner, version: 1 } };
        },
        ...(sessionSkills ? { skills: desktopSkills } : {}), plugins,
        ...(personalProjects ? { projects: personalProjects } : {}),
        // Browser claim/accept use the durable accepted-task fence, not the original generating Step.
        assertAgentCommand: workspaceAuthority.assertTaskDispatch,
        localStudyAllowed: async identity => {
          await spaces.authorize(identity);
          if (environment.profile !== 'school' || !enabled.has('space-course') || !enabled.has('learning-data')
            || enabled.has('teaching-agent') || enabled.has('model-connection') || enabled.has('tool-execution')
            || Object.values(deployment.dependencies).some(dependency => dependency.kind === 'connection')) return false;
          const member = await agentBindings.read(identity);
          // A client delivery identifies the already-local Agent. A server/independent service binding
          // must keep its original data/Agent path even when no Agent module is enabled on this school.
          if (member && member.delivery !== 'client') return false;
          const sessions = await localDirectory?.list(identity) ?? [];
          return sessions.every(session => session.owner.delivery === 'client');
        },
        ...(deviceSetup ? { deviceSetup } : {}),
        ...(independentExecution ? { executions: independentExecution.executions } : {}),
        courseExecutionDesign,
        ...(models ? { models, async teacherModelSelection(identity: SpaceIdentity, input?: unknown) {
          const localOnly = isBoundTeacher(identity);
          if (!localOnly) await authorizeTeacher(identity);
          const configured = localOnly ? undefined : (await readTeacherChatConfig(root))?.connectionId;
          if (input === undefined) return models.selection.readTeacher(identity, configured, localOnly);
          return models.selection.saveTeacher(identity, input, localOnly);
        } } : {}), client: schoolClient, readOnly, requiresNamespace,
        async bindAgent(value) {
          const input = teachingAgentBindingInputSchema.parse(value);
          if (input.delivery === 'client') {
            if (!sourceAuthority || !input.grantId) throw new StorageError('forbidden');
            await spaces.authorizeConnection(input.identity, input.connectionId);
            if (input.deviceModules?.some(module => module.environmentId !== input.target.environmentId)
              || input.deviceModules && new Set(input.deviceModules.map(module => module.unit)).size !== input.deviceModules.length)
              throw new StorageError('forbidden');
            await sourceAuthority.assertSourceAuthorized({ sourceEnvironmentId: input.target.environmentId,
              sourceServiceId: input.target.serviceId, sourceInstallationId: input.installationId, grantId: input.grantId }, agentDependenciesCapability);
            if (input.executionGrantId) {
              const execution = input.deviceModules?.find(module => module.unit === 'tool-execution');
              if (!execution || input.executionGrantId === input.grantId) throw new StorageError('forbidden');
              await sourceAuthority.assertSourceAuthorized({ sourceEnvironmentId: execution.environmentId,
                sourceServiceId: execution.serviceId, sourceInstallationId: input.installationId,
                grantId: input.executionGrantId }, agentDependenciesCapability);
            }
            return agentBindings.bind(input);
          }
          const config = await readJson<InstalledConfiguration>(join(root, 'installation.json'));
          const connection = config.connections.find(item => item.connectionId === input.connectionId);
          if (!connection || connection.sourceEnvironmentId !== environment.environmentId || connection.sourceServiceId !== data?.storage.owner.serviceId
            || connection.target.environmentId !== input.target.environmentId || connection.target.serviceId !== input.target.serviceId
            || !connection.requiredCapabilities.includes(agentSessionsCapability)) throw new StorageError('forbidden');
          return agentBindings.bind(input);
        },
        async bindModelDevice(value) {
          if (!paired) throw new StorageError('unavailable');
          const input = z.object({ identity: spaceIdentitySchema, binding: z.unknown() }).strict().parse(value);
          return paired.bind(input.identity, input.binding as Parameters<typeof paired.bind>[1]);
        },
        executionEnvironment, ...(nativeChannel ? { nativeChannel } : {}), target: localTarget,
        async restoredInstallation() {
          const path = join(root, 'recovery-state.json');
          return await exists(path) && (await readJson<{ phase: string }>(path)).phase === 'active';
        }, administratorToken: await resolveCredential(root, 'control') })),
      ...(linuxEntry ? { facts: async () => {
        if (!await readOnly()) measureIsolation();
        if (probeState.value === undefined) return [{ name: 'native-sessions', required: false,
          state: 'starting' as const, detail: 'measuring-restricted-entry' }];
        const isolation = probeState.value;
        return [isolation
          ? { name: 'native-sessions', required: false, state: 'ready' as const,
            detail: JSON.stringify({ kind: isolation.kind, network: isolation.network, writes: isolation.writes,
              reads: isolation.reads, processes: isolation.processes, memory: isolation.memory,
              supervisor: isolation.supervisorDeath }) }
          : { name: 'native-sessions', required: false, state: 'unavailable' as const,
            detail: 'restricted-entry-not-measured' }];
      } } : {}) };
    if (channelRouter && environment.profile === 'local') {
      void channelRouter.sync().catch(error => console.error('[channels]', '通道恢复失败',
        error instanceof Error ? error.message : error ?? ''));
    }
    if (!isolatedAtStartup) startScheduler();
    return entry;
  } catch (error) {
    await localInstall?.close();
    if (standaloneAgent) await standaloneAgent.lifecycle.close(); else await sessionAgent?.close();
    await lifecycle?.close(); await Promise.allSettled(opened.map(storage => storage.close())); throw error;
  }
}

/** Both real owners register native restore targets and validate only their own domain facts. */
export function createLearningRecoveryTargets(options: {
  root: string; environment: RuntimeEnvironment; resources: RuntimeResources;
  admin(): Promise<DatabaseConnection | null>;
}) {
  return (['space-course', 'learning-data', 'model-connection', 'teaching-agent', 'tool-execution'] as const).map(unit => {
    const descriptors = options.environment.services.filter(service => service.unit === unit);
    if (descriptors.length === 0) return null;
    if (descriptors.length !== 1) throw new RecoveryError('missing-business-owner');
    const descriptor = descriptors[0]!;
    const resourceRoot = join(options.root, 'learning-resources', unit);
    return createStorageRecoveryTarget({ owner: { environmentId: options.environment.environmentId, serviceId: descriptor.serviceId },
      admin: async () => { const value = await options.admin(); if (!value) throw new RecoveryError('target-database-required'); return value; },
      resources: options.resources, backend: createFileBackend({ id: unit, root: resourceRoot }), resourceRoots: [resourceRoot],
      installationId: options.environment.installationId,
      migrations: unit === 'space-course' ? spaceCourseMigrations : unit === 'model-connection' ? modelMigrations
        : unit === 'teaching-agent' ? agentServiceMigrations : unit === 'tool-execution' ? executionOwnerMigrations : learningMigrations,
      ...(unit === 'tool-execution' ? { validateMaterial: async (storage: OwnedStorage, material: OwnerBoundaryMaterial) =>
        validateExecutionBoundary(storage, material.evidence) } : unit === 'learning-data' ? { validateMaterial: async (storage: OwnedStorage, material: OwnerBoundaryMaterial) =>
        validateExecutionBoundary(storage, material.evidence), sources: collectLearningSources, validateSources: validateLearningSources }
        : unit === 'teaching-agent' ? {
          boundary: collectAgentRuntimeBoundary, receiverBoundary: collectAgentRuntimeReceiverBoundary, validateMaterial: validateAgentRuntimeBoundary,
          sources: collectAgentServiceSources, validateSources: validateAgentServiceSources,
        } : {}),
      validateService: async storage => {
        if (unit === 'learning-data') return validateLearningData(storage);
        if (unit === 'teaching-agent') return validateAgentServiceStorage(storage);
        if (unit === 'tool-execution') return validateExecutionOwner(storage);
        if (unit === 'model-connection') return (await createModelGateway(storage, { authorize: async () => {} })).validate();
        const spaces = createSpaces(storage);
        await spaces.validate();
        await createCourses(storage, spaces).validate();
        await createMemberAgentBindings(storage, spaces.authorize).validate();
      } });
  }).filter((target): target is NonNullable<typeof target> => target !== null);
}
