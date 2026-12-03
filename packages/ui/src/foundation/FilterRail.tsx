import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import './filter-rail.css'

/** 一段筛选：按钮只负责切换，右侧计数、悬停全名与页面专属宽度由调用方给出。 */
export interface FilterRailItem<T extends string> {
  id: T
  label: ReactNode
  count?: ReactNode
  /** 标签被轨道宽度截断时，悬停或聚焦浮出的完整名称。 */
  tooltip?: string
  /** 页面专属的轨道项类名，例如资料库任务的固定槽宽。 */
  className?: string
}

export interface FilterRailProps<T extends string> {
  items: readonly FilterRailItem<T>[]
  value: T | null
  onChange: (id: T) => void
  ariaLabel: string
  /** 轨道末尾的非选中控件，例如「更多」菜单。 */
  trailing?: ReactNode
  className?: string
}

function FilterRailItemView<T extends string>({ item, selected, onSelect }: {
  item: FilterRailItem<T>
  selected: boolean
  onSelect: () => void
}) {
  const labelRef = useRef<HTMLSpanElement>(null)
  const [truncated, setTruncated] = useState(false)
  useLayoutEffect(() => {
    if (!item.tooltip) return
    const label = labelRef.current
    if (!label) return
    const measure = () => setTruncated(label.scrollWidth > label.clientWidth + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(label)
    return () => observer.disconnect()
  }, [item.tooltip, item.label])
  return <button type="button" aria-pressed={selected}
    className={`ui-filter-rail-item${item.className ? ` ${item.className}` : ''}`}
    data-tooltip={item.tooltip && truncated ? item.tooltip : undefined} onClick={onSelect}>
    <span ref={labelRef} className="ui-filter-rail-label">{item.label}</span>
    {item.count != null && <small className="ui-filter-rail-count">{item.count}</small>}
  </button>
}

/** 教师任务范围、任务状态与学生课程任务共用的分段滑轨：浅灰轨道，当前项落在白色亮面上。 */
export function FilterRail<T extends string>({ items, value, onChange, ariaLabel, trailing, className = '' }: FilterRailProps<T>) {
  return <div className={`ui-filter-rail${className ? ` ${className}` : ''}`}>
    <div className="ui-filter-rail-track" role="group" aria-label={ariaLabel}>
      {items.map(item => <FilterRailItemView key={item.id} item={item} selected={item.id === value} onSelect={() => onChange(item.id)} />)}
      {trailing}
    </div>
  </div>
}
