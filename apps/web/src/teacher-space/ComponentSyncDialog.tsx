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
  compatible: '可兼容升级',
  'state-version-changed': '状态版本变更',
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
      toast.success(`已同步 ${result.syncedDraftIds.length} 份任务草稿到 v${latestVersion}（已跳过 ${result.skippedDraftIds.length} 份）。`)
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
              <Dialog.Title className="xj-confirm-title">同步组件新版本到未发布任务草稿</Dialog.Title>
              <Dialog.Description className="xj-confirm-description">
                仅更新勾选的未发布任务草稿（递增修订号），不会静默修改已发布课程版本或正在进行的学生学习活动。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button type="button" variant="outline" aria-label="关闭同步弹窗" disabled={busy}>
                <Icon name="close" size={16} />
              </Button>
            </Dialog.Close>
          </div>

          <div className="cd-dialog-body">
            <div className="cd-pills">
              <span className="cd-pill cd-pill--level">{componentTitle}</span>
              <span className="cd-pill cd-pill--ready">目标版本 v{latestVersion}</span>
            </div>

            {error && <p className="cd-banner cd-banner--danger" role="alert">{error}</p>}

            {loading ? (
              <p role="status" className="t-loading">正在检查各课程任务草稿引用…</p>
            ) : usages.length === 0 ? (
              <p className="cd-card-summary">当前没有未发布的任务设计草稿引用该组件。</p>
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
                          <strong>{item.taskTitle}</strong>（{item.toolTitle} · rev {item.revision}）
                          <small className="cd-inline-muted">
                            当前固定 v{item.pinnedVersion} → 目标 v{item.latestVersion}
                          </small>
                        </span>
                      </label>
                      <span
                        className={`cd-pill ${
                          item.compatibility === 'up-to-date'
                            ? 'cd-pill--ready'
                            : item.compatibility === 'state-version-changed'
                              ? 'cd-pill--invalid'
                              : 'cd-pill--draft'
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
                同步所选草稿 ({selectedIds.size})
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
