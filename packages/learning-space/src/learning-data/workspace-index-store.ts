import { randomUUID } from 'node:crypto';
import type { Migration, OwnedStorage } from '@xunjie/storage';
import type { IndexPassage } from '@xunjie/contracts/workspace-material-index';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { ENGINE } from '../pdf-engine/protocol.js';

export const workspaceIndexMigration: Migration = { version: 43, formerVersion: 42, name: 'workspace-material-embeddings', sql: `
  CREATE TABLE workspace_index_documents (
    scope text NOT NULL, model text NOT NULL, source text NOT NULL, complete boolean NOT NULL DEFAULT false,
    PRIMARY KEY(scope,model,source));
  CREATE TABLE workspace_index_chunks (
    scope text NOT NULL, model text NOT NULL, source text NOT NULL, ordinal integer NOT NULL,
    passage jsonb NOT NULL, embedding real[] NOT NULL CHECK (cardinality(embedding)=1024),
    PRIMARY KEY(scope,model,source,ordinal),
    FOREIGN KEY(scope,model,source) REFERENCES workspace_index_documents ON DELETE CASCADE);
` };

export function workspaceIndexStore(storage: OwnedStorage) {
  async function ocrPages(who: SpaceIdentity, sha: string, model: string) {
    const subject = [who.environmentId, who.spaceId, who.principalId, who.kind].join('/');
    const { rows } = await storage.read<{ page: number; ocr_text: string }>(
      'SELECT page,ocr_text FROM pdf_index_ocr WHERE subject=$1 AND sha=$2 AND extractor=$3 AND model=$4 AND reason IS NULL',
      [subject, sha, ENGINE + '/page-index-v1', model]);
    return new Map(rows.map(row => [row.page, row.ocr_text]));
  }
  async function inventory(scope: string, model: string) {
    const result = await storage.read<{ source: string; model: string; complete: boolean }>(
      'SELECT source,model,complete FROM workspace_index_documents WHERE scope=$1', [scope]);
    return { complete: new Set(result.rows.filter(row => row.model === model && row.complete).map(row => row.source)), all: result.rows };
  }
  async function prune(scope: string, model: string, keys: string[]) {
    await storage.request({ requestId: 'index-prune:' + randomUUID(), fingerprint: scope }, async tx => {
      await tx.query('DELETE FROM workspace_index_documents WHERE scope=$1 AND (model<>$2 OR NOT (source=ANY($3::text[])))', [scope, model, keys]);
      return null;
    });
  }
  async function checkpoint(scope: string, model: string, source: string, start: number,
    chunks: { passage: IndexPassage; vector: number[] }[], complete: boolean) {
    await storage.request({ requestId: 'index-write:' + randomUUID(), fingerprint: source }, async tx => {
      await tx.query(`INSERT INTO workspace_index_documents(scope,model,source,complete) VALUES($1,$2,$3,$4)
        ON CONFLICT(scope,model,source) DO UPDATE SET complete=workspace_index_documents.complete OR excluded.complete`,
      [scope, model, source, complete]);
      for (const [i, chunk] of chunks.entries())
        await tx.query(`INSERT INTO workspace_index_chunks(scope,model,source,ordinal,passage,embedding)
          VALUES($1,$2,$3,$4,$5,$6::real[]) ON CONFLICT DO NOTHING`, [scope, model, source, start + i, chunk.passage, chunk.vector]);
      return null;
    });
  }
  async function next(scope: string, model: string, source: string) {
    const { rows } = await storage.read<{ next: number }>(`SELECT coalesce(max(ordinal)+1,0) AS next
      FROM workspace_index_chunks WHERE scope=$1 AND model=$2 AND source=$3`, [scope, model, source]);
    return rows[0]!.next;
  }
  async function nearest(scope: string, model: string, sources: string[], query: number[]) {
    const { rows } = await storage.read<{ source: string; passage: IndexPassage; score: number }>(`
      SELECT source,passage,(SELECT sum(a::double precision*b) FROM unnest(embedding,$4::real[]) v(a,b)) AS score
      FROM workspace_index_chunks WHERE scope=$1 AND model=$2 AND source=ANY($3::text[])
      ORDER BY score DESC,source,ordinal LIMIT 3`, [scope, model, sources, query]);
    return rows;
  }
  return { inventory, prune, checkpoint, next, nearest, ocrPages };
}
