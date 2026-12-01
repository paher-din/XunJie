import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { acquireLock } from '../io.js';

const reply = z.discriminatedUnion('ok', [
  z.object({
    protocolVersion: z.literal(1), id: z.string(), ok: z.literal(true),
    lines: z.array(z.object({ text: z.string().max(32768) })).max(8192)
  }),
  z.object({ protocolVersion: z.literal(1), id: z.string(), ok: z.literal(false), error: z.string() }),
]);
type Result = { lines: string[]; reason?: string };
export async function startOcrBatch(root: string, directory: string, signal: AbortSignal) {
  signal.throwIfAborted();
  let release: () => Promise<void>;
  try { release = await acquireLock(root, 'ocr-cpu', 150); }
  catch (error) {
    if (error instanceof Error && error.message.includes('occupied by another live process')) return null;
    throw error;
  }
  if (signal.aborted) { await release(); signal.throwIfAborted(); }
  const system = process.env.SystemRoot!;
  const child = spawn(join(directory, 'runtime', 'python.exe'), ['-I', '-B', join(directory, 'worker.py')], {
    cwd: directory, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { SystemRoot: system, WINDIR: system, PATH: join(system, 'System32'), TEMP: process.env.TEMP, TMP: process.env.TMP },
  });
  const stop = () => { child.kill('SIGKILL'); };
  signal.addEventListener('abort', stop, { once: true });
  let settle: ((r: Result) => void) | undefined, id = '', exited = false;
  const chunks: Buffer[] = [];
  let length = 0;
  const fail = () => { settle?.({ lines: [], reason: 'engine-error' }); stop(); };
  child.stderr.resume();
  child.on('error', fail);
  child.stdin.on('error', fail);
  child.stdout.on('data', (chunk: Buffer) => {
    length += chunk.length;
    if (!settle || length > 2 * 1024 * 1024) { fail(); return; }
    chunks.push(chunk);
    if (!chunk.includes(10)) return;
    try {
      const message = reply.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (message.id !== id) throw new Error('Unexpected OCR response.');
      if (message.ok) {
        const lines = message.lines.map(line => line.text);
        settle(Buffer.byteLength(lines.join('\n')) <= 128 * 1024 ? { lines } : { lines: [], reason: 'limit' });
      } else settle({ lines: [], reason: message.error === 'image-limit' ? 'limit' : 'engine-error' });
    } catch { fail(); }
  });
  const closed = new Promise<void>(resolve => child.once('close', () => {
    exited = true;
    settle?.({ lines: [], reason: 'engine-error' });
    signal.removeEventListener('abort', stop);
    resolve();
  }));
  let closing: Promise<void> | undefined;
  function close() {
    if (!closing) { stop(); closing = closed.then(release); }
    return closing;
  }
  async function recognize(image: string, pageSignal: AbortSignal): Promise<Result> {
    pageSignal.throwIfAborted();
    if (settle || exited || closing) return { lines: [], reason: 'engine-error' };
    id = randomUUID();
    length = 0;
    chunks.length = 0;
    try {
      return await new Promise<Result>(resolve => {
        const timer = setTimeout(() => { settle?.({ lines: [], reason: 'timeout' }); stop(); }, 120_000);
        const cancel = () => { settle?.({ lines: [], reason: 'cancelled' }); stop(); };
        settle = result => { clearTimeout(timer); pageSignal.removeEventListener('abort', cancel); settle = undefined; resolve(result); };
        pageSignal.addEventListener('abort', cancel, { once: true });
        child.stdin.write(JSON.stringify({ id, protocolVersion: 1, image }) + '\n');
      });
    } finally { chunks.length = 0; }
  }
  return { recognize, close };
}
