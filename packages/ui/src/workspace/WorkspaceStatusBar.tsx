import { IconText } from '../icons'
import './workspace-status-bar.css'

interface WorkspaceStatusBarProps {
  /** 仅用于只读、冲突、保存待核对等例外态；正常自动保存不显示。 */
  workLabel?: string
  workDescription?: string
  attention: boolean
  executionLabel?: string
}

export function WorkspaceStatusBar({ workLabel, workDescription, attention, executionLabel }: WorkspaceStatusBarProps) {
  if (!workLabel && !executionLabel) return null
  return <section className="ui-workspace-status" aria-label="工作区状态">
    {workLabel && <span role="status" className="ui-workspace-work" data-attention={attention} title={workDescription} aria-label={workDescription}>
      <IconText name="folder-with-files" size={14} tone="neutral">{workLabel}</IconText>
    </span>}
    {executionLabel && <span role="status" className="ui-workspace-status-item">{executionLabel}</span>}
  </section>
}
