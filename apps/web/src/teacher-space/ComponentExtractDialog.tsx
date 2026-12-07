import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { ExtractableArtifactSummary, TeacherComponentDetail } from '@xunjie/contracts/teacher-component-library'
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
        setError(reason instanceof Error ? `JSON 格式错误：${reason.message}` : '请输入合法的教学产物 Payload JSON。')
        return
      }
    } else if (!selectedArtifact) {
      setError('请选择一个课堂教学产物，或切换为粘贴 JSON 提取。')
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
      const stripped = detail.draft?.metadata?.extractedFromArtifact?.strippedCapabilities ?? []
      toast.success(
        stripped.length
          ? `已提取为 C1 组件草稿，并剥离 ${stripped.length} 项课堂实例权限。`
          : '已提取为 C1 可复用组件草稿。',
      )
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
        <Dialog.Content className="xj-confirm-dialog cd-dialog">
          <div className="cd-dialog-head">
            <div>
              <Dialog.Title className="xj-confirm-title">从课堂产物提取为可复用组件（WP09 → C1）</Dialog.Title>
              <Dialog.Description className="xj-confirm-description">
                自动剥离课堂活动实例状态与 <code>student.respond / materials.read / execution.submit</code> 等 WP09 专属权限，生成 <code>formatVersion: 4</code> 草稿。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button type="button" variant="outline" aria-label="关闭提取弹窗" disabled={busy}>
                <Icon name="close" size={16} />
              </Button>
            </Dialog.Close>
          </div>

          <div className="cd-dialog-body">
            <div className="cd-mode-switch" role="group" aria-label="提取来源方式">
              <button
                type="button"
                className={`cd-mode-btn${sourceMode === 'library' ? ' is-active' : ''}`}
                onClick={() => setSourceMode('library')}
              >
                已有课堂产物 ({artifacts.length})
              </button>
              <button
                type="button"
                className={`cd-mode-btn${sourceMode === 'json' ? ' is-active' : ''}`}
                onClick={() => setSourceMode('json')}
              >
                粘贴产物 Payload JSON
              </button>
            </div>

            {sourceMode === 'library' ? (
              loading ? (
                <p role="status" className="t-loading">正在查找本账号可提取的课堂产物…</p>
              ) : artifacts.length === 0 ? (
                <p className="cd-card-summary">当前账号下暂无已保存的课堂产物，请切换为「粘贴产物 Payload JSON」或先在学习活动生成教学卡片。</p>
              ) : (
                <ul className="cd-version-list" aria-label="可提取课堂产物列表">
                  {artifacts.map(item => {
                    const checked = item.artifactId === selectedId
                    return (
                      <li key={item.revisionId} className="cd-version-item">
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
                              {item.display === 'page' ? '整页' : '卡片'} · v{item.version} · {item.payload.requiredCapabilities.length} 项原权限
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
                <label htmlFor="cd-extract-json">WP09 `TeachingArtifactPayload` JSON</label>
                <textarea
                  id="cd-extract-json"
                  className="cd-code"
                  rows={8}
                  placeholder='{"formatVersion":1,"title":"...","display":"card","html":"...","stateShape":...}'
                  value={rawPayloadJson}
                  onChange={e => { setRawPayloadJson(e.target.value); setError('') }}
                />
              </div>
            )}

            <div className="cd-field">
              <label htmlFor="cd-extract-title">新组件名称（可选，默认沿用原产物标题）</label>
              <input id="cd-extract-title" value={title} onChange={e => setTitle(e.target.value)} placeholder="留空则使用原产物标题" />
            </div>

            <div className="cd-meta-bar">
              <div className="cd-field">
                <label htmlFor="cd-extract-summary">覆盖简介（可选）</label>
                <input id="cd-extract-summary" value={summary} onChange={e => setSummary(e.target.value)} placeholder="简述适用课堂场景" />
              </div>
              <div className="cd-field">
                <label htmlFor="cd-extract-tags">标签（逗号分隔，可选）</label>
                <input id="cd-extract-tags" value={tagsText} onChange={e => setTagsText(e.target.value)} placeholder="如：论证, 产物提取" />
              </div>
            </div>

            {error && <p className="cd-banner cd-banner--danger" role="alert">{error}</p>}

            <div className="cd-dialog-actions">
              <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                type="button"
                disabled={busy || (sourceMode === 'library' ? !selectedArtifact : !rawPayloadJson.trim())}
                onClick={() => void handleExtract()}
              >
                提取为 C1 组件草稿
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
