import { StorageError } from '@xunjie/storage';

/** One background transfer at a time. Opening a release starts it immediately or joins its running transfer. */
export function createStudyDownloads() {
  const pending = new Map<string, () => void>();
  const jobs = new Map<string, { result: Promise<void>; controller: AbortController; start(): void }>();
  let background: string | undefined;
  let paused = false;

  function pump() {
    if (paused || background !== undefined) return;
    const next = pending.entries().next().value;
    if (!next) return;
    background = next[0];
    next[1]();
  }

  function schedule(key: string, work: (signal: AbortSignal) => Promise<void>, inBackground = false): Promise<void> {
    if (paused) return Promise.reject(new StorageError('maintenance'));
    const existing = jobs.get(key);
    if (existing) {
      if (!inBackground && pending.has(key)) existing.start();
      return existing.result;
    }
    const controller = new AbortController();
    let start!: () => void;
    const result = new Promise<void>((resolve, reject) => {
      start = () => {
        pending.delete(key);
        if (controller.signal.aborted) reject(controller.signal.reason);
        else void Promise.resolve().then(() => work(controller.signal)).then(resolve, reject);
      };
    }).finally(() => {
      jobs.delete(key);
      if (background === key) background = undefined;
      pump();
    });
    jobs.set(key, { result, controller, start });
    if (inBackground) { pending.set(key, start); pump(); }
    else start();
    return result;
  }

  async function cancel(prefix: string) {
    const wait: Promise<void>[] = [];
    for (const [key, job] of jobs) {
      if (!key.startsWith(prefix)) continue;
      job.controller.abort(new StorageError('unavailable'));
      if (pending.has(key)) job.start();
      wait.push(job.result);
    }
    await Promise.allSettled(wait);
  }
  return { schedule, cancel, async pause() { paused = true; await cancel(''); }, resume() { paused = false; } };
}
