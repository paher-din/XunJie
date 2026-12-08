import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import type { AgentToolResult } from '@xunjie/contracts/agent-runtime';
import type { Facts, ToolContext } from '@xunjie/agent-runtime';
import { INBOX_MESSAGE_MAX, type InboxContact } from '@xunjie/contracts/course-inbox';
import { completed, errored, json } from '../capabilities/tool-support.js';
import type { InboxBroadcast } from '../student-assistant/tools/inbox-tool.js';
import type { TeacherHomePort } from './ports.js';

export const TEACHER_SEND_DIRECT_LIMIT = 10;
const SENSITIVE = ['成绩', '分数', '得分', '排名', '不及格', '挂科', '绩点', '评价', '批评', '退课', '警告'];

export const teacherSendInputSchema: Facts = {
  type: 'object', additionalProperties: false,
  properties: {
    course: { type: 'string' },
    people: { type: 'array', maxItems: 200, items: { type: 'string' } },
    threadIds: { type: 'array', maxItems: 200, items: { type: 'string' } },
    all: { type: 'boolean' },
    condition: { enum: ['missing', 'late', 'ungraded'] },
    releaseId: { type: 'string' },
    body: { type: 'string' },
    dryRun: { type: 'boolean' },
  },
  required: ['body'],
};

const inputSchema = z.object({
  course: z.string().max(200).optional(),
  people: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  threadIds: z.array(z.uuid()).max(200).optional(),
  all: z.boolean().optional(),
  condition: z.enum(['missing', 'late', 'ungraded']).optional(),
  releaseId: z.uuid().optional(),
  body: z.string().max(INBOX_MESSAGE_MAX * 2),
  dryRun: z.boolean().optional(),
}).strict().refine(value => !(value.all && value.condition), 'all 和 condition 只能选一个。')
  .refine(value => value.threadIds === undefined || (!value.people && !value.all && !value.condition),
    'threadIds 不能和按课程选人同时使用。');
type Input = z.infer<typeof inputSchema>;

type Recipient = { courseId: string; courseName: string; personId: string; personName: string };
type Receipt = { courseId: string; courseName: string; personId: string; personName: string;
  status: 'sent' | 'failed' | 'skipped' | 'uncertain'; threadId?: string; messageId?: string; reason?: string };

const fold = (value: string) => value.trim().toLowerCase();
const clip = (value: string, max: number) => value.length <= max ? value : value.slice(0, max) + '…';

/** Maximal-match so a longer roster name ("学生11") never counts as naming its prefix ("学生1"). */
function namedSet(originText: string, vocabulary: readonly string[]): Set<string> {
  const text = fold(originText);
  const names = [...new Set(vocabulary.map(fold).filter(Boolean))].sort((a, b) => b.length - a.length);
  const named = new Set<string>();
  for (let at = 0; at < text.length; at++) {
    for (const name of names) {
      if (text.startsWith(name, at)) { named.add(name); break; }
    }
  }
  return named;
}

function sensitive(body: string) {
  return SENSITIVE.some(word => body.includes(word));
}

export function createTeacherInboxBroadcast(port: () => TeacherHomePort, originText: string): InboxBroadcast {
  return {
    fields: teacherSendInputSchema.properties as Record<string, Facts>,
    description: 'send 单人（course+person 或 threadId）与批量（people、all/condition 加 releaseId）走同一确认门：'
      + '未点名、按条件、超 10 人、跨课程或成绩评价时，由工具展示名单和正文等确认，逐人回执。',
    matches: input => {
      if (input.action !== undefined && input.action !== 'send') return false;
      if (['people', 'threadIds', 'all', 'condition'].some(key => input[key] !== undefined)) return true;
      return (typeof input.person === 'string' && input.person.trim() !== '')
        || (typeof input.threadId === 'string' && input.threadId.trim() !== '');
    },
    execute: (input, ctx) => execute(input, ctx, port(), originText),
  };
}

