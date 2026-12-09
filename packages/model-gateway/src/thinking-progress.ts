import { createProgressPublisher, createSensitiveOutput } from './sensitive-output.js';

const MAX_THINKING_CHARS = 16_000;
const TRUNCATED_NOTE = '\n\n…（思考内容过长，后续不再展开）';

export function createThinkingProgress(apiKey: string, emit?: (text: string) => void) {
  let text = '';
  let truncated = false;
  const publish = emit ? createProgressPublisher(apiKey, emit) : undefined;
  const append = (fragment: unknown) => {
    if (typeof fragment !== 'string' || truncated) return;
    const next = text + fragment;
    if (next.length <= MAX_THINKING_CHARS) {
      text = next.replace(/[\uD800-\uDBFF]$/, '');
      publish?.(text);
      return;
    }
    // A silent stop at the cap looks like a stalled stream. Publish the note once so
    // the UI can explain why the preview ended while the model keeps thinking.
    truncated = true;
    text = next.slice(0, MAX_THINKING_CHARS - TRUNCATED_NOTE.length).replace(/[\uD800-\uDBFF]$/, '') + TRUNCATED_NOTE;
    publish?.(text);
  };
  return { append, finish() { if (text) emit?.(createSensitiveOutput(apiKey).clean(text)); } };
}
