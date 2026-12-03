import { StorageError } from '@xunjie/storage';
import type { createModelGateway } from '@xunjie/model-gateway';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { isWePocketDeviceConnection } from '@xunjie/contracts/model-connections';
import { z } from 'zod';

type Connections = Pick<Awaited<ReturnType<typeof createModelGateway>>, 'list' | 'readCredential'>;
const statusSchema = z.object({ ready: z.boolean(), modelId: z.string(), backend: z.enum(['gguf', 'cuda']) });
const vectorSchema = z.object({ modelId: z.string(), vector: z.array(z.number()).length(1024) });

/** Resolve the device owner's configured embedding service independently of the student's chat model. */
export async function workspaceEmbedding(connections: Connections, deviceOwner: SpaceIdentity) {
  const configured = (await connections.list(deviceOwner)).filter(c => c.enabled && isWePocketDeviceConnection(c));
  for (const c of configured) {
    const token = (await connections.readCredential(deviceOwner, c.connectionId, c.version)).value;
    const base = c.baseUrl.replace(/\/$/, '');
    async function call<T>(action: string, schema: z.ZodType<T>, text?: string, signal?: AbortSignal): Promise<T> {
      const timeout = AbortSignal.timeout(text === undefined ? 3000 : 180000);
      const response = await fetch(base + '/' + action, {
        method: text === undefined ? 'GET' : 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { authorization: 'Bearer ' + token, ...(text === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(text === undefined ? {} : { body: JSON.stringify({ text }) }),
      });
      const length = Number(response.headers.get('content-length'));
      if (!response.ok || !Number.isSafeInteger(length) || length <= 0 || length > 65536) {
        await response.body?.cancel(); throw new StorageError('unavailable');
      }
      return schema.parse(await response.json());
    }
    const status = await call('status', statusSchema).catch(() => null);
    if (status?.ready && status.modelId === c.modelId) return {
      key: ['v1', status.modelId, status.backend].join('/'), async embed(text: string, signal?: AbortSignal) {
        const answer = await call('embed', vectorSchema, text, signal);
        if (answer.modelId !== c.modelId) throw new StorageError('identity-conflict');
        return answer.vector;
      },
    };
  }
  if (configured.length) throw new StorageError('unavailable');
}
