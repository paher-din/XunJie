const { execFile, spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, stat, writeFile } = require('node:fs/promises')
const { isAbsolute, join, relative, resolve, sep } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')
const startupTrace = require('./trace.cjs')

const exec = promisify(execFile)
const ready = new Set(['ready', 'degraded'])
// The reopen check always hashes the files the window needs to exist. Everything
// else is checked by size and change time; a difference falls back to full hashes.
const criticalEntries = new Set(['distribution.json', 'resources.json', 'app/cli.js', 'web/index.html'])

function contained(directory, entry) {
  const path = resolve(directory, entry)
  const name = relative(directory, path)
  if (!name || isAbsolute(name) || name === '..' || name.startsWith('..' + sep)) {
    throw new Error('安装包中的资源路径无效。')
  }
  return path
}

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path)) hash.update(bytes)
  return hash.digest('hex')
}

function bundleEntries(distribution) {
  const entries = Object.entries(distribution.entryHashes)
  for (const resource of distribution.resources ?? []) {
    for (const [name, hash] of Object.entries(resource.entryHashes)) {
      entries.push([`resources/${resource.id}/${name}`, { sha256: hash }])
    }
  }
  return entries
}

async function verifyBundle(directory, distribution, manifestDigest) {
  if (await sha256(join(directory, 'distribution.json')) !== manifestDigest) {
    throw new Error('本机运行资源清单与安装包不一致。')
  }
  const entries = bundleEntries(distribution)
  for (let start = 0; start < entries.length; start += 8) {
    await Promise.all(entries.slice(start, start + 8).map(async ([name, record]) => {
      const path = contained(directory, name)
      const valid = record.symlink !== undefined ? await readlink(path) === record.symlink : await sha256(path) === record.sha256
      if (!valid) throw new Error(`安装包资源校验失败：${name}`)
    }))
  }
}

/**
 * A published release is immutable by contract and lives inside this user's own
 * app-data directory. Reopening therefore checks file identity and change
 * metadata instead of rehashing 649 MiB: the manifest and the window's own entry
 * files are hashed every time, every other file must keep its exact size and
 * modification time, and any difference — or an unusable record — escalates to
 * one full verification.
 */
async function verifyReopen(directory, distribution, manifestDigest) {
  const recordPath = join(directory, 'verified.json')
  let record
  try { record = JSON.parse(await readFile(recordPath, 'utf8')) }
  catch { record = undefined }
  if (record?.digest !== manifestDigest || record.version !== 1 || typeof record.entries !== 'object') {
    await verifyBundle(directory, distribution, manifestDigest)
    await writeVerified(directory, distribution, manifestDigest)
    return 'full'
  }
  if (await sha256(join(directory, 'distribution.json')) !== manifestDigest) {
    throw new Error('本机运行资源清单与安装包不一致。')
  }
  const entries = bundleEntries(distribution)
  // A reopen touches every manifest entry; 8 at a time left the stat loop as
  // the largest fixed cost of a warm launch.
  for (let start = 0; start < entries.length; start += 48) {
    const settled = await Promise.all(entries.slice(start, start + 48).map(async ([name, entry]) => {
      if (entry.symlink !== undefined) {
        return { name, valid: await readlink(contained(directory, name)).then(target => target === entry.symlink, () => false) }
      }
      const path = contained(directory, name)
      const info = await stat(path).catch(() => undefined)
      const known = record.entries[name]
      const unchanged = info?.isFile() && Array.isArray(known) && known[0] === info.size && known[1] === info.mtimeMs
      if (criticalEntries.has(name)) return { name, valid: await sha256(path).then(digest => digest === entry.sha256, () => false) }
      return { name, valid: unchanged }
    }))
    const changed = settled.find(entry => !entry.valid)
    if (changed) {
      // Metadata that no longer proves identity gets no second guess.
      await verifyBundle(directory, distribution, manifestDigest)
      await writeVerified(directory, distribution, manifestDigest)
      return 'full'
    }
  }
  return 'reused'
}

async function writeVerified(directory, distribution, manifestDigest) {
  const entries = {}
  for (const [name] of bundleEntries(distribution)) {
    const info = await stat(contained(directory, name)).catch(() => undefined)
    if (info?.isFile()) entries[name] = [info.size, info.mtimeMs]
  }
  const temporary = join(directory, `.verified-${randomUUID()}.tmp`)
  await writeFile(temporary, JSON.stringify({ version: 1, digest: manifestDigest, entries }), { mode: 0o600 })
  await rename(temporary, join(directory, 'verified.json'))
}

/**
 * Windows installs from one volume, so the extracted payload is renamed into the
 * release store by the installer itself. APFS answers the same question with a
 * copy-on-write clone. Only a path that can do neither copies bytes.
 */
