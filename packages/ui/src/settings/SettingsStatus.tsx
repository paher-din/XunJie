import type { ReactNode } from 'react'
import './settings-status.css'

export type SettingsStatusTone = 'neutral' | 'loading' | 'error'

/** 设置页内的非模态状态层：用于加载、只读、部分失败与可恢复错误。 */
export function SettingsStatus({ tone = 'neutral', title, description, action, className, reveal = false }: {
  tone?: SettingsStatusTone
  title: string
  description?: string
  action?: ReactNode
  className?: string
  /** 只在条件插入、需要按高度展开的状态块上开启，避免所有状态双重入场。 */
  reveal?: boolean
}) {
  const status = <div className={'st-status' + (className ? ' ' + className : '')} data-tone={tone}>
    <div className="st-status-copy" role={tone === 'error' ? 'alert' : 'status'}
      aria-live={tone === 'error' ? 'assertive' : 'polite'} aria-atomic="true" aria-busy={tone === 'loading' || undefined}>
      <div className="st-status-title" data-motion={tone === 'loading' ? 'essential' : undefined}>{title}</div>
      {description && <p className="st-status-description">{description}</p>}
    </div>
    {action && <div className="st-status-action">{action}</div>}
  </div>
  return reveal ? <div className="st-reveal">{status}</div> : status
}

/** 只显示加载环的设置状态；视觉层没有文字，读屏保留动作说明。 */
export function SettingsLoading({ label }: { label: string }) {
  return <span className="st-loading" role="status" aria-label={label} aria-live="polite">
    <span className="st-spinner" data-motion="essential" aria-hidden="true" />
  </span>
}
