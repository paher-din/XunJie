import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { StorageError } from '@xunjie/storage';
import { createLearningTools } from '../dist/student-assistant/tools/learning-tools.js';

/** A wall-clock-independent once schedule: these cases assert dedupe, so the date must stay ahead of the run. */
function upcomingOnce() {
  const day = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const month = day.getMonth() + 1;
  const dayOfMonth = day.getDate();
  const date = `${day.getFullYear()}-${String(month).padStart(2, '0')}-${String(dayOfMonth).padStart(2, '0')}`;
  return { schedule: { kind: 'once', date, time: '08:00' }, month, dayOfMonth };
}

function fixture() {
  const identity = { kind: 'personal', name: '学生', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const target = { environmentId: identity.environmentId, serviceId: randomUUID(), version: 1 };
  const sessionId = randomUUID();
  const tasks = [];
  const calls = [];
  const task = (over = {}) => ({ taskId: randomUUID(), identity, name: '学习提醒',
    schedule: { kind: 'once', date: '2026-12-08', time: '09:00' }, trigger: null,
    target: { mode: 'session', sessionId }, standingSessionId: null, paused: false, pausedReason: null,
    nextRunAt: '2026-12-08T01:00:00.000Z', createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(), sessionTitle: '主页', ...over });
  const port = {
    list: async () => tasks,
    read: async id => {
      const found = tasks.find(item => item.taskId === id);
      if (!found) throw new StorageError('missing');
      return { task: found, runs: [] };
    },
    create: async input => {
      calls.push(['create', input]);
      const created = task({ name: input.name, schedule: input.schedule, trigger: input.trigger,
        target: input.target ?? { mode: 'session', sessionId }, nextRunAt: input.schedule ? '2026-12-08T01:00:00.000Z' : null });
      tasks.push(created);
      return { task: created, duplicate: false };
    },
    update: async (id, changes) => {
      calls.push(['update', id, changes]);
      const found = tasks.find(item => item.taskId === id);
      if (!found) throw new StorageError('missing');
      return { ...found, ...changes };
    },
    setPaused: async (id, paused) => {
      calls.push(['pause', id, paused]);
      const found = tasks.find(item => item.taskId === id);
      if (!found) throw new StorageError('missing');
      found.paused = paused;
      return found;
    },
    remove: async id => {
      calls.push(['remove', id]);
      if (!tasks.some(item => item.taskId === id)) throw new StorageError('missing');
    },
    run: async id => {
      calls.push(['run', id]);
      if (!tasks.some(item => item.taskId === id)) throw new StorageError('missing');
      return { runId: randomUUID(), taskId: id, identity, reason: 'manual', scheduledFor: new Date().toISOString(),
        sessionId, state: 'waiting', delivery: 'none', note: null, startedAt: null, finishedAt: null };
    },
  };
  const host = { localPersonalIdentity: identity, localLearningTarget: target,
    query: { listLearningTasks: async () => { throw new Error('unused'); }, searchLearning: async () => { throw new Error('unused'); },
      readLearning: async () => { throw new Error('unused'); } },
    projects: { create: async () => { throw new Error('unused'); }, receipt: async () => null },
    questions: { read: async () => null },
    workspaceSessions: { ensure: async () => { throw new Error('unused'); }, receipt: async () => null },
    materials: { adopt: async () => { throw new Error('unused'); }, receipt: async () => null }, tasks: () => port };
  tasks.push(task());
  const tool = createLearningTools(host).find(item => item.definition.name === 'schedule');
  assert.ok(tool);
  const ctx = { identity, sessionId, turnId: randomUUID(), stepId: randomUUID(), toolCallId: randomUUID(),
    signal: new AbortController().signal, inputIds: [], originInputId: null, visibleAnswerInputIds: [],
    assertActive: async () => {}, ask: async () => ({ kind: 'closed' }) };
  const run = input => tool.execute({ toolCallId: randomUUID(), nativeCallId: 'schedule', callIndex: 0,
    name: 'schedule', input, executionMode: 'foreground' }, ctx);
  return { identity, sessionId, tasks, calls, port, tool, run };
}

test('schedule description 和 schema 保持精简，且不冻结当前时间', () => {
  const { tool } = fixture();
  assert.ok(Buffer.byteLength(tool.definition.description, 'utf8') <= 1400);
  assert.doesNotMatch(tool.definition.description, /现在是/);
  assert.ok(Buffer.byteLength(JSON.stringify(tool.definition.inputSchema), 'utf8') <= 500);
});

test('create 相对时间绑定当前会话，且过去时间与双时钟不会写入', async () => {
  const { run, calls, sessionId } = fixture();
  const created = await run({ action: 'create', name: '喝水', schedule: { kind: 'once', inMinutes: 1 } });
  assert.equal(created.outcome, 'success');
  assert.match(created.summary, /taskId: [0-9a-f-]{36}/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].target, null);
  assert.equal(calls[0][1].schedule.kind, 'once');
  assert.match(calls[0][1].schedule.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(calls[0][1].schedule.time, /^\d{2}:\d{2}$/);

  const past = await run({ action: 'create', name: '过去', schedule: { kind: 'once', date: '2020-01-01', time: '00:00' } });
  assert.equal(past.outcome, 'error');
  assert.match(past.summary, /已经过去/);

  const dates = await run({ action: 'create', name: '过期日期', schedule: { kind: 'dates', time: '09:00', dates: ['2020-01-01'] } });
  assert.equal(dates.outcome, 'error');
  assert.equal(calls.length, 1);

  const both = await run({ action: 'create', name: '双时钟', schedule: { kind: 'daily', time: '09:00' },
    trigger: { events: ['new-task'], courseId: null, deadline: null } });
  assert.equal(both.outcome, 'error');
  assert.equal(calls.length, 1);
  assert.equal(sessionId.length, 36);
});

test('重复创建会说明原任务已暂停，而不是说成新建', async () => {
  const { port, tasks, run } = fixture();
  const existing = tasks[0];
  existing.paused = true;
  existing.pausedReason = '绑定的会话已归档或删除，任务已停住。';
  port.create = async () => ({ task: existing, duplicate: true });
  const result = await run({ action: 'create', name: '另一条', schedule: { kind: 'daily', time: '10:00' } });
  assert.equal(result.outcome, 'success');
  assert.match(result.summary, /没有新建/);
  assert.match(result.summary, /已暂停/);
  assert.ok(result.summary.includes(existing.taskId));
  assert.doesNotMatch(result.summary, /已建好/);
});

test('create 的 session 目标缺 sessionId 时落回当前会话', async () => {
  const { run, calls } = fixture();
  const result = await run({ action: 'create', name: '默认会话', schedule: { kind: 'daily', time: '09:00' },
    target: { mode: 'session' } });
  assert.equal(result.outcome, 'success');
  assert.equal(calls[0][1].target, null);
});

test('同一回合重复 create 不再写入，换序名称也会被拦住', async () => {
  const { run, calls } = fixture();
  const first = await run({ action: 'create', name: '喝水提醒', schedule: { kind: 'daily', time: '09:00' } });
  assert.equal(first.outcome, 'success');
  const retry = await run({ action: 'create', name: '提醒喝水', schedule: { kind: 'daily', time: '09:00' } });
  assert.equal(retry.outcome, 'success');
  assert.match(retry.summary, /已经创建成功/);
  assert.equal(retry.data.taskId, first.data.taskId);
  assert.equal(calls.length, 1);
  assert.equal((await run({ action: 'list' })).outcome, 'success');
  const verify = await run({ action: 'list' });
  assert.equal(verify.outcome, 'success');
  assert.match(verify.summary, /同一份结果/);
  assert.equal((await run({ action: 'list' })).outcome, 'error');
});

test('同一回合同一时刻的日期化名称仍视为重复创建', async () => {
  const { run, calls } = fixture();
  const { schedule, month, dayOfMonth } = upcomingOnce();
  const first = await run({ action: 'create', name: '背单词提醒', schedule });
  assert.equal(first.outcome, 'success');
  for (const name of [`${month}月${dayOfMonth}日早上8点背单词提醒`, `背单词提醒（${month}月${dayOfMonth}日 8:00）`]) {
    const retry = await run({ action: 'create', name, schedule });
    assert.equal(retry.outcome, 'success');
    assert.match(retry.summary, /已经创建成功/);
    assert.equal(retry.data.taskId, first.data.taskId);
  }
  assert.equal(calls.length, 1);
});

test('update 的嵌套 target 缺 sessionId 时补齐当前会话，并支持按名称定位', async () => {
  const { run, tasks, calls, sessionId } = fixture();
  const task = tasks[0];
  const updated = await run({ action: 'update', name: '学习提醒', changes: { target: { mode: 'session' } } });
  assert.equal(updated.outcome, 'success', updated.summary);
  assert.equal(calls.at(-1)[0], 'update');
  assert.equal(calls.at(-1)[1], task.taskId);
  assert.deepEqual(calls.at(-1)[2].target, { mode: 'session', sessionId });

  const renamed = await run({ action: 'update', name: '学习提醒', changes: { name: '晨读' } });
  assert.equal(renamed.outcome, 'success');
  assert.equal(calls.at(-1)[2].name, '晨读');
});

test('同名任务拒绝猜测，缺失任务返回可读错误', async () => {
  const { run, tasks } = fixture();
  tasks.push({ ...tasks[0], taskId: randomUUID(), name: '学习提醒' });
  const ambiguous = await run({ action: 'pause', name: '学习提醒' });
  assert.equal(ambiguous.outcome, 'error');
  assert.match(ambiguous.summary, /都叫/);

  const missing = await run({ action: 'remove', name: '不存在' });
  assert.equal(missing.outcome, 'error');
  assert.match(missing.summary, /没有找到/);
});

test('list 压缩 UUID，只在同名时显示 ID，并限制条数', async () => {
  const { run, tasks } = fixture();
  const base = tasks[0];
  tasks.length = 0;
  tasks.push({ ...base, taskId: randomUUID(), name: '重复任务' });
  tasks.push({ ...base, taskId: randomUUID(), name: '重复任务' });
  for (let index = 0; index < 60; index++)
    tasks.push({ ...base, taskId: randomUUID(), name: `任务 ${index}`, nextRunAt: '2026-12-08T01:00:00.000Z' });
  const result = await run({ action: 'list' });
  assert.equal(result.outcome, 'success');
  assert.match(result.summary, /另有 12 条未显示/);
  assert.match(result.summary, /重复任务（[0-9a-f-]{36}）/);
  assert.doesNotMatch(result.summary, /任务 0（[0-9a-f-]{36}）/);
  assert.ok(Buffer.byteLength(result.summary, 'utf8') < 4500);
});

test('同一个 list 不会在同一回合无限重试', async () => {
  const { run } = fixture();
  const first = await run({ action: 'list' });
  assert.equal(first.outcome, 'success');
  const second = await run({ action: 'list' });
  assert.equal(second.outcome, 'success');
  assert.match(second.summary, /同一份结果/);
  assert.equal((await run({ action: 'list' })).outcome, 'error');
});

test('换一个时间说法但同一核心名称的 create 回放原任务', async () => {
  const { run, calls } = fixture();
  const first = await run({ action: 'create', name: '每天八点背单词提醒', schedule: { kind: 'daily', time: '08:00' } });
  assert.equal(first.outcome, 'success');
  const second = await run({ action: 'create', name: '每天早上八点背单词提醒', schedule: { kind: 'daily', time: '08:00' } });
  assert.equal(second.outcome, 'success');
  assert.equal(second.data.taskId, first.data.taskId);
  assert.equal(calls.length, 1);
});

test('成功更新后允许一次显式 list；重复 list 被拦住，重复 update 回放原结果', async () => {
  const { run } = fixture();
  const { schedule } = upcomingOnce();
  const updated = await run({ action: 'update', name: '学习提醒', changes: { schedule } });
  assert.equal(updated.outcome, 'success');
  assert.equal((await run({ action: 'list' })).outcome, 'success');
  const secondList = await run({ action: 'list' });
  assert.equal(secondList.outcome, 'success');
  assert.match(secondList.summary, /同一份结果/);
  const thirdList = await run({ action: 'list' });
  assert.equal(thirdList.outcome, 'error');
  assert.match(thirdList.summary, /返回过两次/);
  const again = await run({ action: 'update', name: '学习提醒', changes: { schedule } });
  assert.equal(again.outcome, 'success');
  assert.match(again.summary, /已更新/);
  assert.equal(again.data.taskId, updated.data.taskId);
});

test('周几、早上晚上的不同说法不会让同一创建漏过', async () => {
  const { run, calls } = fixture();
  const first = await run({ action: 'create', name: '周一三五晚九点复盘提醒', schedule: { kind: 'weekly', time: '21:00', weekdays: [1, 3, 5] } });
  assert.equal(first.outcome, 'success');
  for (const name of ['每周一三五复盘提醒', '每周一三五晚九点复盘提醒'])
    assert.equal((await run({ action: 'create', name, schedule: { kind: 'weekly', time: '21:00', weekdays: [1, 3, 5] } })).outcome, 'success');
  assert.equal(calls.length, 1);
});

test('trigger 缺省字段补齐为 null，事件字符串按数组处理', async () => {
  const { run, calls } = fixture();
  const result = await run({ action: 'create', name: '新课程任务提醒', trigger: { events: 'new-task' } });
  assert.equal(result.outcome, 'success');
  assert.deepEqual(calls[0][1].trigger, { events: ['new-task'], courseId: null, deadline: null });
});

test('trigger 里的 scope all 归一化为全课程', async () => {
  const { run, calls } = fixture();
  const result = await run({ action: 'create', name: '新课程任务提醒', trigger: { scope: { kind: 'all' }, events: ['new-task'] } });
  assert.equal(result.outcome, 'success');
  assert.deepEqual(calls[0][1].trigger, { events: ['new-task'], courseId: null, deadline: null });
});
