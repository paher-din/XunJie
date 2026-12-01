import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { createDevicePdfIndex } from '@xunjie/learning-space/learning-data/pdf-index';
import type { OcrInstaller } from '../ocr-component/installer.js';
import { InstallFailure } from '../ocr-component/transfer.js';

export interface DeviceOcr {
  installer: OcrInstaller;
  index?: Pick<ReturnType<typeof createDevicePdfIndex>, 'focus' | 'reset'>;
  openActivity(identity: SpaceIdentity, id: string): Promise<{ identity: SpaceIdentity }>;
}
const subject = (who: SpaceIdentity) => [who.environmentId, who.spaceId, who.principalId].join('.');

export async function routeOcr(device: DeviceOcr, identity: SpaceIdentity, route: string, request: IncomingMessage,
  response: ServerResponse, read: (request: IncomingMessage) => Promise<Record<string, unknown>>,
  send: (response: ServerResponse, code: number, value: unknown) => void) {
  if (request.headers['x-xj-expected-subject'] !== subject(identity)) throw new StorageError('forbidden');
  if (route === 'ocr/status' && request.method === 'GET') {
    send(response, 200, await device.installer.status());
  } else if (route === 'ocr/prepare' && request.method === 'POST') {
    const { activityId } = z.strictObject({ activityId: z.uuid() }).parse(await read(request));
    const activity = await device.openActivity(identity, activityId);
    if (activity.identity.kind !== identity.kind || subject(activity.identity) !== subject(identity)) throw new StorageError('forbidden');
    device.index?.focus(identity, {kind:'workspace',activityId});
    device.installer.prepare();
    send(response, 202, { accepted: true });
  } else if (route === 'ocr/retry' && request.method === 'POST') {
    z.strictObject({}).parse(await read(request));
    device.installer.prepare(true);
    send(response, 202, { accepted: true });
  } else if (route === 'ocr/import' && request.method === 'POST') {
    if (request.headers['content-type'] !== 'application/zip') throw new StorageError('invalid');
    try { send(response, 200, await device.installer.importArchive(request)); }
    catch (error) {
      if (!(error instanceof InstallFailure)) throw error;
      send(response, error.reason === 'disk-space' ? 507 : error.reason === 'invalid-package' ? 400 : 503, { error: error.reason });
    }
  } else throw new StorageError('missing');
}
