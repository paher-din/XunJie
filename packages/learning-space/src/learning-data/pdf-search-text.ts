import type { IndexedPdfResult } from '@xunjie/contracts/personal-materials';

/** Coordinates always refer to the original UTF-16 text of the returned excerpt. */
export function pdfPageHit(page: number, query: string, native: string, ocr = ''): IndexedPdfResult['hits'][number] | undefined {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  let hit: IndexedPdfResult['hits'][number] | undefined;
  for (const [origin, text] of [['native', native], ['ocr', ocr]] as const) {
    for (const match of text.matchAll(pattern)) {
      if (hit) { hit.occurrences++; continue; }
      const start = match.index, end = start + match[0].length;
      hit = { page, origin, start, end, occurrences: 1,
        excerpt: text.slice(Math.max(0, start - 64), end + 96).replace(/\s+/gu, ' ').trim() };
    }
  }
  return hit;
}
