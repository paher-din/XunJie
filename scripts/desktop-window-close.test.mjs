import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { dismissRootWindow } = require(join(root, 'apps/desktop/window-close.cjs'))

function harness(platform, { trayReady = true, background = false, release } = {}) {
  const events = []
  let settle
  const gate = new Promise(resolve => { settle = resolve })
  const pending = dismissRootWindow({
    platform,
    probe: () => {
      events.push('probe')
      return (release ? gate : Promise.resolve(background)).then(value => value ?? background)
    },
    showTray: () => { events.push('tray'); return trayReady },
    hide: () => events.push('hide'),
    destroy: () => events.push('destroy'),
    scheduleIdleStop: () => events.push('idle'),
    gone: () => false,
  })
  return { events, pending, settle }
}

test('windows and linux close hide before any active-work probe', async () => {
  for (const platform of ['win32', 'linux']) {
    const { events, pending, settle } = harness(platform, { release: true })
    await Promise.resolve()
    assert.deepEqual(events, ['tray', 'hide', 'idle'], platform)
    settle(true)
    assert.equal(await pending, 'hidden')
    assert.deepEqual(events, ['tray', 'hide', 'idle'], platform)
  }
})

test('a missing tray leaves the window open without waiting for the probe', async () => {
  const { events, pending, settle } = harness('win32', { trayReady: false, release: true })
  await Promise.resolve()
  assert.deepEqual(events, ['tray'])
  settle(true)
  assert.equal(await pending, 'open')
  assert.deepEqual(events, ['tray'])
})

test('mac close waits for the probe, then destroys a clean window or hides an active one', async () => {
  const clean = harness('darwin', { release: true, background: false })
  await Promise.resolve()
  assert.deepEqual(clean.events, ['probe'])
  clean.settle(false)
  assert.equal(await clean.pending, 'destroyed')
  assert.deepEqual(clean.events, ['probe', 'destroy'])

  const active = harness('darwin', { release: true, background: true, trayReady: false })
  await Promise.resolve()
  assert.deepEqual(active.events, ['probe'])
  active.settle(true)
  assert.equal(await active.pending, 'hidden')
  assert.deepEqual(active.events, ['probe', 'tray', 'hide'])
})

test('the title-bar close handler delegates dismissal and does not probe on its own', () => {
  const source = readFileSync(join(root, 'apps/desktop/main.cjs'), 'utf8')
  const start = source.indexOf("window.on('close'")
  const end = source.indexOf("window.webContents.on('will-prevent-unload'")
  assert.ok(start > 0 && end > start)
  const close = source.slice(start, end)
  assert.match(close, /dismissRootWindow\(/)
  assert.doesNotMatch(close, /hasActiveWork|pageHasUnsavedWork/)
})
