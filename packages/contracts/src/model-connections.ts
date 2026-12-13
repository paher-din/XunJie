import { z } from 'zod';
import { spaceIdentitySchema } from './spaces.js';
import { agentDispatchPermitSchema } from './agent-runtime.js';
import { storageOwnerSchema } from './storage.js';
import { modelReasoningEfforts, resolveModelProfile } from './model-reasoning.js';
import { maximumModelTokenCount } from './model-capacity.js';
import { modelPresetIdSchema } from './model-directory.js';
import { modelDiagnosticFactsSchema, modelDiagnosticSchema } from './model-diagnostics.js';
export * from './model-directory.js';
export * from './model-diagnostics.js';
export { modelProviderPresets, getModelPreset, resolvePresetModelRoute } from './model-presets.js';
export type { ModelProviderPreset, ModelPresetVariant, PresetModel, ModelPresetProtocol } from './model-presets.js';
export { modelCapacityDefaults, maximumModelTokenCount, resolveModelCapacity, parseModelTokenCount,
  modelTokenCountError, formatModelTokenCount } from './model-capacity.js';
export { modelReasoningEfforts, resolveModelProfile, modelReasoningParameters, modelReasoningError, modelReasoningConfigurationError } from './model-reasoning.js';
export type { ReasoningEffort, ReasoningRoute } from './model-reasoning.js';

const reasoningLevelsSchema = z.array(z.enum(['none', 'enabled', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])).max(8)
  .refine(levels => new Set(levels).size === levels.length, 'Duplicate reasoning level');

