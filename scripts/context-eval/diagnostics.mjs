// Read only sanitized terminal facts from this harness's disposable databases.
// The model credential and PostgreSQL password never leave process memory.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { resolveCredential } from '@xunjie/product-runtime';

const out = resolve(process.argv[2]);
const records = new Map();
try { for (const r of JSON.parse(await readFile(out, 'utf8')).attempts) records.set(r.attemptId, r); } catch {}
const category = value => typeof value === 'string' && /^[a-z0-9-]{1,100}$/i.test(value) ? value : null;
async function sample() {
  for (const name of (await readdir(tmpdir())).filter(name => name.startsWith('xj-context-eval-'))) {
    let client;
    try {
      const root = join(tmpdir(), name, 'runtime');
      const { binding } = JSON.parse(await readFile(join(root, 'database.json'), 'utf8'));
      const password = await resolveCredential(root, binding.credentialRef);
      client = new pg.Client({ host: binding.host, port: binding.port, database: binding.database, user: binding.user,
        password, connectionTimeoutMillis: 1000, statement_timeout: 1000 });
      await client.connect();
      const { rows: tables } = await client.query("SELECT table_schema, table_name FROM information_schema.tables WHERE table_name IN ('model_attempts','agent_attempts') AND table_schema NOT IN ('pg_catalog','information_schema')");
      for (const table of tables) {
        const ident = s => '"' + s.replaceAll('"', '""') + '"';
        const { rows } = await client.query(`SELECT body->>'attemptId' AS id, body->>'state' AS state,
          body->>'reason' AS reason, body->'segment'->>'sessionId' AS session,
          body->'upstream'->>'httpStatus' AS status, body->>'physicalRequestEnded' AS ended
          FROM ${ident(table.table_schema)}.${ident(table.table_name)}`);
        for (const row of rows) if (row.id && row.ended === 'true') records.set(row.id, {
          attemptId: row.id, sessionId: row.session, state: category(row.state), gatewayReason: category(row.reason),
          httpStatus: /^\d{3}$/.test(row.status ?? '') ? Number(row.status) : null,
        });
      }
    } catch { /* A fixture can finish and remove its database while sampling. */ }
    finally { await client?.end().catch(() => {}); }
  }
  await writeFile(out, JSON.stringify({ collectedAt: new Date().toISOString(), attempts: [...records.values()] }, null, 2) + '\n', { mode: 0o600 });
  console.log('sanitized attempts', records.size);
}
const stop = Date.now() + (process.argv.includes('--watch') ? 900000 : 0);
do { await sample(); if (Date.now() < stop) await sleep(5000); } while (Date.now() < stop);
