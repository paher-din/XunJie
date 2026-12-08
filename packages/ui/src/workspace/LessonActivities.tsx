import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import './lesson-activities.css'

export type LessonActivityItem = { key: string; title: string; placement: 'step' | 'companion'; body: ReactNode }

/** A step and its companions stay in the same DOM when the available width changes. */
export function LessonActivities({ items, selected, onSelect }: {
  items: LessonActivityItem[]; selected: string; onSelect(key: string): void
}) {
  const groups: LessonActivityItem[][] = []
  for (const item of items) {
    if (!groups.length || item.placement === 'step') groups.push([])
    groups[groups.length - 1].push(item)
  }
  const active = groups.find(group => group.some(item => item.key === selected)) ?? groups[0]
  const groupKey = active?.[0].key
  const [visited, setVisited] = useState<string[]>([])
  const stage = useRef<HTMLDivElement>(null)
  const sections = useRef(new Map<string, HTMLElement>())
  function reveal(key: string) {
    const pane = stage.current, section = sections.current.get(key)
    if (pane && section) pane.scrollTop += section.getBoundingClientRect().top - pane.getBoundingClientRect().top
  }
  useLayoutEffect(() => {
    if (groupKey) setVisited(previous => previous.includes(groupKey) ? previous : [...previous, groupKey])
    reveal(selected)
  }, [groupKey, selected])
  if (!active) return null
  return <div className="ws-lesson-activities">
    <nav aria-label="课堂活动" className="ws-lesson-navigation">{items.map(item =>
      <button type="button" key={item.key} aria-current={item.key === selected ? 'step' : undefined}
        onClick={() => { onSelect(item.key); if (item.key === selected) reveal(item.key) }}>{item.title}</button>)}</nav>
    <div className="ws-lesson-stage" ref={stage}>{groups.map(group => {
      const key = group[0].key
      if (key !== groupKey && !visited.includes(key)) return null
      return <div key={key} className="ws-lesson-group" data-companions={group.length > 1 || undefined} hidden={key !== groupKey}
        style={{ '--lesson-companions': Math.max(1, group.length - 1) } as CSSProperties}>
        {group.map(item => <section key={item.key} aria-label={item.title} data-placement={item.placement}
          ref={node => { if (node) sections.current.set(item.key, node); else sections.current.delete(item.key) }}
          className="ws-lesson-item">{item.body}</section>)}
      </div>
    })}</div>
  </div>
}
