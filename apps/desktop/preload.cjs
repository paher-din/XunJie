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
    // 首启交接：轻量入口填写的学校地址只在这里落一次，正式入口取走后即清空。
    setFirstRunDraft: value => ipcRenderer.send('xunjie:first-run-draft', String(value ?? '')),
    onFirstRunReady: listener => {
      const receive = () => listener()
      ipcRenderer.on('xunjie:first-run-ready', receive)
      return () => ipcRenderer.removeListener('xunjie:first-run-ready', receive)
    },
    takeFirstRunDraft: () => {
      try { return ipcRenderer.sendSync('xunjie:take-first-run-draft') || undefined } catch { return undefined }
    },
    markStartupStage: stage => ipcRenderer.send('xunjie:startup-stage', String(stage ?? '')),
    applications: request => ipcRenderer.invoke('xunjie:file-applications', request),
    open: (request, applicationId) => ipcRenderer.invoke('xunjie:file-open', request, applicationId),
    appInfo: () => ipcRenderer.invoke('xunjie:app-info'),
    checkUpdate: () => ipcRenderer.invoke('xunjie:app-update-check'),
  })
}
