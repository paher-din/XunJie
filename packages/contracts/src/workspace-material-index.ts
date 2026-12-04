import { z } from 'zod';
import { materialSourceRefSchema } from './personal-materials.js';

export const workspaceIndexQuerySchema = z.strictObject({ query: z.string().trim().min(1).max(500) });
export const indexPassageSchema = z.strictObject({
  text: z.string().min(1).max(640),
  method: z.enum(['text', 'pdf-ocr', 'docx-paragraph', 'pptx-slide']),
  locator: z.strictObject({
    page: z.number().int().positive().optional(), slide: z.number().int().positive().optional(),
    paragraph: z.number().int().positive().optional(), endParagraph: z.number().int().positive().optional(),
    line: z.number().int().positive().optional(), endLine: z.number().int().positive().optional(),
    start: z.number().int().nonnegative(), end: z.number().int().positive(),
  }),
});
export const workspaceIndexHitSchema = indexPassageSchema.extend({
  source: materialSourceRefSchema, score: z.number().min(-1).max(1),
});
export type IndexPassage = z.infer<typeof indexPassageSchema>;
export type WorkspaceIndexHit = z.infer<typeof workspaceIndexHitSchema>;
export interface WorkspaceIndexResult {
  status: 'ready' | 'indexing' | 'partial' | 'model-unavailable';
  sources: number;
  indexed: number;
  failed: number;
  unsupported: number;
  hits: WorkspaceIndexHit[];
}
