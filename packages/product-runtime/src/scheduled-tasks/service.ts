import { createHash, randomUUID } from 'node:crypto';
import { StorageError } from '@xunjie/storage';
import type { AgentSessionPort } from '@xunjie/contracts/agent-service';
import { createAgentSessionSchema, type AgentSession } from '@xunjie/contracts/agent-sessions';
import type { CourseInbox } from '@xunjie/contracts/course-inbox';
import type { LearningActivity } from '@xunjie/contracts/learning-data';
import { scheduledTaskDraftSchema, nextScheduledRun, chinaDateString, chinaTimeString,
  type ScheduledTaskCreate, type ScheduledTaskCreateResult, type ScheduledTaskDraft, type ScheduledTaskPort,
  type ScheduledTaskRun, type ScheduledTaskRunReason, type ScheduledTaskTarget, type ScheduledTaskView } from '@xunjie/contracts/scheduled-tasks';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { createLearningData } from '@xunjie/learning-space/learning-data';
import type { ChannelSessionDirectory } from '../assistant-channels/router.js';
import { waitForAssistantReply } from '../assistant-channels/reply.js';
import { selectDeadlineNotifications } from './deadlines.js';

type TasksOwner = ReturnType<typeof createLearningData>['scheduledTasks'];
type Task = Awaited<ReturnType<TasksOwner['read']>>;

/** A run id derived from the due instant keeps a restart from starting the same run twice. */
function stableUuid(value: string) {
  const bytes = createHash('sha256').update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 15) | 64; bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function chineseTime(at: Date): string {
  return `${chinaDateString(at)} ${chinaTimeString(at)}`;
}

function truncate(value: string, max: number) {
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
}

/**
 * Scheduled tasks reuse the same session service the page uses. A run is a normal input
 * whose context names its task, so the conversation feed can point back at the task.
 */
