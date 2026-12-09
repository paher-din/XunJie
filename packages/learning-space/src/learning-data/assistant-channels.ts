import { z } from 'zod';
import { createHash } from 'node:crypto';
import { StorageError, type Migration, type OwnedStorage } from '@xunjie/storage';
import { assistantChannelBindingSchema, assistantChannelKindSchema,
  type AssistantChannelBinding, type AssistantChannelKind } from '@xunjie/contracts/assistant-channels';
import { spaceIdentitySchema, type SpaceIdentity } from '@xunjie/contracts/spaces';

export const assistantChannelMigration: Migration = { version: 45, name: 'assistant-channels-and-scheduled-tasks', sql: `
  CREATE TABLE assistant_channel_bindings (
    binding_id uuid PRIMARY KEY,
    space_environment_id uuid NOT NULL, space_id uuid NOT NULL, principal_id uuid NOT NULL,
    identity_kind text NOT NULL CHECK (identity_kind IN ('personal','school')),
    kind text NOT NULL CHECK (kind IN ('wechat','feishu')),
    account_key text NOT NULL, account_name text NOT NULL,
    state text NOT NULL CHECK (state IN ('connected','unbound')),
    session_id uuid NOT NULL,
    credentials jsonb NOT NULL,
    notice text,
    connected_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, unbound_at timestamptz,
    UNIQUE (space_environment_id, space_id, principal_id, identity_kind, kind)
  );
  CREATE TABLE scheduled_tasks (
    task_id uuid PRIMARY KEY,
    space_environment_id uuid NOT NULL, space_id uuid NOT NULL, principal_id uuid NOT NULL,
    identity_kind text NOT NULL CHECK (identity_kind IN ('personal','school')),
    signature text NOT NULL, name text NOT NULL,
    schedule jsonb, trigger jsonb, target jsonb NOT NULL,
    standing_session_id uuid,
    paused boolean NOT NULL DEFAULT false, paused_reason text,
    next_run_at timestamptz,
    watermark jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
    UNIQUE (space_environment_id, space_id, principal_id, identity_kind, signature)
  );
  CREATE INDEX scheduled_tasks_due ON scheduled_tasks(next_run_at) WHERE NOT paused;
  CREATE TABLE scheduled_task_runs (
    run_id uuid PRIMARY KEY,
    task_id uuid NOT NULL REFERENCES scheduled_tasks(task_id) ON DELETE CASCADE,
    space_environment_id uuid NOT NULL, space_id uuid NOT NULL, principal_id uuid NOT NULL,
    identity_kind text NOT NULL CHECK (identity_kind IN ('personal','school')),
    reason text NOT NULL CHECK (reason IN ('schedule','manual','inbox','deadline')),
    scheduled_for timestamptz NOT NULL, session_id uuid NOT NULL,
    state text NOT NULL CHECK (state IN ('waiting','running','completed','failed','missed','skipped')),
    delivery text NOT NULL DEFAULT 'none' CHECK (delivery IN ('none','sent','pending','failed')),
    note text,
    started_at timestamptz, finished_at timestamptz
  );
  CREATE INDEX scheduled_task_runs_by_task ON scheduled_task_runs(task_id, scheduled_for DESC);
  CREATE TABLE assistant_channel_outbox (
    outbox_id uuid PRIMARY KEY,
    binding_id uuid NOT NULL REFERENCES assistant_channel_bindings(binding_id) ON DELETE CASCADE,
    session_id uuid NOT NULL,
    space_environment_id uuid NOT NULL, space_id uuid NOT NULL, principal_id uuid NOT NULL,
    identity_kind text NOT NULL CHECK (identity_kind IN ('personal','school')),
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 100000),
    state text NOT NULL CHECK (state IN ('pending','sent')),
    note text, created_at timestamptz NOT NULL, sent_at timestamptz
  );
  CREATE INDEX assistant_channel_outbox_pending ON assistant_channel_outbox(binding_id) WHERE state='pending';
` };

