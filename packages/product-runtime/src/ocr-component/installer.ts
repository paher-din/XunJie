import { mkdir, mkdtemp, readdir, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ocrInstallStatusSchema, type OcrInstallStatus } from '@xunjie/contracts/ocr-component';
import { acquireLock, atomicJson, exists, ownsProcess, processIdentity, readJson } from '../io.js';
import { downloadArchive, fileSize, InstallFailure, validateArchive, writeArchive } from './transfer.js';
import { startOcrBatch } from './reader.js';
import { assembleArchive } from './assembly.js';
import { winX64OcrRelease, windowsOcrDownloadUrl, windowsOcrRoot, unpackOcr, testOcr } from './windows.js';

const pinSchema = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/), sha256: z.string().regex(/^[a-f0-9]{64}$/), protocolVersion: z.literal(1) });
type Pin = z.infer<typeof pinSchema>;
const progressSchema = z.object({ sha256: z.string(), status: ocrInstallStatusSchema, pid: z.number().int().positive(), processIdentity: z.string() });
type Source = AsyncIterable<Uint8Array>;

export function createOcrInstaller({
  root = windowsOcrRoot(), release = winX64OcrRelease, url = windowsOcrDownloadUrl(release),
  unpack = unpackOcr, selfTest = testOcr, retryMs = 15_000,
  freeBytes = async (dir: string) => { const fs = await statfs(dir); return fs.bavail * fs.bsize; },
} = {}) {
  const pin = pinSchema.parse(release);
  const assembly = url === undefined ? release.assembly : undefined;
  const versionDir = (p: Pin) => join(root, p.version + '-' + p.sha256.slice(0, 24));
  const partial = join(root, pin.sha256 + '.part');
  const pointer = join(root, 'active.json'), progressFile = join(root, 'install-state.json');
  const halt = new AbortController();
  let automatic: Promise<void> | undefined, download: AbortController | undefined;
  let timer: NodeJS.Timeout | undefined, failures = 0;
  let queuedRetry = false;
  const listeners = new Set<() => void>();
  async function runtime() {
    const current = await active();
    if (!current) return null;
    return { model: 'ocr-v1/' + current.sha256, start: (signal: AbortSignal) => startOcrBatch(root, versionDir(current), signal) };
  }
  const imports = new Set<Promise<OcrInstallStatus>>();
  const empty = (phase: OcrInstallStatus['phase'], activeVersion: string | null, receivedBytes = 0): OcrInstallStatus =>
    ({ phase, targetVersion: pin.version, activeVersion, receivedBytes, totalBytes: release.archiveBytes });

  async function installed(candidate: Pin) {
    const directory = versionDir(candidate);
    try {
      const receipt = pinSchema.safeParse(await readJson(join(directory, '.installed.json')));
      return receipt.success && receipt.data.sha256 === candidate.sha256 && receipt.data.version === candidate.version &&
        await exists(join(directory, 'runtime', 'python.exe')) && await exists(join(directory, 'worker.py'));
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return false; throw error; }
  }
  async function active(): Promise<Pin | null> {
    try {
      const result = pinSchema.safeParse(await readJson(pointer));
      return result.success && await installed(result.data) ? result.data : null;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
  }
  async function status(): Promise<OcrInstallStatus> {
    const current = await active();
    if (current?.sha256 === pin.sha256 && current.version === pin.version)
      return empty('ready', pin.version, release.archiveBytes);
    try {
      const saved = progressSchema.safeParse(await readJson(progressFile));
      if (saved.success && saved.data.sha256 === pin.sha256) {
        const { phase } = saved.data.status;
        if (phase !== 'ready' && (!['downloading', 'verifying'].includes(phase) || await ownsProcess(saved.data)))
          return { ...saved.data.status, activeVersion: current?.version ?? null };
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    return empty('idle', current?.version ?? null, Math.min(await fileSize(partial), release.archiveBytes));
  }
  async function requireSpace(bytes: number) {
    if (await freeBytes(root) < bytes) throw new InstallFailure('disk-space');
  }
  function cancelRetry() { clearTimeout(timer); timer = undefined; }
  function scheduleRetry() {
    if (halt.signal.aborted || timer) return;
    timer = setTimeout(() => { timer = undefined; prepare(); }, Math.min(retryMs * 2 ** Math.min(failures++, 4), 240_000));
    timer.unref();
  }

  async function install(input?: Source): Promise<OcrInstallStatus> {
    const unlock = await acquireLock(root, 'ocr-install', 15 * 60_000);
    let stage: string | undefined;
    try {
      halt.signal.throwIfAborted();
      // Only the lock owner may remove staging directories left by a stopped host.
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory() && /^stage-[A-Za-z0-9]{6}$/.test(entry.name)) await rm(join(root, entry.name), { recursive: true, force: true });
      }
      const current = await active();
      const oldVersion = current?.version ?? null;
      const ready = current?.sha256 === pin.sha256 && oldVersion === pin.version;
      const owner = { pid: process.pid, processIdentity: (await processIdentity(process.pid))!, sha256: pin.sha256 };
      let received = await fileSize(partial);
      async function publish(phase: OcrInstallStatus['phase'], reason?: OcrInstallStatus['reason']) {
        const state = { ...empty(phase, phase === 'ready' ? pin.version : oldVersion, received), ...(reason ? { reason } : {}) };
        await atomicJson(progressFile, { ...owner, status: state });
        return state;
      }
      try {
        const next = versionDir(pin);
        const complete = ready || await installed(pin);
        if (!complete && await exists(next)) {
          if (current && versionDir(current) === next) throw new InstallFailure('storage');
          // Reclaim an interrupted extraction before evaluating available disk space for the retry.
          await rm(next, { force: true, recursive: true, maxRetries: 5, retryDelay: 200 });
        }
        if (!input && complete) {
          if (!ready) await atomicJson(pointer, pin);
          await rm(partial, { force: true });
          return empty('ready', pin.version, release.archiveBytes);
        }
        if (received > release.archiveBytes) { await rm(partial); received = 0; }
        if (!input && !url && !assembly && received !== release.archiveBytes) return await publish('awaiting-release');
        if (input) {
          // An invalid offline import must not replace the resumable download or the active version.
          await requireSpace(release.requiredFreeBytes);
        } else await requireSpace(release.requiredFreeBytes - received);
        stage = await mkdtemp(join(root, 'stage-'));
        const archive = input ? join(stage, 'import.zip') : partial;
        let lastUpdate = Date.now();
        const progress = async (size: number) => {
          received = size;
          if (Date.now() - lastUpdate >= 1000) { lastUpdate = Date.now(); await publish('downloading'); }
        };
        if (input) {
          received = 0;
          await publish('downloading');
          if (await writeArchive(input, archive, 0, release.archiveBytes, progress, halt.signal) !== release.archiveBytes)
            throw new InstallFailure('invalid-package');
        } else if (received < release.archiveBytes) {
          await publish('downloading');
          download = new AbortController();
          try {
            const signal = AbortSignal.any([download.signal, halt.signal]);
            if (assembly) await assembleArchive(assembly, archive, release.archiveBytes, received, progress, signal);
            else await downloadArchive(url!, archive, release.archiveBytes, received, progress, signal);
          }
          finally { download = undefined; }
        }
        await publish('verifying');
        await validateArchive(archive, release.archiveBytes, pin.sha256);
        if (!ready) {
          await requireSpace(release.requiredFreeBytes - release.archiveBytes);
          if (!complete) {
            // Only the atomic pointer publishes a version. Windows may keep a newly run DLL's directory open.
            await mkdir(next);
            try {
              await unpack(archive, next, release.installedBytes, halt.signal);
              const identity = await readJson<{ version: string; platform: string; protocolVersion: number }>(join(next, 'component.json'));
              if (identity.version !== pin.version || identity.platform !== release.platform || identity.protocolVersion !== pin.protocolVersion)
                throw new InstallFailure('invalid-package');
              try { await selfTest(next, halt.signal); } catch { throw new InstallFailure('self-test'); }
              await atomicJson(join(next, '.installed.json'), pin);
            } catch (error) {
              await rm(next, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
              throw error;
            }
          }
          await atomicJson(pointer, pin);
        }
        await rm(partial, { force: true });
        failures = 0;
        cancelRetry();
        received = release.archiveBytes;
        return await publish('ready');
      } catch (error) {
        const reason = error instanceof InstallFailure ? error.reason :
          (error as NodeJS.ErrnoException).code === 'ENOSPC' ? 'disk-space' : 'storage';
        if (reason === 'network') {
          received = await fileSize(partial);
          const state = await publish('waiting-network');
          scheduleRetry();
          return state;
        }
        if (reason === 'invalid-package' && !input) { await rm(partial, { force: true }); received = 0; }
        const state = await publish('error', reason);
        if (input) throw new InstallFailure(reason);
        return state;
      }
    } finally {
      try { if (stage) await rm(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); }
      finally { await unlock(); }
    }
  }

  function prepare(forceRetry = false) {
    if (halt.signal.aborted || imports.size || timer && !forceRetry) return;
    if (automatic) {
      if (forceRetry) queuedRetry = true;
      return;
    }
    cancelRetry();
    automatic = install().then(result => {
      if (result.phase === 'ready') { queuedRetry = false; listeners.forEach(listener => listener()); }
    }, () => { scheduleRetry(); }).finally(() => {
      automatic = undefined;
      if (queuedRetry) { queuedRetry = false; prepare(); }
    });
  }
  async function importArchive(input: Source) {
    if (halt.signal.aborted) throw new InstallFailure('storage');
    cancelRetry();
    download?.abort();
    const job = install(input);
    imports.add(job);
    try { const result = await job; if (result.phase === 'ready') listeners.forEach(listener => listener()); return result; }
    finally { imports.delete(job); }
  }
  async function close() {
    halt.abort(); cancelRetry();
    await Promise.allSettled([automatic, ...imports]);
  }
  return { status, prepare, importArchive, close, runtime,
    onReady(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; } };
}
export type OcrInstaller = ReturnType<typeof createOcrInstaller>;