async function execute(raw: Record<string, unknown>, ctx: ToolContext, port: TeacherHomePort, originText: string): Promise<AgentToolResult> {
  const { action: _action, person, threadId, ...rest } = raw;
  if (rest.people === undefined && typeof person === 'string' && person.trim()) rest.people = [person];
  if (rest.threadIds === undefined && typeof threadId === 'string' && threadId.trim()) rest.threadIds = [threadId];
  const parsed = inputSchema.safeParse(rest);
  if (!parsed.success) return errored('参数不完整，请按工具说明补齐。');
  const input = parsed.data;
  const body = input.body.trim();
  if (!body) return errored('消息是空的，没有发出。');
  if (body.length > INBOX_MESSAGE_MAX) return errored('消息超过 4000 字，没有发出。');
  if (!input.threadIds?.length && !input.people?.length && !input.all && !input.condition)
    return errored('请给出 threadIds、people、all 或 condition 中的一种收件人。');
  if (input.condition && (!input.course || !input.releaseId))
    return errored('按条件选人需要给出课程和发布版本 releaseId。');

  let resolved: { recipients: Recipient[]; names: string[] } | { error: string };
  try {
    resolved = await recipients(port, ctx.identity, input);
  } catch (error) {
    return errored(error instanceof StorageError && error.code === 'forbidden'
      ? '当前身份不能读取这份名单，消息没有发出。' : '名单暂时读不到，消息没有发出。');
  }
  if ('error' in resolved) return errored(resolved.error);
  const unique = dedupe(resolved.recipients);
  if (!unique.length) return errored('没有匹配的收件人，消息没有发出。');

  const courses = new Set(unique.map(item => item.courseId));
  const named = namedSet(originText, resolved.names);
  const namedByTeacher = unique.every(item => named.has(fold(item.personName)));
  const needsConfirmation = unique.length > TEACHER_SEND_DIRECT_LIMIT || courses.size > 1
    || input.all === true || input.condition !== undefined || sensitive(body) || !namedByTeacher;
  if (input.dryRun) return ok(unique, 'dry-run', `名单 ${unique.length} 人，未发送。`);
  if (ctx.signal.aborted) return errored('本轮已停止，消息没有发出。');

  if (needsConfirmation) {
    const shown = unique.slice(0, 60).map(item => `• ${item.courseName} · ${item.personName}`).join('\n');
    const more = unique.length > 60 ? `\n另有 ${unique.length - 60} 人未逐条列出。` : '';
    const answer = await ctx.ask({
      presentation: json({
        question: `确认给以下 ${unique.length} 人发送这条消息？\n${shown}${more}\n\n正文：\n${body}`,
        options: [{ id: 'confirm', label: '确认发送' }, { id: 'cancel', label: '取消发送' }],
        allowText: true, skippable: true,
        purpose: 'confirm_teacher_send',
        proposalKey: proposalKey(unique, body),
      }),
      deadline: new Date(Math.min(Date.now() + 86_400_000,
        ctx.deadline ? Date.parse(ctx.deadline) : Number.POSITIVE_INFINITY)).toISOString(),
    });
    if (answer.kind !== 'answered') return ok(unique, answer.kind, '没有确认，消息没有发出。');
    const choice = answer.answer;
    if (choice.kind !== 'choice' || choice.optionId !== 'confirm')
      return ok(unique, 'cancelled', '教师没有确认这次发送，消息没有发出。');
  }

  const receipts: Receipt[] = [];
  let stopped = false;
  let halted: string | undefined;
  let current: Recipient[];
  try {
    const again = await recipients(port, ctx.identity, input);
    if ('error' in again) return errored(again.error);
    current = again.recipients;
  } catch { return errored('名单已经无法复核，消息没有发出，也没有保留未核实的发送。'); }
  const eligible = new Map(current.map(item => [`${item.courseId}\0${item.personId}`, item]));
  for (const item of unique) {
    const now = eligible.get(`${item.courseId}\0${item.personId}`);
    if (!now) {
      receipts.push({ ...item, status: 'skipped', reason: '已不在应交名单或已失去权限' });
      continue;
    }
    if (halted) {
      receipts.push({ ...item, status: 'skipped', reason: halted });
      continue;
    }
    if (stopped || ctx.signal.aborted) {
      receipts.push({ ...item, status: 'skipped', reason: '本轮已停止，未发送' });
      continue;
    }
    try {
      await ctx.assertActive();
    } catch {
      stopped = true;
      receipts.push({ ...item, status: 'skipped', reason: '本轮已停止，未发送' });
      continue;
    }
    try {
      const result = await port.send(ctx.identity, { requestId: requestId(ctx, item, body),
        courseId: item.courseId, personId: item.personId, body });
      receipts.push({ ...item, status: 'sent', ...(result.thread ? { threadId: result.thread.threadId } : {}),
        messageId: result.message.messageId });
    } catch (error) {
      const code = error instanceof StorageError ? error.code : (error as { code?: string })?.code === 'cancelled' ? 'cancelled' : 'unavailable';
      if (code === 'forbidden' || code === 'missing' || code === 'invalid') {
        receipts.push({ ...item, status: 'skipped', reason: '身份或名单已变化' });
        continue;
      }
      if (code === 'cancelled') stopped = true;
      receipts.push({ ...item, status: code === 'identity-conflict' ? 'failed' : 'uncertain',
        reason: code === 'identity-conflict' ? '和已记录的发送内容不一致' : '结果不确定，未重试' });
      halted = '上一封失败或结果待核实，本批未继续';
    }
  }
  const sent = receipts.filter(item => item.status === 'sent').length;
  const skipped = receipts.filter(item => item.status === 'skipped').length;
  const failed = receipts.filter(item => item.status === 'failed').length;
  const uncertain = receipts.filter(item => item.status === 'uncertain').length;
  return ok(unique, 'sent', `发送完成：已发 ${sent}，跳过 ${skipped}，失败 ${failed}，结果待核实 ${uncertain}。`, receipts);
}

