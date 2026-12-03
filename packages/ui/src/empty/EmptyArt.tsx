import { scene, type ArtKey } from './art'
import './empty.css'

const CACHE = new Map<ArtKey, ReturnType<typeof scene>>()

export interface EmptyArtProps {
  name: ArtKey
  /** 渲染宽度（px）。页面级默认 190，双栏/窄容器 140。 */
  width?: number
  className?: string
}

/** 空态线稿。纯装饰：读屏靠同组的标题与说明，图形本身不进无障碍树。 */
export function EmptyArt({ name, width = 190, className }: EmptyArtProps) {
  let art = CACHE.get(name)
  if (!art) { art = scene(name); CACHE.set(name, art) }
  return <span className={'xj-art' + (className ? ` ${className}` : '')} style={{ width }} aria-hidden="true">
    <svg viewBox={art.viewBox} role="presentation" focusable="false">
      <g transform={art.transform}>
        {art.shapes.map((shape, index) => <path key={index} d={shape.d} className={`xj-art-${shape.cls}`}
          fillRule={shape.fillRule} style={shape.strokeWidth ? { strokeWidth: shape.strokeWidth } : undefined} />)}
      </g>
    </svg>
  </span>
}
