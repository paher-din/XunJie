import type { ComponentBinding, ComponentCapability, ComponentPreparedManifest } from '@xunjie/contracts/components'

/** The v2/v4 script-dependency preparation path; a runtime has its own resource protocol. */
export function preparedManifest(binding: ComponentBinding): ComponentPreparedManifest {
  const manifest = binding.definition.manifest
  if (manifest.formatVersion === 2) return manifest
  if (manifest.formatVersion === 4 && manifest.dependencies?.length && manifest.environment && manifest.budget
    && manifest.selfTest && 'steps' in manifest.selfTest) {
    return {
      formatVersion: 2,
      componentId: manifest.componentId,
      version: manifest.version,
      hostApiVersion: 1,
      preparationProtocolVersion: 1,
      title: manifest.title,
      entry: manifest.entry,
      dependencies: manifest.dependencies,
      environment: {
        preparationType: 'browser',
        preparationProtocolVersion: 1,
        requiredFeatures: manifest.environment.requiredFeatures.filter((item): item is 'message-port' | 'crypto-subtle' | 'indexeddb' | 'sandboxed-iframe' =>
          item === 'message-port' || item === 'crypto-subtle' || item === 'indexeddb' || item === 'sandboxed-iframe'),
        selfTestVersion: manifest.environment.selfTestVersion,
        capabilityDependencies: (manifest.environment.capabilityDependencies ?? [])
          .filter((item): item is { capability: ComponentCapability; dependencyIds: string[] } => item.capability !== 'execution.submit'),
      },
      budget: {
        resourceCount: manifest.budget.resourceCount,
        totalResourceBytes: manifest.budget.totalResourceBytes,
        messageBytes: manifest.budget.messageBytes ?? 1048576,
        preparationTimeoutMs: manifest.budget.preparationTimeoutMs,
        selfTestTimeoutMs: manifest.budget.selfTestTimeoutMs,
        parallelism: manifest.budget.parallelism ?? 2,
        cacheScope: 'device-local',
      },
      selfTest: manifest.selfTest,
      stateVersion: manifest.stateVersion,
      stateShape: manifest.stateShape,
      initialState: manifest.initialState,
      requiredCapabilities: manifest.requiredCapabilities.filter((item): item is ComponentCapability => item !== 'execution.submit'),
    }
  }
  throw new Error('unsupported-version')
}
