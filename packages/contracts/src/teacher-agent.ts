import { z } from 'zod';
import { canonicalValue } from './execution-plan.js';
import { pluginReferencesSchema } from './agent-plugins.js';
import { teachingSkillReferenceSchema, teachingSkillReferencesSchema, type TeachingSkillReference } from './agent-skills.js';
import { modelMessageImagesSchema } from './model-connections.js';
import { answerLevel, teachingHelpPolicySchema } from './course-help.js';
import { courseChecklistSchema, courseRegistrationResultSchema } from './courses.js';
import { sessionMessageAttachmentNamesSchema, sessionMessageMaterialSchema } from './session-materials.js';
import { submissionFeedbackFields, submissionFeedbackSchema } from './school-deliveries.js';
import { componentImportSchema, lessonPlacementSchema, manifestDependencies, type ComponentBinding } from './components.js';

/** Only isolated single-document C1 activities can be added by a teacher through the legacy single-file picker. */
export const teacherActivityPackageSchema = componentImportSchema.refine(({ manifest }) =>
  manifest.requiredCapabilities.every(value => value === 'workspace.read' || value === 'workspace.change')
  && ((manifest.formatVersion === 1 && !manifest.algorithm && !manifest.session && !manifest.operations?.length)
    || (manifest.formatVersion === 4 && !manifest.execution && manifestDependencies(manifest).length === 0)),
  '请选择可独立运行的课堂网页组件包。');
export const teacherComponentPackageSchema = componentImportSchema;
export const teacherActivityToolSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/), title: z.string().trim().min(1).max(200),
  placement: lessonPlacementSchema, componentId: z.uuid(), version: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), sourceReleaseId: z.uuid().optional(),
  sourceKind: z.enum(['course-activity', 'library', 'release']).optional(),
  formatVersion: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  materialIds: z.array(z.uuid()).max(20).optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
});
export type TeacherActivityTool = z.infer<typeof teacherActivityToolSchema>;
export function useLibraryActivityVersion(tool: TeacherActivityTool, version: number, sha256: string,
  formatVersion: NonNullable<TeacherActivityTool['formatVersion']>): TeacherActivityTool {
  const { sourceReleaseId: _sourceReleaseId, ...binding } = tool;
  return { ...binding, sourceKind: 'library', version, sha256, formatVersion };
}
export function releasedActivityTools(releaseId: string, bindings: readonly ComponentBinding[] = []): TeacherActivityTool[] {
  return bindings.flatMap(({ key, configuration, definition: { manifest }, materialIds }) => configuration.placement ? [{
    key, title: configuration.title, placement: configuration.placement, componentId: manifest.componentId,
    version: manifest.version, sha256: manifest.entry.sha256, sourceReleaseId: releaseId,
    ...(manifest.formatVersion !== 1 ? { formatVersion: manifest.formatVersion } : {}),
    ...(materialIds.length ? { materialIds } : {}),
    ...(configuration.parameters ? { parameters: configuration.parameters } : {}),
  }] : []);
}

export const teacherReleaseReferenceSchema = z.object({
  taskId: z.uuid(), releaseId: z.uuid(),
}).strict();

export const teacherDraftReferenceSchema = z.object({ draftId: z.uuid(), revision: z.number().int().positive() }).strict();
const teacherReleaseTargetSchema = teacherReleaseReferenceSchema.extend({ kind: z.literal('release') });
export const teacherTargetSchema = z.discriminatedUnion('kind', [
  teacherReleaseTargetSchema,
  teacherDraftReferenceSchema.extend({ kind: z.literal('draft') }),
]);
export const teacherTaskReferenceSchema = z.strictObject({
  target: teacherTargetSchema,
  title: z.string().max(240),
});
export const teacherFieldNames = {
  title: '任务标题', summary: '任务内容', requirements: '任务要求', checklist: '学习清单',
} as const;

