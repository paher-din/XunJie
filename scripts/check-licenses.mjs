import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const APACHE_SHA256 = 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'
const START = '<!-- npm-production:start -->'
const END = '<!-- npm-production:end -->'
const PERMISSIVE = new Set([
  '0BSD', 'AFL-2.1', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'CC0-1.0',
  'ISC', 'MIT', 'MPL-2.0', 'Unlicense', 'Zlib',
])
function workspaceManifests(root) {
  return [
    'package.json',
    ...['apps', 'packages'].flatMap(directory => {
      const path = join(root, directory)
      return existsSync(path) ? directoryNames(path).map(name => `${directory}/${name}/package.json`) : []
    }),
    'tools/xj-dev/package.json',
  ]
}

function directoryNames(directory) {
  return [...new Set(readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name))]
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function stripOuter(expression) {
  let value = expression.trim()
  while (value.startsWith('(') && value.endsWith(')')) value = value.slice(1, -1).trim()
  return value
}

function splitTop(expression, operator) {
  const parts = []
  let depth = 0
  let start = 0
  const needle = ` ${operator} `
  for (let index = 0; index < expression.length; index++) {
    const character = expression[index]
    if (character === '(') depth++
    else if (character === ')') depth--
    else if (depth === 0 && expression.startsWith(needle, index)) {
      parts.push(expression.slice(start, index).trim())
      start = index + needle.length
      index += needle.length - 1
    }
  }
  if (start === 0) return [expression.trim()]
  parts.push(expression.slice(start).trim())
  return parts
}

export function licenseAllowed(expression) {
  const value = stripOuter(expression)
  const alternatives = splitTop(value, 'OR')
  if (alternatives.length > 1) return alternatives.some(licenseAllowed)
  const requirements = splitTop(value, 'AND')
  if (requirements.length > 1) return requirements.every(licenseAllowed)
  const term = stripOuter(value)
  const [base] = term.split(/\s+WITH\s+/i)
  return PERMISSIVE.has(stripOuter(base))
}

function normalizeRepository(repositoryField, name, version) {
  if (repositoryField) {
    const url = typeof repositoryField === 'string' ? repositoryField : repositoryField.url
    if (typeof url === 'string' && url.length) {
      let value = url.trim()
      value = value.replace(/^git\+/, '')
      value = value.replace(/^github:/, 'https://github.com/')
      value = value.replace(/^gitlab:/, 'https://gitlab.com/')
      value = value.replace(/^bitbucket:/, 'https://bitbucket.org/')
      value = value.replace(/^git@([^:]+):/, 'https://$1/')
      value = value.replace(/^ssh:\/\/(?:git@)?/, 'https://')
      value = value.replace(/^git:\/\//, 'https://')
      value = value.replace(/^https:\/\/[^@/]+@/, 'https://')
      if (/^[\w.-]+\/[\w.-]+$/.test(value)) value = `https://github.com/${value}`
      return value.replace(/\.git$/, '')
    }
  }
  return `https://www.npmjs.com/package/${name}/v/${version}`
}

export function productionInventory(root = repository) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const rows = []
  const seen = new Set()
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key.startsWith('node_modules/') || entry.dev || entry.link) continue
    const manifestPath = join(root, key, 'package.json')
    const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {}
    const name = typeof manifest.name === 'string' ? manifest.name : key.slice('node_modules/'.length)
    if (name.startsWith('@xunjie/')) continue
    const version = entry.version ?? manifest.version ?? ''
    const identity = `${name}@${version}`
    if (seen.has(identity)) continue
    seen.add(identity)
    rows.push({
      name,
      version,
      license: entry.license ?? manifest.license ?? manifest.licenses ?? 'UNKNOWN',
      source: normalizeRepository(manifest.repository, name, version),
    })
  }
  return rows.sort((left, right) => left.name.localeCompare(right.name)
    || left.version.localeCompare(right.version, undefined, { numeric: true }))
}

function escapeCell(value) {
  return String(value).replaceAll('|', '\\|')
}

export function renderInventory(rows) {
  const counts = new Map()
  for (const row of rows) counts.set(row.license, (counts.get(row.license) ?? 0) + 1)
  const distribution = [...counts].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([license, count]) => `${license} ${count}`).join('、')
  const lines = [
    START,
    `_共 ${rows.length} 个生产依赖。许可证分布：${distribution}。_`,
    '',
    '| 组件 | 版本 | 许可证 | 来源 |',
    '| --- | --- | --- | --- |',
    ...rows.map(row => `| \`${row.name}\` | ${escapeCell(row.version)} | ${escapeCell(row.license)} | <${row.source}> |`),
    END,
  ]
  return lines.join('\n')
}

function replaceBlock(source, block) {
  const start = source.indexOf(START)
  const end = source.indexOf(END)
  if (start < 0 || end < start) throw new Error(`THIRD_PARTY_NOTICES.md is missing ${START} / ${END}`)
  return source.slice(0, start) + block + source.slice(end + END.length)
}

