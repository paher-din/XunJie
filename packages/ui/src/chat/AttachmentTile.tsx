import { useRef, useState } from 'react'
import { fileIconName, Icon, type IconName } from '../icons'

export type PromptAttachmentKind =
  | 'image'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'code'
  | 'video'

export interface PromptAttachment {
  id: string
  name: string
  /** 字节数。 */
  size: number
  /** 瓦片形态：图片显示缩略图，其余显示对应插件图标 + 文件名。 */
  kind: PromptAttachmentKind
  /** 图片缩略图的 object URL，仅 kind === 'image'。 */
  src?: string
  /** 0–100 表示上传中；undefined 表示没有可用的字节进度。 */
  progress?: number
  /** 已排队、还没有百分比：居中圆环以短弧旋转。 */
  pending?: boolean
  /** 上传失败：居中圆环转为危险色。 */
  failed?: boolean
  file?:File
}

/** 瓦片移除瞬间的视口矩形：退场期瓦片固定在这块位置上播完动效。 */
export type TileRect = { left: number; top: number; width: number; height: number }

const KIND_ICONS: Record<PromptAttachmentKind, IconName> = {
  document: 'file-text', spreadsheet: 'file-sheet', presentation: 'file-slides',
  code: 'file-code', video: 'file-video', image: 'file-image',
}

/** 文件引用标签与附件瓦片共用同一套类型图标。 */
export const ATTACHMENT_KIND_ICONS = KIND_ICONS

/** 单个附件瓦片（56px）：图片缩略图或插件图标 + 文件名，上传时整块置灰并在正中画进度环。 */
export interface AttachmentTileProps {
  attachment: PromptAttachment
  /** 已移除、退场中：瓦片固定在移除瞬间的视口矩形上播完动效（leaving 期间 CSS 给它 position: fixed） */
  leavingRect?: TileRect
  onRemove?: (rect: TileRect) => void
  /** 点击瓦片本体时回到来源；移除键单独位于上层，不会触发这里。 */
  onActivate?: () => void
  activateLabel?: string
}

export function AttachmentTile({
  attachment,
  leavingRect,
  onRemove,
  onActivate,
  activateLabel,
}: AttachmentTileProps) {
  const tileRef = useRef<HTMLDivElement>(null)
  const [imageFailed, setImageFailed] = useState(false)
  const progress = attachment.progress === undefined ? undefined : Math.max(0, Math.min(100, attachment.progress))
  const failed = !!attachment.failed
  const pending = !!attachment.pending && !failed && progress === undefined
  const uploading = !failed && (progress !== undefined || pending)
  const src = attachment.kind === 'image' && !imageFailed ? attachment.src : undefined
  const namedIcon = fileIconName(attachment.name)
  const icon = namedIcon === 'file-unknown' ? KIND_ICONS[attachment.kind] : namedIcon
  // pathLength=100：dash 数值即百分比。未知进度用短弧旋转；失败时整圈转为危险色。
  const dash = failed ? 100 : pending ? 24 : progress ?? 0
  const label = failed ? '!' : uploading && progress !== undefined ? `${Math.round(progress)}%` : ''
  const className = [
    'prompt-tile',
    uploading ? 'uploading' : '',
    pending ? 'pending' : '',
    failed ? 'failed' : '',
    src ? 'image' : '',
    leavingRect ? 'leaving' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      ref={tileRef}
      className={className}
      title={attachment.name}
      data-attachment-id={attachment.id}
      data-attachment-kind={attachment.kind}
      style={
        leavingRect
          ? {
              left: leavingRect.left,
              top: leavingRect.top,
              width: leavingRect.width,
              height: leavingRect.height,
            }
          : undefined
      }
    >
      {src ? (
        <img className="pt-img" src={src} alt={attachment.name} onError={() => setImageFailed(true)} />
      ) : (
        <div className="pt-body">
          <Icon className="pt-icon" name={icon} size={24} />
          <span className="pt-name">{attachment.name}</span>
        </div>
      )}
      {onActivate && <button type="button" className="pt-activate" aria-label={activateLabel ?? `打开 ${attachment.name}`}
        onClick={onActivate} />}
      {(uploading || failed) && (
        <span className="pt-progress" role="progressbar" aria-label={failed ? `${attachment.name} 上传失败` : `${attachment.name} 上传进度`}
          aria-valuemin={0} aria-valuemax={100} {...(uploading && progress !== undefined ? { 'aria-valuenow': Math.round(progress) } : {})}>
          <svg className="pt-progress-svg" data-motion="essential" viewBox="0 0 32 32" aria-hidden="true">
            <circle className="pt-progress-track" cx="16" cy="16" r="13" />
            <circle className="pt-progress-arc" cx="16" cy="16" r="13" transform="rotate(-90 16 16)"
              pathLength={100} strokeDasharray={`${dash} 100`} />
          </svg>
          <span className="pt-pct" aria-hidden="true">{label}</span>
        </span>
      )}
      {onRemove && <button
        type="button"
        className="pt-dismiss"
        aria-label={'移除附件 ' + attachment.name}
        onClick={() => {
          const el = tileRef.current
          if (!el) return
          const r = el.getBoundingClientRect()
          // 尺寸用 offsetWidth/Height：避开入场 scale(0.8) 期间量到被缩小的宽高
          onRemove({ left: r.left, top: r.top, width: el.offsetWidth, height: el.offsetHeight })
        }}
      >
        <Icon name="close" size={12} />
      </button>}
    </div>
  )
}
