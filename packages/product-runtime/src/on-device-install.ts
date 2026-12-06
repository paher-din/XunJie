import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, realpath, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, relative, toNamespacedPath } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { type OnDeviceInstallState, onDeviceFolderRequestSchema, onDeviceInstallCommandSchema } from '@xunjie/contracts/model-connections';
import { spaceIdentitySchema, type SpaceIdentity } from '@xunjie/contracts/spaces';
import { StorageError } from '@xunjie/storage';
import type { createModelGateway } from '@xunjie/model-gateway';
import { z } from 'zod';
import { atomicJson, exists, readJson } from './io.js';
import { resolveCredential } from './postgres.js';
import { createOnDeviceInference, type OnDeviceInference } from './on-device-inference.js';
import { probeOnDeviceModel, recommendedPack } from './on-device-model.js';
import { discardModelDownload, modelPackSchema, readModelPacks, receivedModelBytes, receiveModelPack, removeInstalledModelFiles, unpackModel } from './on-device-package.js';
import { createModelStorage, freeModelSpace, inspectModelFolder, modelStorageSchema, ownedModelDirectory, verifyModelStorage } from './on-device-location.js';

// A journal is transient resume state written by whichever release started the
// download. A newer release may have recorded fields this one does not know
// (multi-part packs), and refusing to read those would leave the environment
// unbootable after a downgrade, so only the fields used here are required.
const journalPackSchema = z.looseObject(modelPackSchema.shape);
const journalSchema = z.object({ pack: journalPackSchema, identity: spaceIdentitySchema, connectionId: z.uuid(),
  port: z.number().int().min(0).max(65535), phase: z.enum(['downloading','paused','verifying','starting','ready','failed','removing','retained']),
  selectionVersion: z.number().int().nonnegative().nullable(), error: z.string().optional(), storage: modelStorageSchema.optional() });
type Journal = z.infer<typeof journalSchema>;
type Gateway = Awaited<ReturnType<typeof createModelGateway>>;
const modelId = 'wepocketmodel-4b';