/** Model owner wire. SDK objects, credentials, signatures and encrypted reasoning stay private. */
export const modelProtocolSchema = z.enum(['chat-completions', 'responses', 'messages']);
export const onDeviceModelIdSchema = z.enum(['wepocketmodel-2b', 'wepocketmodel-4b']);
export const onDeviceModelStatusSchema = z.object({
  modelId: onDeviceModelIdSchema, ready: z.boolean(), backend: z.enum(['cuda', 'gguf']),
  contextWindow: z.number().int().positive(), maxInputTokens: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(), loadMs: z.number().nonnegative().nullable(),
});
export const onDeviceModelProbeSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('unsupported'),
    platform: z.enum(['darwin', 'linux', 'win32', 'other']).optional(),
  }).strict(),
  z.object({
    status: z.literal('detected'),
    cpu: z.string().min(1).max(200),
    graphics: z.array(z.string().min(1).max(200)).max(16),
    memoryBytes: z.number().int().positive(),
    freeMemoryBytes: z.number().int().nonnegative(),
    freeDiskBytes: z.number().int().nonnegative(),
    recommendation: z.object({ model: z.string().min(1), backend: z.string().min(1), reason: z.string().min(1),
      downloadBytes: z.number().int().positive(), requiredDiskBytes: z.number().int().positive() }).strict().nullable(),
  }).strict(),
]);
export type OnDeviceModelProbe = z.infer<typeof onDeviceModelProbeSchema>;
const modelFolderPath = z.string().min(1).max(1024);
export const onDeviceLocationSchema = z.object({ path: modelFolderPath, freeBytes: z.number().int().nonnegative().nullable() }).strict();
export const onDeviceFolderRequestSchema = z.object({ path: modelFolderPath.optional() }).strict();
export const onDeviceFoldersSchema = z.object({
  path: modelFolderPath, parent: modelFolderPath.nullable(), drives: z.array(modelFolderPath),
  folders: z.array(z.string()), more: z.boolean(), exists: z.boolean(), freeBytes: z.number().int().nonnegative(),
}).strict();
export const onDeviceInstallStateSchema = z.object({
  phase: z.enum(['idle', 'downloading', 'paused', 'verifying', 'starting', 'ready', 'failed', 'removing', 'retained']),
  downloadedBytes: z.number().int().nonnegative(), totalBytes: z.number().int().nonnegative(),
  error: z.string().optional(), selected: z.boolean().optional(), location: onDeviceLocationSchema.optional(), retainedConnectionId: z.uuid().optional(),
}).strict();
export type OnDeviceInstallState = z.infer<typeof onDeviceInstallStateSchema>;
export const onDeviceInstallCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('location'), path: modelFolderPath }).strict(),
  z.object({ action: z.literal('start'), path: modelFolderPath.optional() }).strict(),
  z.object({ action: z.literal('remove-retained-files'), connectionId: z.uuid() }).strict(),
  z.object({ action: z.enum(['pause', 'resume', 'cancel', 'select', 'retry-removal']) }).strict(),
]);
export type OnDeviceInstallCommand = z.infer<typeof onDeviceInstallCommandSchema>;
export { onDeviceModelPackSchema, onDeviceModelCatalogSchema } from './on-device-model-pack.js';
const modelBaseUrlSchema = z.url().max(2000).regex(/^(?:https:\/\/[^\/?#@]+|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?)(?:\/[^?#]*)?$/);
/** Deterministic input errors only; reachability and provider support require a connection check. */
export function modelBaseUrlError(baseUrl: string, protocol: z.infer<typeof modelProtocolSchema>): string | undefined {
  if (!baseUrl.trim()) return '请填写 Base URL。';
  if (baseUrl.length > 2000) return 'Base URL 不能超过 2000 个字符。';
  if (!z.url().safeParse(baseUrl).success) return '请输入完整地址，例如 https://api.example.com/v1。';
  const authority = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(baseUrl)?.[1];
  if (authority?.includes('@')) return '地址中不能包含账号或密码，请把密钥填入 API Key。';
  if (/[?#]/.test(baseUrl)) return 'Base URL 不能包含 ? 查询参数或 # 片段。';
  if (!baseUrl.startsWith('https://') && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/.test(baseUrl))
    return '请使用 HTTPS 地址；只有本机 localhost、127.0.0.1 或 [::1] 可以使用 HTTP。';
  if (/\s/.test(baseUrl) || !modelBaseUrlSchema.safeParse(baseUrl).success) return '请输入不含空格的完整 Base URL。';
  const path = baseUrl.replace(/^https?:\/\/[^/]+/, '').replace(/\/+$/, '');
  const suffix = { 'chat-completions': '/chat/completions', responses: '/responses', messages: '/v1/messages' }[protocol];
  if (path.endsWith(suffix)) return `请去掉末尾 ${suffix}，系统会自动追加接口路径。`;
  if (protocol === 'messages' && path.endsWith('/v1')) return 'Anthropic 兼容地址不带末尾 /v1，系统会自动追加 /v1/messages。';
}
export const modelConfigurationSchema = z.object({
  connectionId: z.uuid(), name: z.string().trim().min(1).max(120), protocol: modelProtocolSchema,
  baseUrl: modelBaseUrlSchema,
  path: z.enum(['/chat/completions', '/responses', '/v1/messages']),
  modelId: z.string().trim().min(1).max(200), dialect: z.enum(['standard', 'deepseek', 'command-code']),
  parameterMode: z.enum(['plain', 'thinking']), enabled: z.boolean(),
  /** Learning calls use the values saved with the connection, never probe limits. */
  contextWindow: z.number().int().min(1).max(maximumModelTokenCount).optional(),
  maxOutputTokens: z.number().int().min(1).max(maximumModelTokenCount).optional(),
  /** Route-provided compaction headroom; omitted means the kernel records an estimate. */
  compactionHeadroomTokens: z.number().int().min(1).max(maximumModelTokenCount).optional(),
  /** Explicit permission to send images; missing retains the existing measured-route behavior. */
  imageInput: z.boolean().optional(),
  reasoningEffort: z.enum(modelReasoningEfforts).optional(),
  reasoningLevels: reasoningLevelsSchema.optional(),
  reasoningSource: z.enum(['catalogue', 'manual', 'profile', 'unknown']).optional(),
  /** Provider and model choices are independent; enabled is their effective conjunction. */
  providerId: z.uuid().optional(), providerEnabled: z.boolean().optional(), modelEnabled: z.boolean().optional(),
  presetId: modelPresetIdSchema.optional(), variantId: z.string().min(1).max(80).optional(),
}).strict().refine(value => value.path === ({ 'chat-completions': '/chat/completions', responses: '/responses', messages: '/v1/messages' } as const)[value.protocol]);
export const modelCredentialChangeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('keep') }).strict(), z.object({ action: z.literal('clear') }).strict(),
  z.object({ action: z.literal('replace'), value: z.string().trim().min(1).max(8192) }).strict(),
]);
export const saveModelConnectionSchema = modelConfigurationSchema.safeExtend({ requestId: z.uuid(),
  expectedVersion: z.number().int().nonnegative(), credential: modelCredentialChangeSchema })
  .refine(value => !modelBaseUrlError(value.baseUrl, value.protocol), { path: ['baseUrl'], message: 'Invalid base URL for this protocol' });
export const readModelCredentialSchema = z.object({ version: z.number().int().positive() }).strict();
/** Explicit owner editor response; never included in connection lists, selections or attempt projections. */
export const modelCredentialValueSchema = z.object({ connectionId: z.uuid(), version: z.number().int().positive(), value: z.string().max(8192) }).strict();
export const capabilityStateSchema = z.enum(['unknown', 'declared', 'verified', 'unsupported']);
export const modelConnectionSchema = modelConfigurationSchema.safeExtend({ version: z.number().int().positive(), routeId: z.uuid(),
  hasCredential: z.boolean(), adapterState: z.enum(['ready', 'not-integrated']),
  capabilities: z.object({ text: capabilityStateSchema, images: capabilityStateSchema, tools: capabilityStateSchema,
    strictSchema: capabilityStateSchema, nativeReplay: capabilityStateSchema.optional(), jsonMode: capabilityStateSchema.optional(),
    applicationSchema: capabilityStateSchema.optional(), strictTools: capabilityStateSchema.optional(),
    serverStorage: capabilityStateSchema.optional(), serverQuery: capabilityStateSchema.optional(), serverCancel: capabilityStateSchema.optional() }).strict(),
  capabilityEvidence: z.object({ observedAt: z.iso.date(), sdk: z.string(), adapter: z.string(), endpoint: z.url(), modelId: z.string(),
    protocol: modelProtocolSchema, parameterMode: z.enum(['plain', 'thinking']), testedToolChoice: z.enum(['auto', 'named', 'not-tested']),
    toolImageStrategy: z.enum(['paired-text-adjacent-user-image', 'native-function-output-image', 'native-tool-result-image', 'not-applicable']), limitations: z.array(z.string()) }).strict().optional() });
export type ModelConfiguration = z.infer<typeof modelConfigurationSchema>;
export type ModelConnection = z.infer<typeof modelConnectionSchema>;
export const studentProfileModelSchema = z.object({ connectionId: z.uuid(), version: z.number().int().positive() }).strict();

export function canAnalyzeStudentProfiles(model: ModelConnection): model is ModelConnection & { contextWindow: number; maxOutputTokens: number } {
  return model.enabled && model.modelEnabled !== false && model.providerEnabled !== false && model.hasCredential
    && model.adapterState === 'ready' && model.capabilities?.text !== 'unsupported' && model.baseUrl.startsWith('https://')
    && model.contextWindow !== undefined && model.maxOutputTokens !== undefined;
}
/** The bundled model bridge has a reserved loopback route and two supported model IDs. */
export function isOnDeviceModelBaseUrl(baseUrl: string) {
  return /^http:\/\/127\.0\.0\.1:\d+\/v1\/xunjie\/?$/.test(baseUrl);
}
export function isOnDeviceChatConnection(connection: ModelConfiguration) {
  return connection.protocol === 'chat-completions' && connection.dialect === 'standard'
    && connection.parameterMode === 'plain' && connection.reasoningEffort === undefined
    && isOnDeviceModelBaseUrl(connection.baseUrl)
    && connection.path === '/chat/completions' && onDeviceModelIdSchema.safeParse(connection.modelId).success;
}
export function modelAllowsImages(connection: Pick<ModelConnection, 'imageInput' | 'capabilities'>): boolean {
  return connection.imageInput ?? connection.capabilities.images === 'verified';
}
export type SaveModelConnection = z.infer<typeof saveModelConnectionSchema>;

export const modelProviderSchema = z.object({ providerId: z.uuid(), version: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(120), protocol: modelProtocolSchema, baseUrl: modelBaseUrlSchema,
  installedOnDevice: z.literal(true).optional(),
  presetId: modelPresetIdSchema.optional(), variantId: z.string().min(1).max(80).optional(),
  /** Empty providers retain a real, hidden connection solely for owner credential reads. */
  credentialConnection: z.object({ connectionId: z.uuid(), version: z.number().int().positive() }).strict().optional(),
  enabled: z.boolean(), hasCredential: z.boolean(), models: z.array(modelConnectionSchema).max(64) }).strict()
  .refine(value => value.models.length === 0 ? !!value.credentialConnection : !value.credentialConnection,
    'Only empty providers have a credential connection');
export const providerModelInputSchema = z.object({ connectionId: z.uuid(), expectedVersion: z.number().int().nonnegative(),
  modelId: z.string().trim().min(1).max(200), enabled: z.boolean(), reasoningEffort: z.enum(modelReasoningEfforts).optional(),
  protocol: modelProtocolSchema.optional(), baseUrl: modelBaseUrlSchema.optional(),
  reasoningLevels: reasoningLevelsSchema.optional(),
  imageInput: z.boolean().optional(),
  contextWindow: z.number().int().min(1).max(maximumModelTokenCount).optional(), maxOutputTokens: z.number().int().min(1).max(maximumModelTokenCount).optional() }).strict()
  .refine(value => (value.protocol === undefined) === (value.baseUrl === undefined), 'Model route requires both protocol and baseUrl')
  .refine(value => !value.baseUrl || !modelBaseUrlError(value.baseUrl, value.protocol!), { path: ['baseUrl'], message: 'Invalid model base URL' });
export const saveModelProviderSchema = z.object({ requestId: z.uuid(), providerId: z.uuid(), expectedVersion: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(120), protocol: modelProtocolSchema, baseUrl: modelBaseUrlSchema, enabled: z.boolean(),
  presetId: modelPresetIdSchema.optional(), variantId: z.string().min(1).max(80).optional(),
  credential: modelCredentialChangeSchema, models: z.array(providerModelInputSchema).max(64),
  /** Membership removal is explicit and versioned; omitting a member never deletes it. */
  removedModels: z.array(z.object({ connectionId: z.uuid(), expectedVersion: z.number().int().positive() }).strict()).max(64).optional() }).strict()
  .refine(value => !modelBaseUrlError(value.baseUrl, value.protocol), { path: ['baseUrl'], message: 'Invalid base URL for this protocol' })
  .refine(value => new Set(value.models.map(model => model.connectionId)).size === value.models.length &&
    new Set(value.models.map(model => model.modelId)).size === value.models.length, { path: ['models'], message: 'Duplicate model' })
  .refine(value => new Set(value.removedModels?.map(model => model.connectionId)).size === (value.removedModels?.length ?? 0)
    && !value.removedModels?.some(removed => value.models.some(model => model.connectionId === removed.connectionId)),
    { path: ['removedModels'], message: 'Duplicate or conflicting model removal' });
export type ModelProvider = z.infer<typeof modelProviderSchema>;
export type SaveModelProvider = z.infer<typeof saveModelProviderSchema>;
export const deleteModelProviderSchema = z.object({ requestId: z.uuid(), expectedVersion: z.number().int().nonnegative() }).strict();
export const deleteModelProviderResultSchema = z.object({ providerId: z.uuid() }).strict();
export type DeleteModelProvider = z.infer<typeof deleteModelProviderSchema>;
export type DeleteModelProviderResult = z.infer<typeof deleteModelProviderResultSchema>;
export const modelProfilesInputSchema = z.object({ baseUrl: modelBaseUrlSchema, protocol: modelProtocolSchema,
  modelIds: z.array(z.string().trim().min(1).max(200)).min(1).max(64), refresh: z.boolean().optional() }).strict();
export const modelProfileSchema = z.object({ modelId: z.string(), dialect: z.enum(['standard', 'deepseek', 'command-code']),
  efforts: z.array(z.enum(modelReasoningEfforts)), source: z.enum(['catalogue', 'manual', 'profile', 'unknown']),
  defaultEffort: z.enum(modelReasoningEfforts).optional(), reasoningKind: z.enum(['effort', 'toggle', 'none']).optional(),
  contextWindow: z.number().int().positive().optional(), maxOutputTokens: z.number().int().positive().optional() }).strict();
export const modelProfilesSchema = z.object({ profiles: z.array(modelProfileSchema), updatedAt: z.iso.datetime().optional(), stale: z.boolean() }).strict();
export type ModelProfile = z.infer<typeof modelProfileSchema>;

export const modelReasoningEffortSchema = z.enum(modelReasoningEfforts);
export type ModelReasoningEffort = z.infer<typeof modelReasoningEffortSchema>;
export function supportsModelReasoningEffort(connection: ModelConfiguration) {
  return resolveModelProfile(connection).efforts.some(effort => effort !== 'auto');
}

export const modelCheckPolicySchema = z.object({ checksAllowed: z.boolean(), maxChecksPerHour: z.number().int().min(1).max(60),
  maxOutputTokens: z.number().int().min(1).max(maximumModelTokenCount), timeoutMs: z.number().int().min(250).max(120000) }).strict();
export const schoolModelInputSchema = saveModelConnectionSchema.safeExtend({ policy: modelCheckPolicySchema });
export const schoolModelSchema = z.object({ kind: z.literal('school'), connection: modelConnectionSchema,
  policy: modelCheckPolicySchema, reasoningEffort: modelReasoningEffortSchema.optional() }).strict();
export const personalModelChoiceSchema = z.object({ kind: z.literal('personal'), connection: modelConnectionSchema,
  policy: modelCheckPolicySchema, origin: z.enum(['self', 'device', 'grant']), grantId: z.uuid().optional(),
  reasoningEffort: modelReasoningEffortSchema.optional() }).strict();
export const modelChoiceSchema = z.union([schoolModelSchema, personalModelChoiceSchema]);
export const modelSelectionSchema = z.object({ version: z.number().int().nonnegative(), selected: modelChoiceSchema.nullable(),
  options: z.array(modelChoiceSchema), unavailableReason: z.string().optional(), restoredInstallation: z.literal(true).optional() }).strict();
export const modelSelectionSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('school'), connectionId: z.uuid(), reasoningEffort: modelReasoningEffortSchema.optional() }).strict(),
  z.object({ kind: z.literal('personal'), connectionId: z.uuid(), reasoningEffort: modelReasoningEffortSchema.optional(), owner: z.enum(['self', 'device']).optional(), grantId: z.uuid().optional() }).strict()
    .refine(value => !!value.owner || !!value.grantId, 'Personal source requires an owner'),
]);
export const selectModelSchema = z.object({ requestId: z.uuid(), expectedVersion: z.number().int().nonnegative(), source: modelSelectionSourceSchema }).strict();
export type ModelSelection = z.infer<typeof modelSelectionSchema>;
export type ModelSelectionSource = z.infer<typeof modelSelectionSourceSchema>;
export const modelGrantInputSchema = z.object({ requestId: z.uuid(), grantId: z.uuid(), connectionId: z.uuid(), owner: z.enum(['self', 'device']) }).strict();
export const modelGrantSchema = z.object({ grantId: z.uuid(), connectionId: z.uuid(), owner: spaceIdentitySchema,
  recipient: spaceIdentitySchema, version: z.number().int().positive(), active: z.boolean() }).strict();
