import { truncate } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { downloadRange, InstallFailure, writeArchive } from './transfer.ts';

export type OcrAssembly = { sources: { size: number; urls: string[] }[]; layout: string };
type Copy = [headerBytes: number, sourceOffset: number, compressedBytes: number];
type Chunk = { source: number; start: number; bytes: number; sha256: string; copies: Copy[] };
type Layout = { chunks: Chunk[]; literals: string };

async function fetchChunk(chunk: Chunk, origin: OcrAssembly['sources'][number], signal: AbortSignal) {
  let last: unknown = new InstallFailure('source');
  let offline = false;
  for (const url of origin.urls) {
    if (signal.aborted) throw new InstallFailure('network');
    try { return await downloadRange(url, origin.size, chunk.start, chunk.bytes, chunk.sha256, signal); }
    catch (error) {
      if (!(error instanceof InstallFailure)) throw error;
      offline ||= error.reason === 'network';
      last = error;
    }
  }
  if (offline) throw new InstallFailure('network');
  throw last;
}

/** Rebuild the same offline ZIP using only ranges of pinned vendor files and local ZIP metadata. */
export async function assembleArchive(recipe: OcrAssembly, path: string, total: number, received: number,
  progress: (size: number) => Promise<void>, signal: AbortSignal) {
  const layout: Layout = JSON.parse(gunzipSync(Buffer.from(recipe.layout, 'base64'), { maxOutputLength: 2 * 1024 * 1024 }).toString('utf8'));
  const literals = Buffer.from(layout.literals, 'base64');
  let outputOffset = 0, literalOffset = 0;
  for (const chunk of layout.chunks) {
    signal.throwIfAborted();
    const end = outputOffset + chunk.copies.reduce((sum, [head, , size]) => sum + head + size, 0);
    if (end <= received) {
      literalOffset += chunk.copies.reduce((sum, [head]) => sum + head, 0);
    } else {
      // A stopped writer may have saved half a block. Keep every complete earlier block.
      if (received > outputOffset) { await truncate(path, outputOffset); await progress(outputOffset); }
      const data = await fetchChunk(chunk, recipe.sources[chunk.source]!, signal);
      const pieces: Buffer[] = [];
      for (const [head, at, size] of chunk.copies) {
        pieces.push(literals.subarray(literalOffset, literalOffset + head), data.subarray(at, at + size));
        literalOffset += head;
      }
      received = await writeArchive(pieces, path, outputOffset, total, progress, signal);
      if (received !== end) throw new InstallFailure('invalid-package');
    }
    outputOffset = end;
  }
  if (received > outputOffset) await truncate(path, outputOffset);
  if (await writeArchive([literals.subarray(literalOffset)], path, outputOffset, total, progress, signal) !== total)
    throw new InstallFailure('invalid-package');
}
