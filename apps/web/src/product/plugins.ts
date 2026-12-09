import { useEffect, useState } from 'react'
import { pluginCatalogEntrySchema, pluginCatalogSchema, pluginPackageLimit, pluginPackageSchema,
  type PluginCatalogEntry, type PluginReference } from '@xunjie/contracts/agent-plugins'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { learningSubjectRequest } from './learningTransport'

export type PluginScope = { identity: SpaceIdentity; spaceKey: string; namespace: string; teacher?: boolean }
const changed = new EventTarget()
export async function pluginRequest(scope: PluginScope, route = 'plugins', body?: unknown) {
  const value = await learningSubjectRequest(scope.identity, scope.spaceKey, scope.namespace, route, body, 30000, undefined, scope.teacher)
  if (route === 'plugins/install' || route === 'plugins/enable' || route === 'plugins/auto-use')
    changed.dispatchEvent(new Event('change'))
  return value
}
export async function readPluginDirectory(files: readonly File[]) {
  const names = files.map(file => file.webkitRelativePath || file.name)
  const root = names.find(path => /^(?:[^/]+\/)?plugin\.json$/.test(path))
  if (!root || files.length > 96 || files.reduce((sum, file) => sum + file.size, 0) > pluginPackageLimit)
    throw new Error('请选择包含 plugin.json 的插件根目录。插件最多 96 个文件，总计 512 KiB。')
  const prefix = root.slice(0, -'plugin.json'.length)
  if (names.some(path => !path.startsWith(prefix))) throw new Error('请选择一个插件根目录。')
  return pluginPackageSchema.parse({ files: await Promise.all(files.map(async (file, i) => ({
    path: names[i]!.slice(prefix.length), text: new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()),
  }))) })
}
export function usePluginCatalog(scope: PluginScope, active = true) {
  const key = JSON.stringify([scope.spaceKey, scope.namespace, scope.identity, !!scope.teacher])
  const [state, setState] = useState<{ key: string; entries: PluginCatalogEntry[]; error: boolean }>({ key: '', entries: [], error: false })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!active) return
    let mounted = true, epoch = 0
    const reload = () => {
      const request = ++epoch
      void pluginRequest(scope).then(value => pluginCatalogSchema.parse(value)).then(entries => {
        if (mounted && request === epoch) setState({ key, entries, error: false })
      }).catch(() => { if (mounted && request === epoch) setState({ key, entries: [], error: true }) })
    }
    reload()
    changed.addEventListener('change', reload)
    window.addEventListener('focus', reload)
    return () => { mounted = false; changed.removeEventListener('change', reload); window.removeEventListener('focus', reload) }
  }, [key, active, attempt])
  return { ...(state.key === key ? state : { key, entries: [], error: false }),
    loading: active && state.key !== key, retry: () => setAttempt(value => value + 1) }
}
export function useDraftPlugins(scope: PluginScope, scenario: PluginCatalogEntry['manifest']['scenarios'][number], draftKey: string) {
  const catalog = usePluginCatalog(scope)
  const { key, entries } = catalog
  const draft = key + ':' + draftKey
  const [selection, setSelection] = useState<{ draft: string; refs: PluginReference[] }>({ draft, refs: [] })
  return {
    catalog,
    options: entries.filter(item => item.enabled && item.manifest.scenarios.includes(scenario)),
    selected: selection.draft === draft ? selection.refs : [],
    choose(refs: PluginReference[]) { setSelection({ draft, refs }) },
  }
}
export type DraftPlugins = ReturnType<typeof useDraftPlugins>
export const pluginPreview = pluginCatalogEntrySchema
