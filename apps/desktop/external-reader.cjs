const { BrowserWindow, WebContentsView, ipcMain, dialog } = require('electron/main')
const { join } = require('node:path')
const urlApplications = require('./url-applications.cjs')

const readers = new Map()
let registered = false

function registerHandlers() {
  if (registered) return
  registered = true
  function trusted(event) {
    const reader = readers.get(event.sender.id)
    if (!reader || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== reader.toolbarUrl)
      throw new Error('Unknown reader')
    return reader
  }
  ipcMain.handle('xunjie:reader-open', async (event, id) => {
    const reader = trusted(event)
    await urlApplications.open(reader.view.webContents.getURL(), id)
  })
  ipcMain.handle('xunjie:reader-choices', event => {
    const reader = trusted(event)
    return urlApplications.applications(reader.view.webContents.getURL())
  })
  ipcMain.on('xunjie:reader-menu', (event, open) => {
    const reader = trusted(event)
    reader.menuOpen = open === true
    reader.resize()
  })
}

// authorization contains the exact returnUrl from the pending request and a callback.
function createExternalReader({ url, parent, authorization }) {
  const initial = urlApplications.webUrl(url)
  let returnUrl
  if (authorization) {
    returnUrl = urlApplications.webUrl(authorization.returnUrl)
    const parsed = new URL(returnUrl)
    if (!authorization.requestId || parsed.searchParams.get('schoolAuthorization') !== authorization.requestId
      || typeof authorization.onReturn !== 'function') throw new Error('Invalid authorization handoff')
  }
  const toolbarUrl = new URL('/reader.html', urlApplications.webUrl(parent.webContents.getURL())).href
  registerHandlers()
  const window = new BrowserWindow({ width: 1100, height: 780, minWidth: 720, minHeight: 560,
    parent, show: false, title: '循阶 · 网页',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
  const view = new WebContentsView({ webPreferences: { partition: 'persist:xunjie-web', contextIsolation: true,
    sandbox: true, nodeIntegration: false, webSecurity: true, allowRunningInsecureContent: false } })
  const toolbar = new WebContentsView({ webPreferences: { preload: join(__dirname, 'reader-preload.cjs'),
    contextIsolation: true, sandbox: true, nodeIntegration: false } })
  toolbar.setBackgroundColor('#00000000')
  window.contentView.addChildView(view)
  window.contentView.addChildView(toolbar)
  const reader = { window, view, toolbarUrl, menuOpen: false, resize }
  readers.set(toolbar.webContents.id, reader)
  function resize() {
    const [width, height] = window.getContentSize()
    view.setBounds({ x: 0, y: 52, width, height: Math.max(0, height - 52) })
    toolbar.setBounds({ x: 0, y: 0, width, height: reader.menuOpen ? height : 52 })
  }
  function finishAuthorization(target) {
    if (!returnUrl || target !== returnUrl) return false
    try { authorization.onReturn(authorization.requestId) }
    finally { if (!window.isDestroyed()) window.close() }
    return true
  }
  function navigate(event, target) {
    if (returnUrl && target === returnUrl) {
      event.preventDefault()
      finishAuthorization(target)
      return
    }
    try { urlApplications.webUrl(target) } catch { event.preventDefault() }
  }
  view.webContents.on('will-navigate', navigate)
  view.webContents.on('will-redirect', navigate)
  view.webContents.setWindowOpenHandler(({ url: target }) => {
    if (!finishAuthorization(target)) {
      try { createExternalReader({ url: target, parent, authorization }) } catch { /* Ignore unsupported schemes. */ }
    }
    return { action: 'deny' }
  })
  const protectToolbar = (event, target) => { if (target !== toolbarUrl) event.preventDefault() }
  toolbar.webContents.on('will-navigate', protectToolbar)
  toolbar.webContents.on('will-redirect', protectToolbar)
  toolbar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.on('resize', resize)
  window.once('closed', () => { readers.delete(toolbar.webContents.id); if (!view.webContents.isDestroyed()) view.webContents.close(); if (!toolbar.webContents.isDestroyed()) toolbar.webContents.close() })
  resize()
  function reportLoadError(error) {
    if (window.isDestroyed() || error?.code === 'ERR_ABORTED' || error?.errno === -3) return
    void dialog.showMessageBox(window, { type: 'error', message: '网页无法打开', detail: '请检查网络连接后重试。' }).catch(() => {})
  }
  void toolbar.webContents.loadURL(toolbarUrl).then(() => {
    if (!window.isDestroyed()) window.show()
  }).catch(error => {
    if (!window.isDestroyed()) window.show()
    reportLoadError(error)
  })
  void view.webContents.loadURL(initial).catch(reportLoadError)
  return window
}
module.exports = { createExternalReader }
