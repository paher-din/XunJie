import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Local-only Phoenix tracing for the model gateway.
 *
 * Off unless `PHOENIX_TRACING=1` is set in the process environment or the nearest
 * `.env.phoenix`. Test runners ignore the file so unit tests do not emit spans
 * unless the variable is exported explicitly. When Phoenix is not running the
 * exporter fails on its own and model calls are unaffected. Content capture
 * follows `PHOENIX_CAPTURE_CONTENT` (default on) and can be switched off to keep
 * prompt/completion text out of spans.
 */

type TracingSettings = Readonly<{ enabled: boolean; capture: boolean; project: string }>;

const truthy = (value: string | undefined) => value === '1' || value?.toLowerCase() === 'true';

const fileValues = new Map<string, Map<string, string>>();

function readEnvFile(directory: string): Map<string, string> | undefined {
  const cached = fileValues.get(directory);
  if (cached) return cached;
  const path = join(directory, '.env.phoenix');
  if (!existsSync(path)) return undefined;
  const values = new Map<string, string>();
  try {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (match?.[1] && match[2] !== undefined) values.set(match[1], match[2].replace(/^(['"])(.*)\1$/, '$2'));
    }
  } catch {
    return undefined;
  }
  fileValues.set(directory, values);
  return values;
}

function discover(key: string): string | undefined {
  let directory = process.cwd();
  for (;;) {
    const values = readEnvFile(directory);
    if (values) return values.get(key);
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

function setting(key: string, fallback: string): string {
  return process.env[key] ?? discover(key) ?? fallback;
}

export function readModelTracingSettings(): TracingSettings {
  const explicit = truthy(process.env.PHOENIX_TRACING);
  const underTest = process.env.NODE_TEST_CONTEXT !== undefined || process.env.VITEST !== undefined;
  return {
    enabled: explicit || (!underTest && truthy(setting('PHOENIX_TRACING', '0'))),
    capture: truthy(setting('PHOENIX_CAPTURE_CONTENT', '1')),
    project: setting('PHOENIX_PROJECT', 'xunjie'),
  };
}

let initialization: Promise<void> | undefined;
type Metadata = Record<string, string | number | boolean>;
type Phoenix = typeof import('@arizeai/phoenix-otel');
let telemetry: Phoenix | undefined;

/** Registers Phoenix once per process. Never throws: tracing must not break model calls. */
export function setupModelTracing(): Promise<void> {
  initialization ??= initialize();
  return initialization;
}

/**
 * Only explicit metadata crosses this boundary, including on rejection. The
 * callback can return a model result or throw a private tool error.
 */
export async function traceChainRun<T>(name: string, attributes: Metadata, run: () => Promise<T>): Promise<T> {
  if (!readModelTracingSettings().enabled) return run();
  await setupModelTracing();
  const sdk = telemetry;
  if (!sdk) return run();
  let execution: Promise<T> | undefined;
  const once = () => execution ??= Promise.resolve().then(run);
  try {
    const parent = sdk.context.active();
    const inherited = { ...sdk.getAttributes(parent), ...attributes };
    const context = sdk.setAttributes(parent, inherited);
    await sdk.trace.getTracer('xunjie').startActiveSpan(name, { attributes: {
      ...inherited, 'openinference.span.kind': name === 'xunjie.tool' ? 'TOOL' : 'CHAIN',
    } }, context, async span => {
      try {
        await once();
        // Checked failures normally return a receipt rather than throwing.
        const failed = name === 'xunjie.tool' ? ['error', 'command_failed', 'timeout', 'outcome_unknown'].includes(String(attributes['xunjie.tool.status']))
          : name === 'xunjie.model.run' && ['failed', 'incomplete', 'unknown'].includes(String(attributes['xunjie.response.state']));
        span.setStatus({ code: failed ? sdk.SpanStatusCode.ERROR : sdk.SpanStatusCode.OK });
      } catch (error) {
        span.setStatus({ code: sdk.SpanStatusCode.ERROR });
        throw error;
      } finally {
        try { span.setAttributes(attributes); } finally { span.end(); }
      }
    });
  } catch { /* A tracer failure cannot replace a business result or cause a retry. */ }
  return once();
}

/** Bind the owning model span before the SDK opens its own LLM span. */
export function modelSpanMetadataWriter() {
  const span = telemetry?.trace.getActiveSpan();
  if (span?.isRecording()) return (metadata: Metadata | (() => Metadata)) => {
    try { span.setAttributes(typeof metadata === 'function' ? metadata() : metadata); }
    catch { /* Diagnostics never prevent an SDK request from being sent. */ }
  };
  return undefined;
}

async function initialize(): Promise<void> {
  const settings = readModelTracingSettings();
  if (!settings.enabled) return;
  try {
    const [phoenix, openaiTracing, anthropicTracing, openai, anthropic] = await Promise.all([
      import('@arizeai/phoenix-otel'),
      import('@arizeai/openinference-instrumentation-openai'),
      import('@arizeai/openinference-instrumentation-anthropic'),
      import('openai'),
      import('@anthropic-ai/sdk'),
    ]);
    const processor = phoenix.getDefaultSpanProcessor({ batch: false });
    phoenix.register({ projectName: settings.project, spanProcessors: [settings.capture ? processor : metadataOnly(processor)] });
    const traceConfig = settings.capture ? {} : { hideInputs: true, hideOutputs: true, hideInputImages: true, hideLLMTools: true };
    const openaiInstrumentation = new openaiTracing.OpenAIInstrumentation({ traceConfig });
    openaiInstrumentation.manuallyInstrument(openai.default);
    const anthropicInstrumentation = new anthropicTracing.AnthropicInstrumentation({ traceConfig });
    anthropicInstrumentation.manuallyInstrument(anthropic.default);
    phoenix.registerInstrumentations({ instrumentations: [openaiInstrumentation, anthropicInstrumentation] });
    telemetry = phoenix;
    process.stderr.write(`[phoenix] tracing ${settings.project} (content ${settings.capture ? 'on' : 'hidden'})\n`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    process.stderr.write(`[phoenix] tracing unavailable: ${message}\n`);
  }
}

/** SDK error events and invocation parameters can contain content even with hideInputs/hideOutputs. */
function metadataOnly(delegate: import('@arizeai/phoenix-otel').SpanProcessor): typeof delegate {
  return {
    onStart: (span, context) => delegate.onStart(span, context),
    onEnd(span) {
      const attributes = Object.fromEntries(Object.entries(span.attributes).filter(([key]) =>
        key.startsWith('xunjie.') || key.startsWith('llm.token_count.') ||
        ['openinference.span.kind', 'session.id', 'turn.id', 'turn.trigger', 'step.id', 'attempt.id', 'tool.name',
          'llm.provider', 'llm.system', 'llm.model_name', 'llm.response.model_name', 'llm.finish_reason'].includes(key)));
      // Forward the public ReadableSpan fields, replacing every content-bearing SDK field.
      delegate.onEnd({ name: span.name, kind: span.kind, spanContext: () => span.spanContext(),
        ...(span.parentSpanContext ? { parentSpanContext: span.parentSpanContext } : {}), startTime: span.startTime, endTime: span.endTime,
        duration: span.duration, ended: span.ended, resource: span.resource, instrumentationScope: span.instrumentationScope,
        droppedAttributesCount: span.droppedAttributesCount, droppedEventsCount: span.droppedEventsCount,
        droppedLinksCount: span.droppedLinksCount, status: { code: span.status.code }, links: [], events: [], attributes });
    },
    shutdown: () => delegate.shutdown(), forceFlush: () => delegate.forceFlush(),
  };
}
