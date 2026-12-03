import { randomUUID } from 'node:crypto';
import type { Migration, OwnedStorage } from '@xunjie/storage';

/** Derived device data. The chat owner retains all message text and authorizes every hit. */
export const workspaceHistoryIndexMigration: Migration = { version: 42, formerVersion: 41, name: 'workspace-conversation-embeddings', sql: `
  CREATE TABLE workspace_history_heads (
    scope text PRIMARY KEY, model text NOT NULL, cursor bigint NOT NULL, indexed_ticket uuid
  );
  CREATE TABLE workspace_history_exits (scope text PRIMARY KEY, ticket uuid NOT NULL);
  CREATE TABLE workspace_history_vectors (
    scope text NOT NULL REFERENCES workspace_history_heads ON DELETE CASCADE,
    digest text NOT NULL, embedding real[] NOT NULL CHECK (cardinality(embedding) = 1024),
    PRIMARY KEY (scope, digest)
  );
` };

export function createWorkspaceHistoryIndex(storage: OwnedStorage) {
  return {
    async leave(scope: string) {
      const ticket = randomUUID();
      await storage.request({ requestId: ticket, fingerprint: scope }, async tx => {
        await tx.query(`INSERT INTO workspace_history_exits VALUES($1,$2)
          ON CONFLICT(scope) DO UPDATE SET ticket=excluded.ticket`, [scope, ticket]);
        return null;
      });
    },
    async pending(model?: string) {
      const { rows } = await storage.read<{ scope: string; ticket: string }>(`
        SELECT e.scope,e.ticket FROM workspace_history_exits e LEFT JOIN workspace_history_heads h USING(scope)
        WHERE h.indexed_ticket IS DISTINCT FROM e.ticket OR ($1::text IS NOT NULL AND h.model <> $1)`, [model ?? null]);
      return new Map(rows.map(row => [row.scope, row.ticket]));
    },
    async finish(scope: string, ticket: string, model: string | null) {
      await storage.request({ requestId: randomUUID(), fingerprint: scope }, async tx => {
        if (model) {
          await tx.query(`UPDATE workspace_history_heads SET indexed_ticket=$2 WHERE scope=$1 AND model=$3
            AND EXISTS (SELECT 1 FROM workspace_history_exits WHERE scope=$1 AND ticket=$2)`, [scope, ticket, model]);
        } else {
          const removed = await tx.query('DELETE FROM workspace_history_exits WHERE scope=$1 AND ticket=$2 RETURNING scope', [scope, ticket]);
          if (removed.rows.length) await tx.query('DELETE FROM workspace_history_heads WHERE scope=$1', [scope]);
        }
        return null;
      });
    },
    async heads(scopes: string[], model: string) {
      const { rows } = await storage.read<{ scope: string; cursor: string }>(
        'SELECT scope,cursor FROM workspace_history_heads WHERE scope=ANY($1) AND model=$2', [scopes, model]);
      return new Map(rows.map(row => [row.scope, Number(row.cursor)]));
    },
    async digests(scope: string, model: string) {
      const { rows } = await storage.read<{ digest: string }>(`
        SELECT digest FROM workspace_history_vectors JOIN workspace_history_heads USING(scope)
        WHERE scope=$1 AND model=$2`, [scope, model]);
      return new Set(rows.map(row => row.digest));
    },
    async replace(scope: string, model: string, cursor: number, digests: string[], added: Map<string, number[]>) {
      await storage.request({ requestId: randomUUID(), fingerprint: scope }, async tx => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['workspace-history:' + scope]);
        const { rows: [head] } = await tx.query('SELECT model,cursor FROM workspace_history_heads WHERE scope=$1', [scope]);
        if (head && Number(head.cursor) > cursor) return null;
        if (head && head.model !== model) await tx.query('DELETE FROM workspace_history_heads WHERE scope=$1', [scope]);
        await tx.query(`INSERT INTO workspace_history_heads(scope,model,cursor) VALUES($1,$2,$3)
          ON CONFLICT(scope) DO UPDATE SET model=excluded.model,cursor=excluded.cursor`, [scope, model, cursor]);
        await tx.query('DELETE FROM workspace_history_vectors WHERE scope=$1 AND NOT (digest=ANY($2))', [scope, digests]);
        for (const [digest, embedding] of added) await tx.query(`INSERT INTO workspace_history_vectors VALUES($1,$2,$3)
          ON CONFLICT(scope,digest) DO NOTHING`, [scope, digest, embedding]);
        return null;
      });
    },
    async rank(scopes: string[], model: string, query: number[], offset: number, limit: number) {
      const { rows } = await storage.read<{ scope: string; digest: string; score: number }>(`
        SELECT scope,digest,(SELECT sum(a::float8*b) FROM unnest(embedding,$3::real[]) v(a,b)) AS score
        FROM workspace_history_vectors JOIN workspace_history_heads USING(scope)
        WHERE scope=ANY($1) AND model=$2 ORDER BY score DESC,scope,digest LIMIT $4 OFFSET $5`,
      [scopes, model, query, limit, offset]);
      return rows;
    },
  };
}
