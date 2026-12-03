import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import type { OcrInstallStatus } from '@xunjie/contracts/ocr-component';

export class InstallFailure extends Error {
  readonly reason: NonNullable<OcrInstallStatus['reason']> | 'network';
  constructor(reason: InstallFailure['reason']) {
    super(reason);
    this.reason = reason;
  }
}
export async function fileSize(path: string) {
  try { return (await stat(path)).size; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw error; }
}

export async function validateArchive(path: string, expectedBytes: number, expectedHash: string) {
  if (await fileSize(path) !== expectedBytes) throw new InstallFailure('invalid-package');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest('hex') !== expectedHash) throw new InstallFailure('invalid-package');
}

export async function writeArchive(source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, path: string, offset: number, total: number,
  progress: (size: number) => Promise<void>, signal: AbortSignal) {
  const handle = await open(path, offset ? 'a' : 'w', 0o600);
  let size = offset;
  try {
    for await (const chunk of source) {
      signal.throwIfAborted();
      if (size + chunk.length > total) throw new InstallFailure('invalid-package');
      let written = 0;
      while (written < chunk.length) {
        const part = await handle.write(chunk, written, chunk.length - written);
        if (!part.bytesWritten) throw new InstallFailure('storage');
        written += part.bytesWritten;
      }
      size += chunk.length;
      await progress(size);
    }
    await handle.sync();
  } finally { await handle.close(); }
  return size;
}

function trustedTransport(value: string) {
  const url = new URL(value);
  if (url.username || url.password || url.hash || !(url.protocol === 'https:' ||
    url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))
    throw new InstallFailure('source');
  return url;
}

async function requestAsset(source: string, range: string | undefined, signal: AbortSignal) {
  let url = trustedTransport(source);
  for (let hop = 0; hop <= 5; hop++) {
    let response: Response;
    try {
      response = await fetch(url, { redirect: 'manual', signal,
        headers: { 'accept-encoding': 'identity', ...(range ? { Range: range } : {}) } });
    } catch { throw new InstallFailure('network'); }
    if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.has('location')) return response;
    await response.body?.cancel().catch(() => {});
    url = trustedTransport(new URL(response.headers.get('location')!, url).href);
  }
  throw new InstallFailure('source');
}

/** Fetch exactly one release-pinned byte range and bound allocations even on malformed responses. */
export async function downloadRange(source: string, sourceSize: number, start: number, bytes: number,
  sha256: string, signal: AbortSignal) {
  const end = start + bytes - 1;
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), 30_000);
  const requestSignal = AbortSignal.any([signal, timer.signal]);
  try {
    const response = await requestAsset(source, 'bytes=' + start + '-' + end, requestSignal);
    try {
      if (response.status >= 500 || response.status === 408 || response.status === 429) throw new InstallFailure('network');
      if (!response.body || response.status !== 206 && !(response.status === 200 && !start && bytes === sourceSize))
        throw new InstallFailure('source');
      if (response.status === 206 && response.headers.get('content-range') !== 'bytes ' + start + '-' + end + '/' + sourceSize)
        throw new InstallFailure('invalid-package');
      const length = response.headers.get('content-length');
      if (length !== null && Number(length) !== bytes) throw new InstallFailure('invalid-package');
      const buffer = Buffer.allocUnsafe(bytes);
      const reader = response.body.getReader();
      let offset = 0;
      try {
        for (;;) {
          timeout.refresh(); // A slow connection may continue as long as bytes arrive.
          let part: ReadableStreamReadResult<Uint8Array>;
          try { part = await reader.read(); } catch { throw new InstallFailure('network'); }
          if (part.done) break;
          if (offset + part.value.length > bytes) throw new InstallFailure('invalid-package');
          buffer.set(part.value, offset);
          offset += part.value.length;
        }
      } finally { reader.releaseLock(); }
      if (offset !== bytes) throw new InstallFailure('network');
      if (createHash('sha256').update(buffer).digest('hex') !== sha256) throw new InstallFailure('invalid-package');
      return buffer;
    } finally { await response.body?.cancel().catch(() => {}); }
  } finally { clearTimeout(timeout); }
}

export async function downloadArchive(source: string, path: string, total: number, offset: number,
  progress: (size: number) => Promise<void>, signal: AbortSignal) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]);
  // No student identity, material or host credentials are sent to the distribution server.
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await requestAsset(source, offset ? 'bytes=' + offset + '-' : undefined, timeout);
    try {
      if (response.status === 416 && offset) { offset = 0; continue; }
      if (response.status >= 500 || response.status === 408 || response.status === 429) throw new InstallFailure('network');
      if (response.status !== 200 && response.status !== 206 || !response.body) throw new InstallFailure('source');
      if (response.status === 200) offset = 0; // Servers that ignore Range restart cleanly.
      else if (response.headers.get('content-range') !== 'bytes ' + offset + '-' + (total - 1) + '/' + total)
        throw new InstallFailure('invalid-package');
      const length = response.headers.get('content-length');
      if (length !== null && Number(length) !== total - offset) throw new InstallFailure('invalid-package');
      async function* chunks() {
        const reader = response.body!.getReader();
        try {
          while (true) {
            let part: ReadableStreamReadResult<Uint8Array>;
            try { part = await reader.read(); } catch { throw new InstallFailure('network'); }
            if (part.done) return;
            yield part.value;
          }
        } finally { reader.releaseLock(); }
      }
      if (await writeArchive(chunks(), path, offset, total, progress, timeout) !== total) throw new InstallFailure('network');
      return;
    } finally { await response.body?.cancel().catch(() => {}); }
  }
  throw new InstallFailure('source');
}
