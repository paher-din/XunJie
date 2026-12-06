/**
 * The title-bar close on Windows and Linux is an exit request; only macOS keeps
 * the window's own close semantics (destroy a clean window, hide one that has
 * background work). Returns the action the caller must perform.
 */
async function dismissRootWindow({ platform, probe, hide, destroy, gone }) {
  if (platform !== 'darwin') return 'quit'
  const background = await probe()
  if (gone()) return 'ignored'
  if (!background) {
    destroy()
    return 'destroyed'
  }
  hide()
  return 'hidden'
}

module.exports = { dismissRootWindow }