function proposalKey(recipients: readonly Recipient[], body: string) {
  return 'teacher-send:' + canonicalDigest({ people: recipients.map(item => [item.courseId, item.personId]).sort(), body }).slice(0, 40);
}

function requestId(ctx: ToolContext, item: Recipient, body: string) {
  return operationId(`teacher-send:${ctx.sessionId}:${item.courseId}:${item.personId}:${canonicalDigest(body)}`);
}

function dedupe(recipients: readonly Recipient[]): Recipient[] {
  const seen = new Set<string>();
  return recipients.filter(item => {
    const key = `${item.courseId}\0${item.personId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function ok(recipients: readonly Recipient[], status: string, summary: string, receipts?: readonly Receipt[]): AgentToolResult {
  return completed(summary, json({ role: 'source-data', action: 'send', status,
    recipients: recipients.slice(0, 60).map(item => ({ courseId: item.courseId, courseName: item.courseName,
      personId: item.personId, personName: item.personName })),
    total: recipients.length, ...(receipts ? { receipts } : {}) }));
}

async function recipients(port: TeacherHomePort, identity: Parameters<TeacherHomePort['inbox']>[0],
  input: Input): Promise<{ recipients: Recipient[]; names: string[] } | { error: string }> {
  const inbox = await port.inbox(identity);
  if (inbox.role !== 'teacher') return { error: '当前账号不能使用这所学校的教师收件箱，消息没有发出。' };
  if (input.threadIds?.length) {
    const found = input.threadIds.map(id => inbox.threads.find(thread => thread.threadId === id));
    if (found.some(item => !item)) return { error: '有会话不存在或不属于当前身份，消息没有发出。' };
    return { recipients: found.map(thread => ({ courseId: thread!.courseId, courseName: thread!.courseName,
      personId: thread!.personId, personName: thread!.personName })), names: inbox.threads.map(thread => thread.personName) };
  }
  const contacts = await port.contacts(identity);
  const names = contacts.map(item => item.personName);
  const courses = new Map(contacts.map(item => [item.courseId, item.courseName]));
  if (input.course) {
    const needle = fold(input.course);
    const exact = [...courses].filter(([id, name]) => fold(id) === needle || fold(name) === needle);
    const near = exact.length ? exact : [...courses].filter(([, name]) => fold(name).includes(needle));
    if (!near.length) return { error: '没有找到这门课程或这门课没有应交名单，消息没有发出。' };
    if (near.length > 1) return { error: `有不止一门同名课程，消息没有发出。请指定：\n${near.map(([id, name]) => `• ${name} course=${id}`).join('\n')}` };
    const courseId = near[0]![0];
    const roster = contacts.filter(item => item.courseId === courseId);
    if (input.all) return { recipients: roster.map(contact), names };
    if (input.condition) {
      if (!input.releaseId) return { error: '按条件选人需要 releaseId。' };
      const { students, receipts } = await port.review(identity, courseId);
      const byStudent = new Map(receipts.filter(item => item.releaseId === input.releaseId).map(item => [item.studentId, item]));
      const selected = students.filter(student => {
        const receipt = byStudent.get(student.principalId);
        if (input.condition === 'missing') return !receipt;
        if (input.condition === 'late') return receipt?.late === true;
        return !!receipt && !receipt.feedback;
      });
      return { recipients: selected.map(student => ({ courseId, courseName: courses.get(courseId)!,
        personId: student.principalId, personName: student.name })), names };
    }
    const wanted = input.people ?? [];
    const chosen: Recipient[] = [];
    const missing: string[] = [];
    for (const name of wanted) {
      const needle = fold(name);
      const exact = roster.filter(contact => fold(contact.personName) === needle);
      const near = exact.length ? exact : roster.filter(contact => fold(contact.personName).includes(needle));
      if (!near.length) { missing.push(name); continue; }
      if (near.length > 1) return { error: `「${name}」在这门课里有 ${near.length} 人同名，消息没有发出：\n${near
        .map(contact => `• ${contact.personName} person=${contact.personId}`).join('\n')}` };
      chosen.push(contact(near[0]!));
    }
    if (missing.length) return { error: `没有找到：${missing.join('、')}。消息没有发出。` };
    return { recipients: chosen, names };
  }
  if (input.people?.length) {
    const chosen: Recipient[] = [];
    for (const name of input.people) {
      const needle = fold(name);
      const exact = contacts.filter(contact => fold(contact.personName) === needle);
      const near = exact.length ? exact : contacts.filter(contact => fold(contact.personName).includes(needle));
      if (near.length !== 1) return { error: near.length
        ? `「${name}」在 ${near.length} 门课程里都有记录，消息没有发出，请指定课程。`
        : `没有找到「${name}」，消息没有发出。` };
      chosen.push(contact(near[0]!));
    }
    return { recipients: chosen, names };
  }
  return { error: '请给出 threadIds、课程加 people、all 或 condition。消息没有发出。' };
}

function contact(item: InboxContact): Recipient {
  return { courseId: item.courseId, courseName: item.courseName, personId: item.personId, personName: item.personName };
}
