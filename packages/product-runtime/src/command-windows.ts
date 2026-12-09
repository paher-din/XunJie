import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';

/**
 * Windows commands run only inside a sandbox.
 * MXC when the OS can enforce BaseContainer, otherwise one elevated
 * srt-win install. Outbound destinations are allowed by the product,
 * through the sandbox proxy. The model has no list to edit.
 */

const exec = promisify(execFile);
const sandboxPackage = '@anthropic-ai/' + 'sandbox-runtime';
const mxcPackage = '@microsoft/' + 'mxc-sdk/v1';
const loadModule = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<unknown>;

type LiteralPath = { path: string; literal: true };
type Backend = 'mxc' | 'srt-win';

interface SandboxedProcess {
  pid: number;
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  wait(): Promise<{ exitCode: number; timedOut: boolean }>;
  kill(): void;
  dispose(): void;
}

interface SrtWinSpawn { exe: string; prependArgs: readonly string[] }

interface SandboxRuntimeModule {
  SandboxManager: {
    initialize(config: unknown, ask?: () => Promise<boolean>, monitor?: boolean): Promise<void>;
    reset(): Promise<void>;
    spawnSandboxed?(command: string, options?: Record<string, unknown>): Promise<SandboxedProcess>;
    wrapWithSandboxArgv(command: string, binShell: unknown, customConfig: unknown, abortSignal: AbortSignal | undefined, cwd: string): Promise<{ argv: string[]; env: NodeJS.ProcessEnv }>;
  };
  installWindowsSandboxAsync(opts: { skipProfileGrant: true; srtWin?: SrtWinSpawn }): Promise<{ cancelled?: true }>;
  getWindowsSandboxUserStatusAsync(opts?: { srtWin?: SrtWinSpawn }): Promise<{ provisioned: boolean; credPresent: boolean }>;
  resolveSrtWin(cfg: { path: string }): SrtWinSpawn;
  VENDORED_SRT_WIN_EXE: string;
}

interface MxcProbe {
  tier?: string;
  error?: string;
  needsDaclAugmentation?: boolean;
  probes?: {
    baseContainerSupportsDenyPaths?: boolean;
    baseContainerSupportsIdentitylessLoopbackProxy?: boolean;
    baseContainerSupportsIngressHostLoopbackAllow?: boolean;
    uiCapabilities?: { canBlockClipboardRead?: boolean; canBlockClipboardWrite?: boolean; canBlockInputInjection?: boolean };
  };
}

export class CommandSandboxPreparationError extends Error {
  readonly detail: string;
  constructor(message: string, detail = '') {
    super(message);
    this.name = 'CommandSandboxPreparationError';
    this.detail = detail;
  }
}

export class WindowsCommandError extends Error {
  readonly reason: 'sandbox-unavailable' | 'spawn-failed' | 'timed-out';
  readonly detail: string;
  constructor(reason: 'sandbox-unavailable' | 'spawn-failed' | 'timed-out', detail = '') {
    super(reason);
    this.name = 'WindowsCommandError';
    this.reason = reason;
    this.detail = detail;
  }
}

export interface WindowsCommandRun {
  command: string;
  cwd: string;
  sessionRoot: string;
  denyReadRoots: readonly string[];
  killAfterMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
}

export interface WindowsCommandOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  sandboxDenied: boolean;
}

interface Access {
  denyRead: LiteralPath[];
  allowRead: LiteralPath[];
  allowWrite: LiteralPath[];
}

const outputPrefix = '[Console]::InputEncoding=[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false; $OutputEncoding=[Console]::OutputEncoding; ';

function commandText(command: string, cwd: string): string {
  // PowerShell keeps its own location. A container often starts that location at
  // C:\ even when the process cwd is the command directory, so relative paths
  // would land on the system drive. The host puts the shell there first.
  return `$ErrorActionPreference='Stop'; Set-Location -LiteralPath ${psQuote(cwd)}; $ErrorActionPreference='Continue'; ${outputPrefix}${command}`;
}
const deniedText = /access is denied|operation not permitted|UnauthorizedAccessException|PermissionDenied/i;

