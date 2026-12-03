import { useRef, type ReactNode } from 'react'
import { Icon, IconText, type IconName } from '../icons'
import './activity-card-menu.css'

const icons: IconName[] = ['virtual-board', 'code-square', 'structure']

/** Presentation shared by the product catalog and the isolated legacy preview. */
export interface CourseTilesProps {
  courses: string[]; toneOf: (id: string) => number; onOpen: (id: string, keyboard: boolean) => void
  titleOf?: (id: string) => string; summaryOf: (id: string) => string
  actionOf?: (id: string) => string; idKind?: 'course' | 'activity'; onOpenIntent?: () => void
}

export function CourseTiles({ courses, toneOf, onOpen, onOpenIntent, titleOf = id => id, summaryOf, actionOf, idKind = 'course' }: CourseTilesProps) {
  return <div className="course-tiles">
    {courses.map(id => <CourseTile key={id} id={id} title={titleOf(id)} summary={summaryOf(id)}
      tone={toneOf(id)} onOpen={keyboard => onOpen(id, keyboard)} onOpenIntent={onOpenIntent}
      action={actionOf?.(id)} idKind={idKind} />)}
  </div>
}
export interface CourseTileProps {
  id: string; title: string; summary: string; tone: number
  action?: string; idKind?: 'course' | 'activity'
  onOpen: (keyboard: boolean) => void
  onOpenIntent?: () => void
}

/** 课程卡的首帧骨架：复用正式卡片的网格、高度和底部操作位。 */
export function CourseTilesSkeleton({ count = 3, label = '正在读取课程' }: { count?: number; label?: string }) {
  return <div className="course-tiles course-tiles-skeleton" role="status" aria-label={label} aria-busy="true">
    {Array.from({ length: count }, (_, index) => <div className="course-tile course-tile-skeleton" aria-hidden="true" key={index}>
      <span className="course-cover-ph course-tile-skeleton-cover" />
      <span className="course-tile-body">
        <span className="course-tile-skeleton-line course-tile-skeleton-title" />
        <span className="course-tile-skeleton-line course-tile-skeleton-copy" />
        <span className="course-tile-foot"><span className="course-tile-skeleton-action" /></span>
      </span>
    </div>)}
  </div>
}

export function CourseTile({ id, title, summary, tone, onOpen, onOpenIntent, action = '查看任务', idKind = 'course' }: CourseTileProps) {
  return <button className="course-tile" data-course-id={idKind === 'course' ? id : undefined}
    data-activity-id={idKind === 'activity' ? id : undefined} onFocus={onOpenIntent} onPointerEnter={onOpenIntent}
    onClick={event => onOpen(event.detail === 0)}>
    {/* DESIGN.md C1–C4: the geometric fallback is the confirmed cover. No illustration has been
        produced yet, so never request a non-existent /courses/*.png (which only caused a 404). */}
    <span className={`course-cover-ph course-${tone % 3}`} aria-hidden><Icon name={icons[tone % 3]} size={48} /></span>
    <span className="course-tile-body"><h3>{title}</h3><p>{summary}</p>
      <span className="course-tile-foot"><span className="cb-primary">{action}</span></span>
    </span>
  </button>
}

export interface TaskCardOrigin {
  panel: DOMRect
  title: DOMRect
  trigger: HTMLButtonElement
  /** The click came from the keyboard; the dialog should fade rather than fly. */
  keyboard: boolean
}

export interface LearningTaskCardProps {
  title: string; goal?: string; badge?: ReactNode; children?: ReactNode; footer?: ReactNode
  action: string; onOpen: (origin?: TaskCardOrigin) => void; accessibleLabel?: string; activityId?: string
  opensDialog?: boolean; disabled?: boolean; menu?: ReactNode
  /** Warm the destination while the pointer or focus is on the card. */
  onPrefetch?: () => void
}

export function LearningTaskCard({ title, goal, badge, children, footer, action, onOpen, accessibleLabel, activityId,
  opensDialog, disabled, menu, onPrefetch }: LearningTaskCardProps) {
  const cardRef = useRef<HTMLButtonElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const open = (keyboard: boolean) => {
    const trigger = cardRef.current
    const heading = titleRef.current
    onOpen(trigger && heading ? { panel: trigger.getBoundingClientRect(), title: heading.getBoundingClientRect(), trigger, keyboard } : undefined)
  }
  const card = <button ref={cardRef} type="button" aria-label={accessibleLabel} aria-haspopup={opensDialog ? 'dialog' : undefined}
    disabled={disabled} data-activity-id={activityId} className={`task-card${children ? '' : ' task-card-without-progress'}`}
    onClick={event => open(event.detail === 0)} onFocus={onPrefetch} onPointerEnter={onPrefetch}>
    {badge && <div>{badge}</div>}<h3 ref={titleRef}>{title}</h3>{goal && <p>{goal}</p>}{children}
    <div className="card-foot"><span>{footer}</span><span className="action"><IconText name="arrow-right" position="end">{action}</IconText></span></div>
  </button>
  return menu ? <div className="task-card-shell">{card}<div className="task-card-menu">{menu}</div></div> : card
}

export interface LearningCardGridProps { children: ReactNode }

export function LearningCardGrid({ children }: LearningCardGridProps) {
  return <div className="task-card-grid">{children}</div>
}
