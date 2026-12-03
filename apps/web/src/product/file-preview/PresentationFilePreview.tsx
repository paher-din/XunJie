import { useEffect, useRef, useState } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
import type { PreviewFile } from './file-kind'

type Viewer = import('@web-ppt/viewer-core').Viewer
type Presentation = import('@web-ppt/core').Presentation

export function PresentationFilePreview({ file }: { file: PreviewFile }) {
  const stage = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<Viewer | null>(null)
  const presentation = useRef<Presentation | null>(null)
  const [viewer, setViewer] = useState<Viewer | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [page, setPage] = useState(1)
  const [count, setCount] = useState(0)
  const showPending = useDelayedFlag(status === 'loading')

  useEffect(() => {
    let live = true
    const target = stage.current
    if (!target) return
    target.replaceChildren()
    viewerRef.current = null
    setViewer(null)
    setStatus('loading')
    void Promise.all([import('@web-ppt/core'), import('@web-ppt/viewer-core')]).then(async ([core, viewerCore]) => {
      const parsed = await core.parse(file.blob)
      if (!live) { parsed.dispose?.(); return }
      presentation.current = parsed
      setCount(parsed.slides.length)
      const next = new viewerCore.Viewer(target, parsed, { animate: false, media: 'badge', textMode: 'auto' })
      next.onChange = index => setPage(index + 1)
      next.onLinkClick = () => true
      viewerRef.current = next
      setViewer(next)
      setPage(next.index + 1)
      setStatus('ready')
    }).catch(() => {
      if (!live) return
      target.replaceChildren()
      setStatus('error')
    })
    return () => {
      live = false
      viewerRef.current?.destroy()
      viewerRef.current = null
      presentation.current?.dispose?.()
      presentation.current = null
      target.replaceChildren()
    }
  }, [file.blob, file.mediaType, file.name])

  return <div className="file-presentation-preview">
    {status === 'loading' && <div className="file-preview-loading" aria-busy="true">
      {showPending && <div className="file-preview-skeleton file-preview-skeleton--slide" role="status" aria-label="正在准备演示文稿预览" />}
    </div>}
    {status === 'error' && <div className="file-preview-error" role="alert">
      <p>暂时无法预览这份演示文稿。</p>
    </div>}
    <div ref={stage} className="file-presentation-stage" hidden={status !== 'ready'} />
    {status === 'ready' && <div className="file-preview-toolbar file-presentation-controls">
      <Button type="button" variant="outline" disabled={!viewer || page <= 1} aria-label="上一页" onClick={() => viewer?.prev()}>
        <Icon name="alt-arrow-left" size={15} />
      </Button>
      <span>{page} / {count}</span>
      <Button type="button" variant="outline" disabled={!viewer || page >= count} aria-label="下一页" onClick={() => viewer?.next()}>
        <Icon name="alt-arrow-right" size={15} />
      </Button>
    </div>}
  </div>
}
