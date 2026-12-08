import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { ExtractableArtifactSummary, TeacherComponentDetail } from '@xunjie/contracts/teacher-component-library'
import { EmptyState } from '@xunjie/ui/empty'
import { Button } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import { Icon } from '@xunjie/ui/icons'
import { TeacherComponentLibraryClient, libraryError } from './teacher-component-library'
import './component-designer.css'

export function ComponentExtractDialog({ open, client, onOpenChange, onExtracted }: {
  open: boolean
  client: TeacherComponentLibraryClient
  onOpenChange: (open: boolean) => void
  onExtracted: (detail: TeacherComponentDetail) => void
}) {
  const [artifacts, setArtifacts] = useState<ExtractableArtifactSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [sourceMode, setSourceMode] = useState<'library' | 'json'>('library')
  const [rawPayloadJson, setRawPayloadJson] = useState('')
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    let active = true
    setError('')
    setLoading(true)
    void client.listExtractableArtifacts().then(list => {
      if (!active) return
      setArtifacts(list)
      if (list.length > 0) {
        setSourceMode('library')
        setSelectedId(prev => prev || list[0]!.artifactId)
      } else {
        setSourceMode('json')
      }
    }).catch(reason => {
      if (active) setError(libraryError(reason))
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [open, client])

  const selectedArtifact = artifacts.find(item => item.artifactId === selectedId) ?? null

  const handleExtract = async () => {
    setError('')
    let payload: unknown
    if (sourceMode === 'json') {
      try {
        payload = JSON.parse(rawPayloadJson)
      } catch (reason) {
        setError(reason instanceof Error ? `JSON 格式错误：${reason.message}` : '请输入合法 JSON。')
        return
      }
    } else if (!selectedArtifact) {
      setError('请选择一个课堂产物，或切换为粘贴 JSON。')
      return
    }

    setBusy(true)
    try {
      const tags = tagsText.split(/[,，]/).map(item => item.trim()).filter(Boolean).slice(0, 8)
      const detail = await client.extractFromArtifact({
        ...(sourceMode === 'library' && selectedArtifact
          ? { artifactId: selectedArtifact.artifactId, revisionId: selectedArtifact.revisionId }
          : { payload }),
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(summary.trim() ? { summary: summary.trim() } : {}),
        ...(tags.length ? { tags } : {}),
      })
      toast.success('已提取为组件草稿。')
      onExtracted(detail)
      onOpenChange(false)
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
              <Dialog.Title className="cd-modal-title">从课堂产物提取组件</Dialog.Title>
              <Dialog.Description className="cd-modal-desc">
                将已有课堂产物清洗为可跨课程复用的组件草稿，自动剥离单次活动权限。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="cd-modal-close" aria-label="关闭提取弹窗" disabled={busy}>
                <Icon name="close" size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className="cd-modal-body">
            <div className="cd-seg" role="group" aria-label="提取来源">
              <button
                type="button"
                className={`cd-seg-btn${sourceMode === 'library' ? ' is-active' : ''}`}
                aria-pressed={sourceMode === 'library'}
                onClick={() => setSourceMode('library')}
              >
                已有课堂产物 ({artifacts.length})
              </button>
              <button
                type="button"
                className={`cd-seg-btn${sourceMode === 'json' ? ' is-active' : ''}`}
                aria-pressed={sourceMode === 'json'}
                onClick={() => setSourceMode('json')}
              >
                粘贴 JSON
              </button>
            </div>

            {sourceMode === 'library' ? (
              loading ? (
                <p role="status" className="cd-muted-note">正在读取可提取的课堂产物…</p>
              ) : artifacts.length === 0 ? (
                <EmptyState
                  icon={<Icon name="folder-with-files" size={22} />}
                  title="暂无可提取的课堂产物"
                  description="在活动中生成过交互卡片后会自动汇总于此，也可直接切换「粘贴 JSON」。"
                />
              ) : (
                <ul className="cd-version-list" aria-label="可提取课堂产物列表">
                  {artifacts.map(item => {
                    const checked = item.artifactId === selectedId
                    return (
                      <li key={item.revisionId} className="cd-version-item cd-selectable-item">
                        <label className="cd-check-label">
                          <input
                            type="radio"
                            name="cd-extract-artifact"
                            checked={checked}
                            onChange={() => setSelectedId(item.artifactId)}
                          />
                          <span>
                            <strong>{item.title}</strong>
                            <small className="cd-inline-muted">
                              {item.display === 'page' ? '整页组件' : '交互卡片'} · v{item.version}
                            </small>
                          </span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              )
            ) : (
              <div className="cd-field">
                <label htmlFor="cd-extract-json">产物 JSON</label>
                <textarea
                  id="cd-extract-json"
                  className="cd-code"
                  rows={7}
                  placeholder='{"formatVersion":1,"title":"...","display":"card","html":"..."}'
                  value={rawPayloadJson}
                  onChange={e => { setRawPayloadJson(e.target.value); setError('') }}
                />
              </div>
            )}

            <details className="cd-disclosure">
              <summary>自定义名称与标签（可选）</summary>
              <div className="cd-options-stack">
                <div className="cd-field">
                  <label htmlFor="cd-extract-title">组件名称</label>
                  <input id="cd-extract-title" value={title} onChange={e => setTitle(e.target.value)} placeholder="留空则沿用原产物名称" />
                </div>
                <div className="cd-options-grid">
                  <div className="cd-field">
                    <label htmlFor="cd-extract-summary">简介</label>
                    <input id="cd-extract-summary" value={summary} onChange={e => setSummary(e.target.value)} placeholder="简述适用课堂场景" />
                  </div>
                  <div className="cd-field">
                    <label htmlFor="cd-extract-tags">标签（逗号分隔）</label>
                    <input id="cd-extract-tags" value={tagsText} onChange={e => setTagsText(e.target.value)} placeholder="如：阅读, 讨论" />
                  </div>
                </div>
              </div>
            </details>

            {error && <p className="cd-banner cd-banner--danger" role="alert">{error}</p>}
          </div>

          <div className="cd-modal-foot">
            <div className="cd-modal-foot-actions">
              <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                type="button"
                busy={busy}
                disabled={busy || (sourceMode === 'library' ? !selectedArtifact : !rawPayloadJson.trim())}
                onClick={() => void handleExtract()}
              >
                提取为组件草稿
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
