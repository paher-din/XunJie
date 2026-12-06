import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import type { AgentTool } from '@xunjie/agent-runtime';
import type { CourseMaterialContent, CourseRelease } from '@xunjie/contracts/courses';
import { teacherDesignProposalSchema, teacherDraftSchema, teacherDesignPrefillSchema, teacherDraftSaveReceiptSchema, teacherProposalInputSchema, teacherReleasePreviewSchema, teacherTargetSchema,
  teacherDraftReferenceSchema, teacherPublicationSettingsSchema, teacherReleaseReferenceSchema, teacherTaskPageFromRows, type TeacherTaskSummary } from '@xunjie/contracts/teacher-agent';
import { teacherLibraryListSchema } from '@xunjie/contracts/teacher-library';
import { completed, errored, json } from '../capabilities/tool-support.js';
import { teacherDraftMaterialId } from './task-design-tool.js';

export interface TeacherPublishedCourse {
  list(offset: number, limit: number): Promise<TeacherTaskSummary[]>;
  find(query: string, offset?: number, limit?: number): Promise<TeacherTaskSummary[]>;
  release(releaseId: string): Promise<CourseRelease>;
  material(releaseId: string, materialId: string): Promise<CourseMaterialContent>;
}

type Target = z.infer<typeof teacherTargetSchema>;
type Design = (command: object) => Promise<unknown>;
const targetFields = teacherReleaseReferenceSchema.partial().shape;
const offset = z.number().int().nonnegative().default(0);
const length = z.number().int().min(1).max(800).default(800);
const taskInput = z.object({ ...targetFields, ...teacherDraftReferenceSchema.partial().shape, mode: z.enum(['list', 'search', 'detail', 'draft_list', 'save_result']).optional(), requestId: z.uuid().optional(), pageOffset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(5).optional(), query: z.string().trim().min(1).max(200).optional(),
  offset, length, objectiveOffset: offset, helpNoteOffset: offset }).strict();
const materialInput = z.object({ ...targetFields, ...teacherDraftReferenceSchema.partial().shape, mode: z.enum(['list', 'detail', 'library']).optional(), materialId: z.uuid().optional(), offset, length, limit: z.number().int().min(1).max(3).optional() }).strict();

function textRange(text: string, offset: number, length: number, maxBytes = 4800) {
  const chars = Array.from(text);
  if (offset > chars.length) throw new StorageError('invalid');
  let end = offset, bytes = 0;
  while (end < chars.length && end < offset + length) {
    const size = Buffer.byteLength(JSON.stringify(chars[end]!)) - 2;
    if (bytes + size > maxBytes) break;
    bytes += size;
    end++;
  }
  return { offset, length: end - offset, total: chars.length, nextOffset: end < chars.length ? end : null,
    text: chars.slice(offset, end).join('') };
}