export const teacherAttachmentSchema = sessionMessageMaterialSchema;
export type TeacherAttachment = z.infer<typeof teacherAttachmentSchema>;
export const teacherChatInputContextSchema = z.object({
  teacherTarget: teacherTargetSchema.optional(),
  /** 一条消息可以调用多个 Skill，顺序就是教师在输入框里插入的顺序。 */
  teacherSkills: teachingSkillReferencesSchema.optional(),
  /** 只有旧消息还带单数形式，读取时并入 teacherSkills；新消息不再写入。 */
  teacherSkill: teachingSkillReferenceSchema.optional(),
}).strict();
export type TeacherChatInputContext = z.infer<typeof teacherChatInputContextSchema>;

/** 新旧字段合并出当轮真正生效的 Skill；同一 Skill 只保留一次，以 teacherSkills 的版本为准。 */
export function teacherSkillSelections(context: Pick<TeacherChatInputContext, 'teacherSkill' | 'teacherSkills'>): TeachingSkillReference[] {
  const merged = [...(context.teacherSkills ?? []), ...(context.teacherSkill ? [context.teacherSkill] : [])];
  return merged.filter((item, index) => merged.findIndex(other => other.skillId === item.skillId) === index);
}

export const teacherReviewFeedbackHeader = 'x-xj-teacher-review-feedback';

export const teacherReviewFeedbackSchema = z.strictObject({
  prefillId: z.uuid(), changeId: z.string().min(1).max(160),
  field: z.enum(['title', 'summary', 'requirements', 'checklist', 'publicMaterials', 'activityTools', 'componentSource', 'assessment', 'helpPolicy']),
  label: z.string().min(1).max(120), before: z.string().max(4000), after: z.string().max(4000),
});
export type TeacherReviewFeedback = z.infer<typeof teacherReviewFeedbackSchema>;

const teacherWorkingFieldsSchema = z.array(z.strictObject({
  field: z.enum(['title', 'summary', 'requirements', 'checklist']),
  text: z.string().max(17000),
  excerpt: z.literal(true).optional(),
})).max(4);

export const teacherComponentWorkspaceSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('new') }),
  z.strictObject({ mode: z.literal('edit'), componentId: z.uuid(), title: z.string().max(100),
    version: z.number().int().positive(), entrySha256: z.string().regex(/^[a-f0-9]{64}$/) }),
]);

export const teacherHomeChatInputContextSchema = z.strictObject({
  componentWorkspace: teacherComponentWorkspaceSchema.optional(),
  componentRevisionId: z.uuid().optional(),
  componentStageId: z.uuid().optional(),
  skills: teachingSkillReferencesSchema.optional(),
  pluginRefs: pluginReferencesSchema.optional(),
  materials: z.array(teacherAttachmentSchema).max(64).optional(),
  attachmentNames: sessionMessageAttachmentNamesSchema.optional(),
  messageImages: modelMessageImagesSchema.optional(),
});
export type TeacherHomeChatInputContext = z.infer<typeof teacherHomeChatInputContextSchema>;

export const teacherCourseChatInputContextSchema = teacherChatInputContextSchema.extend({
  componentWorkspace: teacherComponentWorkspaceSchema.optional(),
  componentRevisionId: z.uuid().optional(),
  componentStageId: z.uuid().optional(),
  pluginRefs: pluginReferencesSchema.optional(),
  teacherTarget: teacherTargetSchema.optional(),
  teacherTargetTitle: z.string().max(240).optional(),
  teacherReviewFeedback: teacherReviewFeedbackSchema.optional(),
  teacherTaskReferences: z.array(teacherTaskReferenceSchema).max(4).optional(),
  materials: z.array(teacherAttachmentSchema).max(64).optional(),
  attachmentNames: sessionMessageAttachmentNamesSchema.optional(),
  messageImages: modelMessageImagesSchema.optional(),
  teacherFields: teacherWorkingFieldsSchema.optional(),
});

export const teacherMessageFieldReferenceSchema = z.object({ label: z.string().max(360), text: z.string().max(17000) }).strict();
export type TeacherMessageFieldReference = z.infer<typeof teacherMessageFieldReferenceSchema>;

