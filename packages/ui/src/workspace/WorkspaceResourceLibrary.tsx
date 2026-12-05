import type { ReactNode } from 'react'
import { fileIconName, Icon, type IconName } from '../icons'
import './workspace-resource-library.css'

/** 资料页的区块：标题与操作在同一行，内容落在下方同一张行卡里。 */
export function WorkspaceResourceLibrary({ title, actions, busy, surface = 'default', children }: {
  title: string; actions?: ReactNode; busy?: boolean
  surface?: 'default' | 'personal'; children: ReactNode
}) {
  return <section className="workspace-resource-library" data-surface={surface} aria-label={title} aria-busy={busy}>
    <header className="workspace-resource-library-heading">
      <div className="workspace-resource-library-intro">
        <h2>{title}</h2>
      </div>
      {actions && <div className="workspace-resource-library-actions">{actions}</div>}
    </header>
    <div className="workspace-resource-library-body">{children}</div>
  </section>
}

export function WorkspaceResourceList({ label, children }: { label?: string; children: ReactNode }) {
  return <ul className="workspace-resource-list" aria-label={label}>{children}</ul>
}

export { WorkspaceResourceMenu } from './WorkspaceResourceMenu'

/** 列表里的一行文件：图标、名称、事实说明与最后打开时间分开排，尺寸数值单列对齐。 */
export function WorkspaceResourceRow({ name, detail, size, actions, current, disabled, onOpen }: {
  name: string; detail?: ReactNode; size?: ReactNode; actions?: ReactNode
  current?: boolean; disabled?: boolean; onOpen?: () => void
}) {
  const file = <>
    <span className="workspace-resource-row-icon" aria-hidden="true">
      <Icon name={(fileIconName(name) === 'file-unknown' ? 'file-text' : fileIconName(name)) as IconName} size={20} />
    </span>
    <span className="workspace-resource-row-text">
      <span className="workspace-resource-row-name">{name}</span>
      {detail != null && <span className="workspace-resource-row-detail">{detail}</span>}
    </span>
  </>
  return <li className="workspace-resource-row" data-current={current || undefined} data-open={onOpen ? 'true' : undefined}>
    {onOpen
      ? <button type="button" className="workspace-resource-row-main" title={name}
        aria-label={name} aria-description={typeof detail === 'string' ? detail : undefined}
        aria-current={current || undefined} disabled={disabled} onClick={onOpen}>{file}</button>
      : <div className="workspace-resource-row-main" title={name}>{file}</div>}
    {size != null && <span className="workspace-resource-row-size">{size}</span>}
    {actions && <div className="workspace-resource-row-actions">{actions}</div>}
    {onOpen && <span className="workspace-resource-row-go" aria-hidden="true"><Icon name="alt-arrow-right" size={14} /></span>}
  </li>
}

/** 添加入口：卡片第一行，虚线加号方块与下方行共用左缘（与教师端学习材料同一形制）。 */
export function WorkspaceResourceAdd({ label, onClick, disabled, expanded }: {
  label: string; onClick(): void; disabled?: boolean; expanded?: boolean
}) {
  return <li className="workspace-resource-add">
    <button type="button" className="workspace-resource-add-button" aria-label={label}
      aria-expanded={expanded} disabled={disabled} onClick={onClick}>
      <span className="workspace-resource-add-tile" aria-hidden="true"><Icon name="add" size={14} /></span>
      <span className="workspace-resource-add-label">{label}</span>
    </button>
  </li>
}

/** 空资料的添加入口：同一枚加号放大成整块入口，不再另写说明。 */
export function WorkspaceResourceAddEmpty({ label, onClick, disabled }: {
  label: string; onClick(): void; disabled?: boolean
}) {
  return <button type="button" className="workspace-resource-add-empty" aria-label={label}
    disabled={disabled} onClick={onClick}>
    <span className="workspace-resource-add-empty-tile" aria-hidden="true"><Icon name="add" size={14} /></span>
    <span className="workspace-resource-add-empty-label">{label}</span>
  </button>
}

/** 空资料：与行同高的一行说明，避免整块空白把页面压空。 */
export function WorkspaceResourceEmpty({ icon = 'file-text', title, description }: {
  icon?: IconName; title: string; description?: ReactNode
}) {
  return <div className="workspace-resource-empty">
    <span className="workspace-resource-empty-icon" aria-hidden="true"><Icon name={icon} size={16} tone="neutral" /></span>
    <div className="workspace-resource-empty-text">
      <p className="workspace-resource-empty-title">{title}</p>
      {description != null && <p className="workspace-resource-empty-detail">{description}</p>}
    </div>
  </div>
}

/** 读取中的占位行：形状与真实行一致，替换时不跳版。 */
export function WorkspaceResourceSkeleton({ label, rows = 2 }: { label: string; rows?: number }) {
  return <div className="workspace-resource-skeleton" role="status" aria-label={label}>
    {Array.from({ length: rows }, (_, index) => <div key={index} className="workspace-resource-skeleton-row" aria-hidden="true">
      <span className="workspace-resource-skeleton-icon" />
      <span className="workspace-resource-skeleton-text">
        <span style={{ width: index % 2 ? '42%' : '58%' }} />
        <span style={{ width: index % 2 ? '26%' : '34%' }} />
      </span>
    </div>)}
  </div>
}
