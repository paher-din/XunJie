import { z } from 'zod';
import { teacherDraftFileSchema } from './teacher-agent.js';

export const teacherMaterialFileLimit = 50 * 1024 * 1024;
export const teacherMaterialChunkBytes = 1024 * 1024;

export const teacherLibraryItemKindSchema = z.enum(['file', 'text', 'link']);
export const teacherLibraryItemSourceSchema = z.enum(['manual', 'draft', 'release']);

export const teacherLibraryItemSchema = z.strictObject({
  itemId: z.uuid(),
  courseId: z.uuid(),
  taskId: z.uuid().nullable(),
  taskTitle: z.string().optional(),
  taskIds: z.array(z.uuid()).optional(),
  taskTitles: z.array(z.string().min(1).max(300)).optional(),
  title: z.string().min(1).max(300),
  version: z.number().int().positive(),
  kind: teacherLibraryItemKindSchema,
  mediaType: z.string().min(1).max(200),
  byteLength: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  text: z.string().optional(),
  url: z.string().optional(),
  source: teacherLibraryItemSourceSchema,
  editable: z.boolean(),
  groupKey: z.string().min(1).max(1000),
  sourceTaskId: z.uuid().optional(),
  sourceReleaseId: z.uuid().optional(),
  sourceMaterialId: z.uuid().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TeacherLibraryItem = z.infer<typeof teacherLibraryItemSchema>;

export const teacherLibraryListSchema = z.strictObject({
  items: z.array(teacherLibraryItemSchema),
  tasks: z.array(z.strictObject({
    taskId: z.uuid(),
    title: z.string().min(1).max(300),
    hasDraft: z.boolean(),
    pending: z.boolean(),
    error: z.enum(['forbidden', 'missing', 'unavailable', 'corrupt']).optional(),
  })),
});
export type TeacherLibraryList = z.infer<typeof teacherLibraryListSchema>;

export const teacherLibraryContentSchema = z.strictObject({
  itemId: z.uuid(),
  version: z.number().int().positive(),
  title: z.string().min(1).max(300),
  mediaType: z.string().min(1).max(200),
  offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  nextOffset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  byteLength: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  contentBase64: z.string().max(Math.ceil(teacherMaterialChunkBytes / 3) * 4),
});
export type TeacherLibraryContent = z.infer<typeof teacherLibraryContentSchema>;

const request = { requestId: z.uuid() };
const target = { targetTaskId: z.uuid().nullable().optional() };
const itemVersion = { itemId: z.uuid(), version: z.number().int().positive() };

export const teacherLibraryCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('read'), ...itemVersion,
    offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional() }),
  z.strictObject({ action: z.literal('addText'), ...request, ...target,
    title: z.string().trim().min(1).max(300),
    text: z.string().min(1).max(20000),
    confirmDuplicate: z.boolean().default(false) }),
  z.strictObject({ action: z.literal('addLink'), ...request, ...target,
    title: z.string().trim().min(1).max(300),
    url: z.url({ protocol: /^https?$/ }),
    confirmDuplicate: z.boolean().default(false) }),
  z.strictObject({ action: z.literal('uploadChunk'), ...request,
    ...target,
    itemId: z.uuid().optional(),
    version: z.number().int().positive().optional(),
    uploadId: z.uuid(),
    title: z.string().trim().min(1).max(300),
    mediaType: z.string().min(1).max(200),
    offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    contentBase64: z.string().max(Math.ceil(teacherMaterialChunkBytes / 3) * 4),
    complete: z.boolean(),
    confirmDuplicate: z.boolean().default(false) }),
  z.strictObject({ action: z.literal('update'), ...request, ...itemVersion,
    title: z.string().trim().min(1).max(300).optional(),
    text: z.string().min(1).max(20000).optional(),
    url: z.url({ protocol: /^https?$/ }).optional(),
    targetTaskId: z.uuid().nullable().optional() }),
  z.strictObject({ action: z.literal('delete'), ...request, ...itemVersion }),
  z.strictObject({ action: z.literal('select'), ...request, ...itemVersion, targetTaskId: z.uuid() }),
  z.strictObject({ action: z.literal('selectForNewDraft'), ...request, ...itemVersion }),
]);
export type TeacherLibraryCommand = z.infer<typeof teacherLibraryCommandSchema>;

export const teacherLibraryDuplicateSchema = z.strictObject({
  item: teacherLibraryItemSchema,
});
export const teacherLibraryMutationSchema = z.strictObject({
  item: teacherLibraryItemSchema.nullable(),
  duplicate: teacherLibraryDuplicateSchema.nullable().default(null),
});
export type TeacherLibraryMutation = z.infer<typeof teacherLibraryMutationSchema>;

export const teacherLibrarySelectionSchema = z.strictObject({
  itemId: z.uuid(),
  version: z.number().int().positive(),
  material: z.union([
    z.strictObject({ title: z.string().min(1).max(300), text: z.string().min(1).max(20000),
      sourceLibraryItemId: z.uuid(), sourceLibraryVersion: z.number().int().positive() }),
    z.strictObject({ title: z.string().min(1).max(300), url: z.url({ protocol: /^https?$/ }),
      sourceLibraryItemId: z.uuid(), sourceLibraryVersion: z.number().int().positive() }),
    teacherDraftFileSchema,
  ]),
});
export type TeacherLibrarySelection = z.infer<typeof teacherLibrarySelectionSchema>;

export const teacherLibraryUploadReplySchema = z.strictObject({
  offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  item: teacherLibraryItemSchema.optional(),
  duplicate: teacherLibraryDuplicateSchema.nullable().optional(),
});
export type TeacherLibraryUploadReply = z.infer<typeof teacherLibraryUploadReplySchema>;
