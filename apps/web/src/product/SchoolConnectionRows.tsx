import type { MouseEvent } from 'react'
import { prepareConfirmationDialog } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'

export function SchoolConnectionRow({ name, busy, onLogout }: {
  name: string; busy: boolean
  onLogout?: (event: MouseEvent<HTMLButtonElement>) => void
}) {
  return <div className="product-school-row">
    <div className="product-school-name"><span className="product-school-icon"><Icon name="link" size={18} /></span>
      <div><strong>{name}</strong><span className="product-school-status">已登录</span></div></div>
    <div className="product-school-row-actions" onFocus={prepareConfirmationDialog} onPointerEnter={prepareConfirmationDialog}>
      {onLogout && <button type="button" className="product-school-disconnect" aria-label={`退出${name}的登录`} disabled={busy}
        onClick={onLogout}>退出登录</button>}
    </div>
  </div>
}

export function SchoolSessionRow({ busy, onLogout }: { busy: boolean; onLogout: () => void }) {
  return <div className="product-school-session"><span className="product-school-status">已登录此学校</span>
    <button type="button" className="outline" disabled={busy} onClick={onLogout}>{busy ? '正在退出…' : '退出登录'}</button>
  </div>
}
