import { useRef, useState } from 'react'
import { Row, Section, SettingsActionMenu, SettingsStatus, SkillDocumentDialog, SkillListItem, Toggle } from '@xunjie/ui/settings'
import { EmptyState } from '@xunjie/ui/empty'
import { Icon } from '@xunjie/ui/icons'
import type { PluginCatalogEntry, PluginPackage } from '@xunjie/contracts/agent-plugins'
import { pluginPreview, pluginRequest, readPluginDirectory, usePluginCatalog, type PluginScope } from './plugins'
import { SettingsSkeleton } from '../components/settings/SettingsSkeleton'
import { DelayedSkeleton } from '../components/SkeletonGate'

const scenarioNames = { 'student-assistant': '学生助手', 'workspace-assistant': '工作区助手', 'teacher-assistant': '教师助手' }

function pluginDetails({ manifest }: PluginCatalogEntry) {
  return [
    manifest.description,
    `版本 ${manifest.version}`,
    `适用场景 · ${manifest.scenarios.map(item => scenarioNames[item]).join('、')}`,
    manifest.skills.length ? `技能 · ${manifest.skills.join('、')}` : '',
    manifest.tools.length ? `工具 · ${manifest.tools.join('、')}` : '',
    manifest.hooks.length ? `观测 Hook · ${manifest.hooks.map(hook => `${hook.event} (${hook.tool})`).join('、')}` : '',
  ].filter(Boolean).join('\n\n')
}

export function PersonalPluginSettings({ active, readOnly, ...scope }: PluginScope & { active?: boolean; readOnly?: boolean }) {
  const catalog = usePluginCatalog(scope, active)
  const picker = useRef<HTMLInputElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const [search, setSearch] = useState('')
  const [pending, setPending] = useState<{ key: string; value: PluginPackage; entry: PluginCatalogEntry }>()
  const [opened, setOpened] = useState<{ key: string; entry: PluginCatalogEntry }>()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const preview = pending?.key === catalog.key ? pending : undefined
  const detail = preview?.entry ?? (opened?.key === catalog.key ? opened.entry : undefined)
  const query = search.trim().toLocaleLowerCase()
  const visiblePlugins = catalog.entries.filter(({ manifest }) =>
    `${manifest.name} ${manifest.description} ${manifest.version} 本地`.toLocaleLowerCase().includes(query))
  const disabled = !!(busy || readOnly)
  async function run(key: string, operation: () => Promise<void>) {
    setBusy(key); setError('')
    try { await operation() }
    catch (cause) {
      const code = (cause as { code?: string })?.code
      setError(code === 'identity-conflict' ? '该版本已经安装，但目录内容有变化。请提高版本号后重新选择。'
        : code === 'invalid' ? '插件清单、包内文件、工具或 Hook 声明无效。'
          : code ? '插件操作未完成，请重试。' : cause instanceof Error ? cause.message : '插件操作未完成。')
    } finally { setBusy(null) }
  }
  const installMenu = (empty = false) => <SettingsActionMenu label={empty ? '安装第一个插件' : '安装插件'}
    icon={empty ? undefined : <Icon name="add" size={16} />} buttonClassName={empty ? 'primary' : undefined} disabled={disabled}
    items={[{ id: 'local', label: '本地安装', icon: <Icon name="folder-with-files" size={16} />, onSelect: () => {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      picker.current?.click()
    } }]} />
  return <Section title="插件">
    <div className="personal-skills" aria-busy={catalog.loading || !!busy || undefined}>
      <input ref={picker} type="file" hidden multiple aria-label="选择插件目录" {...{ webkitdirectory: '' }} onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (!files.length) return
        setPending(undefined)
        void run('preview', async () => {
          const value = await readPluginDirectory(files)
          const entry = pluginPreview.parse(await pluginRequest(scope, 'plugins/preview', value))
          setPending({ key: catalog.key, entry, value })
        })
      }} />
      {catalog.loading && <DelayedSkeleton label="正在读取插件"><SettingsSkeleton variant="skills" label="正在读取插件" showTitle={false} /></DelayedSkeleton>}
      {catalog.error && <SettingsStatus tone="error" title="插件暂时无法读取"
        action={<button className="outline" type="button" onClick={catalog.retry}>刷新列表</button>} />}
      {busy === 'preview' && <SettingsStatus tone="loading" title="正在检查插件目录" />}
      {error && !preview && <SettingsStatus tone="error" title="插件操作未完成" description={error} />}
      {catalog.entries.length > 0 && <div className="skill-toolbar">
        <div className="skill-search-field"><Icon name="minimalistic-magnifier" size={16} />
          <input ref={searchInput} className="st-input skill-search" type="search" aria-label="搜索插件" placeholder="搜索插件" value={search}
            onChange={event => setSearch(event.target.value)} /></div>
        {installMenu()}
      </div>}
      {!catalog.loading && !catalog.error && !catalog.entries.length && !preview && <EmptyState icon={<Icon name="skill" size={24} />}
        title="还没有插件" description="安装的插件会进入个人库，可在对话输入框中按消息选用。"
        actions={!readOnly ? installMenu(true) : undefined} />}
      {!!catalog.entries.length && !visiblePlugins.length && <EmptyState icon={<Icon name="minimalistic-magnifier" size={24} />}
        title={`没有匹配「${search.trim()}」的插件`}
        actions={<button type="button" className="outline" onClick={() => { setSearch(''); searchInput.current?.focus() }}>清除搜索</button>} />}
      {!!visiblePlugins.length && <div className="skill-list">{visiblePlugins.map(entry => {
        const { manifest, enabled } = entry
        return <SkillListItem key={manifest.id} itemLabel="插件" name={manifest.name} description={manifest.description}
          source={`本地 · ${manifest.version}`} checked={enabled} disabled={!!busy} readOnly={readOnly}
          busy={busy === manifest.id} onOpen={trigger => {
            returnFocus.current = trigger
            setOpened({ key: catalog.key, entry })
          }} onCheckedChange={next => void run(manifest.id, async () => {
            await pluginRequest(scope, 'plugins/enable', { pluginId: manifest.id, version: manifest.version, enabled: next })
          })} extraSettings={<Row label="允许 Agent 自动使用">
            <Toggle label={`允许 Agent 自动使用 ${manifest.name}`} checked={!!entry.autoUse}
              disabled={disabled || !enabled} onChange={autoUse => void run(manifest.id, async () => {
                await pluginRequest(scope, 'plugins/auto-use', { pluginId: manifest.id, version: manifest.version, autoUse })
              })} />
          </Row>} />
      })}</div>}
      <SkillDocumentDialog itemLabel="插件" open={!!detail} name={detail?.manifest.name ?? ''}
        content={detail ? pluginDetails(detail) : null} loading={false}
        onClose={() => { if (!busy) { setPending(undefined); setOpened(undefined) } }}
        onReturnFocus={() => { if (returnFocus.current?.isConnected) returnFocus.current.focus(); else searchInput.current?.focus() }}
        onRetry={() => {}} footer={preview && <>
          {error && <p className="skill-update-error" role="alert">{error}</p>}
          <button type="button" className="primary" disabled={disabled} onClick={() => void run('install', async () => {
            await pluginRequest(scope, 'plugins/install', { ...preview.value, digest: preview.entry.digest })
            setPending(undefined)
          })}>{busy === 'install' ? '正在安装…' : '确认安装'}</button>
        </>} />
    </div>
  </Section>
}
