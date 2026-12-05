import { useRef, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Icon } from '@xunjie/ui/icons'
import { useSidePanelResize } from './useSidePanelResize'

export type SidePanelMode = 'pinned' | 'peek' | 'closed'

/** 左右侧面板共用的停靠状态；只记最终态，临时滑出不算。 */
export function storedSidePanelMode(storageKey: string): 'pinned' | 'closed' | null {
  try {
    const value = localStorage.getItem(storageKey)
    return value === 'pinned' || value === 'closed' ? value : null
  } catch { return null }
}

export function rememberSidePanelMode(storageKey: string, mode: 'pinned' | 'closed') {
  try { localStorage.setItem(storageKey, mode) } catch { /* 隐私模式可能拒绝写入；本次会话仍按当前状态。 */ }
}

/**
 * 工作区侧面板：左侧任务要求与右侧 Agent 对话共用同一套停靠、滑出与固定交互。
 * 面板内容是各自的，外壳、边缘触发条、固定按钮和键盘收起只在这里维护。
 * 右侧对话可拖动左缘调宽；不显示短竖条手柄，只留透明命中带。
 */
export function ProductSidePanel({ side, mode, open, pinned, id, label, className, composerHost, children, pinTip, resizable,
  onPin, onPeek, onPeekClose, onPeekCancel, onPeekDismiss, onEscape, onPointerEnter, onPointerLeave }: {
  side: 'left' | 'right'
  mode: SidePanelMode
  open: boolean
  pinned: boolean
  id: string
  label: string
  className?: string
  composerHost?: boolean
  children: ReactNode
  pinTip?: string
  resizable?: boolean
  onPin(): void
  onPeek(): void
  onPeekClose(): void
  onPeekCancel(): void
  onPeekDismiss(): void
  onEscape?(): void
  onPointerEnter?(event: ReactPointerEvent<HTMLDivElement>): void
  onPointerLeave?(event: ReactPointerEvent<HTMLDivElement>): void
}) {
  const shell = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const resize = useSidePanelResize(shell, panel, side === 'right' && !!resizable && mode === 'pinned')
  return <>
    {mode !== 'pinned' && <div className="product-task-details-trigger" data-side={side} aria-hidden="true"
      onPointerEnter={event => { if (event.pointerType === 'mouse') onPeek() }}
      onPointerLeave={onPeekClose} />}
    <div ref={shell} className="product-task-details-shell" data-side={side} data-mode={mode}
      data-details-resizing={resize.resizing || undefined}
      style={resize.width === null ? undefined : { '--details-w': `${resize.width}px` } as CSSProperties}
      onPointerEnter={event => { onPeekCancel(); onPointerEnter?.(event) }}
      onPointerLeave={event => { onPointerLeave?.(event); onPeekClose() }}
      onFocusCapture={onPeekCancel}
      onBlurCapture={() => { if (mode === 'peek') onPeekClose() }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || mode !== 'peek' || event.defaultPrevented) return
        event.stopPropagation()
        onPeekDismiss()
        onEscape?.()
      }}>
      <aside ref={panel} id={id} className={'product-task-details' + (className ? ' ' + className : '')} aria-label={label}
        aria-hidden={open ? undefined : true} inert={open ? undefined : true}
        {...(composerHost ? { 'data-composer-host': '' } : {})}>
        <button type="button" className="product-task-details-pin" aria-label={pinned ? '取消固定面板' : '固定面板'}
          aria-pressed={pinned} data-tip={pinTip ?? (pinned ? '取消固定' : '固定面板')} onClick={onPin}>
          <Icon name="pin" size={16} variant="linear" />
        </button>
        {resize.handle}
        {children}
      </aside>
    </div>
  </>
}
