import { createHash, randomUUID } from 'node:crypto';
import { StorageError, type OwnedStorage, type OwnedTransaction } from '@xunjie/storage';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { MaterialScope } from '@xunjie/contracts/session-materials';
import { pdfPageHit } from './pdf-search-text.js';
import type { IndexedPdfResult } from '@xunjie/contracts/personal-materials';
import { ENGINE } from '../pdf-engine/protocol.js';
import { createMaterialScopeAccess, materialScopeId, type MaterialScopeOptions } from './session-materials.js';

const extractor = ENGINE + '/page-index-v1';
export const pdfIndexSubject = (i: SpaceIdentity) => [i.environmentId, i.spaceId, i.principalId, i.kind].join('/');
export type IndexScope = { identity: SpaceIdentity; scope: MaterialScope };
interface Source extends Record<string, unknown> { source: string; sha: string; bytes: string; original: string | null; title: string }
export interface PageTask extends Source { stage: 'inspect' | 'native' | 'ocr'; page: number }
export type IndexedOutput = { stage: 'inspect'; pages: number; reason?: string }
  | { stage: 'native'; text: string; candidate: boolean; reason?: string }
  | { stage: 'ocr'; text: string; model: string; reason?: string };
const retryable = "('failed','timeout','engine-error')";
const sourceColumns = 'v.subject=$1 AND v.scope_kind=$2 AND v.scope_id=$3';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const args = (c: IndexScope) => [pdfIndexSubject(c.identity), c.scope.kind, materialScopeId(c.scope)];

