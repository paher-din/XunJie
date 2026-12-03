import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type DragEventHandler,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import './section-tabs.css'

export type SectionTabTone = 'blue' | 'green' | 'amber' | 'teal'

/** 一条页签：按钮只负责切页，右侧附属动作（切课、关闭等）由调用方提供。 */
export interface SectionTabItem {
  id: string
  label: ReactNode
  icon?: ReactNode
  tone?: SectionTabTone
  iconClassName?: string
  /** 标签被省略时给出的完整名称。 */
  title?: string
  /** 与页签按钮同处一块、但不触发切页的附属按钮或菜单。 */
  accessory?: ReactNode
  /** 标签块上的业务类名，用于本页专属宽度或状态钩子。 */
  className?: string
  /** 页签按钮上的业务类名。 */
  buttonClassName?: string
  tabId?: string
  panelId?: string
  ariaLabel?: string
  itemRef?: Ref<HTMLDivElement>
  /** 透传给页签按钮的原生属性；拖拽等交互从这里接入。 */
  buttonProps?: Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    'id' | 'role' | 'type' | 'children' | 'className' | 'tabIndex' | 'aria-selected' | 'aria-controls' | 'aria-label' | 'onClick' | 'onKeyDown'
  >
}

export interface SectionTabsProps {
  items: SectionTabItem[]
  activeId: string
  onActivate: (id: string) => void
  ariaLabel: string
  /** 标签条最左侧的非页签控件，例如返回按钮。 */
  leading?: ReactNode
  /** 标签条最右侧的状态或操作。 */
  actions?: ReactNode
  className?: string
  as?: 'div' | 'header'
  onDragOver?: DragEventHandler<HTMLElement>
  onDrop?: DragEventHandler<HTMLElement>
}

/**
 * 课程工作台与学生工作区共用的顶栏标签条：纸面标签、选中白面落到底线、
 * 两侧内凹弧脚与下方内容相接。宽度固定、文字省略，切换时白面直接落到目标页签。
 */
export function SectionTabs({
  items,
  activeId,
  onActivate,
  ariaLabel,
  leading,
  actions,
  className = '',
  as = 'div',
  onDragOver,
  onDrop,
}: SectionTabsProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const [glider, setGlider] = useState<{ left: number; width: number } | null>(null)
  const autoId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const active = items.some((item) => item.id === activeId) ? activeId : items[0]?.id
  const layoutKey = items.map((item) => `${item.id}:${typeof item.label === 'string' ? item.label : ''}`).join('|')

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const measure = () => {
      const current = list.querySelector<HTMLElement>('[data-section-tab][data-active]')
      if (!current || !current.offsetWidth) {
        setGlider(null)
        return
      }
      const next = { left: Math.round(current.offsetLeft), width: Math.round(current.offsetWidth) }
      setGlider((previous) => previous && previous.left === next.left && previous.width === next.width ? previous : next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    list.querySelectorAll<HTMLElement>('[data-section-tab]').forEach((node) => observer.observe(node))
    let live = true
    void document.fonts?.ready.then(() => { if (live) measure() })
    return () => {
      live = false
      observer.disconnect()
    }
  }, [active, layoutKey])

  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % items.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + items.length) % items.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = items.length - 1
    if (nextIndex == null || items.length === 0) return
    event.preventDefault()
    const next = items[nextIndex]
    onActivate(next.id)
    buttons.current.get(next.id)?.focus()
  }

  const Root = as
  return (
    <Root
      className={`ui-tabs ${className}`.trim()}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {leading != null && <div className="ui-tabs-leading">{leading}</div>}
      <div className="ui-tabs-list" role="tablist" aria-label={ariaLabel} aria-orientation="horizontal" ref={listRef}>
        {glider && (
          <span className="ui-tabs-glider" aria-hidden="true" style={{ width: glider.width, transform: `translateX(${glider.left}px)` }}>
            <span className="ui-tabs-glider-edge" />
            <svg className="ui-tabs-glider-arc is-left" viewBox="0 0 13 14" width="13" height="14" aria-hidden="true">
              <path className="arc-fill" d="M 0 13 A 12 12 0 0 0 12 1 L 13 1 L 13 13 L 0 13 Z" />
              <path className="arc-fill" d="M 1 13 L 13 13 L 13 14 L 1 14 Z" />
              <path className="arc-line" d="M 12 1 A 12 12 0 0 1 0 13" />
            </svg>
            <svg className="ui-tabs-glider-arc is-right" viewBox="0 0 13 14" width="13" height="14" aria-hidden="true">
              <path className="arc-fill" d="M 13 13 A 12 12 0 0 1 1 1 L 0 1 L 0 13 L 13 13 Z" />
              <path className="arc-fill" d="M 0 13 L 12 13 L 12 14 L 0 14 Z" />
              <path className="arc-line" d="M 1 1 A 12 12 0 0 0 13 13" />
            </svg>
          </span>
        )}
        {items.map((item, index) => {
          const selected = item.id === active
          const tabId = item.tabId ?? `${autoId}-tab-${index}`
          return (
            <div
              key={item.id}
              ref={item.itemRef}
              role="presentation"
              data-section-tab={item.id}
              data-active={selected ? '' : undefined}
              className={`ui-tab${item.tone ? ` ui-tab--${item.tone}` : ''}${item.className ? ` ${item.className}` : ''}`}
            >
              <button
                type="button"
                role="tab"
                id={tabId}
                aria-selected={selected}
                aria-controls={item.panelId}
                aria-label={item.ariaLabel}
                tabIndex={selected ? 0 : -1}
                className={`ui-tab-button${item.buttonClassName ? ` ${item.buttonClassName}` : ''}`}
                {...item.buttonProps}
                onClick={() => onActivate(item.id)}
                onKeyDown={(event) => move(event, index)}
                ref={(node) => {
                  if (node) buttons.current.set(item.id, node)
                  else buttons.current.delete(item.id)
                }}
              >
                {item.icon != null && (
                  <span className={`ui-tab-icon${item.iconClassName ? ` ${item.iconClassName}` : ''}`} aria-hidden="true">
                    {item.icon}
                  </span>
                )}
                <span className="ui-tab-label" title={item.title}>{item.label}</span>
              </button>
              {item.accessory}
            </div>
          )
        })}
      </div>
      {actions != null && <div className="ui-tabs-actions">{actions}</div>}
    </Root>
  )
}
