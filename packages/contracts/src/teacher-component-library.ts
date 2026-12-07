import { z } from 'zod';
import {
  componentImportSchema,
  componentValidationReportSchema,
  stateShapeSchema,
} from './components.js';
import {
  componentCoverageSchema,
  componentLayoutSchema,
  componentPresentationSchema,
  componentReturnPaths,
  courseBrowserReviewSchema,
} from './course-component-design.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const tagSchema = z.string().trim().min(1).max(40);
const actionName = z.enum(['click', 'press', 'fill', 'drag', 'text', 'value', 'checked', 'enabled', 'hidden', 'inside', 'aligned']);
const checkStepSchema = z.record(z.string(), z.unknown());

export const teacherComponentStatusSchema = z.enum(['draft', 'active', 'archived']);
export type TeacherComponentStatus = z.infer<typeof teacherComponentStatusSchema>;

export const teacherComponentOriginSchema = z.enum(['authored', 'imported', 'forked', 'artifact-extracted']);
export type TeacherComponentOrigin = z.infer<typeof teacherComponentOriginSchema>;

export const teacherComponentCapabilityLevelSchema = z.enum(['C1', 'C2', 'C3', 'C4']);
export type TeacherComponentCapabilityLevel = z.infer<typeof teacherComponentCapabilityLevelSchema>;

export const teacherComponentAuthoredSourceSchema = z.object({
  markup: z.string().max(120000),
  css: z.string().max(60000),
  script: z.string().max(120000),
  work: z.object({
    shape: stateShapeSchema,
    initial: z.unknown(),
  }).strict().optional(),
}).strict();
export type TeacherComponentAuthoredSource = z.infer<typeof teacherComponentAuthoredSourceSchema>;

export const teacherComponentDraftMetadataSchema = z.object({
  goal: z.string().trim().max(500).optional(),
  design: componentLayoutSchema.optional(),
  requiredActions: z.array(actionName).max(16).optional(),
  checks: z.array(z.object({
    name: z.string().min(1).max(100),
    steps: z.array(checkStepSchema).min(1).max(24),
  }).strict()).max(12).optional(),
  coverage: componentCoverageSchema.optional(),
  presentation: componentPresentationSchema.optional(),
  returnPaths: componentReturnPaths.optional(),
  browserReview: courseBrowserReviewSchema.optional(),
  sourceToolCallId: z.uuid().optional(),
}).strict();
export type TeacherComponentDraftMetadata = z.infer<typeof teacherComponentDraftMetadataSchema>;

export const teacherComponentDraftSchema = z.object({
  draftId: z.uuid(),
  componentId: z.uuid(),
  baseVersion: z.number().int().positive().nullable(),
  title: z.string().trim().min(1).max(100),
  summary: z.string().max(500),
  tags: z.array(tagSchema).max(8),
  authoredSource: teacherComponentAuthoredSourceSchema.optional(),
  bundle: componentImportSchema,
  metadata: teacherComponentDraftMetadataSchema.optional(),
  validation: componentValidationReportSchema,
  updatedAt: z.string(),
}).strict();
export type TeacherComponentDraft = z.infer<typeof teacherComponentDraftSchema>;

export const teacherComponentVersionSummarySchema = z.object({
  componentId: z.uuid(),
  version: z.number().int().positive(),
  formatVersion: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  title: z.string().min(1).max(100),
  summary: z.string().max(500),
  tags: z.array(tagSchema).max(8),
  capabilityLevel: teacherComponentCapabilityLevelSchema,
  definitionDigest: digest,
  entrySha256: digest,
  resourceCount: z.number().int().positive(),
  totalResourceBytes: z.number().int().positive(),
  license: z.string().max(120).optional(),
  presentation: componentValidationReportSchema.shape.presentation,
  publishedAt: z.string(),
}).strict();
export type TeacherComponentVersionSummary = z.infer<typeof teacherComponentVersionSummarySchema>;

