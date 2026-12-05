import { z } from 'zod';

const modelFile = { sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().positive() };
const modelDownloadUrl = z.url({ protocol: /^https$/ });
const modelPart = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('runtime'), ...modelFile, url: modelDownloadUrl.optional() }).strict(),
  z.object({ kind: z.literal('pytorch'), ...modelFile, url: modelDownloadUrl }).strict(),
  z.object({ kind: z.literal('weight'), ...modelFile, url: modelDownloadUrl,
    name: z.string().regex(/^[A-Za-z0-9_-]+\.(?:gguf|safetensors)$/) }).strict(),
]);
export const onDeviceModelPackSchema = z.object({
  backend: z.enum(['cuda', 'gguf']), ...modelFile, unpackedBytes: z.number().int().positive(),
  url: modelDownloadUrl.optional(), parts: z.array(modelPart).min(2).max(64).optional(),
}).strict().refine(({ parts, bytes, url, backend }) => !parts || (
  !url && parts[0]?.kind === 'runtime' && parts.filter(p => p.kind === 'runtime').length === 1
  && parts.filter(p => p.kind === 'pytorch').length === (backend === 'cuda' ? 1 : 0)
  && parts.some(p => p.kind === 'weight') && parts.reduce((sum, p) => sum + p.bytes, 0) === bytes
  && new Set(parts.map(p => p.kind === 'weight' ? p.name.toLowerCase() : p.kind)).size === parts.length
  && new Set(parts.map(p => p.sha256)).size === parts.length
), 'Invalid model package parts');
export const onDeviceModelCatalogSchema = z.object({ version: z.literal(1), profiles: z.array(onDeviceModelPackSchema).min(1).max(2)
  .refine(items => new Set(items.map(item => item.backend)).size === items.length) }).strict();
