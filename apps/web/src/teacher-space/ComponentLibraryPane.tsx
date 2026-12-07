import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  TeacherComponentCapabilityLevel,
  TeacherComponentDetail,
  TeacherComponentItem,
  TeacherComponentStatus,
} from '@xunjie/contracts/teacher-component-library'
import { EmptyState } from '@xunjie/ui/empty'
import { Button, FilterRail, SearchField, SelectField } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import { Icon } from '@xunjie/ui/icons'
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
type CapabilityFilter = 'all' | TeacherComponentCapabilityLevel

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
  const [capFilter, setCapFilter] = useState<CapabilityFilter>('all')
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
        ...(capFilter !== 'all' ? { capabilityLevel: capFilter } : {}),
        ...(query.trim() ? { query: query.trim() } : {}),
      })
      setItems(list.items)
    } catch (reason) {
      setError(libraryError(reason))
    } finally {
      setLoading(false)
    }
  }, [client, statusFilter, capFilter, query])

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
      toast.success('已创建组件共创草稿，可在右侧实时试跑并检验契约。')
      void reload()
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

  return (
    <div className="cd-page">
      <header className="cd-head">
        <div className="cd-head-copy">
          <h1>课程组件库</h1>
          <p>一次设计，跨课程复用。教师可通过对话共创起步模板，开发者可直接导入 C1–C4 组件包并检验四大契约。</p>
        </div>
        <div className="cd-head-actions">
          {returnToTask && onReturnToTask && (
            <Button type="button" variant="outline" onClick={onReturnToTask}>
              返回任务设计{returnToTask.label ? ` · ${returnToTask.label}` : ''}
            </Button>
          )}
          <Button type="button" variant="outline" disabled={busy || readOnly} onClick={() => setImportOpen(true)}>
            <Icon name="upload-minimalistic" size={16} />
            导入组件包
          </Button>
          <Button type="button" variant="outline" disabled={busy || readOnly} onClick={() => setExtractOpen(true)}>
            从课堂产物提取
          </Button>
          <Button type="button" disabled={busy || readOnly} onClick={() => void handleCreateStarter()}>
            <Icon name="add" size={16} />
            新建组件（共创）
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
            { id: 'draft', label: '草稿' },
            { id: 'active', label: '可用版本' },
            { id: 'archived', label: '已归档' },
          ]}
        />
        <div className="cd-toolbar-right">
          <SelectField
            label="能力等级"
            className="cd-cap-select"
            value={capFilter}
            onChange={value => setCapFilter(value as CapabilityFilter)}
            options={[
              { value: 'all', label: '全部级别' },
              { value: 'C1', label: 'C1 交互组件' },
              { value: 'C2', label: 'C2 受控依赖' },
              { value: 'C3', label: 'C3 沙箱算法' },
              { value: 'C4', label: 'C4 原生仿真' },
            ]}
          />
          <SearchField
            ariaLabel="搜索组件"
            placeholder="搜索标题、简介或标签"
            value={query}
            onChange={setQuery}
          />
        </div>
      </div>

      {error && <div className="cd-banner cd-banner--danger" role="alert">{error}</div>}

      {loading ? (
        <p role="status" className="t-loading">正在读取教师组件库…</p>
      ) : items.length === 0 ? (
        <EmptyState
          title="组件库还没有符合条件的组件"
          description="点击「新建组件（共创）」从起步模板开始，或点击「导入组件包」导入已有 ComponentImport JSON。"
          actions={readOnly ? undefined : (
            <div className="cd-head-actions">
              <Button type="button" variant="outline" onClick={() => setImportOpen(true)}>导入组件包</Button>
              <Button type="button" variant="outline" onClick={() => setExtractOpen(true)}>从课堂产物提取</Button>
              <Button type="button" onClick={() => void handleCreateStarter()}>新建组件</Button>
            </div>
          )}
        />
      ) : (
        <div className="cd-grid">
          {items.map(item => (
            <article key={item.componentId} className="cd-card">
              <div className="cd-card-top">
                <h2 className="cd-card-title">{item.title}</h2>
                <div className="cd-pills">
                  <span className="cd-pill cd-pill--level">{item.capabilityLevel}</span>
                  {item.latestVersion !== null && <span className="cd-pill cd-pill--ready">v{item.latestVersion}</span>}
                  {item.status === 'draft' && <span className="cd-pill cd-pill--draft">草稿</span>}
                  {item.status === 'archived' && <span className="cd-pill">已归档</span>}
                  {!item.validationValid && <span className="cd-pill cd-pill--invalid">待修正 ({item.errorCount})</span>}
                </div>
              </div>

              <p className="cd-card-summary">{item.summary || '暂无教学简介'}</p>

              {item.tags.length > 0 && (
                <div className="cd-pills">
                  {item.tags.map(tag => <span key={tag} className="cd-pill">{tag}</span>)}
                </div>
              )}

              <div className="cd-card-meta">
                <span>formatVersion {item.formatVersion} · {item.origin}</span>
                <span>跨任务引用 {item.usageCount} 次</span>
              </div>

              <div className="cd-card-actions">
                <Button type="button" disabled={busy} onClick={() => void openComponent(item.componentId)}>
                  打开设计器
                </Button>
                {item.latestVersion !== null && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || readOnly}
                    onClick={() => void client.forkVersion(item.componentId, item.latestVersion!, `${item.title}（派生）`).then(detail => {
                      setOpened(detail)
                      void reload()
                    }).catch(r => setError(libraryError(r)))}
                  >
                    派生
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || readOnly}
                  onClick={() => void client.archive(item.componentId, item.status !== 'archived').then(() => reload()).catch(r => setError(libraryError(r)))}
                >
                  {item.status === 'archived' ? '恢复' : '归档'}
                </Button>
              </div>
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
