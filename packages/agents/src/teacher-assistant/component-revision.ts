import { z } from 'zod';
import type { AgentToolCall } from '@xunjie/contracts/agent-runtime';
import { authoredComponentSchema, type AuthoredDesign } from './component-browser.js';
import { readComponentStage, specificationOf } from './component-specification.js';
import { json, toolFeedbackBytes } from '../capabilities/tool-support.js';

const field = z.enum(['title', 'goal', 'markup', 'css', 'script']);
const edit = z.strictObject({ field, before: z.string().min(1).max(80000), after: z.string().max(80000) });
export const componentRevisionSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('read'), field: z.enum([...field.options, 'checks', 'requiredActions']),
    find: z.string().min(1).max(300).optional(), offset: z.number().int().nonnegative().optional() }),
  z.strictObject({ mode: z.literal('edit'), edits: z.array(edit).min(1).max(24),
    checks: authoredComponentSchema.shape.checks.optional(), requiredActions: authoredComponentSchema.shape.requiredActions, work: authoredComponentSchema.shape.work }),
]);
type Change = Extract<z.infer<typeof componentRevisionSchema>, { mode: 'edit' }>;
const sourceFields = authoredComponentSchema.pick({ markup: true, css: true, script: true, work: true });
// A successful or repairable full submission may carry redundant wire fields.
// Replay source only, never checks supplied in place of the approved design.
function fullSource(input: Record<string, unknown>) {
  return sourceFields.parse({ markup: input.markup, css: input.css, script: input.script,
    ...(input.work !== undefined ? { work: input.work } : {}) });
}
export const repairEdits = z.array(edit.extend({ field: z.enum(['markup','css','script']) })).max(24);
type Repair = z.infer<typeof repairEdits>;
export type ReadComponentCall = (callId: string) => Promise<Pick<AgentToolCall, 'name' | 'input' | 'state' | 'result'> | null>;

// Offsets address the original JS string. Size the complete JSON reply, since
// CSS, Chinese material and escaped markup have different wire costs.
export function componentExcerpt(source: string, offset: number, fields: Record<string,string>, length = 5000) {
  let end = Math.min(source.length, offset + length);
  for (;;) {
    if (end < source.length && /[\uD800-\uDBFF]/u.test(source.charAt(end - 1))) end--;
    const result = JSON.stringify({...fields,offset,text:source.slice(offset,end),nextOffset:end < source.length ? end : null});
    if (Buffer.byteLength(result) <= toolFeedbackBytes) return result;
    end = offset + Math.ceil((end - offset) / 2);
  }
}

function replaceOnce(current: string, field: string, before: string, after: string, index: number) {
  const start = current.indexOf(before);
  const second = start < 0 ? -1 : current.indexOf(before, start + 1);
  if (start < 0 || second !== -1) {
    const reason = start < 0 ? '未找到 before，请核对空格、引号及前面 edits 已改变的文字'
      : 'before 在字符 ' + start + '、' + second + ' 等位置重复，请带上前后文';
    throw new Error('第 ' + (index + 1) + ' 处修改在 ' + field + ' 里没有唯一匹配。' + reason +
      '。本批修改未写入。用 mode=read、field=' + field + '、find 定位原文，再提交修订。');
  }
  return current.slice(0, start) + after + current.slice(start + before.length);
}

export function applyComponentEdits(base: AuthoredDesign, change: Change): AuthoredDesign {
  const design = { ...base };
  for (const [index, { field, before, after }] of change.edits.entries()) {
    design[field] = replaceOnce(design[field], field, before, after, index);
  }
  if (change.checks) design.checks = change.checks;
  if (change.requiredActions) design.requiredActions = change.requiredActions;
  if (change.work) design.work = change.work;
  const result = authoredComponentSchema.parse(design);
  if (JSON.stringify(result) === JSON.stringify(base)) throw new Error('这次修改与原版相同。');
  return result;
}

const stagedSource = z.object({ markup: z.string(), css: z.string(), script: z.string() });
const saved = z.object({ browserReview: z.object({}), bundle: z.object({ manifest: z.object({ formatVersion: z.union([z.literal(1), z.literal(4)]) }) }),
  revisedFrom: z.uuid().optional(), designId: z.uuid().optional(), sourceDraftId: z.uuid().optional(), rebasedFrom: z.uuid().optional(),
  // A staged build keeps one-shot code out of the call input, so the receipt carries it.
  source: stagedSource.optional() });

