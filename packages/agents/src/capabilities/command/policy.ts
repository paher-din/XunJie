import path from 'node:path';

/** Tail kept for the model. The runner enforces this cap. */
export const commandOutputBytes = 64_000;
/** One command dies here. The model cannot raise it. */
export const commandKillMs = 600_000;

export const commandSandboxDenial =
  '沙箱拒绝了命令目录外的访问。这是策略。改用只写在命令目录里的做法，不要重试同一条越界命令。';

export type CommandRefusalCode =
  | 'outside-root'
  | 'empty-command'
  | 'sandbox-unavailable'
  | 'skill-unavailable'
  | 'timed-out'
  | 'spawn-failed'
  | 'escaped-cwd';

/** A boundary refusal. Callers branch on `code`, not on the message. */
export class CommandRefusal extends Error {
  readonly code: CommandRefusalCode;
  constructor(code: CommandRefusalCode) {
    super(code);
    this.name = 'CommandRefusal';
    this.code = code;
  }
}

/** Host-owned. The model never supplies this object. */
export interface CommandPolicy {
  sessionRoot: string;
  readOnlyRoots: readonly string[];
  systemReadRoots: readonly string[];
  denyReadRoots: readonly string[];
  network: 'outbound';
  shell: { argv: readonly string[] };
  maxOutputBytes: number;
  killAfterMs: number;
}

export interface CommandRequest {
  command: string;
  /** Absolute directory inside `policy.sessionRoot`. */
  cwd: string;
  policy: CommandPolicy;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  /** Absolute cwd the process actually used. */
  cwd: string;
  sandboxDenied: boolean;
}

export function createCommandPolicy(input: {
  sessionRoot: string;
  readOnlyRoots?: readonly string[];
  systemReadRoots?: readonly string[];
  denyReadRoots?: readonly string[];
  platform?: NodeJS.Platform;
}): CommandPolicy {
  return {
    sessionRoot: resolveCommandWorkdir(input.sessionRoot),
    readOnlyRoots: input.readOnlyRoots ?? [],
    systemReadRoots: input.systemReadRoots ?? [],
    denyReadRoots: input.denyReadRoots ?? [],
    network: 'outbound',
    shell: commandShell(input.platform),
    maxOutputBytes: commandOutputBytes,
    killAfterMs: commandKillMs,
  };
}

export function commandShell(platform: NodeJS.Platform = process.platform): { argv: readonly string[] } {
  if (platform === 'win32') return { argv: ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'] };
  return { argv: ['/bin/zsh', '-c'] };
}

/** Rejects absolute paths and any relative path that leaves `sessionRoot`. Does not touch the filesystem. */
export function resolveCommandWorkdir(sessionRoot: string, workdir?: string): string {
  if (!sessionRoot || path.isAbsolute(sessionRoot) === false && !/^[a-zA-Z]:[\\/]/.test(sessionRoot))
    throw new CommandRefusal('outside-root');
  const root = path.resolve(sessionRoot);
  if (workdir === undefined || workdir === '' || workdir === '.') return root;
  if (workdir.includes('\0') || path.isAbsolute(workdir) || /^[a-zA-Z]:[\\/]/.test(workdir) || workdir.startsWith('\\\\'))
    throw new CommandRefusal('outside-root');
  const joined = path.resolve(root, workdir);
  const relative = path.relative(root, joined);
  if (relative === '') return root;
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new CommandRefusal('outside-root');
  return joined;
}

export function commandRelativeCwd(sessionRoot: string, cwd: string): string {
  const root = path.resolve(sessionRoot);
  const relative = path.relative(root, path.resolve(cwd));
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new CommandRefusal('escaped-cwd');
  if (relative === '') return '.';
  return relative.split(path.sep).join('/');
}
