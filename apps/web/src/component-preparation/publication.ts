import { acceptsState, manifestDependencies, runtimeAdapter, type ComponentImport } from '@xunjie/contracts/components'
import { preparedManifest } from './prepared-manifest'
import { decodeBase64, detectDevice, missingFeatures } from './device'
import { runSelfTest } from './self-test'
import { selfCheckIcarus } from '../tool-execution/icarus-runtime'

export async function reviewPreparation(bundle: ComponentImport) {
  const { manifest } = bundle
  if (manifest.formatVersion === 1) return
  const missing = missingFeatures(detectDevice(), manifest.environment?.requiredFeatures ?? [])
  if (missing.length) throw new Error('浏览器缺少 ' + missing.join('、'))
  const selfTest = manifest.selfTest
  if (manifestDependencies(manifest).length && (!selfTest || !('steps' in selfTest))) throw new Error('脚本依赖需要在学生端执行准备步骤')
  const runtime = runtimeAdapter(manifest)
  if (runtime && (!selfTest || !('fixture' in selfTest))) throw new Error('缺少运行时自检样例')
  if (!selfTest) return
  if ('checks' in selfTest) {
    for (const check of selfTest.checks) {
      const restored: unknown = JSON.parse(JSON.stringify(check.sampleState))
      if (acceptsState(manifest.stateShape, restored) !== check.expectValid) throw new Error(check.checkId + '：状态往返结果与预期不符')
    }
    return
  }
  if ('fixture' in selfTest) {
    if (!runtime) throw new Error('缺少自检对应的浏览器运行时')
    const resources: Record<string, Uint8Array> = {}
    for (const pin of runtime.resources) {
      const file = bundle.runtimeResources?.find(item => item.resourceId === pin.resourceId)
      if (!file) throw new Error('缺少运行资源 ' + pin.path)
      resources[pin.path] = decodeBase64(file.contentBase64)
    }
    await selfCheckIcarus(runtime.bundleIdentity, resources, selfTest.fixture, selfTest.timeoutMs)
    return
  }
  const binding = { key: 'preview', definition: { manifest, digest: manifest.entry.sha256 },
    configuration: { title: manifest.title }, materialIds: [] }
  const dependencies = manifestDependencies(manifest).map(pin => {
    const file = bundle.dependencies?.find(item => item.resourceId === pin.resourceId)
    if (!file) throw new Error('缺少依赖 ' + pin.dependencyId)
    return { dependencyId: pin.dependencyId, bytes: decodeBase64(file.contentBase64) }
  })
  const viewUrl = URL.createObjectURL(new Blob([Uint8Array.from(decodeBase64(bundle.contentBase64))], { type: 'text/html' }))
  try {
    const outcome = await runSelfTest({ binding, manifest: preparedManifest(binding), initialContent: manifest.initialState,
      dependencies, preparationId: crypto.randomUUID(), viewUrl })
    const failed = outcome.checks.find(check => check.verification !== 'verified')
    if (failed || outcome.interrupted) throw new Error(failed ? failed.checkId + '：' + failed.reason : '准备自检中断')
  } finally { URL.revokeObjectURL(viewUrl) }
}
