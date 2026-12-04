import { execFile } from 'node:child_process';
import { lstat, mkdir, readdir, realpath, rmdir, stat, statfs } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { promisify } from 'node:util';
import { StorageError } from '@xunjie/storage';
import { z } from 'zod';

const exec = promisify(execFile);
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const psArgs = ['-NoProfile', '-NonInteractive', '-Command'];

async function localDrives(): Promise<string[]> {
  const query = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); '
    + 'ConvertTo-Json -Compress -InputObject @([IO.DriveInfo]::GetDrives() | Where-Object { '
    + '$_.DriveType -in @("Fixed","Removable") -and $_.IsReady } | ForEach-Object { $_.Name })';
  const { stdout } = await exec(powershell, [...psArgs, query], { windowsHide: true, timeout: 8000 });
  return z.array(z.string().regex(/^[a-z]:\\$/i)).parse(JSON.parse(stdout)).map(drive => drive.toUpperCase()).sort();
}

function absoluteFolder(input: string) {
  const text = input.trim().replaceAll('/', '\\');
  if (!/^[a-z]:(?:\\|$)/i.test(text)) throw new StorageError('invalid');
  const parts = text.slice(2).split('\\').filter(Boolean);
  if (parts.some(part => /[<>:"|?*\u0000-\u001f]|[. ]$/u.test(part)
    || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) throw new StorageError('invalid');
  return win32.join(text.slice(0, 2).toUpperCase() + '\\', ...parts);
}

/** A typed new folder is measured on its nearest existing parent and created only when the install starts. */
async function existingAncestor(path: string): Promise<string> {
  let current = path;
  while (true) {
    try {
      if (!(await stat(current)).isDirectory()) throw new StorageError('invalid');
      return current;
    } catch (error) {
      const parent = win32.dirname(current);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === current) throw error;
      current = parent;
    }
  }
}

export async function freeModelSpace(path: string) {
  const disk = await statfs(await existingAncestor(path));
  return disk.bavail * disk.bsize;
}

export async function inspectModelFolder(input: string, list: boolean) {
  const requested = absoluteFolder(input);
  const drives = await localDrives();
  if (!drives.includes(win32.parse(requested).root)) throw new StorageError('unavailable');
  try {
    const existing = await existingAncestor(requested);
    const ancestor = absoluteFolder(await realpath(existing));
    if (!drives.includes(win32.parse(ancestor).root)) throw new StorageError('invalid');
    const path = win32.join(ancestor, win32.relative(existing, requested));
    const present = requested === existing;
    const disk = await statfs(ancestor);
    const entries = list && present ? await readdir(path, { withFileTypes: true }) : [];
    const folders = entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink()).map(entry => entry.name)
      .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
    const parent = win32.dirname(path);
    return { path, parent: parent === path ? null : parent, drives, exists: present,
      freeBytes: disk.bavail * disk.bsize, folders: folders.slice(0, 200), more: folders.length > 200 };
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw new StorageError('unavailable');
  }
}

export const modelStorageSchema = z.object({ parent: z.string().min(1), volume: z.string(), fileId: z.string() }).strict();
export type ModelStorage = z.infer<typeof modelStorageSchema>;
export function ownedModelDirectory(parent: string, connectionId: string) {
  return join(parent, 'XunJie-Model-' + connectionId);
}

export async function createModelStorage(parent: string, connectionId: string): Promise<ModelStorage> {
  await mkdir(parent, { recursive: true });
  if ((await realpath(parent)).toLowerCase() !== parent.toLowerCase()) throw new StorageError('conflict');
  const target = ownedModelDirectory(parent, connectionId);
  await mkdir(target); // Exclusive. A new install never adopts somebody else's executable files.
  try {
    const script = [
      '$ErrorActionPreference="Stop"',
      '$acl=New-Object System.Security.AccessControl.DirectorySecurity',
      '$acl.SetAccessRuleProtection($true,$false)',
      '$user=[Security.Principal.WindowsIdentity]::GetCurrent().User',
      'foreach($sid in @($user,[Security.Principal.SecurityIdentifier]::new("S-1-5-18"))) { '
        + '$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,"FullControl","ContainerInherit,ObjectInherit","None","Allow")) }',
      '[IO.Directory]::SetAccessControl($env:XJ_MODEL_INSTALL_DIRECTORY,$acl)',
    ].join('; ');
    await exec(powershell, [...psArgs, script], { windowsHide: true, timeout: 10000, env: { ...process.env, XJ_MODEL_INSTALL_DIRECTORY: target } });
    const item = await lstat(target, { bigint: true });
    if (!item.isDirectory() || item.isSymbolicLink()) throw new StorageError('conflict');
    return { parent, volume: String(item.dev), fileId: String(item.ino) };
  } catch (error) { await rmdir(target).catch(() => {}); throw error; }
}

export async function verifyModelStorage(storage: ModelStorage, connectionId: string) {
  const directory = ownedModelDirectory(storage.parent, connectionId);
  const item = await lstat(directory, { bigint: true }).catch(() => undefined);
  if (!item?.isDirectory() || item.isSymbolicLink() || String(item.dev) !== storage.volume || String(item.ino) !== storage.fileId)
    throw Error('原下载位置暂时不可用，请连接原磁盘后重试。');
  return directory;
}