export function createPdfIndexStore(storage: OwnedStorage, host: MaterialScopeOptions) {
  const access = createMaterialScopeAccess(storage, host);
  async function authorize(c: IndexScope) {
    const p = await access.open(c.identity, c.scope);
    if (p.activity?.purpose === 'preview' || p.session?.scenario === 'teacher-assistant') throw new StorageError('forbidden');
  }
  async function next(c: IndexScope, model: string | null, preferred: string | undefined, skipped: string[]) {
    await authorize(c);
    const { rows } = await storage.read<PageTask>(`SELECT v.*,j.stage,j.page FROM pdf_index_sources v
      LEFT JOIN pdf_index_files f ON f.subject=v.subject AND f.sha=v.sha AND f.extractor=$4
      CROSS JOIN LATERAL (
        SELECT 'inspect' AS stage,0 AS page,0 AS priority WHERE f.sha IS NULL OR f.reason IN `+ retryable + ` AND f.attempts<2
        UNION ALL
        (SELECT 'native',n,1 FROM generate_series(1,f.pages) n LEFT JOIN pdf_index_pages p
          ON (p.subject,p.sha,p.extractor,p.page)=(f.subject,f.sha,f.extractor,n)
          WHERE p.page IS NULL OR p.reason IN `+ retryable + ` AND p.attempts<2 ORDER BY n LIMIT 1)
        UNION ALL
        (SELECT 'ocr',p.page,2 FROM pdf_index_pages p LEFT JOIN pdf_index_ocr o
          ON (o.subject,o.sha,o.extractor,o.page,o.model)=(p.subject,p.sha,p.extractor,p.page,$5::text)
          WHERE $5 IS NOT NULL AND (p.subject,p.sha,p.extractor)=(f.subject,f.sha,f.extractor) AND p.needs_ocr AND p.reason IS NULL
          AND (o.page IS NULL OR o.reason IN `+ retryable + ` AND o.attempts<2) ORDER BY p.page LIMIT 1)
      ) j WHERE `+ sourceColumns + ` AND v.original IS NOT NULL AND NOT(v.source=ANY($7::text[]))
      ORDER BY (v.source IS DISTINCT FROM $6),j.priority,j.page,v.source LIMIT 1`,
      [...args(c), extractor, model, preferred ?? null, skipped]);
    return rows[0];
  }
  async function original(s: Source) {
    if (!s.original) throw new StorageError('unavailable');
    const bytes = await storage.readResource(s.original);
    if (bytes.byteLength !== Number(s.bytes) || sha(bytes) !== s.sha) throw new StorageError('corrupt');
    return bytes;
  }
  async function lockSource(tx: OwnedTransaction, c: IndexScope, s: Source) {
    await access.lock(tx, c.identity, c.scope);
    const [kind, id, material] = s.source.split('/');
    if (kind === 'document') await tx.query('SELECT 1 FROM pdf_documents WHERE document_id=$1 FOR SHARE', [id]);
    else await tx.query(`SELECT 1 FROM study_copy_sources h JOIN study_copy_cache r ON r.scope_key=h.scope_key
      JOIN study_copy_cache m ON m.scope_key=h.scope_key WHERE h.activity_id=$1 AND r.cache_key=$2 AND m.cache_key=$3 FOR SHARE OF h,r,m`,
      [materialScopeId(c.scope), 'releases/' + id, 'releases/' + id + '/materials/' + material]);
    const v = await tx.query('SELECT 1 FROM pdf_index_sources v WHERE ' + sourceColumns +
      ' AND v.source=$4 AND v.sha=$5 AND v.original=$6', [...args(c), s.source, s.sha, s.original]);
    if (!v.rowCount) throw new StorageError('missing');
  }
  async function commit(c: IndexScope, s: PageTask, result: IndexedOutput, signal: AbortSignal) {
    await authorize(c);
    signal.throwIfAborted();
    // Every effect checks the live binding. A previous remove/reimport must be able to rebuild the same digest.
    await storage.request({ requestId: 'pdf-index:' + randomUUID(), fingerprint: s.sha }, async tx => {
      await lockSource(tx, c, s);
      signal.throwIfAborted();
      const key = [pdfIndexSubject(c.identity), s.sha, extractor];
      const reason = result.reason ?? null;
      if (result.stage === 'inspect') {
        await tx.query(`INSERT INTO pdf_index_files(subject,sha,extractor,pages,reason) VALUES($1,$2,$3,$4,$5)
          ON CONFLICT(subject,sha,extractor) DO UPDATE SET pages=excluded.pages,reason=excluded.reason,attempts=pdf_index_files.attempts+1
          WHERE pdf_index_files.reason IS NOT NULL`, [...key, result.pages, reason]);
      } else if (result.stage === 'native') {
        await tx.query(`INSERT INTO pdf_index_pages(subject,sha,extractor,page,native_text,needs_ocr,reason) VALUES($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT(subject,sha,extractor,page) DO UPDATE SET native_text=excluded.native_text,needs_ocr=excluded.needs_ocr,
          reason=excluded.reason,attempts=pdf_index_pages.attempts+1 WHERE pdf_index_pages.reason IS NOT NULL`,
          [...key, s.page, result.text, result.candidate, reason]);
      } else {
        await tx.query(`INSERT INTO pdf_index_ocr(subject,sha,extractor,page,model,ocr_text,reason) VALUES($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT(subject,sha,extractor,page,model) DO UPDATE SET ocr_text=excluded.ocr_text,reason=excluded.reason,
          attempts=pdf_index_ocr.attempts+1 WHERE pdf_index_ocr.reason IS NOT NULL`, [...key, s.page, result.model, result.text, reason]);
        // First installation publishes pages immediately. An upgrade publishes its complete generation atomically.
        if (!reason) await tx.query(`UPDATE pdf_index_files f SET active_model=$4 WHERE (subject,sha,extractor)=($1,$2,$3)
          AND (active_model IS NULL OR active_model<>$4 AND NOT EXISTS(SELECT 1 FROM generate_series(1,f.pages) n
            LEFT JOIN pdf_index_pages p ON (p.subject,p.sha,p.extractor,p.page)=($1,$2,$3,n)
            LEFT JOIN pdf_index_ocr o ON (o.subject,o.sha,o.extractor,o.page,o.model)=($1,$2,$3,n,$4)
            WHERE p.page IS NULL OR p.needs_ocr AND (o.page IS NULL OR o.reason IS NOT NULL)))`, [...key, result.model]);
        if (!reason) await tx.query(`DELETE FROM pdf_index_ocr o USING pdf_index_files f WHERE
          (f.subject,f.sha,f.extractor)=($1,$2,$3) AND (o.subject,o.sha,o.extractor)=(f.subject,f.sha,f.extractor)
          AND f.active_model=$4 AND o.model<>$4`, [...key, result.model]);
      }
      signal.throwIfAborted();
      return null;
    });
  }

  async function lookup(c: IndexScope, source: string, expectedSha: string, query: string, allowed?: readonly number[]): Promise<IndexedPdfResult> {
    await authorize(c);
    if (!query.trim() || query.length > 240) throw new StorageError('invalid');
    const params = [...args(c), source, expectedSha];
    const from = ' FROM pdf_index_sources v WHERE ' + sourceColumns + ' AND v.source=$4 AND v.sha=$5';
    const current = (await storage.read<Source>('SELECT v.*' + from, params)).rows[0];
    if (!current?.original) throw new StorageError('missing');
    await original(current);
    // Page restriction precedes both matching and coverage. A single snapshot pins the OCR generation.
    const { rows } = await storage.read<{ pages: number | null; page: number | null; file_error: string | null;
      complete: boolean; failed: boolean; chars: number; native_text: string; ocr_text: string }>(`SELECT f.pages, n.page, f.reason AS file_error,
      p.page IS NOT NULL AND p.reason IS NULL AND (NOT p.needs_ocr OR o.page IS NOT NULL AND o.reason IS NULL) AS complete,
      p.reason IS NOT NULL OR o.reason IS NOT NULL AS failed,
      length(coalesce(p.native_text,''))+length(coalesce(o.ocr_text,'')) AS chars,
      CASE WHEN strpos(lower(p.native_text),lower($8))>0 THEN p.native_text ELSE '' END AS native_text,
      CASE WHEN o.reason IS NULL AND strpos(lower(o.ocr_text),lower($8))>0 THEN o.ocr_text ELSE '' END AS ocr_text
      FROM pdf_index_sources v LEFT JOIN pdf_index_files f ON (f.subject,f.sha,f.extractor)=(v.subject,v.sha,$6)
      LEFT JOIN LATERAL (SELECT g AS page FROM generate_series(1,f.pages) g
        WHERE $9::int[] IS NULL OR g=ANY($9)) n ON true
      LEFT JOIN pdf_index_pages p ON (p.subject,p.sha,p.extractor,p.page)=(f.subject,f.sha,f.extractor,n.page)
      LEFT JOIN pdf_index_ocr o ON (o.subject,o.sha,o.extractor,o.page,o.model)=(p.subject,p.sha,p.extractor,p.page,f.active_model)
      WHERE ` + sourceColumns + ` AND v.source=$4 AND v.sha=$5 AND v.original=$7 ORDER BY n.page`,
      [...params, extractor, current.original, query, allowed ?? null]);
    await authorize(c);
    if (!rows.length || !(await storage.read('SELECT 1' + from + ' AND v.original=$6', [...params, current.original])).rowCount)
      throw new StorageError('missing');
    if (rows[0]!.file_error) throw new StorageError('unavailable');
    const totalPages = allowed ? new Set(allowed).size : rows[0]!.pages;
    const pages = rows.filter(row => row.page !== null);
    const completedPages = pages.filter(row => row.complete).length, failedPages = pages.filter(row => row.failed).length;
    const searchedPages = pages.filter(row => row.complete || row.chars > 0).length;
    const hits = pages.flatMap(row => pdfPageHit(row.page!, query, row.native_text, row.ocr_text) ?? []);
    return { hits, ...(allowed ? { searchablePageNumbers: pages.filter(row => row.complete || row.chars > 0).map(row => row.page!) } : {}), searchedChars: pages.reduce((n, row) => n + row.chars, 0),
      coverage: { totalPages, searchedPages, completedPages, failedPages,
        pendingPages: totalPages === null ? null : Math.max(0, totalPages - completedPages - failedPages) } };
  }
  async function find(c: IndexScope, source: string, expectedSha: string, query: string) {
    return (await lookup(c, source, expectedSha, query)).hits.map(({ page, origin, excerpt }) => ({ page, origin, excerpt }));
  }
  async function coverage(c: IndexScope, source: string, expectedSha: string, model: string | null) {
    await authorize(c);
    const { rows: [row] } = await storage.read<{
      original: string | null; pages: number | null; reason: string | null;
      complete: number; failed: number; candidates: number; native: number; ocr: number
    }>(`SELECT v.original,f.pages,f.reason,
      count(p.page) FILTER(WHERE p.reason IS NULL AND (NOT p.needs_ocr OR o.page IS NOT NULL AND o.reason IS NULL))::int AS complete,
      count(p.page) FILTER(WHERE p.reason IS NOT NULL OR o.reason IS NOT NULL)::int AS failed,
      count(p.page) FILTER(WHERE p.needs_ocr AND o.page IS NULL)::int AS candidates,
      count(p.page) FILTER(WHERE p.native_text<>'')::int AS native,
      count(o.page) FILTER(WHERE o.reason IS NULL)::int AS ocr
      FROM pdf_index_sources v LEFT JOIN pdf_index_files f ON (f.subject,f.sha,f.extractor)=(v.subject,v.sha,$6)
      LEFT JOIN pdf_index_pages p ON (p.subject,p.sha,p.extractor)=(f.subject,f.sha,f.extractor)
      LEFT JOIN pdf_index_ocr o ON (o.subject,o.sha,o.extractor,o.page,o.model)=(p.subject,p.sha,p.extractor,p.page,coalesce(f.active_model,$7))
      WHERE `+ sourceColumns + ` AND v.source=$4 AND v.sha=$5 GROUP BY v.original,f.pages,f.reason`,
      [...args(c), source, expectedSha, extractor, model]);
    if (!row) throw new StorageError('missing');
    const state = !row.original ? 'waiting-original' : row.reason ? 'failed' : row.pages === null ? 'queued'
      : row.complete === row.pages ? 'complete' : row.failed && row.complete + row.failed === row.pages ? 'partial'
        : row.candidates && !model ? 'waiting-component' : 'queued';
    return {
      state, totalPages: row.pages, completedPages: row.complete, failedPages: row.failed, nativeTextPages: row.native,
      ocrPages: row.ocr, pendingPages: row.pages === null ? null : row.pages - row.complete - row.failed, reason: row.reason
    };
  }
  async function forget(identity: SpaceIdentity) {
    const owner = pdfIndexSubject(identity);
    await storage.request({ requestId: 'pdf-index-forget:' + randomUUID(), fingerprint: owner }, async tx => {
      await tx.query('DELETE FROM pdf_index_files WHERE subject=$1', [owner]);
      return null;
    });
  }
  return { next, original, commit, find, lookup, forget, coverage };
}
