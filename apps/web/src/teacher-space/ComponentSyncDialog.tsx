import { useCallback, useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { ComponentTaskUsage } from '@xunjie/contracts/teacher-component-library'
import { Button } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import { Icon } from '@xunjie/ui/icons'
import { TeacherComponentLibraryClient, libraryError } from './teacher-component-library'
import './component-designer.css'

const compatibilityLabel: Record<ComponentTaskUsage['compatibility'], string> = {
  'up-to-date': '已是最新',
  compatible: '可升级',
  'state-version-changed': '结构有变更',
}

export function ComponentSyncDialog({ open, client, componentId, componentTitle, latestVersion, onOpenChange, onSynced }: {
  open: boolean
  client: TeacherComponentLibraryClient
  componentId: string
  componentTitle: string
  latestVersion: number
  onOpenChange: (open: boolean) => void
  onSynced?: () => void
}) {
  const [usages, setUsages] = useState<ComponentTaskUsage[]>([])
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const list = await client.listTaskUsages(componentId)
      setUsages(list)
      setSelectedIds(new Set(list.filter(item => item.needsUpdate).map(item => item.draftId)))
    } catch (reason) {
      setError(libraryError(reason))
    } finally {
      setLoading(false)
    }
  }, [client, componentId])

  useEffect(() => {
    if (open) void reload()
  }, [open, reload])

  const toggleDraft = (draftId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(draftId)) next.delete(draftId)
      else next.add(draftId)
      return next
    })
  }

  const handleSync = async () => {
    const ids = [...selectedIds]
    if (!ids.length) return
    setBusy(true)
    setError('')
    try {
      const result = await client.syncTaskDrafts(componentId, latestVersion, ids)
      toast.success(`已更新 ${result.syncedDraftIds.length} 份任务草稿到 v${latestVersion}。`)
      await reload()
      onSynced?.()
    } catch (reason) {
      setError(libraryError(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!busy) onOpenChange(next) }}>
      <Dialog.Portal>
        <Dialog.Overlay className="xj-confirm-overlay" />
        <Dialog.Content className="xj-confirm-dialog cd-dialog">
          <div className="cd-dialog-head">
            <div>
              <Dialog.Title className="xj-confirm-title">同步到未发布任务草稿</Dialog.Title>
              <Dialog.Description className="xj-confirm-description">
                仅更新勾选的未发布草稿，不影响已发布课程和正在进行的学生作业。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button type="button" variant="outline" aria-label="关闭同步弹窗" disabled={busy}>
                <Icon name="close" size={16} />
              </Button>
            </Dialog.Close>
          </div>

          <div className="cd-dialog-body">
            <p className="cd-sync-meta">{componentTitle} · 目标版本 v{latestVersion}</p>

            {error && <p className="cd-banner cd-banner--danger" role="alert">{error}</p>}

            {loading ? (
              <p role="status" className="t-loading">正在检查任务引用…</p>
            ) : usages.length === 0 ? (
              <p className="cd-muted-note">暂无未发布的任务草稿引用该组件。</p>
            ) : (
              <ul className="cd-version-list" aria-label="引用该组件的任务草稿">
                {usages.map(item => {
                  const checked = selectedIds.has(item.draftId)
                  return (
                    <li key={`${item.draftId}:${item.toolKey}`} className="cd-version-item">
                      <label className="cd-check-label">
                        <input
                          type="checkbox"
                          disabled={!item.needsUpdate || busy}
                          checked={checked}
                          onChange={() => toggleDraft(item.draftId)}
                        />
                        <span>
                          <strong>{item.taskTitle}</strong>
                          <small className="cd-inline-muted">
                            {item.toolTitle} · v{item.pinnedVersion} → v{item.latestVersion}
                          </small>
                        </span>
                      </label>
                      <span
                        className={`cd-badge ${
                          item.compatibility === 'up-to-date'
                            ? 'cd-badge--ready'
                            : item.compatibility === 'state-version-changed'
                              ? 'cd-badge--danger'
                              : 'cd-badge--draft'
                        }`}
                      >
                        {compatibilityLabel[item.compatibility]}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}

            <div className="cd-dialog-actions">
              <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
                关闭
              </Button>
              <Button type="button" disabled={busy || selectedIds.size === 0} onClick={() => void handleSync()}>
                同步所选 ({selectedIds.size})
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
