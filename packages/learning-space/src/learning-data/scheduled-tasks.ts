import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { StorageError, type OwnedStorage } from '@xunjie/storage';
import { spaceIdentitySchema, type SpaceIdentity } from '@xunjie/contracts/spaces';
import { scheduledTaskDraftSchema, scheduledTaskRunSchema, scheduledTaskSchema, scheduledTaskScheduleSchema,
  scheduledTaskTargetSchema, scheduledTaskTriggerSchema, scheduledTaskSignature, scheduledTaskViewSchema,
  type ScheduledTaskDraft, type ScheduledTaskRun, type ScheduledTaskView } from '@xunjie/contracts/scheduled-tasks';
import type { TaskWatermark } from './assistant-channels.js';

export interface StoredScheduledTask {
  taskId: string;
  identity: SpaceIdentity;
  name: string;
  schedule: ReturnType<typeof scheduledTaskScheduleSchema.parse> | null;
  trigger: ReturnType<typeof scheduledTaskTriggerSchema.parse> | null;
  target: ReturnType<typeof scheduledTaskTargetSchema.parse>;
  standingSessionId: string | null;
  paused: boolean;
  pausedReason: string | null;
  nextRunAt: string | null;
  watermark: TaskWatermark;
  createdAt: string;
  updatedAt: string;
}

const watermarkSchema = z.object({
  lastEventAt: z.iso.datetime().nullable(), lastDeadline: z.object({ key: z.string(), at: z.iso.datetime() }).nullable(),
}).strict();
const emptyWatermark = (): TaskWatermark => ({ lastEventAt: null, lastDeadline: null });
const scope = (identity: SpaceIdentity) => [identity.environmentId, identity.spaceId, identity.principalId, identity.kind];
const iso = (value: unknown): string => value instanceof Date ? value.toISOString() : z.iso.datetime().parse(value);
const isoOrNull = (value: unknown): string | null => value === null || value === undefined ? null : iso(value);
const now = () => new Date().toISOString();
const fingerprintOf = (value: unknown): string => createHash('sha256')
  .update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const fail = (code: 'missing' | 'forbidden' | 'corrupt' | 'conflict'): never => { throw new StorageError(code); };

function identityOf(row: Record<string, unknown>): SpaceIdentity {
  return spaceIdentitySchema.parse({ environmentId: row.space_environment_id, spaceId: row.space_id,
    principalId: row.principal_id, kind: row.identity_kind,
    name: row.identity_kind === 'personal' ? '个人学习空间' : '学校教学空间' });
}

function storedTask(row: Record<string, unknown>): StoredScheduledTask {
  const parsed = scheduledTaskSchema.safeParse({
    taskId: row.task_id, identity: identityOf(row), name: row.name,
    schedule: row.schedule ?? null, trigger: row.trigger ?? null, target: row.target,
    standingSessionId: row.standing_session_id ?? null, paused: row.paused,
    pausedReason: row.paused_reason ?? null, nextRunAt: isoOrNull(row.next_run_at),
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
  });
  const watermark = watermarkSchema.safeParse(row.watermark ?? {});
  if (!parsed.success || !watermark.success) return fail('corrupt');
  return { ...parsed.data, schedule: parsed.data.schedule, trigger: parsed.data.trigger, target: parsed.data.target,
    watermark: watermark.data };
}

function storedRun(row: Record<string, unknown>): ScheduledTaskRun {
  return scheduledTaskRunSchema.parse({
    runId: row.run_id, taskId: row.task_id, identity: identityOf(row), reason: row.reason,
    scheduledFor: iso(row.scheduled_for), sessionId: row.session_id, state: row.state, delivery: row.delivery,
    note: row.note ?? null, startedAt: isoOrNull(row.started_at), finishedAt: isoOrNull(row.finished_at),
  });
}

