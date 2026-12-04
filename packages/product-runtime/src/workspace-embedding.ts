import { StorageError } from '@xunjie/storage';
import type { createModelGateway } from '@xunjie/model-gateway';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { isOnDeviceChatConnection } from '@xunjie/contracts/model-connections';
import { createOnDeviceInference } from './on-device-inference.js';

type Connections = Pick<Awaited<ReturnType<typeof createModelGateway>>, 'list' | 'readCredential'>;

/** Resolve the device owner's configured embedding service independently of the student's chat model. */
export async function workspaceEmbedding(connections: Connections, deviceOwner: SpaceIdentity) {
  const configured = (await connections.list(deviceOwner)).filter(c => c.enabled && c.modelEnabled !== false
    && c.providerEnabled !== false && isOnDeviceChatConnection(c));
  for (const c of configured) {
    const { value } = await connections.readCredential(deviceOwner, c.connectionId, c.version);
    let inference;
    try { inference = createOnDeviceInference({ XJ_ON_DEVICE_MODEL_PORT: new URL(c.baseUrl).port, XJ_ON_DEVICE_MODEL_TOKEN: value }); }
    catch { continue; } // An incomplete manual configuration must not hide another ready bridge.
    if (!inference) continue;
    const status = await inference.status().catch(() => undefined);
    if (!status?.ready || status.modelId !== c.modelId) continue;
    return { key: ['v1', status.modelId, status.backend].join('/'), async embed(text: string, signal?: AbortSignal) {
      const answer = await inference.embed({ text }, signal);
      if (answer.modelId !== c.modelId) throw new StorageError('identity-conflict');
      return answer.vector;
    } };
  }
  if (configured.length) throw new StorageError('unavailable');
}
