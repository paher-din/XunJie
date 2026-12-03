import { writeFile } from 'node:fs/promises';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api.js';
import { LIMITS, type IndexPage } from './protocol.js';

export async function readNativeLayer(page: PDFPageProxy, measureBody = false) {
  const viewport = page.getViewport({ scale: 1 });
  const reader = page.streamTextContent().getReader();
  const parts: string[] = [];
  let bytes = 0, body = false;
  try {
    for (; ;) {
      const next = await reader.read();
      if (next.done) break;
      for (const item of next.value.items) {
        if (!('str' in item)) continue;
        const text = item.str + (item.hasEOL ? '\n' : ' ');
        bytes += Buffer.byteLength(text);
        if (bytes > LIMITS.text) { await reader.cancel(); return null; }
        parts.push(text);
        if (measureBody && !body) {
          const [, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
          body = y! > viewport.height * 0.1 && y! < viewport.height * 0.91 && /[\p{L}\p{N}]/u.test(item.str);
        }
      }
    }
  } finally { reader.releaseLock(); }
  return { text: parts.join('').trim(), body };
}

/** PDF images occupy a unit square in the current transformation matrix. Include nested form transforms. */
async function hasLargeImage(page: PDFPageProxy) {
  const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { fnArray, argsArray } = await page.getOperatorList();
  const [x0, y0, x1, y1] = page.view as [number, number, number, number];
  const area = Math.abs((x1 - x0) * (y1 - y0));
  let determinant = 1, painted = 0;
  const stack: number[] = [];
  const scale = (m: number[]) => Math.abs(m[0]! * m[3]! - m[1]! * m[2]!);
  for (const [i, op] of fnArray.entries()) {
    const args = argsArray[i];
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
      stack.push(determinant);
      if (op === OPS.paintFormXObjectBegin && args?.[0]) determinant *= scale(args[0]);
    } else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) determinant = stack.pop() ?? 1;
    else if (op === OPS.transform) determinant *= scale(args);
    else if (op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject || op === OPS.paintImageMaskXObject) painted += determinant;
    else if (op === OPS.paintImageXObjectRepeat) painted += determinant * Math.abs(args[1] * args[2]) * args[3].length / 2;
    if (painted >= area * 0.35) return true;
  }
  return false;
}

export async function indexPage(document: PDFDocumentProxy, number: number, imagePath?: string, forceOcr = false): Promise<IndexPage> {
  const page = await document.getPage(number);
  try {
    const viewport = page.getViewport({ scale: 1 });
    if (![viewport.width, viewport.height].every(n => Number.isFinite(n) && n > 0)) return { state: 'failed', detail: 'geometry' };
    const native = forceOcr ? { text: '', body: false } : await readNativeLayer(page, true);
    if (!native) return { state: 'limit', detail: 'native-text-limit' };
    const needsOcr = !native.body || /^[\s\d\-–/]+$/u.test(native.text) || await hasLargeImage(page).catch(() => true);
    if (imagePath && needsOcr) {
      const { createCanvas } = await import('@napi-rs/canvas');
      const scaled = page.getViewport({ scale: 2048 / Math.max(viewport.width, viewport.height) });
      const canvas = createCanvas(Math.max(1, Math.min(2048, Math.ceil(scaled.width))), Math.max(1, Math.min(2048, Math.ceil(scaled.height))));
      try {
        await page.render({
          canvas: canvas as unknown as Parameters<PDFPageProxy['render']>[0]['canvas'],
          viewport: scaled, background: 'rgb(255,255,255)'
        }).promise;
        const png = await canvas.encode('png');
        if (png.length > 16 * 1024 * 1024) return { state: 'limit', detail: 'bitmap-limit' };
        await writeFile(imagePath, png, { flag: 'wx', mode: 0o600 });
      } finally { canvas.width = 1; canvas.height = 1; }
    }
    return { page: number, state: 'ready', nativeText: native.text, needsOcr };
  } catch (error) {
    const limited = error instanceof Error && error.message.includes('Image exceeded maximum allowed size');
    return { state: limited ? 'limit' : 'failed', detail: limited ? 'source-image-limit' : 'page-extraction' };
  } finally { page.cleanup(); }
}