export function createScheduledTaskService(options: {
  tasks: TasksOwner;
  sessions: ChannelSessionDirectory;
  agent(identity: SpaceIdentity, sessionId: string): Promise<AgentSessionPort>;
  identity(): Promise<SpaceIdentity>;
  authorize(identity: SpaceIdentity): Promise<void>;
  push(identity: SpaceIdentity, sessionId: string, text: string, runId?: string): Promise<'none' | 'sent' | 'pending' | 'failed'>;
  inbox?: { read(identity: SpaceIdentity, side: 'student'): Promise<CourseInbox> };
  activities(identity: SpaceIdentity): Promise<{ activities: readonly LearningActivity[] }>;
  log(message: string, error?: unknown): void;
}) {
  let ticking: Promise<void> | null = null;

  async function personal(): Promise<SpaceIdentity> {
    const identity = await options.identity();
    await options.authorize(identity);
    return identity;
  }

  async function sessionTitle(identity: SpaceIdentity, task: Task): Promise<string | null> {
    const sessionId = task.target.mode === 'session' ? task.target.sessionId : task.standingSessionId;
    if (!sessionId) return null;
    const session = await options.sessions.read(identity, sessionId).catch(() => null);
    return session && !session.deleted && !session.archived ? session.title : null;
  }

  async function view(identity: SpaceIdentity, task: Task): Promise<ScheduledTaskView> {
    return options.tasks.view(task, await sessionTitle(identity, task));
  }

  async function home(identity: SpaceIdentity) {
    const tasks = await options.tasks.list(identity);
    return { tasks: await Promise.all(tasks.map(task => view(identity, task))),
      runs: await options.tasks.runs(identity, undefined, 200) };
  }

  async function read(identity: SpaceIdentity, taskId: string) {
    const task = await options.tasks.read(identity, taskId);
    return { task: await view(identity, task), runs: await options.tasks.runs(identity, taskId) };
  }

  function nextRunFor(draft: ScheduledTaskDraft, anchor = new Date()): string | null {
    if (!draft.schedule) return null;
    const next = nextScheduledRun(draft.schedule, anchor, anchor);
    if (!next) throw new StorageError('invalid');
    return next.toISOString();
  }

  async function checkTarget(identity: SpaceIdentity, target: ScheduledTaskTarget): Promise<void> {
    if (target.mode !== 'session') return;
    const session = await options.sessions.read(identity, target.sessionId).catch(() => null);
    if (!session || session.deleted || session.archived) throw new StorageError('missing');
  }

  async function create(identity: SpaceIdentity, input: ScheduledTaskCreate): Promise<ScheduledTaskCreateResult> {
    const draft: ScheduledTaskDraft = scheduledTaskDraftSchema.parse(input.draft);
    await checkTarget(identity, draft.target);
    const nextRunAt = nextRunFor(draft);
    const result = await options.tasks.create(identity, { taskId: input.taskId ?? undefined, draft, nextRunAt });
    return { task: await view(identity, result.task), duplicate: result.duplicate };
  }

  async function update(identity: SpaceIdentity, taskId: string, draft: ScheduledTaskDraft): Promise<ScheduledTaskView> {
    await checkTarget(identity, draft.target);
    const task = await options.tasks.update(identity, taskId, draft, nextRunFor(draft));
    return view(identity, task);
  }

  async function setPaused(identity: SpaceIdentity, taskId: string, paused: boolean): Promise<ScheduledTaskView> {
    const task = await options.tasks.read(identity, taskId);
    const nextRunAt = paused ? task.nextRunAt : nextRunFor(draftOf(task), new Date());
    return view(identity, await options.tasks.setPaused(identity, taskId, paused, null, nextRunAt));
  }

  function draftOf(task: Task): ScheduledTaskDraft {
    return scheduledTaskDraftSchema.parse({ name: task.name, schedule: task.schedule, trigger: task.trigger, target: task.target });
  }

  async function remove(identity: SpaceIdentity, taskId: string): Promise<void> {
    await options.tasks.remove(identity, taskId);
  }

  async function targetSession(identity: SpaceIdentity, task: Task): Promise<AgentSession> {
    const shortName = task.name.replace(/\s+/g, ' ').slice(0, 40);
    const title = task.target.mode === 'new'
      ? `定时任务 · ${shortName} · ${chinaDateString(new Date())}`
      : `定时任务 · ${shortName}`;
    const createSession = () => options.sessions.create(identity, createAgentSessionSchema.parse({
      requestId: randomUUID(), sessionId: randomUUID(), scenario: 'student-assistant', title }));
    if (task.target.mode === 'session') {
      const session = await options.sessions.read(identity, task.target.sessionId).catch(() => null);
      if (!session || session.deleted || session.archived) throw new StorageError('missing');
      return session;
    }
    if (task.target.mode === 'new') return createSession();
    if (task.standingSessionId) {
      const session = await options.sessions.read(identity, task.standingSessionId).catch(() => null);
      if (session && !session.deleted && !session.archived) return session;
    }
    const session = await createSession();
    await options.tasks.advance(identity, task.taskId, { nextRunAt: task.nextRunAt, standingSessionId: session.sessionId });
    return session;
  }

  async function execute(identity: SpaceIdentity, task: Task, runId: string, text: string,
    runSession?: AgentSession): Promise<ScheduledTaskRun> {
    try {
      const session = runSession ?? await targetSession(identity, task);
      const port = await options.agent(identity, session.sessionId);
      const before = await port.conversation(identity, session.sessionId).catch(() => null);
      const queued = !!before && (before.turns.some(turn => turn.state === 'active')
        || before.inputs.some(input => input.state === 'pending'));
      const receipt = await port.submit(identity, { requestId: randomUUID(), sessionId: session.sessionId, text,
        context: { scheduledTask: { taskId: task.taskId, name: task.name, runId } }, delivery: 'queue' });
      const reply = await waitForAssistantReply(port, identity, session.sessionId, receipt.inputId);
      if (!reply) throw new Error('助手这次没有给出回复，任务没有完成。');
      const delivery = await options.push(identity, session.sessionId, reply, runId);
      await options.tasks.finishRun(identity, runId, { state: 'completed', delivery,
        note: queued ? '开始时会话正忙，已排队等待当前回合结束。' : null });
    } catch (error) {
      options.log('定时任务运行失败', error);
      const note = error instanceof StorageError ? `运行没完成（${error.code}）` : truncate(error instanceof Error ? error.message : '运行没完成', 500);
      if (error instanceof StorageError && error.code === 'missing')
        await options.tasks.setPaused(identity, task.taskId, true, '绑定的会话已归档或删除，任务已停住。', null).catch(() => {});
      await options.tasks.finishRun(identity, runId, { state: 'failed', delivery: 'none', note }).catch(() => {});
    }
    const runs = await options.tasks.runs(identity, task.taskId, 20);
    return runs.find(run => run.runId === runId) ?? {
      runId, taskId: task.taskId, identity, reason: 'manual', scheduledFor: new Date().toISOString(),
      sessionId: '', state: 'failed', delivery: 'none', note: null, startedAt: null, finishedAt: null };
  }

  async function claim(identity: SpaceIdentity, task: Task, reason: ScheduledTaskRunReason,
    scheduledFor: Date): Promise<{ runId: string; claimed: boolean; session: AgentSession }> {
    const session = await targetSession(identity, task);
    const runId = stableUuid(`${task.taskId}:${scheduledFor.toISOString()}:${reason}`);
    const result = await options.tasks.claimRun(identity, { runId, taskId: task.taskId, reason,
      scheduledFor: scheduledFor.toISOString(), sessionId: session.sessionId });
    if (!result.claimed && !['waiting', 'running'].includes(result.run.state))
      return { runId, claimed: false, session };
    return { runId, claimed: result.claimed || result.run.state === 'waiting', session };
  }

  async function runNow(identity: SpaceIdentity, taskId: string): Promise<ScheduledTaskRun> {
    const task = await options.tasks.read(identity, taskId);
    const at = new Date();
    let claimedRun: { runId: string; claimed: boolean; session: AgentSession };
    try { claimedRun = await claim(identity, task, 'manual', at); }
    catch (error) {
      if (error instanceof StorageError && error.code === 'missing')
        await options.tasks.setPaused(identity, task.taskId, true, '绑定的会话已归档或删除，任务已停住。', null).catch(() => {});
      throw error;
    }
    if (!claimedRun.claimed) throw new StorageError('conflict');
    void execute(identity, task, claimedRun.runId, task.name, claimedRun.session);
    const runs = await options.tasks.runs(identity, taskId, 20);
    const run = runs.find(item => item.runId === claimedRun.runId);
    if (!run) throw new StorageError('unavailable');
    return run;
  }

  /** Advance the clock before the turn starts, so a slow run cannot be claimed twice. */
  async function runScheduled(identity: SpaceIdentity, task: Task, reason: ScheduledTaskRunReason,
    scheduledFor: Date, text: string, watermark?: Task['watermark']): Promise<void> {
    const nextRunAt = task.schedule
      ? (task.schedule.kind === 'once' ? null
        : nextScheduledRun(task.schedule, new Date(), new Date(task.createdAt))?.toISOString() ?? null)
      : task.nextRunAt;
    await options.tasks.advance(identity, task.taskId, { nextRunAt, watermark });
    let claimedRun: { runId: string; claimed: boolean; session: AgentSession };
    try { claimedRun = await claim(identity, task, reason, scheduledFor); }
    catch (error) {
      if (error instanceof StorageError && error.code === 'missing')
        await options.tasks.setPaused(identity, task.taskId, true, '绑定的会话已归档或删除，任务已停住。', null).catch(() => {});
      else throw error;
      return;
    }
    if (!claimedRun.claimed) return;
    await execute(identity, task, claimedRun.runId, text, claimedRun.session);
  }

  const eventKinds = { 'new-task': 'new', 'task-update': 'updated', 'teacher-feedback': 'feedback' } as const;

  async function triggerMatch(identity: SpaceIdentity, task: Task, now: Date) {
    const trigger = task.trigger;
    if (!trigger) return null;
    const lines: string[] = [];
    let lastEventAt = task.watermark.lastEventAt;
    let lastDeadline = task.watermark.lastDeadline;
    let reason: ScheduledTaskRunReason = 'inbox';
    const newer = (at: string) => !lastEventAt || new Date(at).getTime() > new Date(lastEventAt).getTime();

    if (options.inbox && trigger.events.length) {
      const inbox = await options.inbox.read(identity, 'student');
      const wanted = new Set<string>(trigger.events.flatMap(event => event === 'teacher-message' ? [] : [eventKinds[event]]));
      const notices = inbox.notices.filter(notice => wanted.has(notice.kind)
        && newer(notice.at) && (!trigger.courseId || notice.courseId === trigger.courseId));
      for (const notice of notices.slice(0, 6)) {
        const label = notice.kind === 'new' ? '新任务' : notice.kind === 'updated' ? '任务更新' : '教师反馈';
        lines.push(`【${label}】课程「${notice.courseName}」：${notice.title}（${chineseTime(new Date(notice.at))}）`);
      }
      const newestNotice = notices.reduce<string | null>((newest, notice) =>
        !newest || new Date(notice.at) > new Date(newest) ? notice.at : newest, null);
      if (newestNotice && (!lastEventAt || new Date(newestNotice) > new Date(lastEventAt))) lastEventAt = newestNotice;
      if (trigger.events.includes('teacher-message')) {
        const threads = inbox.threads.filter(thread => thread.unread > 0 && newer(thread.lastAt)
          && (!trigger.courseId || thread.courseId === trigger.courseId));
        for (const thread of threads.slice(0, 4))
          lines.push(`【教师消息】课程「${thread.courseName}」· ${thread.personName}：${thread.preview}（${chineseTime(new Date(thread.lastAt))}）`);
        const newestThread = threads.reduce<string | null>((newest, thread) =>
          !newest || new Date(thread.lastAt) > new Date(newest) ? thread.lastAt : newest, null);
        if (newestThread && (!lastEventAt || new Date(newestThread) > new Date(lastEventAt))) lastEventAt = newestThread;
      }
    }

    if (trigger.deadline) {
      const { activities } = await options.activities(identity);
      const scope = trigger.deadline.scope;
      const matching = activities.filter(activity => activity.status === 'open' && activity.course?.deadlineAt)
        .filter(activity => scope.kind === 'all' || (scope.kind === 'course' ? activity.course!.courseId === scope.courseId
          : scope.taskIds.includes(activity.course!.taskId)));
      const candidates = matching.map(activity => ({ activity, at: new Date(activity.course!.deadlineAt!),
        key: `${activity.course!.releaseId}:${activity.course!.deadlineAt}` }))
        .filter(item => item.at > now || item.at.getTime() > Date.parse(lastDeadline?.at ?? '1970-01-01T00:00:00.000Z'))
        .filter(item => item.at > now
          ? item.at.getTime() - now.getTime() <= trigger.deadline!.advanceMinutes * 60_000
          : item.at.getTime() > Date.parse(task.createdAt));
      const selected = selectDeadlineNotifications(candidates.map(item => ({ key: item.key, at: item.at })),
        lastDeadline, now);
      for (const selection of selected) {
        const item = candidates.find(candidate => candidate.key === selection.candidate.key)!;
        if (selection.overdue) {
          lines.push(`【截止提醒】课程「${item.activity.course!.courseName}」的「${item.activity.course!.taskTitle}」已在 ${chineseTime(item.at)} 截止。`);
        } else {
          const minutes = Math.max(1, Math.round((item.at.getTime() - now.getTime()) / 60_000));
          const remaining = minutes >= 60 ? `约 ${Math.round(minutes / 6) / 10} 小时` : `约 ${minutes} 分钟`;
          lines.push(`【截止提醒】课程「${item.activity.course!.courseName}」的「${item.activity.course!.taskTitle}」将在 ${chineseTime(item.at)} 截止，还有${remaining}。`);
        }
        lastDeadline = { key: item.key, at: item.at.toISOString() };
        reason = 'deadline';
      }
    }

    if (!lines.length) return null;
    return { text: `${task.name}\n\n${lines.join('\n')}`, watermark: { lastEventAt, lastDeadline }, reason };
  }

  async function tick(): Promise<void> {
    if (ticking) return ticking;
    ticking = (async () => {
      const identity = await personal();
      const now = new Date();
      for (const task of await options.tasks.due(identity, now.toISOString())) {
        const scheduledFor = new Date(task.nextRunAt!);
        await runScheduled(identity, task, 'schedule', scheduledFor, task.name)
          .catch(error => options.log(`定时任务 ${task.taskId} 运行失败`, error));
      }
      for (const task of await options.tasks.triggers(identity)) {
        const match = await triggerMatch(identity, task, now).catch(error => {
          options.log('收件箱触发检查失败', error); return null;
        });
        if (!match) continue;
        await runScheduled(identity, task, match.reason, now, match.text, match.watermark)
          .catch(error => options.log(`触发任务 ${task.taskId} 运行失败`, error));
      }
    })().catch(error => options.log('定时任务调度失败', error)).finally(() => { ticking = null; });
    return ticking;
  }

  /** The assistant's port closes over the current conversation so a bare create binds it by default. */
  function port(identity: SpaceIdentity, sessionId: string): ScheduledTaskPort {
    const draftFor = async (taskId: string, changes: { name?: string; schedule?: ScheduledTaskDraft['schedule'];
      trigger?: ScheduledTaskDraft['trigger']; target?: ScheduledTaskTarget }) => {
      const task = await options.tasks.read(identity, taskId);
      const current = draftOf(task);
      return scheduledTaskDraftSchema.parse({ name: changes.name ?? current.name,
        schedule: changes.schedule === undefined ? current.schedule : changes.schedule,
        trigger: changes.trigger === undefined ? current.trigger : changes.trigger,
        target: changes.target ?? current.target });
    };
    return {
      list: async () => (await home(identity)).tasks,
      read: async taskId => read(identity, taskId),
      create: async input => {
        const target = input.target ?? { mode: 'session' as const, sessionId };
        if (target.mode === 'session' && target.sessionId !== sessionId) {
          const session = await options.sessions.read(identity, target.sessionId).catch(() => null);
          if (!session || session.deleted || session.archived) throw new StorageError('missing');
        }
        return create(identity, { requestId: randomUUID(), taskId: null, source: 'assistant',
          draft: { name: input.name, schedule: input.schedule, trigger: input.trigger, target } });
      },
      update: async (taskId, changes) => update(identity, taskId, await draftFor(taskId, changes)),
      setPaused: (taskId, paused) => setPaused(identity, taskId, paused),
      remove: taskId => remove(identity, taskId),
      run: taskId => runNow(identity, taskId),
    };
  }

  return { home, read, create, update, setPaused, remove, runNow, tick, port, personal };
}
