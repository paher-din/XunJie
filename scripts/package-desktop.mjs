import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { modelCatalogPath, modelMediaFiles, packageProduct, readReleaseModelCatalog, sha256 } from './package-product.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const targets = ['darwin-arm64', 'win32-x64'];
const appId = 'org.xunjie.desktop';

async function exists(path) {
  try { await lstat(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export function desktopConfiguration({ app, product, output, electronVersion, version }) {
  return {
    appId,
    productName: '循阶',
    executableName: 'XunJie',
    electronVersion,
    ...(version ? { extraMetadata: { version } } : {}),
    directories: { app, output },
    asar: true,
    asarUnpack: ['**/*.ps1'],
    npmRebuild: false,
    nodeGypRebuild: false,
    files: ['**/*', '!**/*.{test,spec}.*', '!node_modules/**'],
    extraResources: [{ from: product, to: 'xunjie', filter: ['**/*'] }],
    artifactName: 'XunJie-${version}-${os}-${arch}.${ext}',
    forceCodeSigning: false,
    mac: { executableName: '循阶', target: [{ target: 'dmg', arch: ['arm64'] }], category: 'public.app-category.education',
      icon: join(root, 'scripts/package-desktop-assets/icon.icns'), minimumSystemVersion: '15.0', identity: null, hardenedRuntime: false, notarize: false },
    dmg: { sign: false },
    win: { icon: join(root, 'scripts/package-desktop-assets/icon.ico'), target: [{ target: 'nsis', arch: ['x64'] }],
      signAndEditExecutable: true },
    nsis: {
      guid: '7c0724a4-b2d8-4c92-a213-720f5bf3d47b',
      oneClick: true,
      perMachine: false,
      allowElevation: false,
      packElevateHelper: false,
      deleteAppDataOnUninstall: false,
      shortcutName: '循阶',
      uninstallDisplayName: '循阶',
      runAfterFinish: false,
    },
  };
}

// A separately assembled payload supports native installer generation on Windows
// without installing the entire monorepo on the packaging host.
export async function validateDesktopProduct(product, platform) {
  const manifest = JSON.parse(await readFile(join(product, 'distribution.json'), 'utf8'));
  if (manifest.platform !== platform || manifest.profile !== 'full' || manifest.entry !== 'desktop') {
    throw new Error('Expected a full desktop product distribution for the selected platform.');
  }
  const names = (await readdir(product)).sort();
  const expected = ['app', 'dist-home', 'distribution.json', 'package.json', 'resources', 'resources.json', 'web'];
  if (JSON.stringify(names) !== JSON.stringify(expected)) throw new Error('Unexpected desktop payload entry or browser launcher.');
  for (const required of ['app/cli.js', 'dist-home/personal-home.cjs', 'web/index.html', 'resources.json', 'package.json']) {
    if (!manifest.entryHashes[required]?.sha256) throw new Error(`Missing payload hash: ${required}`);
  }
  const entries = Object.entries(manifest.entryHashes);
  for (const resource of manifest.resources ?? []) {
    for (const [name, hash] of Object.entries(resource.entryHashes)) {
      entries.push([`resources/${resource.id}/${name}`, { sha256: hash }]);
    }
  }
  for (const [name, hash] of entries) {
    const path = resolve(product, name);
    const inside = relative(product, path);
    if (!inside || isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`)) throw new Error(`Invalid payload entry: ${name}`);
    const valid = hash.symlink !== undefined ? await readlink(path) === hash.symlink : await sha256(path) === hash.sha256;
    if (!valid) throw new Error(`Payload hash mismatch: ${name}`);
  }
  const resources = JSON.parse(await readFile(join(product, 'resources.json'), 'utf8'));
  if (platform === 'win32-x64') {
    if (resources.localModelCatalog !== modelCatalogPath || !manifest.entryHashes[modelCatalogPath]?.sha256)
      throw new Error('Missing Windows desktop model catalog or its release hash.');
    const catalog = await readReleaseModelCatalog(join(product, modelCatalogPath), true);
    for (const pack of catalog.profiles.flatMap(profile => modelMediaFiles(profile, true))) {
      const name = `resources/local-models/${pack.sha256}.zip`;
      if (manifest.entryHashes[name]?.sha256 !== pack.sha256 || (await lstat(join(product, name))).size !== pack.bytes)
        throw new Error('Missing or unverified model runtime: ' + name);
    }
  }
  for (const path of [resources.nodePath, resources.postgresBin]) {
    if (typeof path !== 'string' || !await exists(join(product, path))) throw new Error('Desktop payload is missing its native runtime.');
  }
  return manifest;
}

export async function packageDesktop(options = {}) {
  const platform = options.platform ?? `${process.platform}-${process.arch}`;
  if (!targets.includes(platform)) throw new Error(`Desktop target must be ${targets.join(' or ')}.`);
  if (platform === 'darwin-arm64' && process.platform !== 'darwin') throw new Error('Build the DMG on macOS.');
  if (options['local-models'] && (platform !== 'win32-x64' || options.product))
    throw new Error('--local-models selects media when building a Windows payload from source. --product uses the catalog inside that payload.');
  const version = options.version;
  if (version && !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Use a numeric release version, such as 0.1.1.');
  const catalog = JSON.parse(await readFile(join(root, 'scripts/product-resources.json'), 'utf8'));
  if (process.version !== `v${catalog.node.version}`) throw new Error(`Use Node ${catalog.node.version} for desktop packaging (current ${process.version}).`);
  const requestedOut = resolve(options.out ?? join(root, `dist/desktop-${platform}`));
  if (await exists(requestedOut)) throw new Error(`Output already exists; choose a new --out: ${requestedOut}`);
  await mkdir(dirname(requestedOut), { recursive: true });
  const outputParent = await realpath(dirname(requestedOut));
  const out = join(outputParent, relative(dirname(requestedOut), requestedOut));
  // electron-builder rejects app sources under system temp directories. Keep
  // its staging directory under this checkout even when the installer goes elsewhere.
  const work = await realpath(root);
  const buildRoot = join(work, 'dist');
  await mkdir(buildRoot, { recursive: true });
  const staging = await mkdtemp(join(buildRoot, '.desktop-'));
  try {
    const product = join(staging, 'product');
    if (options.product) {
      const source = resolve(options.product);
      await validateDesktopProduct(source, platform);
      await cp(source, product, { recursive: true, dereference: false, verbatimSymlinks: true });
    } else {
      await packageProduct({ platform, out: product, cache: options.cache ?? join(homedir(), '.cache/xunjie-product-runtime'),
        profile: 'full', entry: 'desktop', 'local-models': options['local-models'] });
    }
    await validateDesktopProduct(product, platform);
    const app = join(staging, 'host');
    await cp(join(root, 'apps/desktop'), app, { recursive: true, filter: source => {
      const name = relative(join(root, 'apps/desktop'), source).replaceAll('\\', '/');
      return !/(?:^|\/)(?:node_modules|dist|\.cache)(?:\/|$)|\.(?:test|spec)\./.test(name);
    } });
    const desktop = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
    const { build, Platform, Arch } = await import('electron-builder');
    const output = join(staging, 'installer');
    const config = desktopConfiguration({ app, product, output, electronVersion: desktop.devDependencies.electron, version });
    const target = platform === 'darwin-arm64' ? Platform.MAC.createTarget(['dmg'], Arch.arm64)
      : Platform.WINDOWS.createTarget(['nsis'], Arch.x64);
    await build({ targets: target, config, publish: 'never' });
    const extension = platform === 'darwin-arm64' ? '.dmg' : '.exe';
    const installers = (await readdir(output)).filter(name => name.endsWith(extension));
    if (installers.length !== 1) throw new Error('Expected one desktop installer for the selected platform.');
    const pending = await mkdtemp(join(outputParent, '.desktop-output-'));
    try {
      await cp(join(output, installers[0]), join(pending, installers[0]));
      await rename(pending, out);
    } finally {
      await rm(pending, { recursive: true, force: true });
    }
    console.log(`Desktop installer: ${out}`);
    return [join(out, installers[0])];
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({ strict: true, options: {
    platform: { type: 'string' }, out: { type: 'string' }, cache: { type: 'string' },
    product: { type: 'string' }, 'local-models': { type: 'string' }, version: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('Usage: npm run package:desktop -- [--platform darwin-arm64|win32-x64] [--out DIR] [--cache DIR] [--product DIR | --local-models DIR] [--version X.Y.Z]\nBuilds the full product UI and runtime, then an unsigned DMG or per-user NSIS installer.\n--product reuses a verified full desktop payload. Windows requires a catalog with both downloadable model profiles. --local-models defaults to .local-models/distribution.\nUse pinned Node 24.21.0. DMG requires macOS. Windows builds require gcc on Windows or x86_64-w64-mingw32-gcc on macOS. Output must be new.');
    return;
  }
  await packageDesktop(values);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`package-desktop: ${error.stack ?? error.message}`); process.exitCode = 1; });
}