export function teacherMessageFields(context: unknown): TeacherMessageFieldReference[] {
  const fields = teacherCourseChatInputContextSchema.safeParse(context).data?.teacherFields;
  return fields?.map(item => ({ label: teacherFieldNames[item.field], text: item.text })) ?? [];
}

export function teacherMessageReferenceLabels(context: unknown): string[] {
  const input = teacherCourseChatInputContextSchema.safeParse(context).data;
  if (!input) return [];
  const label = (target: z.infer<typeof teacherTargetSchema>, title?: string) =>
    `${title?.trim() || '未命名任务'} · ${target.kind === 'draft' ? `修订 ${target.revision}` : '发布版本'}`;
  return [
    ...(input.teacherTarget ? [`当前任务 · ${label(input.teacherTarget, input.teacherTargetTitle)}`] : []),
    ...(input.teacherTaskReferences?.map(item => `参考任务 · ${label(item.target, item.title)}`) ?? []),
    ...(input.teacherFields?.map(item => `${teacherFieldNames[item.field]} · ${item.text.trim().replace(/\s+/g, ' ').slice(0, 80) || '空白'}`) ?? []),
  ];
}

export const teacherCourseFileLimit = 50 * 1024 * 1024;
export const teacherCourseFileTypes = {
  pdf: 'application/pdf', doc: 'application/msword', ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;
export const teacherCourseFileSchema = z.strictObject({ title: z.string().trim().min(1).max(300), assetId: z.uuid(),
  mediaType: z.string().min(1).max(200), byteLength: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), });
export const teacherDraftFileSchema = teacherCourseFileSchema.extend({
  sourceLibraryItemId: z.uuid().optional(),
  sourceLibraryVersion: z.number().int().positive().optional(),
}).strict().refine(value => (value.sourceLibraryItemId === undefined) === (value.sourceLibraryVersion === undefined), {
  message: 'source library item and version must be supplied together',
});
export type TeacherDraftFile = z.infer<typeof teacherDraftFileSchema>;
const materialTitle = z.string().trim().min(1).max(300);
const librarySource = {
  sourceLibraryItemId: z.uuid().optional(),
  sourceLibraryVersion: z.number().int().positive().optional(),
};
export const teacherPublicationSettingsSchema = z.strictObject({
  scope: z.enum(['course', 'selected']), studentIds: z.array(z.uuid()).optional(),
  deadlineAt: z.iso.datetime({ offset: true }).optional(),
});
export const teacherDraftFieldsSchema = z.object({
  title: z.string().trim().max(300), summary: z.string().trim().max(4000),
  objectives: z.array(z.string().trim().max(500)).max(20), requirements: z.string().trim().max(17000),
  checklist: courseChecklistSchema.optional(),
  publicMaterials: z.array(z.union([
    z.strictObject({ title: materialTitle, text: z.string().min(1).max(20000), ...librarySource })
      .refine(value => (value.sourceLibraryItemId === undefined) === (value.sourceLibraryVersion === undefined), {
        message: 'source library item and version must be supplied together',
      }),
    z.strictObject({ title: materialTitle, url: z.url({ protocol: /^https?$/ }), ...librarySource })
      .refine(value => (value.sourceLibraryItemId === undefined) === (value.sourceLibraryVersion === undefined), {
        message: 'source library item and version must be supplied together',
      }),
    z.strictObject({ title: materialTitle, releaseId: z.uuid(), materialId: z.uuid(), ...librarySource })
      .refine(value => (value.sourceLibraryItemId === undefined) === (value.sourceLibraryVersion === undefined), {
        message: 'source library item and version must be supplied together',
      }),
    teacherDraftFileSchema,
  ])).default([]),
  componentSource: teacherReleaseReferenceSchema.optional(),
  activityTools: z.array(teacherActivityToolSchema).max(8).refine(tools =>
    new Set(tools.map(tool => tool.key)).size === tools.length && (!tools.length || tools[0]?.placement === 'step'),
    '第一项必须是独立步骤，每项活动的标识须唯一。').optional(),
  assessment: z.string().trim().max(2500), helpPolicy: teachingHelpPolicySchema,
}).strict();
export const teacherDraftSchema = teacherDraftReferenceSchema.extend({
  courseId: z.uuid(), updatedAt: z.string(), fields: teacherDraftFieldsSchema,
  taskId: z.uuid().optional(), baseReleaseId: z.uuid().optional(),
});
export type TeacherDraftFields = z.infer<typeof teacherDraftFieldsSchema>;
export const teacherDesignPrefillSchema = z.strictObject({
  status: z.literal('prefilled'), prefillId: z.uuid(), courseId: z.uuid(),
  target: teacherTargetSchema.optional(), before: teacherDraftFieldsSchema, fields: teacherDraftFieldsSchema,
  conflicts: z.array(z.string()).max(12).optional(),
  attachments: z.array(z.strictObject({ name: z.string().min(1).max(240), reference: teacherAttachmentSchema })).max(20).optional(),
});
export type TeacherDesignPrefill = z.infer<typeof teacherDesignPrefillSchema>;
const teacherDraftMergeSchema = z.strictObject({ prefillId: z.uuid(), workingFields: teacherWorkingFieldsSchema.optional() });
export const teacherSessionMaterialSaveSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('createWithSessionMaterials'), requestId: z.uuid(), fields: teacherDraftFieldsSchema,
    attachments: teacherDesignPrefillSchema.shape.attachments.unwrap().min(1) }),
  teacherDraftReferenceSchema.extend({ action: z.literal('saveWithSessionMaterials'), requestId: z.uuid(),
    fields: teacherDraftFieldsSchema, merge: teacherDraftMergeSchema.optional(),
    attachments: teacherDesignPrefillSchema.shape.attachments.unwrap().min(1) }),
]);
export type TeacherSessionMaterialSave = z.infer<typeof teacherSessionMaterialSaveSchema>;
const sameDraftValue = (a: unknown, b: unknown) => JSON.stringify(canonicalValue(a ?? null)) === JSON.stringify(canonicalValue(b ?? null));

