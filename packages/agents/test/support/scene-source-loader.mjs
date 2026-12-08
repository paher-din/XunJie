// Run scene checks against source without writing to the shared dist directories.
import { registerHooks } from 'node:module';
const agentRoot = new URL('../../', import.meta.url).href;
const source = url => url.startsWith(agentRoot + 'dist/') && url.endsWith('.js')
  ? url.replace(agentRoot + 'dist/', agentRoot + 'src/').slice(0, -3) + '.ts' : url;

registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('.') && context.parentURL?.startsWith(agentRoot + 'src/') && specifier.endsWith('.js'))
    return { url: new URL(specifier.slice(0, -3) + '.ts', context.parentURL).href, shortCircuit: true };
  const resolved = next(specifier, context);
  const url = source(resolved.url);
  return url === resolved.url ? resolved : { url, shortCircuit: true };
} });