// The first execution of a freshly written binary pays for the system's
// on-access scan. Warming the bundled executables while the rest of the bundle
// is still being copied hides that second from the launch.
function warmBundledBinaries(directory) {
  const windows = process.platform === 'win32'
  const binaries = [
    join(directory, 'resources', 'node', windows ? 'node.exe' : 'bin/node'),
    join(directory, 'resources', 'postgres', 'bin', windows ? 'initdb.exe' : 'initdb'),
    join(directory, 'resources', 'postgres', 'bin', windows ? 'postgres.exe' : 'postgres'),
  ]
  return Promise.all(binaries.map(path => new Promise(done => {
    try {
      const child = spawn(path, ['--version'], { stdio: 'ignore', windowsHide: true })
      child.on('error', () => done())
      child.on('exit', () => done())
    } catch { done() }
  })))
}

async function copyBundle(source, staging, onResourcesCopied) {
  const entries = await readdir(source)
  // The runtime directory goes first so its binaries can warm while the rest of
  // the bundle copies.
  const ordered = [...entries].sort((a, b) => (a === 'resources' ? -1 : b === 'resources' ? 1 : 0))
  if (process.platform === 'darwin') {
    try {
      for (const name of ordered) {
        await exec('/bin/cp', ['-c', '-p', '-R', join(source, name), staging])
        if (name === 'resources') onResourcesCopied?.(staging)
      }
      return 'clone'
    } catch {
      // A non-APFS volume or a read-only image falls back to a plain copy, and
      // no half-cloned entry may survive into it.
      await rm(staging, { recursive: true, force: true, maxRetries: 5 })
      await mkdir(staging, { recursive: true, mode: 0o700 })
    }
  }
  for (const name of ordered) {
    await cp(join(source, name), join(staging, name), { recursive: true, verbatimSymlinks: true })
    if (name === 'resources') onResourcesCopied?.(staging)
  }
  return 'copy'
}

async function publishBundle(staging, directory) {
  // Windows can keep staged files open for several seconds after verifying large model archives.
  const deadline = Date.now() + 60_000
  let pause = 40
  for (;;) {
    try { await rename(staging, directory); return 'published' }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
      try { await realpath(directory); return 'existing' }
      catch (lookup) { if (lookup.code !== 'ENOENT') throw lookup }
      if (process.platform !== 'win32' || Date.now() >= deadline) throw error
      await delay(pause)
      pause = Math.min(pause * 2, 500)
    }
  }
}

async function readDistribution(directory) {
  const manifest = await readFile(join(directory, 'distribution.json'))
  return { manifest, digest: createHash('sha256').update(manifest).digest('hex'), distribution: JSON.parse(manifest) }
}

function assertDistribution(distribution) {
  if (distribution.profile !== 'full' || distribution.platform !== `${process.platform}-${process.arch}`) {
    throw new Error('安装包与本机系统或运行环境不匹配。')
  }
}

/**
 * Resolves the one verified release this launch uses.
 *
 * The installer may already have renamed its payload to `<digest>.incoming`
 * beside the environment. In that case no bytes are copied: one complete
 * manifest verification publishes it atomically. Without that directory the
 * packaged payload is cloned (APFS) or copied, then verified once.
 */
async function stageBundle(source, versionsRoot, payload) {
  const incoming = payload ? join(payload.store, payload.digest + '.incoming') : undefined
  const fromStaged = incoming ? await readDistribution(incoming).catch(() => undefined) : undefined
  const fromSource = source ? await readDistribution(source).catch(() => undefined) : undefined
  // Once the installer payload is published the install directory has no copy
  // left. The store itself then names the release to reopen.
  const published = payload ? await readDistribution(join(payload.store, payload.digest)).catch(() => undefined) : undefined
  const origin = fromStaged ?? fromSource ?? published
  if (!origin) throw new Error('找不到本机运行资源；请重新安装循阶。')
  const { digest, distribution } = origin
  startupTrace.adopt(digest)
  assertDistribution(distribution)

  const directory = join(versionsRoot, digest)
  await mkdir(versionsRoot, { recursive: true, mode: 0o700 })
  let verification = 'reused'
  if (await realpath(directory).catch(() => undefined)) {
    verification = await verifyReopen(directory, distribution, digest)
  } else {
    let prepared = fromStaged && incoming
    let warm = Promise.resolve()
    if (!prepared) {
      prepared = await mkdtemp(join(versionsRoot, '.staging-'))
      const copyBegan = performance.now()
      const mode = await copyBundle(source, prepared, staging => { warm = warmBundledBinaries(staging) })
      startupTrace.trace('resources-copy', 'ok', { durationMs: performance.now() - copyBegan, detail: mode })
    } else {
      // The installer has already run these binaries once; this keeps a fresh
      // payload warm even when the user installed without the warm-up step.
      warm = warmBundledBinaries(prepared)
    }
    try {
      const verifyBegan = performance.now()
      await verifyBundle(prepared, distribution, digest)
      await warm
      startupTrace.trace('resources-verify', 'ok', { durationMs: performance.now() - verifyBegan })
      let outcome
      try { outcome = await publishBundle(prepared, directory) }
      catch (error) {
        if (error.code !== 'EXDEV') throw error
        // A root on another volume cannot adopt the installer's directory; fall
        // back to one copy, one verification, then the ordinary atomic publish.
        const relocated = await mkdtemp(join(versionsRoot, '.staging-'))
        prepared = relocated
        await copyBundle(incoming, relocated)
        await verifyBundle(relocated, distribution, digest)
        outcome = await publishBundle(relocated, directory)
      }
      verification = 'published'
      if (outcome === 'published') await writeVerified(directory, distribution, digest)
      // A competing launch may have published another directory under the same
      // digest; its bytes, not ours, are what later launches will use.
      else verification = await verifyReopen(directory, distribution, digest)
    } catch (error) {
      await rm(prepared, { recursive: true, force: true, maxRetries: 5 })
      throw error
    }
  }
  const resources = JSON.parse(await readFile(join(directory, 'resources.json'), 'utf8'))
  return {
    node: contained(directory, resources.nodePath),
    cli: join(directory, 'app', 'cli.js'),
    web: contained(directory, resources.webRoot),
    manifestPath: join(directory, 'resources.json'),
    verification,
  }
}

