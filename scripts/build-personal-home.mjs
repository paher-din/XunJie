import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';

/** Bundle the trusted renderer alongside the daemon. Nothing from a configured web root executes on the host. */
async function buildPersonalHome(root, directory) {
  const { build } = await import('vite');
  const result = await build({
    root: resolve(root, 'apps/web'), configFile: false, publicDir: false, logLevel: 'silent',
    ssr: { noExternal: true }, esbuild: { jsx: 'automatic' },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { ssr: 'src/runtime/personal-home-body.tsx', target: 'node24', minify: true, write: false,
      rollupOptions: { output: { format: 'cjs', inlineDynamicImports: true } } },
  });
  const entry = result.output.find(item => item.type === 'chunk' && item.isEntry);
  if (!entry) throw new Error('Missing personal home renderer');
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, 'personal-home.cjs'), entry.code);
}

const directory = process.argv[2];
if (!directory) throw new Error('A host renderer output directory is required.');
await buildPersonalHome(resolve(dirname(fileURLToPath(import.meta.url)), '..'), directory);
