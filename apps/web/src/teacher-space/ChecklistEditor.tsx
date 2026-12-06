import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Icon } from '@xunjie/ui/icons'

export type ChecklistItem = { itemId: string; text: string }

export function ChecklistRow({ index, handle, children, actions, dragging, style }: {
  index: number; handle?: ReactNode; children: ReactNode; actions?: ReactNode; dragging?: boolean; style?: CSSProperties
}) {
  return <div data-checklist-row="" className={dragging ? 't-objective-row is-dragging' : 't-objective-row'} style={style}>
    {handle ?? <span className="t-objective-handle t-checklist-review-handle" aria-hidden="true"><Icon name="drag-handle" size={14} /></span>}
    <span className="t-objective-index" aria-hidden="true">{index}</span>
    {children}
    <div className="t-objective-actions">{actions ?? <span className="t-icon-btn t-checklist-review-handle" aria-hidden="true"><Icon name="trash-bin-trash" size={14} /></span>}</div>
  </div>
}

type DragState = { index: number; startY: number; offset: number; target: number; stride: number }
type DragView = Omit<DragState, 'startY'>

const MAX_ITEMS = 20

const moveItem = (items: ChecklistItem[], from: number, to: number) => {
  const next = items.slice()
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved!)
  return next
}

/** 学习清单：拖动柄排序（指针拖动跟手、方向键也能移），底部一条与学习材料同款的添加入口。 */
export function ChecklistEditor({ items, disabled, onChange }: {
  items: ChecklistItem[]; disabled: boolean; onChange: (items: ChecklistItem[]) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const drag = useRef<DragState | null>(null)
  const [view, setView] = useState<DragView | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const sortable = !disabled && items.length > 1
  const sorting = view !== null

  const rows = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[data-checklist-row]') ?? [])

  const start = (event: PointerEvent<HTMLButtonElement>, index: number) => {
    if (!sortable || event.button !== 0) return
    const measured = rows()
    if (measured.length < 2) return
    // 每一步的跨距按实际排布量，行高或间距改了拖动照样贴合。
    const stride = measured[1]!.getBoundingClientRect().top - measured[0]!.getBoundingClientRect().top
    if (!(stride > 0)) return
    event.preventDefault()
    // 指针已失效时捕获会抛错；捕获失败也照常跟手，拖动本身不依赖它。
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* 忽略 */ }
    drag.current = { index, startY: event.clientY, offset: 0, target: index, stride }
    setView({ index, offset: 0, target: index, stride })
  }

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current
    if (!state) return
    // 拖动量夹在本行的首尾槽位之间：越过边界不回弹到列表外，落点也不会跑出清单。
    const offset = Math.max(-state.index * state.stride,
      Math.min((items.length - 1 - state.index) * state.stride, event.clientY - state.startY))
    const target = state.index + Math.round(offset / state.stride)
    drag.current = { ...state, offset, target }
    setView({ index: state.index, offset, target, stride: state.stride })
  }

  const end = (commit: boolean) => {
    const state = drag.current
    if (!state) return
    drag.current = null
    setView(null)
    if (commit && state.target !== state.index) {
      onChange(moveItem(items, state.index, state.target))
      setAnnouncement(`第 ${state.index + 1} 项已移到第 ${state.target + 1} 项`)
    }
  }

  useEffect(() => {
    if (!sorting) return
    const cancel = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !drag.current) return
      event.preventDefault()
      drag.current = null
      setView(null)
    }
    window.addEventListener('keydown', cancel)
    return () => window.removeEventListener('keydown', cancel)
  }, [sorting])

  const reorder = (index: number, to: number) => {
    if (to === index || to < 0 || to >= items.length) return
    onChange(moveItem(items, index, to))
    setAnnouncement(`第 ${index + 1} 项已移到第 ${to + 1} 项`)
  }

  const onHandleKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const key = event.key
    const to = key === 'ArrowUp' ? index - 1 : key === 'ArrowDown' ? index + 1
      : key === 'Home' ? 0 : key === 'End' ? items.length - 1 : null
    if (to === null) return
    event.preventDefault()
    reorder(index, to)
  }

  const shift = (index: number) => {
    if (!view) return 0
    if (index === view.index) return view.offset
    if (view.index < view.target && index > view.index && index <= view.target) return -view.stride
    if (view.index > view.target && index >= view.target && index < view.index) return view.stride
    return 0
  }

  // 拖动中序号按落点先走：被拖的显示落点序号，让位的行顺次加减一，清单始终读起来是 1、2、3。
  const slot = (index: number) => {
    if (!view) return index + 1
    if (index === view.index) return view.target + 1
    if (view.index < view.target && index > view.index && index <= view.target) return index
    if (view.index > view.target && index >= view.target && index < view.index) return index + 2
    return index + 1
  }

  return <>
    <div className="t-objective-list" ref={list} data-sorting={view ? '' : undefined}
      data-empty={items.length === 0 ? '' : undefined}>
      {items.map((item, index) => <ChecklistRow key={item.itemId} index={slot(index)} dragging={view?.index === index}
        style={view ? { transform: `translateY(${shift(index)}px)` } : undefined}
        handle={<button type="button" className="t-objective-handle" disabled={!sortable}
          aria-label={`拖动调整清单项 ${slot(index)} 的顺序`} aria-keyshortcuts="ArrowUp ArrowDown Home End"
          onPointerDown={event => start(event, index)} onPointerMove={move}
          onPointerUp={() => end(true)} onPointerCancel={() => end(false)} onLostPointerCapture={() => end(true)}
          onKeyDown={event => onHandleKey(event, index)}>
          <Icon name="drag-handle" size={14} />
        </button>} actions={<button type="button" className="t-icon-btn t-icon-btn-danger" aria-label={`删除清单项 ${slot(index)}`}
          disabled={disabled} onClick={() => onChange(items.filter(row => row.itemId !== item.itemId))}>
          <Icon name="trash-bin-trash" size={14} />
        </button>}>
        <input id={`t-checklist-${item.itemId}`} aria-label={`清单项 ${slot(index)}`} maxLength={500} value={item.text}
          placeholder="例如：编译通过并核对波形"
          onChange={event => onChange(items.map(row => row.itemId === item.itemId ? { ...row, text: event.target.value } : row))} />
      </ChecklistRow>)}
      <button type="button" className="t-objective-add" disabled={disabled || items.length >= MAX_ITEMS}
        onClick={() => {
          const itemId = crypto.randomUUID()
          onChange([...items, { itemId, text: '' }])
          setTimeout(() => document.getElementById(`t-checklist-${itemId}`)?.focus(), 0)
        }}>
        <span className="t-objective-add-tile" aria-hidden="true"><Icon name="add" size={14} /></span>
        <span className="t-objective-add-label">添加清单项</span>
      </button>
    </div>
    <span className="t-sr-only" role="status">{announcement}</span>
  </>
}
