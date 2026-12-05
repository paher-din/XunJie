import { join } from 'node:path';
import { configureProcessIdentity, readJson } from './io.js';
import { parseArgs } from 'node:util';
import { createProductRuntimeHost } from './host.js';
import { createProductLearningApplication } from './learning-entry.js';
import { configureStartupTrace, traceStartup } from './startup-trace.js';

const { values } = parseArgs({ strict: true, allowPositionals: false, options: {
  'desktop-launch': { type: 'string' }, 'desktop-owner': { type: 'string' }, 'desktop-resources': { type: 'string' }, root: { type: 'string' }, 'web-root': { type: 'string' }, headless: { type: 'boolean' },
} });
if (!values.root) throw new Error('Usage: daemon --root <product-environment> [--web-root <built-web-root>] [--headless]');
// The daemon is a new process; it joins the desktop attempt through its inherited
// identity rather than starting a second one.
configureStartupTrace({ root: values.root, attempt: values['desktop-launch'] });
traceStartup('process-start', 'ok');
// The temporary IPC channel ties an unpublished launch to the CLI process.
// After the installation binding commits, the daemon lives independently.
if (values['desktop-owner']) {
  if (!process.connected) throw new Error('Desktop daemon requires its launch supervisor.');
  process.once('disconnect', () => {
    void started.then(async host => {
      if (!host) return;
      const installed = await readJson<{ desktopLaunch?: string }>(join(values.root!, 'installation.json')).catch(() => undefined);
      if (installed?.desktopLaunch !== values['desktop-launch']) await host.stop();
    }).catch(error => {
      console.error((error as Error).message);
      process.exitCode = 1;
    });
  });
}
if (values['desktop-resources']) {
  const resources = JSON.parse(values['desktop-resources']) as { windowsSessionHelper?: string };
  configureProcessIdentity(resources.windowsSessionHelper);
}
const started = createProductRuntimeHost({ root: values.root,
  ...(values['desktop-owner'] ? { desktop: { owner: values['desktop-owner'], resources: JSON.parse(values['desktop-resources']!) } } : {}),
  ...(values['web-root'] ? { frontendRoot: values['web-root'] } : {}),
  ...(values.headless ? { headless: true } : {}),
  createApplication: createProductLearningApplication }).catch(error => {
  console.error((error as Error).message);
  process.exitCode = 1;
  if (process.connected) process.disconnect!();
});
await started;
