import { operationId } from '@xunjie/storage/identity';
import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import type { AgentTool } from '@xunjie/agent-runtime';
import type { CourseMaterialContent, CourseRelease } from '@xunjie/contracts/courses';
import { teacherDesignProposalSchema, teacherDraftSchema, teacherProposalInputSchema, teacherReleasePreviewSchema, teacherTargetSchema,
  teacherReleaseReferenceSchema, teacherTaskPageFromRows, type TeacherTaskSummary } from '@xunjie/contracts/teacher-agent';
import { completed, errored, json } from '../capabilities/tool-support.js';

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
const taskInput = z.object({ ...targetFields, mode: z.enum(['list', 'search', 'detail']).optional(), pageOffset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(5).optional(), query: z.string().trim().min(1).max(200).optional(),
  offset, length, objectiveOffset: offset, helpNoteOffset: offset }).strict();
const materialInput = z.object({ ...targetFields, mode: z.enum(['list', 'detail']).optional(), materialId: z.uuid().optional(), offset, length, limit: z.number().int().min(1).max(3).optional() }).strict();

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

export function createTeacherCourseTools(course: TeacherPublishedCourse, current?: Target, design?: Design): AgentTool[] {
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
      override({ jsonSchema }) { if (jsonSchema.format === 'uuid') delete jsonSchema.format; } }) },
      supportsBackground: false,
      async execute(call, context) {
        if (call.executionMode === 'background') return errored('仅支持前台读取。');
        try {
          await context.assertActive();
          const result = json(await read(schema.parse(call.input), call.toolCallId));
          await context.assertActive();
          return completed(JSON.stringify(result), result);
        } catch (error) {
          if (error instanceof z.ZodError) return errored('工具参数无效。', { reason: 'invalid' });
          if (!(error instanceof StorageError)) throw error;
          return errored(error.code === 'invalid' ? '任务、发布版本或读取范围无效。' : '课程资料暂不可读取。', { reason: error.code });
        }
      } };
  }
  return [
    tool('read_course_task', '读取本课发布任务。mode=list 无需名称，忽略页面选中项；mode=search 使用 query 查标题；列表和搜索用 pageOffset 和 limit 分页。mode=detail 使用 taskId+releaseId 或页面引用。用 offset、objectiveOffset、helpNoteOffset 续读详情。', taskInput, async input => {
      const { mode, query, taskId: requestedTask, releaseId: requestedRelease, pageOffset = 0, limit = 3 } = input;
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
      if (!query && !requestedTask && !requestedRelease && current?.kind === 'draft' && design) {
        const draft = await readDraft(current);
        return { source: { kind: 'teacher-course-draft', courseId: draft.courseId, draftId: draft.draftId, revision: draft.revision },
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
    tool('read_design_material', 'mode=list 列出固定发布版本的公开材料，mode=detail 加 materialId 读取公开 UTF-8 文本。用 nextOffset 续读。', materialInput, async input => {
      if (input.mode === 'list' ? !!input.materialId : (!input.materialId || input.limit !== undefined))
        throw new StorageError('invalid');
      if (!input.taskId && !input.releaseId && current?.kind === 'draft' && design) {
        const draft = await readDraft(current);
        const materials = draft.fields.publicMaterials.map((item, index) => ({ ...item,
          materialId: operationId('teacher-draft-material:' + draft.draftId + ':' + draft.revision + ':' + index) }));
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
      tool('preview_course_release', 'Check the selected draft for release and return the review reference. Only the teacher can confirm publishing.',
        z.strictObject({}), async (_, requestId) => {
          const preview = teacherReleasePreviewSchema.parse(await design({ action: 'preview', requestId,
            draftId: current.draftId, revision: current.revision }));
          return { source: { kind: 'release-preview', previewId: preview.previewId, requestId: preview.requestId },
            candidateReleaseId: preview.candidateReleaseId, blocking: preview.blocking };
        }),
    ] : [],
    ...design ? [tool('read_course_release_result', 'Read the formal result for the original publication request.',
      z.strictObject({ requestId: z.uuid() }), async ({ requestId }) => {
        const result = await design({ action: 'result', requestId });
        return result ? { status: 'published', result } : { status: 'pending', requestId };
      })] : [],
  ];
}