export const revokeModelGrantSchema = z.object({ requestId: z.uuid(), expectedVersion: z.number().int().positive() }).strict();
export type ModelCheckPolicy = z.infer<typeof modelCheckPolicySchema>;

export const modelCheckItemSchema = z.object({ runId: z.uuid(), item: z.enum(['text', 'images']) }).strict();
export const modelCheckInputSchema = z.object({ attemptId: z.uuid(), purpose: z.literal('connection-check'),
  test: modelCheckItemSchema.optional(),
  source: z.union([
    z.object({ school: z.object({ connectionId: z.uuid(), version: z.number().int().positive() }).strict() }).strict(),
    z.object({ selected: z.literal(true), selectionVersion: z.number().int().nonnegative(), pinId: z.uuid().optional() }).strict(),
    z.object({ connectionId: z.uuid(), version: z.number().int().positive() }).strict(),
    z.object({ draft: modelConfigurationSchema, credential: modelCredentialChangeSchema,
      savedCredential: z.object({ connectionId: z.uuid(), version: z.number().int().positive() }).strict().optional() }).strict(),
  ]), limits: z.object({ maxOutputTokens: z.number().int().min(1).max(maximumModelTokenCount), timeoutMs: z.number().int().min(250).max(120000) }).strict(),
}).strict();
export const modelUsageSchema = z.object({ state: z.enum(['final', 'partial', 'unknown']),
  inputTokens: z.number().nonnegative().optional(), outputTokens: z.number().nonnegative().optional(),
  totalTokens: z.number().nonnegative().optional(), cachedTokens: z.number().nonnegative().optional(),
  reasoningTokens: z.number().nonnegative().optional() }).strict();
