import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, readFile, rename, rm, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { onDeviceModelCatalogSchema, onDeviceModelPackSchema as modelPackSchema } from '@xunjie/contracts/model-connections';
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

/** Sources come exclusively from the installed product catalog. Both media and HTTPS follow the same digest check. */
export async function receiveModelPack(pack: ModelPack, catalogFile: string | undefined, directory: string, signal: AbortSignal) {
  await mkdir(directory, { recursive: true });
  const partial = join(directory, pack.sha256 + '.part');
  let offset = await fileSize(partial);
  if (offset > pack.bytes) { await rm(partial); offset = 0; }
  const disk = await statfs(directory);
  if (disk.bavail * disk.bsize < requiredModelDisk(pack) - offset) throw Error('安装盘空间不足，请释放空间后继续。');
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
      const reply = await fetch(pack.url, { signal: transfer, headers: offset ? { Range: 'bytes=' + offset + '-' } : {}, redirect: 'error' });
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

export async function unpackModel(pack: ModelPack, directory: string, signal: AbortSignal) {
  const partial = join(directory, pack.sha256 + '.part'), destination = join(directory, pack.sha256);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(partial, { signal })) hash.update(chunk);
  if (hash.digest('hex') !== pack.sha256) {
    await rm(partial, { force: true }); throw Error('模型包校验失败，请重新下载。');
  }
  const scratch = join(directory, pack.sha256 + '.unpacking');
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch);
  try {
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    await promisify(execFile)(tar, ['-xf', partial, '-C', scratch], { signal, windowsHide: true, maxBuffer: 65536 });
    for (const file of ['python/python.exe', 'sdk/runtime.py', 'bridge/wepm_server.py', 'weights/config.json',
      ...(pack.backend === 'gguf' ? ['native/wepm_gguf.dll', 'weights/language-Q4_K_M.gguf'] : ['weights/model.safetensors.index.json'])]) {
      await access(join(scratch, file));
    }
    signal.throwIfAborted();
    await rename(scratch, destination);
    await rm(partial, { force: true });
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
