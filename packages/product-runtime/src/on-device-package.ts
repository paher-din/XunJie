import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, readFile, rename, rm, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { onDeviceModelCatalogSchema, onDeviceModelPackSchema as modelPackSchema } from '@xunjie/contracts/model-connections';
import { fetchAsset } from './asset-download.js';
import type { z } from 'zod';
export { modelPackSchema };
export type ModelPack = z.infer<typeof modelPackSchema>;

export async function readModelPacks(file: string | undefined) {
  if (!file) return [];
  try { return onDeviceModelCatalogSchema.parse(JSON.parse(await readFile(file, 'utf8'))).profiles; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
export async function fileSize(file: string) {
  try { return (await stat(file)).size; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw error; }
}
export function requiredModelDisk(pack: ModelPack) { return pack.bytes + pack.unpackedBytes + 128 * 1024 * 1024; }

type TransferFile = { bytes: number; sha256: string; url?: string };
function partialPath(pack: ModelPack, directory: string) { return join(directory, pack.sha256 + '.part'); }
function unpackingPath(pack: ModelPack, directory: string) { return join(directory, pack.sha256 + '.unpacking'); }

/** The installation owns these digest-named entries, including an interrupted transfer or extraction. */
export async function removeInstalledModelFiles(pack: ModelPack, directory: string) {
  for (const path of [join(directory, pack.sha256), partialPath(pack, directory), unpackingPath(pack, directory)]) {
    await rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}

export async function receivedModelBytes(pack: ModelPack, directory: string) {
  const partial = partialPath(pack, directory);
  if (!pack.parts) return Math.min(pack.bytes, await fileSize(partial));
  const sizes = await Promise.all(pack.parts.map(async part => Math.min(part.bytes, await fileSize(join(partial, part.sha256)))));
  return sizes.reduce((sum, size) => sum + size, 0);
}

export function discardModelDownload(pack: ModelPack, directory: string) {
  return rm(partialPath(pack, directory), { force: true, recursive: !!pack.parts });
}

/** Sources come exclusively from the installed product catalog. Both media and HTTPS follow the same digest check. */
export async function receiveModelPack(pack: ModelPack, catalogFile: string | undefined, directory: string, signal: AbortSignal) {
  await mkdir(directory, { recursive: true });
  const disk = await statfs(directory);
  if (disk.bavail * disk.bsize < requiredModelDisk(pack) - await receivedModelBytes(pack, directory))
    throw Error('安装盘空间不足，请释放空间后继续。');
  const partial = partialPath(pack, directory);
  if (!pack.parts) return receiveFile(pack, catalogFile, partial, signal);
  await mkdir(partial, { recursive: true });
  for (const part of pack.parts) {
    signal.throwIfAborted();
    await receiveFile(part, catalogFile, join(partial, part.sha256), signal);
  }
}

async function receiveFile(pack: TransferFile, catalogFile: string | undefined, partial: string, signal: AbortSignal) {
  let offset = await fileSize(partial);
  if (offset > pack.bytes) { await rm(partial); offset = 0; }
  if (offset === pack.bytes) return;
  const media = catalogFile ? join(dirname(catalogFile), pack.sha256 + '.zip') : undefined;
  let input: Readable;
  const stalled = new AbortController(), transfer = AbortSignal.any([signal, stalled.signal]);
  let timer: NodeJS.Timeout | undefined;
  function watchNetwork() {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(), 60_000);
    timer.unref();
  }
  try {
    if (media && await fileSize(media) === pack.bytes) input = createReadStream(media, { start: offset });
    else {
      if (!pack.url) throw Error('未找到配套模型包。请恢复安装介质后重试。');
      watchNetwork();
      const reply = await fetchAsset(pack.url, offset ? 'bytes=' + offset + '-' : undefined, transfer);
      if (!reply.body || !(reply.status === 200 || reply.status === 206 && reply.headers.get('content-range') ===
        'bytes ' + offset + '-' + (pack.bytes - 1) + '/' + pack.bytes)) {
        await reply.body?.cancel(); throw Error('模型下载暂时不可用，请检查网络后继续。');
      }
      if (reply.status === 200) offset = 0;
      input = Readable.fromWeb(reply.body as Parameters<typeof Readable.fromWeb>[0]);
    }
    let bytes = offset;
    const limit = new Transform({ transform(chunk: Buffer, _encoding, next) {
      if (timer) timer.refresh();
      bytes += chunk.length;
      if (bytes > pack.bytes) next(Error('模型包长度与清单不符。')); else next(null, chunk);
    } });
    await pipeline(input, limit, createWriteStream(partial, { flags: offset ? 'a' : 'w' }), { signal: transfer });
    if (bytes !== pack.bytes) throw Error('模型包尚未下载完整，请继续下载。');
  } catch (error) {
    if (stalled.signal.aborted) throw Error('下载连接超时，请检查网络后继续。');
    throw error;
  } finally { clearTimeout(timer); }
}

async function verifyFile(path: string, expected: string, signal: AbortSignal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  if (hash.digest('hex') !== expected) {
    await rm(path, { force: true }); throw Error('模型包校验失败，请重新下载。');
  }
}

export async function unpackModel(pack: ModelPack, directory: string, signal: AbortSignal) {
  const partial = partialPath(pack, directory), destination = join(directory, pack.sha256);
  const scratch = unpackingPath(pack, directory);
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch);
  try {
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    const extract = (source: string, target: string, entries: string[] = []) =>
      promisify(execFile)(tar, ['-xf', source, '-C', target, ...entries], { signal, windowsHide: true, maxBuffer: 65536 });
    if (pack.parts) {
      for (const part of pack.parts) {
        const source = join(partial, part.sha256);
        await verifyFile(source, part.sha256, signal);
        if (part.kind === 'runtime') await extract(source, scratch);
        else if (part.kind === 'pytorch') await extract(source, join(scratch, 'python/Lib/site-packages'), ['torch/*']);
        else await pipeline(createReadStream(source), createWriteStream(join(scratch, 'weights', part.name)), { signal });
      }
    } else {
      await verifyFile(partial, pack.sha256, signal);
      await extract(partial, scratch);
    }
    for (const file of ['python/python.exe', 'sdk/runtime.py', 'bridge/wepm_server.py', 'weights/config.json',
      ...(pack.backend === 'gguf' ? ['native/wepm_gguf.dll', 'weights/language-Q4_K_M.gguf'] : ['weights/model.safetensors.index.json'])]) {
      await access(join(scratch, file));
    }
    signal.throwIfAborted();
    await rename(scratch, destination);
    await discardModelDownload(pack, directory);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
