import { createHash } from 'node:crypto';

/** Measure only the JSON body the SDK is about to send. No headers or values are exported. */
export function nativePayloadMetadata(body: string) {
  const payload = JSON.parse(body) as Record<string, unknown>;
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const bytes = Buffer.byteLength(body);
  let system = 0, input = 0;
  const tools = payload.tools === undefined ? 0 : size(payload.tools);
  for (const key of ['instructions', 'system']) if (payload[key] !== undefined) system += size(payload[key]);
  const messages = payload.messages ?? payload.input;
  if (Array.isArray(messages)) {
    for (const message of messages) {
      if (message?.role === 'system' || message?.role === 'developer') system += size(message);
      else input += size(message);
    }
  } else if (messages !== undefined) input = size(messages);
  return {
    'xunjie.request.fingerprint': createHash('sha256').update(body).digest('hex'),
    'xunjie.request.bytes': bytes,
    'xunjie.request.system_bytes': system,
    'xunjie.request.input_bytes': input,
    'xunjie.request.tools_bytes': tools,
    // Keys, separators, array delimiters and other protocol options complete the wire total.
    'xunjie.request.envelope_bytes': bytes - system - input - tools,
  };
}
