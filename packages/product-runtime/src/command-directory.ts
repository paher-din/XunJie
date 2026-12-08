import { chmod, lstat, mkdir, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { StorageError } from '@xunjie/storage';
import { z } from 'zod';

const sessionIdSchema = z.uuid();
const skillIdPattern = /^[A-Za-z0-9_-]{1,80}$/;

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
  const dir = path.join(parent, session);
  const existing = await lstat(dir).catch(missing);
  if (existing?.isSymbolicLink()) throw new StorageError('forbidden');
  if (existing && !existing.isDirectory()) throw new StorageError('invalid');
  if (!existing) await mkdir(dir, { mode: 0o700 });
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
  if (!file.path || file.path.includes('\0') || path.isAbsolute(file.path) || /^[A-Za-z]:[\\/]/.test(file.path))
    throw new StorageError('invalid');
  const skillRoot = path.join(sessionRoot, 'skills', file.skillId);
  const dest = path.resolve(skillRoot, file.path);
  const relative = path.relative(skillRoot, dest);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new StorageError('invalid');
  return dest;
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