function mergeChecklist(before: NonNullable<TeacherDraftFields['checklist']>,
  latest: NonNullable<TeacherDraftFields['checklist']>, proposed: NonNullable<TeacherDraftFields['checklist']>) {
  const ids = (items: typeof before) => items.map(item => item.itemId);
  const latestOrderChanged = !sameDraftValue(ids(before), ids(latest));
  const proposedOrderChanged = !sameDraftValue(ids(before), ids(proposed));
  if (latestOrderChanged && proposedOrderChanged && !sameDraftValue(ids(latest), ids(proposed))) return undefined;
  const index = (items: typeof before) => new Map(items.map(item => [item.itemId, item]));
  const base = index(before), current = index(latest), suggestion = index(proposed);
  const merged = new Map<string, (typeof before)[number]>();
  for (const id of new Set([...base.keys(), ...current.keys(), ...suggestion.keys()])) {
    const original = base.get(id), local = current.get(id), agent = suggestion.get(id);
    const equalCurrent = sameDraftValue(local, original), equalSuggestion = sameDraftValue(agent, original);
    if (!equalCurrent && !equalSuggestion && !sameDraftValue(local, agent)) return undefined;
    const item = equalCurrent ? agent : local;
    if (item) merged.set(id, item);
  }
  const order = proposedOrderChanged ? proposed : latest;
  return ids(order).map(id => merged.get(id)!);
}

export function mergeTaskDesign(before: TeacherDraftFields, latest: TeacherDraftFields, proposed: TeacherDraftFields) {
  const merged = { ...latest };
  const conflicts: (keyof TeacherDraftFields)[] = [];
  for (const key of Object.keys(proposed) as (keyof TeacherDraftFields)[]) {
    if (key === 'objectives' && proposed.checklist !== undefined) continue;
    if (sameDraftValue(before[key], proposed[key]) || sameDraftValue(latest[key], proposed[key])) continue;
    if (sameDraftValue(before[key], latest[key])) { Object.assign(merged, { [key]: proposed[key] }); continue; }
    if (key === 'checklist' && before.checklist && latest.checklist && proposed.checklist) {
      const checklist = mergeChecklist(before.checklist, latest.checklist, proposed.checklist);
      if (checklist) { merged.checklist = checklist; continue; }
    }
    conflicts.push(key);
  }
  if (merged.checklist !== undefined) merged.objectives = merged.checklist.map(item => item.text);
  return { fields: merged, conflicts };
}