const retained = z.object({ componentDraft:z.literal(true), designId:z.uuid(), sourceDraftId:z.uuid().optional(), rebasedFrom:z.uuid().optional(),
  source: stagedSource.optional() });

// A visual correction can follow a successful browser check. Only replay the
// host's closed, linked receipts, never an arbitrary tool input or a part.
export async function repairedSubmission(id: string, edits: Repair, read: ReadComponentCall, work?: AuthoredDesign['work'],
  ancestorId = id) {
  const seen = new Set<string>();
  let designId: string | undefined;
  while (!seen.has(id)) {
    seen.add(id);
    const call = await read(id), result = call?.result;
    if (call?.name !== 'build_course_component' || call.state !== 'closed' || result?.kind !== 'completed') break;
    const marker = result.outcome === 'success' ? saved.safeParse(result.data) : retained.safeParse(result.data);
    if (!marker.success || !marker.data.designId || call.input.designId !== marker.data.designId) break;
    designId ??= marker.data.designId;
    const { designId: _design, ...code } = call.input;
    if (code.mode === 'repair') {
      if (!marker.data.sourceDraftId || code.draftId !== (marker.data.rebasedFrom ?? marker.data.sourceDraftId)) break;
      edits = [...repairEdits.parse(code.edits), ...edits];
      work ??= authoredComponentSchema.shape.work.parse(code.work);
      id = marker.data.sourceDraftId;
      continue;
    }
    if (!seen.has(ancestorId)) throw new Error('所引稿件不在最新修订链中，请对照最新稿修改。');
    if (work) code.work = json(work);
    if (code.mode === 'edit') {
      const change = componentRevisionSchema.options[1].parse(code);
      return { designId, code: { mode:'edit' as const, edits:[...change.edits, ...edits], ...(change.work ? { work: change.work } : {}) } };
    }
    const source = fullSource(marker.data.source ? { ...marker.data.source, work: code.work } : code);
    for (const [i, e] of edits.entries()) source[e.field] = replaceOnce(source[e.field], e.field, e.before, e.after, i);
    return { designId, code: source };
  }
  throw new Error('未找到可修订的制作稿。请使用最近一次浏览器验收回执中的 draftId。');
}

// Parent IDs come from completed host receipts. Replaying the immutable edits lets later
// revisions start from any selected version without storing duplicate copies of its source.
export async function readComponentDesign(id: string, read: ReadComponentCall, signal: AbortSignal): Promise<AuthoredDesign> {
  const seen = new Set<string>(), edits: Change[] = [];
  while (!seen.has(id)) {
    signal.throwIfAborted();
    seen.add(id);
    const call = await read(id);
    const receipt = call?.result;
    if (call?.name !== 'build_course_component' || call.state !== 'closed' || receipt?.kind !== 'completed' || receipt.outcome !== 'success') break;
    const parsed = saved.safeParse(receipt.data);
    if (!parsed.success) break;
    let source = call.input;
    if (parsed.data.designId) {
      const { designId, ...input } = call.input;
      if (designId !== parsed.data.designId) break;
      let code: typeof input = parsed.data.source ? json(fullSource({ ...parsed.data.source, work: input.work }))
        : input.markup !== undefined ? json(fullSource(input)) : input;
      if (parsed.data.sourceDraftId) {
        if (input.mode !== 'repair' || input.draftId !== (parsed.data.rebasedFrom ?? parsed.data.sourceDraftId)) break;
        code = json((await repairedSubmission(parsed.data.sourceDraftId, repairEdits.parse(input.edits), read, authoredComponentSchema.shape.work.parse(input.work))).code);
      }
      const detail = await readComponentStage(parsed.data.designId, read);
      if (detail.baseId !== (parsed.data.revisedFrom ?? null)) break;
      const spec = specificationOf(detail);
      source = parsed.data.revisedFrom ? { ...code, checks: spec.checks, requiredActions: spec.requiredActions } : { ...code, ...spec };
    }
    if (!parsed.data.revisedFrom) return edits.reverse().reduce(applyComponentEdits, authoredComponentSchema.parse(source));
    const change = componentRevisionSchema.parse(source);
    if (change.mode !== 'edit') break;
    edits.push(change);
    id = parsed.data.revisedFrom;
  }
  throw new Error('当前教师对话中找不到所选版本的已验收制作稿。请从作品旁重新选择。');
}
