import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * One startup attempt spans up to three processes: the desktop window, the CLI
 * that launches it, and the daemon that serves it. They cannot share a clock, so
 * each record carries both its own monotonic elapsed time and the wall-clock
 * offset from the attempt's first record. Every record is a single JSONL line in
 * the environment's own log directory; nothing here reads user data or settings.
 */
export const startupStages = [
  'install-start',
  'process-start',
  'window-first-frame',
  'resources-copy',
  'resources-verify',
  'dependency-check',
  'initdb',
  'postgres-connectable',
  'http-listen',
  'business-owner-ready',
  'version-binding-commit',
  'product-first-frame',
  'school-address-editable',
  'connect-submittable',
  'reopen-request',
  'reopen-responsive',
] as const;
export type StartupStage = (typeof startupStages)[number];
export type StartupResult = 'ok' | 'failed';

/** The complete record shape. The desktop writer in apps/desktop/trace.cjs must match it. */
export const startupTraceFields = [
  'attempt', 'stage', 'at', 'durationMs', 'elapsedMs', 'sinceStartMs', 'platform', 'digest', 'result', 'detail',
] as const;

export interface StartupTraceRecord {
  attempt: string;
  stage: StartupStage;
  /** Wall clock of this record; the only field comparable across processes. */
  at: string;
  /** Milliseconds the stage itself took, when it has a measurable span. */
  durationMs?: number;
  /** Monotonic milliseconds since this process started tracing. */
  elapsedMs: number;
  /** Wall-clock milliseconds since the attempt started in the desktop process. */
  sinceStartMs: number;
  platform: string;
  digest?: string;
  result: StartupResult;
  /** A result code such as ENOENT or desktop-owner-conflict. Never free-form text. */
  detail?: string;
}

export interface StartupTraceOptions {
  root: string;
  attempt?: string;
  /** Epoch milliseconds of the attempt's first record, from the desktop process. */
  startedAt?: number;
  digest?: string;
}

const markerName = 'startup-diagnostics';
const byteLimit = 2 * 1024 * 1024;
const resultCode = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const knownStage = new Set<string>(startupStages);
let configured: { root: string; attempt: string; startedAt: number; digest?: string } | undefined;
let polling = false;
let failures = 0;
let origin = process.hrtime.bigint();
let announced = false;

export function startupDiagnosticsRequested(root: string): boolean {
  if (process.env.XUNJIE_STARTUP_DIAGNOSTICS === '1') return true;
  if (process.env.XUNJIE_STARTUP_DIAGNOSTICS === '0') return false;
  try { return existsSync(join(resolve(root), markerName)); } catch { return false; }
}

/**
 * An operator enables diagnostics per environment by creating an empty file
 * named `startup-diagnostics` beside it, or for one launch with
 * XUNJIE_STARTUP_DIAGNOSTICS=1. The desktop process decides the attempt identity;
 * CLI and daemon inherit it through the environment.
 */
export function configureStartupTrace(options: StartupTraceOptions): void {
  const root = resolve(options.root);
  const attempt = options.attempt ?? process.env.XUNJIE_STARTUP_ATTEMPT;
  if (!attempt || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(attempt)) return;
  if (!startupDiagnosticsRequested(root)) return;
  // The desktop process owns the attempt start. A later caller in the same
  // process (CLI, then runtime.start) must keep it, not restart the clock.
  if (configured?.attempt === attempt.toLowerCase() && configured.root === root) {
    if (options.digest && !configured.digest) configured = { ...configured, digest: options.digest };
    return;
  }
  const startedAt = options.startedAt ?? Number(process.env.XUNJIE_STARTUP_STARTED_AT);
  const digest = options.digest ?? process.env.XUNJIE_STARTUP_DIGEST;
  configured = {
    root, attempt: attempt.toLowerCase(),
    startedAt: Number.isFinite(startedAt) && startedAt > 0 ? startedAt : Date.now(),
    ...(digest ? { digest } : {}),
  };
  origin = process.hrtime.bigint();
  if (!announced) {
    announced = true;
    // A single line on stderr names the file a reviewer opens; the JSONL stays machine-readable.
    process.stderr.write(`startup diagnostics: ${join(root, 'logs', 'startup.jsonl')}\n`);
  }
}

export function startupAttempt(): string | undefined {
  return configured?.attempt;
}

export function traceStartup(stage: StartupStage, result: StartupResult = 'ok', options: { detail?: string; durationMs?: number } = {}): void {
  if (!configured || polling || !knownStage.has(stage)) return;
  // Tracing must never fail a launch, and a broken log must not be retried on
  // every later stage of the same attempt.
  if (failures >= 3) return;
  polling = true;
  try {
    const at = new Date();
    const record: StartupTraceRecord = {
      attempt: configured.attempt, stage, at: at.toISOString(),
      elapsedMs: Number((process.hrtime.bigint() - origin) / 1_000_000n),
      sinceStartMs: at.getTime() - configured.startedAt,
      platform: process.platform,
      ...(configured.digest ? { digest: configured.digest } : {}),
      result,
      ...(options.detail && resultCode.test(options.detail) ? { detail: options.detail } : {}),
    };
    const directory = join(configured.root, 'logs');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, 'startup.jsonl');
    try {
      if (statSync(path).size > byteLimit) renameSync(path, join(directory, 'startup.1.jsonl'));
    } catch { /* The first record of an attempt has no earlier file to rotate. */ }
    appendFileSync(path, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch {
    failures++;
  } finally {
    polling = false;
  }
}

/** Bounds a stage to one record even when the traced operation throws. */
export async function traceStage<T>(stage: StartupStage, action: () => Promise<T>): Promise<T> {
  const began = process.hrtime.bigint();
  const duration = () => Number((process.hrtime.bigint() - began) / 1_000_000n);
  try {
    const value = await action();
    traceStartup(stage, 'ok', { durationMs: duration() });
    return value;
  } catch (error) {
    traceStartup(stage, 'failed', { durationMs: duration(),
      detail: error instanceof Error && 'code' in error ? String((error as NodeJS.ErrnoException).code) : 'failed' });
    throw error;
  }
}
