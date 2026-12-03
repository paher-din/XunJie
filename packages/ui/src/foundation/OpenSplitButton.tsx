import { Menu } from '@base-ui/react/menu'
import type { RefObject } from 'react'
import { Icon } from '../icons'
import './open-split-button.css'

export type OpenApplication = { id: string; name: string; default: boolean }

export function OpenSplitButton({ label, busy, title, onOpen, choices, listFailed, container, onChoicesRequested, onMenuOpenChange, onChoose }: {
  label: string
  busy?: boolean
  title?: string
  onOpen: () => void
  choices?: OpenApplication[] | null
  listFailed?: boolean
  container?: RefObject<HTMLDivElement | null>
  onChoicesRequested?: () => void
  onMenuOpenChange?: (open: boolean) => void
  onChoose?: (application: OpenApplication) => void
}) {
  return <Menu.Root modal={false} onOpenChange={open => { onMenuOpenChange?.(open); if (open) onChoicesRequested?.() }}>
    <div className="file-open-split">
      <button type="button" className="file-open-main" disabled={busy} aria-busy={busy || undefined}
        onClick={onOpen} title={title}>{label}</button>
      {choices !== undefined && <Menu.Trigger className="file-open-more" disabled={busy} aria-label="更多打开方式">
        <Icon name="alt-arrow-down" size={12} variant="linear" />
      </Menu.Trigger>}
    </div>
    {choices !== undefined && <Menu.Portal container={container}><Menu.Positioner className="file-open-menu-positioner" align="end" sideOffset={6}>
      <Menu.Popup className="file-open-menu" aria-label="电脑上的打开方式">
        {(choices ?? []).map(application => <Menu.Item key={application.id} className="file-open-menu-item"
          onClick={() => onChoose?.(application)}><span className="file-open-menu-name">{application.name}</span>
          {application.default && <span className="file-open-default">默认</span>}</Menu.Item>)}
        {!choices?.length && <Menu.Item className="file-open-menu-item" disabled>
          {listFailed ? '无法读取电脑应用' : choices ? '没有可用的打开方式' : '正在读取打开方式…'}
        </Menu.Item>}
      </Menu.Popup>
    </Menu.Positioner></Menu.Portal>}
  </Menu.Root>
}
