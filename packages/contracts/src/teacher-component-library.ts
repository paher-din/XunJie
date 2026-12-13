import { z } from 'zod';
import {
  componentDependencySchema,
  componentImportSchema,
  componentSelfTestStepSchema,
  componentUnifiedCapabilities,
  componentValidationReportSchema,
  preparationReasonCodes,
  preparationStageSchema,
  preparationStatuses,
  stateShapeSchema,
} from './components.js';
import { teachingHelpPolicySchema } from './course-help.js';
import { executionTargetSchema } from './execution-plan.js';
import { teachingArtifactPayloadSchema } from './teaching-artifacts.js';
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
    steps: z.array(checkStepSchema).min(1).max(48),
  }).strict()).max(12).optional(),
  coverage: componentCoverageSchema.optional(),
  presentation: componentPresentationSchema.optional(),
  returnPaths: componentReturnPaths.optional(),
  browserReview: courseBrowserReviewSchema.optional(),
  sourceToolCallId: z.uuid().optional(),
  extractedFromArtifact: z.object({
    artifactId: z.uuid().optional(),
    revisionId: z.uuid().optional(),
    strippedCapabilities: z.array(z.string().max(80)).max(32),
  }).strict().optional(),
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

export const approvedComponentDependencySchema = z.object({
  dependencyId: componentDependencySchema.shape.dependencyId,
  package: componentDependencySchema.shape.package,
  version: componentDependencySchema.shape.version,
  role: componentDependencySchema.shape.role,
  mediaType: componentDependencySchema.shape.mediaType,
  capability: z.enum(componentUnifiedCapabilities),
  globalName: z.string().min(1).max(80),
  description: z.string().min(1).max(300),
  license: z.string().min(1).max(80),
  resourceId: z.uuid(),
  sha256: digest,
  byteLength: z.number().int().positive(),
  contentBase64: z.string().min(1),
  selfTestSteps: z.array(componentSelfTestStepSchema).min(1).max(16),
}).strict();
export type ApprovedComponentDependency = z.infer<typeof approvedComponentDependencySchema>;

export const extractableArtifactSummarySchema = z.object({
  artifactId: z.uuid(),
  activityId: z.uuid(),
  revisionId: z.uuid(),
  version: z.number().int().positive(),
  title: z.string().min(1).max(100),
  display: z.enum(['card', 'page']),
  createdAt: z.string(),
  payload: teachingArtifactPayloadSchema,
}).strict();
export type ExtractableArtifactSummary = z.infer<typeof extractableArtifactSummarySchema>;

export const componentTaskUsageSchema = z.object({
  courseId: z.uuid(),
  draftId: z.uuid(),
  revision: z.number().int().positive(),
  taskId: z.uuid().optional(),
  taskTitle: z.string(),
  toolKey: z.string(),
  toolTitle: z.string(),
  pinnedVersion: z.number().int().positive(),
  pinnedSha256: digest,
  latestVersion: z.number().int().positive(),
  compatibility: z.enum(['up-to-date', 'compatible', 'state-version-changed']),
  needsUpdate: z.boolean(),
  published: z.boolean().optional(),
}).strict();
export type ComponentTaskUsage = z.infer<typeof componentTaskUsageSchema>;

export const componentTaskSyncResultSchema = z.object({
  componentId: z.uuid(),
  targetVersion: z.number().int().positive(),
  syncedDraftIds: z.array(z.uuid()),
  skippedDraftIds: z.array(z.uuid()),
}).strict();
export type ComponentTaskSyncResult = z.infer<typeof componentTaskSyncResultSchema>;