export function createScheduledTasks(storage: OwnedStorage) {
  async function list(identity: SpaceIdentity): Promise<StoredScheduledTask[]> {
    const { rows } = await storage.read(`SELECT * FROM scheduled_tasks WHERE space_environment_id=$1 AND space_id=$2
      AND principal_id=$3 AND identity_kind=$4 ORDER BY created_at`, scope(identity));
    return rows.map(storedTask);
  }

  async function read(identity: SpaceIdentity, taskId: string): Promise<StoredScheduledTask> {
    const { rows: [row] } = await storage.read(`SELECT * FROM scheduled_tasks WHERE task_id=$1 AND space_environment_id=$2
      AND space_id=$3 AND principal_id=$4 AND identity_kind=$5`, [taskId, ...scope(identity)]);
    if (!row) return fail('missing');
    return storedTask(row);
  }

  /** An identical draft never creates a second row: the unique signature returns the original. */
  async function create(identity: SpaceIdentity, input: { taskId?: string; draft: ScheduledTaskDraft; nextRunAt: string | null }):
  Promise<{ task: StoredScheduledTask; duplicate: boolean }> {
    const draft = scheduledTaskDraftSchema.parse(input.draft);
    const signature = scheduledTaskSignature(draft);
    const existing = await bySignature(identity, signature);
    if (existing) return { task: existing, duplicate: true };
    const taskId = input.taskId ?? randomUUID();
    const at = now();
    try {
      await storage.request({ requestId: `scheduled-task-create:${taskId}`, fingerprint: fingerprintOf(signature) }, async tx => {
        await tx.query(`INSERT INTO scheduled_tasks (task_id,space_environment_id,space_id,principal_id,identity_kind,
          signature,name,schedule,trigger,target,standing_session_id,paused,paused_reason,next_run_at,watermark,created_at,updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,false,NULL,$11,$12,$13,$13)`,
        [taskId, ...scope(identity), signature, draft.name,
          draft.schedule === null ? null : JSON.stringify(draft.schedule),
          draft.trigger === null ? null : JSON.stringify(draft.trigger),
          JSON.stringify(draft.target), input.nextRunAt, JSON.stringify(emptyWatermark()), at]);
        return null;
      });
    } catch (error) {
      // A concurrent create won the unique signature; returning that row keeps the rule true for retries.
      const winner = await bySignature(identity, signature);
      if (winner) return { task: winner, duplicate: true };
      throw error;
    }
    return { task: await read(identity, taskId), duplicate: false };
  }

  async function bySignature(identity: SpaceIdentity, signature: string): Promise<StoredScheduledTask | null> {
    const { rows: [row] } = await storage.read(`SELECT * FROM scheduled_tasks WHERE space_environment_id=$1 AND space_id=$2
      AND principal_id=$3 AND identity_kind=$4 AND signature=$5`, [...scope(identity), signature]);
    return row ? storedTask(row) : null;
  }

  async function update(identity: SpaceIdentity, taskId: string, draft: ScheduledTaskDraft, nextRunAt: string | null):
  Promise<StoredScheduledTask> {
    await read(identity, taskId);
    const parsed = scheduledTaskDraftSchema.parse(draft);
    const signature = scheduledTaskSignature(parsed);
    const clash = await bySignature(identity, signature);
    if (clash && clash.taskId !== taskId) return fail('conflict');
    const at = now();
    await storage.request({ requestId: `scheduled-task-update:${taskId}:${at}`, fingerprint: fingerprintOf(signature) }, async tx => {
      await tx.query(`UPDATE scheduled_tasks SET signature=$2,name=$3,schedule=$4,trigger=$5,target=$6,next_run_at=$7,
        updated_at=$8 WHERE task_id=$1`, [taskId, signature, parsed.name,
        parsed.schedule === null ? null : JSON.stringify(parsed.schedule),
        parsed.trigger === null ? null : JSON.stringify(parsed.trigger),
        JSON.stringify(parsed.target), nextRunAt, at]);
      return null;
    });
    return read(identity, taskId);
  }

  async function setPaused(identity: SpaceIdentity, taskId: string, paused: boolean,
    reason: string | null, nextRunAt?: string | null): Promise<StoredScheduledTask> {
    await read(identity, taskId);
    const at = now();
    await storage.request({ requestId: `scheduled-task-pause:${taskId}:${at}`, fingerprint: fingerprintOf({ paused, reason }) }, async tx => {
      await tx.query(`UPDATE scheduled_tasks SET paused=$2,paused_reason=$3,updated_at=$4
        ${nextRunAt === undefined ? '' : ',next_run_at=$5'} WHERE task_id=$1`,
      nextRunAt === undefined ? [taskId, paused, reason, at] : [taskId, paused, reason, at, nextRunAt]);
      return null;
    });
    return read(identity, taskId);
  }

  async function remove(identity: SpaceIdentity, taskId: string): Promise<void> {
    await read(identity, taskId);
    await storage.request({ requestId: `scheduled-task-remove:${taskId}`, fingerprint: taskId }, async tx => {
      await tx.query('DELETE FROM scheduled_tasks WHERE task_id=$1', [taskId]);
      return null;
    });
  }

  /** The scheduler's write-back: the next instant, plus what it consumed from the inbox. */
  async function advance(identity: SpaceIdentity, taskId: string, change: {
    nextRunAt: string | null; watermark?: TaskWatermark; standingSessionId?: string | null;
  }): Promise<void> {
    const at = now();
    await storage.request({ requestId: `scheduled-task-advance:${taskId}:${at}`, fingerprint: fingerprintOf(change) }, async tx => {
      await tx.query(`UPDATE scheduled_tasks SET next_run_at=$2,updated_at=$3
        ${change.watermark === undefined ? '' : ',watermark=$4'}
        ${change.standingSessionId === undefined ? '' : `,standing_session_id=$${change.watermark === undefined ? 4 : 5}`}
        WHERE task_id=$1`, [taskId, change.nextRunAt, at,
        ...(change.watermark === undefined ? [] : [JSON.stringify(change.watermark)]),
        ...(change.standingSessionId === undefined ? [] : [change.standingSessionId])]);
      return null;
    });
  }

  /**
   * A run row is claimed before the turn starts, keyed by task and due instant, so a restart
   * cannot start the same scheduled run twice.
   */
  async function claimRun(identity: SpaceIdentity, run: {
    runId: string; taskId: string; reason: ScheduledTaskRun['reason']; scheduledFor: string; sessionId: string;
  }): Promise<{ run: ScheduledTaskRun; claimed: boolean }> {
    let claimed = false;
    await storage.request({ requestId: `scheduled-task-run:${run.runId}`, fingerprint: run.runId }, async tx => {
      const inserted = await tx.query(`INSERT INTO scheduled_task_runs (run_id,task_id,space_environment_id,space_id,principal_id,
        identity_kind,reason,scheduled_for,session_id,state,delivery,note,started_at,finished_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'waiting','none',NULL,NULL,NULL) ON CONFLICT (run_id) DO NOTHING RETURNING run_id`,
      [run.runId, run.taskId, ...scope(identity), run.reason, run.scheduledFor, run.sessionId]);
      if (inserted.rows.length) claimed = true;
      if (claimed) await tx.query(`UPDATE scheduled_task_runs SET state='running',started_at=$2 WHERE run_id=$1`,
        [run.runId, now()]);
      return null;
    });
    const { rows: [row] } = await storage.read(`SELECT * FROM scheduled_task_runs WHERE run_id=$1
      AND space_environment_id=$2 AND space_id=$3 AND principal_id=$4 AND identity_kind=$5`, [run.runId, ...scope(identity)]);
    if (!row) return fail('corrupt');
    return { run: storedRun(row), claimed };
  }

  async function finishRun(identity: SpaceIdentity, runId: string, change: {
    state: ScheduledTaskRun['state']; delivery: ScheduledTaskRun['delivery']; note?: string | null;
  }): Promise<void> {
    const at = now();
    await storage.request({ requestId: `scheduled-task-finish:${runId}:${at}`, fingerprint: fingerprintOf(change) }, async tx => {
      await tx.query(`UPDATE scheduled_task_runs SET state=$2,delivery=$3,note=$4,finished_at=$5 WHERE run_id=$1
        AND space_environment_id=$6 AND space_id=$7 AND principal_id=$8 AND identity_kind=$9`,
      [runId, change.state, change.delivery, change.note ?? null, at, ...scope(identity)]);
      return null;
    });
  }

  async function deliverRun(identity: SpaceIdentity, runId: string, delivery: ScheduledTaskRun['delivery'], note?: string): Promise<void> {
    const at = now();
    await storage.request({ requestId: `scheduled-task-deliver:${runId}:${at}`, fingerprint: delivery }, async tx => {
      await tx.query(`UPDATE scheduled_task_runs SET delivery=$2,note=COALESCE($3,note) WHERE run_id=$1
        AND space_environment_id=$4 AND space_id=$5 AND principal_id=$6 AND identity_kind=$7`,
      [runId, delivery, note ?? null, ...scope(identity)]);
      return null;
    });
  }

  async function runs(identity: SpaceIdentity, taskId?: string, limit = 200): Promise<ScheduledTaskRun[]> {
    const { rows } = await storage.read(`SELECT * FROM scheduled_task_runs WHERE space_environment_id=$1 AND space_id=$2
      AND principal_id=$3 AND identity_kind=$4 ${taskId ? 'AND task_id=$5' : ''}
      ORDER BY scheduled_for DESC LIMIT ${Math.min(Math.max(limit, 1), 1000)}`,
    taskId ? [...scope(identity), taskId] : scope(identity));
    return rows.map(storedRun);
  }

  /** Runs whose delivery is still owed to a channel that was temporarily unreachable. */
  async function owedRuns(identity: SpaceIdentity): Promise<ScheduledTaskRun[]> {
    const { rows } = await storage.read(`SELECT * FROM scheduled_task_runs WHERE space_environment_id=$1 AND space_id=$2
      AND principal_id=$3 AND identity_kind=$4 AND delivery='pending' ORDER BY finished_at DESC LIMIT 20`, scope(identity));
    return rows.map(storedRun);
  }

  /** The local install has one principal, so the tick reads due rows across the owner. */
  async function due(at: string): Promise<StoredScheduledTask[]> {
    const { rows } = await storage.read(`SELECT * FROM scheduled_tasks WHERE paused=false AND next_run_at IS NOT NULL
      AND next_run_at<=$1 ORDER BY next_run_at LIMIT 20`, [at]);
    return rows.map(storedTask);
  }

  /** Trigger tasks are evaluated on the same tick; they have no clock of their own. */
  async function triggers(): Promise<StoredScheduledTask[]> {
    const { rows } = await storage.read(`SELECT * FROM scheduled_tasks WHERE paused=false AND trigger IS NOT NULL
      ORDER BY updated_at DESC LIMIT 100`);
    return rows.map(storedTask);
  }

  function view(task: StoredScheduledTask, sessionTitle: string | null): ScheduledTaskView {
    const { watermark: _watermark, ...facts } = task;
    return scheduledTaskViewSchema.parse({ ...facts, sessionTitle });
  }

  return { list, read, create, update, setPaused, remove, advance, claimRun, finishRun, deliverRun,
    runs, owedRuns, due, triggers, view };
}

export async function validateScheduledTasks(storage: OwnedStorage) {
  const { rows } = await storage.read('SELECT * FROM scheduled_tasks');
  for (const row of rows) storedTask(row);
  const { rows: runRows } = await storage.read('SELECT * FROM scheduled_task_runs');
  for (const row of runRows) storedRun(row);
}
