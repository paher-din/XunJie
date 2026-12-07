import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
import { type PreviewFile, type RelativePreviewAsset } from './file-kind'
import { buildPreviewHtml, previewAssetPath } from './html-document'

type Mode = 'preview' | 'source'
const noAssets: RelativePreviewAsset[] = []

export function HtmlFilePreview({ file, relativeAssets = noAssets, allowNarrowPreview = false }: {
  file: PreviewFile; relativeAssets?: RelativePreviewAsset[]; allowNarrowPreview?: boolean
}) {
  const [mode, setMode] = useState<Mode>('preview')
  const [narrow, setNarrow] = useState(false)
  const [source, setSource] = useState('')
  const [html, setHtml] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const sentFrame = useRef<HTMLIFrameElement>(null)
  const showPending = useDelayedFlag(status === 'loading')
  const assetMap = useMemo(() => {
    const assets = new Map<string, RelativePreviewAsset>()
    const ambiguous = new Set<string>()
    for (const asset of relativeAssets) {
      const path = previewAssetPath(asset.path ?? asset.name)
      if (!path || ambiguous.has(path)) continue
      if (assets.has(path)) { assets.delete(path); ambiguous.add(path) }
      else assets.set(path, asset)
    }
    return assets
  }, [relativeAssets])

  useEffect(() => {
    let live = true
    setStatus('loading')
    void file.blob.text().then(text => Promise.all([text, buildPreviewHtml(text, assetMap, file.path ?? file.name)])).then(([text, rendered]) => {
      if (!live) return
      setSource(text)
      setHtml(rendered)
      setStatus('ready')
    }).catch(() => {
      if (!live) return
      setError('网页文件暂时无法显示。')
      setStatus('error')
    })
    return () => { live = false }
  }, [file.blob, file.path, file.name, assetMap])

  if (status === 'loading') return <div className="file-preview-loading" aria-busy="true">
    {showPending && <div className="file-preview-skeleton file-preview-skeleton--page" role="status" aria-label="正在准备网页预览" />}
  </div>
  if (status === 'error') return <div className="file-preview-error" role="alert"><p>{error}</p></div>
  return <div className="file-html-preview" data-narrow-preview={allowNarrowPreview && narrow || undefined}>
    <div className="file-preview-toolbar">
      <div className="file-preview-switch" role="group" aria-label="网页显示方式">
        <Button type="button" variant={mode === 'preview' ? 'primary' : 'outline'} onClick={() => setMode('preview')}>预览</Button>
        <Button type="button" variant={mode === 'source' ? 'primary' : 'outline'} onClick={() => setMode('source')}>源码</Button>
      </div>
      {allowNarrowPreview && mode === 'preview' && <Button type="button" variant={narrow ? 'primary' : 'outline'}
        aria-pressed={narrow} onClick={() => setNarrow(value => !value)}>窄屏试玩</Button>}
    </div>
    {mode === 'preview'
      ? <iframe className="file-html-frame" title={file.name} sandbox="allow-scripts" referrerPolicy="no-referrer"
        src="/file-preview-frame.html" onLoad={event => {
          const frame = event.currentTarget
          if (sentFrame.current === frame) return
          sentFrame.current = frame
          frame.contentWindow?.postMessage({ kind: 'xunjie-file-preview', html }, '*')
        }} />
      : <pre className="file-html-source" tabIndex={0}>{source}</pre>}
  </div>
}