export function createTeacherCourseTools(course: TeacherPublishedCourse, current?: Target, design?: Design, library?: Design): AgentTool[] {
  async function releaseOf(input: { taskId?: string | undefined; releaseId?: string | undefined }) {
    const target = teacherReleaseReferenceSchema.safeParse(input.taskId || input.releaseId
      ? { taskId: input.taskId, releaseId: input.releaseId } : current?.kind === 'release' ? { taskId: current.taskId, releaseId: current.releaseId } : undefined);
    if (!target.success) throw new StorageError('invalid');
    const release = await course.release(target.data.releaseId);
    if (release.taskId !== target.data.taskId) throw new StorageError('invalid');
    return release;
  }
  const readDraft = async (draft: Extract<Target, { kind: 'draft' }>) => teacherDraftSchema.parse(
    await design!({ action: 'read', draftId: draft.draftId, revision: draft.revision }));
  function tool<T extends z.ZodType>(name: string, description: string, schema: T, read: (input: z.output<T>, requestId: string) => Promise<object>): AgentTool {
    return { definition: { name, description, inputSchema: z.toJSONSchema(schema, { io: 'input',
      override({ jsonSchema }) { delete jsonSchema.format; } }) },
      supportsBackground: false,
      async execute(call, context) {
        if (call.executionMode === 'background') return errored('仅支持前台读取。');
        try {
          await context.assertActive();
          const result = json(await read(schema.parse(call.input), call.toolCallId));
          await context.assertActive();
          const review = name === 'read_course_task' ? teacherDesignPrefillSchema.safeParse(result).data : undefined;
          return completed(JSON.stringify(review ? { status: 'review-required', prefillId: review.prefillId,
            title: review.fields.title, conflicts: review.conflicts } : result), result);
        } catch (error) {
          if (error instanceof z.ZodError) return errored('工具参数无效。', { reason: 'invalid' });
          if (!(error instanceof StorageError)) throw error;
          return errored(error.code === 'invalid' ? '任务、发布版本或读取范围无效。' : '课程资料暂不可读取。', { reason: error.code });
        }
      } };
  }
  return [
    tool('read_course_task', '查本课任务。list 列已发布任务，search 按标题查已发布任务，draft_list 列正式草稿并可按 query 过滤。列表用 pageOffset 和 limit。detail 用 taskId+releaseId、draftId+revision 或页面引用读取。save_result 用 requestId 核对同一保存请求。', taskInput, async input => {
      const { mode, query, taskId: requestedTask, releaseId: requestedRelease, pageOffset = 0, limit = 3 } = input;
      if (mode === 'save_result') {
        if (!design || !input.requestId || requestedTask || requestedRelease || input.draftId || input.revision ||
          query || input.pageOffset !== undefined || input.limit !== undefined || input.offset || input.objectiveOffset ||
          input.helpNoteOffset) throw new StorageError('invalid');
        const receipt = teacherDraftSaveReceiptSchema.nullable().parse(await design({ action: 'draftSaveResult', requestId: input.requestId }));
        if (!receipt) return { status: 'pending', requestId: input.requestId };
        if ('status' in receipt && receipt.status === 'prefilled') return receipt;
        const draft = 'status' in receipt ? receipt.draft : receipt;
        const status = 'status' in receipt && !receipt.changedFields.length ? 'unchanged' : 'saved';
        return { status, requestId: input.requestId, draftId: draft.draftId, revision: draft.revision,
          taskId: draft.taskId, courseId: draft.courseId, title: draft.fields.title };
      }
      if (input.requestId) throw new StorageError('invalid');
      if ((input.draftId === undefined) !== (input.revision === undefined) ||
        (input.draftId && (requestedTask || requestedRelease || query || (mode && mode !== 'detail'))))
        throw new StorageError('invalid');
      if (mode === 'draft_list') {
        if (!design || requestedTask || requestedRelease || input.offset || input.objectiveOffset || input.helpNoteOffset)
          throw new StorageError('invalid');
        const drafts = z.array(teacherDraftSchema).parse(await design({ action: 'list' }))
          .filter(item => !query || item.fields.title.normalize('NFKC').toLowerCase().includes(query.normalize('NFKC').toLowerCase()));
        return { drafts: drafts.slice(pageOffset, pageOffset + limit).map(item => ({
          draftId: item.draftId, revision: item.revision, title: item.fields.title, taskId: item.taskId, baseReleaseId: item.baseReleaseId,
        })), nextOffset: pageOffset + limit < drafts.length ? pageOffset + limit : null };
      }
      if (mode === 'list' || mode === 'search') {
        if (requestedTask || requestedRelease || input.offset || input.objectiveOffset || input.helpNoteOffset ||
          (mode === 'search' ? !query : !!query)) throw new StorageError('invalid');
        const rows = mode === 'list' ? await course.list(pageOffset, limit + 1)
          : await course.find(query!, pageOffset, limit + 1);
        return { status: rows.length ? 'ok' : mode === 'list' ? 'empty' : 'missing',
          ...teacherTaskPageFromRows(rows, pageOffset, limit),
          pagination: { mode, limit, ...(query ? { query } : {}) } };
      }
      if ((mode === 'detail' && query) || input.pageOffset !== undefined || input.limit !== undefined)
        throw new StorageError('invalid');
      if (input.query && (input.taskId || input.releaseId)) throw new StorageError('invalid');
      const draftTarget = input.draftId && input.revision ? { kind: 'draft' as const, draftId: input.draftId, revision: input.revision }
        : current?.kind === 'draft' ? current : undefined;
      if (!query && !requestedTask && !requestedRelease && draftTarget && design) {
        const draft = await readDraft(draftTarget);
        return { source: { kind: 'teacher-course-draft', courseId: draft.courseId, draftId: draft.draftId, revision: draft.revision },
          summary: textRange(draft.fields.summary, Math.min(input.offset, Array.from(draft.fields.summary).length), input.length, 1400),
          checklist: draft.fields.checklist?.slice(input.objectiveOffset, input.objectiveOffset + 1),
          taskTitle: draft.fields.title, objectives: draft.fields.objectives.slice(input.objectiveOffset, input.objectiveOffset + 1),
          nextObjectiveOffset: input.objectiveOffset + 1 < draft.fields.objectives.length ? input.objectiveOffset + 1 : null,
          requirements: textRange(draft.fields.requirements || draft.fields.summary, input.offset, input.length, 1400),
          assessment: draft.fields.assessment, helpPolicy: draft.fields.helpPolicy };
      }
      const matches = input.query ? await course.find(input.query) : undefined;
      if (matches && matches.length !== 1) return { status: matches.length ? 'ambiguous' : 'missing',
        candidates: matches.slice(0, 3), more: matches.length > 3,
        nextOffset: matches.length > 3 ? 3 : null, pagination: { mode: 'search', query: input.query!, limit: 3 } };
      const release = await releaseOf(matches?.[0] ?? input);
      const { courseId, taskId, releaseId, contentDigest, taskTitle, helpPolicy } = release;
      const { note, ...rules } = helpPolicy;
      return { source: { kind: 'teacher-course-task', courseId, taskId, releaseId, version: contentDigest },
        ...(matches?.[0] ? { status: 'ok', tasks: [matches[0]] } : {}),
        taskTitle, helpPolicy: rules,
        ...(note !== undefined ? { helpNote: textRange(note, input.helpNoteOffset, input.length, 1000) } : {}),
        objectives: release.objectives.slice(input.objectiveOffset, input.objectiveOffset + 1),
        nextObjectiveOffset: input.objectiveOffset + 1 < release.objectives.length ? input.objectiveOffset + 1 : null,
        requirements: textRange(release.requirements, input.offset, input.length, 1400) };
    }),
    tool('read_design_material', 'list 列固定任务发布版本或固定草稿的材料；detail 加 materialId 读取文本；library 列可选的任教课程资料库固定引用。用 nextOffset 续读。', materialInput, async input => {
      if (input.mode === 'library') {
        if (!library || input.taskId || input.releaseId || input.draftId || input.revision || input.materialId) throw new StorageError('invalid');
        const { items } = teacherLibraryListSchema.parse(await library({ action: 'list' }));
        const end = input.offset + (input.limit ?? 3);
        return { items: items.slice(input.offset, end).map(({ itemId, version, title, kind }) => ({ itemId, version, title, kind })),
          nextOffset: end < items.length ? end : null };
      }
      if (input.mode === 'list' ? !!input.materialId : (!input.materialId || input.limit !== undefined))
        throw new StorageError('invalid');
      if ((input.draftId === undefined) !== (input.revision === undefined) || (input.draftId && (input.taskId || input.releaseId)))
        throw new StorageError('invalid');
      const draftTarget = input.draftId && input.revision ? { kind: 'draft' as const, draftId: input.draftId, revision: input.revision }
        : current?.kind === 'draft' ? current : undefined;
      if (!input.taskId && !input.releaseId && draftTarget && design) {
        const draft = await readDraft(draftTarget);
        const materials = draft.fields.publicMaterials.map((item, index) => ({ ...item,
          materialId: teacherDraftMaterialId(draft.draftId, draft.revision, index) }));
        const mediaType = (item: (typeof materials)[number]) => 'text' in item ? 'text/plain'
          : 'url' in item ? 'text/uri-list' : 'mediaType' in item ? item.mediaType : 'application/octet-stream';
        const source = { kind: 'teacher-course-draft-material', courseId: draft.courseId, draftId: draft.draftId, revision: draft.revision };
        if (input.mode === 'list') {
          const end = input.offset + (input.limit ?? 3);
          return { source, materials: materials.slice(input.offset, end).map(item => ({ title: item.title, materialId: item.materialId, mediaType: mediaType(item) })),
            nextOffset: end < materials.length ? end : null };
        }
        const entry = materials.find(item => item.materialId === input.materialId);
        if (entry && !('text' in entry) && !('url' in entry))
          return { status: 'unsupported-format', materialId: entry.materialId, mediaType: mediaType(entry) };
        if (entry) return { source: { ...source, materialId: entry.materialId }, title: entry.title,
          ...textRange('text' in entry ? entry.text : entry.url, input.offset, input.length) };
        throw new StorageError('missing');
      }
      const release = await releaseOf(input);
      if (input.mode === 'list') {
        const source = { kind: 'teacher-course-task', courseId: release.courseId, taskId: release.taskId,
          releaseId: release.releaseId, version: release.contentDigest };
        const end = input.offset + (input.limit ?? 3);
        return { source, materials: release.materials.slice(input.offset, end), nextOffset: end < release.materials.length ? end : null };
      }
      const entry = release.materials.find(item => item.materialId === input.materialId);
      if (!entry) throw new StorageError('missing');
      if (!/^text\//i.test(entry.mediaType) || entry.byteLength > 2 * 1024 * 1024)
        return { status: 'unsupported-format', materialId: entry.materialId, mediaType: entry.mediaType };
      const material = await course.material(release.releaseId, entry.materialId);
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(material.contentBase64, 'base64')); }
      catch { return { status: 'unsupported-format', materialId: entry.materialId, mediaType: entry.mediaType }; }
      return { source: { kind: 'teacher-course-material', courseId: release.courseId, taskId: release.taskId,
        releaseId: release.releaseId, materialId: material.materialId, version: material.sha256 },
        title: material.title, ...textRange(text, input.offset, input.length) };
    }),
    ...design && current?.kind === 'draft' ? [
      tool('create_design_proposal', 'Save proposed edits for the selected draft revision. The teacher reviews and adopts them from the page.',
        teacherProposalInputSchema, async (proposal, requestId) => {
          const saved = teacherDesignProposalSchema.parse(await design({ action: 'propose', requestId,
            draftId: current.draftId, revision: current.revision, proposal }));
          return { source: { kind: 'design-proposal', proposalId: saved.proposalId, draftId: saved.draftId, revision: saved.revision },
            proposalId: saved.proposalId, pending: saved.proposal.pending };
        }),
    ] : [],
    ...design ? [
      tool('preview_course_release', '为已保存草稿生成正式发布预览。指定 draftId 和 revision，或使用页面草稿引用。可填 scope、studentIds、deadlineAt，null 清除截止时间。更新时未指定的发布设置沿用原版。教师在原发布窗口确认。',
        z.strictObject({ ...teacherDraftReferenceSchema.partial().shape, ...teacherPublicationSettingsSchema.partial().shape,
          deadlineAt: teacherPublicationSettingsSchema.shape.deadlineAt.unwrap().nullable().optional() }), async (input, requestId) => {
          if ((input.draftId === undefined) !== (input.revision === undefined)) throw new StorageError('invalid');
          const draft = input.draftId && input.revision ? { draftId: input.draftId, revision: input.revision } : current?.kind === 'draft' ? current : null;
          if (!draft) throw new StorageError('invalid');
          const state = await readDraft({ kind: 'draft', draftId: draft.draftId, revision: draft.revision });
          const prior = state.baseReleaseId ? teacherPublicationSettingsSchema.parse(await design({
            action: 'releaseSettings', releaseId: state.baseReleaseId,
          })) : undefined;
          const scope = input.scope ?? (input.studentIds ? 'selected' : prior?.scope ?? 'course');
          if (scope === 'course' && input.studentIds?.length) throw new StorageError('invalid');
          const studentIds = input.studentIds ? [...new Set(input.studentIds)]
            : prior?.scope === 'selected' ? prior.studentIds : undefined;
          const deadlineAt = input.deadlineAt === undefined ? prior?.deadlineAt : input.deadlineAt;
          const preview = teacherReleasePreviewSchema.parse(await design({ action: 'preview', requestId,
            draftId: draft.draftId, revision: draft.revision, scope,
            ...(scope === 'selected' && studentIds ? { studentIds } : {}), ...(deadlineAt ? { deadlineAt } : {}) }));
          return { source: { kind: 'release-preview', previewId: preview.previewId, requestId: preview.requestId },
            draftId: preview.draftId, revision: preview.revision, previewId: preview.previewId, requestId: preview.requestId,
            taskId: state.taskId, courseId: state.courseId, title: preview.fields.title, scope: preview.scope, studentCount: preview.studentIds?.length,
              summary: textRange(preview.fields.summary, 0, 500, 1400),
              visibleMaterialTitles: preview.visibleMaterialTitles.slice(0, 8).map(title => textRange(title, 0, 100, 320).text),
              visibleMaterialCount: preview.visibleMaterialTitles.length,
            deadlineAt: preview.deadlineAt, candidateReleaseId: preview.candidateReleaseId, blocking: preview.blocking };
        }),
    ] : [],
    ...design ? [tool('read_course_release_result', 'Read the formal result for the original publication request.',
      z.strictObject({ requestId: z.uuid() }), async ({ requestId }) => {
        const result = await design({ action: 'result', requestId });
        return result ? { status: 'published', result } : { status: 'pending', requestId };
      })] : [],
  ];
}