export function compareTeacherDraftSave(before: TeacherDraftFields, latest: TeacherDraftFields, proposed: TeacherDraftFields,
  workingFields: z.infer<typeof teacherWorkingFieldsSchema> = []) {
  const result = mergeTaskDesign(before, latest, proposed);
  for (const { field, text, excerpt } of workingFields) {
    if (excerpt) continue;
    const value = (fields: TeacherDraftFields) => field === 'checklist'
      ? (fields.checklist?.map(item => item.text) ?? fields.objectives).join('\n') : fields[field];
    if (value(before) !== value(proposed) && text !== value(before) && text !== value(proposed) && !result.conflicts.includes(field))
      result.conflicts.push(field);
  }
  const changedFields = (Object.keys(result.fields) as (keyof TeacherDraftFields)[])
    .filter(field => !sameDraftValue(result.fields[field], latest[field]));
  return { ...result, changedFields };
}

export const teacherMergedDraftSaveSchema = z.strictObject({
  status: z.literal('merged'), draft: teacherDraftSchema, beforeRevision: z.number().int().positive(),
  changedFields: z.array(z.string()).max(12),
});
export const teacherDraftSaveReceiptSchema = z.union([teacherDraftSchema, teacherMergedDraftSaveSchema, teacherDesignPrefillSchema]);

export const teacherSessionMaterialImportSchema = teacherDraftReferenceSchema.extend({
  action: z.literal('importSessionMaterial'), requestId: z.uuid(), attachment: teacherAttachmentSchema,
});

const materialSignatureShape = (item: TeacherDraftFields['publicMaterials'][number], text: (value: string) => string) => {
  if ('text' in item) return { kind: 'text', title: text(item.title), text: item.text,
    sourceLibraryItemId: item.sourceLibraryItemId ?? null, sourceLibraryVersion: item.sourceLibraryVersion ?? null };
  if ('url' in item) return { kind: 'url', title: text(item.title), url: item.url,
    sourceLibraryItemId: item.sourceLibraryItemId ?? null, sourceLibraryVersion: item.sourceLibraryVersion ?? null };
  if ('releaseId' in item) return { kind: 'release', title: text(item.title),
    releaseId: item.releaseId, materialId: item.materialId,
    sourceLibraryItemId: item.sourceLibraryItemId ?? null, sourceLibraryVersion: item.sourceLibraryVersion ?? null };
  return { kind: 'file', title: text(item.title), mediaType: item.mediaType,
    byteLength: item.byteLength, sha256: item.sha256,
    sourceLibraryItemId: item.sourceLibraryItemId ?? null, sourceLibraryVersion: item.sourceLibraryVersion ?? null };
};

/**
 * Compare authored task content independently of draft revisions and storage timestamps.
 * Checklist identity stays significant so reordered or replaced rows remain visible as an update.
 */
export function teacherDesignFieldsSignature(fields: TeacherDraftFields): string {
  const trim = (value: string) => value.trim();
  const checklist = (fields.checklist ?? []).filter(item => item.text.trim()).map(item => ({
    itemId: item.itemId, text: trim(item.text),
  }));
  const publicMaterials = fields.publicMaterials.map(item => materialSignatureShape(item, trim));
  return JSON.stringify({
    title: trim(fields.title),
    summary: trim(fields.summary),
    requirements: trim(fields.requirements),
    objectives: fields.objectives.map(trim).filter(Boolean),
    checklist,
    publicMaterials,
    componentSource: fields.componentSource ?? null,
    activityTools: (fields.activityTools ?? []).map(({ sourceReleaseId: _release, sourceKind: _kind, formatVersion: _fv, ...tool }) => tool),
    assessment: trim(fields.assessment),
    helpPolicy: {
      version: fields.helpPolicy.version,
      questions: fields.helpPolicy.questions,
      scope: fields.helpPolicy.scope,
      note: trim(fields.helpPolicy.note ?? ''),
      workspaceOps: fields.helpPolicy.workspaceOps ?? 'allowed',
      answers: answerLevel(fields.helpPolicy),
    },
  });
}

