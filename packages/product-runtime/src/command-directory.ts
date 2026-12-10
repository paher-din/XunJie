import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { teachingSkillPathSchema } from '@xunjie/contracts/agent-skills';
import { StorageError } from '@xunjie/storage';
import { z } from 'zod';

const sessionIdSchema = z.uuid();
const skillIdPattern = /^[A-Za-z0-9_-]{1,80}$/;
const skillStagingDirectory = '.skill-staging';

export interface CommandSkillFile {
  skillId: string;
  path: string;
  bytes: Uint8Array;
}

function missing(error: unknown): null {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
  throw error;
}

function parseSessionId(sessionId: string): string {
  const parsed = sessionIdSchema.safeParse(sessionId);
  if (!parsed.success) throw new StorageError('invalid');
  return parsed.data;
}

async function realDataRoot(dataRoot: string): Promise<string> {
  if (!dataRoot || !path.isAbsolute(dataRoot)) throw new StorageError('invalid');
  return realpath(dataRoot);
}

async function rejectSymlink(target: string): Promise<void> {
  const stat = await lstat(target).catch(missing);
  if (stat?.isSymbolicLink()) throw new StorageError('forbidden');
}

/** `{dataRoot}/command-workspaces/<sessionId>`. The id is a uuid, so it cannot climb out. */
export function commandDirectoryPath(dataRoot: string, sessionId: string): string {
  if (!dataRoot || !path.isAbsolute(dataRoot)) throw new StorageError('invalid');
  return path.join(path.resolve(dataRoot), 'command-workspaces', parseSessionId(sessionId));
}

export async function ensureCommandDirectory(dataRoot: string, sessionId: string): Promise<string> {
  const root = await realDataRoot(dataRoot);
  const session = parseSessionId(sessionId);
  const parent = path.join(root, 'command-workspaces');
  await rejectSymlink(parent);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await rejectSymlink(parent);
  const staging = path.join(parent, skillStagingDirectory);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  await rejectSymlink(staging);
  const dir = path.join(parent, session);
  const existing = await lstat(dir).catch(missing);
  if (existing?.isSymbolicLink()) throw new StorageError('forbidden');
  if (existing && !existing.isDirectory()) throw new StorageError('invalid');
  if (!existing) await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    await chmod(parent, 0o700);
    await chmod(dir, 0o700);
  }
  const real = await realpath(dir);
  const relative = path.relative(parent, real);
  if (relative !== session) throw new StorageError('forbidden');
  return dir;
}

function skillFilePath(sessionRoot: string, file: CommandSkillFile): string {
  if (!skillIdPattern.test(file.skillId)) throw new StorageError('invalid');
  if (!teachingSkillPathSchema.safeParse(file.path).success || process.platform === 'win32' &&
    (/[<>"|?*]/.test(file.path) || /(?:^|\/)(?:(?:com|lpt)[¹²³]|conin\$|conout\$)(?:[./]|$)/i.test(file.path)))
    throw new StorageError('invalid');
  return path.join(sessionRoot, 'skills', file.skillId, file.path);
}

async function rejectSymlinkBetween(root: string, dest: string): Promise<void> {
  const relative = path.relative(root, dest);
  const parts = relative.split(path.sep);
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    const stat = await lstat(current).catch(missing);
    if (stat?.isSymbolicLink()) throw new StorageError('forbidden');
  }
}

/** Writes already-authorized skill bytes under `skills/<skillId>/`. A symlink is never followed. */
export async function materializeCommandSkills(sessionRoot: string, files: readonly CommandSkillFile[]): Promise<void> {
  if (files.length === 0) return;
  const stat = await lstat(sessionRoot).catch(missing);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new StorageError('invalid');
  const root = await realpath(sessionRoot);
  for (const file of files) {
    const dest = skillFilePath(root, file);
    await rejectSymlinkBetween(root, dest);
    await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    const current = await lstat(dest).catch(missing);
    if (current?.isSymbolicLink() || current?.isFile()) await unlink(dest);
    else if (current) throw new StorageError('invalid');
    await writeFile(dest, file.bytes, { flag: 'wx', mode: 0o644 });
    if (process.platform !== 'win32') await chmod(dest, 0o444);
  }
}

export async function withCommandSkillFiles<T>(sessionRoot: string, skillId: string, files: readonly CommandSkillFile[],
  run: (skillRoot: string) => Promise<T>): Promise<T> {
  if (!files.some(file => file.path === 'SKILL.md') || files.some(file => file.skillId !== skillId))
    throw new StorageError('invalid');
  const staging = await mkdtemp(path.join(path.dirname(sessionRoot), skillStagingDirectory, '.skill-input-'));
  const stagedSkill = path.join(staging, 'skills', skillId);
  const published = path.join(sessionRoot, path.basename(staging));
  let ready = false;
  try {
    await materializeCommandSkills(staging, files);
    await rename(stagedSkill, published);
    ready = true;
    return await run(published);
  } finally {
    try {
      if (ready) await rename(published, stagedSkill).catch(missing);
    } finally {
      await rm(staging, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

/** Called at startup while the daemon owns its environment lock. */
export async function reapCommandSkillInputs(dataRoot: string): Promise<void> {
  const workspace = path.join(await realDataRoot(dataRoot), 'command-workspaces');
  const stat = await lstat(workspace).catch(missing);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
  for (const entry of await readdir(workspace, { withFileTypes: true })) {
    if (!entry.isDirectory() || !(entry.name === skillStagingDirectory || sessionIdSchema.safeParse(entry.name).success)) continue;
    const directory = path.join(workspace, entry.name);
    for (const item of await readdir(directory)) {
      if (/^\.skill-input-[a-zA-Z0-9]{6}$/.test(item))
        await rm(path.join(directory, item), { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

export async function removeCommandDirectory(dataRoot: string, sessionId: string): Promise<void> {
  let root: string;
  try { root = await realDataRoot(dataRoot); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const dir = path.join(root, 'command-workspaces', parseSessionId(sessionId));
  const stat = await lstat(dir).catch(missing);
  if (!stat) return;
  if (stat.isSymbolicLink()) {
    await unlink(dir);
    return;
  }
  if (!stat.isDirectory()) throw new StorageError('invalid');
  const real = await realpath(dir);
  if (path.relative(path.join(root, 'command-workspaces'), real) !== parseSessionId(sessionId))
    throw new StorageError('forbidden');
  await rm(real, { recursive: true });
}
