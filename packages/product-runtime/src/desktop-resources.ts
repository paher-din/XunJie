import { lstat, rm } from 'node:fs/promises';
import { basename, dirname, join, relative, isAbsolute, sep } from 'node:path';
import { atomicJson } from './io.js';
import type { InstalledConfiguration } from './runtime.js';
import type { RuntimeResources } from './postgres.js';

const digest = /^[a-f0-9]{64}$/;
export interface DesktopReleases { current: string; previous?: string; retired?: string[] }

// Only a direct staged manifest identifies a removable release. Old browser
// installations and manually supplied manifests may live anywhere.
export async function commitDesktopResources(root: string, installed: InstalledConfiguration,
  resources: RuntimeResources, attempt: string, manifest?: string) {
  const path = join(root, 'installation.json');
  const base = join(dirname(root), 'desktop-resources', basename(root));
  const directory = manifest && basename(manifest) === 'resources.json' ? dirname(manifest) : undefined;
  const id = directory && dirname(directory) === base
    && digest.test(basename(directory)) ? basename(directory) : undefined;
  const history = installed.desktopReleases;
  let next = history;
  if (id && history?.current !== id) {
    const retired = new Set([...(history?.retired ?? []), ...(history?.previous ? [history.previous] : [])]);
    retired.delete(id);
    if (history) retired.delete(history.current);
    next = { current: id, ...(history ? { previous: history.current } : {}), ...(retired.size ? { retired: [...retired] } : {}) };
  }
  const updated = { ...installed, resources, desktopLaunch: attempt, ...(next ? { desktopReleases: next } : {}) };
  await atomicJson(path, updated);
  if (!id || !next?.retired?.length) return;
  // Never follow a replacement symlink in the managed directory hierarchy.
  for (const parent of [dirname(base), base]) if (!(await lstat(parent).catch(() => undefined))?.isDirectory()) return;
  const retry = [];
  for (const old of next.retired) {
    if (!digest.test(old) || old === id || old === next.previous) continue;
    const target = join(base, old);
    const referenced = Object.values(resources).some(value => {
      if (typeof value !== 'string' || !isAbsolute(value)) return false;
      const child = relative(target, value);
      return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep));
    });
    if (referenced) { retry.push(old); continue; }
    try {
      if ((await lstat(target)).isDirectory()) await rm(target, { recursive: true, force: true });
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') retry.push(old); }
  }
  // Keep the durable list until each deletion completes. A retry is idempotent.
  if (retry.length < next.retired.length) await atomicJson(path, { ...updated, desktopReleases: { ...next, retired: retry } }).catch(() => { /* The committed cleanup list can be replayed. */ });
}