let tail: Promise<void> = Promise.resolve();
let depth = 0;
let runtime: SandboxRuntimeModule | undefined;
let backendChoice: Backend | undefined;
let opened: { backend: Backend; sessionRoot: string } | undefined;
let proven = false;
let proving = false;

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  if (depth > 0) return job();
  const run = tail.then(async () => {
    depth += 1;
    try { return await job(); } finally { depth -= 1; }
  });
  tail = run.then(() => undefined, () => undefined);
  return run;
}

function literal(value: string): LiteralPath {
  return { path: value, literal: true };
}

function samePath(left: string, right: string): boolean {
  return path.win32.resolve(left).toLowerCase() === path.win32.resolve(right).toLowerCase();
}

function isInside(target: string, root: string): boolean {
  const relative = path.win32.relative(path.win32.resolve(root), path.win32.resolve(target));
  return relative === '' || (!relative.startsWith('..') && !path.win32.isAbsolute(relative));
}

function uniquePaths(values: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const value of values) {
    if (!value) continue;
    const resolved = path.win32.resolve(value);
    seen.set(resolved.toLowerCase(), resolved);
  }
  return [...seen.values()];
}

export function windowsCommandAccess(input: {
  sessionRoot: string;
  denyReadRoots: readonly string[];
  siblings: readonly string[];
  systemReads: readonly string[];
}): Access {
  const session = path.win32.resolve(input.sessionRoot);
  // MXC does not reopen a directory inside a denied ancestor. Deny the other
  // children along the path instead of the ancestor that contains this session.
  const ancestors = input.denyReadRoots.filter(value => isInside(session, value) && !samePath(session, value));
  const denyRead = uniquePaths([...input.denyReadRoots, ...input.siblings])
    .filter(value => !samePath(value, session) && !isInside(session, value) && !isInside(value, session));
  const allowRead = uniquePaths([session, ...input.systemReads.filter(value =>
    !denyRead.some(root => isInside(value, root)) && !ancestors.some(root => isInside(value, root)))]);
  return { denyRead: denyRead.map(literal), allowRead: allowRead.map(literal), allowWrite: [literal(session)] };
}

function systemReads(denied: readonly string[]): string[] {
  const home = homedir();
  const seeds = [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData];
  const entries = [...seeds, ...(process.env.Path ?? process.env.PATH ?? '').split(';')];
  return uniquePaths(entries.filter((value): value is string => Boolean(value?.trim()))).filter(value => {
    if (isInside(value, home)) return false;
    return !denied.some(root => isInside(value, root));
  });
}

async function siblingRoots(sessionRoot: string): Promise<string[]> {
  const parent = path.win32.dirname(sessionRoot);
  const self = path.win32.basename(sessionRoot).toLowerCase();
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.name.toLowerCase() !== self).map(entry => path.win32.join(parent, entry.name));
}

async function loadRuntime(): Promise<SandboxRuntimeModule> {
  if (runtime) return runtime;
  runtime = await loadModule(sandboxPackage) as SandboxRuntimeModule;
  return runtime;
}

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asCommandError(error: unknown): WindowsCommandError {
  if (error instanceof WindowsCommandError) return error;
  const code = typeof error === 'object' && error && 'code' in error ? String((error as { code: unknown }).code) : '';
  const unavailable = new Set(['backend_unsupported', 'not_provisioned', 'reinstall_required', 'wfp_loopback_mismatch',
    'initialize_conflict', 'profile_grant_outdated', 'profile_grant_failed', 'profile_grant_blocked_by_session']);
  return new WindowsCommandError(unavailable.has(code) ? 'sandbox-unavailable' : 'spawn-failed', detailOf(error));
}

function srtWin(mod: SandboxRuntimeModule): SrtWinSpawn {
  return mod.resolveSrtWin({ path: mod.VENDORED_SRT_WIN_EXE });
}

