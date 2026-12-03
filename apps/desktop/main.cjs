const { app, BrowserWindow, session } = require('electron')
const { register: registerNativeFiles } = require('./native-files.cjs')
const { spawn, spawnSync } = require('node:child_process')
const { existsSync, readFileSync, realpathSync } = require('node:fs')
const { dirname, join } = require('node:path')
const { homedir } = require('node:os')

const repository = join(__dirname, '..', '..')
const packagedCli = join(process.resourcesPath, 'xunjie', 'app', 'cli.js')
const packaged = app.isPackaged && existsSync(packagedCli)
let runtimeOrigin = ''
let ownsRuntime = false
let rootWindow

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) app.quit()
else app.on('second-instance', () => {
  if (!rootWindow) {
    if (runtimeOrigin) createWindow(runtimeOrigin)
    return
  }
  if (rootWindow.isMinimized()) rootWindow.restore()
  rootWindow.focus()
})

function runtimeCli() {
  return packaged ? packagedCli : join(repository, 'apps', 'local-runtime', 'dist', 'cli.js')
}

function defaultRoot() {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
      : process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  return join(base, 'XunJie', 'environments', 'default')
}

function environmentRoot() {
  return process.env.XUNJIE_DESKTOP_ROOT || defaultRoot()
}

function realpathSafe(path) {
  try { return realpathSync(path) } catch { return null }
}

function runtimeActive(cli) {
  const args = [cli, 'status', '--json']
  if (process.env.XUNJIE_DESKTOP_ROOT) args.push('--root', process.env.XUNJIE_DESKTOP_ROOT)
  const result = spawnSync(process.execPath, args, {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 5_000,
  })
  if (result.status !== 0) return false
  const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean).reverse()
  for (const line of lines) {
    try {
      const status = JSON.parse(line)
      if (['ready', 'degraded'].includes(status.state)) return true
    } catch { /* Runtime status may be preceded by benign diagnostics. */ }
  }
  return false
}

function runtimeEntryOrigin(endpoint) {
  const url = new URL(endpoint)
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/') throw new Error('桌面版需要本机运行时入口。')
  return url.origin
}

function environmentOrigin() {
  const root = environmentRoot()
  let environment
  try { environment = JSON.parse(readFileSync(join(root, 'environment.json'), 'utf8')) }
  catch {
    throw new Error(`未找到本机产品环境（${root}）。源码桌面版需要当前 checkout 的开发预览：请先在仓库运行 npm run dev:product。`)
  }
  const endpoint = environment?.services?.[0]?.endpoint
  if (typeof endpoint !== 'string') throw new Error(`本机产品环境缺少服务入口（${root}）。请运行 npm run dev:product 重新提供入口。`)
  return runtimeEntryOrigin(endpoint)
}

async function runtimeStatus(origin) {
  const response = await fetch(new URL('/runtime/status', origin), { signal: AbortSignal.timeout(3000) })
  if (!response.ok) throw new Error(`运行状态接口返回 HTTP ${response.status}`)
  return response.json()
}

// A source window may only open the checkout's own development preview. Being
// reachable is not enough: an old packaged runtime can hold the same address.
async function developmentRuntime() {
  const origin = environmentOrigin()
  let status
  try { status = await runtimeStatus(origin) }
  catch {
    throw new Error(`本机服务 ${origin} 未运行或未就绪。请在仓库运行 npm run dev:product，再打开源码桌面版。`)
  }
  if (!['ready', 'degraded'].includes(status.state)) {
    throw new Error(`本机服务 ${origin} 当前状态为 ${status.state}，尚未提供开发预览。请等待 npm run dev:product 就绪后重试。`)
  }
  const frontend = status.frontend
  if (frontend?.source === 'development' && realpathSafe(frontend.root) !== null
    && realpathSafe(frontend.root) === realpathSafe(repository)) return origin
  const served = frontend?.source === 'development' ? `另一个 checkout 的源码预览（${frontend.root}）`
    : frontend ? `打包前端（${frontend.root}）` : '未上报前端版本的旧运行时'
  throw new Error(`当前 ${origin} 提供的是${served}，不是当前 checkout 的开发预览。`
    + `请先停止占用该端口的旧运行时（可运行 xunjie stop --root "${environmentRoot()}"），再运行 npm run dev:product。`)
}

