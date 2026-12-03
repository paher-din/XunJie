import { lazy, Suspense, useEffect, useState, type ComponentType, type RefObject } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
import { previewKind, type PreviewFile, type RelativePreviewAsset } from './file-kind'
import './file-preview.css'

const PdfFilePreview = lazy(() => import('./PdfFilePreview').then(module => ({ default: module.PdfFilePreview })))
const OfficeFilePreview = lazy(() => import('./OfficeFilePreview').then(module => ({ default: module.OfficeFilePreview })))
const HtmlFilePreview = lazy(() => import('./HtmlFilePreview').then(module => ({ default: module.HtmlFilePreview })))
const TextFilePreview = lazy(() => import('./TextFilePreview').then(module => ({ default: module.TextFilePreview })))

type Props = {
  file: PreviewFile
  relativeAssets?: RelativePreviewAsset[]
  onDownload?: () => void
  menuContainer?: RefObject<HTMLDivElement | null>
}

function ImageFilePreview({ file }: { file: PreviewFile }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const next = URL.createObjectURL(file.blob)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [file])
  return <div className="file-image-preview">
    {url && <img src={url} alt={file.name} />}
  </div>
}

function PreviewLoading() {
  const visible = useDelayedFlag(true)
  return <div className="file-preview-loading" aria-busy="true">
    {visible && <div className="file-preview-skeleton" role="status" aria-label="正在准备文件预览">
      {Array.from({ length: 9 }, (_, index) => <span key={index} className={index % 4 === 3 ? 'short' : undefined} />)}
    </div>}
  </div>
}

function Unavailable({ file, onDownload }: Props) {
  return <div className="file-preview-unavailable">
    <p>这种文件暂不支持应用内阅读。</p>
    {onDownload && <Button type="button" onClick={onDownload}>下载原件</Button>}
    <span>{file.name}</span>
  </div>
}

export function FilePreview({ file, relativeAssets, onDownload, menuContainer }: Props) {
  const kind = previewKind(file.name, file.mediaType)
  const withSuspense = (Component: ComponentType<Props>, props: Props = { file, relativeAssets, onDownload }) =>
    <Suspense fallback={<PreviewLoading />}><Component {...props} /></Suspense>
  const office = (officeKind: import('./OfficeFilePreview').OfficeKind) =>
    <Suspense fallback={<PreviewLoading />}><OfficeFilePreview key={JSON.stringify([file.name, file.mediaType])}
      file={file} kind={officeKind} onDownload={onDownload} menuContainer={menuContainer} /></Suspense>
  switch (kind) {
    case 'image': return <ImageFilePreview file={file} />
    case 'pdf': return withSuspense(PdfFilePreview)
    case 'docx': return office('docx')
    case 'presentation': return office('presentation')
    case 'spreadsheet': return office('spreadsheet')
    case 'html': return withSuspense(HtmlFilePreview)
    case 'markdown': return withSuspense(TextFilePreview, { file, relativeAssets, onDownload, markdown: true } as Props & { markdown: boolean })
    case 'text': return withSuspense(TextFilePreview, { file, relativeAssets, onDownload })
    case 'legacy-word': return office('legacy-word')
    case 'unsupported': return <Unavailable file={file} onDownload={onDownload} />
  }
}