/**
 * Editor-exact signature: every byte the teacher can see or change stays significant.
 * Whitespace, blank checklist rows and legacy raw answer values all mark the draft dirty;
 * the semantic signature above stays the source of truth for "same as published".
 */
export function teacherDesignEditorSignature(fields: TeacherDraftFields): string {
  const raw = (value: string) => value;
  return JSON.stringify({
    title: raw(fields.title),
    summary: raw(fields.summary),
    requirements: raw(fields.requirements),
    objectives: fields.objectives,
    checklist: (fields.checklist ?? []).map(item => ({ itemId: item.itemId, text: raw(item.text) })),
    publicMaterials: fields.publicMaterials.map(item => materialSignatureShape(item, raw)),
    componentSource: fields.componentSource ?? null,
    activityTools: (fields.activityTools ?? []).map(({ sourceReleaseId: _release, sourceKind: _kind, formatVersion: _fv, ...tool }) => tool),
    assessment: raw(fields.assessment),
    helpPolicy: {
      version: fields.helpPolicy.version,
      questions: fields.helpPolicy.questions,
      scope: fields.helpPolicy.scope,
      note: raw(fields.helpPolicy.note ?? ''),
      workspaceOps: fields.helpPolicy.workspaceOps ?? 'allowed',
      answers: fields.helpPolicy.answers ?? 'full',
      predictionGate: fields.helpPolicy.predictionGate ?? null,
    },
  });
}
const proposalFields = teacherDraftFieldsSchema.omit({ publicMaterials: true, componentSource: true, activityTools: true });
export const teacherDraftFieldSchema = proposalFields.keyof();
export const teacherEvidenceSchema = z.union([
  teacherReleaseReferenceSchema.extend({ materialId: z.uuid().optional() }),
  z.strictObject({ kind: z.literal('attachment'), attachment: teacherAttachmentSchema }),
]);
export type TeacherEvidence = z.infer<typeof teacherEvidenceSchema>;
export const teacherProposalInputSchema = z.object({
  patch: proposalFields.partial(), rationale: z.string().trim().min(1).max(1200),
  evidence: z.array(teacherEvidenceSchema).max(10),
  pending: z.array(z.string().trim().min(1).max(500)).max(10),
  pendingFields: z.array(teacherDraftFieldSchema).max(6).optional(),
}).strict();
export const teacherDesignProposalSchema = teacherDraftReferenceSchema.extend({
  proposalId: z.uuid(), before: teacherDraftFieldsSchema, proposal: teacherProposalInputSchema,
});
const request = { requestId: z.uuid() };
export const courseReviewSummarySchema = z.object({
  students: z.array(z.object({ principalId: z.uuid(), name: z.string() })),
  receipts: z.array(z.object({ submissionId: z.uuid(), studentId: z.uuid(), taskId: z.uuid(), releaseId: z.uuid(),
    receivedAt: z.iso.datetime(), feedback: submissionFeedbackSchema.optional(),
    files: z.array(z.object({ name: z.string(), kind: z.string(), bytes: z.number().int().nonnegative().nullable() })) })),
});
export type CourseReviewSummary = z.infer<typeof courseReviewSummarySchema>;
export const teacherDesignCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.strictObject({ action: z.literal('roster') }),
  z.strictObject({ action: z.literal('courseReview') }),
  z.strictObject({ action: z.literal('releaseSettings'), releaseId: z.uuid() }),
  z.strictObject({ action: z.literal('releaseDesign'), taskId: z.uuid(), releaseId: z.uuid().optional() }),
  z.strictObject({ action: z.literal('legacyDrafts') }),
  z.strictObject({ action: z.literal('submissionReceipts'), releaseId: z.uuid() }),
  z.strictObject({ action: z.literal('reviewSubmissions') }),
  z.strictObject({ action: z.literal('sendFeedback'), ...request, submissionId: z.uuid(),
    expectedRevision: z.number().int().nonnegative(), ...submissionFeedbackFields }),
  z.strictObject({ action: z.literal('reviewAttachment'), submissionId: z.uuid(), objectId: z.uuid(),
    source: z.enum(['work', 'artifact', 'evidence', 'resource']).optional(), evidenceId: z.uuid().optional() }),
  z.strictObject({ action: z.literal('revise'), ...request, releaseId: z.uuid() }),
  z.strictObject({ action: z.literal('discardDraft'), ...request, draftId: z.uuid() }),
  z.strictObject({ action: z.literal('uploadChunk'), ...request, draftId: z.uuid(), uploadId: z.uuid(),
    title: materialTitle, mediaType: z.string().min(1).max(200), offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    contentBase64: z.string().max(Math.ceil(1024 * 1024 / 3) * 4), complete: z.boolean() }),
  z.strictObject({ action: z.literal('uploadMaterial'), ...request, draftId: z.uuid(),
    title: z.string().trim().min(1).max(300), contentBase64: z.string().min(1).max(Math.ceil(teacherCourseFileLimit / 3) * 4) }),
  teacherReleaseReferenceSchema.extend({ action: z.literal('release') }),
  z.object({ action: z.literal('read'), draftId: z.uuid(), revision: z.number().int().positive().optional() }).strict(),
  z.strictObject({ action: z.literal('storeActivityComponent'), bundle: teacherComponentPackageSchema }),
  z.strictObject({ action: z.literal('readActivityComponent'), tool: teacherActivityToolSchema }),
  teacherDraftReferenceSchema.extend({ action: z.literal('tryActivities') }).strict(),
  z.object({ action: z.literal('create'), ...request, fields: teacherDraftFieldsSchema }).strict(),
  teacherDraftReferenceSchema.extend({ action: z.literal('save'), ...request, fields: teacherDraftFieldsSchema,
    merge: teacherDraftMergeSchema.optional() }),
  teacherDraftReferenceSchema.extend({ action: z.literal('propose'), ...request, proposal: teacherProposalInputSchema }),
  z.object({ action: z.literal('proposal'), proposalId: z.uuid() }).strict(),
  z.object({ action: z.literal('conflicts'), draftId: z.uuid() }).strict(),
  teacherDraftReferenceSchema.extend({ action: z.literal('adopt'), ...request, proposalId: z.uuid(),
    fields: z.array(teacherDraftFieldSchema).min(1).max(6) }),
  teacherDraftReferenceSchema.extend({ action: z.literal('recordConflict'), ...request,
    evidence: z.array(teacherEvidenceSchema).min(2).max(10), fields: z.array(teacherDraftFieldSchema).min(1).max(6),
    note: z.string().trim().min(1).max(1200) }),
  teacherDraftReferenceSchema.extend({ action: z.literal('resolveConflict'), ...request,
    conflictId: z.uuid(), decision: z.string().trim().min(1).max(1200) }),
  teacherDraftReferenceSchema.extend({ action: z.literal('preview'), ...request,
    ...teacherPublicationSettingsSchema.partial().shape }),
  z.object({ action: z.literal('confirm'), ...request, previewId: z.uuid() }).strict(),
  z.object({ action: z.literal('result'), ...request }).strict(),
  z.object({ action: z.literal('draftSaveResult'), ...request }).strict(),
  z.object({ action: z.literal('publication'), ...request }).strict(),
  z.strictObject({ action: z.literal('publicationForDraft'), draftId: z.uuid() }),
  z.strictObject({ action: z.literal('readDraftMaterial'), draftId: z.uuid(), assetId: z.uuid(),
    offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }),
]);
export type TeacherDesignCommand = z.infer<typeof teacherDesignCommandSchema>;
export const legacyTeacherDraftSchema = z.strictObject({
  draft: teacherDraftSchema,
  revisions: z.array(teacherDraftSchema).min(1),
  files: z.array(teacherCourseFileSchema),
  proposals: z.array(teacherDesignProposalSchema),
  conflicts: z.array(z.strictObject({
    conflictId: z.uuid(),
    basis: z.unknown(),
    decision: z.string().nullable(),
  })),
  safeToDiscard: z.boolean(),
  pending: z.boolean(),
  unowned: z.boolean(),
});
export type LegacyTeacherDraft = z.infer<typeof legacyTeacherDraftSchema>;
export const legacyTeacherDraftListSchema = z.strictObject({
  drafts: z.array(legacyTeacherDraftSchema),
});
export const teacherDraftMaterialPartSchema = z.strictObject({
  offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  contentBase64: z.string().max(Math.ceil(1024 * 1024 / 3) * 4),
});
export const teacherReleasePreviewSchema = teacherDraftReferenceSchema.extend({
  previewId: z.uuid(), requestId: z.uuid(), candidateReleaseId: z.uuid(),
  fields: teacherDraftFieldsSchema, blocking: z.array(z.string()), ...teacherPublicationSettingsSchema.shape,
  componentPreparation: z.array(z.object({ detail: z.string(), state: z.string() })).default([]),
  visibleMaterialTitles: z.array(z.string()).default([]),
});
export const teacherDraftPublicationStateSchema = z.strictObject({
  preview: teacherReleasePreviewSchema,
  result: courseRegistrationResultSchema.nullable(),
});
export const teacherReleaseVersionSchema = z.strictObject({
  releaseId: z.uuid(), publishedAt: z.string(), title: z.string().min(1).max(300), isCurrent: z.boolean(),
});
export const teacherPublishedDesignSchema = z.strictObject({
  taskId: z.uuid(), releaseId: z.uuid(), publishedAt: z.string(), isCurrent: z.boolean(),
  fields: teacherDraftFieldsSchema, settings: teacherPublicationSettingsSchema,
});
export const teacherReleaseDesignResultSchema = z.strictObject({
  taskId: z.uuid(), currentReleaseId: z.uuid(), versions: z.array(teacherReleaseVersionSchema),
  selected: teacherPublishedDesignSchema, draft: teacherDraftSchema.nullable(),
});
export type TeacherReleaseDesignResult = z.infer<typeof teacherReleaseDesignResultSchema>;

