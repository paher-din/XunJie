import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { watchDesktopSession } from '../dist/desktop-watch.js'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const DEAD_PID = 2_000_000_000

async function session(t, pid) {
  const root = await mkdtemp(join(tmpdir(), 'xj-desktop-watch-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  if (pid !== undefined) await writeFile(join(root, 'desktop-session.json'), JSON.stringify({ pid }))
  return root
}

function watcher(root, overrides = {}) {
  const state = { stops: 0, exits: [] }
  const watch = watchDesktopSession({
    root,
    stop: async () => { state.stops += 1 },
    intervalMs: 10,
    identityMs: 10_000,
    graceMs: 0,
    shutdownMs: 50,
    exit: code => state.exits.push(code),
    ...overrides,
  })
  return { state, watch }
}

test('the daemon stops once the desktop process disappears', async t => {
  const root = await session(t, DEAD_PID)
  const { state } = watcher(root)
  for (let i = 0; i < 50 && state.exits.length === 0; i++) await wait(10)
  assert.equal(state.stops, 1)
  assert.deepEqual(state.exits, [0])
})

test('a live desktop process keeps the runtime warm', async t => {
  const root = await session(t, process.pid)
  const { state, watch } = watcher(root)
  await wait(120)
  assert.equal(state.stops, 0)
  assert.deepEqual(state.exits, [])
  watch.stop()
})

test('a restarted desktop app is adopted, not treated as a replacement', async t => {
  const previous = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: 'ignore' })
  t.after(() => previous.kill())
  const root = await session(t, previous.pid)
  const { state, watch } = watcher(root, { identityMs: 10 })
  await wait(40)
  await writeFile(join(root, 'desktop-session.json'), JSON.stringify({ pid: process.pid }))
  await wait(120)
  assert.equal(state.stops, 0)
  assert.deepEqual(state.exits, [])
  watch.stop()
})

test('a missing marker stops the runtime after the start grace period', async t => {
  const root = await session(t)
  const { state } = watcher(root, { graceMs: 0 })
  for (let i = 0; i < 50 && state.exits.length === 0; i++) await wait(10)
  assert.equal(state.stops, 1)
  assert.deepEqual(state.exits, [0])
})

test('a marker removed after the app was seen stops the runtime', async t => {
  const root = await session(t, process.pid)
  const { state, watch } = watcher(root)
  await wait(30)
  await unlink(join(root, 'desktop-session.json'))
  for (let i = 0; i < 80 && state.exits.length === 0; i++) await wait(10)
  assert.equal(state.stops, 1)
  assert.deepEqual(state.exits, [0])
  watch.stop()
})
