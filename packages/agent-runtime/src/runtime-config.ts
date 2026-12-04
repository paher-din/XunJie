import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { StorageError } from '@xunjie/storage';
import type { AgentStore } from './store.js';
import type { ModelGatewaySource } from './model.js';
import { resolveGateway } from './model.js';
import { AgentError } from './errors.js';
import type { AgentScenario, Facts, RuleVersion, ScenarioInput, TurnRuntime } from './ports.js';

export interface TurnRuntimeSource {
  scenario: Pick<AgentScenario, 'id' | 'version' | 'selectTurnModel'>;
  gateway: ModelGatewaySource;
}

/** Freeze the route after adopting the first inputs and before any context or model call is built. */
export async function ensureTurnRuntime(store: AgentStore, source: TurnRuntimeSource,
  input: ScenarioInput, signal: AbortSignal): Promise<TurnRuntime> {
  const { identity, sessionId, turnId } = input;
  const existing = await store.turnRuntime(turnId);
  if (existing) return existing;
  const gateway = await resolveGateway(source.gateway, identity, sessionId);
  const selection = await gateway.selection.read(identity);
  if (!selection.selected) throw new AgentError(selection.unavailableReason && selection.unavailableReason !== 'model-not-selected'
    ? 'model-unavailable' : 'model-not-selected');
  const pinId = operationId('agent-turn-pin:' + turnId);
  const routed = await source.scenario.selectTurnModel?.(input, selection, signal);
  if (signal.aborted) throw new AgentError('cancelled');
  const pin = routed ? gateway.selection.pin(identity, pinId, selection.version, routed)
    : gateway.selection.pin(identity, pinId, selection.version);
  const pinned = await pin.catch(error => {
    if (error instanceof StorageError && ['unavailable', 'missing', 'forbidden', 'conflict'].includes(error.code))
      throw new AgentError('model-unavailable');
    throw error;
  });
  const runtime: TurnRuntime = {
    formatVersion: 1,
    scenario: { id: source.scenario.id, version: source.scenario.version },
    model: { selectionVersion: selection.version, pinId, connection: pinned.choice.connection,
      source: pinned.source as unknown as Facts },
    createdAt: new Date().toISOString(),
  };
  try { return await store.saveTurnRuntime(turnId, runtime); }
  catch (error) {
    // A second owner transition can observe the event written by the first transition.
    const saved = await store.turnRuntime(turnId);
    if (saved) return saved;
    throw error;
  }
}

export function frozenRuleDigest(system: string, versions: readonly RuleVersion[]) {
  return canonicalDigest({ system, versions });
}
