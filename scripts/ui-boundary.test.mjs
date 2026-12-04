import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkUiBoundary, checkUiConsumers } from './check-ui-boundary.mjs'

test('formal UI imports and assets remain independent of the old application', async () => {
  assert.deepEqual(await checkUiBoundary(), [])
})

test('callers reach the UI package only through exported subpaths', async () => {
  assert.deepEqual(await checkUiConsumers(), [])
})

test('UI boundary detects escaped imports, undeclared dependencies, missing assets and broken exports', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-ui-boundary-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'package.json'), JSON.stringify({
    dependencies: { react: '^19.1.0' }, exports: { '.': './src/index.ts' },
  }))
  await writeFile(join(root, 'src/index.ts'), "import 'react'\nexport const value = 1\n")
  assert.deepEqual(await checkUiBoundary(root), [])
  await writeFile(join(root, 'src/index.ts'), "export * from '../../old-page'\nimport 'unlisted-package'\n")
  await writeFile(join(root, 'src/styles.css'), "@font-face { src: url('./missing.woff2') }\n")
  const errors = await checkUiBoundary(root)
  assert(errors.some(error => error.includes('../../old-page') && error.includes('escapes')))
  assert(errors.some(error => error.includes('unlisted-package') && error.includes('not a declared')))
  assert(errors.some(error => error.includes('missing.woff2') && error.includes('not found')))
  await writeFile(join(root, 'package.json'), JSON.stringify({ exports: { '.': './src/missing.ts' } }))
  assert((await checkUiBoundary(root)).some(error => error.includes('export .') && error.includes('missing file')))
})

test('consumer check rejects relative reach-in and undeclared subpaths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-ui-consumers-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'packages/ui/src'), { recursive: true })
  await mkdir(join(root, 'packages/ui/src/settings'), { recursive: true })
  await mkdir(join(root, 'packages/ui/src/styles/teacher'), { recursive: true })
  await mkdir(join(root, 'apps/web/src'), { recursive: true })
  await writeFile(join(root, 'packages/ui/package.json'), JSON.stringify({
    exports: { '.': './src/index.ts', './settings': './src/settings/index.ts', './styles/*': './src/styles/*' },
  }))
  await writeFile(join(root, 'packages/ui/src/index.ts'), 'export const value = 1\n')
  await writeFile(join(root, 'packages/ui/src/settings/index.ts'), 'export const a = 1\n')
  await writeFile(join(root, 'packages/ui/src/styles/teacher/teacher.css'), '.teacher { color: red }\n')
  await writeFile(join(root, 'apps/web/src/ok.ts'), "import { a } from '@xunjie/ui/settings'\nimport '@xunjie/ui/styles/teacher/teacher.css'\n")
  assert.deepEqual(await checkUiConsumers(join(root, 'packages/ui'), root), [])
  await writeFile(join(root, 'apps/web/src/bad.ts'),
    "import { a } from '../../../packages/ui/src/settings/Model'\nimport { b } from '@xunjie/ui/nope'\nimport { c } from '@xunjie/ui/styles/teacher/absent.css'\n")
  const errors = await checkUiConsumers(join(root, 'packages/ui'), root)
  assert(errors.some(error => error.includes('bad.ts') && error.includes('reaches into packages/ui')))
  assert(errors.some(error => error.includes('bad.ts') && error.includes('not a declared @xunjie/ui export')))
  assert(errors.some(error => error.includes('bad.ts') && error.includes('resolves to a missing file')))
})

test('stylesheet consumers follow the same exported-subpath rule', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xunjie-ui-css-consumers-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'packages/ui/src/workspace'), { recursive: true })
  await mkdir(join(root, 'apps/web/src'), { recursive: true })
  await writeFile(join(root, 'packages/ui/package.json'), JSON.stringify({
    exports: { './workspace': './src/workspace/index.ts', './workspace/*.css': './src/workspace/*.css' },
  }))
  await writeFile(join(root, 'packages/ui/src/workspace/RunPanel.css'), '.run-panel { color: red }\n')
  await writeFile(join(root, 'apps/web/src/ok.css'),
    "@import '@xunjie/ui/workspace/RunPanel.css';\n.icon { background: url('data:image/svg+xml;base64,AAAA'); mask: url(#clip); }\n")
  assert.deepEqual(await checkUiConsumers(join(root, 'packages/ui'), root), [])
  await writeFile(join(root, 'apps/web/src/bad.css'),
    "@import '../../../packages/ui/src/workspace/RunPanel.css';\n@import '@xunjie/ui/workspace/nope.css';\n")
  const errors = await checkUiConsumers(join(root, 'packages/ui'), root)
  assert(errors.some(error => error.includes('bad.css') && error.includes('reaches into packages/ui')))
  assert(errors.some(error => error.includes('bad.css') && error.includes('resolves to a missing file')))
})