export function pendingTeacherProposalFields(proposal?: z.infer<typeof teacherProposalInputSchema>): readonly string[] {
  if (!proposal?.pending.length) return [];
  return proposal.pendingFields?.length ? proposal.pendingFields : Object.keys(proposal.patch);
}

export const teacherTaskSummarySchema = teacherReleaseReferenceSchema.extend({ title: z.string(), publishedAt: z.string() });
export type TeacherTaskSummary = z.infer<typeof teacherTaskSummarySchema>;

export const teacherTaskPageRequestSchema = z.strictObject({
  query: z.string().trim().min(1).max(200).optional(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(5),
});
export const teacherTaskPageSchema = z.strictObject({
  tasks: z.array(teacherTaskSummarySchema),
  nextOffset: z.number().int().nonnegative().nullable(),
});
export const teacherTaskQueryResultSchema = z.object({
  status: z.enum(['ok', 'empty', 'missing', 'ambiguous']),
  tasks: z.array(teacherTaskSummarySchema).optional(),
  candidates: z.array(teacherTaskSummarySchema).optional(),
  nextOffset: z.number().int().nonnegative().nullable().optional(),
  pagination: z.object({ mode: z.enum(['list', 'search']), query: z.string().optional(), limit: z.number() }).optional(),
});
export function teacherTaskPageFromRows(rows: readonly TeacherTaskSummary[], offset: number, limit: number) {
  return { tasks: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
}
