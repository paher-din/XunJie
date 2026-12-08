import { commitDesktopResources, type DesktopReleases } from './desktop-resources.js';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { runtimeConnectionSchema, runtimeEnvironmentSchema, fixedRuntimeConnectionDescriptor } from '@xunjie/contracts/product-runtime';
import type { RuntimeConnection, RuntimeEnvironment, RuntimeStatus } from '@xunjie/contracts/product-runtime';
import { createConnectionAuthority, createOutboundConnection } from './connections.js';
import type { ConnectionAuthorization } from './connections.js';
import { assertFrontendReusable, inspectProductFrontend } from './frontend.js';
import { acquireLock, assertRoot, atomicJson, exists, initializeRoot, ownsProcess, processIdentity, readJson, removeOwned, withLock } from './io.js';
import type { ProcessOwner } from './io.js';
import { verifyPostgresTools, databaseBinding, freePort, inspectDatabase, prepareDatabase, resolveCredential, stopDatabase, storeCredential } from './postgres.js';
import type { DatabaseConfiguration, RuntimeResources } from './postgres.js';
import { prepareCommandSandbox } from './command-host.js';
import { checkWindowsSessionPrerequisite, prepareProductPrerequisites, ProductInstallationRequiredError } from './prerequisites.js';
import { prerequisiteReadyRecently, rememberPrerequisite } from './prerequisite-cache.js';
import { configureStartupTrace, startupAttempt, traceStage, traceStartup } from './startup-trace.js';
import { configureProcessIdentity } from './io.js';
import type { ProductPrerequisiteResult } from './prerequisites.js';
import type { BackupPolicy, RecoveryManifest } from './recovery-types.js';
import { RecoveryError } from './recovery.js';
import type { RetirementProof } from './recovery.js';
import { learningAdmissionPolicySchema, type LearningAdmissionPolicy } from '@xunjie/model-gateway';
import type { DeploymentConfiguration } from '@xunjie/contracts/product-runtime';
import { deploymentConfigurationSchema } from '@xunjie/contracts/product-runtime';
import { describeDeployment, resolveDeployment, validateDeployment } from './deployment.js';

export interface InstallOptions {
  profile: RuntimeEnvironment['profile'];
  database?: DatabaseConfiguration;
  host?: string;
  port?: number;
  publicEndpoint?: string;
  tls?: { certificateFile: string; keyFile: string };
  requiredServiceIds?: string[];
  agent?: { dependencyConnectionId: string };
  learningAdmissionPolicy?: LearningAdmissionPolicy;
  deployment?: DeploymentConfiguration;
}
export interface InstalledConfiguration {
  installed: boolean;
  desktopReleases?: DesktopReleases;
  desktopLaunch?: string;
  resources: RuntimeResources;
  database: DatabaseConfiguration;
  host: string;
  port: number;
  tls?: { certificateFile: string; keyFile: string };
  requiredServiceIds: string[];
  connections: RuntimeConnection[];
  agent?: { dependencyConnectionId: string };
  learningAdmissionPolicy?: LearningAdmissionPolicy;
  deployment?: DeploymentConfiguration;
}
interface LaunchOwner extends ProcessOwner { desktopOwner?: string }
export interface RunningInstance extends LaunchOwner { endpoint: string; resources?: RuntimeResources }
export class DesktopOwnerConflict extends Error {
  readonly code = 'desktop-owner-conflict';
  constructor() { super('本机环境正由其他入口使用，请先保存工作并在原入口停止运行，再重试。'); }
}
export function validateDesktopOwner(value: string): string {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) throw new Error('desktop-owner 必须是 UUID');
  return value.toLowerCase();
}

// Only runtime-owned entries are deleted: other environments and resource/backup
// locations are never traversed through configuration or blanket root removal.
const ownedEnvironmentEntries = new Set([
  'pgdata', 'database.json', 'external-database.json', 'preparing-database.json', 'initdb-password',
  'credentials', 'private', 'logs', 'status.json', 'instance.json', 'launch.json', 'maintenance.json',
  'desktop-session.json',
  'postgres.log', 'installation.json', 'environment.json', 'backup-policy.json', 'last-backup-settings.json',
  'recovery-boundary.json', 'recovery-state.json', 'recovery-operations', 'retired.json',
  'learning-resources', 'native-channel',
]);
const operationIdPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const generatedEnvironmentEntry = new RegExp(`^(?:(?:initializing-|\\.restore-)${operationIdPattern}|upgrade-${operationIdPattern}\\.json|\\.xj-recovery-[a-z0-9]{6})$`, 'i');
const atomicEnvironmentTemporary = new RegExp(`\\.${operationIdPattern}\\.tmp$`, 'i');
function isOwnedEnvironmentEntry(name: string): boolean {
  // Interrupted atomicJson writes can retain secrets even after their published
  // journal was removed. Match their original owned name, not arbitrary *.tmp.
  const original = name.replace(atomicEnvironmentTemporary, '');
  return ownedEnvironmentEntries.has(original) || generatedEnvironmentEntry.test(original);
}

