import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { builtinModules, createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { downloadArchive, validateArchive } from '../packages/product-runtime/src/ocr-component/transfer.ts';
import { assembleArchive } from '../packages/product-runtime/src/ocr-component/assembly.ts';
import { winX64OcrRelease, windowsOcrDownloadUrl } from '../packages/product-runtime/src/ocr-component/windows.ts';
import { onDeviceModelCatalogSchema } from '../packages/contracts/src/on-device-model-pack.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogPath = join(root, 'scripts/product-resources.json');
const slash = path => path.split(sep).join('/');
const builtin = new Set(builtinModules.flatMap(name => [name, `node:${name.replace(/^node:/, '')}`]));
const stagedExternals = new Set([
  'pdfjs-dist/legacy/build/pdf.mjs', '@napi-rs/canvas', 'playwright-core',
  '@anthropic-ai/sandbox-runtime', '@microsoft/mxc-sdk', '@microsoft/mxc-sdk/v1',
]);
const forbidden = /(?:^|\/)(?:tests?|__tests__|fixtures|__fixtures__|acceptance|验收宿主)(?:\/|$)|(?:\.test|\.spec|\.fixtures|test-child|test-host|acceptance-host|acceptance-runner|test-support)\.[^/]+$/i;

async function exists(path) {
  try { await lstat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function json(path, value) { await writeFile(path, `${JSON.stringify(value, null, 2)}\n`); }

export const modelCatalogPath = 'resources/local-models/catalog.json';

export async function readReleaseModelCatalog(file, desktop) {
  const manifest = onDeviceModelCatalogSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  if (desktop && (!['gguf', 'cuda'].every(backend => manifest.profiles.some(pack => pack.backend === backend))
    || manifest.profiles.some(pack => !pack.url && !pack.parts))) {
    throw new Error('Windows desktop requires downloadable GGUF and CUDA profiles. Prepare offline media with tools/local-model/prepare-downloads.py.');
  }
  // The desktop installer stays small: runtimes are hosted and fetched on demand, never bundled.
  if (desktop && manifest.profiles.some(pack => pack.parts?.some(part => part.kind === 'runtime' && !part.url))) {
    throw new Error('Windows desktop requires hosted model runtimes. Run tools/local-model/prepare-downloads.py with --runtime-url-base.');
  }
  return manifest;
}

// Desktop installers carry release pins and any unhosted runtime. Browser distributions can also carry full offline ZIPs.
export function modelMediaFiles(pack, desktop) {
  if (pack.parts) return pack.parts.filter(part => part.kind === 'runtime' && !(desktop && part.url));
  return desktop && pack.url ? [] : [pack];
}

async function run(command, args, options = {}) {
  await new Promise((done, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', windowsHide: true, shell: false, ...options });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? done() : reject(new Error(`${basename(command)} failed (${signal ?? code}).`)));
  });
}

export async function cachedArchive(cache, resource) {
  await mkdir(cache, { recursive: true });
  const archive = join(cache, basename(new URL(resource.url).pathname));
  const check = async path => {
    if ((await stat(path)).size !== resource.bytes || await sha256(path) !== resource.sha256) {
      throw new Error(`Archive checksum/size mismatch: ${basename(archive)}. Cached bytes are not trusted; remove that archive and retry.`);
    }
  };
  if (await exists(archive)) {
    await check(archive);
    return archive;
  }
  const temporary = `${archive}.${randomUUID()}.download`;
  try {
    console.log(`Downloading ${basename(archive)}`);
    const response = await fetch(resource.url, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}): ${resource.url}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { flags: 'wx' }));
    await check(temporary);
    await rename(temporary, archive);
    return archive;
  } finally { await rm(temporary, { force: true }); }
}

async function moveStagedDirectory(from, to, privateDestination = false) {
  const deadline = Date.now() + 4000;
  for (;;) {
    try { await rename(from, to); return; }
    catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || await exists(to)) throw error;
      if (Date.now() >= deadline) {
        // A scanner can retain unpacked executables. Only private staging paths can be copied incrementally.
        if (!privateDestination) throw error;
        await cp(from, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
        return;
      }
      await delay(200);
    }
  }
}

