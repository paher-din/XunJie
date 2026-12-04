import { z } from 'zod';
import type { AgentTool } from '@xunjie/agent-runtime';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { teacherDraftFieldsSchema, teacherDraftReferenceSchema, teacherDraftSchema, teacherReleaseDesignResultSchema,
  teacherReleaseReferenceSchema, type TeacherDraftFields, type teacherTargetSchema } from '@xunjie/contracts/teacher-agent';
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
  removeMaterialIds: z.array(z.uuid()).max(20).optional(),
});
const schema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('create'), changes: patch }),
  z.strictObject({ mode: z.literal('update_draft'), ...teacherDraftReferenceSchema.shape, changes: patch }),
  z.strictObject({ mode: z.literal('update_release'), ...teacherReleaseReferenceSchema.shape, changes: patch }),
]);
const empty: TeacherDraftFields = { title: '', summary: '', requirements: '', objectives: [], checklist: [],
  publicMaterials: [], assessment: '', helpPolicy: { version: 1, questions: 'allowed', scope: 'course', workspaceOps: 'allowed', answers: 'full' } };
export type TeacherDesignPort = (command: object) => Promise<unknown>;

export function teacherDraftMaterialId(draftId: string, revision: number, index: number) {
  return operationId(`teacher-draft-material:${draftId}:${revision}:${index}`);
}

export function createTaskDesignSaveTool(design: TeacherDesignPort, library?: TeacherDesignPort,
  target?: z.infer<typeof teacherTargetSchema>): AgentTool {
  return {
    definition: { name: 'save_task_design', description: '教师明确要求新建或修改时，直接保存本课正式草稿。先读插件 Skill。已有草稿用 update_draft 并提供固定修订；已发布任务用 update_release 和当前发布版本。未写出的字段保持原值。删除资料使用草稿目录的 materialId。发布由教师在页面确认。',
      inputSchema: { ...z.toJSONSchema(schema, { io: 'input',
        override({ jsonSchema }) { delete jsonSchema.format; } }), type: 'object' } },
    supportsBackground: false,
    async execute(call, context) {
      if (call.executionMode === 'background') return errored('草稿保存只支持前台操作。');
      const requestId = operationId('agent-task-save:' + call.toolCallId);
      const readReceipt = async () => teacherDraftSchema.nullable().parse(await design({ action: 'draftSaveResult', requestId }));
      const recoveredResult = (saved: z.infer<typeof teacherDraftSchema>) => {
        const result = json({ draftId: saved.draftId, revision: saved.revision, courseId: saved.courseId,
          taskId: saved.taskId, title: saved.fields.title, requestId, status: 'saved', recovered: true });
        return completed(JSON.stringify(result), result);
      };
      let dispatched = false;
      try {
        const input = schema.parse(call.input);
        await context.assertActive();
        const receipt = await readReceipt();
        if (receipt) return recoveredResult(receipt);
        if (input.mode === 'update_draft' && target?.kind === 'draft' && target.draftId !== input.draftId)
          throw new StorageError('conflict');
        if (input.mode === 'update_release' && target?.kind === 'release' &&
          (target.taskId !== input.taskId || target.releaseId !== input.releaseId)) throw new StorageError('conflict');
        let current: z.infer<typeof teacherDraftSchema> | undefined;
        if (input.mode === 'update_draft') {
          current = teacherDraftSchema.parse(await design({ action: 'read', draftId: input.draftId, revision: input.revision }));
        } else if (input.mode === 'update_release') {
          const release = teacherReleaseDesignResultSchema.parse(await design({ action: 'releaseDesign', taskId: input.taskId }));
          if (input.releaseId !== release.currentReleaseId) throw new StorageError('conflict');
          await context.assertActive();
          current = release.draft ?? teacherDraftSchema.parse(await design({ action: 'revise', releaseId: input.releaseId,
            requestId: operationId('agent-task-revise:' + call.toolCallId) }));
          if (current.baseReleaseId !== input.releaseId || (!release.draft && current.revision !== 1))
            throw new StorageError('conflict');
        }
        const { checklist, helpPolicy, addMaterials, removeMaterialIds, ...text } = input.changes;
        const base = current?.fields ?? empty;
        const existingChecklist = base.checklist ?? [];
        const items = checklist?.filter(item => item.text).map((item, index) => ({
          itemId: item.itemId ?? existingChecklist[index]?.itemId ?? operationId(`agent-task-checklist:${call.toolCallId}:${index}`),
          text: item.text,
        }));
        const publicMaterials = base.publicMaterials.filter((_, index) => !current ||
          !removeMaterialIds?.includes(teacherDraftMaterialId(current.draftId, current.revision, index)));
        if (removeMaterialIds?.some(id => !current || !base.publicMaterials.some((_, index) =>
          id === teacherDraftMaterialId(current.draftId, current.revision, index)))) throw new StorageError('invalid');
        for (const item of addMaterials ?? []) {
          let material: TeacherDraftFields['publicMaterials'][number];
          if ('url' in item) material = item;
          else {
            if (!library) throw new StorageError('invalid');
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
        const next = teacherDraftFieldsSchema.parse({ ...base, ...text, publicMaterials,
          ...(items ? { checklist: items, objectives: items.map(item => item.text) } : {}),
          ...(helpPolicy ? { helpPolicy: { ...base.helpPolicy, ...helpPolicy } } : {}) });
        const changedFields = (Object.keys(next) as (keyof TeacherDraftFields)[]).filter(key =>
          canonicalDigest(next[key] ?? null) !== canonicalDigest(base[key] ?? null));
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
        return errored(error.code === 'conflict' ? '草稿或发布版本已变化，请重新读取后核对修改。' :
          '课程服务未确认保存，请核对原操作。', { reason: error.code });
      }
    },
  };
}
