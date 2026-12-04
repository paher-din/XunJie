import type { ReactNode } from 'react'
import { EmptyArt } from './EmptyArt'
import type { ArtKey } from './art'
import './empty.css'

export type EmptyStateScale = 'page' | 'card' | 'row' | 'menu'

export interface EmptyStateProps {
  /** page：整页/整栏空态；card：卡片内；row：列表行；menu：浮层菜单。 */
  scale?: EmptyStateScale
  /** 页面级线稿；不传则退回图标。 */
  art?: ArtKey
  /** 线稿宽度（px）。页面级默认 190；双栏页面用 140。 */
  artWidth?: number
  icon?: ReactNode
  /** danger 只用于行内失败；alert 是页面级失败，图形取安静的两色警示，不铺危险色。 */
  tone?: 'neutral' | 'danger' | 'alert'
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  headingLevel?: 2 | 3 | 4
  role?: 'alert' | 'status'
  className?: string
}

const TITLE_TAG = { 2: 'h2', 3: 'h3', 4: 'h4' } as const

export function EmptyState({
  scale = 'page', art, artWidth, icon, tone = 'neutral', title, description, actions, headingLevel, role, className,
}: EmptyStateProps) {
  const classes = ['xj-empty', `xj-empty--${scale}`]
  if (tone === 'danger') classes.push('is-danger')
  if (tone === 'alert') classes.push('is-alert')
  if (className) classes.push(className)
  const Title = TITLE_TAG[headingLevel ?? (scale === 'page' ? 2 : scale === 'card' ? 3 : 4)]

  if (scale === 'row') {
    return <div className={classes.join(' ')} role={role}>
      {icon && <span className="xj-empty-icon" aria-hidden="true">{icon}</span>}
      <span className="xj-empty-text">{title}{description && <small>{description}</small>}</span>
      {actions && <span className="xj-empty-row-actions">{actions}</span>}
    </div>
  }

  if (scale === 'menu') {
    return <div className={classes.join(' ')} role={role}>
      <b>{title}</b>
      {description && <span>{description}</span>}
      {actions && <div className="xj-empty-actions">{actions}</div>}
    </div>
  }

  return <div className={classes.join(' ')} role={role}>
    {art ? <EmptyArt name={art} width={artWidth ?? (scale === 'card' ? 124 : 190)} /> : icon
      ? <span className="xj-empty-tile" aria-hidden="true">{icon}</span> : null}
    <div className="xj-empty-copy">
      <Title>{title}</Title>
      {description && <p>{description}</p>}
    </div>
    {actions && <div className="xj-empty-actions">{actions}</div>}
  </div>
}