async function availablePort(previous: number) {
  if (!previous) return 0;
  const check = createServer();
  try {
    await new Promise<void>((resolve, reject) => { check.once('error', reject); check.listen(previous, '127.0.0.1', resolve); });
    await new Promise<void>((resolve, reject) => check.close(error => error ? reject(error) : resolve()));
    return previous;
  } catch (error) {
    if (['EADDRINUSE', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return 0;
    throw error;
  }
}

export async function openOnDeviceInstall(root: string, catalogFile: string | undefined, models: Gateway) {
  const directory = join(root, 'on-device-model'), file = join(directory, 'install.json');
  const preference = join(directory, 'location.json');
  let preferred = await exists(preference) ? z.string().min(1).parse(await readJson(preference)) : directory;
  let state: Journal | undefined = await exists(file) ? journalSchema.parse(await readJson(file)) : undefined;
  let service: OnDeviceInference | undefined, child: ChildProcess | undefined;
  let controller: AbortController | undefined, task: Promise<void> | undefined, closing = false;
  let commands: Promise<unknown> = Promise.resolve();
  function serial<T>(operation: () => Promise<T>) {
    const next = commands.then(operation, operation);
    commands = next.catch(() => {});
    return next;
  }
  async function phase(value: Journal['phase'], error?: string) {
    if (!state) return;
    state.phase = value;
    if (error) state.error = error; else delete state.error;
    await atomicJson(file, state);
  }
  const probe = async () => probeOnDeviceModel(root, state ? [state.pack] : await readModelPacks(catalogFile));
  function checkOwner(identity: SpaceIdentity) {
    const owner = state?.identity;
    if (identity.kind !== 'personal' || owner && (owner.environmentId !== identity.environmentId
      || owner.spaceId !== identity.spaceId || owner.principalId !== identity.principalId)) throw new StorageError('forbidden');
  }
  function currentFolder() { return state ? state.storage?.parent ?? directory : preferred; }
  function filesFor(job: Journal) { return job.storage ? verifyModelStorage(job.storage, job.connectionId) : Promise.resolve(directory); }
  async function browse(identity: SpaceIdentity, input: unknown) {
    checkOwner(identity);
    const { path } = onDeviceFolderRequestSchema.parse(input);
    if (path) return inspectModelFolder(path, true);
    const current = currentFolder();
    if (current === directory) return inspectModelFolder(current, true);
    return inspectModelFolder(current, true).catch(() => inspectModelFolder(directory, true));
  }
  async function snapshot(identity: SpaceIdentity): Promise<OnDeviceInstallState> {
    checkOwner(identity);
    const job = state;
    const path = currentFolder();
    const location = { path, freeBytes: await freeModelSpace(path).catch(() => null) };
    if (!job) return { phase: 'idle', downloadedBytes: 0, totalBytes: 0, location };
    const totalBytes = job.pack.bytes;
    const files = await filesFor(job).catch(() => undefined);
    const downloadedBytes = !files ? 0 : await exists(join(files, job.pack.sha256)) ? totalBytes
      : await receivedModelBytes(job.pack, files);
    const selected = job.phase === 'ready' ? (await models.selection.read(identity)).selected?.connection.connectionId === job.connectionId : undefined;
    return { phase: job.phase, downloadedBytes, totalBytes, location, ...(job.error ? { error: job.error } : {}),
      ...(job.phase === 'retained' ? { retainedConnectionId: job.connectionId } : {}), ...(selected === undefined ? {} : { selected }) };
  }
  async function stopChild() {
    service = undefined;
    const worker = child;
    child = undefined;
    if (worker && worker.exitCode === null && worker.signalCode === null) {
      const done = once(worker, 'exit').catch(() => {});
      worker.kill();
      await done;
    }
  }
  function ownsProvider(scope: string, providerId: string) {
    if (!state || state.connectionId !== providerId) return false;
    const { environmentId, spaceId, principalId } = state.identity;
    return scope === [environmentId, spaceId, principalId].join('.');
  }
  async function verifyInstallDirectory() {
    if (relative(join(await realpath(root), 'on-device-model'), await realpath(directory)) !== '') throw new StorageError('unavailable');
  }
  async function uninstall(job: Journal) {
    // The provider tombstone has already committed. Keep the install journal until every owned payload is gone.
    job.phase = 'removing';
    delete job.error;
    controller?.abort();
    try {
      await task;
      await stopChild();
      await verifyInstallDirectory();
      const files = await filesFor(job);
      await removeInstalledModelFiles(job.pack, files);
      await rm(file, { force: true });
      state = undefined;
      // The journal no longer needs the directory identity for retries. Never remove siblings a user placed there.
      if (job.storage) await verifyModelStorage(job.storage, job.connectionId).then(path => rmdir(path)).catch(() => {});
    } catch {
      job.phase = 'removing';
      job.error = '请确认原安装磁盘已连接并关闭占用模型文件的程序，然后重试。';
      throw new StorageError('unavailable');
    }
  }
  const reconcileRemoval = (scope: string, providerId: string) => serial(async () => {
    const job = state;
    if (job && ownsProvider(scope, providerId) && await models.providers.installationRemoval(job.identity, providerId) === 'requested')
      await uninstall(job);
  });
  async function launch(job: Journal, signal: AbortSignal) {
    const target = toNamespacedPath(join(await filesFor(job), job.pack.sha256)), gpu = job.pack.backend === 'cuda';
    const token = createHmac('sha256', await resolveCredential(root, 'control')).update('xunjie/device-model/v1/' + job.connectionId).digest('base64url');
    // Ask the child for the actual listening port before sending a bearer to it.
    // Embedded CPython normalizes relative ._pth entries. Keep the explicit extended-length path
    // while Transformers enumerates packages below a deep Windows user-profile directory.
    const bootstrap = [
      'import runpy, sys',
      'sys.path[:0] = sys.argv[1:3]',
      'sys.argv = sys.argv[3:]',
      'runpy.run_path(sys.argv[0], run_name="__main__")',
    ].join('\n');
    const worker = spawn(join(target, 'python/python.exe'), ['-B', '-u', '-X', 'utf8', '-c', bootstrap,
      join(target, 'python/Lib/site-packages'), join(target, 'bridge'), join(target, 'bridge/wepm_server.py'),
      '--parent-pid', String(process.pid), '--model', modelId, '--backend', job.pack.backend, '--weights', join(target, 'weights'), '--sdk', join(target, 'sdk'),
      ...(!gpu ? ['--dll', join(target, 'native/wepm_gguf.dll')] : []), '--port', String(await availablePort(job.port))],
      { cwd: target, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HF_HUB_DISABLE_PROGRESS_BARS: '1', XJ_ON_DEVICE_MODEL_TOKEN: token } });
    child = worker;
    // Native dependencies expect a writable stderr on Windows. Drain it without recording prompts or credentials.
    worker.stderr.resume();
    const exited = new AbortController();
    const markExit = () => {
      exited.abort();
      if (child === worker && state === job && job.phase === 'ready' && !closing) {
        service = undefined;
        void serial(async () => {
          if (state === job && job.phase === 'ready') await phase('failed', '模型服务已停止，请重试启动。');
        }).catch(() => {});
      }
    };
    worker.once('error', markExit); worker.once('exit', markExit);
    const live = AbortSignal.any([signal, exited.signal, AbortSignal.timeout(300_000)]);
    const lines = createInterface({ input: worker.stdout });
    let failure = '模型进程未能开始监听，请重试启动。';
    try {
      const [line] = await once(lines, 'line', { signal: live }) as [string];
      const listening = z.object({ event: z.literal('listening'), port: z.number().int().min(1).max(65535), modelId: z.literal(modelId) }).parse(JSON.parse(line));
      job.port = listening.port;
      await atomicJson(file, job);
      failure = '模型权重未能加载，请检查可用内存或显存后重试。';
      const connection = createOnDeviceInference({ XJ_ON_DEVICE_MODEL_PORT: String(job.port), XJ_ON_DEVICE_MODEL_TOKEN: token })!;
      while (true) {
        live.throwIfAborted();
        const status = await connection.status().catch(() => undefined);
        if (status?.ready && status.modelId === modelId && status.backend === job.pack.backend) break;
        await delay(400, undefined, { signal: live });
      }
      live.throwIfAborted();
      failure = '模型已加载，个人空间连接登记失败，请重试。';
      const baseUrl = 'http://127.0.0.1:' + job.port + '/v1/xunjie';
      const old = (await models.list(job.identity)).find(row => row.connectionId === job.connectionId);
      if (!old || old.baseUrl !== baseUrl) {
        await models.save(job.identity, { requestId: randomUUID(), connectionId: job.connectionId, expectedVersion: old?.version ?? 0,
          name: 'WePocketModel 4B · 本机', protocol: 'chat-completions', baseUrl, path: '/chat/completions', modelId,
          dialect: 'standard', parameterMode: 'plain', enabled: true, contextWindow: gpu ? 4096 : 8192, maxOutputTokens: 384,
          compactionHeadroomTokens: 256, imageInput: false, credential: { action: 'replace', value: token } });
      }
      if (job.selectionVersion !== null) {
        failure = '模型连接已登记，个人空间选用失败，请重试。';
        try { await select(job, job.selectionVersion); }
        catch (error) { if (!(error instanceof StorageError && error.code === 'conflict')) throw error; }
        job.selectionVersion = null;
      }
      live.throwIfAborted();
      service = connection;
      await phase('ready');
    } catch (error) {
      if (signal.aborted) throw error;
      throw Error(failure);
    } finally { lines.close(); }
  }
  const select = (job: Journal, expectedVersion: number) => models.selection.save(job.identity, {
    requestId: randomUUID(), expectedVersion, source: { kind: 'personal', owner: 'self', connectionId: job.connectionId } });

  function run(job: Journal) {
    const runController = new AbortController();
    controller = runController;
    const signal = runController.signal;
    task = (async () => {
      try {
        await stopChild();
        const files = await filesFor(job);
        if (!await exists(join(files, job.pack.sha256))) {
          await phase('downloading');
          await receiveModelPack(job.pack, catalogFile, files, signal);
          signal.throwIfAborted();
          await phase('verifying');
          await unpackModel(job.pack, files, signal);
        } else await discardModelDownload(job.pack, files);
        signal.throwIfAborted();
        await phase('starting');
        await launch(job, signal);
      } catch (error) {
        await stopChild();
        if (!signal.aborted) {
          const message = error instanceof Error && /^[\u4e00-\u9fff]/u.test(error.message) ? error.message
            : job.phase === 'starting' ? '本地模型启动或连接失败，请检查可用内存并重试。' : '模型安装未完成，请检查安装介质、网络和可用空间后重试。';
          await phase('failed', message);
        }
      }
    })().finally(() => { controller = undefined; task = undefined; });
    void task.catch(() => {});
  }
  async function command(identity: SpaceIdentity, input: unknown) {
    const command = onDeviceInstallCommandSchema.parse(input);
    const { action } = command;
    return serial(async () => {
      checkOwner(identity);
      if (closing) throw new StorageError('maintenance');
      if (command.action === 'remove-retained-files') {
        if (state) {
          if (state.connectionId !== command.connectionId || state.phase !== 'retained') throw new StorageError('conflict');
          await verifyInstallDirectory();
          await phase('removing'); // Persist explicit consent for a former configuration-only deletion.
          await uninstall(state);
        }
      } else if (action === 'retry-removal') {
        if (state) {
          if (state.phase !== 'removing') throw new StorageError('conflict');
          await uninstall(state);
        }
      } else if (state?.phase === 'removing' || state?.phase === 'retained') throw new StorageError('conflict');
      else if (command.action === 'location') {
        if (state) throw new StorageError('conflict');
        const folder = await inspectModelFolder(command.path, false);
        await mkdir(directory, { recursive: true });
        await atomicJson(preference, folder.path);
        preferred = folder.path;
      } else if (command.action === 'start' && !state) {
        if (command.path && command.path !== preferred) throw new StorageError('conflict');
        const packs = await readModelPacks(catalogFile);
        const hardware = await probeOnDeviceModel(root, packs);
        if (hardware.status !== 'detected' || !hardware.recommendation) throw new StorageError('unavailable');
        const pack = recommendedPack(hardware, packs);
        if (!pack) throw new StorageError('unavailable');
        const custom = preferred.toLowerCase() !== directory.toLowerCase();
        const folder = custom ? await inspectModelFolder(preferred, false) : undefined;
        if ((folder?.freeBytes ?? hardware.freeDiskBytes) < hardware.recommendation.requiredDiskBytes) throw new StorageError('unavailable');
        await mkdir(directory, { recursive: true });
        const connectionId = randomUUID(), selectionVersion = (await models.selection.read(identity)).version;
        const storage = folder ? await createModelStorage(folder.path, connectionId).catch(() => { throw new StorageError('unavailable'); }) : undefined;
        const job: Journal = { identity, pack, port: 0, connectionId, phase: 'downloading', selectionVersion, storage };
        try { await atomicJson(file, job); }
        catch (error) {
          if (storage) await rmdir(ownedModelDirectory(storage.parent, connectionId)).catch(() => {});
          throw error;
        }
        state = job;
        run(state);
      } else if (state && (action === 'resume' || action === 'start') && !task && ['paused','failed'].includes(state.phase)) {
        const files = await filesFor(state).catch(() => undefined);
        await phase(files && await exists(join(files, state.pack.sha256)) ? 'starting' : 'downloading');
        run(state);
      } else if (state && action === 'pause' && state.phase === 'downloading') {
        controller?.abort(); await task; await phase('paused');
      } else if (state && action === 'cancel' && ['paused','downloading','failed'].includes(state.phase)) {
        controller?.abort(); await task;
        // A previously installed model may already own a saved connection. Retry its startup instead.
        const files = await filesFor(state);
        if (await exists(join(files, state.pack.sha256))) throw new StorageError('conflict');
        await discardModelDownload(state.pack, files);
        const custom = !!state.storage;
        await rm(file, { force: true }); state = undefined;
        if (custom) await rmdir(files).catch(() => {});
      } else if (state && action === 'select' && state.phase === 'ready') {
        await select(state, (await models.selection.read(identity)).version);
      }
      return snapshot(identity);
    });
  }
  if (state) {
    const removal = await models.providers.installationRemoval(state.identity, state.connectionId);
    if (removal === 'requested' || state.phase === 'removing') await uninstall(state).catch(() => {});
    else if (removal === 'retained') { state.phase = 'retained'; delete state.error; }
    else if (state.phase === 'downloading') await phase('paused');
    else if (['ready','starting','verifying'].includes(state.phase)) { await phase('starting'); run(state); }
  }
  return { probe, browse, snapshot, command, ownsProvider, reconcileRemoval, inference: (identity: SpaceIdentity): OnDeviceInference => {
    checkOwner(identity);
    if (!service) throw new StorageError('unavailable');
    return service;
  }, async close() {
    closing = true;
    await serial(async () => {
      controller?.abort(); await task;
      if (state?.phase === 'downloading') await phase('paused');
      await stopChild();
    });
  } };
}
export type OnDeviceInstall = Awaited<ReturnType<typeof openOnDeviceInstall>>;
