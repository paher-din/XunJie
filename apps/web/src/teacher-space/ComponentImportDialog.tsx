import { useState, type ChangeEvent, type DragEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { componentImportSchema, type ComponentValidationReport } from '@xunjie/contracts/components'
import type { TeacherComponentDetail } from '@xunjie/contracts/teacher-component-library'
import { Button } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import { Icon } from '@xunjie/ui/icons'
import { TeacherComponentLibraryClient, libraryError } from './teacher-component-library'
import './component-designer.css'

export function ComponentImportDialog({ open, client, onOpenChange, onImported }: {
  open: boolean
  client: TeacherComponentLibraryClient
  onOpenChange: (open: boolean) => void
  onImported: (detail: TeacherComponentDetail) => void
}) {
  const [rawJson, setRawJson] = useState('')
  const [fileLabel, setFileLabel] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [summary, setSummary] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [publishImmediately, setPublishImmediately] = useState(true)
  const [report, setReport] = useState<ComponentValidationReport | null>(null)
  const [parseError, setParseError] = useState('')
  const [busyAction, setBusyAction] = useState<'validate' | 'import' | null>(null)
  const busy = busyAction !== null

  const loadFile = async (file: File) => {
    try {
      const text = await file.text()
      setRawJson(text)
      setFileLabel(`${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`)
      setReport(null)
      setParseError('')
    } catch {
      setParseError('无法读取所选 JSON 文件。')
    }
  }

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    await loadFile(file)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragOver(false)
    const file = event.dataTransfer.files?.[0]
    if (file) void loadFile(file)
  }

  const runValidate = async (): Promise<unknown | null> => {
    setParseError('')
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawJson)
    } catch (err) {
      setReport(null)
      setParseError(err instanceof Error ? `JSON 格式错误：${err.message}` : '请输入合法 JSON。')
      return null
    }
    setBusyAction('validate')
    try {
      const checked = await client.validate(parsedJson)
      setReport(checked)
      return checked.valid ? parsedJson : null
    } catch (err) {
      setParseError(libraryError(err))
      return null
    } finally {
      setBusyAction(null)
    }
  }

  const handleImport = async () => {
    setParseError('')
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawJson)
    } catch (err) {
      setParseError(err instanceof Error ? `JSON 格式错误：${err.message}` : '请输入合法 JSON。')
      return
    }
    setBusyAction('import')
    try {
      const checked = await client.validate(parsedJson)
      setReport(checked)
      const shouldPublish = publishImmediately && checked.valid
      const parsedBundle = componentImportSchema.safeParse(parsedJson)
      if (!parsedBundle.success) {
        setParseError(parsedBundle.error.issues[0]?.message ?? '组件包格式未通过检查，请检查 JSON 内容。')
        return
      }
      if (publishImmediately && !checked.valid) {
        setParseError(
          checked.errors.some(issue => issue.category === 'presentation')
            ? '界面显示检查未通过，请按提示修改，或取消勾选后存为草稿。'
            : '校验未通过，无法直接发布。请按提示修正，或取消勾选后存为草稿。',
        )
        return
      }
      const tags = tagsText.split(/[,，]/).map(s => s.trim()).filter(Boolean).slice(0, 8)
      const detail = await client.importPackage({
        bundle: parsedBundle.data,
        ...(summary.trim() ? { summary: summary.trim() } : {}),
        ...(tags.length ? { tags } : {}),
        publishImmediately: shouldPublish,
      })
      toast.success(shouldPublish ? '组件包已导入并发布。' : '组件包已导入为草稿。')
      onImported(detail)
      onOpenChange(false)
    } catch (err) {
      setParseError(libraryError(err))
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!busy) onOpenChange(next) }}>
      <Dialog.Portal>
        <Dialog.Overlay className="xj-confirm-overlay" />
        <Dialog.Content className="cd-modal">
          <div className="cd-modal-head">
            <div className="cd-modal-titles">
              <Dialog.Title className="cd-modal-title">导入组件包</Dialog.Title>
              <Dialog.Description className="cd-modal-desc">
                选择或粘贴组件包 JSON，导入前会自动校验资源摘要、沙箱安全与界面显示。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="cd-modal-close" aria-label="关闭导入弹窗" disabled={busy}>
                <Icon name="close" size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className="cd-modal-body">
            <div
              className={`cd-dropzone${dragOver ? ' is-dragover' : ''}`}
              onDragOver={event => { event.preventDefault(); setDragOver(true) }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
            >
              <div className="cd-dropzone-icon" aria-hidden="true">
                <Icon name="upload-minimalistic" size={16} />
              </div>
              <div className="cd-dropzone-copy">
                <label htmlFor="cd-import-file">选择或拖入 JSON 文件</label>
                <span>{fileLabel || '支持 formatVersion 1–4 组件包'}</span>
              </div>
              <input id="cd-import-file" type="file" accept=".json,application/json" onChange={e => void handleFileChange(e)} />
            </div>

            <div className="cd-field">
              <label htmlFor="cd-import-json">或粘贴组件包 JSON</label>
              <textarea
                id="cd-import-json"
                className="cd-code"
                rows={7}
                placeholder='{"manifest":{...},"contentBase64":"..."}'
                value={rawJson}
                onChange={e => { setRawJson(e.target.value); setFileLabel(''); setReport(null); setParseError('') }}
              />
            </div>

            <details className="cd-disclosure">
              <summary>更多选项（可选）</summary>
              <div className="cd-options-grid">
                <div className="cd-field">
                  <label htmlFor="cd-import-summary">覆盖简介</label>
                  <input id="cd-import-summary" value={summary} onChange={e => setSummary(e.target.value)} placeholder="简述适用课堂场景" />
                </div>
                <div className="cd-field">
                  <label htmlFor="cd-import-tags">标签（逗号分隔）</label>
                  <input id="cd-import-tags" value={tagsText} onChange={e => setTagsText(e.target.value)} placeholder="如：阅读, 实验" />
                </div>
              </div>
            </details>

            {parseError && <p className="cd-banner cd-banner--danger" role="alert">{parseError}</p>}

            {report && (
              <div className="cd-report" aria-live="polite">
                <div className="cd-report-head">
                  <span className={`cd-badge ${report.valid ? 'cd-badge--ready' : 'cd-badge--danger'}`}>
                    {report.valid ? '校验通过' : `发现 ${report.errors.length} 项错误`}
                  </span>
                  {report.warnings.length > 0 && (
                    <span className="cd-badge cd-badge--draft">建议 {report.warnings.length} 项</span>
                  )}
                </div>
                {(report.errors.length > 0 || report.warnings.length > 0) && (
                  <ul className="cd-diag-list">
                    {report.errors.map((item, idx) => (
                      <li key={`err-${idx}`} className="cd-diag cd-diag--error">
                        <strong>[{item.code}] {item.message}</strong>
                        <small>{item.fixHint}</small>
                      </li>
                    ))}
                    {report.warnings.map((item, idx) => (
                      <li key={`warn-${idx}`} className="cd-diag cd-diag--warning">
                        <strong>[{item.code}] {item.message}</strong>
                        <small>{item.fixHint}</small>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <div className="cd-modal-foot">
            <label className="cd-check-label">
              <input
                type="checkbox"
                checked={publishImmediately}
                disabled={busy}
                onChange={e => setPublishImmediately(e.target.checked)}
              />
              <span>校验通过后直接发布</span>
            </label>
            <div className="cd-modal-foot-actions">
              <Button type="button" variant="outline" busy={busyAction === 'validate'} disabled={busy || !rawJson.trim()} onClick={() => void runValidate()}>
                预检
              </Button>
              <Button type="button" busy={busyAction === 'import'} disabled={busy || !rawJson.trim()} onClick={() => void handleImport()}>
                {publishImmediately ? '导入并发布' : '导入为草稿'}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