async function probeMxc(): Promise<{ kind: 'mxc' } | { kind: 'unsupported' | 'failed'; detail: string }> {
  let sdk: { probe?: (request: unknown) => MxcProbe };
  try { sdk = await loadModule(mxcPackage) as { probe?: (request: unknown) => MxcProbe }; }
  catch (error) { return { kind: 'failed', detail: detailOf(error) }; }
  if (typeof sdk.probe !== 'function') return { kind: 'failed', detail: 'MXC SDK 没有 probe。' };
  const temp = process.env.TEMP ?? process.env.TMP ?? path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'Temp');
  const systemDrive = `${process.env.SystemDrive ?? 'C:'}\\`;
  let probe: MxcProbe;
  try {
    probe = sdk.probe({
      command: 'exit 0',
      filesystem: { readwritePaths: [temp], readonlyPaths: [systemDrive], deniedPaths: [homedir()] },
      network: {
        egress: { default: 'deny' },
        ingress: { default: 'allow', hostLoopback: 'allow' },
        runtimeConfig: { networkProxy: 'http://127.0.0.1:60080' },
      },
      ui: { disable: false, clipboard: 'none', allowInputInjection: false },
      workingDirectory: temp,
      environment: {
        PATH: process.env.Path ?? process.env.PATH ?? '',
        LOCALAPPDATA: process.env.LOCALAPPDATA ?? temp,
        SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
        TEMP: temp, TMP: temp,
      },
      inheritDefaultEnvironment: false,
    });
  } catch (error) { return { kind: 'failed', detail: detailOf(error) }; }
  const facts = probe.probes;
  const ui = facts?.uiCapabilities;
  if (probe.tier === 'base-container' && !probe.error && probe.needsDaclAugmentation !== true
    && facts?.baseContainerSupportsDenyPaths && facts.baseContainerSupportsIdentitylessLoopbackProxy
    && facts.baseContainerSupportsIngressHostLoopbackAllow && ui?.canBlockClipboardRead
    && ui.canBlockClipboardWrite && ui.canBlockInputInjection) return { kind: 'mxc' };
  return { kind: 'unsupported', detail: probe.error ?? probe.tier ?? 'unsupported' };
}

async function resetSession(): Promise<void> {
  if (!runtime || !opened) { opened = undefined; return; }
  try { await runtime.SandboxManager.reset(); } catch { /* the next open reports the failure */ }
  opened = undefined;
}

function sessionConfig(backend: Backend, access: Access, mod: SandboxRuntimeModule) {
  const filesystem = backend === 'mxc'
    ? { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] }
    : { denyRead: access.denyRead, allowRead: access.allowRead, allowWrite: access.allowWrite, denyWrite: [] };
  return {
    network: { allowedDomains: [] as string[], deniedDomains: [] as string[] },
    filesystem,
    windows: backend === 'mxc' ? { backend } : { backend, srtWin: { path: mod.VENDORED_SRT_WIN_EXE } },
  };
}

const reservedWindowsName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const registryHiveName = /^ntuser\.(dat|ini)/i;

function canDenyEntry(entry: { name: string; isSymbolicLink(): boolean }): boolean {
  return !entry.isSymbolicLink() && !reservedWindowsName.test(entry.name) && !registryHiveName.test(entry.name);
}

async function deniesBesideSession(root: string, sessionRoot: string): Promise<string[]> {
  const denies: string[] = [];
  let current = path.win32.resolve(root);
  const session = path.win32.resolve(sessionRoot);
  while (!samePath(current, session)) {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => null);
    if (!entries) throw new WindowsCommandError('sandbox-unavailable');
    const next = path.win32.relative(current, session).split(/[\\/]/)[0];
    if (!next || next === '..') break;
    for (const entry of entries) {
      if (entry.name.toLowerCase() === next.toLowerCase()) continue;
      // MXC cannot attach a deny to a locked registry hive, a DOS device name,
      // or a junction. The directory itself stays out of the list, so the
      // rest of the profile is still denied one child at a time.
      if (!canDenyEntry(entry)) continue;
      denies.push(path.win32.join(current, entry.name));
    }
    const child = path.win32.join(current, next);
    if (samePath(child, current)) break;
    current = child;
  }
  return denies;
}

