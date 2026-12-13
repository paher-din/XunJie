import { useState } from 'react'
import type { PluginCatalogEntry } from '@xunjie/contracts/agent-plugins'
import { Button } from '@xunjie/ui/foundation'
import { supportsComponentContracts } from '@xunjie/contracts/course-component-design'
import bundledManifest from '../../../../plugins/teacher-component-design/plugin.json'
import { pluginPreview, pluginRequest, type DraftPlugins, type PluginScope } from './plugins'

const files = import.meta.glob<string>('../../../../plugins/teacher-component-design/{plugin.json,skills/**/*.md}', {
  query: '?raw', import: 'default',
})

export const BUNDLED_COMPONENT_PLUGIN_VERSION = bundledManifest.version

function parseVersion(version: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(part => Number.parseInt(part, 10) || 0)
  return [major, minor, patch]
}

export function isBundledComponentPluginOutdated(version: string) {
  const actual = parseVersion(version)
  const bundled = parseVersion(BUNDLED_COMPONENT_PLUGIN_VERSION)
  for (let i = 0; i < 3; i++) {
    if (actual[i]! !== bundled[i]!) return actual[i]! < bundled[i]!
  }
  return false
}

export function ComponentPluginSetup({ scope, catalog, readOnly, scenario = 'teacher-assistant' }: {
  scope: PluginScope; catalog: DraftPlugins['catalog']; readOnly: boolean
  scenario?: PluginCatalogEntry['manifest']['scenarios'][number]
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (catalog.loading) return null
  if (catalog.error) return <p role="alert">无法读取插件。<Button variant="outline" onClick={catalog.retry}>重试</Button></p>
  const installed = catalog.entries.find(item => item.manifest.id === 'teacher-component-design')
  const compatible = !!installed
    && supportsComponentContracts(installed.manifest.version)
    && installed.manifest.scenarios.includes(scenario)
    && !isBundledComponentPluginOutdated(installed.manifest.version)
  const needsUpgrade = !!installed && !compatible

  async function enable() {
    setBusy(true); setError('')
    try {
      let manifest = compatible ? installed?.manifest : undefined
      if (!manifest) {
        const bundle = { files: await Promise.all(Object.entries(files).map(async ([path, load]) => ({
          path: path.split('/teacher-component-design/')[1]!, text: await load(),
        }))) }
        const preview = pluginPreview.parse(await pluginRequest(scope, 'plugins/preview', bundle))
        await pluginRequest(scope, 'plugins/install', { ...bundle, digest: preview.digest })
        manifest = preview.manifest
      }
      await pluginRequest(scope, 'plugins/enable', { pluginId: manifest.id, version: manifest.version, enabled: true })
    } catch { setError('插件设置未完成，请重试。') } finally { setBusy(false) }
  }

  const label = busy
    ? '正在准备…'
    : needsUpgrade
      ? (installed.enabled ? `更新到 ${BUNDLED_COMPONENT_PLUGIN_VERSION}` : '更新并启用')
      : compatible ? '启用插件' : '安装并启用'

  return <div className="cd-plugin-setup">
    <span>{needsUpgrade
      ? `当前组件设计插件为 v${installed.manifest.version}，可更新至 v${BUNDLED_COMPONENT_PLUGIN_VERSION}。新版显示制作进度，审稿修订会沿用同一份草稿。`
      : '共创需要「课程组件设计」插件。'}</span>
    <Button variant="outline" disabled={busy || readOnly} onClick={() => void enable()}>{label}</Button>
    {error && <span role="alert">{error}</span>}
  </div>
}
