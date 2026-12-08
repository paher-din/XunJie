import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import type { CommandPolicy } from '@xunjie/agents/capabilities/command';

/** Separate from the fixed-node simulator profile. */
export const commandSeatbeltVersion = 'xunjie-command-v1';
export const commandSeatbeltLauncher = '/usr/bin/sandbox-exec';

const protectedReads = ['/Users', '/Volumes', '/private/tmp', '/private/var', '/tmp', '/var'];
const systemReads = ['/usr', '/bin', '/sbin', '/opt', '/System', '/Library', '/dev', '/private/etc', '/etc', '/private/var/db/timezone'];

export interface CommandSeatbeltPlan {
  launcher: string;
  profileVersion: string;
  profileText: string;
  profileDigest: string;
}

const literal = (value: string) => '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
const subpaths = (values: readonly string[]) => values.map(value => `(subpath ${literal(value)})`).join(' ');
const existing = (value: string) => {
  try { return realpathSync.native(value); } catch { return value; }
};

/** `null` on any platform that cannot apply this profile. Callers must not run the command. */
export function planCommandSeatbelt(policy: Pick<CommandPolicy, 'sessionRoot' | 'readOnlyRoots' | 'denyReadRoots'>,
  platform: NodeJS.Platform = process.platform): CommandSeatbeltPlan | null {
  if (platform !== 'darwin') return null;
  try { accessSync(commandSeatbeltLauncher, constants.X_OK); } catch { return null; }
  const session = existing(policy.sessionRoot);
  const readDenied = [...new Set([...protectedReads, homedir(), ...policy.denyReadRoots].map(existing))];
  const readAllowed = [...new Set([session, ...systemReads, ...policy.readOnlyRoots.map(existing)])];
  const writeDenied = [...new Set(policy.readOnlyRoots.map(existing))];
  // Last matching rule wins. Broad read comes first, then the closed roots, then this session.
  const profileText = [
    '(version 1)',
    '(deny default)',
    '(allow process-exec)',
    '(allow process-fork)',
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow mach-lookup)',
    `(allow file-map-executable ${subpaths(['/usr', '/bin', '/sbin', '/opt', '/System', '/Library', session])})`,
    '(allow file-read*)',
    `(deny file-read* ${subpaths(readDenied)})`,
    `(allow file-read* ${subpaths(readAllowed)})`,
    `(allow file-write* (subpath ${literal(session)}) (literal "/dev/null"))`,
    writeDenied.length ? `(deny file-write* ${subpaths(writeDenied)})` : '',
    '(allow file-ioctl (literal "/dev/null"))',
    '(allow system-socket (socket-domain AF_INET))',
    '(allow system-socket (socket-domain AF_INET6))',
    '(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))',
    '(allow network-outbound)',
    '(allow mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.networkd") (global-name "com.apple.trustd.agent") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.SystemConfiguration.DNSConfiguration") (global-name "com.apple.ocspd"))',
  ].filter(Boolean).join('\n') + '\n';
  return {
    launcher: commandSeatbeltLauncher,
    profileVersion: commandSeatbeltVersion,
    profileText,
    profileDigest: createHash('sha256').update(profileText).digest('hex'),
  };
}

export interface SeatbeltRun {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs one command under an already built profile. The profile is not chosen by the command text. */
function finish(chunks: Buffer[], max: number): { text: string; truncated: boolean } {
  const buf = Buffer.concat(chunks);
  if (buf.length <= max) return { text: buf.toString('utf8'), truncated: false };
  return { text: buf.subarray(buf.length - max).toString('utf8'), truncated: true };
}

export function runSeatbeltCommand(plan: CommandSeatbeltPlan, input: {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  killAfterMs: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}): Promise<SeatbeltRun & { truncated: boolean }> {
  const max = input.maxOutputBytes ?? 64_000;
  return new Promise((resolve, reject) => {
    const child = spawn(plan.launcher, ['-p', plan.profileText, '--', '/bin/zsh', '-c', input.command], {
      cwd: input.cwd, env: input.env, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const kill = () => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };
    child.stdout?.on('data', chunk => stdout.push(chunk));
    child.stderr?.on('data', chunk => stderr.push(chunk));
    child.once('error', reject);
    const timer = setTimeout(kill, input.killAfterMs);
    timer.unref?.();
    const onAbort = () => kill();
    input.signal?.addEventListener('abort', onAbort, { once: true });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
      const out = finish(stdout, max);
      const err = finish(stderr, max);
      resolve({ exitCode: code ?? (signal ? 128 : 1), stdout: out.text, stderr: err.text,
        truncated: out.truncated || err.truncated, timedOut: signal === 'SIGKILL' && !input.signal?.aborted });
    });
  });
}