export function openProductRuntime(options: { root: string; resources?: RuntimeResources; windowsPrerequisitePath?: string }) {
  const root = resolve(options.root);
  const configPath = join(root, 'installation.json');
  const environmentPath = join(root, 'environment.json');
  const environment = async () => runtimeEnvironmentSchema.parse(await readJson(environmentPath));
  const configuration = async () => { await assertRoot(root); return readJson<InstalledConfiguration>(configPath); };
  async function recoveryControl<T>(action: string, input?: unknown, desktopOwner?: string): Promise<T> {
    await assertRoot(root);
    const instance = await readJson<RunningInstance>(join(root, 'instance.json'));
    if (!await ownsProcess(instance)) throw new RecoveryError('source-unreachable');
    const response = await fetch(new URL('/runtime/control/recovery', instance.endpoint), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(300_000),
      headers: { authorization: `Bearer ${await resolveCredential(root, 'control')}`, 'content-type': 'application/json',
        ...(desktopOwner ? { 'x-xunjie-desktop-owner': desktopOwner } : {}) },
      body: JSON.stringify({ action, input }),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({})) as { error?: string };
      throw new RecoveryError(typeof failure.error === 'string' ? failure.error : 'control-failed');
    }
    return response.json() as Promise<T>;
  }

  async function prepare(input?: InstallOptions, reinstall = false): Promise<ProductPrerequisiteResult> {
    if (input) runtimeEnvironmentSchema.shape.profile.parse(input.profile);
    if (input && ['model', 'agent'].includes(input.profile) && input.database?.mode === 'none') throw new Error(`The ${input.profile} profile requires PostgreSQL.`);
    let resources: RuntimeResources;
    let database: DatabaseConfiguration;
    if (await exists(configPath)) {
      const config = await configuration();
      const descriptor = await environment();
      if (typeof config.installed !== 'boolean') throw new Error('Invalid product installation state.');
      if (!config.installed && !reinstall) throw new Error('Install the product before preparing or starting it.');
      if (reinstall && descriptor.profile !== input!.profile) throw new Error('Deployment profile change requires a separate environment.');
      resources = config.resources; database = config.database;
    } else {
      if (!input) { await configuration(); throw new Error('Install the product before preparing or starting it.'); }
      // Validate without creating even the root marker, identity or credentials.
      if (await exists(root)) {
        const entry = await lstat(root);
        if (entry.isSymbolicLink()) throw new Error('Environment root cannot be a symbolic link.');
        if (!entry.isDirectory()) throw new Error('Directory is occupied; select an empty product environment directory.');
        if (await exists(join(root, '.xunjie-root'))) await assertRoot(root);
        else if ((await readdir(root)).some(name => name !== 'logs')) {
          // Diagnostics write their log before the first install. That one
          // directory names no product data and must not block the target.
          throw new Error('Directory is occupied; select an empty product environment directory.');
        }
        if (await exists(environmentPath) && (await environment()).profile !== input.profile) throw new Error('Environment identity/profile mismatch.');
      }
      if (!options.resources) throw new Error('Install requires resources from the product distribution.');
      resources = options.resources;
      database = input.database ?? { mode: input.profile === 'remote' ? 'none' : 'managed' };
    }
    if (!database || !['managed', 'external', 'none'].includes(database.mode)) throw new Error('Invalid database mode in product installation.');
    if ((input?.profile ?? (await environment()).profile) === 'agent' && database.mode === 'none') throw new Error('The agent profile requires PostgreSQL.');
    if (!resources || typeof resources.nodePath !== 'string' || typeof resources.webRoot !== 'string') throw new Error('Invalid resources in product installation.');
    // A new product may supply its helper for old metadata. Saved Node/PG/data
    // resources are never replaced, including during a reinstall.
    const helper = resources.windowsPrerequisitePath ?? options.windowsPrerequisitePath ?? options.resources?.windowsPrerequisitePath;
    if ((input?.profile ?? (await environment()).profile) === 'local') await checkWindowsSessionPrerequisite(resources);
    const result = await prepareProductPrerequisites(helper ? { ...resources, windowsPrerequisitePath: helper } : resources, database);
    if (result.status === 'ready') await prepareCommandSandbox();
    return result;
  }
  async function requirePrepared(input?: InstallOptions, reinstall = false): Promise<void> {
    const result = await prepare(input, reinstall);
    if (result.status === 'installation-required') throw new ProductInstallationRequiredError(result);
  }

  async function control(action: 'status' | 'stop', desktopOwner?: string): Promise<RuntimeStatus | null> {
    if (!await exists(join(root, 'instance.json'))) return null;
    const instance = await readJson<RunningInstance>(join(root, 'instance.json'));
    if (!await ownsProcess(instance) || (desktopOwner && desktopOwner !== instance.desktopOwner)) return null;
    try {
      const response = await fetch(new URL(`/runtime/control/${action}`, instance.endpoint), {
        method: action === 'stop' ? 'POST' : 'GET', redirect: 'error',
        headers: { authorization: `Bearer ${await resolveCredential(root, 'control')}`,
          ...(desktopOwner ? { 'x-xunjie-desktop-owner': desktopOwner } : {}) },
        signal: AbortSignal.timeout(action === 'stop' ? 60_000 : 15_000),
      });
      if (!response.ok) throw new Error(`Runtime control returned ${response.status}.`);
      const value = await response.json() as RuntimeStatus;
      const expected = await environment();
      if (value.environment.environmentId !== expected.environmentId
        || value.environment.installationId !== expected.installationId) throw new Error('Runtime identity mismatch.');
      return value;
    } catch (error) {
      if (!await ownsProcess(instance)) return null;
      throw new Error(`Owned runtime is not responding; data and processes are preserved. ${(error as Error).message}`);
    }
  }

  async function status(): Promise<RuntimeStatus> {
    const config = await configuration();
    const current = await control('status');
    if (current) return current;
    const saved = await exists(join(root, 'status.json')) ? await readJson<RuntimeStatus>(join(root, 'status.json')) : undefined;
    return {
      state: !config.installed ? 'uninstalled' : saved?.state === 'failed' ? 'failed' : 'stopped',
      environment: await environment(), dependencies: [],
      deployment: describeDeployment(await environment(), config),
      ...(saved?.reason ? { reason: saved.reason } : {}),
    };
  }

  async function stopUnlocked(): Promise<RuntimeStatus> {
    const config = await configuration();
    const result = await control('stop');
    if (result) {
      const deadline = Date.now() + 10_000;
      while (await exists(join(root, 'instance.json'))) {
        if (Date.now() > deadline) throw new Error('Runtime shutdown is still in progress.');
        await delay(50);
      }
      return result;
    }
    // A crashed application can leave its PostgreSQL running. SQL identity and
    // PGDATA are verified before pg_ctl may stop that instance.
    await stopDatabase(root, config.resources, config.database);
    const stopped: RuntimeStatus = { state: config.installed ? 'stopped' : 'uninstalled', environment: await environment(), dependencies: [] };
    await atomicJson(join(root, 'status.json'), stopped);
    return stopped;
  }

  async function liveRecord<T extends LaunchOwner>(name: string): Promise<T | undefined> {
    try {
      const value = await readJson<T>(join(root, name));
      return await ownsProcess(value) ? value : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return undefined;
    }
  }
  async function ownedInstance(owner: string) {
    const instance = await liveRecord<RunningInstance>('instance.json');
    return instance?.desktopOwner === owner ? instance : undefined;
  }
  async function stopOwned(owner: string) {
    const result = await control('stop', owner);
    if (!result) return { stopped: false };
    const deadline = Date.now() + 10000;
    while (await ownedInstance(owner)) {
      if (Date.now() > deadline) throw new Error('Runtime shutdown is still in progress.');
      await delay(50);
    }
    return { stopped: true };
  }

  async function startProcess(resources: RuntimeResources, requested?: Awaited<ReturnType<typeof inspectProductFrontend>>, desktopOwner?: string, attempt?: string, onChild?: (child: ChildProcess) => void) {
    const launchPath = join(root, 'launch.json');
    let launch = await exists(launchPath) ? await readJson<LaunchOwner>(launchPath) : undefined;
    if (launch && await ownsProcess(launch) && desktopOwner && launch.desktopOwner !== desktopOwner) throw new DesktopOwnerConflict();
    if (!launch || !await ownsProcess(launch)) {
      await mkdir(join(root, 'logs'), { recursive: true, mode: 0o700 });
      const log = await open(join(root, 'logs', 'runtime.log'), 'a', 0o600);
      try {
        const tracedAttempt = startupAttempt();
        const child = spawn(resources.nodePath, [fileURLToPath(new URL('./daemon.js', import.meta.url)), '--root', root,
          ...(desktopOwner ? ['--desktop-owner', desktopOwner, '--desktop-launch', attempt!, '--desktop-resources', JSON.stringify(resources)] : []),
          ...(requested ? ['--web-root', requested.root] : [])], {
          cwd: root, detached: true, windowsHide: true, stdio: desktopOwner ? ['ignore', log.fd, log.fd, 'ipc'] : ['ignore', log.fd, log.fd],
          // Parent development flags (NODE_OPTIONS/NODE_PATH) cannot inject
          // loaders into a packaged product process.
          env: Object.fromEntries(Object.entries({
            ...process.env,
            ...(tracedAttempt ? { XUNJIE_STARTUP_ATTEMPT: tracedAttempt } : {}),
          }).filter(([name]) => !['NODE_OPTIONS', 'NODE_PATH', 'PGPASSWORD', 'PGSERVICE', 'PGSERVICEFILE'].includes(name))),
        });
        await new Promise<void>((done, reject) => { child.once('spawn', done); child.once('error', reject); });
        onChild?.(child);
        const identity = await processIdentity(child.pid!);
        if (!identity) throw new Error('Runtime exited before recording its process identity.');
        launch = { pid: child.pid!, processIdentity: identity, desktopOwner };
        await atomicJson(launchPath, launch);
        child.unref();
      } finally { await log.close(); }
    }
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (!await ownsProcess(launch)) {
        const saved = await status();
        throw new Error(saved.reason ?? 'Runtime exited during startup; inspect logs/runtime.log.');
      }
      // The daemon writes instance.json before its maintenance participants finish
      // opening; a refused connection here is a startup race, not a dead runtime.
      const running = await control('status').catch(() => null);
      if (running && running.state !== 'starting') {
        if (desktopOwner && !isDeepStrictEqual((await ownedInstance(desktopOwner))?.resources, resources)) throw new DesktopOwnerConflict();
        if (requested) assertFrontendReusable(requested, running.frontend);
        return running;
      }
      await delay(100);
    }
    throw new Error('Runtime startup timed out; data is preserved.');
  }

  async function configureConnection(connection: RuntimeConnection, credential: string, replacing = false): Promise<void> {
    await assertRoot(root);
    const release = await acquireLock(root, 'recovery');
    try { return await withLock(root, async () => {
      if (await exists(join(root, 'retired.json'))) throw new RecoveryError('source-retired');
      const boundary = await exists(join(root, 'maintenance.json')) ? await readJson<{ phase: string; reason?: string }>(join(root, 'maintenance.json')) : undefined;
      if (boundary && boundary.phase !== 'open' && boundary.reason !== 'stop') throw new RecoveryError('configuration-in-maintenance');
      if (await exists(join(root, 'recovery-state.json')) && (await readJson<{ phase: string }>(join(root, 'recovery-state.json'))).phase !== 'active')
        throw new RecoveryError('target-isolated');
      const parsed = runtimeConnectionSchema.parse(connection), descriptor = await environment();
      if (parsed.sourceEnvironmentId !== descriptor.environmentId || !descriptor.services.some(service => service.serviceId === parsed.sourceServiceId))
        throw new Error('Connection source identity mismatch.');
      const config = await configuration(), prior = config.connections.find(value => value.connectionId === parsed.connectionId);
      if (!replacing && prior) throw new Error('Connection already registered.');
      if (replacing) {
        if (!prior) throw new Error('Connection is not registered.');
        const priorRef = prior.credentialRef, nextRef = parsed.credentialRef;
        if (JSON.stringify(fixedRuntimeConnectionDescriptor(prior)) !== JSON.stringify(fixedRuntimeConnectionDescriptor(parsed)))
          throw new Error('Reconnection cannot change the fixed owner or transport descriptor.');
        if (priorRef === nextRef) {
          if (await resolveCredential(root, nextRef) === credential) return;
          throw new Error('Reconnection requires a new private credential reference.');
        }
        const checked = await createOutboundConnection({ connection: parsed, credential: async () => credential, allowInsecureLoopback: true }).check();
        if (checked.state === 'unavailable') throw new Error('Reconnection authorization was not confirmed.');
      }
      let stored: string | undefined;
      if (replacing) try { stored = await resolveCredential(root, parsed.credentialRef); }
      catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error; }
      if (stored !== undefined && stored !== credential) throw new Error('Private credential reference is already in use.');
      if (stored === undefined) await storeCredential(root, parsed.credentialRef, credential);
      await atomicJson(configPath, { ...config, connections: [...config.connections.filter(value => value.connectionId !== parsed.connectionId), parsed] });
    }); } finally { await release(); }
  }

  return {
    modelTask: (input: unknown) => recoveryControl<unknown>('model-task', input),
    prepare: (input?: InstallOptions) => prepare(input),
    async install(input: InstallOptions = { profile: 'local' }): Promise<RuntimeStatus> {
      runtimeEnvironmentSchema.shape.profile.parse(input.profile);
      const deployment = input.deployment === undefined
        ? input.profile === 'local' ? resolveDeployment({ profile: input.profile }, {
          database: input.database ?? { mode: 'managed' }, agent: input.agent,
        }) : undefined
        : deploymentConfigurationSchema.parse(input.deployment);
      validateDeployment({ profile: input.profile }, { deployment, agent: input.agent,
        database: input.database ?? { mode: input.profile === 'remote' ? 'none' : 'managed' } });
      const learningAdmissionPolicy = input.learningAdmissionPolicy === undefined ? undefined
        : learningAdmissionPolicySchema.parse(input.learningAdmissionPolicy);
      await requirePrepared(input, true);
      await initializeRoot(root);
      return withLock(root, async () => {
        if (await exists(configPath)) {
          const config = await configuration();
          const existing = await environment();
          if (existing.profile !== input.profile) throw new Error('Deployment profile change requires a separate environment.');
          if (config.installed) return status();
          await atomicJson(configPath, { ...config, installed: true });
          return status();
        }
        const resources = options.resources;
        if (!resources) throw new Error('Install requires resources from the product distribution.');
        // 运行库版本由发布清单绑定，安装目录又刚按摘要完整校验过；这里再启动一次
        // 打包的 node 只为读版本号，在 macOS 上要让系统首次校验一个新拷贝的可执行
        // 文件，白等约一秒。
        if (resources.nodeVersion !== '24.21.0') throw new Error('Bundled Node.js version mismatch.');
        if (!await exists(join(resources.webRoot, 'index.html'))) throw new Error('Product web entry is missing.');
        const database = input.database ?? { mode: input.profile === 'remote' ? 'none' : 'managed' };
        const host = input.host === 'localhost' ? '127.0.0.1' : input.host ?? '127.0.0.1';
        if (!['school', 'agent'].includes(input.profile) && !['127.0.0.1', '::1'].includes(host)) throw new Error('Device profiles require a loopback listener.');
        if (!['127.0.0.1', '::1', 'localhost'].includes(host) && !input.tls) throw new Error('A shared listener requires a TLS certificate and private key.');
        if (!['127.0.0.1', '::1'].includes(host) && !input.publicEndpoint) throw new Error('A shared listener requires its public HTTPS endpoint.');
        const port = input.port ?? await freePort();
        if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid listener port.');
        const endpoint = input.publicEndpoint ?? `${input.tls ? 'https' : 'http'}://${host === '::1' ? '[::1]' : '127.0.0.1'}:${port}`;
        const target = new URL(endpoint);
        if (!['school', 'agent'].includes(input.profile) && !['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname)) throw new Error('Device profiles require a loopback endpoint.');
        if (target.username || target.password || target.search || target.hash || target.pathname !== '/'
          || !['https:', 'http:'].includes(target.protocol)
          || (!['127.0.0.1', '::1'].includes(host) && target.protocol !== 'https:')) throw new Error('Invalid public endpoint.');
        const environmentId = randomUUID();
        const descriptor: RuntimeEnvironment = {
          formatVersion: 1, environmentId, installationId: randomUUID(),
          clientNamespace: `xunjie.v1.${environmentId}`, profile: input.profile,
          services: [{ environmentId, serviceId: randomUUID(), unit: 'client', endpoint,
            protocolVersion: 1, capabilities: ['runtime.status'] }],
        };
        // Persist identity before preparing resources: retry never adopts a fresh
        // identity for data initialized by an interrupted installation.
        const existing = await exists(environmentPath) ? await environment() : descriptor;
        if (existing.profile !== input.profile) throw new Error('Environment identity/profile mismatch.');
        await atomicJson(environmentPath, existing);
        if (!await exists(join(root, 'credentials', 'control'))) await storeCredential(root, 'control', randomBytes(32).toString('base64url'));
        if (database.mode === 'managed') await prepareDatabase(root, resources);
        if (database.mode === 'external') await inspectDatabase(root, database, true, true);
        await atomicJson(configPath, {
          installed: true, resources, database, host, port: input.publicEndpoint ? port : Number(new URL(existing.services[0]!.endpoint).port || port),
          ...(input.tls ? { tls: input.tls } : {}), ...(input.agent ? { agent: input.agent } : {}), requiredServiceIds: input.requiredServiceIds ?? [], connections: [],
          ...(learningAdmissionPolicy ? { learningAdmissionPolicy } : {}),
          ...(deployment ? { deployment } : {}),
        } satisfies InstalledConfiguration);
        const installed: RuntimeStatus = { state: 'installed', environment: existing, dependencies: [] };
        await atomicJson(join(root, 'status.json'), installed);
        return installed;
      });
    },
    async configureDeployment(value: unknown, settings: { dryRun?: boolean } = {}) {
      const deployment = deploymentConfigurationSchema.parse(value);
      return withLock(root, async () => {
        const config = await configuration(), identity = await environment();
        validateDeployment(identity, { ...config, deployment });
        const before = describeDeployment(identity, config);
        const after = describeDeployment(identity, { ...config, deployment });
        const changes = after.modules.filter(module => module.enabled !== before.modules.find(item => item.unit === module.unit)?.enabled);
        if (!settings.dryRun) {
          if (await control('status')) throw new Error('Stop the environment before applying a deployment configuration. Data is retained.');
          if (await exists(join(root, 'recovery-state.json'))
            && (await readJson<{ phase: string }>(join(root, 'recovery-state.json'))).phase !== 'active')
            throw new Error('An isolated recovery target keeps its authenticated deployment until takeover.');
          await atomicJson(configPath, { ...config, deployment });
        }
        return { applied: !settings.dryRun, deployment: after, changes, restartRequired: true };
      });
    },
    async start(input: { frontendRoot?: string; desktopOwner?: string; resourceManifest?: string; attempt?: string } = {}): Promise<RuntimeStatus> {
      const owner = input.desktopOwner === undefined ? undefined : validateDesktopOwner(input.desktopOwner);
      const attempt = input.attempt === undefined ? undefined : validateDesktopOwner(input.attempt);
      if (attempt && !owner) throw new Error('桌面启动的尝试标识需要 desktop-owner。');
      if (attempt) configureStartupTrace({ root, attempt });
      await assertRoot(root);
      return withLock(root, async () => {
        if (await exists(join(root, 'retired.json'))) throw new RecoveryError('source-retired');
        const config = await configuration();
        if (!config.installed) throw new Error('Install the product before starting it.');
        if (owner) {
          for (const file of ['instance.json', 'launch.json']) {
            const record = await liveRecord(file);
            if (record && record.desktopOwner !== owner) throw new DesktopOwnerConflict();
          }
        }
        const requested = input.frontendRoot === undefined ? undefined : await inspectProductFrontend(input.frontendRoot);
        const current = await control('status');
        if (current) {
          if (owner) {
            const instance = await ownedInstance(owner);
            if (!instance || !isDeepStrictEqual(instance.resources, options.resources)
              || !isDeepStrictEqual(config.resources, options.resources)) throw new DesktopOwnerConflict();
            if (!['ready', 'degraded'].includes(current.state)) throw new Error('桌面运行时未就绪。');
          }
          if (requested) assertFrontendReusable(requested, current.frontend);
          return current;
        }
        if (!owner) {
          await requirePrepared();
          await prepareCommandSandbox();
          return startProcess(config.resources, requested);
        }
        const candidate = options.resources;
        if (!candidate || !requested) throw new Error('桌面启动需要完整产品资源。');
        // Every ownership check in this launch and the daemon it starts reads
        // creation time through the packaged helper, not a PowerShell child.
        configureProcessIdentity(candidate.windowsSessionHelper);
        if (candidate.nodeVersion !== config.resources.nodeVersion || (config.database.mode === 'managed'
          && candidate.postgresVersion !== config.resources.postgresVersion)) throw new Error('运行库版本变化需要先执行产品恢复升级。');
        // A Windows runtime-library check is a PowerShell start; it used to sit
        // in front of every first launch. Start PostgreSQL first — a missing
        // runtime surfaces there anyway — and raise the installer prompt only
        // once the start has actually failed.
        let deferredPrep: Promise<{ status: 'ready' | 'installation-required' }> | undefined;
        const prep = await traceStage('dependency-check', async () => {
          // A warm launch reuses the previous answer: the check only depends on
          // the packaged helper and the OS build, and re-running it costs a
          // PowerShell start on every launch.
          if (await prerequisiteReadyRecently(root, candidate)) return { status: 'ready' as const };
          const verify = async () => {
            const result = await prepareProductPrerequisites(candidate, config.database);
            if ((await environment()).profile === 'local') await checkWindowsSessionPrerequisite(candidate);
            if (result.status === 'ready') await rememberPrerequisite(root, candidate);
            return { status: result.status };
          };
          if (process.platform !== 'win32') return verify();
          deferredPrep = verify().catch(() => ({ status: 'ready' as const }));
          return { status: 'ready' as const };
        });
        if (prep.status === 'installation-required') throw new ProductInstallationRequiredError(prep);
        if (!isDeepStrictEqual(candidate, config.resources)) {
          const { stdout } = await promisify(execFile)(candidate.nodePath, ['--version'], { timeout: 5000, windowsHide: true });
          if (stdout.trim() !== 'v' + candidate.nodeVersion) throw new Error('Bundled Node.js version mismatch.');
          if (config.database.mode === 'managed') {
            const pg = await readJson<{ version: string }>(join(root, 'database.json'));
            if (pg.version !== candidate.postgresVersion) throw new Error('PostgreSQL version mismatch.');
            await verifyPostgresTools(candidate);
          }
        }
        let child: ChildProcess | undefined;
        try {
          const launchId = attempt ?? randomUUID();
          await prepareCommandSandbox();
          const running = await startProcess(candidate, requested, owner, launchId, launched => { child = launched; });
          if (!['ready', 'degraded'].includes(running.state)) throw new Error(running.reason ?? '桌面运行时未就绪。');
          // Publication follows the authenticated health and frontend checks.
          // Until this point the previous installation is the restart fallback.
          if (!child) throw new Error('上次桌面启动正在收尾，请重试。');
          // The recording is durable before the launch answers: a caller that
          // stops right after this return must find the same instance.
          await commitDesktopResources(root, await configuration(), candidate, launchId, input.resourceManifest)
            .then(() => traceStartup('version-binding-commit', 'ok'), error => {
              traceStartup('version-binding-commit', 'failed');
              throw error;
            });
          return running;
        } catch (error) {
          if (child) await stopOwned(owner);
          // The deferred Windows check knows why PostgreSQL could not start.
          if (deferredPrep && (await deferredPrep).status === 'installation-required') {
            throw new ProductInstallationRequiredError({ status: 'installation-required' });
          }
          throw error;
        } finally {
          if (child?.connected) child.disconnect();
        }
      });
    },
    async stopDesktop(value: string) {
      const owner = validateDesktopOwner(value);
      if (!await exists(configPath)) return { stopped: false };
      await assertRoot(root);
      return withLock(root, () => stopOwned(owner));
    },
    async activeWork(value: string) {
      const owner = validateDesktopOwner(value);
      await assertRoot(root);
      return withLock(root, async () => {
        if (!await ownedInstance(owner)) throw new DesktopOwnerConflict();
        return recoveryControl<{ active: boolean }>('active-work', undefined, owner);
      });
    },
    status,
    recovery: {
      configure: (policy: BackupPolicy) => recoveryControl<{ configured: true }>('configure', policy),
      catalog: (directory?: string) => recoveryControl<{ backups: RecoveryManifest[]; latest: unknown; operations: unknown[] }>('catalog', { directory }),
      backup: (input: { directory?: string; recoveryKeyRef?: string; keep?: number; minimumFreeBytes?: number; leaveClosed?: boolean } = {}) => recoveryControl<RecoveryManifest>('backup', input),
      resume: () => recoveryControl('resume'),
      async retire(input: { backupId: string; targetInstallationId: string }): Promise<RetirementProof> {
        await assertRoot(root);
        if (await exists(join(root, 'retired.json'))) {
          const proof = await readJson<RetirementProof>(join(root, 'retired.json'));
          const expected = await environment();
          if (proof.sourceEnvironmentId !== expected.environmentId || proof.sourceInstallationId !== expected.installationId
            || proof.backupId !== input.backupId || proof.targetInstallationId !== input.targetInstallationId
            || typeof proof.retiredAt !== 'string' || !Number.isFinite(Date.parse(proof.retiredAt))) throw new RecoveryError('retirement-conflict');
          return { sourceEnvironmentId: proof.sourceEnvironmentId, sourceInstallationId: proof.sourceInstallationId,
            targetInstallationId: proof.targetInstallationId, backupId: proof.backupId, retiredAt: proof.retiredAt };
        }
        return recoveryControl<RetirementProof>('retire', input);
      },
      fenceSource: (input: { sourceEnvironmentId: string; sourceServiceId: string; sourceInstallationId?: string; timeoutMs?: number;
        backupId?: string; targetInstallationId?: string; sourceServiceIds?: readonly string[] }) =>
        recoveryControl<import('./connections.js').SourceFenceProof & { execution: import('./recovery-types.js').ReceiverExecutionBoundary }>('fence-source', input),
      takeover: (input: { sourceRoot: string; receivers: ({ id: string; root: string } | import('./ssh-recovery.js').SshRecoveryReceiver)[] }) => recoveryControl('takeover', input),
    },
    async stop() { await assertRoot(root); return withLock(root, stopUnlocked); },
    async uninstall(): Promise<RuntimeStatus> {
      await assertRoot(root);
      return withLock(root, async () => {
        await stopUnlocked();
        const config = await configuration();
        await atomicJson(configPath, { ...config, installed: false });
        return status();
      });
    },
    async deleteEnvironment(input: { environmentId: string }): Promise<void> {
      await assertRoot(root);
      const release = await acquireLock(root, 'recovery');
      try { return await withLock(root, async () => {
        if (input.environmentId !== (await environment()).environmentId) throw new Error('Environment identity mismatch; refusing deletion.');
        const operations = join(root, 'recovery-operations');
        if (await exists(operations)) for (const name of await readdir(operations)) {
          if (!/^[0-9a-f-]{36}\.json$/i.test(name)) continue;
          const operation = await readJson<{ cleanup?: { disposition: string } }>(join(operations, name));
          // The recovery lock is released when an export times out, even though
          // its producer may still create pins. Only an owner-aware manager can
          // confirm cleanup; deletion must preserve its evidence until then.
          if (operation.cleanup && !['verified', 'released'].includes(operation.cleanup.disposition)) {
            throw new RecoveryError('backup-cleanup-pending');
          }
        }
        await stopUnlocked();
        for (const name of await readdir(root)) {
          if (name !== 'installation.json' && name !== 'environment.json' && isOwnedEnvironmentEntry(name)) await removeOwned(root, name);
        }
        // Keep identity/configuration until cleanup succeeds so a failed delete
        // remains diagnosable and can be retried with the same environmentId.
        await removeOwned(root, 'installation.json');
        await removeOwned(root, 'environment.json');
      }); } finally { await release(); }
    },
    async database() { const config = await configuration(); return databaseBinding(root, config.database); },
    async setCredential(ref: string, value: string) {
      await initializeRoot(root);
      return withLock(root, () => storeCredential(root, ref, value));
    },
    connect: (connection: RuntimeConnection, credential: string) => configureConnection(connection, credential),
    reconnect: (connection: RuntimeConnection, credential: string) => configureConnection(connection, credential, true),
    async authorize(input: ConnectionAuthorization, targetServiceId?: string) {
      await assertRoot(root);
      const descriptor = await environment();
      const service = targetServiceId === undefined ? descriptor.services[0]!
        : descriptor.services.find(item => item.serviceId === targetServiceId);
      if (!service) throw new Error('Unknown target service identity.');
      if (input.capabilities.some(capability => capability !== 'runtime.status'))
        return recoveryControl<import('./connections.js').ConnectionGrant>('authorize-capability', { authorization: input, targetServiceId: service.serviceId });
      return createConnectionAuthority({ root, service, handlers: { 'runtime.status': () => status() } }).authorize(input);
    },
    async revoke(grantId: string) {
      await assertRoot(root);
      let revoked = false;
      for (const service of (await environment()).services) {
        if (await createConnectionAuthority({ root, service, handlers: { 'runtime.status': () => status() } }).revoke(grantId)) revoked = true;
      }
      return revoked;
    },
  };
}
