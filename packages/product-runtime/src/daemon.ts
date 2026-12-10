import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { configureProcessIdentity, readJson } from './io.js';
import { parseArgs } from 'node:util';
import { createProductRuntimeHost } from './host.js';
import { createProductLearningApplication } from './learning-entry.js';
import { watchDesktopSession } from './desktop-watch.js';
import { configureStartupTrace, traceStartup } from './startup-trace.js';

const { values } = parseArgs({ strict: true, allowPositionals: false, options: {
  'desktop-launch': { type: 'string' }, 'desktop-owner': { type: 'string' }, 'desktop-resources': { type: 'string' }, root: { type: 'string' }, 'web-root': { type: 'string' }, headless: { type: 'boolean' },
} });
if (!values.root) throw new Error('Usage: daemon --root <product-environment> [--web-root <built-web-root>] [--headless]');
// The daemon is a new process; it joins the desktop attempt through its inherited
// identity rather than starting a second one.
configureStartupTrace({ root: values.root, attempt: values['desktop-launch'] });
traceStartup('process-start', 'ok');
type Host = NonNullable<Awaited<ReturnType<typeof createProductRuntimeHost>>>;
let started: Promise<Host | undefined> | undefined;
// The desktop session watchdog (below) owns cleanup when the app disappears,
// so a CLI exit must not tear down a healthy warm runtime. The IPC channel is
// only a launch gate: a daemon must be spawned by the CLI, not by hand.
if (values['desktop-owner'] && !process.connected) {
  throw new Error('Desktop daemon requires its launch supervisor.');
}
if (values['desktop-resources']) {
  const resources = JSON.parse(values['desktop-resources']) as { windowsSessionHelper?: string };
  configureProcessIdentity(resources.windowsSessionHelper);
}
started = createProductRuntimeHost({ root: values.root,
  ...(values['desktop-owner'] ? { desktop: { owner: values['desktop-owner'], resources: JSON.parse(values['desktop-resources']!) } } : {}),
  ...(values['web-root'] ? { frontendRoot: values['web-root'] } : {}),
  ...(values.headless ? { headless: true } : {}),
  createApplication: context => createProductLearningApplication({
    ...context, ...(values['desktop-owner'] ? { filesRoot: join(homedir(), 'XunJie') } : {}),
  }) }).catch(error => {
  console.error((error as Error).message);
  process.exitCode = 1;
  if (process.connected) process.disconnect!();
  return undefined;
});
if (values['desktop-owner'] && existsSync(join(values.root, 'desktop-session.json'))) {
  void started.then(host => {
    if (!host) return;
    watchDesktopSession({ root: values.root!, stop: () => host.stop(), log: message => console.error(message) });
  }).catch(error => console.error((error as Error).message));
}
await started;
