import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { learningTargetSchema, spaceIdentitySchema, type LearningTarget, type SpaceIdentity } from '@xunjie/contracts/spaces';
import { learningPageSchema, learningReadSchema, learningSearchSchema, personalProjectContentSchema,
  personalProjectCreateSchema, personalProjectSchema, workspaceHistorySearchSchema, type WorkspaceHistorySearch,
  type WorkspaceHistoryMatches, type PersonalProject, type PersonalProjectContent,
  type PersonalProjectCreate, type PersonalProjectMaterialReference, type LearningPage, type LearningDetail } from '@xunjie/contracts/student-learning';
import type { AgentToolResult } from '@xunjie/contracts/agent-runtime';
import type { AgentTool, Facts, ToolCall, ToolContext } from '@xunjie/agent-runtime';
import { completed, errored, fits, json, projectResult, toolFeedbackBytes } from '../../capabilities/tool-support.js';
import { verifyProjectCreation, type CreationQuestionsPort } from '../creation-policy.js';
import { createInboxTool, inboxToolName, type StudentInboxPort } from './inbox-tool.js';
import { chinaDateString, chinaInstant, chinaTimeString, describeScheduledTaskSchedule, describeScheduledTaskTrigger,
  nextScheduledRun, scheduledTaskToolCommandSchema,
  type ScheduledTaskPort, type ScheduledTaskSchedule, type ScheduledTaskToolSchedule,
  type ScheduledTaskView } from '@xunjie/contracts/scheduled-tasks';

export interface WorkspaceSessionReceipt { sessionId: string; activityId: string; target: LearningTarget; ready: boolean; }
export interface ProjectMaterialsReceipt { requestId: string; activityId: string; references: PersonalProjectMaterialReference[]; }
/** Host adapters call the approved session/material domain APIs and return their real receipts. */
export interface LearningToolsHost {
  localPersonalIdentity: SpaceIdentity;
  localLearningTarget: LearningTarget;
  query: { listLearningTasks(input: unknown): Promise<LearningPage>; searchLearning(input: unknown): Promise<LearningPage>;
    readLearning(input: unknown): Promise<LearningDetail> };
  projects: { create(identity: SpaceIdentity, input: PersonalProjectCreate): Promise<PersonalProject>;
    receipt(identity: SpaceIdentity, operationId: string): Promise<PersonalProject | null> };
  /** Real question/answer lookup for creation confirmation; no classifier model. */
  questions: CreationQuestionsPort;
  workspaceSessions: {
    ensure(identity: SpaceIdentity, input: { requestId: string; sessionId: string; activityId: string; target: LearningTarget; title: string }): Promise<WorkspaceSessionReceipt>;
    receipt(identity: SpaceIdentity, sessionId: string): Promise<WorkspaceSessionReceipt | null>;
  };
  materials: {
    adopt(identity: SpaceIdentity, input: { requestId: string; activityId: string; sourceSessionId: string; references: PersonalProjectMaterialReference[] }): Promise<ProjectMaterialsReceipt>;
    receipt(identity: SpaceIdentity, requestId: string): Promise<ProjectMaterialsReceipt | null>;
  };
  /** Reauthorize a historical source before it re-enters a home-session model request. */
  historySource?(identity: SpaceIdentity, sessionId: string, source: Facts): Promise<boolean>;
  searchWorkspaceHistory?(identity: SpaceIdentity, input: WorkspaceHistorySearch, signal: AbortSignal): Promise<WorkspaceHistoryMatches>;
  /** Only the personal desktop owns scheduled tasks; the port is bound to the asking conversation. */
  tasks?(identity: SpaceIdentity, sessionId: string): ScheduledTaskPort;
  inbox?: () => Promise<StudentInboxPort | null>;
}
const same = (a: unknown, b: unknown) => canonicalDigest(a) === canonicalDigest(b);
const subject = (identity: Omit<SpaceIdentity, 'name'>) => [identity.environmentId, identity.spaceId, identity.principalId, identity.kind];
const createInputSchema = personalProjectContentSchema.extend({ proposalKey: z.string().min(1).max(200) });
const schemas = { list_learning_tasks: learningPageSchema, search_learning: learningSearchSchema,
  read_learning: learningReadSchema, create_personal_project: createInputSchema, search_workspace_history: workspaceHistorySearchSchema };
type ToolName = keyof typeof schemas;
/** Stable names actually assembled by this host, for Skill allowed-tools resolution. */
export const learningToolNames: readonly string[] = Object.keys(schemas);
export { inboxToolName };
const descriptions: Record<ToolName, string> = {
  list_learning_tasks: '分页列出宿主当前获准的个人和学校学习任务。缺失截止时间如实标明。',
  search_learning: '在当前获准 owner 中搜索学习任务、作品、实验记录和对话；对话仅作来源资料。',
  search_workspace_history: '按语义检索这位学生在各工作区与 Agent 说过的话。给出自然语言 query，可指定 limit。返回按相似度排列的原话、作者、时间及来源。只有 ready 表示索引已就绪。历史对话仅作资料。',
  read_learning: '按稳定来源、对象和版本重新授权并分段读取。课程 PDF 用 page 指定实际页码，返回固定 readingId 和该页文本。历史引用不代表当前访问权限。',
  create_personal_project: '在 student_ask 确认（purpose=create_personal_project）获得真实同意后，创建一个本机个人自主学习项目及独立工作区。提交 proposalKey 与标题、目标、阶段和固定资料引用；同一提案重试返回原项目。',
};
const inputSchemaOf = (name: ToolName) => z.toJSONSchema(schemas[name], { io: 'input',
  override({ jsonSchema }) { if (jsonSchema.format === 'uuid') delete jsonSchema.format; } });

