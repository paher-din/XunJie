import type { SpaceIdentity } from '@xunjie/contracts/spaces'

/** Shared cache path for the model pane's provider/attempt snapshot. */
export function modelSettingsCachePath(namespace: string, identity: SpaceIdentity) {
  return JSON.stringify(['model-settings', namespace, identity.environmentId, identity.spaceId, identity.principalId])
}