/**
 * Calibratable DeepSeek Harness-style pressure policy shared by the kernel and the model owner.
 * The trigger is `min(C * 0.80, pressureBudget)` and the retained tail is 10% of `C - R`.
 * Both are token budgets, never a message count, Step count or character count. Compaction
 * reserves a separate headroom so the summary request can itself fit on the same route.
 */
export const modelContextPressurePolicy = Object.freeze({
  version: 2 as const, compactAt: 0.8, recentContextRate: 0.1,
  defaultSafetyRate: 0.05, imageSafetyRate: 0.1,
  minimumCompactionHeadroomTokens: 4_096, compactionRetries: 1,
});
export interface ModelCompactionBudget {
  compactionHeadroomTokens: number;
  /** `route` means supplied by the model connection; `estimated` is derived from current capacity settings. */
  compactionHeadroomSource: 'route' | 'estimated';
  pressureBudgetTokens: number;
  thresholdTokens: number;
  retainTokens: number;
}
/**
 * `C` is the effective context window, `R` the completion output reserve and `Hc` the
 * compaction headroom. A route may provide Hc; otherwise the current safety margin is used
 * with a conservative summary-request floor and marked as an estimate.
 */
export function modelCompactionBudget(contextWindow: number, outputReserveTokens: number,
  safetyMarginTokens: number | null, compactionHeadroomTokens?: number): ModelCompactionBudget {
  const estimatedHeadroom = Math.max(modelContextPressurePolicy.minimumCompactionHeadroomTokens,
    safetyMarginTokens ?? Math.ceil(contextWindow * modelContextPressurePolicy.defaultSafetyRate), 2_048);
  const headroom = compactionHeadroomTokens ?? estimatedHeadroom;
  const pressureBudgetTokens = contextWindow - outputReserveTokens - headroom;
  const thresholdTokens = Math.min(Math.floor(contextWindow * modelContextPressurePolicy.compactAt), pressureBudgetTokens);
  const retainTokens = Math.max(0, Math.floor((contextWindow - outputReserveTokens) * modelContextPressurePolicy.recentContextRate));
  return { compactionHeadroomTokens: headroom, compactionHeadroomSource: compactionHeadroomTokens === undefined ? 'estimated' : 'route',
    pressureBudgetTokens, thresholdTokens, retainTokens };
}
export function modelContextPressure(inputTokens: number, outputReserveTokens: number,
  contextWindow: number | null, safetyRate: number = modelContextPressurePolicy.defaultSafetyRate,
  compactionHeadroomTokens?: number) {
  if (contextWindow === null) return { pressure: null, state: 'unknown' as const,
    safetyMarginTokens: null, compaction: null };
  const safetyMarginTokens = Math.ceil(contextWindow * safetyRate);
  const compaction = modelCompactionBudget(contextWindow, outputReserveTokens, safetyMarginTokens, compactionHeadroomTokens);
  if (compaction.pressureBudgetTokens <= 0) return { pressure: null, state: 'blocked' as const,
    safetyMarginTokens, compaction };
  // `pressure` stays a diagnostic ratio against the pressure budget. The actual trigger and
  // retained-tail budget are the explicit token fields in `compaction`.
  const pressure = inputTokens / compaction.pressureBudgetTokens;
  return { pressure, safetyMarginTokens, compaction,
    state: inputTokens >= compaction.thresholdTokens ? 'compact' as const : 'ok' as const };
}
export const modelUpstreamSchema = modelDiagnosticFactsSchema;
export const modelImageRefSchema = z.object({ imageId: z.uuid(), version: z.literal(1) }).strict();
/** An explicit user attachment fixes both the image identity and its content. */
export const modelMessageImageSchema = modelImageRefSchema.extend({
  sha256: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().trim().min(1).max(240),
}).strict();
export const modelMessageImagesSchema = z.array(modelMessageImageSchema);
export type ModelMessageImage = z.infer<typeof modelMessageImageSchema>;
export const modelImageAttachmentScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), sessionId: z.uuid() }).strict(),
  z.object({ kind: z.literal('workspace'), activityId: z.uuid() }).strict(),
]);
export type ModelImageAttachmentScope = z.infer<typeof modelImageAttachmentScopeSchema>;
export const modelImageInputSchema = z.object({ requestId: z.uuid(), imageId: z.uuid(), mediaType: z.literal('image/png'),
  dataBase64: z.string().min(1).max(350000), attachmentScope: modelImageAttachmentScopeSchema.optional(),
  source: modelImageRefSchema.safeExtend({ transformation: z.string().min(1).max(200) }).optional() }).strict();
