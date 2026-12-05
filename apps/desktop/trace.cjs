const { appendFileSync, existsSync, mkdirSync, renameSync, statSync } = require('node:fs')
const { join, resolve } = require('node:path')

// The desktop half of packages/product-runtime/src/startup-trace.ts. Both files
// write the same record shape; a test compares the field and stage lists.
const fields = ['attempt', 'stage', 'at', 'durationMs', 'elapsedMs', 'sinceStartMs', 'platform', 'digest', 'result', 'detail']
const stages = ['install-start', 'process-start', 'window-first-frame', 'resources-copy', 'resources-verify',
  'dependency-check', 'initdb', 'postgres-connectable', 'http-listen', 'business-owner-ready',
  'version-binding-commit', 'product-first-frame', 'school-address-editable', 'connect-submittable', 'reopen-request', 'reopen-responsive']
const byteLimit = 2 * 1024 * 1024
const resultCode = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

let state
let failures = 0
let origin = process.hrtime.bigint()

function enabled(root) {
  if (process.env.XUNJIE_STARTUP_DIAGNOSTICS === '1') return true
  if (process.env.XUNJIE_STARTUP_DIAGNOSTICS === '0') return false
  try { return existsSync(join(resolve(root), 'startup-diagnostics')) } catch { return false }
}

function configure({ root, attempt, digest }) {
  if (!root || !attempt) return
  state = { root: resolve(root), attempt: attempt.toLowerCase(), startedAt: Date.now(), digest }
  origin = process.hrtime.bigint()
  // Children inherit the identity and origin; they must not start their own.
  process.env.XUNJIE_STARTUP_ATTEMPT = state.attempt
  process.env.XUNJIE_STARTUP_STARTED_AT = String(state.startedAt)
  process.env.XUNJIE_STARTUP_DIAGNOSTICS = '1'
}

function adopt(child) {
  if (!state || !child) return
  state.digest ??= child
  process.env.XUNJIE_STARTUP_DIGEST = child
}

function trace(stage, result = 'ok', options = {}) {
  if (!state || failures >= 3 || !stages.includes(stage)) return
  try {
    const at = new Date()
    const record = {
      attempt: state.attempt, stage, at: at.toISOString(),
      elapsedMs: Number((process.hrtime.bigint() - origin) / 1000000n),
      sinceStartMs: at.getTime() - state.startedAt,
      platform: process.platform,
      ...(state.digest ? { digest: state.digest } : {}),
      result,
      ...(options.detail && resultCode.test(options.detail) ? { detail: options.detail } : {}),
    }
    const directory = join(state.root, 'logs')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, 'startup.jsonl')
    try {
      if (statSync(path).size > byteLimit) renameSync(path, join(directory, 'startup.1.jsonl'))
    } catch { /* The first record of an attempt has no earlier file. */ }
    appendFileSync(path, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  } catch { failures++ }
}

module.exports = { adopt, configure, enabled, fields, stages, trace }
