import { z } from 'zod';
import type { AgentTool } from '@xunjie/agent-runtime';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { teacherDraftFieldsSchema, teacherDraftReferenceSchema, teacherDraftSchema, teacherReleaseDesignResultSchema,
  teacherReleaseReferenceSchema, teacherDesignPrefillSchema, teacherDraftFileSchema,
  type TeacherDesignPrefill, type TeacherDraftFields, type teacherTargetSchema } from '@xunjie/contracts/teacher-agent';
import { teacherLibrarySelectionSchema } from '@xunjie/contracts/teacher-library';
import { completed, errored, json } from '../capabilities/tool-support.js';

const libraryRef = z.strictObject({ itemId: z.uuid(), version: z.number().int().positive() });
const fields = teacherDraftFieldsSchema.shape;
const patch = z.strictObject({
  title: fields.title.optional(), summary: fields.summary.optional(), requirements: fields.requirements.optional(),
  checklist: z.array(z.strictObject({ itemId: z.uuid().optional(), text: z.string().trim().max(500) })).max(20).optional(),
  helpPolicy: fields.helpPolicy.omit({ version: true, scope: true }).partial().optional(),
  addMaterials: z.array(z.union([libraryRef,
    z.strictObject({ title: z.string().trim().min(1).max(300), url: z.url({ protocol: /^https?$/ }) })])).max(20).optional(),
  addAttachmentIds: z.array(z.uuid()).max(20).optional(),
  removeMaterialIds: z.array(z.uuid()).max(20).optional(),
});
const editSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('create'), changes: patch }),
  z.strictObject({ mode: z.literal('update_draft'), ...teacherDraftReferenceSchema.shape, changes: patch }),
  z.strictObject({ mode: z.literal('update_release'), ...teacherReleaseReferenceSchema.shape, changes: patch }),
]);
const saveSchema = z.discriminatedUnion('mode', [...editSchema.options,
  z.strictObject({ mode: z.literal('apply_prefill'), prefillId: z.uuid() }),
]);
const empty: TeacherDraftFields = { title: '', summary: '', requirements: '', objectives: [], checklist: [],
  publicMaterials: [], assessment: '', helpPolicy: { version: 1, questions: 'allowed', scope: 'course', workspaceOps: 'allowed', answers: 'full' } };
export type TeacherDesignPort = (command: object) => Promise<unknown>;
const equal = (a: unknown, b: unknown) => canonicalDigest(a ?? null) === canonicalDigest(b ?? null);

function mergeChecklist(before: NonNullable<TeacherDraftFields['checklist']>,
  latest: NonNullable<TeacherDraftFields['checklist']>, proposed: NonNullable<TeacherDraftFields['checklist']>) {
  const ids = (items: typeof before) => items.map(item => item.itemId);
  // Concurrent structural changes can alter the meaning of positions. Merge only concurrent edits to distinct rows.
  if (!equal(ids(before), ids(latest)) || !equal(ids(before), ids(proposed))) return undefined;
  const merged = latest.map((item, index) => equal(before[index], item) ? proposed[index]! : item);
  return before.some((item, index) => !equal(item, latest[index]) && !equal(item, proposed[index]) && !equal(latest[index], proposed[index]))
    ? undefined : merged;
}

export function mergeTaskDesign(before: TeacherDraftFields, latest: TeacherDraftFields, proposed: TeacherDraftFields) {
  const merged = { ...latest };
  const conflicts: (keyof TeacherDraftFields)[] = [];
  for (const key of Object.keys(proposed) as (keyof TeacherDraftFields)[]) {
    if (key === 'objectives' && proposed.checklist !== undefined) continue;
    if (equal(before[key], proposed[key]) || equal(latest[key], proposed[key])) continue;
    if (equal(before[key], latest[key])) { Object.assign(merged, { [key]: proposed[key] }); continue; }
    if (key === 'checklist' && before.checklist && latest.checklist && proposed.checklist) {
      const checklist = mergeChecklist(before.checklist, latest.checklist, proposed.checklist);
      if (checklist) { merged.checklist = checklist; continue; }
    }
    conflicts.push(key);
  }
  if (merged.checklist !== undefined) merged.objectives = merged.checklist.map(item => item.text);
  return { fields: merged, conflicts };
}

export function teacherDraftMaterialId(draftId: string, revision: number, index: number) {
  return operationId(`teacher-draft-material:${draftId}:${revision}:${index}`);
}

