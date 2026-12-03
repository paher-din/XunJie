import { useEffect, useRef, useState } from 'react'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
import type { PreviewFile } from './file-kind'

export function DocxFilePreview({ file }: { file: PreviewFile }) {
  const body = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const showPending = useDelayedFlag(status === 'loading')
  useEffect(() => {
    let live = true
    const target = body.current
    if (!target) return
    target.replaceChildren()
    setStatus('loading')
    const rendered = target.ownerDocument.createElement('div')
    void import('docx-preview').then(({ renderAsync }) => renderAsync(file.blob, rendered, rendered, {
      breakPages: true,
      className: 'file-docx-document',
      experimental: true,
      ignoreFonts: false,
      ignoreHeight: false,
      ignoreLastRenderedPageBreak: false,
      ignoreWidth: false,
      inWrapper: true,
      renderAltChunks: false,
      renderChanges: false,
      renderComments: true,
      renderEndnotes: true,
      renderFooters: true,
      renderFootnotes: true,
      renderHeaders: true,
      useBase64URL: true,
    })).then(() => {
      if (!live) return
      for (const link of rendered.querySelectorAll('a[href]')) {
        const href = link.getAttribute('href')?.trim() ?? ''
        if (href.startsWith('#')) continue
        if (!/^https?:\/\//i.test(href)) link.removeAttribute('href')
        else {
          link.setAttribute('target', '_blank')
          link.setAttribute('rel', 'noopener noreferrer')
        }
      }
      target.replaceChildren(...rendered.childNodes)
      setStatus('ready')
    }).catch(() => {
      if (!live) return
      target.replaceChildren()
      setStatus('error')
    })
    return () => {
      live = false
      target.replaceChildren()
    }
  }, [file])
  return <div className="file-docx-preview">
    {status === 'loading' && <div className="file-preview-loading" aria-busy="true">
      {showPending && <div className="file-preview-skeleton file-preview-skeleton--page" role="status" aria-label="正在准备 Word 预览" />}
    </div>}
    {status === 'error' && <div className="file-preview-error" role="alert">
      <p>暂时无法预览这份 Word 文档。</p>
    </div>}
    <div ref={body} hidden={status !== 'ready'} />
  </div>
}