// Only authenticated-by-pinned-digest archives reach the system extractor.
// tar and unzip preserve package symlinks; no dereferencing copy is involved.
export async function unpackArchive(archive, resource, destination) {
  const scratch = await mkdtemp(join(dirname(destination), '.unpack-'));
  try {
    if (archive.endsWith('.zip') && process.platform !== 'win32') {
      await run('unzip', ['-q', archive, '-d', scratch]);
    } else {
      await run('tar', ['-xf', archive, '-C', scratch]);
    }
    const entries = await readdir(scratch);
    if (entries.length !== 1 || entries[0] !== resource.archiveRoot) throw new Error(`Unexpected archive root in ${basename(archive)}.`);
    await moveStagedDirectory(join(scratch, resource.archiveRoot), destination, true);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

export async function selectNodeRuntime(destination, executable) {
  const selected = await mkdtemp(join(dirname(destination), '.node-subset-'));
  try {
    for (const name of [executable, 'LICENSE']) {
      const source = join(destination, name);
      if (!(await lstat(source)).isFile()) throw new Error(`Expected a regular Node runtime file: ${name}`);
      await mkdir(dirname(join(selected, name)), { recursive: true });
      await cp(source, join(selected, name));
    }
    // Linux's systemd session runs under a dynamic UID and must traverse the shipped runtime.
    await chmod(selected, 0o755);
    await rm(destination, { recursive: true, force: true });
    await moveStagedDirectory(selected, destination, true);
  } finally { await rm(selected, { recursive: true, force: true }); }
}

export async function writeLaunchers(directory, platform) {
  const names = platform === 'win32-x64' ? ['xunjie.cmd']
    : platform === 'darwin-arm64' ? ['xunjie', '循阶.command'] : ['xunjie'];
  const script = platform === 'win32-x64'
    ? '@echo off\r\nsetlocal DisableDelayedExpansion\r\nset NODE_OPTIONS=\r\nset NODE_PATH=\r\nif "%~1"=="" goto default_launch\r\n"%~dp0resources\\node\\node.exe" "%~dp0app\\cli.js" %*\r\nexit /b %errorlevel%\r\n:default_launch\r\n"%~dp0resources\\node\\node.exe" "%~dp0app\\cli.js" launch\r\nexit /b %errorlevel%\r\n'
    : '#!/bin/sh\nset -eu\nunset NODE_OPTIONS NODE_PATH\nBASE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nif [ "$#" -eq 0 ]; then set -- launch; fi\nexec "$BASE/resources/node/bin/node" "$BASE/app/cli.js" "$@"\n';
  for (const name of names) {
    await writeFile(join(directory, name), script);
    if (platform !== 'win32-x64') await chmod(join(directory, name), 0o755);
  }
  return names;
}

// The OCR worker is independently distributed. This also checks files copied after JS bundling.
const ocrPayload = /(?:^|\/)(?:xunjie-ocr-[^/]+\.zip|PP[-_]OCR[^/]*\.onnx|(?:onnxruntime|opencv|cv2)[^/]*\.(?:dll|pyd|so|dylib))$/i;
const pythonRuntime = /(?:^|\/)python(?:w?\.exe|\d+t?\.dll|\d+\.zip)$/i;
export function assertOcrFreeFiles(names, verifiedPostgresPython = new Set()) {
  for (const name of names) {
    if (ocrPayload.test(slash(name)) || pythonRuntime.test(slash(name)) && !verifiedPostgresPython.has(slash(name)) || /(?:^|\/)(?:components\/ocr|site-packages\/(?:rapidocr|onnxruntime|cv2))(?:\/|$)/i.test(slash(name)))
      throw new Error('Offline OCR payload in main product: ' + name);
  }
}

export function assertProductionGraph(metafile, sourceRoot = root, platform = `${process.platform}-${process.arch}`) {
  for (const input of Object.keys(metafile.inputs)) {
    const path = slash(isAbsolute(input) ? relative(sourceRoot, input) : input);
    if (path.startsWith('product-node-only:')) continue;
    if (platform !== 'win32-x64' && /^packages\/product-runtime\/src\/(?:ocr-component\/|learning-http\/ocr-http\.)/.test(path))
      throw new Error(`Windows OCR code in ${platform} product bundle: ${path}`);
    if (ocrPayload.test(path) || pythonRuntime.test(path) || /(?:^|\/)(?:tools\/ocr-component|node_modules\/(?:tesseract\.js(?:-core)?|onnxruntime-(?:node|web)|rapidocr))(?:\/|$)/i.test(path))
      throw new Error('Offline OCR payload in product graph: ' + path);
    if (/^packages\/agents\/src\/(?:runtime\/|transport\/service\.[cm]?ts$)/.test(path)) {
      throw new Error(`Retired Agent dependency in product bundle: ${path}`);
    }
    if (forbidden.test(path) || /(?:^|\/)pg-native(?:\/|$)|node_modules\/pg\/lib\/native(?:\/|\.)/.test(path)) {
      throw new Error(`Non-production dependency in product bundle: ${path}`);
    }
    if (!path.startsWith('packages/ui/src/course-component/') && !/^(?:(?:(?:apps\/local-runtime|packages\/(?:product-runtime|contracts|storage|learning-space|agent-runtime|agents|model-gateway))\/)?node_modules\/|apps\/local-runtime\/src\/|packages\/(?:product-runtime|storage|learning-space|agent-runtime|agents|model-gateway)\/src\/|packages\/contracts\/(?:src|dist)\/)/.test(path)) {
      throw new Error(`Dependency outside the product production graph: ${path}`);
    }
  }
  for (const output of Object.values(metafile.outputs)) {
    for (const item of output.imports) {
      if (item.external && !builtin.has(item.path) && !stagedExternals.has(item.path)) throw new Error(`Unbundled product dependency: ${item.path}`);
    }
  }
}

async function assertNoWorkspacePath(path) {
  const text = await readFile(path, 'utf8');
  const variants = [root, root.replaceAll('\\', '/'), JSON.stringify(root).slice(1, -1), pathToFileURL(root).href];
  if (variants.some(value => text.includes(value))) throw new Error(`Workspace absolute path leaked into ${basename(path)}.`);
}

export const projectLicenseFiles = ['LICENSE', 'NOTICE', 'LICENSING.md', 'THIRD_PARTY_NOTICES.md', 'TRADEMARKS.md', 'LICENSES/CC-BY-4.0.txt'];

export async function copyProjectLicenses(app) {
  const target = join(app, 'licenses', 'xunjie');
  await mkdir(target, { recursive: true });
  for (const name of projectLicenseFiles) {
    const source = join(root, name);
    if (!(await lstat(source)).isFile()) throw new Error(`Missing project license file: ${name}`);
    await mkdir(dirname(join(target, name)), { recursive: true });
    await cp(source, join(target, name));
  }
  return projectLicenseFiles.map(name => `licenses/xunjie/${name}`);
}

async function productionPackageDirectories() {
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  return Object.entries(lock.packages ?? {})
    .filter(([key, entry]) => key.startsWith('node_modules/') && !entry.dev && !entry.link)
    .map(([key]) => join(root, key))
    .filter(directory => existsSync(directory));
}

async function licenseFiles(directory, prefix = '') {
  const files = [];
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      files.push(...await licenseFiles(join(directory, entry.name), `${name}/`));
    } else if (/^(?:licen[cs]e|copying|notice)(?:[._-]|$)/i.test(entry.name)) {
      files.push({ path: join(directory, entry.name), name });
    }
  }
  return files;
}