export const componentAgentDryRunInputSchema = z.object({
  bundle: componentImportSchema,
  sampleState: z.unknown(),
  sampleObservations: z.array(z.object({
    operationId: z.string().min(1).max(64),
    initiator: z.enum(['student', 'agent']).default('student'),
    status: z.enum(['confirmed', 'running', 'failed']).default('confirmed'),
    output: z.record(z.string(), z.unknown()),
    diagnostics: z.array(z.string().max(400)).max(20).optional(),
  }).strict()).max(8).optional(),
  helpPolicy: teachingHelpPolicySchema,
  predictionSubmitted: z.boolean().optional(),
  invocation: z.object({
    operationId: z.string().min(1).max(64),
    parameters: z.record(z.string(), z.unknown()),
  }).strict().optional(),
}).strict();
export type ComponentAgentDryRunInput = z.infer<typeof componentAgentDryRunInputSchema>;

export const componentAgentDryRunTraceSchema = z.object({
  effectivePolicy: z.object({
    questionsAllowed: z.boolean(),
    workspaceOpsAllowed: z.boolean(),
    answerLevel: z.string(),
    predictionGateActive: z.boolean(),
    predictionSubmitted: z.boolean(),
    predictionHidden: z.boolean(),
  }).strict(),
  projectedStateViews: z.array(z.object({
    viewId: z.string(),
    description: z.string(),
    redacted: z.boolean(),
    reason: z.string().optional(),
    fields: z.array(z.object({
      path: z.string(),
      meaning: z.string(),
      values: z.array(z.string()),
    }).strict()),
  }).strict()),
  projectedObservations: z.array(z.object({
    viewId: z.string(),
    operationId: z.string(),
    initiator: z.enum(['student', 'agent']),
    statusOnly: z.boolean(),
    status: z.string(),
    output: z.record(z.string(), z.unknown()).nullable(),
    diagnostics: z.array(z.string()),
  }).strict()),
  exposedTools: z.array(z.object({
    operationId: z.string(),
    effectClass: z.string(),
    toolDescription: z.string(),
    requiresWorkspaceOpsAllowed: z.boolean(),
    respectsPredictionGate: z.boolean(),
    prohibitsWorkMutation: z.literal(true),
    inputSchema: z.record(z.string(), z.unknown()),
  }).strict()),
  hiddenTools: z.array(z.object({
    operationId: z.string(),
    reason: z.string(),
  }).strict()),
  guidance: z.object({
    role: z.literal('source-data'),
    summary: z.string(),
    nonClaims: z.array(z.string()),
  }).strict().nullable(),
  simulatedInvocation: z.object({
    allowed: z.boolean(),
    initiator: z.literal('agent'),
    operationId: z.string(),
    reason: z.string().optional(),
    normalizedParameters: z.record(z.string(), z.unknown()).optional(),
  }).strict().optional(),
}).strict();
export type ComponentAgentDryRunTrace = z.infer<typeof componentAgentDryRunTraceSchema>;

export const teacherComponentLibraryListSchema = z.object({
  items: z.array(teacherComponentItemSchema),
}).strict();
export type TeacherComponentLibraryList = z.infer<typeof teacherComponentLibraryListSchema>;

