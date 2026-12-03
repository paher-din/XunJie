import { z } from 'zod';

export const runtimeProtocolVersion = 1 as const;
export const deploymentUnits = ['client', 'space-course', 'learning-data', 'teaching-agent', 'model-connection', 'tool-execution'] as const;

export const runtimeModules = ['space-course', 'learning-data', 'teaching-agent', 'model-connection', 'tool-execution'] as const;
export const runtimeModuleSchema = z.enum(runtimeModules);
export type RuntimeModule = z.infer<typeof runtimeModuleSchema>;
export const deploymentDependencySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }).strict(),
  z.object({ kind: z.literal('connection'), connectionId: z.uuid() }).strict(),
]);
/** Placement belongs to the installer; execution placement within a course belongs to its release. */
export const deploymentConfigurationSchema = z.object({
  formatVersion: z.literal(1),
  modules: z.array(runtimeModuleSchema).max(runtimeModules.length)
    .refine(value => new Set(value).size === value.length, 'Deployment modules must be unique'),
  dependencies: z.partialRecord(runtimeModuleSchema, deploymentDependencySchema).default({}),
}).strict();
export type DeploymentConfiguration = z.infer<typeof deploymentConfigurationSchema>;

export const runtimeServiceSchema = z.object({
  environmentId: z.uuid(),
  serviceId: z.uuid(),
  unit: z.enum(deploymentUnits),
  endpoint: z.url(),
  protocolVersion: z.literal(runtimeProtocolVersion),
  capabilities: z.array(z.string().min(1)).max(100),
});
export type RuntimeService = z.infer<typeof runtimeServiceSchema>;

export const runtimeEnvironmentSchema = z.object({
  formatVersion: z.literal(1),
  environmentId: z.uuid(),
  installationId: z.uuid(),
  clientNamespace: z.string().min(1),
  profile: z.enum(['local', 'school', 'remote', 'model', 'agent']),
  services: z.array(runtimeServiceSchema),
});
export type RuntimeEnvironment = z.infer<typeof runtimeEnvironmentSchema>;

// Secret values belong to the host's private credential store, never to a wire descriptor.
export const runtimeConnectionSchema = z.object({
  connectionId: z.uuid(),
  sourceEnvironmentId: z.uuid(),
  sourceServiceId: z.uuid(),
  target: runtimeServiceSchema,
  requiredCapabilities: z.array(z.string().min(1)),
  optionalCapabilities: z.array(z.string().min(1)),
  credentialRef: z.string().min(1),
});
export type RuntimeConnection = z.infer<typeof runtimeConnectionSchema>;

/** Private credential references rotate without changing the fixed owner or transport. */
export function fixedRuntimeConnectionDescriptor(value: RuntimeConnection) {
  const { credentialRef, ...descriptor } = runtimeConnectionSchema.parse(value);
  return descriptor;
}

export interface RuntimeDependencyStatus {
  name: string;
  required: boolean;
  state: 'ready' | 'starting' | 'unavailable';
  detail?: string;
}

/**
 * The frontend a running host actually serves. `development` means the current
 * checkout's source preview; `package` means a built product web root. Identity
 * names the exact build, so a caller can prove reuse serves the selected frontend.
 */
export interface RuntimeFrontend {
  source: 'development' | 'package';
  root: string;
  identity: string;
}

export interface RuntimeStatus {
  state: 'installed' | 'starting' | 'ready' | 'degraded' | 'maintenance' | 'stopped' | 'failed' | 'uninstalled';
  environment: RuntimeEnvironment;
  dependencies: RuntimeDependencyStatus[];
  endpoint?: string;
  reason?: string;
  frontend?: RuntimeFrontend;
  deployment?: {
    configuration: DeploymentConfiguration;
    modules: { unit: RuntimeModule; enabled: boolean; serviceId?: string; retained: boolean }[];
  };
}

export interface MaintenanceParticipantDescriptor {
  serviceId: string;
  schemaVersion: string;
  resourceRoots: string[];
  configurationRefs: string[];
}
