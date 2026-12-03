import { z } from 'zod';

export const ocrPhase = z.enum(['idle', 'downloading', 'verifying', 'ready', 'waiting-network', 'awaiting-release', 'error']);
export const ocrInstallStatusSchema = z.object({
  phase: ocrPhase,
  targetVersion: z.string(),
  activeVersion: z.string().nullable(),
  receivedBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().positive(),
  reason: z.enum(['invalid-package', 'disk-space', 'self-test', 'storage', 'source']).optional(),
});
export type OcrInstallStatus = z.infer<typeof ocrInstallStatusSchema>;