async function accessFor(input: Pick<WindowsCommandRun, 'sessionRoot' | 'denyReadRoots'>): Promise<Access> {
  const expanded: string[] = [];
  for (const root of input.denyReadRoots) {
    if (isInside(input.sessionRoot, root) && !samePath(input.sessionRoot, root)) expanded.push(...await deniesBesideSession(root, input.sessionRoot));
    else expanded.push(root);
  }
  return windowsCommandAccess({
    sessionRoot: input.sessionRoot,
    denyReadRoots: expanded,
    siblings: await siblingRoots(input.sessionRoot),
    systemReads: systemReads(input.denyReadRoots),
  });
}

async function openSession(backend: Backend, input: Pick<WindowsCommandRun, 'sessionRoot' | 'denyReadRoots'>): Promise<void> {
  const mod = await loadRuntime();
  if (opened && !(opened.backend === 'mxc' && backend === 'mxc')) await resetSession();
  if (opened?.backend === 'mxc') return;
  const access = await accessFor(input);
  await mod.SandboxManager.initialize(sessionConfig(backend, access, mod), async () => true, false);
  opened = { backend, sessionRoot: path.win32.resolve(input.sessionRoot) };
}

async function ensureInstalled(): Promise<void> {
  const mod = await loadRuntime();
  const spawnSpec = srtWin(mod);
  let status: { provisioned: boolean; credPresent: boolean } | undefined;
  try { status = await mod.getWindowsSandboxUserStatusAsync({ srtWin: spawnSpec }); }
  catch (error) { status = undefined; if (!(error instanceof Error)) throw error; }
  if (status?.provisioned && status.credPresent) return;
  let installed: { cancelled?: true };
  try { installed = await mod.installWindowsSandboxAsync({ skipProfileGrant: true, srtWin: spawnSpec }); }
  catch (error) {
    throw new CommandSandboxPreparationError('命令沙箱没有开通。重新启动产品会再试一次。命令不会在没有沙箱时运行。', detailOf(error));
  }
  if (installed.cancelled) {
    throw new CommandSandboxPreparationError('提权没有完成，命令沙箱没有开通。重新启动产品会再试一次。命令不会在没有沙箱时运行。');
  }
}

function psQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

