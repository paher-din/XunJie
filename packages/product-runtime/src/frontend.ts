import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { RuntimeFrontend } from '@xunjie/contracts/product-runtime';

/**
 * Identify a built frontend by its entry document. The entry names the hashed
 * asset bundle, so a different build never shares the same identity.
 */
export async function inspectProductFrontend(webRoot: string): Promise<RuntimeFrontend> {
  let root: string;
  try { root = await realpath(webRoot); }
  catch { throw new Error(`所选前端目录不存在：${webRoot}。未启动任何进程；已有进程不受影响。`); }
  const entry = join(root, 'index.html');
  let entryStat;
  try { entryStat = await stat(entry); }
  catch { throw new Error(`所选前端缺少 index.html：${root}。未启动任何进程；已有进程不受影响。`); }
  if (!entryStat.isFile()) throw new Error(`所选前端缺少 index.html：${root}。未启动任何进程；已有进程不受影响。`);
  const digest = createHash('sha256').update(await readFile(entry)).digest('hex');
  return { source: 'package', root, identity: `package:${digest}` };
}

/** A source preview is identified by the checkout that provides it. */
export function developmentFrontend(root: string): RuntimeFrontend {
  return { source: 'development', root, identity: `development:${root}` };
}

export function describeFrontend(frontend: RuntimeFrontend | undefined): string {
  if (!frontend) return '未上报前端版本的进程';
  return frontend.source === 'development'
    ? `源码开发预览（${frontend.root}）`
    : `产品包前端（${frontend.root}，${frontend.identity.slice('package:'.length, 'package:'.length + 12)}）`;
}

/** Refuse reuse instead of silently serving a frontend the caller did not select. */
export function assertFrontendReusable(requested: RuntimeFrontend, current: RuntimeFrontend | undefined): void {
  if (current?.identity === requested.identity) return;
  throw new Error(`运行环境已被另一个前端版本占用：当前为${describeFrontend(current)}，本次选择${describeFrontend(requested)}。`
    + '已保留原进程和其中的工作；如需切换，请先运行 xunjie stop，再启动所选前端。');
}
