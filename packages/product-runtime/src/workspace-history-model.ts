import { z } from 'zod';
import type { createModelGateway } from '@xunjie/model-gateway';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { StorageError } from '@xunjie/storage';

type Gateway = Pick<Awaited<ReturnType<typeof createModelGateway>>, 'list' | 'readCredential'>;
const responseSchema = z.object({ modelId: z.string(), vector: z.array(z.number().finite()).length(1024) });

/** Both the installer and manual model settings register this authenticated WePocketModel loopback route. */
export async function workspaceHistoryModel(models: Gateway, personal: SpaceIdentity) {
  const connections = await models.list(personal);
  const model = connections.find(connection => connection.enabled && connection.modelEnabled !== false
    && connection.providerEnabled !== false && connection.protocol === 'chat-completions'
    && /^wepocketmodel-[24]b$/.test(connection.modelId)
    && /^http:\/\/127\.0\.0\.1:\d+\/v1\/xunjie\/?$/.test(connection.baseUrl));
  if (!model) return null;
  return {
    key: [model.connectionId, model.version, model.modelId].join(':'),
    async embed(text: string, signal: AbortSignal) {
      const { value } = await models.readCredential(personal, model.connectionId, model.version);
      const response = await fetch(model.baseUrl.replace(/\/$/, '') + '/embed', {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
        headers: { authorization: 'Bearer ' + value, 'content-type': 'application/json' }, body: JSON.stringify({ text }),
      });
      const length = Number(response.headers.get('content-length'));
      if (!response.ok || !Number.isSafeInteger(length) || length <= 0 || length > 65536) {
        await response.body?.cancel();
        throw new StorageError('unavailable');
      }
      const result = responseSchema.parse(await response.json());
      const norm = Math.hypot(...result.vector);
      if (result.modelId !== model.modelId || !Number.isFinite(norm) || norm === 0) throw new StorageError('unavailable');
      return result.vector.map(value => value / norm);
    },
  };
}
export type WorkspaceHistoryModel = NonNullable<Awaited<ReturnType<typeof workspaceHistoryModel>>>;
