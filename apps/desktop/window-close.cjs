async function dismissRootWindow({ platform, probe, showTray, hide, destroy, scheduleIdleStop, gone }) {
  if (platform !== 'darwin') {
    if (gone()) return 'ignored'
    if (!showTray()) return 'open'
    hide()
    scheduleIdleStop()
    return 'hidden'
  }
  const background = await probe()
  if (gone()) return 'ignored'
  if (!background) {
    destroy()
    return 'destroyed'
  }
  showTray()
  hide()
  return 'hidden'
}

module.exports = { dismissRootWindow }
