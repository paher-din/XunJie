import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  TeacherComponentDetail,
  TeacherComponentItem,
  TeacherComponentStatus,
} from '@xunjie/contracts/teacher-component-library'
import { EmptyState } from '@xunjie/ui/empty'
import { Button, FilterRail, SearchField } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import { Icon } from '@xunjie/ui/icons'
import { SettingsActionMenu } from '@xunjie/ui/settings'
import { WorkspaceResourceMenu } from '@xunjie/ui/workspace'
import type { SessionSubject } from '../product/agent-sessions'
import type { ModelSelectionController } from '../product/ModelSelection'
import type { TeacherCourse } from './data'
import { ComponentDesigner } from './ComponentDesigner'
import { ComponentExtractDialog } from './ComponentExtractDialog'
import { ComponentImportDialog } from './ComponentImportDialog'
import {
  TeacherComponentLibraryClient,
  createStarterV4Component,
  libraryError,
} from './teacher-component-library'
import './component-designer.css'

type LibraryStatusFilter = 'all' | TeacherComponentStatus

export function ComponentLibraryPane({
  subject,
  courses,
  selection,
  onOpenModelSettings,
  readOnly = false,
  initialComponentId,
  onConsumeInitialComponent,
  returnToTask,
  onReturnToTask,
}: {
  subject: SessionSubject
  courses: TeacherCourse[]
  selection: ModelSelectionController
  onOpenModelSettings: () => void
  readOnly?: boolean
  initialComponentId?: string | null
  onConsumeInitialComponent?: () => void
  returnToTask?: { courseId: string; taskId?: string; draftId?: string; label?: string } | null
  onReturnToTask?: () => void
}) {
  const client = useMemo(() => new TeacherComponentLibraryClient(subject), [subject])
  const [items, setItems] = useState<TeacherComponentItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [statusFilter, setStatusFilter] = useState<LibraryStatusFilter>('all')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [extractOpen, setExtractOpen] = useState(false)
  const [opened, setOpened] = useState<TeacherComponentDetail | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const list = await client.list({
        status: statusFilter,
        ...(query.trim() ? { query: query.trim() } : {}),
      })
      setItems(list.items)
    } catch (reason) {
      setError(libraryError(reason))
    } finally {
      setLoading(false)
    }
  }, [client, statusFilter, query])

  useEffect(() => {
    void reload()
  }, [reload])

  const openComponent = useCallback(async (componentId: string) => {
    setBusy(true)
    setError('')
    try {
      const detail = await client.read(componentId)
      setOpened(detail)
    } catch (reason) {
      setError(libraryError(reason))
    } finally {
      setBusy(false)
    }
  }, [client])

  useEffect(() => {
    if (!initialComponentId) return
    onConsumeInitialComponent?.()
    void openComponent(initialComponentId)
  }, [initialComponentId, onConsumeInitialComponent, openComponent])

  const handleCreateStarter = async () => {
    setBusy(true)
    setError('')
    try {
      const starter = await createStarterV4Component()
      const detail = await client.createDraft({
        origin: 'authored',
        title: starter.title,
        summary: starter.summary,
        tags: starter.tags,
        authoredSource: starter.authoredSource,
        bundle: starter.bundle,
      })
      setOpened(detail)
      toast.success('已创建组件草稿。')
      void reload()
    } catch (reason) {
      setError(libraryError(reason))
    } finally {
      setBusy(false)
    }
  }

  const handleForkCard = async (item: TeacherComponentItem) => {
    if (item.latestVersion === null) return
    setBusy(true)
    setError('')
    try {
      const detail = await client.forkVersion(item.componentId, item.latestVersion, `${item.title}（派生）`)
      setOpened(detail)
      void reload()
    } catch (reason) {
      setError(libraryError(reason))
    } finally {
      setBusy(false)
    }
  }

  const handleArchiveCard = async (item: TeacherComponentItem) => {
    setBusy(true)
    setError('')
    try {
      await client.archive(item.componentId, item.status !== 'archived')
      await reload()
    } catch (reason) {
      setError(libraryError(reason))
    } finally {
      setBusy(false)
    }
  }

  if (opened) {
    return (
      <ComponentDesigner
        client={client}
        detail={opened}
        courses={courses}
        selection={selection}
        onOpenModelSettings={onOpenModelSettings}
        readOnly={readOnly}
        returnToTask={returnToTask}
        onBack={() => {
          setOpened(null)
          void reload()
        }}
        onReturnToTask={onReturnToTask}
        onUpdated={next => {
          setOpened(next)
          setItems(prev => {
            const exists = prev.some(item => item.componentId === next.item.componentId)
            return exists
              ? prev.map(item => (item.componentId === next.item.componentId ? next.item : item))
              : [next.item, ...prev]
          })
        }}
        onForked={forked => {
          setOpened(forked)
          void reload()
        }}
      />
    )
  }

  const hasFilter = statusFilter !== 'all' || Boolean(query.trim())

  return (
    <div className="cd-page">
      <header className="cd-head">
        <h1>课程组件库</h1>
        <div className="cd-head-actions">
          {returnToTask && onReturnToTask && (
            <Button type="button" variant="outline" onClick={onReturnToTask}>
              返回任务{returnToTask.label ? ` · ${returnToTask.label}` : ''}
            </Button>
          )}
          <SettingsActionMenu
            label="导入"
            icon={<Icon name="upload-minimalistic" size={15} />}
            disabled={busy || readOnly}
            items={[
              { id: 'extract', label: '从课堂产物提取', onSelect: () => setExtractOpen(true) },
              { id: 'import', label: '导入组件包', onSelect: () => setImportOpen(true) },
            ]}
          />
          <Button type="button" disabled={busy || readOnly} onClick={() => void handleCreateStarter()}>
            <Icon name="add" size={15} />
            新建组件
          </Button>
        </div>
      </header>

      <div className="cd-toolbar">
        <FilterRail<LibraryStatusFilter>
          ariaLabel="筛选组件状态"
          value={statusFilter}
          onChange={setStatusFilter}
          items={[
            { id: 'all', label: '全部' },
            { id: 'active', label: '已发布' },
            { id: 'draft', label: '草稿' },
            { id: 'archived', label: '已归档' },
          ]}
        />
        <SearchField
          ariaLabel="搜索组件"
          placeholder="搜索组件"
          value={query}
          onChange={setQuery}
        />
      </div>

      {error && <div className="cd-banner cd-banner--danger" role="alert">{error}</div>}

      {loading ? (
        <p role="status" className="t-loading">正在读取组件库…</p>
      ) : items.length === 0 ? (
        hasFilter ? (
          <EmptyState
            title={query.trim() ? `没有匹配「${query.trim()}」的组件` : '没有符合条件的组件'}
            description="换个关键词，或切回「全部」查看。"
            actions={(
              <Button type="button" variant="outline" onClick={() => { setStatusFilter('all'); setQuery('') }}>
                清除筛选
              </Button>
            )}
          />
        ) : (
          <EmptyState
            title="还没有课程组件"
            description="新建一个可跨课程复用的课堂互动组件，或从已有产物提取。"
            actions={readOnly ? undefined : (
              <Button type="button" disabled={busy} onClick={() => void handleCreateStarter()}>
                新建组件
              </Button>
            )}
          />
        )
      ) : (
        <div className="cd-grid">
          {items.map(item => (
            <article key={item.componentId} className="cd-card">
              <div className="cd-card-top">
                <h2 className="cd-card-title">{item.title}</h2>
                <div className="cd-card-top-right">
                  {item.status === 'archived' ? (
                    <span className="cd-badge cd-badge--muted">已归档</span>
                  ) : !item.validationValid ? (
                    <span className="cd-badge cd-badge--danger">需修正</span>
                  ) : item.status === 'draft' ? (
                    <span className="cd-badge cd-badge--draft">草稿</span>
                  ) : item.latestVersion !== null ? (
                    <span className="cd-badge cd-badge--ready">v{item.latestVersion}</span>
                  ) : null}
                  <WorkspaceResourceMenu
                    name={item.title}
                    disabled={busy || readOnly}
                    items={[
                      ...(item.latestVersion !== null
                        ? [{ label: '复制为新组件', onSelect: () => void handleForkCard(item) }]
                        : []),
                      {
                        label: item.status === 'archived' ? '恢复' : '归档',
                        onSelect: () => void handleArchiveCard(item),
                      },
                    ]}
                  />
                </div>
              </div>

              <p className="cd-card-summary">{item.summary || '暂无说明'}</p>

              <div className="cd-card-meta">
                <span>{item.usageCount > 0 ? `已用于 ${item.usageCount} 个任务` : '暂未用于任务'}</span>
                {item.tags.length > 0 && <span className="cd-card-tags">{item.tags.slice(0, 3).join(' · ')}</span>}
              </div>

              <button
                type="button"
                className="cd-card-hit"
                disabled={busy}
                aria-label={`打开组件：${item.title}`}
                onClick={() => void openComponent(item.componentId)}
              />
            </article>
          ))}
        </div>
      )}

      <ComponentImportDialog
        open={importOpen}
        client={client}
        onOpenChange={setImportOpen}
        onImported={detail => {
          setOpened(detail)
          void reload()
        }}
      />
      <ComponentExtractDialog
        open={extractOpen}
        client={client}
        onOpenChange={setExtractOpen}
        onExtracted={detail => {
          setOpened(detail)
          void reload()
        }}
      />
    </div>
  )
}