async function bundledLicenses(metafile, app, additionalDirectories = [], projectNotices = []) {
  const packages = new Map();
  for (const directory of additionalDirectories) {
    const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    packages.set(`${pkg.name}@${pkg.version}`, { directory, pkg });
  }
  for (const input of Object.keys(metafile.inputs)) {
    if (!slash(input).includes('node_modules/')) continue;
    let current = dirname(resolve(root, input));
    while (current !== root && current !== dirname(current)) {
      if (await exists(join(current, 'package.json'))) {
        const pkg = JSON.parse(await readFile(join(current, 'package.json'), 'utf8'));
        // Some packages have nested { "type": "module" } markers; keep
        // walking to the actual named package before collecting its notices.
        if (typeof pkg.name === 'string' && typeof pkg.version === 'string') {
          packages.set(`${pkg.name}@${pkg.version}`, { directory: current, pkg });
          break;
        }
      }
      current = dirname(current);
    }
  }
  const records = [];
  if (projectNotices.length) records.push({
    name: '@xunjie/workspace', version: '0.0.0', license: 'Apache-2.0', notices: projectNotices,
  });
  for (const [id, { directory, pkg }] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
    const notices = (await licenseFiles(directory)).map(file => file.name);
    const target = join(app, 'licenses', id.replaceAll('/', '+'));
    await mkdir(target, { recursive: true });
    for (const name of notices) {
      await mkdir(dirname(join(target, name)), { recursive: true });
      await cp(join(directory, name), join(target, name), { recursive: true, dereference: false, verbatimSymlinks: true });
    }
    await cp(join(directory, 'package.json'), join(target, 'package.json'));
    if (notices.length === 0) {
      for (const name of (await readdir(directory)).filter(name => /^readme(?:\.|$)/i.test(name))) {
        await cp(join(directory, name), join(target, name));
      }
      // Apache-2.0 packages sometimes omit their own LICENSE file. The license
      // text is identical to the repository copy, so ship that canonical text.
      if (pkg.license === 'Apache-2.0' && existsSync(join(root, 'LICENSE'))) {
        await cp(join(root, 'LICENSE'), join(target, 'LICENSE'));
        notices.push('LICENSE');
      }
    }
    const recordedNotices = notices.map(name => slash(relative(app, join(target, name))));
    const readmeRetained = notices.length === 0 && recordedNotices.some(name => /readme/i.test(name));
    const nativeCanvas = pkg.name.startsWith('@napi-rs/canvas-');
    if (nativeCanvas) recordedNotices.push('licenses/@napi-rs+canvas@1.1.0/LICENSE',
      ...['NOTICE-PDF.txt', 'NOTICE-canvas-rust-1.1.0.txt', 'NOTICE-canvas-skia-1.1.0.txt'].map(name => `licenses/pdf-native/${name}`));
    records.push({ name: pkg.name, version: pkg.version, license: pkg.license ?? 'NOASSERTION', notices: recordedNotices,
      ...(notices.length === 0 ? { licenseTextStatus: 'upstream-package-has-no-license-file', readmeRetained } : {}),
      ...(nativeCanvas ? { sbom: slash(relative(app, join(directory, 'sbom.cdx.json'))) } : {}) });
  }
  await json(join(app, 'licenses.json'), records);
  return records;
}

// Select native npm bytes by the distribution target, never by the build host.
// Cross-packaging only downloads a root-lock-pinned tarball; end users need no npm.
async function canvasArchive(platform, cache) {
  const targets = { 'darwin-arm64': 'darwin-arm64', 'win32-x64': 'win32-x64-msvc', 'linux-x64': 'linux-x64-gnu' };
  const target = targets[platform];
  if (!target) throw new Error(`Unsupported PDF native platform: ${platform}`);
  const name = `@napi-rs/canvas-${target}`;
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  const spec = lock.packages[`node_modules/${name}`];
  if (spec?.version !== '1.1.0' || !spec.integrity?.startsWith('sha512-') || !spec.resolved?.startsWith('https://registry.npmjs.org/')) {
    throw new Error(`Missing pinned ${name}@1.1.0 npm archive.`);
  }
  await mkdir(cache, { recursive: true });
  const archive = join(cache, `canvas-${target}-1.1.0.tgz`);
  const verify = async path => {
    const hash = createHash('sha512');
    let bytes = 0;
    for await (const chunk of createReadStream(path)) {
      bytes += chunk.length;
      if (bytes > 64 * 1024 * 1024) throw new Error('Canvas npm archive exceeds 64 MiB.');
      hash.update(chunk);
    }
    if (`sha512-${hash.digest('base64')}` !== spec.integrity) throw new Error(`Canvas archive integrity mismatch: ${name}`);
  };
  if (await exists(archive)) await verify(archive);
  else {
    const temporary = `${archive}.${randomUUID()}.download`;
    try {
      const response = await fetch(spec.resolved, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok || !response.body) throw new Error(`Canvas archive download failed: ${response.status}`);
      let bytes = 0;
      const bounded = async function* () {
        for await (const chunk of response.body) {
          bytes += chunk.byteLength;
          if (bytes > 64 * 1024 * 1024) throw new Error('Canvas npm archive exceeds 64 MiB.');
          yield chunk;
        }
      };
      await pipeline(Readable.from(bounded()), createWriteStream(temporary, { flags: 'wx' }));
      await verify(temporary);
      await rename(temporary, archive);
    } finally { await rm(temporary, { force: true }); }
  }
  return { name, archive, target, integrity: spec.integrity };
}

export async function stagePdfRuntime(app, platform, cache = join(homedir(), '.cache/xunjie-product-runtime')) {
  const require = createRequire(join(root, 'packages/learning-space/package.json'));
  const directories = [];
  for (const [name, version, files] of [
    ['pdfjs-dist', '6.5.438', ['package.json', 'LICENSE', 'legacy/build/pdf.mjs', 'legacy/build/pdf.worker.mjs',
      'cmaps', 'standard_fonts', 'wasm', 'iccs']],
    ['@napi-rs/canvas', '1.1.0', ['package.json', 'LICENSE', 'index.js', 'js-binding.js', 'geometry.js', 'load-image.js']],
  ]) {
    const source = dirname(require.resolve(`${name}/package.json`));
    const metadata = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
    if (metadata.version !== version) throw new Error(`Expected ${name}@${version}.`);
    const destination = join(app, 'node_modules', name);
    for (const file of files) {
      await mkdir(dirname(join(destination, file)), { recursive: true });
      await cp(join(source, file), join(destination, file), { recursive: true, dereference: false, verbatimSymlinks: true });
    }
    directories.push(destination);
  }
  const native = await canvasArchive(platform, cache);
  const scratch = await mkdtemp(join(dirname(app), '.pdf-native-'));
  const destination = join(app, 'node_modules', native.name);
  try {
    await run('tar', ['-xf', native.archive, '-C', scratch]);
    const metadata = JSON.parse(await readFile(join(scratch, 'package/package.json'), 'utf8'));
    if (metadata.name !== native.name || metadata.version !== '1.1.0') throw new Error('Canvas native package identity mismatch.');
    await cp(join(scratch, 'package'), destination, { recursive: true, dereference: false });
    await stat(join(destination, `skia.${native.target}.node`));
  } finally { await rm(scratch, { recursive: true, force: true }); }
  directories.push(destination);
  await cp(join(root, 'scripts/pdf-licenses'), join(app, 'licenses/pdf-native'), { recursive: true });
  await json(join(app, 'pdf-runtime.json'), { engine: 'pdfjs-dist@6.5.438/@napi-rs/canvas@1.1.0', platform,
    nativePackage: native.name, nativeIntegrity: native.integrity, licenses: 'licenses/pdf-native',
    resources: ['cmaps', 'standard_fonts', 'wasm', 'iccs'], worker: 'pdf-engine-worker.js' });
  return directories;
}

