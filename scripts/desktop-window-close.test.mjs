import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { dismissRootWindow } = require(join(root, 'apps/desktop/window-close.cjs'))

function harness(platform, { background = false, release, gone = false } = {}) {
  const events = []
  let settle
  const gate = new Promise(resolve => { settle = resolve })
  const pending = dismissRootWindow({
    platform,
    probe: () => {
      events.push('probe')
      return (release ? gate : Promise.resolve(background)).then(value => value ?? background)
    },
    hide: () => events.push('hide'),
    destroy: () => events.push('destroy'),
    gone: () => gone,
  })
  return { events, pending, settle }
}

test('windows and linux close request an exit without touching the window first', async () => {
  for (const platform of ['win32', 'linux']) {
    const { events, pending, settle } = harness(platform, { release: true })
    await Promise.resolve()
    assert.deepEqual(events, [], platform)
    assert.equal(await pending, 'quit')
    settle(true)
    assert.deepEqual(events, [], platform)
  }
})

test('mac close waits for the probe, then destroys a clean window or hides an active one', async () => {
  const clean = harness('darwin', { release: true, background: false })
  await Promise.resolve()
  assert.deepEqual(clean.events, ['probe'])
  clean.settle(false)
  assert.equal(await clean.pending, 'destroyed')
  assert.deepEqual(clean.events, ['probe', 'destroy'])

  const active = harness('darwin', { release: true, background: true })
  await Promise.resolve()
  assert.deepEqual(active.events, ['probe'])
  active.settle(true)
  assert.equal(await active.pending, 'hidden')
  assert.deepEqual(active.events, ['probe', 'hide'])
})

test('a window that disappeared during the probe is not touched again', async () => {
  const { events, pending, settle } = harness('darwin', { release: true, background: true, gone: true })
  await Promise.resolve()
  settle(true)
  assert.equal(await pending, 'ignored')
  assert.deepEqual(events, ['probe'])
})

test('the title-bar close delegates dismissal and turns every exit platform into a quit', () => {
  const source = readFileSync(join(root, 'apps/desktop/main.cjs'), 'utf8')
  const start = source.indexOf("window.on('close'")
  const end = source.indexOf("window.webContents.on('will-prevent-unload'")
  assert.ok(start > 0 && end > start)
  const close = source.slice(start, end)
  assert.match(close, /dismissRootWindow\(/)
  assert.match(close, /action === 'quit'[\s\S]*confirmQuit\(\)/)
  assert.doesNotMatch(close, /hasActiveWork|pageHasUnsavedWork|showTray|scheduleIdleStop/)
})
