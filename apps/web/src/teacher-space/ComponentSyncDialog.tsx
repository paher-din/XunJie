import { useCallback, useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { ComponentTaskUsage } from '@xunjie/contracts/teacher-component-library'
import { EmptyState } from '@xunjie/ui/empty'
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

export function ComponentSyncDialog({ open, client, componentId, componentTitle, latestVersion, onOpenChange, onSynced, onReviewTaskUpdate }: {
  open: boolean
  client: TeacherComponentLibraryClient
  componentId: string
  componentTitle: string
  latestVersion: number
  onOpenChange: (open: boolean) => void
  onSynced?: () => void
  onReviewTaskUpdate?: (courseId: string, taskId: string) => void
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
      setSelectedIds(new Set(list.filter(item => item.needsUpdate && !item.published).map(item => item.draftId)))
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

  const updatableIds = usages.filter(item => item.needsUpdate && !item.published).map(item => item.draftId)
  const allUpdatableSelected = updatableIds.length > 0 && updatableIds.every(id => selectedIds.has(id))
  const toggleAllUpdatable = () => {
    setSelectedIds(allUpdatableSelected ? new Set() : new Set(updatableIds))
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
        <Dialog.Content className="cd-modal">
          <div className="cd-modal-head">
            <div className="cd-modal-titles">
              <Dialog.Title className="cd-modal-title">任务组件更新</Dialog.Title>
              <Dialog.Description className="cd-modal-desc">
                可勾选草稿批量更新。已发布任务请逐个打开，选择组件版本并发布任务更新。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="cd-modal-close" aria-label="关闭同步弹窗" disabled={busy}>
                <Icon name="close" size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className="cd-modal-body">
            <div className="cd-sync-meta">
              <span>{componentTitle} · 目标版本 v{latestVersion}</span>
              {updatableIds.length > 1 && (
                <button type="button" className="cd-link-action" disabled={busy} onClick={toggleAllUpdatable}>
                  {allUpdatableSelected ? '取消全选' : `全选可升级 (${updatableIds.length})`}
                </button>
              )}
            </div>

            {error && <p className="cd-banner cd-banner--danger" role="alert">{error}</p>}

            {loading ? (
              <p role="status" className="cd-muted-note">正在检查任务引用…</p>
            ) : usages.length === 0 ? (
              <EmptyState
                icon={<Icon name="check-circle" size={22} />}
                title="暂无任务引用"
                description="装配此组件的任务会显示在这里。"
              />
            ) : (
              <ul className="cd-version-list" aria-label="引用该组件的任务">
                {usages.map(item => {
                  const checked = selectedIds.has(item.draftId)
                  return (
                    <li
                      key={`${item.draftId}:${item.toolKey}`}
                      className={`cd-version-item${item.needsUpdate && !item.published ? ' cd-selectable-item' : ''}`}
                    >
                      <label className="cd-check-label">
                        {!item.published && <input
                          type="checkbox"
                          disabled={item.published || !item.needsUpdate || busy}
                          checked={checked}
                          onChange={() => toggleDraft(item.draftId)}
                        />}
                        <span>
                          <strong>{item.taskTitle}</strong>
                          <small className="cd-inline-muted">
                            {item.published ? '已发布 · ' : ''}{item.toolTitle} · v{item.pinnedVersion} → v{item.latestVersion}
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
                      {item.published && item.needsUpdate && item.taskId && onReviewTaskUpdate &&
                        <Button type="button" variant="outline" disabled={busy} onClick={() => {
                          onOpenChange(false)
                          onReviewTaskUpdate(item.courseId, item.taskId!)
                        }}>前往任务</Button>}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div className="cd-modal-foot">
            <div className="cd-modal-foot-actions">
              <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
                关闭
              </Button>
              <Button type="button" busy={busy} disabled={busy || selectedIds.size === 0} onClick={() => void handleSync()}>
                同步所选 ({selectedIds.size})
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
