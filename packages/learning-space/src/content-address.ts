import { createHash } from 'node:crypto';
export { contentResourceId } from '@xunjie/storage/identity';

export const contentSha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
