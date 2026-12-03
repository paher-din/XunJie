import type { ReactNode } from 'react'
import { IconText } from '../icons'
import { Button, FilterRail, SearchField } from '../foundation'

export interface TaskToolbarProps<T extends string> {
  filters: readonly T[]
  value: T
  onFilter: (value: T) => void
  query: string
  onQuery: (value: string) => void
}

/** 筛选与搜索的展示；实际任务过滤由页面负责。 */
export function TaskToolbar<T extends string>({ filters, value, onFilter, query, onQuery }: TaskToolbarProps<T>) {
  return <div className="task-toolbar">
    <FilterRail ariaLabel="筛选任务" items={filters.map(filter => ({ id: filter, label: filter }))}
      value={value} onChange={onFilter} />
    <SearchField ariaLabel="搜索任务" placeholder="搜索任务或课程…" value={query} onChange={onQuery} />
  </div>
}

export interface ContinueTaskCardProps {
  tag: ReactNode
  title: string
  /** undefined 省略段落，空字符串保留空段落。 */
  description?: string
  meta: ReactNode
  metaClassName: 'db-side' | 'pct'
  action: string
  onOpen: () => void
  onOpenIntent?: () => void
}

/** 继续任务的纯展示；推荐、进度计算与导航由页面负责。 */
export function ContinueTaskCard({ tag, title, description, meta, metaClassName, action, onOpen, onOpenIntent }: ContinueTaskCardProps) {
  return <div className="db-continue">
    <span className="course-tag"><i className="dot" />{tag}</span>
    <h3>{title}</h3>
    {description !== undefined && <p>{description}</p>}
    <div className="db-continue-foot">
      <span className={metaClassName}>{meta}</span>
      <Button onClick={onOpen} onFocus={onOpenIntent} onPointerEnter={onOpenIntent}>
        <IconText name="arrow-right" position="end">{action}</IconText>
      </Button>
    </div>
  </div>
}
