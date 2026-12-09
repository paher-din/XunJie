import { z } from 'zod';
import { teachingSkillPathSchema } from './agent-skills.js';

export const pluginIdSchema = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).max(64)
  .refine(id => !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(id), 'Reserved filesystem name');
export const pluginVersionSchema = z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/).max(40);
export const pluginReferenceSchema = z.strictObject({ pluginId: pluginIdSchema, version: pluginVersionSchema });
export const pluginReferencesSchema = z.array(pluginReferenceSchema).max(8)
  .refine(items => new Set(items.map(item => item.pluginId)).size === items.length);
export const pluginScenarioSchema = z.enum(['student-assistant', 'workspace-assistant', 'teacher-assistant', 'teacher-home-assistant']);
const toolKey = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
export const pluginHookSchema = z.strictObject({
  event: z.enum(['PreToolUse', 'PostToolUse']),
  tool: toolKey,
  handlerId: z.literal('record-tool-outcome'),
});
function unique<T extends z.ZodType<string>>(schema: T, limit: number) {
  return z.array(schema).max(limit).refine(items => new Set(items).size === items.length);
}
export const pluginManifestSchema = z.strictObject({
  schemaVersion: z.literal(1), id: pluginIdSchema, version: pluginVersionSchema,
  name: z.string().trim().min(1).max(80), description: z.string().trim().min(1).max(500),
  scenarios: unique(pluginScenarioSchema, pluginScenarioSchema.options.length).refine(items => items.length > 0),
  skills: unique(pluginIdSchema, 16).default([]), tools: unique(toolKey, 32).default([]),
  hooks: z.array(pluginHookSchema).max(32).default([])
    .refine(items => new Set(items.map(item => `${item.event}:${item.tool}:${item.handlerId}`)).size === items.length),
}).refine(value => value.skills.length + value.tools.length + value.hooks.length > 0);
export const pluginPackageLimit = 512 * 1024;
export const pluginPackageSchema = z.strictObject({
  files: z.array(z.strictObject({ path: teachingSkillPathSchema, text: z.string().max(pluginPackageLimit) })).min(1).max(96),
}).refine(value => value.files.reduce((total, file) => total + file.text.length, 0) <= pluginPackageLimit);
export const pluginCatalogEntrySchema = z.strictObject({
  manifest: pluginManifestSchema, digest: z.string().regex(/^[0-9a-f]{64}$/), enabled: z.boolean(),
});
export const pluginCatalogSchema = z.array(pluginCatalogEntrySchema);
export type PluginReference = z.infer<typeof pluginReferenceSchema>;
export type PluginManifest = z.infer<typeof pluginManifestSchema>;
export type PluginPackage = z.infer<typeof pluginPackageSchema>;
export type PluginCatalogEntry = z.infer<typeof pluginCatalogEntrySchema>;
