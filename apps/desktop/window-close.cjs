async function dismissRootWindow({ platform, probe, showTray, hide, destroy, scheduleIdleStop, gone }) {
  const background = await probe()
  if (gone()) return 'ignored'
  if (platform === 'darwin' && !background) {
    destroy()
    return 'destroyed'
  }
  const trayReady = showTray()
  if (platform === 'darwin') {
    hide()
    return 'hidden'
  }
  if (!trayReady) return 'open'
  hide()
  scheduleIdleStop()
  return 'hidden'
}

module.exports = { dismissRootWindow }
