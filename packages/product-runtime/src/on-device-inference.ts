import { StorageError } from '@xunjie/storage';
import { onDeviceModelIdSchema, onDeviceModelStatusSchema } from '@xunjie/contracts/model-connections';
import { z } from 'zod';

const label = z.string().trim().min(1).max(2048);
const tokenCount = z.number().int().positive();
const timing = { modelId: onDeviceModelIdSchema, modelMs: z.number().nonnegative(), inputTokens: tokenCount };
const decisionSchema = z.object({ ...timing, scores: z.object({ local: z.number().min(0).max(1), cloud: z.number().min(0).max(1) }).strict() })
  .refine(result => Math.abs(result.scores.local + result.scores.cloud - 1) < 1e-5);
const embeddingSchema = z.object({ ...timing, vector: z.array(z.number()).length(1024) });
const decisionInput = z.object({ state: z.string().trim().min(1).max(8192), instructions: label,
  criteria: z.object({ local: label, cloud: label }).strict() }).strict();
const embeddingInput = z.object({ text: z.string().min(1).max(16384).refine(text => !!text.trim()) }).strict();

export type OnDeviceInference = NonNullable<ReturnType<typeof createOnDeviceInference>>;

/** The trusted local process selects one sidecar. Requests cannot supply an endpoint or credential. */
export function createOnDeviceInference(env = process.env) {
  const port = env.XJ_ON_DEVICE_MODEL_PORT;
  const token = env.XJ_ON_DEVICE_MODEL_TOKEN;
  if (!port && !token) return undefined;
  if (!port || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 || !token || !/^[A-Za-z0-9_-]{24,128}$/.test(token))
    throw new Error('Invalid local model service configuration');
  const baseUrl = `http://127.0.0.1:${port}/v1/xunjie`;

  async function call<S extends z.ZodType>(operation: 'status' | 'decide' | 'embed', schema: S, input?: object, signal?: AbortSignal): Promise<z.infer<S>> {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/${operation}`, {
        method: input ? 'POST' : 'GET', redirect: 'error',
        headers: { authorization: `Bearer ${token}`, ...(input ? { 'content-type': 'application/json' } : {}) },
        ...(input ? { body: JSON.stringify(input) } : {}),
        signal: AbortSignal.any([AbortSignal.timeout(input ? 180_000 : 3_000), ...(signal ? [signal] : [])]),
      });
    } catch { throw new StorageError('unavailable'); }
    const length = Number(response.headers.get('content-length'));
    if (!response.ok || !Number.isSafeInteger(length) || length <= 0 || length > 65536) {
      await response.body?.cancel().catch(() => {});
      throw new StorageError(response.status === 400 || response.status === 413 ? 'invalid' : 'unavailable');
    }
    try { return schema.parse(await response.json()); }
    catch { throw new StorageError('unavailable'); }
  }

  return {
    baseUrl,
    status: () => call('status', onDeviceModelStatusSchema),
    decide: (input: unknown, signal?: AbortSignal) => call('decide', decisionSchema, decisionInput.parse(input), signal),
    embed: (input: unknown, signal?: AbortSignal) => call('embed', embeddingSchema, embeddingInput.parse(input), signal),
  };
}
