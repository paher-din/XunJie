const { app, BrowserWindow, Menu, dialog, ipcMain, net, session, shell } = require('electron')
const { createExternalReader } = require('./external-reader.cjs')
const { register: registerNativeFiles } = require('./native-files.cjs')
const { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')
const { homedir } = require('node:os')
const { randomUUID } = require('node:crypto')
const startupTrace = require('./trace.cjs')
const { DesktopRuntime, runtimeOrigin: checkedOrigin, runtimeStatus, sha256 } = require('./runtime.cjs')
const { dismissRootWindow } = require('./window-close.cjs')

const repository = join(__dirname, '..', '..')
const packagedSource = join(process.resourcesPath, 'xunjie')
const productPartition = 'persist:xunjie'
const isMac = process.platform === 'darwin'
let runtimeOrigin = ''
let rootWindow
let launch
let closing = false
let closeConfirmed = false
let quitting = false
let quitConfirmed = false
let startupError = false
let pageBusy = false
let desktopRuntime
let windowDismissed = false
// 全新安装的第一次打开先用 ASAR 里的轻量入口，学校地址不必等本机服务。
let firstRunPending = false
let firstRunDraft = ''

// One attempt identity covers this window, the CLI launch and the daemon. The
// switch is opt-in per environment or per launch; a disabled run writes nothing.
const startupAttempt = randomUUID()
if (startupTrace.enabled(environmentRoot())) {
  startupTrace.configure({ root: environmentRoot(), attempt: startupAttempt })
  startupTrace.trace('process-start')
}

function environmentRoot() {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : isMac ? join(homedir(), 'Library', 'Application Support')
      : process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  return process.env.XUNJIE_DESKTOP_ROOT || join(base, 'XunJie', 'environments', 'default')
}

async function openFilesDirectory() {
  const path = join(homedir(), 'XunJie')
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 })
    const directory = lstatSync(path)
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('资料目录必须是普通文件夹。')
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
  } catch (error) {
    dialog.showErrorBox('无法打开资料目录', error.message)
  }
}

function desktopResourceStore() {
  const root = environmentRoot()
  return join(dirname(root), 'desktop-resources', basename(root))
}

// The daemon owns the runtime and the local model, and must stop them when this
// process disappears without a chance to ask (Task Manager, crash, power loss).
// The marker names the one process allowed to keep the environment warm.
function desktopSessionFile() { return join(environmentRoot(), 'desktop-session.json') }

function markDesktopSession() {
  try {
    writeFileSync(desktopSessionFile(), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 })
  } catch { /* A read-only environment cannot start a runtime that needs writes. */ }
}

function clearDesktopSession() {
  try { rmSync(desktopSessionFile(), { force: true }) } catch { /* Nothing left to clear. */ }
}