export function createTaskDesignSaveTool(design: TeacherDesignPort, library?: TeacherDesignPort,
  target?: z.infer<typeof teacherTargetSchema>, prefillCourseId?: string, saveRequestId?: string,
  availableAttachments: NonNullable<TeacherDesignPrefill['attachments']> = [],
  readPrefill?: (id: string) => Promise<TeacherDesignPrefill | undefined>,
  workingFields: readonly { field: 'title' | 'summary' | 'requirements' | 'checklist'; text: string }[] = []): AgentTool {
  return {
    definition: { name: prefillCourseId ? 'prefill_task_design' : 'save_task_design',
      description: prefillCourseId
        ? '为当前课程填写待保存的任务内容。返回可打开的编辑结果。已有草稿给出固定修订，已发布任务给出当前发布版本。'
        : '仅在教师本条明确要求保存时，保存本课正式草稿。先读项目式备课 Skill。保存已给出的预填结果时，用 apply_prefill 及其 prefillId。发布由教师在页面确认。',
      inputSchema: { ...z.toJSONSchema(prefillCourseId ? editSchema : saveSchema, { io: 'input', reused: 'ref',
        override({ jsonSchema }) { delete jsonSchema.format; } }), type: 'object' } },
    supportsBackground: false,
    async execute(call, context) {
      if (call.executionMode === 'background') return errored('草稿保存只支持前台操作。');
      let requestId = saveRequestId ?? operationId('agent-task-save:' + call.toolCallId);
      const readReceipt = async () => teacherDraftSchema.nullable().parse(await design({ action: 'draftSaveResult', requestId }));
      const recoveredResult = (saved: z.infer<typeof teacherDraftSchema>) => {
        const result = json({ draftId: saved.draftId, revision: saved.revision, courseId: saved.courseId,
          taskId: saved.taskId, title: saved.fields.title, requestId, status: 'saved', recovered: true });
        return completed(JSON.stringify(result), result);
      };
      let dispatched = false;
      let review: TeacherDesignPrefill | undefined;
      const reviewResult = (result: TeacherDesignPrefill) => completed(JSON.stringify({
        status: 'review-required', prefillId: result.prefillId, title: result.fields.title, conflicts: result.conflicts,
      }), json(result));
      try {
        const requested = (prefillCourseId ? editSchema : saveSchema).parse(call.input);
        await context.assertActive();
        const prefill = requested.mode === 'apply_prefill' ? await readPrefill?.(requested.prefillId) : undefined;
        if (requested.mode === 'apply_prefill' && !prefill) throw new StorageError('missing');
        if (prefill) requestId = !prefill.target && !prefill.attachments?.length ? prefill.prefillId
          : operationId('agent-task-apply-prefill:' + prefill.prefillId);
        const receipt = prefillCourseId ? null : await readReceipt();
        if (receipt) return recoveredResult(receipt);
        const fixed = prefill?.target;
        const input: z.infer<typeof editSchema> = requested.mode !== 'apply_prefill' ? requested : fixed?.kind === 'draft'
          ? { mode: 'update_draft', draftId: fixed.draftId, revision: fixed.revision, changes: {} }
          : fixed?.kind === 'release' ? { mode: 'update_release', taskId: fixed.taskId, releaseId: fixed.releaseId, changes: {} }
            : { mode: 'create', changes: {} };
        if (target && input.mode === 'create') throw new StorageError('conflict');
        if (input.mode === 'update_draft' && target && (target.kind !== 'draft' ||
          target.draftId !== input.draftId || target.revision !== input.revision))
          throw new StorageError('conflict');
        if (input.mode === 'update_release' && target &&
          (target.kind !== 'release' || target.taskId !== input.taskId || target.releaseId !== input.releaseId)) throw new StorageError('conflict');
        let current: z.infer<typeof teacherDraftSchema> | undefined;
        let publishedFields: TeacherDraftFields | undefined;
        if (input.mode === 'update_draft') {
          current = teacherDraftSchema.parse(await design({ action: 'read', draftId: input.draftId, revision: input.revision }));
        } else if (input.mode === 'update_release') {
          const release = teacherReleaseDesignResultSchema.parse(await design({ action: 'releaseDesign', taskId: input.taskId }));
          if (input.releaseId !== release.currentReleaseId) throw new StorageError('conflict');
          await context.assertActive();
          publishedFields = release.selected.fields;
          const revisionRequestId = operationId('agent-task-revise:' + requestId);
          if (prefill) {
            if (canonicalDigest(publishedFields) !== canonicalDigest(prefill.before)) throw new StorageError('conflict');
            if (release.draft) {
              const original = teacherDraftSchema.nullable().parse(await design({
                action: 'draftSaveResult', requestId: revisionRequestId,
              }));
              if (original?.draftId !== release.draft.draftId || original.revision !== release.draft.revision)
                throw new StorageError('conflict');
            }
          }
          current = release.draft ?? (prefillCourseId ? undefined : teacherDraftSchema.parse(await design({
            action: 'revise', releaseId: input.releaseId, requestId: revisionRequestId,
          })));
          if (current && (current.baseReleaseId !== input.releaseId || (!release.draft && current.revision !== 1)))
            throw new StorageError('conflict');
        }
        const { checklist, helpPolicy, addMaterials, addAttachmentIds, removeMaterialIds, ...text } = input.changes;
        const attachments = prefill?.attachments ?? [...new Set(addAttachmentIds ?? [])].map(id => {
          const match = availableAttachments.find(item => item.reference.objectId === id);
          if (!match) throw new StorageError('forbidden');
          return match;
        });
        const base = current?.fields ?? publishedFields ?? empty;
        const comparison = fixed?.kind === 'release' ? publishedFields ?? base : base;
        if (prefill && canonicalDigest(comparison) !== canonicalDigest(prefill.before)) throw new StorageError('conflict');
        const existingChecklist = base.checklist ?? [];
        const items = checklist?.filter(item => item.text).map((item, index) => ({
          itemId: item.itemId ?? existingChecklist[index]?.itemId ?? operationId(`agent-task-checklist:${call.toolCallId}:${index}`),
          text: item.text,
        }));
        const publicMaterials = base.publicMaterials.filter((_, index) => !current ||
          !removeMaterialIds?.includes(teacherDraftMaterialId(current.draftId, current.revision, index)));
        const fixedDraft = current;
        if (removeMaterialIds?.some(id => !fixedDraft || !base.publicMaterials.some((_, index) =>
          id === teacherDraftMaterialId(fixedDraft.draftId, fixedDraft.revision, index)))) throw new StorageError('invalid');
        for (const item of addMaterials ?? []) {
          let material: TeacherDraftFields['publicMaterials'][number];
          if ('url' in item) material = item;
          else {
            if (!library || prefillCourseId) throw new StorageError('invalid');
            await context.assertActive();
            if (publicMaterials.some(existing => existing.sourceLibraryItemId === item.itemId && existing.sourceLibraryVersion === item.version)) continue;
            const selectionRequestId = operationId(`agent-task-library:${call.toolCallId}:${item.itemId}:${item.version}`);
            const selected = await library(current ? { action: 'select', ...item,
              targetTaskId: current.taskId ?? current.draftId, requestId: selectionRequestId }
              : { action: 'selectForNewDraft', ...item, requestId: selectionRequestId });
            material = teacherLibrarySelectionSchema.parse(selected).material;
          }
          if (!publicMaterials.some(existing => canonicalDigest(existing) === canonicalDigest(material))) publicMaterials.push(material);
        }
        let next = teacherDraftFieldsSchema.parse(prefill?.fields ?? { ...base, ...text, publicMaterials,
          ...(items ? { checklist: items, objectives: items.map(item => item.text) } : {}),
          ...(helpPolicy ? { helpPolicy: { ...base.helpPolicy, ...helpPolicy } } : {}) });
        const changedFields = (Object.keys(next) as (keyof TeacherDraftFields)[]).filter(key =>
          canonicalDigest(next[key] ?? null) !== canonicalDigest(base[key] ?? null));
        if (prefillCourseId) {
          const result = teacherDesignPrefillSchema.parse({
            status: 'prefilled', prefillId: call.toolCallId, courseId: prefillCourseId,
            ...(current ? { target: { kind: 'draft', draftId: current.draftId, revision: current.revision } }
              : input.mode === 'update_release' ? { target: { kind: 'release', taskId: input.taskId, releaseId: input.releaseId } } : {}),
            before: base, fields: next, ...(attachments.length ? { attachments } : {}),
          });
          return completed(JSON.stringify({ status: result.status, prefillId: result.prefillId, title: next.title, changedFields,
            attachments: attachments.map(item => item.name) }), json(result));
        }
        if (current && input.mode === 'update_draft') {
          review = teacherDesignPrefillSchema.parse({ status: 'prefilled', prefillId: call.toolCallId, courseId: current.courseId,
            target: { kind: 'draft', draftId: current.draftId, revision: current.revision }, before: base, fields: next,
            ...(attachments.length ? { attachments } : {}) });
          const live = teacherDraftSchema.parse(await design({ action: 'read', draftId: current.draftId }));
          const { fields: merged, conflicts } = mergeTaskDesign(base, live.fields, next);
          for (const { field, text: working } of workingFields) {
            const show = (value: TeacherDraftFields) => field === 'checklist'
              ? (value.checklist?.map(item => item.text) ?? value.objectives).join('\n') : value[field];
            if (!equal(show(base), show(next)) && show(base) !== working && show(next) !== working && !conflicts.includes(field))
              conflicts.push(field);
          }
          if (attachments.length && !equal(base.publicMaterials, live.fields.publicMaterials) && !conflicts.includes('publicMaterials'))
            conflicts.push('publicMaterials');
          if (conflicts.length) return reviewResult({ ...review, conflicts,
            target: { kind: 'draft', draftId: live.draftId, revision: live.revision } });
          current = live;
          next = merged;
          changedFields.splice(0, changedFields.length, ...(Object.keys(next) as (keyof TeacherDraftFields)[])
            .filter(key => !equal(next[key], live.fields[key])));
        }
        if (attachments.length) {
          if (!current) {
            const draftRequestId = prefill?.prefillId ?? operationId('agent-task-attachment-draft:' + requestId);
            current = teacherDraftSchema.nullable().parse(await design({ action: 'draftSaveResult', requestId: draftRequestId }))
              ?? teacherDraftSchema.parse(await design({ action: 'create', requestId: draftRequestId, fields: empty }));
            const latest = teacherDraftSchema.parse(await design({ action: 'read', draftId: current.draftId }));
            if (latest.revision !== current.revision) throw new StorageError('conflict');
          }
          const draft = current;
          for (const { reference } of attachments) {
            await context.assertActive();
            const material = await design({ action: 'importSessionMaterial', draftId: draft.draftId, revision: draft.revision,
              attachment: reference, requestId: operationId('agent-task-attachment:' + requestId + ':' + reference.requestId) });
            const checked = teacherDraftFileSchema.parse(material);
            if (!next.publicMaterials.some(item => canonicalDigest(item) === canonicalDigest(checked))) next.publicMaterials.push(checked);
          }
          if (canonicalDigest(next.publicMaterials) !== canonicalDigest(base.publicMaterials) && !changedFields.includes('publicMaterials'))
            changedFields.push('publicMaterials');
          teacherDraftFieldsSchema.parse(next);
        }
        await context.assertActive();
        dispatched = !current || changedFields.length > 0;
        if (dispatched) await context.reportEffect?.({ requestRef: requestId });
        const saved = current && !changedFields.length
          ? teacherDraftSchema.parse(await design({ action: 'read', draftId: current.draftId }))
          : teacherDraftSchema.parse(await design(current ? { action: 'save', draftId: current.draftId,
            revision: current.revision, requestId, fields: next } : { action: 'create', requestId, fields: next }));
        if (current && !changedFields.length && saved.revision !== current.revision) throw new StorageError('conflict');
        const result = json({ draftId: saved.draftId, revision: saved.revision, courseId: saved.courseId,
          taskId: saved.taskId, title: saved.fields.title, ...(dispatched ? { requestId } : {}), changedFields,
          ...(current && saved.revision > current.revision ? { beforeRevision: current.revision } : {}),
          changes: changedFields.map(field => ({
            field,
            ...(field === 'publicMaterials' ? {
              before: base.publicMaterials.map(material => material.title).slice(0, 10),
              after: saved.fields.publicMaterials.map(material => material.title).slice(0, 10),
            } : field === 'checklist' ? {
              before: base.checklist?.map(item => item.text.slice(0, 100)).slice(0, 8),
              after: saved.fields.checklist?.map(item => item.text.slice(0, 100)).slice(0, 8),
            } : { after: JSON.stringify(saved.fields[field] ?? null).slice(0, 300) }),
          })),
          status: current && !changedFields.length ? 'unchanged' : 'saved' });
        return completed(JSON.stringify(result), result);
      } catch (error) {
        if (dispatched) {
          const recovered = await readReceipt().catch(() => null);
          if (recovered) return recoveredResult(recovered);
          if (!(error instanceof StorageError) || ['unavailable', 'timeout'].includes(error.code))
            return errored(`保存结果待核实。用 read_course_task 的 save_result 模式查询原请求 ${requestId}。`,
              { status: 'pending', requestId });
        }
        if (error instanceof z.ZodError) return errored('草稿参数无效。', { reason: 'invalid' });
        if (!(error instanceof StorageError)) throw error;
        if (error.code === 'conflict' && review) return reviewResult(review);
        return errored(error.code === 'conflict' ? '草稿或发布版本已变化，请重新读取后核对修改。' :
          '课程服务未确认保存，请核对原操作。', { reason: error.code });
      }
    },
  };
}
