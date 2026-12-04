import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkSecrets } from './check-secrets.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-secrets-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q'], { cwd: root })
  return root
}

async function track(root, files) {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, content)
  }
  execFileSync('git', ['add', '-A'], { cwd: root })
}

test('the repository carries no recognizable credential', async () => {
  assert.deepEqual(await checkSecrets(), [])
})

test('credential shapes and tracked environment files are reported', async t => {
  const root = await fixture(t)
  // Built at runtime so this test file never matches the patterns it asserts on.
  const aws = 'AKIA' + 'B'.repeat(16)
  const github = 'ghp_' + 'c'.repeat(36)
  const aliyun = 'LTAI' + 'd'.repeat(16)
  const jwt = 'eyJ' + 'e'.repeat(12) + '.eyJ' + 'f'.repeat(12) + '.' + 'g'.repeat(12)
  const pem = '-----BEGIN ' + 'RSA PRIVATE KEY-----'
  await track(root, {
    'src/clean.ts': `export const aws = '${aws.slice(0, 4)}'\n`,
    'src/leak.ts': `const id = '${aws}'\nconst token = "${github}"\n`,
    'docs/notes.md': `key ${aliyun}\nsession ${jwt}\n${pem}\n`,
    '.env': 'TOKEN=1\n',
    '.env.example': 'TOKEN=\n',
  })
  const errors = await checkSecrets(root)
  assert(errors.some(error => error.startsWith('src/leak.ts:1:') && error.includes('AWS access key id')))
  assert(errors.some(error => error.startsWith('src/leak.ts:2:') && error.includes('GitHub token')))
  assert(errors.some(error => error.startsWith('docs/notes.md:1:') && error.includes('Aliyun access key id')))
  assert(errors.some(error => error.startsWith('docs/notes.md:2:') && error.includes('JSON web token')))
  assert(errors.some(error => error.startsWith('docs/notes.md:3:') && error.includes('private key block')))
  assert(errors.some(error => error.startsWith('.env:') && error.includes('tracked environment file')))
  assert(!errors.some(error => error.startsWith('.env.example')))
  assert(!errors.some(error => error.startsWith('src/clean.ts')))
})