// The Windows installer renames its extracted payload into this store instead of
// letting the first launch copy it again. The directory name carries the release
// digest, so no separate receipt can get out of step with the bytes.
function installerPayload() {
  const store = desktopResourceStore()
  let names
  try { names = readdirSync(store) } catch { return undefined }
  const newest = pattern => names.filter(name => pattern.test(name))
    .map(name => ({ name, at: statSync(join(store, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at)
  const pending = newest(/^[a-f0-9]{64}\.incoming$/)
  if (pending.length) return { store, digest: pending[0].name.slice(0, 64) }
  // After the first launch published the installer payload, the install
  // directory carries no copy. The store is then the only source, and only
  // when the packaged payload is really gone.
  if (existsSync(packagedSource)) return undefined
  const published = newest(/^[a-f0-9]{64}$/)
  if (published.length) return { store, digest: published[0].name }
}

// Brand assets live in the release the installer already published, not in the
// install directory it emptied. Splash and window chrome read them before the
// runtime is staged, so resolution must not depend on a completed start.
function currentReleaseRoot() {
  const store = desktopResourceStore()
  try {
    const installed = JSON.parse(readFileSync(join(environmentRoot(), 'installation.json'), 'utf8'))
    const current = installed?.desktopReleases?.current
    if (typeof current === 'string' && /^[a-f0-9]{64}$/.test(current) && existsSync(join(store, current))) {
      return join(store, current)
    }
  } catch { /* A prepared install may publish before the record exists. */ }
  const payload = installerPayload()
  if (payload && existsSync(join(payload.store, payload.digest))) return join(payload.store, payload.digest)
  try {
    const published = readdirSync(store).filter(name => /^[a-f0-9]{64}$/.test(name))
      .map(name => ({ name, at: statSync(join(store, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
    if (published.length) return join(store, published[0].name)
  } catch { /* A source checkout has no release store. */ }
  return undefined
}

function firstRunPage() {
  const page = join(__dirname, 'first-run', 'index.html')
  return existsSync(page) ? page : undefined
}

// 只有确认是全新环境的安装版才走轻量入口；升级、老会话和部分初始化都交给正式入口。
function freshEnvironment() {
  if (!app.isPackaged) return false
  const override = process.env.XUNJIE_DESKTOP_FIRST_RUN
  if (override === '0') return false
  if (override === '1') return true
  const installed = existsSync(join(environmentRoot(), 'installation.json'))
  // The Windows installer prepares an empty environment before the window ever
  // opens; the school address is still missing, so the first-run page is due.
  return !installed || existsSync(join(environmentRoot(), 'desktop-provisioned'))
}

function realpathSafe(path) {
  try { return realpathSync(path) } catch { return null }
}

async function developmentRuntime() {
  if (process.env.XUNJIE_DESKTOP_URL) return checkedOrigin(process.env.XUNJIE_DESKTOP_URL)
  let origin
  let status
  try {
    const environment = JSON.parse(readFileSync(join(environmentRoot(), 'environment.json'), 'utf8'))
    origin = checkedOrigin(environment.services[0].endpoint)
    status = await runtimeStatus(origin)
  } catch {
    throw new Error('源码桌面版需要当前 checkout 的正式预览。请运行 npm run dev:product 再重试。')
  }
  if (!['ready', 'degraded'].includes(status.state)) {
    throw new Error(`本机服务当前处于 ${status.state}。请等待 npm run dev:product 就绪再重试。`)
  }
  const frontend = status.frontend
  if (frontend?.source !== 'development' || realpathSafe(frontend.root) !== realpathSafe(repository)) {
    throw new Error('本机入口正在提供另一份前端。请保存原入口的工作、正常停止服务，再运行 npm run dev:product。')
  }
  return origin
}

function isRuntimeEntry(url) {
  try {
    const parsed = new URL(url)
    return parsed.origin === runtimeOrigin && parsed.pathname === '/'
  } catch { return false }
}

function isProductFrame(event) {
  return !!rootWindow && !rootWindow.isDestroyed() && event.sender === rootWindow.webContents
    && !!event.senderFrame && event.senderFrame === event.sender.mainFrame
    && isRuntimeEntry(event.senderFrame.url)
}

function productWebPreferences() {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    partition: productPartition,
  }
}

function isProductPdf(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'blob:' && parsed.origin === runtimeOrigin
      && /^#page=[1-9]\d*$/.test(parsed.hash)
  } catch { return false }
}

function brandAsset(name) {
  if (!app.isPackaged) return join(repository, 'apps', 'web', 'public', 'brand', 'xunjie-logo', name)
  return join(currentReleaseRoot() ?? packagedSource, 'web', 'brand', 'xunjie-logo', name)
}

let splashDocument
// The window must exist before the local runtime is ready, so the first paint is
// this document rather than an empty desktop. It is inline and reads one asset.
function splashPage() {
  if (splashDocument !== undefined) return splashDocument
  let mark = ''
  try { mark = readFileSync(brandAsset('mark-color.svg'), 'utf8') } catch { /* The mark is optional; the bar still runs. */ }
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
html,body{height:100%;margin:0;background:#fff;color:#1f2033;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
body{display:flex;align-items:center;justify-content:center}
.stage{display:flex;flex-direction:column;align-items:center;gap:24px}
.mark{width:76px;height:76px}
.mark svg{width:100%;height:100%;display:block}
.bar{width:132px;height:2px;border-radius:2px;background:#ecedf5;overflow:hidden}
.bar i{display:block;width:38%;height:100%;border-radius:2px;background:linear-gradient(90deg,#999fe8,#a5d7c7);animation:run 1.15s ease-in-out infinite}
@keyframes run{0%{transform:translateX(-110%)}100%{transform:translateX(360%)}}
@media (prefers-reduced-motion:reduce){.bar i{animation:none;width:100%;opacity:.5}}
</style></head><body><div class="stage"><div class="mark">${mark}</div><div class="bar"><i></i></div></div></body></html>`
  splashDocument = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
  return splashDocument
}

function showRoot() {
  if (quitting) return
  windowDismissed = false
  if (!rootWindow) { createRoot(); return }
  if (rootWindow.isMinimized()) rootWindow.restore()
  rootWindow.show()
  rootWindow.focus()
  if (runtimeOrigin) loadProduct()
}

function reopen(source) {
  // A second instance that lands while the app is quitting cannot be honoured.
  if (quitting) return
  startupTrace.trace('reopen-request', 'ok', { detail: source })
  showRoot()
  startupTrace.trace('reopen-responsive', 'ok', { detail: source })
}

async function pageHasUnsavedWork() {
  if (!rootWindow || rootWindow.isDestroyed() || !isRuntimeEntry(rootWindow.webContents.getURL())) return false
  // Exercise the same guards used by the browser, before stopping a service that may still be saving.
  const probe = rootWindow.webContents.executeJavaScript(`(() => {
      const event = new Event('beforeunload', { cancelable: true });
      return !window.dispatchEvent(event);
    })()`).catch(() => true)
  // A renderer that never answers (crashed, wedged, or blocked on a native call)
  // must not turn the close button into a no-op. Treat it as unsaved work so the
  // confirmation dialog stays reachable.
  const timeout = new Promise(resolve => { const timer = setTimeout(() => resolve(true), 3000); timer.unref?.() })
  return await Promise.race([probe, timeout])
}

function settlesWithin(promise, ms) {
  return Promise.race([
    promise.then(() => true),
    new Promise(resolve => { const timer = setTimeout(() => resolve(false), ms); timer.unref?.() }),
  ])
}

async function hasActiveWork() {
  if (pageBusy) return true
  if (desktopRuntime?.started) {
    try { return await desktopRuntime.hasActiveWork() || pageBusy }
    catch { return true }
  }
  return pageBusy
}

function openExternalPage(url) {
  try {
    createExternalReader({ url, parent: rootWindow, productOrigin: runtimeOrigin })
  } catch { /* Ignore navigation that does not point at a web page. */ }
}

function openSchoolAuthorization(event, address) {
  if (!isProductFrame(event)) throw new Error('此窗口无法发起学校认证。')
  const url = new URL(address)
  const requestId = url.searchParams.get('authorize')
  const returnUrl = new URL('/?settings=account', runtimeOrigin)
  returnUrl.searchParams.set('schoolAuthorization', requestId)
  const localSchool = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId ?? '')
    || url.origin === runtimeOrigin || url.pathname !== '/' || url.username || url.password
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && localSchool))
    || url.searchParams.get('returnTo') !== returnUrl.href) {
    throw new Error('学校认证链接无效。')
  }
  const opener = rootWindow
  createExternalReader({ url: url.href, parent: opener, productOrigin: runtimeOrigin, authorization: {
    requestId, returnUrl: returnUrl.href,
    onReturn() {
      if (rootWindow !== opener || opener.isDestroyed() || !isRuntimeEntry(opener.webContents.getURL())) return
      opener.webContents.send('xunjie:school-authorized', requestId)
      showRoot()
    },
  } })
}

function compareVersions(left, right) {
  const parse = value => String(value).replace(/^v/i, '').split('-')[0].split('.').map(part => Number.parseInt(part, 10) || 0)
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0)
    if (delta) return Math.sign(delta)
  }
  return 0
}

// The About page asks the main process instead of fetching GitHub itself, so the
// check keeps the app's network stack (proxy, certificates) and needs no CORS.
// `/releases/latest` redirects to the newest release tag; the redirect target
// avoids the API's hourly rate limit, and net.request reports it directly
// because net.fetch returns an empty final URL in the main process.
function latestReleasePage() {
  return new Promise((resolve, reject) => {
    const request = net.request('https://github.com/paher-din/XunJie/releases/latest')
    const timer = setTimeout(() => { request.abort(); reject(new Error('连接 GitHub 发布页超时。')) }, 15000)
    const settle = (error, url) => {
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(url)
    }
    request.on('redirect', (_status, _method, redirectUrl) => {
      request.abort()
      let target
      try { target = new URL(redirectUrl) } catch { settle(new Error('GitHub 发布页没有跳转到可用的版本页。')); return }
      if (target.protocol !== 'https:' || target.origin !== 'https://github.com'
        || !target.pathname.startsWith('/paher-din/XunJie/releases/')) {
        settle(new Error('GitHub 发布页没有跳转到可用的版本页。'))
        return
      }
      settle(null, target.href)
    })
    request.on('response', response => {
      request.abort()
      if (response.statusCode === 404) settle(null, 'https://github.com/paher-din/XunJie/releases')
      else settle(new Error(`GitHub 发布页返回 ${response.statusCode}。`))
    })
    request.on('error', error => settle(error))
    request.end()
  })
}

async function checkForAppUpdate() {
  const currentVersion = app.getVersion()
  const pageUrl = await latestReleasePage()
  const tag = /^\/paher-din\/XunJie\/releases\/tag\/([^/]+)$/.exec(new URL(pageUrl).pathname)
  const latestVersion = tag ? decodeURIComponent(tag[1]).replace(/^v/i, '') : currentVersion
  return {
    status: compareVersions(latestVersion, currentVersion) > 0 ? 'available' : 'current',
    currentVersion, latestVersion, pageUrl,
  }
}

function registerAppInfo() {
  ipcMain.handle('xunjie:app-info', event => {
    if (!isProductFrame(event)) throw new Error('此窗口无法读取应用信息。')
    return { version: app.getVersion() }
  })
  ipcMain.handle('xunjie:app-update-check', event => {
    if (!isProductFrame(event)) throw new Error('此窗口无法检查更新。')
    return checkForAppUpdate()
  })
}

function loadProduct() {
  if (!rootWindow || rootWindow.isDestroyed() || !runtimeOrigin) return
  const window = rootWindow
  if (isRuntimeEntry(window.webContents.getURL())) return
  void window.loadURL(runtimeOrigin).catch(error => {
    if (quitting) return
    void showStartupError(error)
    if (!window.isDestroyed()) {
      rootWindow = undefined
      window.destroy()
    }
  })
}

function createRoot() {
  // The splash opens the window at once; a direct product load can wait for its first paint.
  const window = new BrowserWindow({
    width: 1440, height: 920, minWidth: 960, minHeight: 560,
    show: runtimeOrigin === undefined, title: '循阶', backgroundColor: '#ffffff',
    webPreferences: {
      ...productWebPreferences(),
      // A hidden work window continues to run its existing renderer-owned experiments.
      backgroundThrottling: false,
      preload: join(__dirname, 'preload.cjs'),
    },
  })
  rootWindow = window
  pageBusy = false
  window.once('ready-to-show', () => { window.show(); startupTrace.trace('window-first-frame') })
  window.on('closed', () => { if (rootWindow === window) { rootWindow = undefined; pageBusy = false; closeConfirmed = false } })
  const probeCloseWork = () => hasActiveWork().then(async active => {
    if (window.isDestroyed() || quitting) return true
    return active || await pageHasUnsavedWork() || pageBusy
  })
  window.on('close', event => {
    if (quitConfirmed || closeConfirmed) { closeConfirmed = false; return }
    event.preventDefault()
    if (closing || quitting) return
    closing = true
    void dismissRootWindow({
      platform: process.platform,
      probe: probeCloseWork,
      hide: () => { windowDismissed = true; window.hide() },
      destroy: () => { windowDismissed = true; closeConfirmed = true; window.close() },
      gone: () => window.isDestroyed() || quitting,
    }).then(action => {
      // Windows and Linux close the window by exiting; the runtime and any local
      // model are stopped by the same confirmation path as the app menu.
      if (action === 'quit') void confirmQuit()
    }).finally(() => { closing = false })
  })
  window.webContents.on('did-finish-load', () => {
    if (isRuntimeEntry(window.webContents.getURL())) startupTrace.trace('product-first-frame')
  })
  window.webContents.on('will-prevent-unload', event => {
    if (quitConfirmed) event.preventDefault()
    else if (isMac) { windowDismissed = true; window.hide() }
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isProductPdf(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: {
        width: 1100, height: 780, webPreferences: { ...productWebPreferences(), plugins: true },
      } }
    }
    openExternalPage(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, target) => {
    if (isRuntimeEntry(target)) return
    event.preventDefault()
    openExternalPage(target)
  })
  window.webContents.on('will-redirect', (event, target) => {
    if (!isRuntimeEntry(target)) event.preventDefault()
  })
  const firstRun = !runtimeOrigin && firstRunPending ? firstRunPage() : undefined
  if (runtimeOrigin) loadProduct()
  else if (firstRun) void window.loadFile(firstRun).catch(() => { void window.loadURL(splashPage()).catch(() => {}) })
  else void window.loadURL(splashPage()).catch(() => {})
}

// 启动失败按三类归因：缺微软运行库、资源损坏、本机服务失败。重试入口保持原样。
function startupFailure(error) {
  const message = String(error?.message ?? error ?? '')
  if (error?.installer) return { message: '缺少微软运行库', detail: message }
  if (/hash|distribution\.json|resources\.json|ENOENT|资源|摘要/i.test(message)) {
    return { message: '本机资源不完整', detail: `${message}\n\n重新安装循阶会补齐运行资源，原有学习数据保留。` }
  }
  return { message: '本机服务未能启动', detail: `${message}\n\n学习数据仍在本机；可以先重试。` }
}

async function showStartupError(error) {
  const installer = process.platform === 'win32' && error.installer
  const canInstall = installer && typeof installer.path === 'string' && /\.exe$/i.test(installer.path)
    && typeof installer.sha256 === 'string' && existsSync(installer.path)
  startupError = true
  const failure = startupFailure(error)
  const response = await dialog.showMessageBox({
    type: 'error', title: '循阶', message: failure.message, detail: failure.detail,
    buttons: [...(canInstall ? ['打开微软安装程序'] : []), '重试', '退出'],
    defaultId: 0, cancelId: canInstall ? 2 : 1,
  })
  startupError = false
  if (canInstall && response.response === 0) {
    try {
      if (await sha256(installer.path) !== installer.sha256) throw new Error('微软安装程序的校验失败，请重试准备运行库。')
      const failure = await shell.openPath(installer.path)
      if (failure) throw new Error(failure)
    } catch (installError) { return showStartupError(installError) }
    const retry = await dialog.showMessageBox({
      title: '循阶', message: '完成微软运行库安装后，再打开循阶',
      buttons: ['重试', '退出'], defaultId: 0, cancelId: 1,
    })
    if (retry.response === 0) { void start(); return }
  } else if (response.response === Number(!!canInstall)) { void start(); return }
  app.quit()
}

function start() {
  if (launch || quitting) return
  // Put the window on screen before the local runtime is ready; loadProduct()
  // replaces the splash as soon as the runtime answers.
  if (!rootWindow) createRoot()
  launch = (async () => {
    try {
      runtimeOrigin = await (desktopRuntime ? desktopRuntime.start() : developmentRuntime())
      if (firstRunPending) {
        firstRunPending = false
        // The prepared environment has met its user; later launches are ordinary.
        void require('node:fs/promises').rm(join(environmentRoot(), 'desktop-provisioned'), { force: true }).catch(() => {})
        if (rootWindow && !rootWindow.isDestroyed()) rootWindow.webContents.send('xunjie:first-run-ready')
      }
      // A window closed during startup stays closed; the product loads into it
      // silently so the next open is instant.
      if (!quitting) {
        if (windowDismissed) loadProduct()
        else showRoot()
      }
    } catch (error) {
      if (!quitting) setImmediate(() => { if (!quitting) void showStartupError(error) })
    } finally { launch = undefined }
  })()
}

async function confirmQuit() {
  if (quitting) return
  quitting = true
  try {
    // Windows and Linux close the window as the first acknowledgement; the
    // runtime stop and any confirmation continue without a frozen window.
    if (!isMac && rootWindow && !rootWindow.isDestroyed() && rootWindow.isVisible()) {
      windowDismissed = true
      rootWindow.hide()
    }
    // A stuck launch or runtime stop must not leave a hidden, unkillable app.
    // app.exit skips will-quit on purpose: the session marker stays behind so
    // the daemon watchdog releases PostgreSQL and the local model.
    if (launch && !await settlesWithin(launch, 20_000)) { app.exit(0); return }
    const [active, dirty] = await Promise.all([hasActiveWork(), pageHasUnsavedWork()])
    if (active || dirty) {
      const options = {
        type: 'warning', title: '循阶', message: '结束当前工作并退出循阶？',
        detail: '进行中的本机任务会结束。尚未保存的编辑可能丢失。',
        buttons: ['返回循阶', '结束并退出'], defaultId: 0, cancelId: 0,
      }
      const parent = rootWindow && !rootWindow.isDestroyed() && rootWindow.isVisible() ? rootWindow : undefined
      const response = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))
      if (response.response !== 1) {
        quitting = false
        showRoot()
        return
      }
      if (pageBusy && rootWindow) {
        await rootWindow.webContents.executeJavaScript(`window.dispatchEvent(new Event('xunjie:desktop-drain'))`).catch(() => {})
      }
    }
    if (desktopRuntime && !await settlesWithin(desktopRuntime.stop(), 20_000)) { app.exit(0); return }
    quitConfirmed = true
    app.quit()
  } catch (error) {
    quitting = false
    showRoot()
    await dialog.showMessageBox({
      type: 'error', title: '循阶', message: '本机服务还未停止', detail: error.message, buttons: ['返回循阶'],
    })
  }
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => reopen('second-instance'))
  app.on('activate', () => reopen('activate'))
  app.on('window-all-closed', () => { if (!isMac && !launch && !quitting && !startupError) app.quit() })
  app.on('will-quit', clearDesktopSession)
  app.on('before-quit', event => {
    if (quitConfirmed) return
    event.preventDefault()
    void confirmQuit()
  })
  app.whenReady().then(() => {
    app.setName('循阶')
    if (app.isPackaged) {
      markDesktopSession()
      const root = environmentRoot()
      desktopRuntime = new DesktopRuntime({
        source: packagedSource, root,
        versions: join(dirname(root), 'desktop-resources', basename(root)),
        payload: installerPayload(),
      })
    }
    firstRunPending = freshEnvironment()
    registerNativeFiles(isProductFrame)
    ipcMain.handle('xunjie:open-school-authorization', openSchoolAuthorization)
    registerAppInfo()
    const firstRunStages = new Set(['school-address-editable', 'connect-submittable'])
    const markedStages = new Set()
    ipcMain.on('xunjie:first-run-draft', (event, value) => {
      if (!rootWindow || event.sender !== rootWindow.webContents) return
      firstRunDraft = String(value ?? '').slice(0, 2048)
    })
    ipcMain.on('xunjie:take-first-run-draft', event => {
      if (!rootWindow || event.sender !== rootWindow.webContents) { event.returnValue = ''; return }
      event.returnValue = firstRunDraft
      firstRunDraft = ''
    })
    ipcMain.on('xunjie:startup-stage', (event, stage) => {
      if (!rootWindow || event.sender !== rootWindow.webContents) return
      if (!firstRunStages.has(stage) || markedStages.has(stage)) return
      markedStages.add(stage)
      startupTrace.trace(stage, 'ok')
    })
    const productSession = session.fromPartition(productPartition)
    productSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    productSession.setPermissionCheckHandler(() => false)
    const readingSession = session.fromPartition('persist:xunjie-web')
    readingSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    readingSession.setPermissionCheckHandler(() => false)
    readingSession.webRequest.onBeforeRequest((request, callback) => {
      callback({ cancel: !!runtimeOrigin && new URL(request.url).origin === runtimeOrigin })
    })
    ipcMain.on('xunjie:page-busy', (event, value) => {
      if (isProductFrame(event) && typeof value === 'boolean') pageBusy = value
    })
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' }] : []),
      { role: 'editMenu', label: '编辑' },
      { role: 'viewMenu', label: '查看', submenu: [
        { label: '打开资料目录', click: openFilesDirectory },
        { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' },
      ] },
      { role: 'windowMenu', label: '窗口' },
    ]))
    start()
  })
}