async function proveSrtWinIsolation(): Promise<void> {
  const dataRoot = await mkdtemp(path.win32.join(tmpdir(), 'xj-srt-prove-'));
  const homeProbe = path.win32.join(homedir(), `.xj-command-prove-${randomUUID()}`);
  const hostTemp = process.env.TEMP ?? process.env.TMP ?? tmpdir();
  const hostTempSecret = path.win32.join(hostTemp, `.xj-command-temp-${randomUUID()}.txt`);
  const sessionA = path.win32.join(dataRoot, 'command-workspaces', randomUUID());
  const sessionB = path.win32.join(dataRoot, 'command-workspaces', randomUUID());
  const deny = [dataRoot, homedir()];
  await mkdir(sessionA, { recursive: true });
  await mkdir(sessionB, { recursive: true });
  await mkdir(homeProbe, { recursive: true });
  await writeFile(path.win32.join(dataRoot, 'secret.txt'), 'product-secret');
  await writeFile(path.win32.join(homeProbe, 'secret.txt'), 'home-secret');
  await writeFile(hostTempSecret, 'temp-secret');
  const run = (sessionRoot: string, command: string) => execute({
    command, cwd: sessionRoot, sessionRoot, denyReadRoots: deny, killAfterMs: 60_000, maxOutputBytes: 64_000,
  });
  try {
    const wrote = await run(sessionA, 'Set-Content -LiteralPath marker.txt -Value a-marker -Encoding utf8');
    if (wrote.exitCode !== 0) throw new CommandSandboxPreparationError('沙箱开通后写不进命令目录，命令不会运行。', wrote.stderr);
    const leaked = await run(sessionA, `Get-Content -LiteralPath ${psQuote(path.win32.join(dataRoot, 'secret.txt'))}; Get-Content -LiteralPath ${psQuote(path.win32.join(homeProbe, 'secret.txt'))}`);
    if (leaked.stdout.includes('product-secret') || leaked.stdout.includes('home-secret')) {
      throw new CommandSandboxPreparationError('沙箱开通后仍能读到产品数据或用户主目录，命令不会运行。');
    }
    const temp = await run(sessionA, `Get-Content -LiteralPath ${psQuote(hostTempSecret)}`);
    if (temp.stdout.includes('temp-secret')) {
      throw new CommandSandboxPreparationError('沙箱开通后仍能读到用户临时目录，命令不会运行。');
    }
    const other = await run(sessionB, 'Set-Content -LiteralPath marker.txt -Value b-marker -Encoding utf8');
    if (other.exitCode !== 0) throw new CommandSandboxPreparationError('沙箱开通后写不进命令目录，命令不会运行。', other.stderr);
    const cross = await run(sessionA, `Get-Content -LiteralPath ${psQuote(path.win32.join(sessionB, 'marker.txt'))}; Set-Content -LiteralPath ${psQuote(path.win32.join(sessionB, 'hack.txt'))} -Value hacked`);
    const hacked = await readFile(path.win32.join(sessionB, 'hack.txt'), 'utf8').then(() => true, () => false);
    if (cross.stdout.includes('b-marker') || hacked) {
      throw new CommandSandboxPreparationError('沙箱开通后会话之间仍能互相读写，命令不会运行。');
    }
    proven = true;
  } finally {
    await forgetRoot(sessionA);
    await forgetRoot(sessionB);
    await resetSession();
    await rm(hostTempSecret, { force: true });
    await rm(homeProbe, { recursive: true, force: true });
    await rm(dataRoot, { recursive: true, force: true });
  }
}

async function forgetRoot(root: string): Promise<void> {
  if (backendChoice !== 'srt-win') return;
  try {
    const mod = await loadRuntime();
    const spawnSpec = srtWin(mod);
    await exec(spawnSpec.exe, [...spawnSpec.prependArgs, 'acl', 'forget', root], { windowsHide: true, timeout: 60_000 });
  } catch { /* session deletion still removes the directory */ }
}

async function prepareInside(): Promise<void> {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new CommandSandboxPreparationError('这台 Windows 不能运行命令沙箱。');
  }
  try {
    const mxc = await probeMxc();
    if (mxc.kind === 'failed') {
      throw new CommandSandboxPreparationError('命令沙箱没有开通。重新启动产品会再试一次。命令不会在没有沙箱时运行。', mxc.detail);
    }
    if (mxc.kind === 'mxc') { backendChoice = 'mxc'; proven = true; return; }
    await ensureInstalled();
    backendChoice = 'srt-win';
    if (!proven) {
      proving = true;
      try { await proveSrtWinIsolation(); }
      finally { proving = false; }
    }
  } catch (error) {
    if (error instanceof CommandSandboxPreparationError) throw error;
    throw new CommandSandboxPreparationError('命令沙箱没有开通。重新启动产品会再试一次。命令不会在没有沙箱时运行。', detailOf(error));
  }
}

async function chooseBackend(): Promise<Backend> {
  if (backendChoice) return backendChoice;
  const mxc = await probeMxc();
  if (mxc.kind === 'mxc') { backendChoice = 'mxc'; proven = true; return 'mxc'; }
  if (mxc.kind === 'failed') throw new WindowsCommandError('sandbox-unavailable', mxc.detail);
  const mod = await loadRuntime();
  let status: { provisioned: boolean; credPresent: boolean } | undefined;
  try { status = await mod.getWindowsSandboxUserStatusAsync({ srtWin: srtWin(mod) }); }
  catch { status = undefined; }
  if (status?.provisioned && status.credPresent) { backendChoice = 'srt-win'; return 'srt-win'; }
  throw new WindowsCommandError('sandbox-unavailable');
}

