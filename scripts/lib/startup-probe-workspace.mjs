import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

function within(parent, path) {
  const rel = relative(parent, path);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

async function entry(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

// Resolve existing ancestors too, so missing children of symlinks/junctions
// are checked against the real profile location.
async function canonical(path) {
  path = resolve(path);
  if (await entry(path)) return realpath(path);
  return join(await canonical(dirname(path)), basename(path));
}

function desktopPaths() {
  const home = homedir();
  const bases = process.platform === 'win32' ? [process.env.LOCALAPPDATA, join(home, 'AppData', 'Local')]
    : process.platform === 'darwin' ? [join(home, 'Library', 'Application Support')]
      : [process.env.XDG_DATA_HOME, join(home, '.local', 'share')];
  return [
    ...bases.filter(Boolean).map(base => join(base, 'XunJie')),
    process.env.XUNJIE_DESKTOP_ROOT,
  ].filter(Boolean);
}

export async function createStartupProbeWorkspace(requested) {
  const protectedPaths = (await Promise.all(desktopPaths().map(async path => [resolve(path), await canonical(path)]))).flat();
  function assertOutsideDesktop(path, requireDisjoint = false) {
    if (protectedPaths.some(profile => within(profile, path) || (requireDisjoint && within(path, profile)))) {
      throw new Error('Refusing to use an XunJie desktop data directory for the startup probe.');
    }
  }

  let workspace;
  if (requested !== undefined) {
    if (!requested.trim()) throw new Error('--root must name a new directory for this probe.');
    const target = resolve(requested);
    assertOutsideDesktop(target, true);
    const parent = await realpath(dirname(target));
    workspace = join(parent, basename(target));
    assertOutsideDesktop(workspace, true);
    try { await mkdir(workspace, { mode: 0o700 }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw new Error('--root must name a new directory; the startup probe refuses to use an existing directory.');
    }
  } else {
    const parent = await realpath(tmpdir());
    assertOutsideDesktop(parent);
    workspace = await mkdtemp(join(parent, 'xunjie-startup-probe-'));
    assertOutsideDesktop(workspace, true);
  }

  const root = join(workspace, 'environment');
  const storeParent = join(workspace, 'desktop-resources');
  const store = join(storeParent, basename(root));
  const browserProfile = join(workspace, 'electron');
  await mkdir(storeParent);
  const resets = new Set([root, store, browserProfile]);
  const identities = new Map(await Promise.all([workspace, storeParent].map(async path => [path, await lstat(path, { bigint: true })])));

  async function assertOwned(path, allowMissing = false) {
    const info = await entry(path);
    if (!info && allowMissing) return;
    const original = identities.get(path);
    if (!info?.isDirectory() || info.isSymbolicLink() || relative(path, await realpath(path)) !== ''
      || (original && (original.dev !== info.dev || original.ino !== info.ino))) {
      throw new Error('The startup probe workspace no longer points to its original directories.');
    }
  }

  async function assertReady() {
    await assertOwned(workspace);
    await assertOwned(storeParent);
    for (const path of [root, store, browserProfile]) await assertOwned(path, true);
  }

  return {
    workspace, root, store, browserProfile, assertReady,
    async reset(path) {
      if (!resets.has(path)) throw new Error('Refusing to reset a path outside the startup probe workspace.');
      await assertReady();
      await rm(path, { recursive: true, force: true });
    },
  };
}

export function startupProbeEnvironment(root) {
  // Do not forward a developer URL, a trace path, or environment overrides
  // into the product runtime being benchmarked.
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^XUNJIE_|^NODE_OPTIONS$/i.test(key)));
  return { ...system, XUNJIE_STARTUP_DIAGNOSTICS: '1', XUNJIE_DESKTOP_ROOT: root };
}
