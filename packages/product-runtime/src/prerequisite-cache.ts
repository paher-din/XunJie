import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { release } from 'node:os';
import { join } from 'node:path';
import { atomicJson, readJson } from './io.js';
import type { RuntimeResources } from './postgres.js';

// Checking the Microsoft runtime costs a PowerShell start on every launch. The
// answer only changes when the helper or the OS build changes, so a short-lived
// record lets a warm launch skip it; anything older is re-checked.
const fileName = 'prerequisites.json';
const maxAgeMs = 7 * 24 * 60 * 60 * 1000;

interface PrerequisiteRecord {
  schema: 1;
  stamp: string;
  checkedAt: string;
}

async function stamp(resources: RuntimeResources): Promise<string | undefined> {
  const helper = resources.windowsPrerequisitePath;
  if (!helper) return undefined;
  const [bytes, meta] = await Promise.all([readFile(helper).catch(() => undefined), stat(helper).catch(() => undefined)]);
  if (!bytes || !meta) return undefined;
  return createHash('sha256')
    .update(bytes)
    .update(`\u0000${meta.size}\u0000${process.platform}\u0000${release()}`)
    .digest('hex');
}

export async function prerequisiteReadyRecently(root: string, resources: RuntimeResources): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const expected = await stamp(resources);
  if (!expected) return false;
  const record = await readJson<PrerequisiteRecord>(join(root, fileName)).catch(() => undefined);
  if (!record || record.schema !== 1 || record.stamp !== expected) return false;
  const checkedAt = Date.parse(record.checkedAt);
  return Number.isFinite(checkedAt) && Date.now() - checkedAt < maxAgeMs;
}

export async function rememberPrerequisite(root: string, resources: RuntimeResources): Promise<void> {
  if (process.platform !== 'win32') return;
  const expected = await stamp(resources);
  if (!expected) return;
  const record: PrerequisiteRecord = { schema: 1, stamp: expected, checkedAt: new Date().toISOString() };
  await atomicJson(join(root, fileName), record).catch(() => {});
}