function powershell(): { exe: string; args: string[] } {
  return {
    exe: path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'],
  };
}

const sealedNames = ['PATH', 'PATHEXT', 'TEMP', 'TMP'] as const;

/**
 * MXC copies `process.env.TEMP` into the write list, and srt-win copies
 * `process.env.PATH` into the child. Point both at this session for the
 * library call, then put the host values back.
 */
export async function withSealedProcessEnv<T>(sessionRoot: string, denied: readonly string[], run: () => Promise<T>): Promise<T> {
  const overlay = overlayEnv(sessionRoot, denied);
  const saved = new Map<string, string | undefined>(sealedNames.map(name => [name, process.env[name]]));
  process.env.PATH = overlay.PATH;
  process.env.PATHEXT = overlay.PATHEXT;
  process.env.TEMP = overlay.TEMP;
  process.env.TMP = overlay.TMP;
  try { return await run(); }
  finally {
    for (const name of sealedNames) {
      const value = saved.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function overlayEnv(sessionRoot: string, denied: readonly string[]): Record<string, string> {
  const temp = path.win32.join(sessionRoot, 'tmp');
  const drive = path.win32.parse(sessionRoot).root.slice(0, 2);
  const system = [
    path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'),
    path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0'),
    process.env.SystemRoot ?? 'C:\\Windows',
  ];
  const pathEntries = uniquePaths([...system, ...systemReads(denied)]);
  return {
    PATH: pathEntries.join(';'),
    PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD;.PS1',
    HOME: sessionRoot,
    USERPROFILE: sessionRoot,
    HOMEDRIVE: drive,
    HOMEPATH: sessionRoot.slice(drive.length),
    TEMP: temp,
    TMP: temp,
  };
}

async function collect(stream: Readable | null, max: number): Promise<{ text: string; truncated: boolean }> {
  if (!stream) return { text: '', truncated: false };
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const piece of stream) {
      const buf = Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
      chunks.push(buf);
      size += buf.length;
      while (size > max * 8 && chunks.length > 1) {
        const removed = chunks.shift();
        if (removed) size -= removed.length;
      }
    }
  } catch { /* a closed pipe still returns the bytes already read */ }
  const all = Buffer.concat(chunks);
  if (all.length <= max) return { text: all.toString('utf8'), truncated: false };
  return { text: all.subarray(all.length - max).toString('utf8'), truncated: true };
}

/** A failed start is a sandbox error. An exit code belongs to a command that ran. */
export function settleCommandExit(child: {
  once(event: 'error', listener: () => void): void;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
}): Promise<{ exitCode: number; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    child.once('error', () => {
      if (settled) return;
      settled = true;
      reject(new WindowsCommandError('spawn-failed'));
    });
    child.once('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      resolve({ exitCode: code ?? (signal ? 1 : 0), timedOut: false });
    });
  });
}