export const modelToolSchema = z.object({ name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), description: z.string().max(1000),
  inputSchema: z.record(z.string(), z.unknown()), strict: z.boolean().optional(),
  /** Application-only static preview projection; never sent to the model provider. */
  progress: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('json-string'), property: z.literal('html') }),
    z.strictObject({ kind: z.literal('argument-length') }),
  ]).optional() }).strict();
const progressIdentity = { callId: z.string().min(1).max(200), name: modelToolSchema.shape.name };
export const modelToolProgressSchema = z.discriminatedUnion('property', [
  z.strictObject({ ...progressIdentity, property: z.literal('html'), text: z.string().max(200_000) }),
  z.strictObject({ ...progressIdentity, property: z.literal('argument-length'), characters: z.number().int().positive().max(2_000_000) }),
]);
export const modelProgressSchema = z.object({ text: z.string().max(1_000_000), revision: z.number().int().positive(),
  thinking: z.string().optional(),
  tools: z.array(modelToolProgressSchema).max(8).optional() }).strict();
export type ModelToolProgress = z.infer<typeof modelToolProgressSchema>;
export type ModelProgress = z.infer<typeof modelProgressSchema>;
export const modelToolIntentSchema = z.object({ callId: z.string().min(1).max(200), name: z.string().min(1).max(64),
  arguments: z.record(z.string(), z.unknown()) }).strict();
