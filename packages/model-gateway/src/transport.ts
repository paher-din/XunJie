import { StorageError } from '@xunjie/storage';
import type { ModelConfiguration, ModelTool, ModelToolProgress } from '@xunjie/contracts/model-connections';
import { modelReasoningError } from '@xunjie/contracts/model-connections';
import { checkPayload, runChat, type ChatPayload } from './chat.js';
import { responsesCheckPayload, runResponses, type ResponsesPayload } from './responses.js';
import { messagesCheckPayload, runMessages, unsupportedMessagesRoute, type MessagesPayload } from './messages.js';
import { withTestPayload } from './test-payload.js';
import { modelSpanMetadataWriter, traceChainRun } from './tracing.js';
import { nativePayloadMetadata } from './payload-tracing.js';

export type NativePayload = ChatPayload | ResponsesPayload | MessagesPayload;
function isKimiCode(configuration: ModelConfiguration) {
  const url = new URL(configuration.baseUrl);
  return ['api.kimi.com', 'api.kimi.ai'].includes(url.hostname) && /^\/coding(?:\/|$)/.test(url.pathname);
}
/** Session identities come from the owned segment, or a standalone check attempt. */
export function modelSessionPayload(configuration: ModelConfiguration, payload: NativePayload, sessionIdentity: string): NativePayload {
  return isKimiCode(configuration) ? { ...payload, prompt_cache_key: sessionIdentity } : payload;
}
export function modelSessionHeaders(configuration: ModelConfiguration, sessionIdentity?: string): Record<string, string> {
  const url = new URL(configuration.baseUrl);
  return url.hostname === 'opencode.ai' && /^\/inference\/go(?:\/|$)/.test(url.pathname) && sessionIdentity
    ? { 'x-opencode-session': sessionIdentity } : {};
}
export function adapterReady(configuration: ModelConfiguration) {
  return ['chat-completions', 'responses', 'messages'].includes(configuration.protocol)
    && (configuration.protocol !== 'messages' || !unsupportedMessagesRoute(configuration) && !configuration.baseUrl.replace(/\/+$/, '').endsWith('/v1'))
    && !modelReasoningError(configuration);
}
export function connectionCheckPayload(configuration: ModelConfiguration, tokens: number, item?: 'text' | 'images'): NativePayload {
  const payload = configuration.protocol === 'messages' ? messagesCheckPayload(configuration, tokens)
    : configuration.protocol === 'responses' ? responsesCheckPayload(configuration, tokens)
    : configuration.protocol === 'chat-completions' ? checkPayload(configuration, tokens) : undefined;
  if (payload) return item ? withTestPayload(payload, item, configuration.protocol) : payload;
  throw new StorageError('unavailable');
}
export function limitPayload(configuration: ModelConfiguration, payload: NativePayload, tokens: number): NativePayload {
  // Validate after policy limits are applied. Never enlarge an output limit or
  // lower the selected effort to make a manual thinking budget fit.
  const checked = connectionCheckPayload(configuration, tokens);
  if (configuration.protocol === 'responses') return { ...payload as ResponsesPayload, max_output_tokens: tokens };
  if (configuration.protocol === 'messages') {
    const request = payload as MessagesPayload, reasoning = checked as MessagesPayload;
    return { ...request, max_tokens: tokens,
      ...(reasoning.thinking ? { thinking: reasoning.thinking } : {}),
      ...(reasoning.output_config ? { output_config: { ...request.output_config, ...reasoning.output_config } } : {}) };
  }
  return (checked as ChatPayload).max_completion_tokens !== undefined
    ? { ...payload as ChatPayload, max_completion_tokens: tokens }
    : { ...payload as ChatPayload, max_tokens: tokens };
}
export async function runModel(configuration: ModelConfiguration, apiKey: string, payload: NativePayload,
  signal: AbortSignal, timeoutMs: number, segment: boolean, applicationSchema?: Record<string, unknown>,
  requestFetch: typeof fetch = fetch, onText?: (text: string) => void, applicationTools?: ModelTool[], onTools?: (tools: ModelToolProgress[]) => void,
  sessionIdentity?: string, onThinking?: (text: string) => void, traceSessionIdentity?: string, attemptMetadata?: { attemptId: string; stepId?: string; turnId?: string }) {
  const dispatch = async () => {
    // Native payloads intentionally contain no application preview metadata.
    const definitions = (tools: ModelTool[] | undefined) => tools?.map(tool => {
      const progress = applicationTools?.find(item => item.name === tool.name)?.progress;
      return { ...tool, ...(progress ? { progress } : {}) };
    });
    const record = modelSpanMetadataWriter();
    const send: typeof fetch = record ? (input, init) => {
      const body = init?.body;
      if (typeof body === 'string') record(() => nativePayloadMetadata(body));
      return requestFetch(input, init);
    } : requestFetch;
    const requestHeaders = modelSessionHeaders(configuration, sessionIdentity);
    if (configuration.protocol === 'responses') {
      const request = payload as ResponsesPayload;
      const tools = segment ? request.tools?.map(tool => {
        if (tool.type !== 'function') throw new StorageError('corrupt');
        return { name: tool.name, description: tool.description ?? '', inputSchema: tool.parameters ?? {} };
      }) ?? [] : undefined;
      return runResponses(configuration, apiKey, request, signal, timeoutMs, definitions(tools), applicationSchema, send, onText, onTools, requestHeaders, onThinking);
    }
    if (configuration.protocol === 'messages') {
      const request = payload as MessagesPayload;
      const tools = segment ? request.tools?.map(tool => {
        if (!('input_schema' in tool)) throw new StorageError('corrupt');
        return { name: tool.name, description: tool.description ?? '', inputSchema: tool.input_schema };
      }) ?? [] : [];
      return runMessages(configuration, apiKey, request, signal, timeoutMs, definitions(tools) ?? [], applicationSchema, send, onText, onTools, requestHeaders, onThinking);
    }
    if (configuration.protocol !== 'chat-completions') throw new StorageError('unavailable');
    const request = payload as ChatPayload;
    const tools = segment ? request.tools?.map(tool => {
      if (tool.type !== 'function') throw new StorageError('corrupt');
      return { name: tool.function.name, description: tool.function.description ?? '', inputSchema: tool.function.parameters ?? {} };
    }) ?? [] : undefined;
    return runChat(configuration, apiKey, request, signal, timeoutMs, definitions(tools), applicationSchema, send, onText, onTools, requestHeaders, onThinking);
  };
  const tracedSession = traceSessionIdentity ?? sessionIdentity;
  const metadata: Record<string, string | number | boolean> = {
    'xunjie.protocol': configuration.protocol, 'xunjie.model': configuration.modelId,
    'xunjie.connection': configuration.connectionId, 'xunjie.segment': segment,
    ...(attemptMetadata ? { 'xunjie.attempt.id': attemptMetadata.attemptId } : {}),
    ...(attemptMetadata?.stepId ? { 'step.id': attemptMetadata.stepId } : {}),
    ...(attemptMetadata?.turnId ? { 'turn.id': attemptMetadata.turnId } : {}),
    ...(tracedSession ? { 'session.id': tracedSession } : {}),
  };
  return traceChainRun('xunjie.model.run', metadata, async () => {
    const result = await dispatch();
    const cached = result.usage.cachedTokens;
    metadata['xunjie.response.state'] = result.state;
    metadata['xunjie.usage.state'] = result.usage.state;
    if (cached !== undefined) metadata['xunjie.usage.cached_tokens'] = cached;
    // Unrecognized provider finish reasons can contain arbitrary text.
    if (['upstream-network', 'upstream-timeout', 'invalid-native-result', 'malformed-response',
      'response-limit', 'length', 'max_output_tokens', 'max_tokens'].includes(result.reason))
      metadata['xunjie.response.reason'] = result.reason;
    return result;
  });
}