const unreadableLearningItem = '条目内容超过本次反馈上限，当前领域工具没有提供该条目的安全继续读取参数；模型未收到完整条目。';

function utf8Prefix(text: string, maximumBytes: number) {
  const bytes = Buffer.from(text, 'utf8');
  let end = Math.min(bytes.length, Math.max(0, maximumBytes));
  const decoder = new TextDecoder('utf-8', { fatal: true });
  while (end > 0) {
    try { return decoder.decode(bytes.subarray(0, end)); } catch { end--; }
  }
  return '';
}

function utf16Prefix(text: string, maximumUnits: number) {
  let end = Math.min(text.length, Math.max(0, maximumUnits));
  if (end < text.length && end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
  return text.slice(0, end);
}

type LearningSummaryItem = LearningPage['items'][number] & { excerptTruncated?: boolean; unreadable?: string };

function minimalLearningItem(item: LearningPage['items'][number]): LearningSummaryItem {
  return { reference: item.reference, title: utf8Prefix(item.title, 300), excerpt: '', dueAt: item.dueAt,
    missing: [...item.missing], excerptTruncated: true, unreadable: unreadableLearningItem };
}

function boundedLearningPage(page: LearningPage, query: Record<string, unknown>) {
  let items: LearningSummaryItem[] = page.items.map(item => ({ ...item }));
  let nextOffset = page.nextOffset;
  const projection = () => ({ ...page, query, items, nextOffset });
  const fits = () => Buffer.byteLength(JSON.stringify(projection()), 'utf8') <= toolFeedbackBytes;
  while (!fits()) {
    if (items.length > 1) {
      items = items.slice(0, -1);
      nextOffset = page.offset + items.length;
      continue;
    }
    if (items.length === 1) {
      const item = items[0]!;
      if (item.excerptTruncated && !item.excerpt.length) break;
      if (item.excerptTruncated || !item.excerpt.length) items = [minimalLearningItem(item)];
      else items = [{ ...item, excerpt: utf8Prefix(item.excerpt, Math.floor(Buffer.byteLength(item.excerpt, 'utf8') * 0.75)),
        excerptTruncated: true, unreadable: unreadableLearningItem }];
      continue;
    }
    break;
  }
  let summary = JSON.stringify(projection());
  if (Buffer.byteLength(summary, 'utf8') > toolFeedbackBytes) {
    summary = JSON.stringify({ query, offset: page.offset, limit: page.limit, nextOffset,
      items: items.length ? [minimalLearningItem(items[0]!)] : [],
      unreadable: '学习搜索结果的固定元数据超过反馈上限，模型未收到完整结果。' });
  }
  return { summary, items };
}

/** Concrete scenario tools; the kernel owns the serial loop and result pairing. */
export function createLearningTools(host: LearningToolsHost): AgentTool[] {
  const identity = spaceIdentitySchema.parse(host.localPersonalIdentity), target = learningTargetSchema.parse(host.localLearningTarget);
  if (identity.kind !== 'personal') throw new StorageError('forbidden');

  function checkProject(project: PersonalProject, input: PersonalProjectCreate) {
    if (!same(subject(project.identity), subject(identity)) || !same(project.target, target)
      || project.operationId !== input.operationId || project.sourceSessionId !== input.sourceSessionId
      || project.inputId !== input.inputId || project.responseId !== input.responseId || !same(project.content, input.content))
      throw new StorageError('identity-conflict');
  }
  function checkSession(session: WorkspaceSessionReceipt, project: PersonalProject) {
    if (session.sessionId !== project.workspaceSessionId || session.activityId !== project.activityId
      || !same(session.target, target) || typeof session.ready !== 'boolean') throw new StorageError('identity-conflict');
  }
  function checkMaterials(receipt: ProjectMaterialsReceipt, project: PersonalProject, requestId: string) {
    if (receipt.requestId !== requestId || receipt.activityId !== project.activityId
      || !same(receipt.references, project.content.materialRefs)) throw new StorageError('identity-conflict');
  }
  function workspaceSummary(project: PersonalProject, materialsState: 'adopted' | 'pending' = 'adopted') {
    const workspace = { projectId: project.projectId, activityId: project.activityId, sessionId: project.workspaceSessionId,
      title: project.content.title, goal: project.content.goal, target: project.target, identity: project.identity };
    if (materialsState === 'pending') {
      // Never claim an adopted copy before the material write actually returned a real receipt.
      return { workspace, materials: { status: 'pending', retainedInWorkspace: 0,
        fixedSourceReferences: project.content.materialRefs.length, note: '资料尚未采纳到工作区，待后续补全。' } };
    }
    const retainedLocal = project.content.materialRefs.filter(reference => ['personal-material', 'pdf'].includes(reference.kind)
      && same(reference.owner, project.target) && same(subject(reference.identity), subject(project.identity))).length;
    const materials = { status: 'adopted', retainedInWorkspace: retainedLocal, fixedSourceReferences: project.content.materialRefs.length - retainedLocal,
      note: '本机附件已在工作区独立保留，删除原会话不会破坏这些资料；其余固定来源在读取时重新授权。' };
    return { workspace, materials };
  }

  /** Domain-specific bounded feedback for read_learning; never loses its continuation handle. */
  function readLearningFeedback(detail: LearningDetail): AgentToolResult {
    const originalLength = detail.text.length;
    const reference = json(detail.reference) as Facts;
    let visibleOffset = detail.range.offset;
    let text = detail.text;
    if (visibleOffset > 0 && text.length && /[\uDC00-\uDFFF]/.test(text[0]!)) {
      visibleOffset += 1;
      text = text.slice(1);
    }
    if (text.length && /[\uD800-\uDBFF]/.test(text[text.length - 1]!)) text = text.slice(0, -1);
    const continuation = (nextOffset: number | null): Facts | undefined => nextOffset === null ? undefined : {
      tool: 'read_learning',
      reference,
      ...(detail.pdf ? { page: detail.pdf.page } : {}),
      range: { offset: nextOffset, length: Math.min(3000, Math.max(0, detail.range.total - nextOffset)) },
    };
    let projection: Facts;
    for (;;) {
      const nextOffset = visibleOffset + text.length < detail.range.total
        ? visibleOffset + text.length : null;
      const pdf = detail.pdf ? (text.length === originalLength ? detail.pdf : {
        readingId: detail.pdf.readingId, documentId: detail.pdf.documentId, documentSha256: detail.pdf.documentSha256,
        page: detail.pdf.page, range: detail.pdf.range,
      }) : undefined;
      projection = {
        reference,
        ...(detail.provenance ? { provenance: json(detail.provenance) } : {}),
        ...(pdf ? { pdf } : {}),
        text,
        range: { offset: visibleOffset, length: text.length, total: detail.range.total, nextOffset },
        missing: detail.missing,
        role: 'source-data',
        ...(continuation(nextOffset) ? { readMore: continuation(nextOffset)! } : {}),
      };
      if (Buffer.byteLength(JSON.stringify(projection), 'utf8') <= toolFeedbackBytes || text.length <= 1) break;
      text = utf16Prefix(text, Math.max(1, Math.floor(text.length * 0.75)));
    }
    // The summary is bounded for the model; the complete fixed-version detail stays in data.
    return completed(JSON.stringify(projection), json(detail));
  }

  async function readTool(name: ToolName, call: ToolCall): Promise<AgentToolResult> {
    let result: unknown;
    if (name === 'read_learning') {
      const input = learningReadSchema.parse(call.input);
      const detail = await host.query.readLearning({ ...input, range: { ...input.range, length: Math.min(input.range.length, 3000) } });
      if (detail.pdf && detail.text) return readLearningFeedback(detail);
      if (input.page) return errored(JSON.stringify({ reference: detail.reference, range: detail.range,
        missing: detail.missing, role: 'source-data' }), json({ reference: detail.reference, range: detail.range,
        missing: detail.missing, role: 'source-data' }));
      result = detail.provenance?.course?.helpPolicy.questions === 'disabled' ? { ...detail, text: '',
        range: { offset: input.range.offset, length: 0, total: 0, nextOffset: null },
        missing: [...new Set([...detail.missing, 'course-agent-help-disabled'])] } : detail;
      return readLearningFeedback(result as LearningDetail);
    } else {
      const input = (name === 'list_learning_tasks' ? learningPageSchema : learningSearchSchema).parse(call.input);
      const args = { ...input, limit: Math.min(input.limit, 6) };
      const pageResult = name === 'list_learning_tasks' ? await host.query.listLearningTasks(args) : await host.query.searchLearning(args);
      result = { ...pageResult, items: pageResult.items.map(item => item.provenance?.course?.helpPolicy.questions === 'disabled'
        ? { ...item, excerpt: '', missing: [...new Set([...item.missing, 'course-agent-help-disabled'])] } : item) };
      const bounded = result as LearningPage;
      const query = { ...input } as Record<string, unknown>;
      const boundedPage = boundedLearningPage(bounded, query);
      return completed(boundedPage.summary, json({ ...bounded, query }));
    }
    return projectResult(json(result), JSON.stringify(result));
  }

  async function createTool(call: ToolCall, ctx: ToolContext): Promise<AgentToolResult> {
    const { proposalKey, ...content } = createInputSchema.parse(call.input);
    // Each independent write re-checks the live Turn; a Stop may land after any confirmation read.
    const stopped = async () => { try { await ctx.assertActive(); return false; } catch { return true; } };
    const partial = (project: PersonalProject, pending: 'workspace' | 'materials') => completed(
      JSON.stringify({ ...workspaceSummary(project, pending === 'materials' ? 'adopted' : 'pending'), pending, operationId: project.operationId }),
      json({ operationId: project.operationId, projectId: project.projectId, pending }));
    const failedStage = (project: PersonalProject, pending: 'workspace' | 'materials', error: unknown) => {
      const code = error instanceof StorageError ? error.code : 'unavailable';
      return completed(JSON.stringify({ ...workspaceSummary(project, 'pending'), pending, operationId: project.operationId,
        state: code === 'unavailable' || code === 'upload-unknown' ? 'unknown' : 'error', error: code }),
      json({ operationId: project.operationId, projectId: project.projectId, pending, state: code === 'unavailable' ? 'unknown' : 'error', error: code }));
    };
    const decision = await verifyProjectCreation(
      { sessionId: ctx.sessionId, turnId: ctx.turnId, inputIds: ctx.inputIds, visibleAnswerInputIds: ctx.visibleAnswerInputIds }, identity, content, proposalKey, host.questions);
    if (decision.kind !== 'allow') {
      const reason = decision.kind === 'answer_requires_model_judgment'
        ? '自由文本回答需要主模型在后续 Step 看到真实答案后再判断是否同意；不要猜测同意。'
        : decision.reason;
      return errored(JSON.stringify({ created: false, decision: decision.kind, reason }), json({ decision: decision.kind, reason }));
    }
    // One idempotent business creation per proposal; retrying the same proposal returns the original project.
    const request = personalProjectCreateSchema.parse({ operationId: operationId(`personal-project:${ctx.sessionId}:${proposalKey}`),
      sourceSessionId: ctx.sessionId, inputId: decision.sourceInputId, responseId: decision.questionId, proposalKey, content });
    if (await stopped()) return { kind: 'interrupted', reason: 'turn-stopped' };
    const existing = await host.projects.receipt(identity, request.operationId);
    if (!existing && await stopped()) return { kind: 'interrupted', reason: 'turn-stopped' };
    const project = personalProjectSchema.parse(existing ?? await host.projects.create(identity, request));
    checkProject(project, request);
    // The project is already real; after Stop only retain that fact and never start the next stage.
    if (await stopped()) return partial(project, 'workspace');
    // A receipt that is not ready may only be completed by this explicit write call, never by a read path.
    const workspaceRequestId = operationId(`personal-project-session:${request.operationId}`);
    let session: WorkspaceSessionReceipt | null;
    try {
      session = await host.workspaceSessions.receipt(identity, project.workspaceSessionId);
      if (session) checkSession(session, project);
      if (!session || !session.ready) session = await host.workspaceSessions.ensure(identity, { requestId: workspaceRequestId,
        sessionId: project.workspaceSessionId, activityId: project.activityId, target, title: project.content.title });
    } catch (error) { return failedStage(project, 'workspace', error); }
    if (!session || !session.ready) return partial(project, 'workspace');
    checkSession(session, project);
    if (await stopped()) return partial(project, 'materials');
    const requestId = operationId(`personal-project-materials:${request.operationId}`);
    let materials: ProjectMaterialsReceipt | null;
    try {
      materials = await host.materials.receipt(identity, requestId)
        ?? await host.materials.adopt(identity, { requestId, activityId: project.activityId,
          sourceSessionId: project.sourceSessionId, references: project.content.materialRefs });
    } catch (error) { return failedStage(project, 'materials', error); }
    if (!materials) return partial(project, 'materials');
    checkMaterials(materials, project, requestId);
    const summary = workspaceSummary(project);
    return projectResult(json({ operationId: project.operationId, ...summary }), JSON.stringify(summary));
  }

  // The model only needs the envelope; shapes live in the description and are validated by
  // scheduledTaskToolCommandSchema. Keeping nested unions out of the wire schema keeps the
  // whole tool set inside the model gateway's 24 KB request budget.
  const taskToolSchema = z.object({
    action: z.enum(['create', 'list', 'view', 'update', 'pause', 'resume', 'remove', 'run']),
    name: z.string().max(2000).optional(),
    schedule: z.unknown().optional(),
    trigger: z.unknown().optional(),
    target: z.unknown().optional(),
    taskId: z.string().optional(),
    changes: z.unknown().optional(),
  }).strict();
  const taskInputSchema = z.toJSONSchema(taskToolSchema, { io: 'input',
    override({ jsonSchema }) { if (jsonSchema.format === 'uuid') delete jsonSchema.format; } });
  const taskDescription = '定时任务：到点或以收件箱事件触发时，让本会话助手主动说一次话。'
    + 'action=create 时给 name，以及 schedule 或 trigger（二选一）。时间都用中国时间：'
    + 'schedule 支持 {"kind":"once","date":"2026-12-07","time":"09:00"}、{"kind":"once","inMinutes":1}、'
    + '{"kind":"daily","time":"08:30"}、{"kind":"workdays","time":"08:30"}、'
    + '{"kind":"weekly","time":"09:00","weekdays":[1,3]}、{"kind":"every-hours","hours":2}、'
    + '{"kind":"dates","time":"09:00","dates":["2026-12-08"]}。“一分钟后”用 inMinutes:1，不要填当前这一分钟。'
    + 'trigger 至少给 events 或 deadline：events 可取 new-task、task-update、teacher-feedback、teacher-message；'
    + 'courseId 为空表示全部课程；deadline 如 {"advanceMinutes":720,"scope":{"kind":"all"}}。'
    + 'target 省略时绑定当前会话；也可 continue（接续新会话）、new（每次新会话）或 session+sessionId。'
    + '其他 action：list、view、update、pause、resume、remove、run；update 在 changes 里放要改的字段。'
    + '用 taskId 或准确的 name 定位任务；同名多条会列出候选 taskId，直接用它重试。重复创建会返回原条目。这一步完成后，没有其他待办就直接回复；不要为了验证重复调用。';

  const taskClock = (task: ScheduledTaskView) => task.schedule ? describeScheduledTaskSchedule(task.schedule)
    : task.trigger ? describeScheduledTaskTrigger(task.trigger) : '未设置';
  const taskTarget = (task: ScheduledTaskView) => task.target.mode === 'session' ? `会话「${task.sessionTitle ?? '已不存在的会话'}」`
    : task.target.mode === 'new' ? '每次新会话' : `接续「${task.sessionTitle ?? '下一条新会话'}」`;
  const taskNext = (task: ScheduledTaskView) => task.paused ? '已暂停' : !task.nextRunAt ? '等待触发'
    : `下次 ${chinaDateString(new Date(task.nextRunAt))} ${chinaTimeString(new Date(task.nextRunAt))}`;
  const taskLine = (task: ScheduledTaskView, withId = false) =>
    `• ${task.name}${withId ? `（${task.taskId}）` : ''} — ${taskClock(task)}；${taskTarget(task)}；${taskNext(task)}`;
  const runLabels = { schedule: '按时间', manual: '立即运行', inbox: '收件箱', deadline: '截止提醒' } as const;
  const stateLabels = { waiting: '排队', running: '运行中', completed: '完成', failed: '失败', missed: '错过', skipped: '跳过' } as const;

  function absoluteTaskSchedule(schedule: ScheduledTaskToolSchedule | null | undefined):
    ScheduledTaskSchedule | null | undefined {
    if (schedule === undefined || schedule === null || schedule.kind !== 'once' || !('inMinutes' in schedule))
      return schedule;
    const now = Date.now();
    const at = new Date(now + schedule.inMinutes * 60_000);
    at.setSeconds(0, 0);
    if (at.getTime() <= now) at.setMinutes(at.getMinutes() + 1);
    return { kind: 'once', date: chinaDateString(at), time: chinaTimeString(at) };
  }

  function noFuture(schedule: ScheduledTaskSchedule | null | undefined, at: Date): boolean {
    if (!schedule) return false;
    if (schedule.kind === 'once') return chinaInstant(schedule.date, schedule.time) <= at;
    return nextScheduledRun(schedule, at) === null;
  }

  /** A model can retry the same create in one Turn with a reordered title. Keep that
   * retry from becoming a second visible task; different clocks or triggers still pass. */
  const turnCreates = new Map<string, { names: string[]; keys: Set<string> }>();
  const nameCore = (name: string) => name
    .replace(/提醒|任务|定时|每天|每日|每周|每次|一次|早上|上午|下午|晚上|凌晨|早晨|傍晚|中午|明天|今天|后天|大后天|早|晚|我|的|帮我|请/g, '')
    .replace(/周|星期|礼拜|半/g, '')
    .replace(/[\d一二三四五六七八九十两]+点/g, '')
    .replace(/[一二三四五六七八九十两]/g, '')
    .replace(/[\d:：]+/g, '')
    .replace(/[年月日号时分秒]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
  const createKey = (name: string, schedule: ScheduledTaskSchedule | null, trigger: unknown) => {
    const stripped = nameCore(name);
    const nameKey = stripped || [...name.replace(/[^\p{L}\p{N}]/gu, '')].sort().join('');
    return JSON.stringify({ nameKey, schedule, trigger });
  };
  function priorCreate(turnId: string, key: string): string | undefined {
    const prior = turnCreates.get(turnId);
    if (!prior || !prior.keys.has(key)) return undefined;
    return prior.names[0];
  }
  function rememberCreate(turnId: string, name: string, key: string) {
    if (turnCreates.size > 200) turnCreates.delete(turnCreates.keys().next().value!);
    const prior = turnCreates.get(turnId);
    if (prior) { prior.keys.add(key); prior.names.push(name); }
    else turnCreates.set(turnId, { names: [name], keys: new Set([key]) });
  }
  const turnMutations = new Map<string, string>();
  const mutationLabel: Record<string, string> = {
    create: '创建', update: '更新', pause: '暂停', resume: '恢复', remove: '删除', run: '运行',
  };
  function rememberMutation(turnId: string, action: string) {
    if (turnMutations.size > 200) turnMutations.delete(turnMutations.keys().next().value!);
    turnMutations.set(turnId, action);
  }

  function taskFailure(error: unknown): AgentToolResult {
    if (error instanceof StorageError && error.code === 'missing')
      return errored('没有找到这条任务。请先用 list 或 view 按名称确认，再重试。');
    if (error instanceof StorageError && error.code === 'invalid')
      return errored('任务参数不符合要求：时间、触发条件或目标需要满足工具说明，并且必须留一个未来的时间或触发条件。');
    if (error instanceof StorageError && error.code === 'forbidden')
      return errored('当前空间不能操作这条定时任务。');
    throw error;
  }

  const turnCalls = new Map<string, Map<string, number>>();
  const turnResults = new Map<string, Extract<AgentToolResult, { kind: 'completed' }>>();
  const turnResultReplays = new Map<string, number>();
  const turnCreateResults = new Map<string, Extract<AgentToolResult, { kind: 'completed' }>>();
  const stable = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
    return JSON.stringify(value);
  };
  function repeated(turnId: string, signature: string, action: string): boolean {
    if (turnCalls.size > 200) turnCalls.delete(turnCalls.keys().next().value!);
    const calls = turnCalls.get(turnId) ?? new Map<string, number>();
    const count = (calls.get(signature) ?? 0) + 1;
    calls.set(signature, count);
    turnCalls.set(turnId, calls);
    return count > (['list', 'view', 'create', 'update', 'pause', 'resume', 'remove', 'run'].includes(action) ? 1 : 2);
  }


  async function scheduledTaskTool(call: ToolCall, ctx: ToolContext): Promise<AgentToolResult> {
    const replayable = new Set(['create', 'list', 'view', 'update', 'pause', 'resume', 'remove']);
    const remember = (signature: string, action: string,
      result: Extract<AgentToolResult, { kind: 'completed' }>) => {
      if (result.outcome === 'success' && replayable.has(action)) {
        if (turnResults.size > 500) turnResults.delete(turnResults.keys().next().value!);
        turnResults.set(`${ctx.turnId}\0${signature}`, result);
      }
      return result;
    };
    const replayNote = (action: string) => action === 'create'
      ? '这条任务本回合已经创建成功，就是下面这一条，不要再次创建。'
      : '这是本回合刚返回的同一份结果，直接使用，不要再次调用。';
    const port = host.tasks?.(ctx.identity, ctx.sessionId);
    if (!port) return errored('定时任务只在这台电脑的个人空间里可用。');

    async function taskLocator(input: { taskId?: string | null | undefined; name?: string | null | undefined }):
      Promise<{ taskId?: string; error?: string }> {
      const explicit = typeof input.taskId === 'string' ? input.taskId.trim() : '';
      if (explicit) return { taskId: explicit };
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name) return { error: '请给 taskId 或任务名称。' };
      const matches = (await port!.list()).filter(task => task.name === name);
      if (matches.length === 1) return { taskId: matches[0]!.taskId };
      if (matches.length > 1) {
        const lines = matches.slice(0, 5).map(task => `${task.taskId}（${taskClock(task)}；${taskTarget(task)}）`);
        return { error: `有 ${matches.length} 条任务都叫「${name}」，请直接用 taskId 指定：\n${lines.join('\n')}`
          + `${matches.length > 5 ? '\n只列了前 5 条。' : ''}` };
      }
      return { error: `没有找到名为「${name}」的任务。请先用 list 查看。` };
    }

    const raw = call.input && typeof call.input === 'object' ? { ...call.input } as Record<string, unknown> : call.input;
    if (raw && typeof raw === 'object') {
      if (raw.action === 'create') {
        const target = raw.target;
        if (target && typeof target === 'object') {
          const value = target as Record<string, unknown>;
          if (value.mode === 'session' && !('sessionId' in value)) raw.target = null;
        }
        raw.schedule ??= null; raw.trigger ??= null; raw.target ??= null;
      }
      const normalizeTrigger = (value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        const trigger = { ...(value as Record<string, unknown>) };
        if (trigger.events === undefined) trigger.events = [];
        if (typeof trigger.events === 'string') trigger.events = [trigger.events];
        const scope = trigger.scope as Record<string, unknown> | undefined;
        if (scope && typeof scope === 'object') {
          if (scope.kind === 'course' && typeof scope.courseId === 'string') trigger.courseId = scope.courseId;
          if (scope.kind === 'all') trigger.courseId = null;
          delete trigger.scope;
        }
        if (trigger.courseId === undefined || trigger.courseId === '') trigger.courseId = null;
        if (trigger.deadline === undefined) trigger.deadline = null;
        return trigger;
      };
      if (raw.trigger) raw.trigger = normalizeTrigger(raw.trigger);
      if (raw.action === 'update' && raw.changes && typeof raw.changes === 'object') {
        const changes = { ...raw.changes } as Record<string, unknown>;
        if (changes.trigger) changes.trigger = normalizeTrigger(changes.trigger);
        raw.changes = changes;
      }
      if (raw.action === 'update' && raw.changes && typeof raw.changes === 'object') {
        const changes = { ...raw.changes } as Record<string, unknown>;
        const target = changes.target;
        if (target && typeof target === 'object') {
          const value = target as Record<string, unknown>;
          if (value.mode === 'session' && !('sessionId' in value))
            changes.target = { mode: 'session', sessionId: ctx.sessionId };
        }
        raw.changes = changes;
      }
    }
    const command = scheduledTaskToolCommandSchema.safeParse(raw);
    if (!command.success) return errored('任务参数不完整或时间格式不对，请按工具说明补齐。');
    const input = command.data;
    const signature = stable(raw);
    const cacheKey = `${ctx.turnId}\0${signature}`;
    const cached = turnResults.get(cacheKey);
    if (cached && replayable.has(input.action)) {
      const replays = (turnResultReplays.get(cacheKey) ?? 0) + 1;
      if (replays <= 1) {
        if (turnResultReplays.size > 500) turnResultReplays.delete(turnResultReplays.keys().next().value!);
        turnResultReplays.set(cacheKey, replays);
        return completed(`${replayNote(input.action)}\n${cached.summary}`, cached.data === undefined ? undefined : json(cached.data));
      }
      return errored('同一结果已经返回过两次，不要继续重复调用；直接使用上面的结果回复用户。');
    }
    if (repeated(ctx.turnId, signature, input.action)) {
      const done = turnMutations.get(ctx.turnId);
      return errored(done === input.action
        ? `本回合已经成功${mutationLabel[input.action] ?? '操作'}，不要重复；继续完成其他待办，没有就回复用户。`
        : '同一个操作已经重复调用过，不要再来一遍；继续完成其他待办，没有就回复用户。');
    }
    if (input.action === 'create') {
      const schedule = absoluteTaskSchedule(input.schedule) ?? null;
      if ((schedule === null) === (input.trigger === null))
        return errored('创建任务需要且只能提供 schedule 或 trigger 其中一个。');
      if (noFuture(schedule, new Date()))
        return errored('这个时间已经过去了，任务没有保存。请改成未来的时间；“一分钟后”可直接用 schedule: {"kind":"once","inMinutes":1}。');
      const key = createKey(input.name, schedule, input.trigger);
      const prior = priorCreate(ctx.turnId, key);
      if (prior) {
        const priorResult = turnCreateResults.get(`${ctx.turnId}\0${key}`);
        return priorResult
          ? completed(`这条任务本回合已经创建成功，就是下面这一条，不要再次创建。\n${priorResult.summary}`, priorResult.data === undefined ? undefined : json(priorResult.data))
          : errored(`本回合已经创建过「${prior}」，不要再次创建；继续完成其他待办，没有就回复用户。`);
      }
      let result;
      try {
        result = await port.create({ name: input.name, schedule, trigger: input.trigger, target: input.target });
      } catch (error) { return taskFailure(error); }
      rememberCreate(ctx.turnId, result.task.name, key); rememberMutation(ctx.turnId, 'create');
      const when = result.task.nextRunAt
        ? `${chinaDateString(new Date(result.task.nextRunAt))} ${chinaTimeString(new Date(result.task.nextRunAt))}` : '等触发';
      const text = (result.duplicate
        ? `这条任务之前已经建过，没有新建。${taskClock(result.task)}；${taskTarget(result.task)}；${taskNext(result.task)}`
        : `已建好「${result.task.name}」，下次在 ${when}，${taskTarget(result.task)}`)
        + `（taskId: ${result.task.taskId}）。`
        + '这一步已完成；没有其他待办就直接回复用户，不要为了验证再调用 list/view/create。';
      const receipt = completed(text, json({ message: text, duplicate: result.duplicate, taskId: result.task.taskId,
        name: result.task.name, nextRunAt: result.task.nextRunAt, paused: result.task.paused }));
      if (turnCreateResults.size > 500) turnCreateResults.delete(turnCreateResults.keys().next().value!);
      turnCreateResults.set(`${ctx.turnId}\0${key}`, receipt);
      return remember(signature, input.action, receipt);
    }
    if (input.action === 'list') {
      const tasks = await port.list();
      const counts = new Map<string, number>();
      for (const task of tasks) counts.set(task.name, (counts.get(task.name) ?? 0) + 1);
      const visible = tasks.slice(0, 50);
      const lines = visible.map(task => taskLine(task, (counts.get(task.name) ?? 0) > 1));
      if (tasks.length > visible.length) lines.push(`另有 ${tasks.length - visible.length} 条未显示；可按名称用 view 查看。`);
      return remember(signature, input.action, completed(lines.length ? lines.join('\n') : '目前没有定时任务。',
        json({ tasks: visible, total: tasks.length, truncated: tasks.length > visible.length })));
    }
    if (input.action === 'view') {
      const locator = await taskLocator(input);
      if (locator.error) return errored(locator.error);
      let detail;
      try { detail = await port.read(locator.taskId!); } catch (error) { return taskFailure(error); }
      const runs = detail.runs.slice(0, 3).map(run => `• ${chinaDateString(new Date(run.scheduledFor))} `
        + `${chinaTimeString(new Date(run.scheduledFor))} ${runLabels[run.reason]} ${stateLabels[run.state]}`
        + `${run.note ? `：${run.note}` : ''}`);
      return remember(signature, input.action, completed(`${taskLine(detail.task)}${runs.length ? `\n最近运行：\n${runs.join('\n')}` : ''}`,
        json({ taskId: detail.task.taskId, runs: detail.runs.slice(0, 3) })));
    }
    if (input.action === 'update') {
      const locator = await taskLocator(input);
      if (locator.error) return errored(locator.error);
      const changes = input.changes ?? {};
      const schedule = changes.schedule === undefined ? undefined : absoluteTaskSchedule(changes.schedule);
      if (schedule !== undefined && noFuture(schedule, new Date()))
        return errored('这个时间已经过去了，任务没有修改。请改成未来的时间。');
      if (changes.schedule === null && changes.trigger === null)
        return errored('任务必须保留一个时间或触发条件，不能同时清空。');
      let task;
      try {
        task = await port.update(locator.taskId!, {
          ...(changes.name !== undefined ? { name: changes.name } : {}),
          ...(schedule !== undefined ? { schedule } : {}),
          ...(changes.trigger !== undefined ? { trigger: changes.trigger } : {}),
          ...(changes.target !== undefined ? { target: changes.target } : {}),
        });
      } catch (error) { return taskFailure(error); }
      rememberMutation(ctx.turnId, 'update');
      return remember(signature, input.action, completed(`已更新。没有其他待办就直接回复用户，不要再用 list/view 验证。\n${taskLine(task)}`, json({ message: `已更新：${task.name}`, taskId: task.taskId, name: task.name,
        nextRunAt: task.nextRunAt, paused: task.paused, sessionTitle: task.sessionTitle })));
    }
    const locator = await taskLocator(input);
    if (locator.error) return errored(locator.error);
    try {
      if (input.action === 'pause' || input.action === 'resume') {
        const task = await port.setPaused(locator.taskId!, input.action === 'pause');
        rememberMutation(ctx.turnId, input.action);
        return remember(signature, input.action, completed(`${input.action === 'pause' ? '已暂停' : '已恢复'}。没有其他待办就直接回复用户，不要再用 list/view 验证。\n${taskLine(task)}`,
          json({ message: input.action === 'pause' ? '已暂停' : '已恢复', taskId: task.taskId, paused: task.paused, nextRunAt: task.nextRunAt })));
      }
      if (input.action === 'remove') {
        await port.remove(locator.taskId!);
        rememberMutation(ctx.turnId, 'remove');
        return remember(signature, input.action, completed('已删除这条任务。没有其他待办就直接回复用户，不要再用 list/view 验证。', json({ message: '已删除这条任务。', removed: locator.taskId! })));
      }
      const run = await port.run(locator.taskId!);
      rememberMutation(ctx.turnId, 'run');
      return completed('已开始运行，结果会写进这条任务绑定的会话。', json({ message: '已开始运行。', run }));
    } catch (error) { return taskFailure(error); }
  }

  const tools: AgentTool[] = (Object.keys(schemas) as ToolName[]).map(name => ({
    definition: { name, description: descriptions[name], inputSchema: inputSchemaOf(name) },
    supportsBackground: false,
    async execute(call: ToolCall, ctx: ToolContext): Promise<AgentToolResult> {
      if (call.executionMode === 'background') return errored('该工具不支持 background 模式');
      if (name === 'search_workspace_history') {
        if (!host.searchWorkspaceHistory) return errored('此环境未提供本机工作区对话检索。');
        const result = await host.searchWorkspaceHistory(ctx.identity, workspaceHistorySearchSchema.parse(call.input), ctx.signal);
        const visible = { ...result, role: 'source-data', items: [...result.items], truncated: false };
        while (visible.items.length > 1 && !fits(visible)) { visible.items.pop(); visible.truncated = true; }
        const first = visible.items[0];
        if (first && !fits(visible)) {
          const summary = { status: 'partial', role: 'source-data', items: [{ reference: first.reference }],
            readMore: { tool: 'read_learning', reference: first.reference, range: { offset: 0, length: 400 } },
            reason: '片段和课程帮助规则超过反馈上限。请读取原对话及其规则后回答。' };
          return completed(JSON.stringify(summary), json(summary));
        }
        return completed(JSON.stringify(visible), json(visible));
      }
      return name === 'create_personal_project' ? createTool(call, ctx) : readTool(name, call);
    },
  }));
  if (host.tasks) tools.push({ definition: { name: 'schedule', description: taskDescription, inputSchema: taskInputSchema },
    supportsBackground: false, execute: scheduledTaskTool });
  if (host.inbox) tools.push(createInboxTool(host.inbox));
  return tools;
}
