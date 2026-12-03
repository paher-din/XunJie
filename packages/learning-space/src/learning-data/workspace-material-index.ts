import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { StorageError, type OwnedStorage } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { MaterialSourceRef } from '@xunjie/contracts/personal-materials';
import { workspaceIndexQuerySchema, type WorkspaceIndexResult, type IndexPassage } from '@xunjie/contracts/workspace-material-index';
import { extractIndexPage, inspectIndexPdf } from '../pdf-engine/index.js';
import { extractOffice, passages, type TextSection } from './material-extraction.js';
import { workspaceIndexSources, type IndexSource, type WorkspaceIndexOwner } from './workspace-index-sources.js';
import { workspaceIndexStore } from './workspace-index-store.js';

export type { WorkspaceIndexOwner } from './workspace-index-sources.js';
interface Model {
  key: string;
  embed(text: string, signal?: AbortSignal): Promise<number[]>;
}
interface OcrBatch {
  recognize(image: string, signal: AbortSignal): Promise<{ lines: string[]; reason?: string }>;
  close(): Promise<void>;
}
class OcrBusy extends Error {}
interface Options {
  owner(who: SpaceIdentity): Promise<WorkspaceIndexOwner>;
  model(who: SpaceIdentity): Promise<Model | undefined>;
  ocr?(): Promise<{ model: string; start(signal: AbortSignal): Promise<OcrBatch | null> } | null>;
  temporaryDirectory: string;
  writable(): Promise<boolean>;
}
const workspaceKey = (who: SpaceIdentity, id: string) => canonicalDigest([who.kind, who.environmentId, who.spaceId, who.principalId, id]);
function unit(vector: number[]) {
  if (vector.length !== 1024) throw new StorageError('unavailable');
  const norm = Math.hypot(...vector);
  if (!Number.isFinite(norm) || norm === 0) throw new StorageError('unavailable');
  return vector.map(value => value / norm);
}
async function idlePdf<T extends { state: string }>(read: () => Promise<T>, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    const value = await read();
    if (value.state !== 'busy') return value;
    await delay(100, undefined, { signal });
  }
}
async function* sections(source: IndexSource, options: Options, signal: AbortSignal,
  previousOcr: (model: string) => Promise<Map<number, string>>): AsyncGenerator<TextSection> {
  if (source.bytes > 32 * 1024 * 1024) throw new StorageError('invalid');
  const data = await source.read();
  if (source.format === 'text') {
    yield { method: 'text', text: typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: true }).decode(data) };
    return;
  }
  if (typeof data === 'string') throw new StorageError('corrupt');
  if (source.format === 'docx' || source.format === 'pptx') {
    yield* extractOffice(data, source.format);
    return;
  }
  const metadata = await idlePdf(() => inspectIndexPdf(data, signal), signal);
  if (metadata.state !== 'ready') throw new StorageError('invalid');
  const engine = await options.ocr?.();
  if (!engine) throw new StorageError('unavailable');
  const cached = await previousOcr(engine.model);
  let batch: OcrBatch | null = null, dir: string | undefined;
  try {
    for (let page = 1; page <= metadata.pageCount; page++) {
      signal.throwIfAborted();
      let text = cached.get(page);
      if (text === undefined) {
        batch ??= await engine.start(signal);
        if (!batch) throw new OcrBusy();
        if (!dir) {
          await mkdir(options.temporaryDirectory, { recursive: true });
          dir = await mkdtemp(join(options.temporaryDirectory, 'pages-'));
        }
        const image = join(dir, 'page.png');
        const rendered = await idlePdf(() => extractIndexPage(data, page, signal, image, true), signal);
        if (rendered.state !== 'ready') throw new StorageError('unavailable');
        const read = await batch.recognize(image, signal);
        await rm(image, { force: true });
        if (read.reason) throw new StorageError('unavailable');
        text = read.lines.join('\n');
      }
      yield { method: 'pdf-ocr', page, text };
    }
  } finally {
    try { await batch?.close(); }
    finally { if (dir) await rm(dir, { recursive: true, force: true }); }
  }
}

