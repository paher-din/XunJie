import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  TeacherComponentDetail,
  TeacherComponentItem,
  TeacherComponentStatus,
} from '@xunjie/contracts/teacher-component-library'
import { EmptyState } from '@xunjie/ui/empty'
import { Button, ConfirmationDialog, FilterRail, SearchField } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import { Icon } from '@xunjie/ui/icons'
import { SettingsActionMenu } from '@xunjie/ui/settings'
import { WorkspaceResourceMenu } from '@xunjie/ui/workspace'
import { useDelayedFlag } from '../lib/useDelayedFlag'
import type { SessionSubject } from '../product/agent-sessions'
import type { ModelSelectionController } from '../product/ModelSelection'
import type { TeacherCourse } from './data'
import { TeacherComponentHomeAgent } from './TeacherComponentHomeAgent'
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

function formatRelativeDate(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const now = new Date()
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  if (diffDays === 0) return '今天更新'
  if (diffDays === 1) return '昨天更新'
  return date.getFullYear() === now.getFullYear()
    ? `${date.getMonth() + 1}月${date.getDate()}日更新`
    : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

function renderCardBadge(item: TeacherComponentItem) {
  if (item.status === 'archived') {
    return <span className="cd-badge cd-badge--muted">已归档</span>
  }
  if (!item.validationValid) {
    return (
      <span className="cd-badge cd-badge--danger">
        <span className="cd-status-dot cd-status-dot--danger" aria-hidden="true" />
        需修正
      </span>
    )
  }
  if (item.status === 'draft') {
    return (
      <span className="cd-badge cd-badge--draft">
        <span className="cd-status-dot cd-status-dot--warn" aria-hidden="true" />
        草稿
      </span>
    )
  }
  if (item.latestVersion !== null) {
    return (
      <span className="cd-badge cd-badge--ready">
        <span className="cd-status-dot cd-status-dot--ok" aria-hidden="true" />
        v{item.latestVersion}
      </span>
    )
  }
  return null
}

export function ComponentLibraryPane({
  subject,
  courses = [],
  selection,
  onOpenModelSettings,
  readOnly = false,
  initialComponentId,
  onConsumeInitialComponent,
  returnToTask,
  onReturnToTask,
  onReviewTaskUpdate,
  onOpenTeacherSource,
}: {
  subject: SessionSubject
  courses?: TeacherCourse[]
  selection: ModelSelectionController
  onOpenModelSettings: () => void
  readOnly?: boolean
  initialComponentId?: string | null
  onConsumeInitialComponent?: () => void
  returnToTask?: { courseId: string; taskId?: string; draftId?: string; label?: string } | null
  onReturnToTask?: () => void
  onReviewTaskUpdate?: (courseId: string, taskId: string) => void
  onOpenTeacherSource?: (target: { courseId: string; taskId?: string; submissionId?: string }) => void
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
  const [newSession, setNewSession] = useState('')
  const [opened, setOpened] = useState<TeacherComponentDetail | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<TeacherComponentItem | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const listRequest = useRef(0)
  const showSkeleton = useDelayedFlag(loading && items.length === 0)

  const reload = useCallback(async () => {
    const request = ++listRequest.current
    setLoading(true)
    setError('')
    try {
      const list = await client.list({
        status: statusFilter,
        ...(query.trim() ? { query: query.trim() } : {}),
      })
      if (request === listRequest.current) setItems(list.items)
    } catch (reason) {
      if (request === listRequest.current) setError(libraryError(reason))
    } finally {
      if (request === listRequest.current) setLoading(false)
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
      setNewSession('')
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
      setNewSession('')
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
      setNewSession('')
      setOpened(detail)
      toast.success('已复制为新组件草稿。')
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
      const next = await client.archive(item.componentId, item.status !== 'archived')
      toast.success(next.item.status === 'archived' ? '已归档组件。' : '已恢复组件。')
      await reload()
    } catch (reason) {
      setError(libraryError(reason))
    } finally {
      setBusy(false)
    }
  }

  function askDelete(item: TeacherComponentItem) {
    setDeleteError('')
    setDeleteTarget(item)
  }
  async function confirmDelete() {
    if (!deleteTarget || busy || readOnly) return
    setBusy(true)
    setDeleteError('')
    try {
      await client.deleteComponent(deleteTarget.componentId)
      setItems(current => current.filter(item => item.componentId !== deleteTarget.componentId))
      setOpened(null)
      setDeleteTarget(null)
      toast.success('已删除组件。')
      await reload()
    } catch (reason) {
      setDeleteError(libraryError(reason))
    } finally {
      setBusy(false)
    }
  }
  const deleteDialog = <ConfirmationDialog open={!!deleteTarget} title={`删除「${deleteTarget?.title ?? ''}」？`}
    description={deleteTarget?.latestVersion == null ? '删除后无法恢复这份组件草稿。'
      : '删除后，组件将从你的组件库移除，未发布的修改也会丢弃。已有任务可以继续使用原版本。'}
    confirmLabel="删除组件" error={deleteError} busy={busy} onClose={() => setDeleteTarget(null)} onConfirm={() => void confirmDelete()} />

  if (opened) {
    return (
      <><ComponentDesigner key={opened.item.componentId}
        client={client}
        detail={opened}
        courses={courses}
        selection={selection}
        onOpenModelSettings={onOpenModelSettings}
        onOpenComponentDesigner={id => void openComponent(id)}
        onOpenTeacherSource={onOpenTeacherSource}
        readOnly={readOnly}
        returnToTask={returnToTask}
        onBack={() => {
          setOpened(null)
          void reload()
        }}
        onReturnToTask={onReturnToTask}
        onReviewTaskUpdate={onReviewTaskUpdate}
        onDelete={() => askDelete(opened.item)}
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
      />{deleteDialog}</>
    )
  }

  if (newSession) {
    return (
      <section className="cd-designer cd-brief">
        <header className="cd-brief-head">
          <button
            type="button"
            className="ui-tabs-back"
            aria-label="返回组件库"
            title="返回组件库"
            onClick={() => setNewSession('')}
          >
            <Icon name="arrow-left" size={16} />
          </button>
          <h1>设计新组件</h1>
          <Button variant="outline" busy={busy} disabled={busy || readOnly} onClick={() => void handleCreateStarter()}>
            <Icon name="layers" size={14} />使用观点卡示例
          </Button>
        </header>
        {error && <p className="cd-banner cd-banner--danger cd-designer-alert" role="alert">{error}</p>}
        <TeacherComponentHomeAgent
          key={newSession}
          subject={subject}
          selection={selection}
          readOnly={readOnly}
          onSettings={onOpenModelSettings}
          onOpenSource={onOpenTeacherSource}
          componentDesign={{ sessionKey: newSession, workspace: { mode: 'new' } }}
          onOpenComponentDesigner={id => void openComponent(id)}
        />
      </section>
    )
  }

  const hasFilter = statusFilter !== 'all' || Boolean(query.trim())

  return (
    <div className="cd-page">
      <header className="cd-head">
        <div className="cd-head-copy">
          <h1>课程组件库</h1>
          <p className="cd-head-sub">共创、校验并复用跨课程课堂互动组件。</p>
        </div>
        <div className="cd-head-actions">
          {returnToTask && onReturnToTask && (
            <Button type="button" variant="outline" onClick={onReturnToTask}>
              <Icon name="arrow-left" size={14} />返回任务{returnToTask.label ? ` · ${returnToTask.label}` : ''}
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
          <Button type="button" disabled={busy || readOnly} onClick={() => { setError(''); setNewSession(crypto.randomUUID()) }}>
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

      {error && (
        <div className="cd-banner cd-banner--danger" role="alert">
          <span>{error}</span>
          <Button type="button" variant="outline" onClick={() => void reload()}>重试读取</Button>
        </div>
      )}

      {loading && items.length === 0 ? (
        <>
          <span role="status" className="t-sr-only">正在读取组件库…</span>
          {showSkeleton && (
            <div className="cd-grid" aria-hidden="true">
              {[0, 1, 2].map(i => (
                <div key={i} className="cd-card-skeleton">
                  <div className="cd-skel-line cd-skel-line--title" />
                  <div className="cd-skel-line cd-skel-line--summary" />
                  <div className="cd-skel-line cd-skel-line--meta" />
                </div>
              ))}
            </div>
          )}
        </>
      ) : items.length === 0 ? (
        hasFilter ? (
          <EmptyState
            icon={<Icon name="folder-search" size={24} />}
            title={query.trim() ? `没有匹配「${query.trim()}」的组件` : '没有符合条件的组件'}
            description="换个关键词，或切回「全部」查看已有组件。"
            actions={(
              <Button type="button" variant="outline" onClick={() => { setStatusFilter('all'); setQuery('') }}>
                清除筛选
              </Button>
            )}
          />
        ) : (
          <EmptyState
            icon={<Icon name="layers" size={24} />}
            title="还没有课程组件"
            description="新建一个可跨课程复用的课堂互动组件，或从已有课堂产物提取。"
            actions={readOnly ? undefined : (
              <>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setImportOpen(true)}>
                  导入组件包
                </Button>
                <Button type="button" disabled={busy} onClick={() => { setError(''); setNewSession(crypto.randomUUID()) }}>
                  新建组件
                </Button>
              </>
            )}
          />
        )
      ) : (
        <div className="cd-grid">
          {items.map(item => {
            const updatedLabel = formatRelativeDate(item.updatedAt)
            return (
              <article key={item.componentId} className="cd-card">
                <div className="cd-card-top">
                  <h2 className="cd-card-title">{item.title}</h2>
                  <div className="cd-card-top-right">
                    {renderCardBadge(item)}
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
                        { label: '删除组件', onSelect: () => askDelete(item) },
                      ]}
                    />
                  </div>
                </div>

                <p className={`cd-card-summary${item.summary ? '' : ' is-empty'}`}>
                  {item.summary || '尚未填写适用场景说明'}
                </p>

                <div className="cd-card-meta">
                  <div className="cd-card-meta-body">
                    <div className="cd-card-facts">
                      <span className="cd-card-fact">
                        {item.usageCount > 0 ? `已用于 ${item.usageCount} 个任务` : '暂未用于任务'}
                      </span>
                      {updatedLabel && <span className="cd-card-fact">{updatedLabel}</span>}
                    </div>
                    {item.tags.length > 0 && (
                      <span className="cd-card-tags">{item.tags.slice(0, 3).join(' · ')}</span>
                    )}
                  </div>
                  <span className="cd-card-arrow" aria-hidden="true">
                    <Icon name="alt-arrow-right" size={15} />
                  </span>
                </div>

                <button
                  type="button"
                  className="cd-card-hit"
                  disabled={busy}
                  aria-label={`打开组件：${item.title}`}
                  onClick={() => void openComponent(item.componentId)}
                />
              </article>
            )
          })}
        </div>
      )}

      {deleteDialog}
      <ComponentImportDialog
        open={importOpen}
        client={client}
        onOpenChange={setImportOpen}
        onImported={detail => {
          setNewSession('')
          setOpened(detail)
          void reload()
        }}
      />
      <ComponentExtractDialog
        open={extractOpen}
        client={client}
        onOpenChange={setExtractOpen}
        onExtracted={detail => {
          setNewSession('')
          setOpened(detail)
          void reload()
        }}
      />
    </div>
  )
}
