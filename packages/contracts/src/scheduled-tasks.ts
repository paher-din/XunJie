import { z } from 'zod';
import { spaceIdentitySchema } from './spaces.js';

/**
 * Every wall-clock value in a task is China time, because the student and the computer share it.
 * A stored instant (`at`, `nextRunAt`) is UTC; a `time` is a China-time wall clock.
 */
export const scheduledTaskTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const scheduledTaskDateSchema = z.iso.date();
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export const scheduledTaskScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), date: scheduledTaskDateSchema, time: scheduledTaskTimeSchema }).strict(),
  z.object({ kind: z.literal('daily'), time: scheduledTaskTimeSchema }).strict(),
  /** 1 is Monday, 7 is Sunday. */
  z.object({ kind: z.literal('weekly'), time: scheduledTaskTimeSchema,
    weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7) }).strict(),
  z.object({ kind: z.literal('workdays'), time: scheduledTaskTimeSchema }).strict(),
  z.object({ kind: z.literal('every-hours'), hours: z.number().int().min(1).max(23) }).strict(),
  z.object({ kind: z.literal('dates'), time: scheduledTaskTimeSchema,
    dates: z.array(scheduledTaskDateSchema).min(1).max(31) }).strict(),
]);
export type ScheduledTaskSchedule = z.infer<typeof scheduledTaskScheduleSchema>;

/** The assistant may express a one-off task relative to the current minute. */
export const scheduledTaskRelativeScheduleSchema = z.object({
  kind: z.literal('once'),
  inMinutes: z.number().int().min(1).max(60 * 24 * 30),
}).strict();
export const scheduledTaskToolScheduleSchema = z.union([
  scheduledTaskScheduleSchema, scheduledTaskRelativeScheduleSchema]);
export type ScheduledTaskToolSchedule = z.infer<typeof scheduledTaskToolScheduleSchema>;

export const scheduledTaskEventSchema = z.enum(['new-task', 'task-update', 'teacher-feedback', 'teacher-message']);
export type ScheduledTaskEvent = z.infer<typeof scheduledTaskEventSchema>;
export const scheduledTaskEventLabels: Record<ScheduledTaskEvent, string> = {
  'new-task': '新任务', 'task-update': '任务更新', 'teacher-feedback': '教师反馈', 'teacher-message': '教师消息',
};

export const scheduledTaskDeadlineSchema = z.object({
  /** How long before a deadline the reminder arrives. */
  advanceMinutes: z.number().int().min(5).max(60 * 24 * 30),
  scope: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('all') }).strict(),
    z.object({ kind: z.literal('course'), courseId: z.uuid() }).strict(),
    z.object({ kind: z.literal('tasks'), taskIds: z.array(z.uuid()).min(1).max(50) }).strict(),
  ]),
}).strict();
export type ScheduledTaskDeadline = z.infer<typeof scheduledTaskDeadlineSchema>;

export const scheduledTaskTriggerSchema = z.object({
  events: z.array(scheduledTaskEventSchema).max(4),
  /** One course narrows every chosen event; null watches all courses. */
  courseId: z.uuid().nullable(),
  /** The optional deadline half of the same trigger; null watches no deadline. */
  deadline: scheduledTaskDeadlineSchema.nullable(),
}).strict().refine(value => value.events.length > 0 || value.deadline !== null,
  { message: '至少选一种收件箱事件或截止提醒。' });
export type ScheduledTaskTrigger = z.infer<typeof scheduledTaskTriggerSchema>;

export const scheduledTaskTargetSchema = z.discriminatedUnion('mode', [
  /** One standing conversation that every run continues. */
  z.object({ mode: z.literal('continue') }).strict(),
  /** A fresh conversation per run. */
  z.object({ mode: z.literal('new') }).strict(),
  /** The student's own conversation; never archived or replaced by the task. */
  z.object({ mode: z.literal('session'), sessionId: z.uuid() }).strict(),
]);
export type ScheduledTaskTarget = z.infer<typeof scheduledTaskTargetSchema>;

const taskFields = {
  taskId: z.uuid(),
  identity: spaceIdentitySchema,
  /** The note the assistant receives at the scheduled moment, and the task's title on screen. */
  name: z.string().trim().min(1).max(2000),
  schedule: scheduledTaskScheduleSchema.nullable(),
  trigger: scheduledTaskTriggerSchema.nullable(),
  target: scheduledTaskTargetSchema,
  /** The standing conversation owned by `continue` and `new`; the bound conversation is never stored here. */
  standingSessionId: z.uuid().nullable(),
  paused: z.boolean(),
  pausedReason: z.string().max(200).nullable(),
  nextRunAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};

function exactlyOneClock(task: { schedule: unknown; trigger: unknown }, context: z.RefinementCtx) {
  if ((task.schedule === null) === (task.trigger === null))
    context.addIssue({ code: 'custom', path: ['schedule'], message: '一条任务只能按时间或用一种触发。' });
}

export const scheduledTaskSchema = z.object(taskFields).strict().superRefine(exactlyOneClock);
export type ScheduledTask = z.infer<typeof scheduledTaskSchema>;

