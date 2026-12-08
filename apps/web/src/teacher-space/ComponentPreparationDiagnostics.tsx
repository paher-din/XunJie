import { useCallback, useEffect, useRef, useState } from 'react'
import {
  type ComponentPreparationDiagnosticsSummary,
} from '@xunjie/contracts/teacher-component-library'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import {
  TeacherComponentLibraryClient,
  libraryError,
} from './teacher-component-library'

const STATUS_LABELS: Record<keyof ComponentPreparationDiagnosticsSummary['statusCounts'], string> = {
  ready: '就绪',
  unprepared: '未准备',
  preparing: '准备中',
  'permission-required': '待授权',
  repairable: '可修复失败',
  'unsupported-device': '设备不支持',
  'self-test-failed': '自检失败',
}

const TARGET_LABELS: Record<'student-browser' | 'student-runtime' | 'school-runtime', string> = {
  'student-browser': '学生浏览器沙箱',
  'student-runtime': '学生本机运行时',
  'school-runtime': '学校受控运行时',
}

export function ComponentPreparationDiagnostics({
  client,
  componentId,
  version,
}: {
  client: TeacherComponentLibraryClient
  componentId: string
  version: number | null
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [summary, setSummary] = useState<ComponentPreparationDiagnosticsSummary | null>(null)
  const loadedKeyRef = useRef<string | null>(null)

  const loadDiagnostics = useCallback(async () => {
    if (version === null) return
    setBusy(true)
    setError('')
    try {
      const next = await client.readPreparationDiagnostics(componentId, version)
      loadedKeyRef.current = `${componentId}:${version}`
      setSummary(next)
    } catch (reason) {
      setError(libraryError(reason))
    } finally {
      setBusy(false)
    }
  }, [client, componentId, version])

  useEffect(() => {
    setSummary(null)
    setError('')
    loadedKeyRef.current = null
  }, [componentId, version])

  useEffect(() => {
    if (!open || version === null) return
    const key = `${componentId}:${version}`
    if (loadedKeyRef.current !== key && !busy) {
      void loadDiagnostics()
    }
  }, [busy, componentId, loadDiagnostics, open, version])

  if (version === null) {
    return (
      <details className="cd-disclosure">
        <summary>跨机准备与执行诊断（C2–C4）</summary>
        <p className="cd-muted-note">
          发布至少一个组件版本后，可在此查看各端准备自检报告与课程执行部署目标诊断。
        </p>
      </details>
    )
  }

  const readyRate = summary && summary.classroomReports > 0
    ? `${Math.round((summary.statusCounts.ready / summary.classroomReports) * 100)}%`
    : '—'

  return (
    <details
      className="cd-disclosure"
      onToggle={event => setOpen(event.currentTarget.open)}
    >
      <summary>跨机准备与执行诊断（C2–C4）</summary>
      <div className="cd-trace-grid" aria-live="polite">
        <div className="cd-check-row">
          <div className="cd-trace-badges">
            <span className="cd-badge cd-badge--mono">v{version}</span>
            {summary && (
              <>
                <span className="cd-badge cd-badge--muted">{summary.capabilityLevel} · {summary.executionKind}</span>
                <span className="cd-badge cd-badge--ready">课堂实测 {summary.classroomReports}</span>
                <span className="cd-badge cd-badge--draft">预览探测 {summary.previewReports}</span>
              </>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            busy={busy}
            disabled={busy}
            onClick={() => void loadDiagnostics()}
          >
            <Icon name="refresh" size={14} />刷新跨机诊断
          </Button>
        </div>

        {error && (
          <div className="cd-diag cd-diag--error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {busy && !summary && (
          <p className="cd-muted-note">正在汇总跨设备准备与部署诊断…</p>
        )}

        {summary && (
          <>
            <div className="cd-diag-metrics">
              <div className="cd-diag-metric">
                <span>课堂准备报告</span>
                <strong>{summary.classroomReports}</strong>
              </div>
              <div className="cd-diag-metric">
                <span>课堂就绪率</span>
                <strong>{readyRate}</strong>
              </div>
              <div className="cd-diag-metric">
                <span>预览环境探测</span>
                <strong>{summary.previewReports}</strong>
              </div>
            </div>

            <div className="cd-trace-badges">
              {(Object.keys(summary.statusCounts) as Array<keyof ComponentPreparationDiagnosticsSummary['statusCounts']>)
                .filter(status => summary.statusCounts[status] > 0)
                .map(status => (
                  <span
                    key={status}
                    className={`cd-badge ${status === 'ready' ? 'cd-badge--ready' : 'cd-badge--danger'}`}
                  >
                    <span
                      className={`cd-status-dot ${status === 'ready' ? 'cd-status-dot--ok' : 'cd-status-dot--danger'}`}
                      aria-hidden="true"
                    />
                    {STATUS_LABELS[status]}：{summary.statusCounts[status]}
                  </span>
                ))}
              {summary.classroomReports === 0 && (
                <span className="cd-inline-muted">暂无学生端课堂准备上报记录。</span>
              )}
            </div>

            {summary.byPlatform.length > 0 && (
              <div>
                <strong className="cd-inspector-label">平台与浏览器分布（{summary.byPlatform.length}）</strong>
                <ul className="cd-version-list">
                  {summary.byPlatform.map(row => {
                    const pct = row.total > 0 ? Math.round((row.ready / row.total) * 100) : 0
                    return (
                      <li key={`${row.platform}:${row.browser}`} className="cd-version-item">
                        <span>
                          {row.platform} · {row.browser}
                          <span className="cd-inline-muted">
                            就绪 {row.ready}/{row.total} · 中位耗时 {row.medianDurationMs} ms · 缓存命中 {Math.round(row.cacheHitRate * 100)}%
                          </span>
                        </span>
                        <div className="cd-meter-col">
                          <div className="cd-meter" aria-hidden="true">
                            <div
                              className={`cd-meter-fill${row.nonReady > 0 ? ' cd-meter-fill--warn' : ''}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className={`cd-badge ${row.nonReady === 0 ? 'cd-badge--ready' : 'cd-badge--danger'}`}>
                            {row.nonReady === 0 ? '全部通过' : `异常 ${row.nonReady}`}
                          </span>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}

            {summary.failureHotspots.length > 0 && (
              <div>
                <strong className="cd-inspector-label">准备失败热点（{summary.failureHotspots.length}）</strong>
                <ul className="cd-diag-list">
                  {summary.failureHotspots.map(hotspot => (
                    <li key={`${hotspot.stage}:${hotspot.reason}`} className="cd-diag cd-diag--warning">
                      <div>
                        <strong>{hotspot.stage} · {hotspot.reason}</strong>（{hotspot.count} 次）
                      </div>
                      <small>受影响端：{hotspot.platforms.join('、')}</small>
                      {hotspot.sampleNote && <small>设备备注：{hotspot.sampleNote}</small>}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {(summary.targetSummary.length > 0 || summary.deploymentTargets.length > 0) && (
              <div className="cd-trace-section">
                <strong className="cd-inspector-label">课程执行计划部署目标（C3/C4）</strong>
                {summary.targetSummary.length > 0 && (
                  <div className="cd-trace-badges">
                    {summary.targetSummary.map(item => (
                      <span
                        key={item.target}
                        className={`cd-badge ${item.unavailable > 0 ? 'cd-badge--danger' : 'cd-badge--ready'}`}
                      >
                        <span
                          className={`cd-status-dot ${item.unavailable > 0 ? 'cd-status-dot--danger' : 'cd-status-dot--ok'}`}
                          aria-hidden="true"
                        />
                        {TARGET_LABELS[item.target]}：就绪 {item.ready} / 不可用 {item.unavailable}
                      </span>
                    ))}
                  </div>
                )}
                <ul className="cd-version-list">
                  {summary.deploymentTargets.map(dep => (
                    <li key={`${dep.releaseId}:${dep.planDigest}`} className="cd-version-item">
                      <span>
                        <code>{dep.releaseId.slice(0, 8)}</code> · 计划 <code>{dep.planDigest.slice(0, 10)}</code>
                        {dep.targets.map(t => (
                          <span key={`${t.componentKey}:${t.operationId}:${t.target}`} className="cd-inline-muted">
                            {t.componentKey}/{t.operationId} → {TARGET_LABELS[t.target]}（{t.state === 'ready' ? '就绪' : '不可用'}）：{t.detail}
                          </span>
                        ))}
                      </span>
                      <span className={`cd-badge ${dep.state === 'ready' ? 'cd-badge--ready' : 'cd-badge--danger'}`}>
                        {dep.state === 'ready' ? '部署就绪' : '存在阻断'}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="cd-advisory">
              <Icon name="info-circle" size={15} />
              <span>{summary.advisoryNote}</span>
            </div>
          </>
        )}
      </div>
    </details>
  )
}