function packagedRuntime() {
  const cli = runtimeCli()
  if (!existsSync(cli)) return Promise.reject(new Error(`未找到循阶本机运行时：${cli}`))
  const wasActive = runtimeActive(cli)
  const args = [cli, 'launch', '--json', '--no-open']
  if (process.env.XUNJIE_DESKTOP_ROOT) args.push('--root', process.env.XUNJIE_DESKTOP_ROOT)
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let output = '', error = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { error += chunk })
    child.once('error', reject)
    child.once('close', code => {
      if (code !== 0) {
        reject(new Error(error.trim() || `本机运行时启动失败（${code ?? 'unknown'}）。`))
        return
      }
      const lines = output.trim().split(/\r?\n/).filter(Boolean).reverse()
      for (const line of lines) {
        try {
          const status = JSON.parse(line)
          if (typeof status.endpoint === 'string' && ['ready', 'degraded'].includes(status.state)) {
            ownsRuntime = !wasActive
            resolve(runtimeEntryOrigin(status.endpoint))
            return
          }
        } catch { /* Runtime logs may precede the final status JSON. */ }
      }
      reject(new Error('本机运行时没有返回可打开的入口。'))
    })
  })
}

function launchRuntime() {
  const configured = process.env.XUNJIE_DESKTOP_URL
  if (configured) return Promise.resolve(runtimeEntryOrigin(configured))
  return packaged ? packagedRuntime() : developmentRuntime()
}

function webPreferences(partition) {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    partition,
  }
}

function isRuntimeEntry(url) {
  try {
    const parsed = new URL(url)
    return parsed.origin === runtimeOrigin && parsed.pathname === '/'
  } catch { return false }
}

function httpUrl(url) {
  try {
    const parsed = new URL(url)
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : null
  } catch { return null }
}

function createWindow(url, external = false) {
  const window = new BrowserWindow({
    width: external ? 1100 : 1440,
    height: external ? 780 : 920,
    minWidth: external ? 720 : 960,
    minHeight: 560,
    show: false,
    title: external ? '循阶 · 网页' : '循阶',
    backgroundColor: '#f5f3ed',
    ...(process.platform === 'darwin' ? { tabbingIdentifier: 'xunjie' } : {}),
    webPreferences: { ...webPreferences(external ? 'persist:xunjie-web' : 'persist:xunjie'), preload: external ? undefined : join(__dirname, 'preload.cjs') },
  })
  window.once('ready-to-show', () => {
    if (external && process.platform === 'darwin' && rootWindow && !rootWindow.isDestroyed())
      rootWindow.addTabbedWindow(window)
    window.show()
  })
  if (!external) {
    rootWindow = window
    window.once('closed', () => { if (rootWindow === window) rootWindow = undefined })
  }
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    const next = httpUrl(target)
    if (next) createWindow(next, true)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, target) => {
    const next = httpUrl(target)
    if (external && next || !external && isRuntimeEntry(target)) return
    event.preventDefault()
    if (!external && next) createWindow(next, true)
  })
  window.webContents.on('will-redirect', (event, target) => {
    if (external ? !httpUrl(target) : !isRuntimeEntry(target)) event.preventDefault()
  })
  void window.loadURL(url)
  return window
}

function stopOwnedRuntime() {
  if (!ownsRuntime) return
  ownsRuntime = false
  const args = [runtimeCli(), 'stop']
  if (process.env.XUNJIE_DESKTOP_ROOT) args.push('--root', process.env.XUNJIE_DESKTOP_ROOT)
  spawnSync(process.execPath, args, {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'ignore',
    windowsHide: true,
    timeout: 10_000,
  })
}

app.whenReady().then(async () => {
  registerNativeFiles(event => !!rootWindow && event.sender === rootWindow.webContents
    && !!event.senderFrame && event.senderFrame === event.sender.mainFrame
    && event.senderFrame.origin === runtimeOrigin && isRuntimeEntry(event.senderFrame.url))
  session.fromPartition('persist:xunjie').setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.fromPartition('persist:xunjie-web').setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  try {
    runtimeOrigin = await launchRuntime()
    createWindow(runtimeOrigin)
  } catch (error) {
    const detail = error instanceof Error ? error.message : '本机运行时启动失败。'
    createWindow(`data:text/html;charset=utf-8,${encodeURIComponent(`<main style="font:16px/1.7 system-ui;padding:48px">
      <h1>循阶无法启动</h1><p>${detail.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</p></main>`)}`)
  }
})

app.on('window-all-closed', () => app.quit())
app.on('before-quit', stopOwnedRuntime)
