import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createFileBackend, openStorage, provisionStorage } from '@xunjie/storage';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { createLearningData, learningMigrations } from '@xunjie/learning-space/learning-data';

const identity = () => ({ environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(),
  kind: 'personal', name: '学生' });
const owner = () => ({ version: 1, connectionId: randomUUID(), installationId: randomUUID(), delivery: 'service',
  grantId: randomUUID(), executionGrantId: randomUUID(), target: { environmentId: randomUUID(), serviceId: randomUUID(),
    unit: 'teaching-agent', endpoint: 'https://agent.example.test', protocolVersion: 1, capabilities: [] } });

async function fixture(t) {
  const pg = await nativeFixture();
  const options = { admin: pg.admin, owner: { environmentId: randomUUID(), serviceId: randomUUID() },
    password: randomUUID(), migrations: learningMigrations };
  const binding = await provisionStorage(options);
  const backend = createFileBackend({ id: 'files', root: pg.root + '/objects' });
  const storage = await openStorage({ binding, backend, migrations: learningMigrations });
  t.after(async () => { try { await storage.close(); } finally { await pg.close(); } });
  await storage.participant().resume();
  const data = createLearningData(storage, { resolveBinding: async () => ({ ...options.owner, version: 1 }) });
  return { storage, data };
}

test('a queued task reply settles its run when the outbox finally sends', { timeout: 120000 }, async t => {
  const { storage, data } = await fixture(t);
  const actor = identity();
  const sessionId = randomUUID();
  const bindingId = randomUUID();
  await data.assistantChannels.attach(actor, { bindingId, kind: 'wechat', accountKey: 'account',
    accountName: '微信', sessionId, credentials: { kind: 'wechat' } });
  const created = await data.scheduledTasks.create(actor, { draft: { name: '一路顺风', schedule: { kind: 'daily', time: '09:00' },
    trigger: null, target: { mode: 'session', sessionId } }, nextRunAt: new Date(Date.now() + 3_600_000).toISOString() });
  const task = created.task;
  const runId = randomUUID();
  await data.scheduledTasks.claimRun(actor, { runId, taskId: task.taskId, reason: 'manual',
    scheduledFor: new Date().toISOString(), sessionId });
  const outboxId = randomUUID();
  await data.assistantChannels.enqueue(actor, { outboxId, bindingId, sessionId, body: '这条回复排队了', runId });
  assert.equal((await data.assistantChannels.pendingOutbox(actor, bindingId))[0].runId, runId);

  await data.assistantChannels.markOutboxSent(actor, outboxId);
  assert.equal((await data.assistantChannels.pendingOutbox(actor, bindingId)).length, 0);
  let run = (await data.scheduledTasks.runs(actor, task.taskId)).find(item => item.runId === runId);
  assert.equal(run.delivery, 'sent');
  assert.equal(run.state, 'completed');

  // The service may write its completion after the outbox already sent; sent stays terminal.
  await data.scheduledTasks.finishRun(actor, runId, { state: 'completed', delivery: 'pending' });
  run = (await data.scheduledTasks.runs(actor, task.taskId)).find(item => item.runId === runId);
  assert.equal(run.delivery, 'sent');

  const sent = await storage.read('SELECT state FROM assistant_channel_outbox WHERE outbox_id=$1', [outboxId]);
  assert.equal(sent.rows[0].state, 'sent');
});

test('rebinding to another account fails queued replies and their runs', { timeout: 120000 }, async t => {
  const { storage, data } = await fixture(t);
  const actor = identity();
  const sessionId = randomUUID();
  const bindingId = randomUUID();
  await data.assistantChannels.attach(actor, { bindingId, kind: 'wechat', accountKey: 'account',
    accountName: '微信', sessionId, credentials: { kind: 'wechat' } });
  const created = await data.scheduledTasks.create(actor, { draft: { name: '换号前提醒', schedule: { kind: 'daily', time: '09:00' },
    trigger: null, target: { mode: 'session', sessionId } }, nextRunAt: new Date(Date.now() + 3_600_000).toISOString() });
  const task = created.task;
  const runId = randomUUID();
  await data.scheduledTasks.claimRun(actor, { runId, taskId: task.taskId, reason: 'manual',
    scheduledFor: new Date().toISOString(), sessionId });
  const outboxId = randomUUID();
  await data.assistantChannels.enqueue(actor, { outboxId, bindingId, sessionId, body: '这条不能发给新账号', runId });

  assert.equal(await data.assistantChannels.failOutbox(actor, bindingId, '绑定账号已更换，原待补发回复作废。'), 1);
  const run = (await data.scheduledTasks.runs(actor, task.taskId)).find(item => item.runId === runId);
  assert.equal(run.delivery, 'failed');
  assert.equal(run.state, 'failed');
  const failed = await storage.read('SELECT state,note FROM assistant_channel_outbox WHERE outbox_id=$1', [outboxId]);
  assert.equal(failed.rows[0].state, 'failed');
  assert.match(failed.rows[0].note, /绑定账号已更换/);
});