export const componentPreparationDiagnosticsSummarySchema = z.object({
  componentId: z.uuid(),
  version: z.number().int().positive(),
  definitionDigest: digest,
  capabilityLevel: teacherComponentCapabilityLevelSchema,
  executionKind: z.enum(['none', 'wasm-algorithm', 'browser-runtime', 'native-session']),
  totalReports: z.number().int().nonnegative(),
  classroomReports: z.number().int().nonnegative(),
  previewReports: z.number().int().nonnegative(),
  statusCounts: z.object({
    unprepared: z.number().int().nonnegative(),
    preparing: z.number().int().nonnegative(),
    'permission-required': z.number().int().nonnegative(),
    repairable: z.number().int().nonnegative(),
    'unsupported-device': z.number().int().nonnegative(),
    'self-test-failed': z.number().int().nonnegative(),
    ready: z.number().int().nonnegative(),
  }).strict(),
  byPlatform: z.array(z.object({
    platform: z.string().min(1).max(64),
    browser: z.string().min(1).max(64),
    total: z.number().int().nonnegative(),
    ready: z.number().int().nonnegative(),
    nonReady: z.number().int().nonnegative(),
    medianDurationMs: z.number().int().nonnegative(),
    cacheHitRate: z.number().min(0).max(1),
  }).strict()).max(50),
  failureHotspots: z.array(z.object({
    stage: preparationStageSchema,
    reason: z.enum(preparationReasonCodes),
    count: z.number().int().positive(),
    platforms: z.array(z.string().min(1).max(64)).max(20),
    sampleNote: z.string().max(300).optional(),
  }).strict()).max(30),
  recentReports: z.array(z.object({
    platform: z.string().min(1).max(64),
    browser: z.string().min(1).max(64),
    browserVersion: z.string().max(64),
    hostVersion: z.string().min(1).max(64),
    status: z.enum(preparationStatuses),
    reason: z.enum(preparationReasonCodes),
    stage: preparationStageSchema,
    durationMs: z.number().int().nonnegative(),
    cacheHit: z.boolean(),
    preview: z.boolean(),
    memoryNote: z.string().max(300).optional(),
  }).strict()).max(20),
  deploymentTargets: z.array(z.object({
    courseId: z.uuid(),
    taskId: z.uuid(),
    releaseId: z.uuid(),
    planDigest: digest,
    preparedAt: z.string(),
    state: z.enum(['ready', 'blocked']),
    targets: z.array(z.object({
      componentKey: z.string().min(1).max(80),
      operationId: z.string().min(1).max(80),
      target: executionTargetSchema,
      state: z.enum(['ready', 'unavailable']),
      detail: z.string().max(500),
    }).strict()).max(32),
  }).strict()).max(20),
  targetSummary: z.array(z.object({
    target: executionTargetSchema,
    ready: z.number().int().nonnegative(),
    unavailable: z.number().int().nonnegative(),
  }).strict()).max(3),
  advisoryNote: z.string().min(1).max(400),
}).strict();
export type ComponentPreparationDiagnosticsSummary = z.infer<typeof componentPreparationDiagnosticsSummarySchema>;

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
    checks: teacherComponentDraftMetadataSchema.shape.checks,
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
    expectedDraft: z.strictObject({ updatedAt: z.iso.datetime(), sourceToolCallId: z.uuid() }).optional(),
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
    action: z.literal('delete'),
    requestId: z.uuid(),
    componentId: z.uuid(),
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
  z.strictObject({
    action: z.literal('listApprovedDependencies'),
  }),
  z.strictObject({
    action: z.literal('listExtractableArtifacts'),
  }),
  z.strictObject({
    action: z.literal('extractFromArtifact'),
    requestId: z.uuid(),
    artifactId: z.uuid().optional(),
    revisionId: z.uuid().optional(),
    payload: teachingArtifactPayloadSchema.optional(),
    title: z.string().trim().min(1).max(100).optional(),
    summary: z.string().max(500).optional(),
    tags: z.array(tagSchema).max(8).optional(),
  }),
  z.strictObject({
    action: z.literal('listTaskUsages'),
    componentId: z.uuid(),
  }),
  z.strictObject({
    action: z.literal('syncTaskDrafts'),
    requestId: z.uuid(),
    componentId: z.uuid(),
    targetVersion: z.number().int().positive(),
    draftIds: z.array(z.uuid()).min(1).max(100),
  }),
  z.strictObject({
    action: z.literal('simulateAgent'),
    bundle: componentImportSchema,
    sampleState: z.unknown(),
    sampleObservations: componentAgentDryRunInputSchema.shape.sampleObservations,
    helpPolicy: teachingHelpPolicySchema,
    predictionSubmitted: z.boolean().optional(),
    invocation: componentAgentDryRunInputSchema.shape.invocation,
  }),
  z.strictObject({
    action: z.literal('readPreparationDiagnostics'),
    componentId: z.uuid(),
    version: z.number().int().positive().optional(),
  }),
]);
export type TeacherComponentLibraryCommand = z.infer<typeof teacherComponentLibraryCommandSchema>;