export const scheduledTaskViewSchema = z.object({ ...taskFields,
  /** Title of the conversation the next run will land in, resolved at read time. */
  sessionTitle: z.string().max(200).nullable(),
}).strict();
export type ScheduledTaskView = z.infer<typeof scheduledTaskViewSchema>;

/** A write carries only what can change; identity and bookkeeping stay with the owner. */
export const scheduledTaskDraftSchema = z.object({
  name: z.string().trim().min(1).max(2000),
  schedule: scheduledTaskScheduleSchema.nullable(),
  trigger: scheduledTaskTriggerSchema.nullable(),
  target: scheduledTaskTargetSchema,
}).strict().superRefine(exactlyOneClock);
export type ScheduledTaskDraft = z.infer<typeof scheduledTaskDraftSchema>;

export const scheduledTaskCreateSchema = z.object({
  requestId: z.uuid(),
  /** A client that already chose an id makes a retry land on the same task. */
  taskId: z.uuid().nullable(),
  draft: scheduledTaskDraftSchema,
  source: z.enum(['page', 'assistant']),
}).strict();
export type ScheduledTaskCreate = z.infer<typeof scheduledTaskCreateSchema>;

export const scheduledTaskUpdateSchema = z.object({ requestId: z.uuid(), taskId: z.uuid(),
  draft: scheduledTaskDraftSchema }).strict();
export const scheduledTaskCommandSchema = z.object({
  requestId: z.uuid(), taskId: z.uuid(), autoRun: z.boolean().optional(),
}).strict();
export const scheduledTaskRemoveSchema = z.object({ requestId: z.uuid(), taskId: z.uuid() }).strict();

export const scheduledTaskCreateResultSchema = z.object({
  task: scheduledTaskViewSchema,
  /** True when an identical task already existed and this call returned it instead of adding one. */
  duplicate: z.boolean(),
}).strict();
export type ScheduledTaskCreateResult = z.infer<typeof scheduledTaskCreateResultSchema>;

export const scheduledTaskRunReasonSchema = z.enum(['schedule', 'manual', 'inbox', 'deadline']);
export type ScheduledTaskRunReason = z.infer<typeof scheduledTaskRunReasonSchema>;
export const scheduledTaskRunStateSchema = z.enum(['waiting', 'running', 'completed', 'failed', 'missed', 'skipped']);
export const scheduledTaskDeliverySchema = z.enum(['none', 'sent', 'pending', 'failed']);

export const scheduledTaskRunSchema = z.object({
  runId: z.uuid(),
  taskId: z.uuid(),
  identity: spaceIdentitySchema,
  reason: scheduledTaskRunReasonSchema,
  /** The instant this run was due (or the moment a manual run was asked for). */
  scheduledFor: z.iso.datetime(),
  sessionId: z.uuid(),
  state: scheduledTaskRunStateSchema,
  delivery: scheduledTaskDeliverySchema,
  /** Why it failed, which events fired, or that it was delivered late. */
  note: z.string().max(500).nullable(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
}).strict();
export type ScheduledTaskRun = z.infer<typeof scheduledTaskRunSchema>;

export const scheduledTaskHomeSchema = z.object({
  tasks: z.array(scheduledTaskViewSchema),
  /** The most recent runs across every task, newest first. */
  runs: z.array(scheduledTaskRunSchema).max(200),
}).strict();
export type ScheduledTaskHome = z.infer<typeof scheduledTaskHomeSchema>;

export const scheduledTaskDetailSchema = z.object({
  task: scheduledTaskViewSchema,
  runs: z.array(scheduledTaskRunSchema),
}).strict();

/** The conversation marks a user message with the task that produced it. */
export const scheduledTaskSourceSchema = z.object({
  taskId: z.uuid(), name: z.string().min(1).max(200), runId: z.uuid(),
}).strict();
export type ScheduledTaskSource = z.infer<typeof scheduledTaskSourceSchema>;

export const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function chinaDate(date: Date): { year: number; month: number; day: number; weekday: number } {
  const shifted = new Date(date.getTime() + CHINA_OFFSET_MS);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay() };
}

/** Resolve a China-time wall clock to its UTC instant. China has no daylight saving. */
export function chinaInstant(date: string, time: string): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - CHINA_OFFSET_MS);
}