export const teacherComponentItemSchema = z.object({
  componentId: z.uuid(),
  status: teacherComponentStatusSchema,
  origin: teacherComponentOriginSchema,
  forkedFrom: z.object({
    componentId: z.uuid(),
    version: z.number().int().positive(),
  }).strict().optional(),
  title: z.string().min(1).max(100),
  summary: z.string().max(500),
  tags: z.array(tagSchema).max(8),
  capabilityLevel: teacherComponentCapabilityLevelSchema,
  formatVersion: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  latestVersion: z.number().int().positive().nullable(),
  activeDraftId: z.uuid().nullable(),
  validationValid: z.boolean(),
  errorCount: z.number().int().nonnegative(),
  warningCount: z.number().int().nonnegative(),
  versions: z.array(teacherComponentVersionSummarySchema).max(200),
  usageCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict();
export type TeacherComponentItem = z.infer<typeof teacherComponentItemSchema>;

export const teacherComponentDetailSchema = z.object({
  item: teacherComponentItemSchema,
  draft: teacherComponentDraftSchema.nullable(),
  latestBundle: componentImportSchema.nullable(),
}).strict();
export type TeacherComponentDetail = z.infer<typeof teacherComponentDetailSchema>;

export const teacherComponentLibraryListSchema = z.object({
  items: z.array(teacherComponentItemSchema),
}).strict();
export type TeacherComponentLibraryList = z.infer<typeof teacherComponentLibraryListSchema>;

export const teacherComponentLibraryCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('list'),
    status: z.enum(['all', 'draft', 'active', 'archived']).optional(),
    query: z.string().max(200).optional(),
    capabilityLevel: teacherComponentCapabilityLevelSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('read'),
    componentId: z.uuid(),
    version: z.number().int().positive().optional(),
  }),
  z.strictObject({
    action: z.literal('readVersionBundle'),
    componentId: z.uuid(),
    version: z.number().int().positive(),
  }),
  z.strictObject({
    action: z.literal('validate'),
    bundle: z.unknown(),
    authoredSource: teacherComponentAuthoredSourceSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('createDraft'),
    requestId: z.uuid(),
    origin: teacherComponentOriginSchema,
    title: z.string().trim().min(1).max(100),
    summary: z.string().max(500).optional(),
    tags: z.array(tagSchema).max(8).optional(),
    authoredSource: teacherComponentAuthoredSourceSchema.optional(),
    bundle: componentImportSchema,
    metadata: teacherComponentDraftMetadataSchema.optional(),
    forkedFrom: z.object({
      componentId: z.uuid(),
      version: z.number().int().positive(),
    }).strict().optional(),
  }),
  z.strictObject({
    action: z.literal('saveDraft'),
    requestId: z.uuid(),
    componentId: z.uuid(),
    draftId: z.uuid(),
    title: z.string().trim().min(1).max(100).optional(),
    summary: z.string().max(500).optional(),
    tags: z.array(tagSchema).max(8).optional(),
    authoredSource: teacherComponentAuthoredSourceSchema.optional(),
    bundle: componentImportSchema,
    metadata: teacherComponentDraftMetadataSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('publishVersion'),
    requestId: z.uuid(),
    componentId: z.uuid(),
    draftId: z.uuid(),
  }),
  z.strictObject({
    action: z.literal('importPackage'),
    requestId: z.uuid(),
    bundle: componentImportSchema,
    summary: z.string().max(500).optional(),
    tags: z.array(tagSchema).max(8).optional(),
    publishImmediately: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal('forkVersion'),
    requestId: z.uuid(),
    sourceComponentId: z.uuid(),
    sourceVersion: z.number().int().positive(),
    title: z.string().trim().min(1).max(100).optional(),
  }),
  z.strictObject({
    action: z.literal('archive'),
    requestId: z.uuid(),
    componentId: z.uuid(),
    archived: z.boolean(),
  }),
  z.strictObject({
    action: z.literal('exportVersion'),
    componentId: z.uuid(),
    version: z.number().int().positive().optional(),
  }),
]);
export type TeacherComponentLibraryCommand = z.infer<typeof teacherComponentLibraryCommandSchema>;
