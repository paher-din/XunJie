import { parseArgs } from 'node:util';
import { createProductRuntimeHost } from './host.js';
import { createProductLearningApplication } from './learning-entry.js';

const { values } = parseArgs({ strict: true, allowPositionals: false, options: {
  root: { type: 'string' }, 'web-root': { type: 'string' },
} });
if (!values.root) throw new Error('Usage: daemon --root <product-environment> [--web-root <built-web-root>]');
await createProductRuntimeHost({ root: values.root,
  ...(values['web-root'] ? { frontendRoot: values['web-root'] } : {}),
  createApplication: createProductLearningApplication }).catch(error => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