/**
 * A queued channel reply can now be tied to the scheduled-task run that produced it.
 * `failed` is terminal: the binding changed account, session, or was unbound before
 * the queued body could reach the person it was written for.
 */
export const assistantChannelOutboxMigration: Migration = { version: 46, name: 'channel-outbox-delivery-link', sql: `
  ALTER TABLE assistant_channel_outbox DROP CONSTRAINT assistant_channel_outbox_state_check;
  ALTER TABLE assistant_channel_outbox ADD CONSTRAINT assistant_channel_outbox_state_check
    CHECK (state IN ('pending','sent','failed'));
  ALTER TABLE assistant_channel_outbox ADD COLUMN run_id uuid
    REFERENCES scheduled_task_runs(run_id) ON DELETE CASCADE;
  CREATE INDEX assistant_channel_outbox_run ON assistant_channel_outbox(run_id) WHERE state='pending';
` };

/** Credentials live only in this local table; the wire shape never carries them. */
const credentialsSchema = z.record(z.string(), z.json());
export type ChannelCredentials = z.infer<typeof credentialsSchema>;

export interface StoredChannelBinding extends AssistantChannelBinding {
  /** The external account identity, used to decide whether a rebind is the same account. */
  accountKey: string;
  credentials: ChannelCredentials;
}

export interface TaskWatermark {
  /** The newest inbox event already consumed, so the next tick only sees later events. */
  lastEventAt: string | null;
  /** The last deadline already announced; a changed deadline has a new key and fires again. */
  lastDeadline: { key: string; at: string } | null;
}

export interface StoredScheduledTask {
  taskId: string;
  identity: SpaceIdentity;
  name: string;
  schedule: unknown;
  trigger: unknown;
  target: unknown;
  standingSessionId: string | null;
  paused: boolean;
  pausedReason: string | null;
  nextRunAt: string | null;
  watermark: TaskWatermark;
  createdAt: string;
  updatedAt: string;
}

const scope = (identity: SpaceIdentity) => [identity.environmentId, identity.spaceId, identity.principalId, identity.kind];
const now = () => new Date().toISOString();
const fingerprintOf = (value: unknown): string => createHash('sha256')
  .update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const iso = (value: unknown): string => value instanceof Date ? value.toISOString() : z.iso.datetime().parse(value);
const isoOrNull = (value: unknown): string | null => value === null || value === undefined ? null : iso(value);

function identityOf(row: Record<string, unknown>): SpaceIdentity {
  return spaceIdentitySchema.parse({
    environmentId: row.space_environment_id, spaceId: row.space_id, principalId: row.principal_id,
    kind: row.identity_kind,
    name: row.identity_kind === 'personal' ? '个人学习空间' : '学校教学空间',
  });
}