export function createWorkspaceMaterialIndex(storage: OwnedStorage, options: Options) {
  const store = workspaceIndexStore(storage);
  const opened = new Map<string, { who: SpaceIdentity; id: string }>();
  const jobs = new Map<string, Promise<void>>();
  const failures = new Map<string, Set<string>>();
  const again = new Set<string>();
  const retries = new Map<string, NodeJS.Timeout>();
  let controller = new AbortController(), tail = Promise.resolve(), paused = false;
  async function catalog(who: SpaceIdentity, id: string) {
    return workspaceIndexSources(await options.owner(who), who, id);
  }
  async function build(who: SpaceIdentity, id: string, scope: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!await options.writable()) return;
    const model = await options.model(who);
    if (!model) return;
    const sources = await catalog(who, id), keys = sources.filter(source => source.format).map(source => source.key);
    const inventory = await store.inventory(scope, model.key), allowed = new Set(keys);
    if (inventory.all.some(row => row.model !== model.key || !allowed.has(row.source))) await store.prune(scope, model.key, keys);
    const failed = new Set<string>();
    failures.set(scope, failed);
    let retryOcr = false;
    for (const source of sources) {
      if (!source.format || inventory.complete.has(source.key)) continue;
      try {
        let ordinal = 0;
        const resume = await store.next(scope, model.key, source.key);
        let batch: { passage: IndexPassage; vector: number[] }[] = [];
        async function save(complete: boolean) {
          signal.throwIfAborted();
          if (!await options.writable()) throw new StorageError('maintenance');
          await store.checkpoint(scope, model!.key, source.key, ordinal - batch.length, batch, complete);
          batch = [];
        }
        for await (const section of sections(source, options, signal, ocrModel => store.ocrPages(who, source.ref.sha256!, ocrModel))) {
          for (const passage of passages(section)) {
            signal.throwIfAborted();
            if (ordinal >= resume) batch.push({ passage, vector: unit(await model.embed(passage.text, signal)) });
            ordinal++;
            if (batch.length === 8) await save(false);
          }
          // A PDF page can be queried while subsequent pages are still being recognized.
          if (section.page && batch.length) await save(false);
        }
        await save(true);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof OcrBusy) retryOcr = true;
        else failed.add(source.key);
      }
    }
    if (retryOcr) throw new StorageError('unavailable');
  }
  function focus(who: SpaceIdentity, id: string) {
    const scope = workspaceKey(who, id);
    if (paused) return;
    opened.set(scope, { who, id });
    if (jobs.has(scope)) return;
    const signal = controller.signal;
    clearTimeout(retries.get(scope)); retries.delete(scope);
    const job = tail.then(() => build(who, id, scope, signal)).catch(error => {
      if (!signal.aborted && error instanceof StorageError && error.code === 'unavailable') {
        const timer = setTimeout(() => focus(who, id), 5000);
        retries.set(scope, timer); timer.unref();
      }
    }).finally(() => {
      jobs.delete(scope);
      if (again.delete(scope) && !paused) focus(who, id);
    });
    jobs.set(scope, job);
    tail = job;
  }
  function wake(activityId?: string) {
    for (const [scope, { who, id }] of opened) {
      if (activityId && activityId !== id) continue;
      if (jobs.has(scope)) again.add(scope);
      else focus(who, id);
    }
  }
  async function search(who: SpaceIdentity, id: string, input: { query: string }, signal?: AbortSignal): Promise<WorkspaceIndexResult> {
    const { query } = workspaceIndexQuerySchema.parse(input);
    signal?.throwIfAborted();
    const scope = workspaceKey(who, id);
    const sources = await catalog(who, id), byKey = new Map(sources.filter(s => s.format).map(s => [s.key, s]));
    const counts = { sources: sources.length, indexed: 0, failed: 0, unsupported: sources.length - byKey.size };
    const model = await options.model(who).catch(error => {
      if (error instanceof StorageError && error.code === 'unavailable') return undefined;
      throw error;
    });
    if (!model) return { status: 'model-unavailable', ...counts, hits: [] };
    const inventory = await store.inventory(scope, model.key);
    counts.indexed = [...byKey.keys()].filter(key => inventory.complete.has(key)).length;
    counts.failed = [...byKey.keys()].filter(key => !inventory.complete.has(key) && failures.get(scope)?.has(key)).length;
    const pending = byKey.size - counts.indexed;
    if ((pending || inventory.all.some(row => row.model !== model.key || !byKey.has(row.source))) && !jobs.has(scope)) focus(who, id);
    const status = pending > counts.failed ? 'indexing' : counts.failed || counts.unsupported ? 'partial' : 'ready';
    if (!inventory.all.some(row => row.model === model.key && byKey.has(row.source))) return { ...counts, status, hits: [] };
    const vector = unit(await model.embed(query, signal));
    const rows = await store.nearest(scope, model.key, [...byKey.keys()], vector);
    // The catalog can change while embedding a query. Re-authorize the actual fixed originals before disclosing snippets.
    const current = new Map((await catalog(who, id)).map(source => [source.key, source]));
    const authorized = new Set<string>();
    for (const key of new Set(rows.map(row => row.source))) {
      const source = current.get(key);
      if (!source) continue;
      try { await source.read(); authorized.add(key); } catch { /* The original is no longer readable. */ }
    }
    signal?.throwIfAborted();
    return { ...counts, status, hits: rows.filter(row => authorized.has(row.source)).map(row => ({
      ...row.passage, source: current.get(row.source)!.ref, score: Math.max(-1, Math.min(1, row.score)),
    })) };
  }
  async function canRead(who: SpaceIdentity, id: string, ref: MaterialSourceRef) {
    const source = (await catalog(who, id)).find(s => s.key === canonicalDigest(ref));
    if (!source) return false;
    await source.read();
    return true;
  }
  async function pause() {
    paused = true; controller.abort(); again.clear();
    for (const timer of retries.values()) clearTimeout(timer);
    retries.clear(); await tail;
  }
  return { focus, search, canRead, wake, pause,
    resume() { controller = new AbortController(); paused = false; wake(); },
    async close() { await pause(); opened.clear(); failures.clear(); },
  };
}
