import { createProgressPublisher, createSensitiveOutput } from './sensitive-output.js';

export function createThinkingProgress(apiKey: string, emit?: (text: string) => void) {
  let text = '';
  // A stream fragment or the credential-safe prefix can end midway through a
  // surrogate pair. Keep the original buffer intact for the next fragment.
  const emitComplete = (value: string) => {
    const complete = value.replace(/[\uD800-\uDBFF]$/, '');
    if (complete) emit?.(complete);
  };
  const publish = emit && createProgressPublisher(apiKey, emitComplete);
  const append = (fragment: unknown) => {
    if (!publish || typeof fragment !== 'string' || !fragment) return;
    text += fragment;
    publish(text);
  };
  return { append, finish() { if (text) emitComplete(createSensitiveOutput(apiKey).clean(text)); } };
}
