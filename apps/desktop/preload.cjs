const { contextBridge, ipcRenderer } = require('electron/renderer')

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('xunjieDesktop', {
    available: true,
    applications: request => ipcRenderer.invoke('xunjie:file-applications', request),
    open: (request, applicationId) => ipcRenderer.invoke('xunjie:file-open', request, applicationId),
  })
}
