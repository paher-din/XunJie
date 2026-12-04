import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Credential shapes that are unambiguous enough to fail a build on. A scanner
 * that also guesses at `password: '...'` assignments drowns every test fixture
 * in false positives and gets switched off, so only vendor-shaped secrets live
 * here. Anything else stays a review judgement.
 */
const PATTERNS = [
  ['private key block', /-----BEGIN (?:RSA|OPENSSH|EC|DSA|PGP|ENCRYPTED) PRIVATE KEY-----/],
  ['AWS access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['Aliyun access key id', /\bLTAI[A-Za-z0-9]{12,20}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,})\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
  ['OpenAI key', /\bsk-(?:proj-)?[A-Za-z0-9]{20,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['JSON web token', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
]

const ENV_FILE = /^\.env(?:\..+)?$/
const ENV_ALLOWED = /^\.env\.(?:example|sample|template)$/
const MAX_BYTES = 2 * 1024 * 1024

function trackedFiles(root) {
  if (!existsSync(join(root, '.git'))) return []
  const output = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return output.split('\0').filter(Boolean)
}

export async function checkSecrets(root = repository) {
  root = resolve(root)
  const errors = []
  for (const file of trackedFiles(root)) {
    const path = relative(root, join(root, file)).split('\\').join('/')
    if (ENV_FILE.test(basename(path)) && !ENV_ALLOWED.test(basename(path))) {
      errors.push(`${path}: tracked environment file can carry real credentials`)
    }
    let source
    try {
      source = await readFile(join(root, file), 'utf8')
    } catch {
      continue
    }
    if (source.includes('\0') || source.length > MAX_BYTES) continue
    const lines = source.split('\n')
    for (const [name, pattern] of PATTERNS) {
      for (let index = 0; index < lines.length; index += 1) {
        if (pattern.test(lines[index])) errors.push(`${path}:${index + 1}: ${name}`)
      }
    }
  }
  return errors
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = await checkSecrets()
  if (errors.length) {
    for (const error of errors) console.error(error)
    process.exitCode = 1
  } else console.log('Secrets: no tracked file carries a recognizable credential or environment file.')
}