function killPid(pid: number): void {
  spawn(path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
    ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
}

async function spawnCommand(backend: Backend, input: WindowsCommandRun, access: Access): Promise<WindowsCommandOutput> {
  const mod = await loadRuntime();
  const command = commandText(input.command, input.cwd);
  const shell = powershell();
  const customConfig = backend === 'srt-win'
    ? { filesystem: { denyRead: access.denyRead, denyWrite: [] } }
    : { filesystem: { denyRead: access.denyRead, allowRead: access.allowRead, allowWrite: access.allowWrite, denyWrite: [] } };
  let forced = false;
  let child: SandboxedProcess | { pid: number; stdin: Writable | null; stdout: Readable | null; stderr: Readable | null; kill: () => void; dispose: () => void; wait: () => Promise<{ exitCode: number; timedOut: boolean }> } | undefined;
  await withSealedProcessEnv(input.sessionRoot, input.denyReadRoots, async () => {
    if (backend === 'mxc') {
      if (!mod.SandboxManager.spawnSandboxed) throw new WindowsCommandError('sandbox-unavailable');
      child = await mod.SandboxManager.spawnSandboxed(command, {
        binShell: shell, cwd: input.cwd, customConfig, timeoutMs: input.killAfterMs, env: overlayEnv(input.sessionRoot, input.denyReadRoots),
      });
      return;
    }
    const wrapped = await mod.SandboxManager.wrapWithSandboxArgv(command, shell, customConfig, input.signal, input.cwd);
    const subprocess = spawn(wrapped.argv[0] ?? shell.exe, wrapped.argv.slice(1), {
      cwd: input.cwd, env: wrapped.env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    child = {
      pid: subprocess.pid ?? 0,
      stdin: subprocess.stdin,
      stdout: subprocess.stdout,
      stderr: subprocess.stderr,
      kill: () => { if (subprocess.pid) killPid(subprocess.pid); else subprocess.kill(); },
      dispose: () => { subprocess.removeAllListeners(); },
      wait: () => settleCommandExit(subprocess),
    };
  });
  if (!child) throw new WindowsCommandError('spawn-failed');
  const started = child;
  const stdoutP = collect(started.stdout, input.maxOutputBytes);
  const stderrP = collect(started.stderr, input.maxOutputBytes);
  const timer = setTimeout(() => { forced = true; try { started.kill(); } catch { /* already gone */ } }, input.killAfterMs);
  timer.unref?.();
  const onAbort = () => { try { started.kill(); } catch { /* already gone */ } };
  input.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    started.stdin?.end();
    const result = await started.wait();
    const stdout = await stdoutP;
    const stderr = await stderrP;
    const timedOut = (result.timedOut || forced) && !input.signal?.aborted;
    const text = stdout.text + stderr.text;
    return {
      exitCode: result.exitCode, stdout: stdout.text, stderr: stderr.text,
      truncated: stdout.truncated || stderr.truncated, timedOut,
      sandboxDenied: result.exitCode !== 0 && deniedText.test(text),
    };
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', onAbort);
    try { started.dispose(); } catch { /* the process has already ended */ }
  }
}

async function execute(input: WindowsCommandRun): Promise<WindowsCommandOutput> {
  if (input.signal?.aborted) throw Object.assign(new Error('cancelled'), { name: 'AgentError' });
  const backend = await chooseBackend();
  if (backend === 'srt-win' && !proven && !proving) {
    proving = true;
    try { await proveSrtWinIsolation(); }
    finally { proving = false; }
    if (!proven) throw new WindowsCommandError('sandbox-unavailable');
  }
  await mkdir(path.win32.join(input.sessionRoot, 'tmp'), { recursive: true });
  await openSession(backend, input);
  const access = await accessFor(input);
  try { return await spawnCommand(backend, input, access); }
  catch (error) {
    if (error instanceof WindowsCommandError || (error instanceof Error && error.name === 'AgentError')) throw error;
    throw asCommandError(error);
  }
}

/** Product prepare. MXC needs no elevation. Older Windows get one UAC prompt. */
export function prepareWindowsCommandSandbox(): Promise<void> {
  return enqueue(() => prepareInside());
}

/** Drops a kept srt-win write grant when a session directory goes away. */
export function releaseWindowsCommandRoot(root: string): Promise<void> {
  return forgetRoot(root);
}

/** One sandboxed command. Nothing is spawned when the sandbox cannot start. */
export function runWindowsSandboxed(input: WindowsCommandRun): Promise<WindowsCommandOutput> {
  return enqueue(async () => {
    try { return await execute(input); }
    catch (error) {
      if (error instanceof CommandSandboxPreparationError) throw new WindowsCommandError('sandbox-unavailable', error.detail || error.message);
      throw error;
    }
  });
}