export async function checkLicenses(root = repository) {
  root = resolve(root)
  const errors = []

  const licensePath = join(root, 'LICENSE')
  if (!existsSync(licensePath)) errors.push('LICENSE: missing')
  else if (digest(await readFile(licensePath)) !== APACHE_SHA256)
    errors.push('LICENSE: bytes differ from the canonical Apache-2.0 text')

  const ccPath = join(root, 'LICENSES/CC-BY-4.0.txt')
  if (!existsSync(ccPath)) errors.push('LICENSES/CC-BY-4.0.txt: missing')
  else {
    const cc = await readFile(ccPath, 'utf8')
    if (!cc.includes('Attribution 4.0 International')
      || !cc.includes('Creative Commons Attribution 4.0 International Public License'))
      errors.push('LICENSES/CC-BY-4.0.txt: does not look like the CC BY 4.0 legal code')
  }

  for (const manifestPath of workspaceManifests(root)) {
    const path = join(root, manifestPath)
    if (!existsSync(path)) {
      errors.push(`${manifestPath}: missing`)
      continue
    }
    const manifest = JSON.parse(await readFile(path, 'utf8'))
    if (manifest.private !== true) errors.push(`${manifestPath}: expected a private workspace package`)
    if (manifest.license !== 'Apache-2.0') errors.push(`${manifestPath}: license must be Apache-2.0`)
  }

  const vendored = [
    ['components/alu-icarus-runtime/COPYING.icarus', 'Icarus GPL license'],
    ['components/alu-icarus-runtime/LICENSE-SCOPE.md', 'Icarus scope statement'],
    ['components/alu-icarus-runtime/source/iverilog.tar.gz', 'Icarus corresponding source'],
    ['components/alu-icarus-runtime/notices/Emscripten-LICENSE', 'Emscripten notice'],
    ['components/alu-experiment/LICENSE', 'ALU course license scope'],
    ['components/material-annotation/vendor/LICENSE-mark.js', 'mark.js license'],
    ['skills/LICENSE', 'skills license scope'],
    ['skills/LICENSE-mattpocock-skills.txt', 'Matt Pocock skills license'],
    ['skills/fix-layout-shift/LICENSE-emilkowalski-skills.txt', 'Emil Kowalski skill license'],
    ['skills/pr/CREDITS.md', 'show-me attribution'],
    ['.agents/skills/shadcn/LICENSE.md', 'shadcn skill license'],
    ['packages/ui/THIRD_PARTY_NOTICES.md', 'UI third-party notices'],
    ['packages/ui/src/icons/ATTRIBUTION.md', 'icon attribution'],
    ['packages/ui/src/assets/fonts/OFL.txt', 'UI font license'],
    ['packages/ui/src/assets/brand/LICENSE', 'brand asset scope'],
    ['apps/web/public/brand/LICENSE', 'web brand asset scope'],
    ['apps/web/public/fonts/OFL.txt', 'web font license'],
    ['NOTICE', 'project NOTICE'],
    ['LICENSING.md', 'license scope'],
    ['TRADEMARKS.md', 'trademark policy'],
    ['CONTRIBUTING.md', 'contribution policy'],
  ]
  for (const [path, label] of vendored) if (!existsSync(join(root, path))) errors.push(`${path}: missing ${label}`)

  const sproutSources = [
    ['docs/research/brand-ip/round-03/sprout-flat.png', 'e36865cbd4a52922bbfec77c3ca4f329ddc5e6aaf44648f13f806e40415adb9f'],
    ['docs/research/brand-ip/round-03/sprout-props-flat.png', '34e872e1468f9301f8634f3b72c3abb0fd3d417e3ab2679398b754f376f4ad3a'],
  ]
  for (const [path, expected] of sproutSources) {
    const source = join(root, path)
    if (!existsSync(source)) errors.push(`${path}: missing sprout source image`)
    else if (digest(await readFile(source)) !== expected) errors.push(`${path}: sprout source image hash mismatch`)
  }

  const noticesPath = join(root, 'THIRD_PARTY_NOTICES.md')
  if (!existsSync(noticesPath)) errors.push('THIRD_PARTY_NOTICES.md: missing')
  else {
    const notices = await readFile(noticesPath, 'utf8')
    for (const term of ['Icarus Verilog', 'mark.js', 'LXGW WenKai', 'Solar Icon Set', 'Kubai Icons',
      'OpenMoji', 'shadcn/ui', 'Base UI', 'Astryx', 'LobeHub', 'Octicons', 'Matt Pocock',
      'Emil Kowalski', 'Arize Phoenix', 'PDF.js', 'Digilent', 'impeccable', 'loading-ux'])
      if (!notices.includes(term)) errors.push(`THIRD_PARTY_NOTICES.md: missing ${term}`)
  }

  const rows = productionInventory(root)
  for (const row of rows) {
    if (row.license === 'UNKNOWN') errors.push(`${row.name}@${row.version}: no license declared`)
    else if (!licenseAllowed(row.license))
      errors.push(`${row.name}@${row.version}: ${row.license} is not an allowed production license`)
  }

  if (existsSync(noticesPath)) {
    const notices = await readFile(noticesPath, 'utf8')
    const expected = renderInventory(rows)
    try {
      const updated = replaceBlock(notices, expected)
      if (updated !== notices) errors.push('THIRD_PARTY_NOTICES.md: generated npm inventory is stale; run node scripts/check-licenses.mjs --write')
    } catch (error) {
      errors.push(error.message)
    }
  }

  return errors
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help')) {
    console.log('Usage: node scripts/check-licenses.mjs [--write]\nChecks the Apache/CC texts, workspace metadata, vendored licenses and production dependency inventory.\n--write regenerates the npm-production block in THIRD_PARTY_NOTICES.md.')
    return
  }
  if (args.includes('--write')) {
    const path = join(repository, 'THIRD_PARTY_NOTICES.md')
    const source = await readFile(path, 'utf8')
    await writeFile(path, replaceBlock(source, renderInventory(productionInventory(repository))))
    console.log('Updated the npm production inventory in THIRD_PARTY_NOTICES.md')
  }
  const errors = await checkLicenses(repository)
  for (const error of errors) console.error(`[licenses] ${error}`)
  if (errors.length) process.exitCode = 1
  else console.log(`[licenses] ok: ${productionInventory(repository).length} production dependencies, Apache-2.0 texts and vendored notices verified`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`[licenses] ${error.message}`); process.exitCode = 1 })
}
