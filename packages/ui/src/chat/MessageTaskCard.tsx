import type { ReactNode } from 'react'
import { IconText } from '../icons'
import { ProgressBar } from '../foundation'
import { StatusChip, type TaskDisplayStatus } from '../foundation'
import { Button } from '../foundation'

export interface MessageTaskCardProps {
  status?: TaskDisplayStatus
  /** undefined omits the course node; an empty string keeps it. */
  course?: string
  title: string
  metadata: readonly ReactNode[]
  /** Omit when progress is unknown; no placeholder is rendered. */
  progress?: { percent: number; done?: boolean }
  onOpen: () => void
  actionLabel?: string
  expanded?: boolean
  detailId?: string
  children?: ReactNode
}

export function MessageTaskCard({ status, course, title, metadata, progress, onOpen, actionLabel, expanded, detailId, children }: MessageTaskCardProps) {
  return (
    <div className={'msg-task-card' + (expanded ? ' is-expanded' : '')}>
      {(status || course !== undefined) && <div className="msg-task-top">
        {status && <StatusChip status={status} />}
        {course !== undefined && <span className="msg-task-course">{course}</span>}
      </div>}
      <h4>{title}</h4>
      <div className="msg-task-meta">
        {metadata.map((item, index) => <span key={index}>{item}</span>)}
      </div>
      {progress && <ProgressBar percent={progress.percent} done={progress.done} />}
      <Button className="msg-task-enter" onClick={onOpen} aria-label={actionLabel ? actionLabel + '：' + title : undefined}
        aria-expanded={expanded} aria-controls={expanded ? detailId : undefined}>
        <IconText className={expanded ? 'msg-task-collapse-icon' : undefined}
          name={expanded === undefined ? 'arrow-right' : 'alt-arrow-down'} position="end">{actionLabel ?? '进入任务'}</IconText>
      </Button>
      {children}
    </div>
  )
}