test('replacing the channel session fails only the previous session queue', { timeout: 120000 }, async t => {
  const { data } = await fixture(t);
  const actor = identity();
  const previousSession = randomUUID();
  const currentSession = randomUUID();
  const bindingId = randomUUID();
  await data.assistantChannels.attach(actor, { bindingId, kind: 'wechat', accountKey: 'account',
    accountName: '微信', sessionId: currentSession, credentials: { kind: 'wechat' } });
  const previous = await data.scheduledTasks.create(actor, { draft: { name: '旧会话回复', schedule: { kind: 'daily', time: '09:00' },
    trigger: null, target: { mode: 'session', sessionId: previousSession } }, nextRunAt: new Date(Date.now() + 3_600_000).toISOString() });
  const current = await data.scheduledTasks.create(actor, { draft: { name: '新会话回复', schedule: { kind: 'daily', time: '10:00' },
    trigger: null, target: { mode: 'session', sessionId: currentSession } }, nextRunAt: new Date(Date.now() + 3_600_000).toISOString() });
  const previousRun = randomUUID();
  const currentRun = randomUUID();
  await data.scheduledTasks.claimRun(actor, { runId: previousRun, taskId: previous.task.taskId, reason: 'manual',
    scheduledFor: new Date().toISOString(), sessionId: previousSession });
  await data.scheduledTasks.claimRun(actor, { runId: currentRun, taskId: current.task.taskId, reason: 'manual',
    scheduledFor: new Date().toISOString(), sessionId: currentSession });
  await data.assistantChannels.enqueue(actor, { outboxId: randomUUID(), bindingId, sessionId: previousSession,
    body: '不能再发到旧会话', runId: previousRun });
  const currentOutbox = randomUUID();
  await data.assistantChannels.enqueue(actor, { outboxId: currentOutbox, bindingId, sessionId: currentSession,
    body: '新会话这条还要发', runId: currentRun });

  assert.equal(await data.assistantChannels.failStaleOutbox(actor, bindingId, currentSession, '原会话已更换，待补发回复作废。'), 1);
  const pending = await data.assistantChannels.pendingOutbox(actor, bindingId);
  assert.deepEqual(pending.map(entry => entry.outboxId), [currentOutbox]);
  const retired = (await data.scheduledTasks.runs(actor, previous.task.taskId)).find(item => item.runId === previousRun);
  const kept = (await data.scheduledTasks.runs(actor, current.task.taskId)).find(item => item.runId === currentRun);
  assert.equal(retired.delivery, 'failed');
  assert.equal(retired.state, 'failed');
  assert.equal(kept.delivery, 'none');
  assert.equal(kept.state, 'running');
});

test('deleting a task removes the queued body that belonged to its run', { timeout: 120000 }, async t => {
  const { storage, data } = await fixture(t);
  const actor = identity();
  const sessionId = randomUUID();
  const bindingId = randomUUID();
  await data.assistantChannels.attach(actor, { bindingId, kind: 'wechat', accountKey: 'account',
    accountName: '微信', sessionId, credentials: { kind: 'wechat' } });
  const created = await data.scheduledTasks.create(actor, { draft: { name: '删除前提醒', schedule: { kind: 'daily', time: '09:00' },
    trigger: null, target: { mode: 'session', sessionId } }, nextRunAt: new Date(Date.now() + 3_600_000).toISOString() });
  const task = created.task;
  const runId = randomUUID();
  await data.scheduledTasks.claimRun(actor, { runId, taskId: task.taskId, reason: 'manual',
    scheduledFor: new Date().toISOString(), sessionId });
  await data.assistantChannels.enqueue(actor, { outboxId: randomUUID(), bindingId, sessionId, body: '删除后不该再发', runId });

  await data.scheduledTasks.remove(actor, task.taskId);
  assert.equal((await data.assistantChannels.pendingOutbox(actor, bindingId)).length, 0);
  assert.equal((await data.scheduledTasks.runs(actor, task.taskId)).length, 0);
  const outbox = await storage.read('SELECT outbox_id FROM assistant_channel_outbox WHERE binding_id=$1', [bindingId]);
  assert.equal(outbox.rows.length, 0);
});

test('task ownership and trigger watermarks survive updates correctly', { timeout: 120000 }, async t => {
  const { data } = await fixture(t);
  const actor = identity();
  const other = { ...identity(), principalId: randomUUID() };
  const sessionId = randomUUID();
  const created = await data.scheduledTasks.create(actor, { draft: { name: '收件箱提醒', schedule: null,
    trigger: { events: ['new-task'], courseId: null, deadline: null }, target: { mode: 'new' } }, nextRunAt: null });
  const task = created.task;
  await data.scheduledTasks.advance(actor, task.taskId, { nextRunAt: null,
    watermark: { lastEventAt: '2026-12-07T00:00:00.000Z', lastDeadline: null } });
  assert.equal((await data.scheduledTasks.read(actor, task.taskId)).watermark.lastEventAt, '2026-12-07T00:00:00.000Z');

  const draft = { name: task.name, schedule: task.schedule, trigger: task.trigger, target: task.target };
  await data.scheduledTasks.update(actor, task.taskId, { ...draft, name: '收件箱提醒改名' });
  assert.equal((await data.scheduledTasks.read(actor, task.taskId)).watermark.lastEventAt, '2026-12-07T00:00:00.000Z');

  await data.scheduledTasks.update(actor, task.taskId, { ...draft, trigger: { events: ['teacher-feedback'], courseId: null, deadline: null } });
  assert.equal((await data.scheduledTasks.read(actor, task.taskId)).watermark.lastEventAt, null);

  await data.scheduledTasks.advance(other, task.taskId, { nextRunAt: null, watermark: { lastEventAt: null, lastDeadline: null } });
  await assert.rejects(() => data.scheduledTasks.claimRun(other, { runId: randomUUID(), taskId: task.taskId,
    reason: 'manual', scheduledFor: new Date().toISOString(), sessionId }), error => error.code === 'missing');
});
