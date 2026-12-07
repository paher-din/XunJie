import { useState, type ChangeEvent } from 'react'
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
  const [summary, setSummary] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [publishImmediately, setPublishImmediately] = useState(true)
  const [report, setReport] = useState<ComponentValidationReport | null>(null)
  const [parseError, setParseError] = useState('')
  const [busy, setBusy] = useState(false)

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      setRawJson(text)
      setReport(null)
      setParseError('')
    } catch {
      setParseError('无法读取所选 JSON 文件。')
    }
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
    setBusy(true)
    try {
      const checked = await client.validate(parsedJson)
      setReport(checked)
      return checked.valid ? parsedJson : null
    } catch (err) {
      setParseError(libraryError(err))
      return null
    } finally {
      setBusy(false)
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
    setBusy(true)
    try {
      const checked = await client.validate(parsedJson)
      setReport(checked)
      const shouldPublish = publishImmediately && checked.valid
      const parsedBundle = componentImportSchema.safeParse(parsedJson)
      if (!parsedBundle.success) {
        setParseError(parsedBundle.error.issues[0]?.message ?? '组件包结构未通过基础格式检查，无法导入草稿。')
        return
      }
      if (publishImmediately && !checked.valid) {
        setParseError(checked.errors.some(issue => issue.category === 'presentation')
          ? '实屏检查未通过。请按下方提示修改组件，或先存为草稿。'
          : '存在 L1 阻断错误，无法直接发布。请修正后再发布，或先存为草稿。')
        return
      }
      const tags = tagsText.split(/[,，]/).map(s => s.trim()).filter(Boolean).slice(0, 8)
      const detail = await client.importPackage({
        bundle: parsedBundle.data,
        ...(summary.trim() ? { summary: summary.trim() } : {}),
        ...(tags.length ? { tags } : {}),
        publishImmediately: shouldPublish,
      })
      toast.success(shouldPublish ? '组件包已通过校验并发布到组件库。' : '组件包已导入为草稿。')
      onImported(detail)
      onOpenChange(false)
    } catch (err) {
      setParseError(libraryError(err))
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
              <Dialog.Title className="xj-confirm-title">导入组件包（开发者 / C1–C4）</Dialog.Title>
              <Dialog.Description className="xj-confirm-description">
                支持 `ComponentImport` JSON（v1–v4，含 WASM 算法、受控依赖与原生仿真声明）。发布前会校验契约和资源，并在 Chrome 中检查控件和布局。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button type="button" variant="outline" aria-label="关闭导入弹窗" disabled={busy}>
                <Icon name="close" size={16} />
              </Button>
            </Dialog.Close>
          </div>

          <div className="cd-dialog-body">
            <div className="cd-field">
              <label htmlFor="cd-import-file">选择组件包文件（`.json`）</label>
              <input id="cd-import-file" type="file" accept=".json,application/json" onChange={e => void handleFileChange(e)} />
            </div>

            <div className="cd-field">
              <label htmlFor="cd-import-json">或粘贴完整 `ComponentImport` JSON</label>
              <textarea
                id="cd-import-json"
                className="cd-code"
                rows={8}
                placeholder='{"requestId":"...","manifest":{"formatVersion":4,...},"contentBase64":"..."}'
                value={rawJson}
                onChange={e => { setRawJson(e.target.value); setReport(null); setParseError('') }}
              />
            </div>

            <div className="cd-meta-bar">
              <div className="cd-field">
                <label htmlFor="cd-import-summary">覆盖简介（可选）</label>
                <input id="cd-import-summary" value={summary} onChange={e => setSummary(e.target.value)} placeholder="简述适用课堂场景" />
              </div>
              <div className="cd-field">
                <label htmlFor="cd-import-tags">标签（逗号分隔，可选）</label>
                <input id="cd-import-tags" value={tagsText} onChange={e => setTagsText(e.target.value)} placeholder="如：阅读, 实验" />
              </div>
            </div>

            <label className="cd-check-label">
              <input
                type="checkbox"
                checked={publishImmediately}
                onChange={e => setPublishImmediately(e.target.checked)}
              />
              <span>校验通过后直接发布为可用版本</span>
            </label>

            {parseError && <p className="cd-banner cd-banner--danger" role="alert">{parseError}</p>}

            {report && (
              <div className="cd-pane" aria-live="polite">
                <div className="cd-pills">
                  <span className="cd-pill cd-pill--level">{report.capabilityLevel}</span>
                  <span className={`cd-pill ${report.valid ? 'cd-pill--ready' : 'cd-pill--invalid'}`}>
                    {report.valid ? '发布校验通过' : `${report.errors.some(issue => issue.category === 'presentation') ? '实屏' : 'L1'} 阻断 ${report.errors.length} 项`}
                  </span>
                  {report.warnings.length > 0 && (
                    <span className="cd-pill cd-pill--draft">L2 建议 {report.warnings.length} 项</span>
                  )}
                </div>
                {(report.errors.length > 0 || report.warnings.length > 0) && (
                  <ul className="cd-diag-list">
                    {report.errors.map((item, idx) => (
                      <li key={`err-${idx}`} className="cd-diag cd-diag--error">
                        <strong>[{item.code}] {item.message}</strong>
                        <small>{item.location.field ?? item.location.file ?? item.category} · 建议：{item.fixHint}</small>
                      </li>
                    ))}
                    {report.warnings.map((item, idx) => (
                      <li key={`warn-${idx}`} className="cd-diag cd-diag--warning">
                        <strong>[{item.code}] {item.message}</strong>
                        <small>{item.location.field ?? item.location.file ?? item.category} · 建议：{item.fixHint}</small>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="cd-dialog-actions">
              <Button type="button" variant="outline" disabled={busy || !rawJson.trim()} onClick={() => void runValidate()}>
                先预检契约
              </Button>
              <Button type="button" disabled={busy || !rawJson.trim()} onClick={() => void handleImport()}>
                {publishImmediately ? '校验并发布' : '导入为草稿'}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