export const modelToolResultSchema = z.object({ callId: z.string().min(1).max(200), outcome: z.enum(['success', 'error', 'not-executed']),
  text: z.string().max(8192), images: z.array(modelImageRefSchema).max(2) }).strict();
export const settleModelToolsSchema = z.object({ requestId: z.uuid(), expectedSequence: z.number().int().nonnegative(),
  results: z.array(modelToolResultSchema).min(1).max(8) }).strict();
export const modelObservationSchema = z.object({ observationId: z.uuid(), version: z.number().int().positive(),
  source: z.literal('caller'), text: z.string().max(8192) }).strict();
/** A kernel-selected representation change that must be applied to an existing native segment. */
export const modelHistoryProjectionSchema = z.object({
  projectionId: z.string().regex(/^[a-f0-9]{64}$/),
  baseProjectionId: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  replacements: z.array(z.object({
    entryId: z.string().min(1).max(200),
    /** The original native exchange, when one exists. */
    attemptId: z.uuid().optional(),
    callId: z.string().min(1).max(200).optional(),
    text: z.string().max(8192),
  }).strict()).max(64),
}).strict().superRefine((value, ctx) => {
  const calls = new Set<string>();
  for (const replacement of value.replacements) {
    if (!replacement.callId) continue;
    const key = replacement.attemptId ? replacement.attemptId + ':' + replacement.callId : replacement.callId;
    if (calls.has(key)) ctx.addIssue({ code: 'custom', path: ['replacements'],
      message: 'Duplicate native call replacement' });
    calls.add(key);
  }
});
export const modelChatOptionsSchema = z.object({
  toolChoice: z.union([z.enum(['auto', 'none']), z.object({ name: modelToolSchema.shape.name }).strict()]).optional(),
  responseFormat: z.union([z.object({ kind: z.literal('json-object') }).strict(), z.object({ kind: z.literal('json-schema'),
    name: modelToolSchema.shape.name, schema: z.record(z.string(), z.unknown()), strict: z.boolean() }).strict()]).optional(),
  applicationSchema: z.record(z.string(), z.unknown()).optional(),
  requiredCapabilities: z.array(z.enum(['text', 'images', 'tools', 'nativeReplay', 'jsonMode', 'applicationSchema', 'nativeStrict', 'strictTools'])).max(8).optional(),
  capabilityProbe: z.boolean().optional(),
}).strict();
/** Read-only request: credentials/drafts are deliberately excluded. */
export const modelCapabilityInputSchema = z.object({
  source: z.union([
    z.object({ school: z.object({ connectionId: z.uuid(), version: z.number().int().positive() }).strict() }).strict(),
    z.object({ selected: z.literal(true), selectionVersion: z.number().int().nonnegative(), pinId: z.uuid().optional() }).strict(),
    z.object({ connectionId: z.uuid(), version: z.number().int().positive() }).strict(),
  ]),
  prefix: z.object({ system: z.string().max(8192), tools: z.array(modelToolSchema).max(8), options: modelChatOptionsSchema.optional() }).strict(),
}).strict();
export const modelCapabilityRequirementSchema = z.enum([
  'text', 'images', 'tools', 'nativeReplay', 'jsonMode', 'applicationSchema', 'nativeStrict', 'strictTools', 'forcedTool',
]);
export const modelCapabilityItemSchema = z.object({
  capability: modelCapabilityRequirementSchema, status: z.enum(['available', 'unknown', 'unsupported']),
  evidence: z.object({ state: capabilityStateSchema,
    source: z.enum(['measured-route', 'unmeasured-route', 'application-validator', 'adapter-constraint', 'user-configuration']) }).strict(),
}).strict();
/** Only fixed route identity and reviewed capability facts, never endpoint, scopes or credential references. */
export const modelCapabilityDecisionSchema = z.object({
  connectionId: z.uuid(), routeId: z.uuid(), configurationVersion: z.number().int().positive(),
  protocol: modelProtocolSchema, parameterMode: z.enum(['plain', 'thinking']),
  required: z.array(modelCapabilityRequirementSchema), items: z.array(modelCapabilityItemSchema),
  available: z.boolean(), missing: z.array(modelCapabilityItemSchema), limitations: z.array(z.string()),
  evidence: z.object({ observedAt: z.iso.date(), sdk: z.string(), adapter: z.string(),
    testedToolChoice: z.enum(['auto', 'named', 'not-tested']) }).strict().optional(),
  assembly: z.object({
    toolImages: z.enum(['paired-text-adjacent-user-image', 'native-function-output-image', 'native-tool-result-image']),
    replay: z.literal('full-native-history'),
    output: z.enum(['text', 'native-json-object', 'native-json-schema']), applicationValidation: z.boolean(),
  }).strict(),
}).strict();
export const modelCapabilityFailureSchema = z.object({ error: z.literal('capability-unavailable'), decision: modelCapabilityDecisionSchema }).strict();
export type ModelCapabilityInput = z.infer<typeof modelCapabilityInputSchema>;
export type ModelCapabilityDecision = z.infer<typeof modelCapabilityDecisionSchema>;
export type ModelCapabilityRequirement = z.infer<typeof modelCapabilityRequirementSchema>;
export const modelSessionAuthoritySchema = z.object({ formatVersion: z.literal(1), permit: agentDispatchPermitSchema }).strict();
export type ModelSessionAuthority = z.infer<typeof modelSessionAuthoritySchema>;
export const modelSegmentPurposeSchema = z.enum(['chat-probe', 'learning']);
export const modelSegmentInputSchema = z.object({ requestId: z.uuid(), segmentId: z.uuid(), source: modelCheckInputSchema.shape.source,
  purpose: modelSegmentPurposeSchema.optional(), sessionId: z.uuid().optional(),
  prefix: z.object({ system: z.string().max(400_000), tools: z.array(modelToolSchema).max(64), options: modelChatOptionsSchema.optional() }).strict(),
  portable: z.array(z.object({ text: z.string().max(400_000), role: z.enum(['user', 'assistant']).optional(),
    resultRef: z.uuid().optional(), entryId: z.string().min(1).max(300).optional() }).strict()).max(512),
  projectionId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  previousSegmentId: z.uuid().optional() }).strict();
