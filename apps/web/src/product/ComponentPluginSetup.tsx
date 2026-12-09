import { useState } from 'react'
import type { PluginCatalogEntry } from '@xunjie/contracts/agent-plugins'
import { Button } from '@xunjie/ui/foundation'
import { supportsComponentContracts } from '@xunjie/contracts/course-component-design'
import { pluginPreview, pluginRequest, type DraftPlugins, type PluginScope } from './plugins'

const files = import.meta.glob<string>('../../../../plugins/teacher-component-design/{plugin.json,skills/**/*.md}', {
  query: '?raw', import: 'default',
})

export function ComponentPluginSetup({ scope, catalog, readOnly, scenario = 'teacher-assistant' }: {
  scope: PluginScope; catalog: DraftPlugins['catalog']; readOnly: boolean
  scenario?: PluginCatalogEntry['manifest']['scenarios'][number]
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (catalog.loading) return null
  if (catalog.error) return <p role="alert">无法读取插件。<Button variant="outline" onClick={catalog.retry}>重试</Button></p>
  const installed = catalog.entries.find(item => item.manifest.id === 'teacher-component-design'
    && supportsComponentContracts(item.manifest.version) && item.manifest.scenarios.includes(scenario))
  async function enable() {
    setBusy(true); setError('')
    try {
      let manifest = installed?.manifest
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
  return <div className="cd-plugin-setup">
    <span>共创需要「课程组件设计」插件。</span>
    <Button variant="outline" disabled={busy || readOnly} onClick={() => void enable()}>{busy ? '正在准备…' : installed ? '启用插件' : '安装并启用'}</Button>
    {error && <span role="alert">{error}</span>}
  </div>
}
