const { contextBridge, ipcRenderer } = require('electron/renderer')
if (process.isMainFrame) contextBridge.exposeInMainWorld('xunjieReader', {
  open: id => ipcRenderer.invoke('xunjie:reader-open', id),
  applications: () => ipcRenderer.invoke('xunjie:reader-choices'),
  setMenuOpen: open => ipcRenderer.send('xunjie:reader-menu', open),
})
