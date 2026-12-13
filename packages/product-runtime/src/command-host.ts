import { accessSync, constants } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import { arch as osArch, homedir, platform as osPlatform } from 'node:os';
import path from 'node:path';
import { AgentError, type AgentTool, type ToolContext } from '@xunjie/agent-runtime';
import type { TeachingSkillReference } from '@xunjie/contracts/agent-skills';
import { CommandRefusal, createCommandPolicy, createCommandTool, resolveCommandWorkdir, type CommandRequest, type CommandResult, type CommandToolOptions } from '@xunjie/agents/capabilities/command';
import { StorageError } from '@xunjie/storage';
import { commandDirectoryPath, ensureCommandDirectory, withCommandSkillFiles, type CommandSkillFile } from './command-directory.js';
import { commandSeatbeltLauncher, planCommandSeatbelt, runSeatbeltCommand } from './command-seatbelt.js';
import { prepareWindowsCommandSandbox, releaseWindowsCommandRoot, runWindowsSandboxed, WindowsCommandError } from './command-windows.js';

export type CommandHostKind = 'seatbelt' | 'windows' | 'unsupported';

/**
 * Apple Silicon uses Seatbelt. Windows x64 uses MXC, or one elevated sandbox account when MXC is absent.
 * Defaults read the real OS. The packaging CLI test replaces `process.platform` and must not start this sandbox.
 */
export function commandHostKind(platform: NodeJS.Platform = osPlatform(), arch: string = osArch()): CommandHostKind {
  if (platform === 'darwin' && arch === 'arm64') {
    try { accessSync(commandSeatbeltLauncher, constants.X_OK); return 'seatbelt'; } catch { return 'unsupported'; }
  }
  if (platform === 'win32' && arch === 'x64') return 'windows';
  return 'unsupported';
}

export function commandHostSupportsTool(platform?: NodeJS.Platform, arch?: string): boolean {
  const kind = platform === undefined ? commandHostKind() : commandHostKind(platform, arch ?? process.arch);
  return kind === 'seatbelt' || kind === 'windows';
}

function commandEnv(sessionRoot: string): NodeJS.ProcessEnv {
  const temp = path.join(sessionRoot, 'tmp');
  return {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin',
    HOME: sessionRoot, TMPDIR: temp, TEMP: temp, TMP: temp, LANG: 'C.UTF-8',
  };
}

async function runSeatbelt(request: CommandRequest, signal: AbortSignal): Promise<CommandResult> {
  const plan = planCommandSeatbelt(request.policy);
  if (!plan) throw new CommandRefusal('sandbox-unavailable');
  await mkdir(path.join(request.policy.sessionRoot, 'tmp'), { recursive: true, mode: 0o700 });
  const result = await runSeatbeltCommand(plan, {
    command: request.command, cwd: request.cwd, env: commandEnv(request.policy.sessionRoot),
    killAfterMs: request.policy.killAfterMs, maxOutputBytes: request.policy.maxOutputBytes, signal,
  });
  if (signal.aborted) throw new AgentError('cancelled');
  if (result.timedOut) throw new CommandRefusal('timed-out');
  const sandboxDenied = result.exitCode !== 0 && /operation not permitted/i.test(result.stderr + result.stdout);
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr,
    truncated: result.truncated, cwd: request.cwd, sandboxDenied };
}

async function runWindows(request: CommandRequest, signal: AbortSignal): Promise<CommandResult> {
  try {
    const result = await runWindowsSandboxed({
      command: request.command, cwd: request.cwd, sessionRoot: request.policy.sessionRoot,
      denyReadRoots: request.policy.denyReadRoots, killAfterMs: request.policy.killAfterMs,
      maxOutputBytes: request.policy.maxOutputBytes, signal,
    });
    if (signal.aborted) throw new AgentError('cancelled');
    if (result.timedOut) throw new CommandRefusal('timed-out');
    return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr,
      truncated: result.truncated, cwd: request.cwd, sandboxDenied: result.sandboxDenied };
  } catch (error) {
    if (error instanceof AgentError || error instanceof CommandRefusal) throw error;
    if (error instanceof WindowsCommandError) throw new CommandRefusal(error.reason);
    if (error instanceof Error && error.name === 'AgentError') throw new AgentError('cancelled');
    throw new CommandRefusal('spawn-failed');
  }
}

/** One tool for every scene on this host. `null` where the platform has no command sandbox. */
export function hostCommandTool(dataRoot: string,
  skillFiles?: (ctx: ToolContext, skill: TeachingSkillReference) => Promise<readonly CommandSkillFile[]>,
  component?: CommandToolOptions['component'],
): AgentTool | null {
  const kind = commandHostKind();
  if (kind === 'unsupported') return null;
  const run = kind === 'windows' ? runWindows : runSeatbelt;
  return createCommandTool({
    ...(component ? { component } : {}),
    async policyFor(ctx) {
      const sessionRoot = await ensureCommandDirectory(dataRoot, ctx.sessionId);
      return createCommandPolicy({
        sessionRoot,
        denyReadRoots: [dataRoot, homedir()],
        platform: kind === 'windows' ? 'win32' : 'darwin',
      });
    },
    runner: { run },
    ...(skillFiles ? { async runWithSkill(request, skill, ctx) {
      const { sessionRoot } = request.policy;
      const cwd = resolveCommandWorkdir(sessionRoot, path.relative(sessionRoot, await realpath(request.cwd)));
      try {
        const files = await skillFiles(ctx, skill);
        await ctx.assertActive();
        if (ctx.signal.aborted) throw new AgentError('cancelled');
        return await withCommandSkillFiles(sessionRoot, skill.skillId, files, async skillRoot => {
          await ctx.assertActive();
          if (ctx.signal.aborted) throw new AgentError('cancelled');
          const relative = path.relative(cwd, skillRoot);
          const binding = kind === 'windows'
            ? `$env:XUNJIE_SKILL_DIR = Join-Path -Path (Get-Location).ProviderPath -ChildPath '${relative}';\n`
            : `export XUNJIE_SKILL_DIR="$PWD/${relative}"\n`;
          return run({ ...request, cwd, command: binding + request.command }, ctx.signal);
        });
      } catch (error) {
        if (error instanceof AgentError || error instanceof CommandRefusal) throw error;
        if (error instanceof StorageError || (error as { unavailable?: unknown } | null)?.unavailable)
          throw new CommandRefusal('skill-unavailable');
        throw error;
      }
    } } : {}),
  });
}

/** Blocks a command-capable process until Windows has a sandbox. No-op on Seatbelt. */
export async function prepareCommandSandbox(): Promise<void> {
  if (commandHostKind() !== 'windows') return;
  await prepareWindowsCommandSandbox();
}

/** Best-effort removal of a kept Windows write grant. The directory removal still happens. */
export async function releaseCommandSandbox(dataRoot: string, sessionId: string): Promise<void> {
  if (commandHostKind() !== 'windows') return;
  await releaseWindowsCommandRoot(commandDirectoryPath(dataRoot, sessionId));
}