function lastJson(value) {
  for (const line of String(value ?? '').trim().split(/\r?\n/).reverse()) {
    try { return JSON.parse(line) } catch { /* The CLI can emit diagnostics before its JSON reply. */ }
  }
}

function runtimeOrigin(endpoint) {
  const url = new URL(endpoint)
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('桌面版需要本机运行时入口。')
  }
  return url.origin
}

async function runtimeStatus(origin) {
  const response = await fetch(new URL('/runtime/status', origin), {
    redirect: 'error', signal: AbortSignal.timeout(3000),
  })
  if (!response.ok) throw new Error(`运行状态接口返回 HTTP ${response.status}`)
  return response.json()
}

class DesktopRuntime {
  constructor({ source, versions, root, payload }) {
    this.source = source
    this.versions = versions
    this.root = root
    this.payload = payload
  }

  async installOwner() {
    const path = join(this.versions, 'owner')
    const token = randomUUID()
    try { await writeFile(path, token, { flag: 'wx', mode: 0o600 }) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    const owner = await readFile(path, 'utf8')
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner)) {
      throw new Error('无法验证桌面应用的本机服务持有记录。')
    }
    return owner
  }

  async command(args, timeout = 240_000) {
    const { node, cli, manifestPath } = this.bundle
    const env = { ...process.env }
    for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE']) delete env[key]
    try {
      const resourceArgs = args[0] === 'launch' ? ['--resources', manifestPath] : []
      const attempt = process.env.XUNJIE_STARTUP_ATTEMPT
      const traceArgs = attempt && ['launch', 'start'].includes(args[0]) ? ['--startup-attempt', attempt] : []
      const { stdout } = await exec(node, [cli, ...args, '--root', this.root, ...resourceArgs, ...traceArgs, '--json'], {
        env, windowsHide: true, timeout, maxBuffer: 512 * 1024,
      })
      const result = lastJson(stdout)
      if (result === undefined) throw new Error('本机运行时未返回状态。')
      return result
    } catch (error) {
      const prerequisite = lastJson(error.stdout)
      if (error.code === 3 && prerequisite?.status === 'installation-required') {
        const required = new Error('请安装 Microsoft Visual C++ 运行库，再重试打开循阶。')
        required.installer = prerequisite.installer
        throw required
      }
      throw new Error(lastJson(error.stderr)?.message || error.message)
    }
  }

  async start() {
    this.bundle ??= await stageBundle(this.source, this.versions, this.payload)
    this.owner ??= await this.installOwner()
    const status = await this.command(['launch', '--no-open', '--desktop-owner', this.owner])
    this.started = true
    const origin = runtimeOrigin(status.endpoint)
    const actual = await runtimeStatus(origin)
    const expectedFrontend = 'package:' + await sha256(join(this.bundle.web, 'index.html'))
    if (!ready.has(status.state) || !ready.has(actual.state) ||
        status.environment?.environmentId !== actual.environment?.environmentId ||
        typeof status.environment?.environmentId !== 'string' ||
        status.frontend?.identity !== expectedFrontend || actual.frontend?.identity !== expectedFrontend ||
        await realpath(actual.frontend.root) !== await realpath(this.bundle.web)) {
      throw new Error('无法确认本机运行时身份或前端版本。')
    }
    return origin
  }

  async hasActiveWork() {
    if (!this.started) return false
    const result = await this.command(['active-work', '--desktop-owner', this.owner], 8_000)
    return result.active !== false
  }

  async stop() {
    if (!this.started) return
    await this.command(['stop', '--desktop-owner', this.owner], 125_000)
    this.started = false
  }
}

module.exports = { DesktopRuntime, runtimeOrigin, runtimeStatus, stageBundle, sha256 }