// Follow public exports rather than assuming a subpath is a same-named source file.
async function workspaceSource(sourceRoot, specifier) {
  const [, name, ...parts] = specifier.split('/');
  const directory = join(sourceRoot, 'packages', name);
  const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
  const subpath = parts.length ? `./${parts.join('/')}` : '.';
  const exports = metadata.exports;
  const entries = exports && typeof exports === 'object' && !Array.isArray(exports)
    && Object.keys(exports).some(key => key.startsWith('.')) ? exports : { '.': exports };
  let target = entries[subpath], replacement;
  if (!Object.hasOwn(entries, subpath)) {
    const patterns = Object.keys(entries).filter(key => key.includes('*')).sort((a, b) =>
      b.indexOf('*') - a.indexOf('*') || b.length - a.length);
    for (const key of patterns) {
      const [before, after] = key.split('*');
      if (subpath.startsWith(before) && subpath.endsWith(after) && subpath.length >= before.length + after.length) {
        replacement = subpath.slice(before.length, subpath.length - after.length);
        target = entries[key]; break;
      }
    }
  }
  const runtimeTarget = value => {
    if (typeof value === 'string' || value == null) return value;
    if (Array.isArray(value)) return value.map(runtimeTarget).find(item => item != null);
    for (const [condition, entry] of Object.entries(value)) {
      if (['node', 'import', 'default'].includes(condition)) {
        const selected = runtimeTarget(entry);
        if (selected !== undefined) return selected;
      }
    }
  };
  target = runtimeTarget(target);
  if (typeof target !== 'string') throw new Error(`No runtime export for ${specifier}`);
  if (replacement !== undefined) target = target.replaceAll('*', replacement);
  if (!/^\.\/dist\/.+\.(?:js|mjs|cjs)$/.test(target) || target.split('/').includes('..')) {
    throw new Error(`Unsupported source export for ${specifier}: ${target}`);
  }
  return join(directory, target.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts').replace(/\.mjs$/, '.mts').replace(/\.cjs$/, '.cts'));
}

function packagedOcrUrl(value) {
  if (!value) return undefined;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('A packaged OCR release requires a stable HTTPS URL without credentials, query or fragment.');
  return url.href;
}

/** Verify the configured origin with the student's download and integrity checks before embedding it. */
export async function verifyPublishedOcr(value, release = winX64OcrRelease) {
  const configured = value ?? windowsOcrDownloadUrl(release);
  const url = packagedOcrUrl(configured);
  const assembly = configured === undefined ? release.assembly : undefined;
  const pin = { version: release.version, protocolVersion: release.protocolVersion, archiveBytes: release.archiveBytes, sha256: release.sha256 };
  if (!url && !assembly) return { ...pin, delivery: 'offline-import' };
  const directory = await mkdtemp(join(tmpdir(), 'xunjie-ocr-release-'));
  try {
    const archive = join(directory, 'component.zip');
    const args = [archive, pin.archiveBytes, 0, async () => {}, AbortSignal.timeout(20 * 60_000)];
    if (assembly) await assembleArchive(assembly, ...args);
    else await downloadArchive(url, ...args);
    await validateArchive(archive, pin.archiveBytes, pin.sha256);
    return assembly ? { ...pin, delivery: 'verified-assembly' } : { ...pin, delivery: 'verified-download', url };
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

/** Bundle the production source graph without downloading platform resources. */
export async function bundleApplication(app, { sourceRoot = root, platform = `${process.platform}-${process.arch}`, entryPoints = {
  cli: 'apps/local-runtime/src/cli.ts', daemon: 'packages/product-runtime/src/daemon.ts',
  'product-runtime': 'packages/product-runtime/src/index.ts',
  'pdf-engine-worker': 'packages/learning-space/src/pdf-engine/pdf-engine-worker.ts',
} } = {}) {
  sourceRoot = await realpath(sourceRoot);
  const includeOcr = platform === 'win32-x64';
  const configuredOcr = includeOcr ? windowsOcrDownloadUrl() : undefined;
  const sourceUrl = configuredOcr === undefined ? undefined : packagedOcrUrl(configuredOcr) ?? '';
  const { build } = await import('esbuild');
  const result = await build({
    absWorkingDir: sourceRoot, entryPoints,
    outdir: app, bundle: true, splitting: false, platform: 'node', target: 'node24', format: 'esm',
    packages: 'bundle', external: [...builtin, ...stagedExternals], sourcemap: false, metafile: true, write: true,
    legalComments: 'eof', logLevel: 'warning',
    banner: { js: "import { createRequire as __productCreateRequire } from 'node:module'; import { fileURLToPath as __productFileURLToPath } from 'node:url'; import { dirname as __productDirname } from 'node:path'; const require = __productCreateRequire(import.meta.url); const __filename = __productFileURLToPath(import.meta.url); const __dirname = __productDirname(__filename);" },
    define: { XUNJIE_PACKAGED_APPLICATION: 'true', 'process.env.NODE_PG_FORCE_NATIVE': 'undefined',
      'process.env.XUNJIE_BUNDLED_OCR': JSON.stringify(includeOcr ? '1' : '0'),
      'process.env.XUNJIE_OCR_RELEASE_URL': sourceUrl === undefined ? 'undefined' : JSON.stringify(sourceUrl) },
    plugins: [{
      name: 'product-production-only',
      setup(plugin) {
        plugin.onLoad({ filter: /[\\/]course-component[\\/]title-font\.mjs$/ }, async ({ path }) => ({
          loader: 'js', contents: 'export default ' + JSON.stringify(await readFile(join(dirname(path), '../assets/fonts/lxgw-wenkai-regular.woff2'), 'base64')),
        }));
        plugin.onLoad({ filter: /[\\/]course-component[\\/]controls-node\.mjs$/ }, async ({ path }) => ({
          loader: 'js', contents: 'export const tokensCss = ' + JSON.stringify(await readFile(join(dirname(path), '../styles/tokens.css'), 'utf8')) + '; export default ' + JSON.stringify(await readFile(join(dirname(path), 'controls.css'), 'utf8')),
        }));
        plugin.onResolve({ filter: /^@xunjie\/(?:contracts|storage|learning-space|product-runtime|agent-runtime|agents|model-gateway)(?:\/.*)?$/ }, async args => {
          try { return { path: await workspaceSource(sourceRoot, args.path) }; }
          catch (error) { return { errors: [{ text: error.message }] }; }
        });
        // pg's optional native getter must keep its MODULE_NOT_FOUND semantics,
        // without resolving either libpq bindings or the Cloudflare-only SDK.
        plugin.onResolve({ filter: /^\.\/native$/ }, args => slash(args.importer).endsWith('/pg/lib/index.js')
          ? { path: 'native-unavailable', namespace: 'product-node-only' } : undefined);
        plugin.onResolve({ filter: /^pg-native$/ }, () => ({ errors: [{ text: 'pg-native is forbidden in the product distribution.' }] }));
        // ws probes these native accelerators inside try/catch; keep the fallback path without shipping them.
        plugin.onResolve({ filter: /^(?:bufferutil|utf-8-validate|kerberos)$/ }, () => ({ path: 'ws-optional-unavailable', namespace: 'product-node-only' }));
        plugin.onResolve({ filter: /^pg-cloudflare$/ }, () => ({ path: 'worker-unavailable', namespace: 'product-node-only' }));
        // debug falls back to its built-in palette when this optional peer is absent.
        plugin.onResolve({ filter: /^supports-color$/ }, args => slash(args.importer).endsWith('/debug/src/node.js')
          ? { path: 'debug-color-unavailable', namespace: 'product-node-only' } : undefined);
        plugin.onLoad({ filter: /^debug-color-unavailable$/, namespace: 'product-node-only' }, () => ({
          loader: 'js', contents: 'module.exports = false;',
        }));
        plugin.onLoad({ filter: /^(?:native|worker|ws-optional)-unavailable$/, namespace: 'product-node-only' }, () => ({
          loader: 'js', contents: 'throw Object.assign(new Error("This product uses the Node.js PostgreSQL driver only."), { code: "MODULE_NOT_FOUND" });',
        }));
      },
    }],
  });
  assertProductionGraph(result.metafile, sourceRoot, platform);
  return result;
}

/**
 * Files the win32-x64 command path never loads. MXC spawn uses
 * `bin/x64/mxc_ffi.dll` through koffi. That library names `wxc-exec.exe`,
 * `wslcsdk.dll`, and the WSL and Windows Sandbox helpers, so those stay.
 * Older Windows uses `vendor/srt-win/x64/srt-win.exe`. `node-pty` loads only
 * when something asks for a terminal, which this tool does not.
 */
export const commandSandboxUnusedPaths = [
  '@microsoft/mxc-sdk/bin/arm64',
  '@microsoft/mxc-sdk/bin/x64/libmxc_ffi.so',
  '@microsoft/mxc-sdk/bin/x64/lxc-exec',
  '@microsoft/mxc-sdk/bin/x64/unix-test-proxy',
  '@microsoft/mxc-sdk/bin/x64/mxc-diagnostic-console.exe',
  '@microsoft/mxc-sdk/bin/x64/wxc-test-proxy.exe',
  '@anthropic-ai/sandbox-runtime/vendor/seccomp',
  '@anthropic-ai/sandbox-runtime/vendor/srt-win/arm64',
  'node-pty',
];

const unusedSandboxSuffix = /\.(?:map|pdb|d\.ts|spdx\.json)$/i;

async function removeUnusedSandboxSuffixes(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await removeUnusedSandboxSuffixes(path);
    else if (unusedSandboxSuffix.test(entry.name)) await rm(path, { force: true });
  }
}

export async function pruneCommandSandbox(nodeModulesDir, packageDirectories) {
  for (const relativePath of commandSandboxUnusedPaths) {
    await rm(join(nodeModulesDir, relativePath), { recursive: true, force: true });
  }
  for (const directory of packageDirectories) {
    if (await exists(directory)) await removeUnusedSandboxSuffixes(directory);
  }
}

// GHSA-mrhx-c7xc-m3w5 was fixed in the v4 core. Sandbox 0.0.83 uses
// zod/v3 for both its config and decider. Keep that API, but never ship
// the old second package (which also contains an affected v4 core).
// The v3 API does not gain v4 size checks. command-windows.ts constructs
// the policy internally, without the SDK config loader or a decider endpoint.
export async function checkCommandSandboxZod(nodeModules) {
  const sdk = createRequire(join(nodeModules, '@anthropic-ai/sandbox-runtime/package.json'));
  const manifest = await realpath(join(nodeModules, 'zod/package.json'));
  const { version } = JSON.parse(await readFile(manifest, 'utf8'));
  const { dependencies } = JSON.parse(await readFile(join(root, 'scripts/command-sandbox/package.json'), 'utf8'));
  if (version !== dependencies.zod || sdk.resolve('zod/package.json') !== manifest
      || sdk.resolve('zod/v3') !== createRequire(manifest).resolve('zod/v3')) {
    throw new Error(`Expected the Windows sandbox to resolve zod/v3 from shared zod@${dependencies.zod}.`);
  }
}

/** Windows command sandbox stays a real package so its native broker and MXC loader keep their own paths. */
export async function stageCommandSandbox(app, platform) {
  if (platform !== 'win32-x64') return [];
  const staging = await mkdtemp(join(tmpdir(), 'xj-command-sandbox-'));
  try {
    // This is a separate npm root. Workspace overrides do not apply here.
    for (const file of ['package.json', 'package-lock.json']) {
      await cp(join(root, 'scripts/command-sandbox', file), join(staging, file));
    }
    // koffi's install script rebuilds for the machine running the package step.
    // The Windows binary is the optional prebuild; compiling it here fails on macOS.
    const command = await npmCommand(['ci', '--omit=dev', '--include=optional', '--ignore-scripts', '--os=win32', '--cpu=x64', '--prefix', staging]);
    if (!command) throw new Error('打包 Windows 命令沙箱需要 npm。');
    await run(command[0], command[1], { cwd: staging });
    const installed = join(staging, 'node_modules');
    const destination = join(app, 'node_modules');
    await mkdir(destination, { recursive: true });
    const copied = [];
    for (const entry of await readdir(installed, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const { name } = entry;
      await cp(join(installed, name), join(destination, name), { recursive: true, dereference: true });
      if (name.startsWith('@')) {
        for (const inner of await readdir(join(installed, name))) copied.push(join(destination, name, inner));
      } else copied.push(join(destination, name));
    }
    await pruneCommandSandbox(destination, copied);
    await checkCommandSandboxZod(destination);
    const packages = [];
    for (const directory of copied) {
      if (await exists(directory)) packages.push(directory);
    }
    await stat(join(destination, '@anthropic-ai', 'sandbox-runtime', 'package.json'));
    await stat(join(destination, '@anthropic-ai', 'sandbox-runtime', 'vendor', 'srt-win', 'x64', 'srt-win.exe'));
    await stat(join(destination, '@microsoft', 'mxc-sdk', 'package.json'));
    await stat(join(destination, '@koromix', 'koffi-win32-x64', 'win32_x64', 'koffi.node'));
    return packages;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function buildApplication(app, platform = `${process.platform}-${process.arch}`, cache) {
  const require = createRequire(join(root, 'packages/product-runtime/package.json'));
  const driver = JSON.parse(await readFile(require.resolve('pg/package.json'), 'utf8'));
  if (driver.version !== '8.16.3') throw new Error(`Expected pg 8.16.3; found ${driver.version}. Run npm ci first.`);
  await run(process.execPath, [join(root, 'scripts/build.mjs'), 'publication-preview']);
  const result = await bundleApplication(app, { platform });
  await cp(join(root, 'plugins/teacher-task-design'), join(app, 'builtin-plugins/teacher-task-design'), { recursive: true });
  for (const name of ['cli.js', 'daemon.js', 'product-runtime.js', 'pdf-engine-worker.js']) await assertNoWorkspacePath(join(app, name));
  const recordedMetafile = { ...result.metafile, outputs: Object.fromEntries(
    Object.entries(result.metafile.outputs).map(([path, details]) => [`app/${slash(relative(app, resolve(root, path)))}`, details]),
  ) };
  await json(join(app, 'metafile.json'), recordedMetafile);
  await assertNoWorkspacePath(join(app, 'metafile.json'));
  await cp(join(root, 'packages/learning-space/.cache/publication-preview'), join(app, 'publication-preview'), { recursive: true });
  const vendor = 'components/material-annotation/vendor';
  await mkdir(join(app, vendor), { recursive: true });
  for (const file of ['mark.min.js', 'LICENSE-mark.js']) await cp(join(root, vendor, file), join(app, vendor, file));
  const pdfDirectories = await stagePdfRuntime(app, platform, cache);
  const commandSandboxDirectories = await stageCommandSandbox(app, platform);
  // Playwright resolves its protocol data and browser launcher relative to its own package.
  // Only the driver ships here. The authoring tool opens the teacher's installed Chrome.
  const browserDriver = dirname(require.resolve('playwright-core/package.json'));
  await cp(browserDriver, join(app, 'node_modules/playwright-core'), { recursive: true });
  const productionDirectories = await productionPackageDirectories();
  const projectLicenses = await copyProjectLicenses(app);
  return { driverVersion: driver.version,
    dependencies: await bundledLicenses(result.metafile, app, [...productionDirectories, ...pdfDirectories, ...commandSandboxDirectories], projectLicenses),
    projectLicenses, pdfRuntime: 'app/pdf-runtime.json' };
}

async function walk(directory, prefix = '') {
  const files = [];
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    const name = prefix + entry.name;
    if (entry.isDirectory()) files.push(...await walk(path, `${name}/`));
    else files.push({ path, name, symlink: entry.isSymbolicLink() });
  }
  return files;
}

async function resourceRecord(id, specification, asset, destination, tools) {
  for (const name of specification.license.preserve) {
    if (!await exists(join(destination, name))) throw new Error(`Missing ${id} license/build record: ${name}`);
  }
  const entryHashes = {};
  for (const tool of tools) {
    const entry = join(destination, tool);
    if (!await exists(entry)) throw new Error(`Missing bundled ${id} tool: ${tool}`);
    entryHashes[tool] = await sha256(entry);
  }
  return {
    id, version: specification.version, ...(specification.distributionVersion ? { distributionVersion: specification.distributionVersion } : {}),
    distribution: id === 'node'
      ? { mode: 'controlled-subset', retainedFiles: [asset.executable, 'LICENSE'], upstreamArchiveVerifiedInFull: true, retainedFileContentsModified: false }
      : { mode: 'complete-upstream-archive' },
    source: specification.source, license: specification.license, archive: {
      filename: basename(new URL(asset.url).pathname), url: asset.url, sha256: asset.sha256, bytes: asset.bytes,
      sha256Source: specification.sha256Source ?? `${asset.url}.sha256`,
      ...(id === 'postgres' ? { manifestSource: `${asset.url}.manifest.json`, sbomSource: `${asset.url}.spdx.json` } : {}),
      archiveRoot: asset.archiveRoot,
    },
    target: asset.target, entryHashes,
  };
}

/**
 * npm.cmd cannot be spawned without a shell on Windows, and every extra shell
 * layer re-quotes passthrough arguments (see normalizePassthroughArgs in
 * scripts/build.mjs, which strips the layer npm adds). Prefer the CLI entry
 * point on every platform so npm arguments survive as separate argv entries.
 * Returns undefined when only the shell wrapper is available.
 */
export async function npmCommand(args, { execPath = process.env.npm_execpath, platform = process.platform } = {}) {
  if (execPath && /\.[cm]?js$/i.test(execPath)) return [process.execPath, [execPath, ...args]];
  if (execPath && /\.(?:cmd|bat)$/i.test(execPath)) {
    const cli = join(dirname(execPath), 'node_modules/npm/bin/npm-cli.js');
    if (await exists(cli)) return [process.execPath, [cli, ...args]];
  }
  return platform === 'win32' ? undefined : ['npm', args];
}

export async function packageProduct(options) {
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  const platform = options.platform ?? `${process.platform}-${process.arch}`;
  const profile = options.profile ?? 'full';
  const entry = options.entry ?? 'browser';
  if (!['browser', 'desktop'].includes(entry)) throw new Error('Entry must be browser or desktop.');
  const postgresVersion = options['postgres-version'] ?? catalog.postgres.version;
  const postgres = postgresVersion === catalog.postgres.version ? catalog.postgres
    : Object.hasOwn(catalog.postgresVersions ?? {}, postgresVersion) ? catalog.postgresVersions[postgresVersion] : undefined;
  const packagedVersions = [catalog.postgres.version, ...Object.keys(catalog.postgresVersions ?? {})];
  if (!postgres) throw new Error(`PostgreSQL version must be one of ${packagedVersions.join(', ')}.`);
  if (!Object.hasOwn(catalog.platforms, platform)) throw new Error(`Unsupported platform: ${platform}`);
  if (!['full', 'remote'].includes(profile)) throw new Error('Profile must be full or remote.');
  const cache = resolve(options.cache ?? join(homedir(), '.cache/xunjie-product-runtime'));
  const out = resolve(options.out ?? join(root, `dist/product-${platform}${postgresVersion === catalog.postgres.version ? '' : `-pg${postgresVersion}`}`));
  // Never delete arbitrary output paths, another agent's package, or a previous candidate.
  if (await exists(out)) throw new Error(`Output already exists; choose a new --out: ${out}`);
  const windowsFull = platform === 'win32-x64' && profile === 'full';
  const desktopModels = windowsFull && entry === 'desktop';
  const media = resolve(options['local-models'] ?? join(root, '.local-models/distribution'));
  const modelManifest = join(media, 'catalog.json');
  if (desktopModels && !await exists(modelManifest)) {
    throw new Error('Missing Windows model catalog. Supply --local-models DIR or prepare .local-models/distribution.');
  }
  const ocrComponent = platform === 'win32-x64' ? await verifyPublishedOcr() : undefined;
  await mkdir(dirname(out), { recursive: true });
  const staging = await mkdtemp(join(dirname(out), '.product-'));
  try {
    // Each package owns its web output; never reuse or empty the shared Vite directory.
    const web = join(staging, 'web');
    const webEnv = { ...process.env, XUNJIE_PRODUCT_PLATFORM: platform };
    const webArgs = ['run', 'build:runtime', '--workspace', '@xunjie/web', '--', '--outDir', web];
    const command = await npmCommand(webArgs);
    if (command) await run(...command, { env: webEnv });
    else // Keep command text fixed and pass the absolute output path through a quoted env reference.
      await run(process.env.ComSpec || 'cmd.exe', ['/d', '/v:off', '/s', '/c', 'npm.cmd run build:runtime --workspace @xunjie/web -- --outDir "%XUNJIE_PRODUCT_WEB_OUT%"'], {
        env: { ...webEnv, XUNJIE_PRODUCT_WEB_OUT: web },
      });
    if (!await exists(join(web, 'index.html'))) throw new Error('Runtime web build did not produce index.html.');
    await run(process.execPath, [join(root, 'scripts/build-personal-home.mjs'), join(staging, 'dist-home')]);
    await mkdir(join(staging, 'resources'), { recursive: true });
    const specifications = [['node', catalog.node], ...(profile === 'full' ? [['postgres', postgres]] : [])];
    const archives = await Promise.all(specifications.map(async ([id, spec]) => ({ id, spec, asset: spec.platforms[platform], archive: await cachedArchive(cache, spec.platforms[platform]) })));
    const resources = [];
    const postgresPython = new Map();
    for (const { id, spec, asset, archive } of archives) {
      const destination = join(staging, 'resources', id);
      await unpackArchive(archive, asset, destination);
      // Some pinned PostgreSQL distributions already ship PL/Python. Match those exact vendor bytes at the final gate.
      if (id === 'postgres') {
        for (const file of await walk(destination)) {
          if (pythonRuntime.test(file.name)) postgresPython.set('resources/postgres/' + file.name, await sha256(file.path));
        }
      }
      if (id === 'node') await selectNodeRuntime(destination, asset.executable);
      const tools = id === 'node' ? [asset.executable] : spec.requiredTools.map(name => `bin/${name}${platform === 'win32-x64' ? '.exe' : ''}`);
      const additions = [];
      if (id === 'postgres' && platform === 'win32-x64') {
        // These pinned executables have no embedded manifest. Windows reads the
        // adjacent manifest before starting each process, including PG children.
        // This fixes non-ASCII paths without changing upstream executable bytes
        // or the user's system code page.
        for (const name of (await readdir(join(destination, 'bin'))).filter(name => name.endsWith('.exe')).sort()) {
          const manifest = `bin/${name}.manifest`;
          await cp(join(root, 'scripts/windows-postgres.manifest'), join(destination, manifest));
          additions.push(manifest);
        }
      }
      const record = await resourceRecord(id, spec, asset, destination, [...tools, ...additions]);
      if (additions.length) record.distribution = { ...record.distribution, additionalFiles: additions,
        upstreamFileContentsModified: false, windowsProcessCodePage: 'UTF-8',
        manifestSource: 'https://learn.microsoft.com/en-us/windows/apps/design/globalizing/use-utf8-code-page' };
      resources.push(record);
    }
    const application = await buildApplication(join(staging, 'app'), platform, cache);
    const windowsPrerequisitePath = platform === 'win32-x64' && profile === 'full'
      ? 'resources/prerequisites/windows-vc.ps1' : undefined;
    if (windowsPrerequisitePath) {
      const helperSource = await readFile(join(root, 'scripts/windows-prereq-prepare.ps1'), 'utf8');
      for (const value of [catalog.windowsPrerequisite.version, catalog.windowsPrerequisite.url,
        catalog.windowsPrerequisite.sha256, String(catalog.windowsPrerequisite.bytes)]) {
        if (!helperSource.includes(value)) throw new Error('Windows prerequisite helper/catalog pins differ.');
      }
      await mkdir(dirname(join(staging, windowsPrerequisitePath)), { recursive: true });
      await cp(join(root, 'scripts/windows-prereq-prepare.ps1'), join(staging, windowsPrerequisitePath));
    }
    const windowsSessionHelper = windowsPrerequisitePath ? 'resources/native/windows-session.exe' : undefined;
    if (windowsSessionHelper) {
      const helper = join(staging, windowsSessionHelper);
      await mkdir(dirname(helper), { recursive: true });
      await run(process.platform === 'win32' ? 'gcc' : 'x86_64-w64-mingw32-gcc',
        ['-municode', '-O2', '-Wall', '-Wextra', '-Werror', '-static',
          join(root, 'packages/product-runtime/native/windows-session.c'), '-o', helper, '-luserenv', '-ladvapi32']);
    }
    for (const file of await walk(web)) {
      if (/\.map$/i.test(file.name)) throw new Error(`Source map in product web: ${file.name}`);
      if (/\.(?:js|json|html|css)$/i.test(file.name)) await assertNoWorkspacePath(file.path);
    }
    const entryHashes = {};
    let localModelCatalog;
    if (windowsFull && (desktopModels || options['local-models'] || await exists(modelManifest))) {
      const manifest = await readReleaseModelCatalog(modelManifest, desktopModels);
      localModelCatalog = modelCatalogPath;
      await mkdir(dirname(join(staging, localModelCatalog)), { recursive: true });
      await json(join(staging, localModelCatalog), manifest);
      entryHashes[localModelCatalog] = { sha256: await sha256(join(staging, localModelCatalog)) };
      for (const pack of manifest.profiles.flatMap(profile => modelMediaFiles(profile, desktopModels))) {
        const source = join(media, pack.sha256 + '.zip');
        if (pack.url && !await exists(source)) continue;
        const name = 'resources/local-models/' + pack.sha256 + '.zip';
        await cp(source, join(staging, name));
        if ((await stat(join(staging, name))).size !== pack.bytes || await sha256(join(staging, name)) !== pack.sha256)
          throw new Error('Invalid local model package: ' + pack.sha256);
        entryHashes[name] = { sha256: pack.sha256 };
      }
    }
    const runtimeResources = { ...(localModelCatalog ? { localModelCatalog } : {}), nodePath: `resources/node/${catalog.node.platforms[platform].executable}`, nodeVersion: catalog.node.version,
      ...(profile === 'full' ? { postgresBin: 'resources/postgres/bin', postgresVersion: postgres.version } : {}),
      ...(windowsPrerequisitePath ? { windowsPrerequisitePath } : {}),
      ...(windowsSessionHelper ? { windowsSessionHelper, windowsSessionHelperSha256: await sha256(join(staging, windowsSessionHelper)) } : {}), webRoot: 'web' };
    await json(join(staging, 'resources.json'), runtimeResources);
    await json(join(staging, 'package.json'), { name: '@xunjie/product-distribution', private: true, license: 'Apache-2.0', type: 'module' });
    const launchers = entry === 'desktop' ? [] : await writeLaunchers(staging, platform);
    if (windowsPrerequisitePath) entryHashes[windowsPrerequisitePath] = { sha256: await sha256(join(staging, windowsPrerequisitePath)) };
    if (windowsSessionHelper) entryHashes[windowsSessionHelper] = { sha256: runtimeResources.windowsSessionHelperSha256 };
    for (const directory of ['app', 'web', 'dist-home']) {
      for (const file of await walk(join(staging, directory))) entryHashes[`${directory}/${file.name}`] = file.symlink
        ? { symlink: await readlink(file.path) } : { sha256: await sha256(file.path) };
    }
    for (const name of ['resources.json', 'package.json', ...launchers]) entryHashes[name] = { sha256: await sha256(join(staging, name)) };
    await json(join(staging, 'distribution.json'), {
      formatVersion: 1, status: 'unsigned-candidate', platform, profile, entry, createdAt: new Date().toISOString(),
      os: catalog.platforms[platform].os, architecture: catalog.platforms[platform].architecture,
      signing: catalog.signing,
      ...(ocrComponent ? { ocrComponent } : {}),
      prerequisites: catalog.platforms[platform].prerequisites,
      upstreamSignature: catalog.platforms[platform].upstreamSignature.replace(`PostgreSQL ${catalog.postgres.distributionVersion}`, `PostgreSQL ${postgres.distributionVersion}`),
      resources, application, entryHashes, resourceCatalogSha256: await sha256(catalogPath),
      projectLicense: 'app/licenses/xunjie/LICENSE',
      ...(windowsPrerequisitePath ? { windowsPrerequisite: { ...catalog.windowsPrerequisite, helperPath: windowsPrerequisitePath,
        helperSha256: entryHashes[windowsPrerequisitePath].sha256, installerBundled: false } } : {}),
      postgresBackupTools: profile === 'full' ? postgres.backupTools : [],
      verification: { archiveChecksums: 'passed', productionDependencyGraph: 'passed', workspacePathsInBundles: 'absent',
        nativeProcessProbes: 'not-run', backupUpgradeProbes: 'not-run', cleanMachineAcceptance: 'cancelled-by-owner',
        productSigning: 'deferred-by-user', notarization: 'deferred-by-user', gatekeeper: 'not-run' },
    });
    for (const [name, digest] of postgresPython) {
      if (await sha256(join(staging, name)) !== digest) throw new Error('Bundled PostgreSQL interpreter changed: ' + name);
    }
    assertOcrFreeFiles((await walk(staging)).map(file => file.name), new Set(postgresPython.keys()));
    await chmod(staging, 0o755);
    await moveStagedDirectory(staging, out);
    console.log(`Unsigned product candidate: ${out}`);
    return out;
  } finally { await rm(staging, { recursive: true, force: true }); }
}

async function main() {
  const { values } = parseArgs({ strict: true, allowPositionals: false, options: {
    platform: { type: 'string' }, cache: { type: 'string' }, out: { type: 'string' },
    profile: { type: 'string' }, 'postgres-version': { type: 'string' }, 'local-models': { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('Usage: node scripts/package-product.mjs [--platform darwin-arm64|win32-x64|linux-x64] [--cache DIR] [--out DIR] [--profile full|remote] [--postgres-version 18.6|17.10|17.11] [--local-models DIR]\nDefault: current platform, ~/.cache/xunjie-product-runtime, <repo>/dist/product-<platform>, full, PostgreSQL 18.6. Non-default PG versions append -pg<version> to the default output. Archives are cached by versioned upstream filename.\nWindows full builds include .local-models/distribution when present. --local-models selects a directory containing catalog.json and offline model archives, or a catalog with pinned HTTPS downloads.\nOutput must not already exist. --help never downloads or builds. System tar (and unzip for ZIP on macOS/Linux) are build dependencies only. All outputs are unsigned candidates.');
    return;
  }
  await packageProduct(values);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`package-product: ${error.message}`); process.exitCode = 1; });
}