export function chinaDateString(date: Date): string {
  const { year, month, day } = chinaDate(date);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function chinaTimeString(date: Date): string {
  const shifted = new Date(date.getTime() + CHINA_OFFSET_MS);
  return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * The first occurrence strictly after `after`. Null means this clock has no future left
 * (`once` passed, or the last of `dates` passed). `anchor` starts an `every-hours` clock;
 * without it the first run lands one interval after `after`.
 */
export function nextScheduledRun(schedule: ScheduledTaskSchedule, after: Date, anchor?: Date): Date | null {
  if (schedule.kind === 'once') {
    const at = chinaInstant(schedule.date, schedule.time);
    return at <= after ? null : at;
  }
  if (schedule.kind === 'every-hours') {
    const step = schedule.hours * HOUR_MS;
    const base = anchor ?? after;
    if (base > after) return base;
    const periods = Math.floor((after.getTime() - base.getTime()) / step) + 1;
    return new Date(base.getTime() + periods * step);
  }
  if (schedule.kind === 'dates') {
    const candidates = schedule.dates.map(date => chinaInstant(date, schedule.time))
      .filter(at => at > after).sort((a, b) => a.getTime() - b.getTime());
    return candidates[0] ?? null;
  }
  const today = chinaDate(after);
  for (let offset = 0; offset <= 8; offset++) {
    const date = addDays(`${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`, offset);
    const candidate = chinaInstant(date, schedule.time);
    if (candidate <= after) continue;
    const weekday = chinaDate(candidate).weekday;
    if (schedule.kind === 'workdays' && (weekday === 0 || weekday === 6)) continue;
    if (schedule.kind === 'weekly' && !schedule.weekdays.includes(weekday === 0 ? 7 : weekday)) continue;
    return candidate;
  }
  return null;
}

/** A stable digest of everything that makes two tasks "the same task" for the duplicate rule. */
export function scheduledTaskSignature(draft: ScheduledTaskDraft): string {
  const normalize = (value: unknown): unknown => Array.isArray(value) ? [...value].map(normalize).sort()
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, normalize(item)]))
      : value;
  return JSON.stringify(normalize({ name: draft.name.trim(), schedule: draft.schedule, trigger: draft.trigger, target: draft.target }));
}

/** Human wording shared by the rail, the task page and the assistant's tool result. */
export function describeScheduledTaskSchedule(schedule: ScheduledTaskSchedule): string {
  if (schedule.kind === 'once') return `${schedule.date} ${schedule.time}`;
  if (schedule.kind === 'daily') return `每天 ${schedule.time}`;
  if (schedule.kind === 'workdays') return `工作日 ${schedule.time}`;
  if (schedule.kind === 'weekly') {
    const names = ['一', '二', '三', '四', '五', '六', '日'];
    return `每周${schedule.weekdays.map(day => names[day - 1]).join('、')} ${schedule.time}`;
  }
  if (schedule.kind === 'every-hours') return `每 ${schedule.hours} 小时`;
  return `${schedule.dates.join('、')} ${schedule.time}`;
}

export function describeScheduledTaskTrigger(trigger: ScheduledTaskTrigger): string {
  const parts: string[] = [];
  if (trigger.events.length) parts.push(`收件箱：${trigger.events.map(event => scheduledTaskEventLabels[event]).join('、')}`);
  if (trigger.deadline)
    parts.push(`截止前 ${Math.round(trigger.deadline.advanceMinutes / 60 * 10) / 10} 小时提醒`);
  return parts.join('，') || '未设置触发';
}

/** The assistant's one task tool. The page uses the same draft shape, so both write identical records. */
export const scheduledTaskToolCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), name: z.string().trim().min(1).max(2000),
    schedule: scheduledTaskToolScheduleSchema.nullable(), trigger: scheduledTaskTriggerSchema.nullable(),
    target: scheduledTaskTargetSchema.nullable() }).strict(),
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('view'), taskId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(200).nullable().optional() }).strict(),
  z.object({ action: z.literal('update'), taskId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(2000).nullable().optional(),
    changes: z.object({ name: z.string().trim().min(1).max(2000).optional(),
      schedule: scheduledTaskToolScheduleSchema.nullable().optional(),
      trigger: scheduledTaskTriggerSchema.nullable().optional(),
      target: scheduledTaskTargetSchema.optional() }).strict() }).strict(),
  z.object({ action: z.literal('pause'), taskId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(2000).nullable().optional() }).strict(),
  z.object({ action: z.literal('resume'), taskId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(2000).nullable().optional() }).strict(),
  z.object({ action: z.literal('remove'), taskId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(2000).nullable().optional() }).strict(),
  z.object({ action: z.literal('run'), taskId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(2000).nullable().optional() }).strict(),
]);
export type ScheduledTaskToolCommand = z.infer<typeof scheduledTaskToolCommandSchema>;

/** What the student assistant sees. The host closes over the current identity and conversation. */
export interface ScheduledTaskPort {
  list(): Promise<ScheduledTaskView[]>;
  read(taskId: string): Promise<{ task: ScheduledTaskView; runs: ScheduledTaskRun[] }>;
  create(input: { name: string; schedule: ScheduledTaskSchedule | null; trigger: ScheduledTaskTrigger | null;
    target: ScheduledTaskTarget | null }): Promise<ScheduledTaskCreateResult>;
  update(taskId: string, changes: { name?: string; schedule?: ScheduledTaskSchedule | null;
    trigger?: ScheduledTaskTrigger | null; target?: ScheduledTaskTarget }): Promise<ScheduledTaskView>;
  setPaused(taskId: string, paused: boolean): Promise<ScheduledTaskView>;
  remove(taskId: string): Promise<void>;
  run(taskId: string): Promise<ScheduledTaskRun>;
}
