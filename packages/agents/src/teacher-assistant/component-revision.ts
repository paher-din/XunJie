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
export const repairEdits = z.array(edit.extend({ field: z.enum(['markup','css','script']) })).max(24);
type Repair = z.infer<typeof repairEdits>;
export type ReadComponentCall = (callId: string) => Promise<Pick<AgentToolCall, 'name' | 'input' | 'state' | 'result'> | null>;

// Offsets address the original JS string. Size the complete JSON reply, since
// CSS, Chinese material and escaped markup have different wire costs.
export function componentExcerpt(source: string, offset: number, fields: Record<string,string>) {
  let end = Math.min(source.length, offset + 5000);
  for (;;) {
    if (end < source.length && /[\uD800-\uDBFF]/u.test(source.charAt(end - 1))) end--;
    const result = JSON.stringify({...fields,offset,text:source.slice(offset,end),nextOffset:end < source.length ? end : null});
    if (Buffer.byteLength(result) <= toolFeedbackBytes) return result;
    end = offset + Math.ceil((end - offset) / 2);
  }
}

function replaceOnce(current: string, field: string, before: string, after: string, index: number) {
  const start = current.indexOf(before);
  if (start < 0 || current.indexOf(before, start + 1) !== -1)
    throw new Error('第 ' + (index + 1) + ' 处修改在 ' + field + ' 里没有唯一匹配。请补足原稿前后文字后重试。');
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

const saved = z.object({ browserReview: z.object({}), bundle: z.object({ manifest: z.object({ formatVersion: z.union([z.literal(1), z.literal(4)]) }) }),
  revisedFrom: z.uuid().optional(), designId: z.uuid().optional(), sourceDraftId: z.uuid().optional() });

// Replay only host-marked failures. Later repairs inherit earlier fixes, and the
// history stores just the edit operations rather than duplicate HTML documents.
export async function repairedSubmission(id: string, edits: Repair, read: ReadComponentCall, work?: AuthoredDesign['work']) {
  const seen = new Set<string>();
  let designId: string | undefined;
  while (!seen.has(id)) {
    seen.add(id);
    const call = await read(id), result = call?.result;
    const marker = result?.kind === 'completed' && z.object({ componentDraft:z.literal(true), designId:z.uuid(), sourceDraftId:z.uuid().optional() }).safeParse(result.data);
    if (call?.name !== 'build_course_component' || call.state !== 'closed' || result?.kind !== 'completed' ||
      result.outcome !== 'error' || !marker || !marker.success || call.input.designId !== marker.data.designId) break;
    designId ??= marker.data.designId;
    const { designId: _design, ...code } = call.input;
    if (code.mode === 'repair') {
      if (!marker.data.sourceDraftId || code.draftId !== marker.data.sourceDraftId) break;
      edits = [...repairEdits.parse(code.edits), ...edits];
      work ??= authoredComponentSchema.shape.work.parse(code.work);
      id = marker.data.sourceDraftId;
      continue;
    }
    if (work) code.work = json(work);
    if (code.mode === 'edit') {
      const change = componentRevisionSchema.options[1].parse(code);
      return { designId, code: { mode:'edit' as const, edits:[...change.edits, ...edits], ...(change.work ? { work: change.work } : {}) } };
    }
    const source = sourceFields.parse(code);
    for (const [i, e] of edits.entries()) source[e.field] = replaceOnce(source[e.field], e.field, e.before, e.after, i);
    return { designId, code: source };
  }
  throw new Error('未找到本次可修订的失败稿。');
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
      let code: typeof input = input;
      if (parsed.data.sourceDraftId) {
        if (input.mode !== 'repair' || input.draftId !== parsed.data.sourceDraftId) break;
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