export const modelSegmentCloseSchema = z.object({ requestId: z.uuid(), expectedSequence: z.number().int().nonnegative() }).strict();
export const modelPortableResultSchema = z.object({ owner: storageOwnerSchema, attemptId: z.uuid(), resultRef: z.uuid(), routeId: z.uuid(),
  configurationVersion: z.number().int().positive(), text: z.string(), visibleTextSha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const modelSegmentBoundarySchema = z.object({ owner: storageOwnerSchema, segmentId: z.uuid(), sequence: z.number().int().nonnegative(),
  routeId: z.uuid(), resultRef: z.uuid().nullable() }).strict();
export const modelSegmentProvenanceSchema = z.object({ boundary: modelSegmentBoundarySchema.extend({ destination: z.enum(['local', 'school']) }).optional(),
  results: z.array(modelPortableResultSchema.omit({ text: true }).extend({ destination: z.enum(['local', 'school']) })).max(8) }).strict();
export const modelChatInputSchema = z.object({ attemptId: z.uuid(), purpose: z.literal('chat-probe'), segmentId: z.uuid(),
  expectedSequence: z.number().int().min(0).max(32), input: z.object({ text: z.string().max(8192), images: z.array(modelImageRefSchema).max(2),
    toolResults: z.array(modelToolResultSchema).max(8), observations: z.array(modelObservationSchema).max(8).default([]) }).strict(),
  limits: z.object({ maxOutputTokens: z.number().int().min(1).max(2048), timeoutMs: z.number().int().min(250).max(30000) }).strict() }).strict();
/** Learning calls are not probes: no probe count, sequence, output or time caps apply. */
export const modelLearningInputSchema = z.object({ attemptId: z.uuid(), purpose: z.literal('learning'), segmentId: z.uuid(),
  authority: modelSessionAuthoritySchema.optional(),
  expectedSequence: z.number().int().nonnegative(), input: z.object({ text: z.string().max(1_000_000), images: z.array(modelImageRefSchema).default([]),
    toolResults: z.array(modelToolResultSchema).max(64).default([]), observations: z.array(modelObservationSchema).max(512).default([]),
    historyProjection: modelHistoryProjectionSchema.optional() }).strict(),
  limits: z.object({ maxOutputTokens: z.number().int().min(1).max(1_000_000),
    timeoutMs: z.number().int().min(250).max(2_147_483_647).optional() }).strict() }).strict();
export const modelAttemptInputSchema = z.union([modelCheckInputSchema, modelChatInputSchema, modelLearningInputSchema]);
export const modelAttemptSchema = z.object({ attemptId: z.uuid(), purpose: z.enum(['connection-check', 'chat-probe', 'learning']),
  test: modelCheckItemSchema.optional(), toolArgumentFeedback: z.string().max(1200).optional(), diagnostic: modelDiagnosticSchema.optional(), authority: modelSessionAuthoritySchema.optional(),
  source: z.object({ kind: z.enum(['school', 'personal']), ownerScope: z.string().min(1).max(500),
    feeSource: z.string().min(1).max(500), grantId: z.uuid().optional(), grantVersion: z.number().int().positive().optional() }).strict().optional(),
  connection: modelConnectionSchema, limits: modelLearningInputSchema.shape.limits.extend({ maxOutputTokens: z.number().int().min(1).max(maximumModelTokenCount) }),
  segment: z.object({ segmentId: z.uuid(), sequence: z.number().int().nonnegative(), sessionId: z.uuid().optional() }).strict().optional(),
  toolIntents: z.array(modelToolIntentSchema).max(8).optional(),
  state: z.enum(['accepted', 'dispatched', 'completed', 'incomplete', 'failed', 'cancelled', 'unknown']),
  dispatched: z.boolean(), cancelRequested: z.boolean(), physicalRequestEnded: z.boolean(),
  upstreamStopped: z.literal('unknown'), text: z.string(), usage: modelUsageSchema,
  upstream: modelUpstreamSchema.optional(),
  reason: z.string().max(100), requestRef: z.uuid(), resultRef: z.uuid().nullable(), createdAt: z.string(),
}).strict();
export type ModelCheckInput = z.infer<typeof modelCheckInputSchema>;
export type ModelAttempt = z.infer<typeof modelAttemptSchema>;
/** Shared by admission settlement and bounded retries. With SDK retries disabled,
 * these codes establish that a connection never opened. Generic timeouts and
 * connection resets can occur after the upstream received the request. */
export function connectionNeverOpened(body: ModelAttempt) {
  return body.physicalRequestEnded && !body.text && !body.toolIntents?.length
    && body.usage.state === 'unknown' && body.upstream?.httpStatus === undefined
    && (['ECONNREFUSED', 'ENOTFOUND', 'EAI_NONAME', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']
      .includes(body.upstream?.networkCode ?? '') ||
      (body.dispatched === false && body.upstream?.networkCode === 'ECONNRESET'));
}
export type ModelUsage = z.infer<typeof modelUsageSchema>;
export type ModelUpstream = z.infer<typeof modelUpstreamSchema>;
export type ModelChatInput = z.infer<typeof modelChatInputSchema>;
export type ModelLearningInput = z.infer<typeof modelLearningInputSchema>;
export type ModelSegmentPurpose = z.infer<typeof modelSegmentPurposeSchema>;
export type ModelAttemptInput = z.infer<typeof modelAttemptInputSchema>;
export type ModelTool = z.infer<typeof modelToolSchema>;
export type ModelToolIntent = z.infer<typeof modelToolIntentSchema>;
export type ModelToolResult = z.infer<typeof modelToolResultSchema>;
export type ModelImageRef = z.infer<typeof modelImageRefSchema>;
