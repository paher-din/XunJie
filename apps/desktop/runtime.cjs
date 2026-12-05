const { execFile } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { cp, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, writeFile } = require('node:fs/promises')
const { isAbsolute, join, relative, resolve, sep } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')

const exec = promisify(execFile)
const ready = new Set(['ready', 'degraded'])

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

async function verifyBundle(directory, distribution, manifestDigest) {
  if (await sha256(join(directory, 'distribution.json')) !== manifestDigest) {
    throw new Error('本机运行资源清单与安装包不一致。')
  }
  const entries = Object.entries(distribution.entryHashes)
  for (const resource of distribution.resources) {
    for (const [name, hash] of Object.entries(resource.entryHashes)) {
      entries.push([`resources/${resource.id}/${name}`, { sha256: hash }])
    }
  }
  for (let start = 0; start < entries.length; start += 8) {
    await Promise.all(entries.slice(start, start + 8).map(async ([name, record]) => {
      const path = contained(directory, name)
      const valid = record.symlink !== undefined
        ? await readlink(path) === record.symlink
        : await sha256(path) === record.sha256
      if (!valid) throw new Error(`安装包资源校验失败：${name}`)
    }))
  }
}

async function publishBundle(staging, directory) {
  // Windows can keep staged files open for several seconds after verifying large model archives.
  const deadline = Date.now() + 60_000
  let pause = 40
  for (;;) {
    try { await rename(staging, directory); return }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
      try { await realpath(directory); return }
      catch (lookup) { if (lookup.code !== 'ENOENT') throw lookup }
      if (process.platform !== 'win32' || Date.now() >= deadline) throw error
      await delay(pause)
      pause = Math.min(pause * 2, 500)
    }
  }
}

async function stageBundle(source, versionsRoot) {
  const manifest = await readFile(join(source, 'distribution.json'))
  const digest = createHash('sha256').update(manifest).digest('hex')
  const distribution = JSON.parse(manifest)
  if (distribution.profile !== 'full' || distribution.platform !== `${process.platform}-${process.arch}`) {
    throw new Error('安装包与本机系统或运行环境不匹配。')
  }
  const directory = join(versionsRoot, digest)
  await mkdir(versionsRoot, { recursive: true, mode: 0o700 })
  try {
    await realpath(directory)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const staging = await mkdtemp(join(versionsRoot, '.staging-'))
    try {
      await cp(source, staging, { recursive: true, verbatimSymlinks: true })
      await verifyBundle(staging, distribution, digest)
      await publishBundle(staging, directory)
    } finally { await rm(staging, { recursive: true, force: true, maxRetries: 5 }) }
  }
  await verifyBundle(directory, distribution, digest)
  const manifestPath = join(directory, 'resources.json')
  const resources = JSON.parse(await readFile(manifestPath, 'utf8'))
  return {
    node: contained(directory, resources.nodePath),
    cli: join(directory, 'app', 'cli.js'),
    web: contained(directory, resources.webRoot),
    manifestPath,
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
  constructor({ source, versions, root }) {
    this.source = source
    this.versions = versions
    this.root = root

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
      const { stdout } = await exec(node, [cli, ...args, '--root', this.root, ...resourceArgs, '--json'], {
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
    this.bundle ??= await stageBundle(this.source, this.versions)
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
