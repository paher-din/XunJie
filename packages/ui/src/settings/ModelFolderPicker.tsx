import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button } from '../foundation/Button'
import { SelectField } from '../foundation/SelectField'
import { Icon } from '../icons'

export interface ModelFolderView {
  path: string; parent: string | null; drives: string[]; folders: string[]
  exists: boolean; more: boolean; free: string
}
export type BrowseModelFolder = (path: string | undefined, signal: AbortSignal) => Promise<ModelFolderView>

export function ModelFolderPicker({ initialPath, browse, choose, close }: {
  initialPath: string
  browse: BrowseModelFolder
  choose(path: string): Promise<boolean>
  close(): void
}) {
  const [draft, setDraft] = useState(initialPath)
  const [folder, setFolder] = useState<ModelFolderView | null>(null)
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | undefined>(undefined)
  const input = useRef<HTMLInputElement>(null)
  const id = useId()

  const open = useCallback(async (path?: string) => {
    pending.current?.abort()
    const run = new AbortController()
    pending.current = run
    setLoading(true); setError('')
    try {
      const listing = await browse(path, run.signal)
      if (!run.signal.aborted) { setFolder(listing); setDraft(listing.path) }
    } catch {
      if (!run.signal.aborted) setError('无法打开这个文件夹，请检查磁盘、路径和访问权限。')
    } finally { if (!run.signal.aborted) setLoading(false) }
  }, [browse])

  useEffect(() => {
    void open()
    input.current?.focus()
    return () => pending.current?.abort()
  }, [open])

  async function confirm() {
    if (saving || loading || !draft.trim()) return
    setSaving(true); setError('')
    if (await choose(draft.trim())) { close(); return }
    setSaving(false); setError('无法使用这个位置，请检查路径和磁盘是否可用。')
  }

  return <div className="st-model-folder-picker" role="group" aria-label="选择下载位置"
    onKeyDown={event => { if (event.key === 'Escape' && !saving) { event.stopPropagation(); close() } }}>
    <label htmlFor={id}>文件夹路径</label>
    <div className="st-model-folder-navigation">
      {folder && <SelectField label="选择磁盘" value={folder.path.slice(0, 3).toUpperCase()}
        disabled={saving} options={folder.drives.map(drive => ({ value: drive, label: drive }))}
        onChange={drive => void open(drive)} />}
      <input id={id} ref={input} value={draft} spellCheck={false} autoComplete="off" disabled={saving}
        onChange={event => { pending.current?.abort(); setLoading(false); setError(''); setDraft(event.target.value) }}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void open(draft) } }} />
      <Button type="button" variant="outline" disabled={saving || !draft.trim()} onClick={() => void open(draft)}>打开</Button>
    </div>
    {folder && <div className="st-model-folder-list" aria-label="子文件夹" aria-busy={loading}>
      {folder.parent && <button type="button" disabled={saving} onClick={() => void open(folder.parent!)}>
        <Icon name="alt-arrow-left" size={15} tone="neutral" />上一级</button>}
      {folder.folders.map(name => <button type="button" key={name} disabled={saving}
        onClick={() => void open(folder.path.replace(/\\$/, '') + '\\' + name)}>
        <Icon name="folder-with-files" size={15} tone="neutral" /><span>{name}</span></button>)}
      {!folder.folders.length && <small>{folder.exists ? '没有子文件夹' : '开始下载时创建这个文件夹'}</small>}
      {folder.more && <small>可输入完整路径打开其他文件夹。</small>}
    </div>}
    <div className="st-model-folder-footer">
      <span role="status">{loading ? '正在读取文件夹…' : folder && draft === folder.path ? '可用 ' + folder.free : ''}</span>
      <Button type="button" variant="outline" disabled={saving} onClick={close}>取消选择</Button>
      <Button type="button" variant="primary" disabled={loading || saving || !draft.trim()} onClick={() => void confirm()}>使用此位置</Button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}
