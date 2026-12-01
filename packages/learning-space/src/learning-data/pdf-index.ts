import { access, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { StorageError, type OwnedStorage } from '@xunjie/storage';
import type { MaterialScope } from '@xunjie/contracts/session-materials';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { extractIndexPage, inspectIndexPdf } from '../pdf-engine/index.js';
import { LIMITS } from '../pdf-engine/protocol.js';
import { materialScopeId, type MaterialScopeOptions } from './session-materials.js';
import { createPdfIndexStore, pdfIndexSubject, type IndexScope, type PageTask, type IndexedOutput } from './pdf-index-store.js';

export const pdfIndexCacheTables = ['pdf_index_ocr', 'pdf_index_pages', 'pdf_index_files'] as const;

interface Batch {
  recognize(image: string, signal: AbortSignal): Promise<{ lines: string[]; reason?: string }>;
  close(): Promise<void>;
}
interface Reader { model: string; start(signal: AbortSignal): Promise<Batch | null> }
interface Options extends MaterialScopeOptions {
  temporaryDirectory: string;
  runtime(): Promise<Reader | null>;
  writable(): Promise<boolean>;
  prepareScope?(c: IndexScope): Promise<void>;
}
export type PdfIndexNotice = (who: SpaceIdentity, scope: MaterialScope, documentId?: string) => void;
type Entry = IndexScope & { key: string; preferred?: string; skipped: Set<string>; prepare: boolean };
function additionalLines(native: string, lines: string[]) {
  const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
  const seen = new Set(native.split(/\r?\n/u).map(normalize));
  return lines.filter(s => {
    const key = normalize(s);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join('\n');
}

export function createDevicePdfIndex(storage: OwnedStorage, options: Options) {
  const store = createPdfIndexStore(storage, options);
  const scopes = new Map<string, Entry>(), queue = new Set<string>();
  const image = join(options.temporaryDirectory, 'page.png');
  const lockName = 'device-pdf-index:' + storage.owner.environmentId + ':' + storage.owner.serviceId;
  // Reclaim a bitmap left by a killed host even if the next student never opens that document.
  const cleanup = (async () => {
    try { await access(image); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const lock = await storage.tryHostLock(lockName);
    if (lock) try { await rm(image, { force: true }); } finally { await lock.release(); }
  })().catch(() => { /* The next locked batch retries cleanup. */ });
  let subject: string | undefined, running: Promise<void> | undefined, timer: NodeJS.Timeout | undefined;
  let cancellation = new AbortController(), closed = false;
  let inFlight: { entry: Entry; task: PageTask } | undefined;
  function schedule(delay = 0) {
    if (closed || running || timer || !queue.size) return;
    timer = setTimeout(() => {
      timer = undefined;
      const controller = cancellation;
      let retry = 0;
      running = drain(controller).then(ms => { retry = ms; }, () => { retry = 2000; }).finally(() => {
        running = undefined;
        schedule(retry);
      });
    }, delay);
    timer.unref();
  }
  function reset() {
    cancellation.abort();
    cancellation = new AbortController();
    clearTimeout(timer); timer = undefined;
    queue.clear(); scopes.clear(); subject = undefined;
  }
  function remember(identity: SpaceIdentity, scope: MaterialScope, preferred?: string) {
    const key = scope.kind + '/' + materialScopeId(scope);
    const entry = scopes.get(key) ?? { identity, scope, key, skipped: new Set<string>(), prepare: true };
    entry.skipped.clear();
    entry.prepare = true;
    if (preferred) entry.preferred = preferred;
    scopes.set(key, entry);
    // Move the foreground scope ahead of the next background page.
    const waiting = [...queue];
    queue.clear(); queue.add(key); waiting.forEach(k => queue.add(k));
    schedule();
  }
  function focus(identity: SpaceIdentity, scope: MaterialScope) {
    if (closed) return;
    const next = pdfIndexSubject(identity);
    if (subject !== next) { reset(); subject = next; }
    remember(identity, scope);
  }
  const notice: PdfIndexNotice = (identity, scope, documentId) => {
    if (closed || subject && pdfIndexSubject(identity) !== subject) return;
    subject ??= pdfIndexSubject(identity);
    remember(identity, scope, documentId && 'document/' + documentId);
  };
  function wake(identity?: SpaceIdentity) {
    if (identity && pdfIndexSubject(identity) !== subject) return;
    for (const entry of scopes.values()) { entry.skipped.clear(); entry.prepare = true; queue.add(entry.key); }
    schedule();
  }
  async function drain(controller: AbortController) {
    if (!await options.writable()) return 2000;
    await cleanup;
    const lock = await storage.tryHostLock(lockName);
    if (!lock) return 500;
    const lost = new AbortController();
    void lock.lost.then(() => lost.abort());
    const signal = AbortSignal.any([controller.signal, lost.signal]);
    let batch: Batch | null = null, model: string | undefined, batchPages = 0;
    let cached: { id: string; sha: string; bytes: Uint8Array } | undefined;
    async function releaseBatch() {
      if (batch) await batch.close();
      batch = null; batchPages = 0; model = undefined;
    }
    async function process(c: Entry, task: PageTask, reader: Reader | null): Promise<boolean> {
      const bytes = async () => {
        if (!cached || cached.id !== task.original || cached.sha !== task.sha || cached.bytes.byteLength !== Number(task.bytes))
          cached = { id: task.original!, sha: task.sha, bytes: await store.original(task) };
        return cached.bytes;
      };
      let output: IndexedOutput;
      if (task.stage === 'inspect') {
        const info = Number(task.bytes) > LIMITS.bytes ? { state: 'limit' as const } : await inspectIndexPdf(await bytes(), signal);
        if (info.state === 'busy') return false;
        output = info.state === 'ready' ? { stage: 'inspect', pages: info.pageCount } : { stage: 'inspect', pages: 0, reason: info.state };
      } else {
        const ocr = task.stage === 'ocr';
        if (ocr && (!reader || !task.original)) return false;
        try {
          const page = await extractIndexPage(await bytes(), task.page, signal, ocr ? image : undefined);
          signal.throwIfAborted();
          if (page.state === 'busy') return false;
          if (!ocr) output = page.state === 'ready' ? { stage: 'native', text: page.nativeText, candidate: page.needsOcr }
            : { stage: 'native', text: '', candidate: false, reason: page.state };
          else if (page.state !== 'ready') output = { stage: 'ocr', model: reader!.model, text: '', reason: page.state };
          else {
            if (model !== reader!.model || batchPages >= 12) await releaseBatch();
            if (!batch) { batch = await reader!.start(signal); model = reader!.model; }
            if (!batch) return false;
            const result = await batch.recognize(image, signal);
            signal.throwIfAborted();
            batchPages++;
            output = { stage: 'ocr', model: reader!.model, text: additionalLines(page.nativeText, result.lines), ...(result.reason ? { reason: result.reason } : {}) };
            if (result.reason) await releaseBatch();
          }
        } finally { if (ocr) await rm(image, { force: true, maxRetries: 3, retryDelay: 60 }); }
      }
      if (!await options.writable()) return false;
      await store.commit(c, task, output, signal);
      return true;
    }
    try {
      await mkdir(options.temporaryDirectory, { recursive: true, mode: 0o700 });
      // This is the single private filename protected by the owner lock, including after a host crash.
      await rm(image, { force: true });
      while (queue.size && !signal.aborted) {
        if (!await options.writable()) return 2000;
        const key = queue.values().next().value!;
        const entry = scopes.get(key)!;
        queue.delete(key);
        let task: PageTask | undefined;
        try {
          if (entry.prepare) {
            entry.prepare = false;
            await options.prepareScope?.(entry);
          }
          const reader = await options.runtime();
          task = await store.next(entry, reader?.model ?? null, entry.preferred, [...entry.skipped]);
          if (!task) continue;
          inFlight = { entry, task };
          if (!await process(entry, task, reader)) {
            if (!signal.aborted) queue.add(key);
            return 250;
          }
          if (!signal.aborted) queue.add(key);
        } catch (error) {
          if (signal.aborted) break;
          if (error instanceof StorageError && ['forbidden', 'missing', 'resource-gone', 'corrupt', 'unavailable'].includes(error.code)) {
            if (task) { entry.skipped.add(task.source); queue.add(key); }
            continue;
          }
          queue.add(key);
          return 2000;
        } finally { inFlight = undefined; }
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      return 0;
    } finally {
      try { await releaseBatch(); await rm(image, { force: true, maxRetries: 3, retryDelay: 60 }); }
      finally { await lock.release(); }
    }
  }
  async function coverage(c: IndexScope, source: string, sha: string) {
    const result = await store.coverage(c, source, sha, (await options.runtime())?.model ?? null);
    const active = inFlight;
    if (result.state === 'queued' && active?.task.sha === sha && active.task.source === source
      && pdfIndexSubject(active.entry.identity) === pdfIndexSubject(c.identity)
      && active.entry.scope.kind === c.scope.kind && materialScopeId(active.entry.scope) === materialScopeId(c.scope))
      return { ...result, state: 'processing' };
    return result;
  }
  async function forget(identity: SpaceIdentity) {
    if (pdfIndexSubject(identity) === subject) { reset(); await running; }
    await store.forget(identity);
  }
  async function close() { closed = true; reset(); await Promise.all([running, cleanup]); }
  return { focus, notice, wake, reset, forget, close, find: store.find, lookup: store.lookup, coverage };
}
