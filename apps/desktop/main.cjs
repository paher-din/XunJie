const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, session, shell } = require('electron')
const { createExternalReader } = require('./external-reader.cjs')
const { register: registerNativeFiles } = require('./native-files.cjs')
const { existsSync, readFileSync, realpathSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')
const { homedir } = require('node:os')
const { DesktopRuntime, runtimeOrigin: checkedOrigin, runtimeStatus, sha256 } = require('./runtime.cjs')

const repository = join(__dirname, '..', '..')
const packagedSource = join(process.resourcesPath, 'xunjie')
const productPartition = 'persist:xunjie'
const isMac = process.platform === 'darwin'
let runtimeOrigin = ''
let rootWindow
let tray
let launch
let closing = false
let closeConfirmed = false
let quitting = false
let quitConfirmed = false
let startupError = false
let pageBusy = false
let desktopRuntime

function environmentRoot() {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : isMac ? join(homedir(), 'Library', 'Application Support')
      : process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  return process.env.XUNJIE_DESKTOP_ROOT || join(base, 'XunJie', 'environments', 'default')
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

function showRoot() {
  if (quitting) return
  if (!rootWindow && runtimeOrigin) { createRoot(); return }
  if (!rootWindow) return
  if (rootWindow.isMinimized()) rootWindow.restore()
  rootWindow.show()
  rootWindow.focus()
  tray?.destroy()
  tray = undefined
}

function showTray() {
  if (isMac || tray) return
  const logo = app.isPackaged ? join(packagedSource, 'web', 'brand', 'xunjie-logo', 'favicon-32.png')
    : join(repository, 'apps', 'web', 'public', 'brand', 'xunjie-logo', 'favicon-32.png')
  const image = nativeImage.createFromPath(logo)
  if (image.isEmpty()) return
  tray = new Tray(image)
  tray.setToolTip('循阶')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开循阶', click: showRoot },
    { label: '退出循阶', click: () => app.quit() },
  ]))
  tray.on('click', showRoot)
}

async function pageHasUnsavedWork() {
  if (!rootWindow || rootWindow.isDestroyed() || !isRuntimeEntry(rootWindow.webContents.getURL())) return false
  // Exercise the same guards used by the browser, before stopping a service that may still be saving.
  try {
    return await rootWindow.webContents.executeJavaScript(`(() => {
      const event = new Event('beforeunload', { cancelable: true });
      return !window.dispatchEvent(event);
    })()`)
  } catch { return true }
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

function createRoot() {
  const window = new BrowserWindow({
    width: 1440, height: 920, minWidth: 960, minHeight: 560,
    show: false, title: '循阶', backgroundColor: '#ffffff',
    webPreferences: {
      ...productWebPreferences(),
      // A hidden work window continues to run its existing renderer-owned experiments.
      backgroundThrottling: false,
      preload: join(__dirname, 'preload.cjs'),
    },
  })
  rootWindow = window
  pageBusy = false
  window.once('ready-to-show', () => window.show())
  window.on('closed', () => { if (rootWindow === window) { rootWindow = undefined; pageBusy = false; closeConfirmed = false } })
  window.on('close', event => {
    if (quitConfirmed || closeConfirmed) { closeConfirmed = false; return }
    event.preventDefault()
    if (closing || quitting) return
    closing = true
    void hasActiveWork().then(async active => {
      if (window.isDestroyed() || quitting) return
      if (active || await pageHasUnsavedWork() || pageBusy) {
        if (window.isDestroyed() || quitting) return
        showTray()
        if (isMac || tray) window.hide()
        return
      }
      closeConfirmed = true
      window.close()
    }).finally(() => { closing = false })
  })
  window.webContents.on('will-prevent-unload', event => {
    if (quitConfirmed) event.preventDefault()
    else { showTray(); if (isMac || tray) window.hide() }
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
  void window.loadURL(runtimeOrigin).catch(error => {
    if (quitting) return
    void showStartupError(error)
    if (!window.isDestroyed()) {
      rootWindow = undefined
      window.destroy()
    }
  })
}

async function showStartupError(error) {
  const installer = process.platform === 'win32' && error.installer
  const canInstall = installer && typeof installer.path === 'string' && /\.exe$/i.test(installer.path)
    && typeof installer.sha256 === 'string' && existsSync(installer.path)
  startupError = true
  const response = await dialog.showMessageBox({
    type: 'error', title: '循阶', message: '循阶暂时无法打开', detail: error.message,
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
  launch = (async () => {
    try {
      runtimeOrigin = await (desktopRuntime ? desktopRuntime.start() : developmentRuntime())
      if (!quitting) showRoot()
    } catch (error) {
      if (!quitting) setImmediate(() => { if (!quitting) void showStartupError(error) })
    } finally { launch = undefined }
  })()
}

async function confirmQuit() {
  if (quitting) return
  quitting = true
  try {
    await launch
    const [active, dirty] = await Promise.all([hasActiveWork(), pageHasUnsavedWork()])
    if (active || dirty) {
      const options = {
        type: 'warning', title: '循阶', message: '结束当前工作并退出循阶？',
        detail: '进行中的本机任务会结束。尚未保存的编辑可能丢失。',
        buttons: ['返回循阶', '结束并退出'], defaultId: 0, cancelId: 0,
      }
      const response = await (rootWindow ? dialog.showMessageBox(rootWindow, options) : dialog.showMessageBox(options))
      if (response.response !== 1) {
        quitting = false
        showRoot()
        return
      }
      if (pageBusy && rootWindow) {
        await rootWindow.webContents.executeJavaScript(`window.dispatchEvent(new Event('xunjie:desktop-drain'))`).catch(() => {})
      }
    }
    await desktopRuntime?.stop()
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
  app.on('second-instance', showRoot)
  app.on('activate', showRoot)
  app.on('window-all-closed', () => { if (!isMac && !launch && !quitting && !startupError) app.quit() })
  app.on('before-quit', event => {
    if (quitConfirmed) return
    event.preventDefault()
    void confirmQuit()
  })
  app.whenReady().then(() => {
    app.setName('循阶')
    if (app.isPackaged) {
      const root = environmentRoot()
      desktopRuntime = new DesktopRuntime({
        source: packagedSource, root,
        versions: join(dirname(root), 'desktop-resources', basename(root)),
      })
    }
    registerNativeFiles(isProductFrame)
    ipcMain.handle('xunjie:open-school-authorization', openSchoolAuthorization)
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
      { role: 'viewMenu', label: '查看', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
      { role: 'windowMenu', label: '窗口' },
      ...(!isMac ? [{ label: '循阶', submenu: [{ label: '退出循阶', accelerator: 'Ctrl+Q', click: () => app.quit() }] }] : []),
    ]))
    start()
  })
}
