import { useState } from 'react'
import { fileIconName, Icon } from '../icons'
import type { ChatImage } from './types'

function fileTypeLabel(name: string) {
  const clean = name.split(/[?#]/, 1)[0].split(/[\\/]/).pop() ?? ''
  const dot = clean.lastIndexOf('.')
  return dot > 0 ? clean.slice(dot + 1).toUpperCase().slice(0, 8) : '文件'
}

function AttachmentCopy({ name }: { name: string }) {
  return <span className="chat-attachment-copy">
    <span className="chat-attachment-name" title={name}>{name}</span>
    <span className="chat-attachment-type">{fileTypeLabel(name)}</span>
  </span>
}

function FileAttachment({ name }: { name: string }) {
  return <div className="chat-attachment-card" data-file-type={fileIconName(name)} title={name}>
    <span className="chat-attachment-media" aria-hidden="true"><Icon name={fileIconName(name)} size={30} /></span>
    <AttachmentCopy name={name} />
  </div>
}

/** 图片只给方形预览：不显示文件名和类型，名字留在 title / aria-label 里。 */
function ImageAttachment({ image }: { image: ChatImage }) {
  const [failed, setFailed] = useState(false)
  const title = failed ? `${image.name}（加载失败）` : `下载图片：${image.name}`
  return <a className={'chat-image-card' + (failed ? ' failed' : '')} href={image.dataUrl} download={image.name}
    title={title} aria-label={title}>
    {failed
      ? <Icon name="file-image" size={22} aria-hidden="true" />
      : <img src={image.dataUrl} alt={image.name} width={120} height={120} loading="lazy" decoding="async"
        onError={() => setFailed(true)} />}
  </a>
}

function ImagePlaceholder({ name }: { name: string }) {
  const title = `${name}（暂不可预览）`
  return <div className="chat-image-card unavailable" role="img" title={title} aria-label={title}>
    <Icon name="file-image" size={22} aria-hidden="true" />
  </div>
}

export interface MessageAttachmentsProps {
  images?: ChatImage[]
  attachmentNames?: readonly string[]
  unavailableImages?: readonly string[]
}

/** Sent attachments sit above the bubble: images as fixed square previews, files as
    72px cards. Both reserve their room before the bytes or names settle. */
export function MessageAttachments({ images, attachmentNames, unavailableImages }: MessageAttachmentsProps) {
  const imageTiles = [
    ...(images ?? []).map((image, index) => <ImageAttachment key={`image-${image.name}-${index}`} image={image} />),
    ...(unavailableImages ?? []).map((name, index) => <ImagePlaceholder key={`unavailable-${name}-${index}`} name={name} />),
  ]
  if (!imageTiles.length && !attachmentNames?.length) return null
  return <div className="chat-user-attachments" role="group" aria-label="本条消息的附件">
    {imageTiles.length > 0 && <div className="chat-user-image-grid">{imageTiles}</div>}
    {!!attachmentNames?.length && <div className="chat-user-file-list">
      {attachmentNames.map((name, index) => <FileAttachment key={`${name}-${index}`} name={name} />)}
    </div>}
  </div>
}