export function createAssistantChannels(storage: OwnedStorage) {
  function binding(row: Record<string, unknown>): StoredChannelBinding {
    const identity = identityOf(row);
    const parsed = assistantChannelBindingSchema.safeParse({
      bindingId: row.binding_id, identity, kind: row.kind, accountName: row.account_name, state: row.state,
      sessionId: row.session_id, connectedAt: iso(row.connected_at), updatedAt: iso(row.updated_at),
      unboundAt: isoOrNull(row.unbound_at), notice: row.notice ?? null,
    });
    const credentials = credentialsSchema.safeParse(row.credentials);
    if (!parsed.success || !credentials.success) throw new StorageError('corrupt');
    return { ...parsed.data, accountKey: String(row.account_key), credentials: credentials.data };
  }

  async function list(value: SpaceIdentity): Promise<AssistantChannelBinding[]> {
    const identity = spaceIdentitySchema.parse(value);
    const { rows } = await storage.read(`SELECT * FROM assistant_channel_bindings
      WHERE space_environment_id=$1 AND space_id=$2 AND principal_id=$3 AND identity_kind=$4 ORDER BY connected_at`,
    scope(identity));
    return rows.map(row => {
      const { credentials: _credentials, accountKey: _accountKey, ...publicBinding } = binding(row);
      return publicBinding;
    });
  }

  async function read(value: SpaceIdentity, kind: AssistantChannelKind): Promise<StoredChannelBinding | null> {
    const identity = spaceIdentitySchema.parse(value);
    const { rows: [row] } = await storage.read(`SELECT * FROM assistant_channel_bindings
      WHERE space_environment_id=$1 AND space_id=$2 AND principal_id=$3 AND identity_kind=$4 AND kind=$5`,
    [...scope(identity), assistantChannelKindSchema.parse(kind)]);
    if (!row) return null;
    const stored = binding(row);
    if (stored.identity.principalId !== identity.principalId) throw new StorageError('forbidden');
    return stored;
  }

  /**
   * The same row is reused for a kind, so rebinding replaces the account in place.
   * A different account is only allowed after the previous conversation was archived or deleted.
   */
  async function attach(value: SpaceIdentity, input: {
    bindingId: string; kind: AssistantChannelKind; accountKey: string; accountName: string;
    sessionId: string; credentials: ChannelCredentials;
  }): Promise<StoredChannelBinding> {
    const identity = spaceIdentitySchema.parse(value);
    const at = now();
    await storage.request({ requestId: `assistant-channel-attach:${input.bindingId}:${at}`, fingerprint: fingerprintOf(input) }, async tx => {
      await tx.query(`INSERT INTO assistant_channel_bindings (binding_id,space_environment_id,space_id,principal_id,
        identity_kind,kind,account_key,account_name,state,session_id,credentials,notice,connected_at,updated_at,unbound_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'connected',$9,$10,NULL,$11,$11,NULL)
        ON CONFLICT (space_environment_id,space_id,principal_id,identity_kind,kind) DO UPDATE SET
          account_key=EXCLUDED.account_key, account_name=EXCLUDED.account_name, state='connected',
          session_id=EXCLUDED.session_id, credentials=EXCLUDED.credentials, notice=NULL,
          connected_at=EXCLUDED.connected_at, updated_at=EXCLUDED.updated_at, unbound_at=NULL`,
      [input.bindingId, ...scope(identity), input.kind, input.accountKey, input.accountName,
        input.sessionId, JSON.stringify(input.credentials), at]);
      return null;
    });
    const stored = await read(identity, input.kind);
    if (!stored) throw new StorageError('corrupt');
    return stored;
  }

  async function update(value: SpaceIdentity, bindingId: string, change: {
    credentials?: ChannelCredentials; accountName?: string; sessionId?: string;
    state?: 'connected' | 'unbound'; notice?: string | null;
  }): Promise<StoredChannelBinding> {
    const identity = spaceIdentitySchema.parse(value);
    const current = await readById(identity, bindingId);
    if (!current) throw new StorageError('missing');
    const at = now();
    await storage.request({ requestId: `assistant-channel-update:${bindingId}:${at}`, fingerprint: fingerprintOf(change) }, async tx => {
      await tx.query(`UPDATE assistant_channel_bindings SET credentials=$2,account_name=$3,session_id=$4,state=$5,
        notice=$6,updated_at=$7,unbound_at=$8 WHERE binding_id=$1`, [bindingId,
        JSON.stringify(change.credentials ?? current.credentials), change.accountName ?? current.accountName,
        change.sessionId ?? current.sessionId, change.state ?? current.state,
        change.notice === undefined ? current.notice : change.notice, at,
        (change.state ?? current.state) === 'unbound' ? at : null]);
      return null;
    });
    const stored = await readById(identity, bindingId);
    if (!stored) throw new StorageError('corrupt');
    return stored;
  }

  async function readById(identity: SpaceIdentity, bindingId: string): Promise<StoredChannelBinding | null> {
    const { rows: [row] } = await storage.read(`SELECT * FROM assistant_channel_bindings WHERE binding_id=$1
      AND space_environment_id=$2 AND space_id=$3 AND principal_id=$4 AND identity_kind=$5`,
    [bindingId, ...scope(identity)]);
    return row ? binding(row) : null;
  }

  /** The bound conversation was replaced (archived or deleted); the binding keeps running on the new one. */
  async function replaceSession(value: SpaceIdentity, bindingId: string, sessionId: string): Promise<void> {
    const identity = spaceIdentitySchema.parse(value);
    await storage.request({ requestId: `assistant-channel-replace:${bindingId}:${sessionId}`, fingerprint: sessionId }, async tx => {
      await tx.query(`UPDATE assistant_channel_bindings SET session_id=$2,updated_at=$3 WHERE binding_id=$1
        AND space_environment_id=$4 AND space_id=$5 AND principal_id=$6 AND identity_kind=$7`,
      [bindingId, sessionId, now(), ...scope(identity)]);
      return null;
    });
  }

  /** A reply the platform could not take yet stays here until the binding is reachable again. */
  async function enqueue(value: SpaceIdentity, input: { outboxId: string; bindingId: string; sessionId: string;
    body: string; runId?: string | null }): Promise<void> {
    const identity = spaceIdentitySchema.parse(value);
    const at = now();
    await storage.request({ requestId: `assistant-channel-outbox:${input.outboxId}`, fingerprint: fingerprintOf(input.body) }, async tx => {
      await tx.query(`INSERT INTO assistant_channel_outbox (outbox_id,binding_id,session_id,space_environment_id,space_id,
        principal_id,identity_kind,body,state,note,created_at,sent_at,run_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',NULL,$9,NULL,$10) ON CONFLICT (outbox_id) DO NOTHING`,
      [input.outboxId, input.bindingId, input.sessionId, ...scope(identity), input.body, at, input.runId ?? null]);
      return null;
    });
  }

  async function pendingOutbox(value: SpaceIdentity, bindingId: string): Promise<ChannelOutboxEntry[]> {
    const identity = spaceIdentitySchema.parse(value);
    const { rows } = await storage.read(`SELECT outbox_id,binding_id,session_id,body,run_id FROM assistant_channel_outbox
      WHERE binding_id=$1 AND state='pending' AND space_environment_id=$2 AND space_id=$3 AND principal_id=$4
      AND identity_kind=$5 ORDER BY created_at LIMIT 20`, [bindingId, ...scope(identity)]);
    return rows.map(row => ({ outboxId: String(row.outbox_id), bindingId: String(row.binding_id),
      sessionId: String(row.session_id), body: String(row.body), runId: row.run_id ? String(row.run_id) : null }));
  }

  /** Mark one queued body sent and settle the scheduled-task run that produced it in the same transaction. */
  async function markOutboxSent(value: SpaceIdentity, outboxId: string, note: string | null = null): Promise<void> {
    const identity = spaceIdentitySchema.parse(value);
    const at = now();
    await storage.request({ requestId: `assistant-channel-outbox-sent:${outboxId}`, fingerprint: String(note) }, async tx => {
      const { rows: [entry] } = await tx.query(`UPDATE assistant_channel_outbox SET state='sent',note=$2,sent_at=$3
        WHERE outbox_id=$1 AND state='pending' AND space_environment_id=$4 AND space_id=$5 AND principal_id=$6
        AND identity_kind=$7 RETURNING run_id`,
      [outboxId, note, at, ...scope(identity)]);
      if (entry?.run_id) await tx.query(`UPDATE scheduled_task_runs SET delivery='sent',
        state=CASE WHEN state IN ('waiting','running') THEN 'completed' ELSE state END,
        finished_at=COALESCE(finished_at,$2)
        WHERE run_id=$1 AND space_environment_id=$3 AND space_id=$4 AND principal_id=$5 AND identity_kind=$6
        AND delivery <> 'sent'`, [entry.run_id, at, ...scope(identity)]);
      return null;
    });
  }

  /** Terminal failure for queued bodies that no longer belong to the current account or session. */
  async function failOutbox(value: SpaceIdentity, bindingId: string, note: string | null): Promise<number> {
    const identity = spaceIdentitySchema.parse(value);
    const at = now();
    let failed = 0;
    await storage.request({ requestId: `assistant-channel-outbox-fail:${bindingId}:${at}`,
      fingerprint: fingerprintOf({ bindingId, note }) }, async tx => {
      const { rows } = await tx.query(`UPDATE assistant_channel_outbox SET state='failed',note=COALESCE($2,note)
        WHERE binding_id=$1 AND state='pending' AND space_environment_id=$3 AND space_id=$4 AND principal_id=$5
        AND identity_kind=$6 RETURNING run_id`, [bindingId, note, ...scope(identity)]);
      failed = rows.length;
      const runIds = rows.flatMap(row => row.run_id ? [String(row.run_id)] : []);
      if (runIds.length) await tx.query(`UPDATE scheduled_task_runs SET delivery='failed',
        state=CASE WHEN state IN ('waiting','running') THEN 'failed' ELSE state END,
        note=COALESCE($2,note),finished_at=COALESCE(finished_at,$3)
        WHERE run_id=ANY($1::uuid[]) AND space_environment_id=$4 AND space_id=$5 AND principal_id=$6
        AND identity_kind=$7 AND delivery <> 'sent'`, [runIds, note, at, ...scope(identity)]);
      return null;
    });
    return failed;
  }

  /** Drop queued replies for a conversation this binding no longer owns, and leave the current one queued. */
  async function failStaleOutbox(value: SpaceIdentity, bindingId: string, sessionId: string,
    note: string | null): Promise<number> {
    const identity = spaceIdentitySchema.parse(value);
    const at = now();
    let failed = 0;
    await storage.request({ requestId: `assistant-channel-outbox-stale:${bindingId}:${sessionId}:${at}`,
      fingerprint: fingerprintOf({ bindingId, sessionId, note }) }, async tx => {
      const { rows } = await tx.query(`UPDATE assistant_channel_outbox SET state='failed',note=COALESCE($3,note)
        WHERE binding_id=$1 AND session_id<>$2 AND state='pending' AND space_environment_id=$4 AND space_id=$5
        AND principal_id=$6 AND identity_kind=$7 RETURNING run_id`,
      [bindingId, sessionId, note, ...scope(identity)]);
      failed = rows.length;
      const runIds = rows.flatMap(row => row.run_id ? [String(row.run_id)] : []);
      if (runIds.length) await tx.query(`UPDATE scheduled_task_runs SET delivery='failed',
        state=CASE WHEN state IN ('waiting','running') THEN 'failed' ELSE state END,
        note=COALESCE($2,note),finished_at=COALESCE(finished_at,$3)
        WHERE run_id=ANY($1::uuid[]) AND space_environment_id=$4 AND space_id=$5 AND principal_id=$6
        AND identity_kind=$7 AND delivery <> 'sent'`, [runIds, note, at, ...scope(identity)]);
      return null;
    });
    return failed;
  }

  return { list, read, readById, attach, update, replaceSession, enqueue, pendingOutbox, markOutboxSent,
    failOutbox, failStaleOutbox };
}

export interface ChannelOutboxEntry {
  outboxId: string;
  bindingId: string;
  sessionId: string;
  body: string;
  /** Present when the queued body is the final reply of one scheduled-task run. */
  runId: string | null;
}

export async function validateAssistantChannels(storage: OwnedStorage) {
  const { rows } = await storage.read('SELECT * FROM assistant_channel_bindings');
  for (const row of rows) {
    const identity = identityOf(row);
    const parsed = assistantChannelBindingSchema.safeParse({
      bindingId: row.binding_id, identity, kind: row.kind, accountName: row.account_name, state: row.state,
      sessionId: row.session_id, connectedAt: iso(row.connected_at), updatedAt: iso(row.updated_at),
      unboundAt: isoOrNull(row.unbound_at), notice: row.notice ?? null,
    });
    if (!parsed.success || !credentialsSchema.safeParse(row.credentials).success) throw new StorageError('corrupt');
  }
  const { rows: outbox } = await storage.read('SELECT state,body FROM assistant_channel_outbox');
  for (const row of outbox) {
    if (!['pending', 'sent', 'failed'].includes(String(row.state))
      || typeof row.body !== 'string' || row.body.length < 1 || row.body.length > 100000)
      throw new StorageError('corrupt');
  }
}
