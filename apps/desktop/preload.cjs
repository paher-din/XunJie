const { contextBridge, ipcRenderer } = require('electron/renderer')

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('xunjieDesktop', {
    available: true,
    setPageBusy: busy => ipcRenderer.send('xunjie:page-busy', busy),
    openSchoolAuthorization: url => ipcRenderer.invoke('xunjie:open-school-authorization', url),
    onSchoolAuthorized: listener => {
      const receive = (_event, requestId) => listener(requestId)
      ipcRenderer.on('xunjie:school-authorized', receive)
      return () => ipcRenderer.removeListener('xunjie:school-authorized', receive)
    },
    applications: request => ipcRenderer.invoke('xunjie:file-applications', request),
    open: (request, applicationId) => ipcRenderer.invoke('xunjie:file-open', request, applicationId),
    appInfo: () => ipcRenderer.invoke('xunjie:app-info'),
    checkUpdate: () => ipcRenderer.invoke('xunjie:app-update-check'),
  })
}
