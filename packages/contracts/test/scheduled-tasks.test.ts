import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeScheduledTaskTrigger, nextScheduledRun, scheduledTaskDraftSchema,
  scheduledTaskSignature, scheduledTaskToolCommandSchema, scheduledTaskTriggerSchema } from '../dist/scheduled-tasks.js';

const at = (value: string) => new Date(value);

test('schedule clocks resolve in China time and once stops after its instant', () => {
  assert.equal(nextScheduledRun({ kind: 'once', date: '2026-12-07', time: '09:00' }, at('2026-12-07T00:00:00Z'))?.toISOString(),
    '2026-12-07T01:00:00.000Z');
  assert.equal(nextScheduledRun({ kind: 'once', date: '2026-12-07', time: '09:00' }, at('2026-12-07T01:00:00Z')), null);
  assert.equal(nextScheduledRun({ kind: 'daily', time: '08:30' }, at('2026-12-07T00:00:00Z'))?.toISOString(),
    '2026-12-07T00:30:00.000Z');
});

test('workdays and weekly skip to the next eligible China weekday', () => {
  const fridayEvening = at('2026-12-04T12:00:00Z');
  assert.equal(nextScheduledRun({ kind: 'workdays', time: '08:30' }, fridayEvening)?.toISOString(),
    '2026-12-07T00:30:00.000Z');
  assert.equal(nextScheduledRun({ kind: 'weekly', time: '08:30', weekdays: [1] }, fridayEvening)?.toISOString(),
    '2026-12-07T00:30:00.000Z');
  assert.equal(nextScheduledRun({ kind: 'weekly', time: '08:30', weekdays: [6, 7] }, fridayEvening)?.toISOString(),
    '2026-12-05T00:30:00.000Z');
});

test('every-hours keeps its anchor and dates stop after the last candidate', () => {
  const anchor = at('2026-12-07T00:00:00Z');
  assert.equal(nextScheduledRun({ kind: 'every-hours', hours: 2 }, at('2026-12-07T01:30:00Z'), anchor)?.toISOString(),
    '2026-12-07T02:00:00.000Z');
  assert.equal(nextScheduledRun({ kind: 'dates', time: '09:00', dates: ['2026-12-07', '2026-12-09'] },
    at('2026-12-08T00:00:00Z'))?.toISOString(), '2026-12-09T01:00:00.000Z');
  assert.equal(nextScheduledRun({ kind: 'dates', time: '09:00', dates: ['2026-12-07'] },
    at('2026-12-08T00:00:00Z')), null);
});

test('a trigger may be deadline-only, but never empty', () => {
  assert.equal(scheduledTaskTriggerSchema.safeParse({ events: [], courseId: null,
    deadline: { advanceMinutes: 60, scope: { kind: 'all' } } }).success, true);
  assert.equal(scheduledTaskTriggerSchema.safeParse({ events: [], courseId: null, deadline: null }).success, false);
  assert.equal(describeScheduledTaskTrigger({ events: [], courseId: null,
    deadline: { advanceMinutes: 720, scope: { kind: 'all' } } }), '截止前 12 小时提醒');
});

test('the duplicate signature ignores set ordering in schedules', () => {
  const base = { name: '复习', trigger: null, target: { mode: 'continue' as const } };
  assert.equal(scheduledTaskSignature(scheduledTaskDraftSchema.parse({ ...base,
    schedule: { kind: 'weekly', time: '09:00', weekdays: [3, 1] } })),
  scheduledTaskSignature(scheduledTaskDraftSchema.parse({ ...base,
    schedule: { kind: 'weekly', time: '09:00', weekdays: [1, 3] } })));
});

test('the assistant tool accepts a relative one-off schedule', () => {
  const parsed = scheduledTaskToolCommandSchema.safeParse({ action: 'create', name: '提醒睡觉',
    schedule: { kind: 'once', inMinutes: 1 }, trigger: null, target: null });
  assert.equal(parsed.success, true);
  if (parsed.success && parsed.data.action === 'create') {
    assert.equal(parsed.data.schedule?.kind, 'once');
    assert.equal('inMinutes' in (parsed.data.schedule ?? {}), true);
  }
  assert.equal(scheduledTaskToolCommandSchema.safeParse({ action: 'create', name: '提醒睡觉',
    schedule: { kind: 'once', inMinutes: 0 }, trigger: null, target: null }).success, false);
});
