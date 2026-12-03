import { lazy, Suspense, useEffect, useState, type ComponentType, type RefObject } from 'react'
import { OpenSplitButton } from '@xunjie/ui/foundation'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
import { queryExternalApplications, openPreviewExternally, supportsExternalOpen, type ExternalApplication } from './native-open-client'
import type { PreviewFile } from './file-kind'

const DocxFilePreview = lazy(() => import('./DocxFilePreview').then(module => ({ default: module.DocxFilePreview })))
const PresentationFilePreview = lazy(() => import('./PresentationFilePreview').then(module => ({ default: module.PresentationFilePreview })))
const SpreadsheetFilePreview = lazy(() => import('./SpreadsheetFilePreview').then(module => ({ default: module.SpreadsheetFilePreview })))

export type OfficeKind = 'docx' | 'presentation' | 'spreadsheet' | 'legacy-word'
type DirectComponent = ComponentType<{ file: PreviewFile }>

const direct: Partial<Record<OfficeKind, DirectComponent>> = {
  docx: DocxFilePreview,
  presentation: PresentationFilePreview,
  spreadsheet: SpreadsheetFilePreview,
}

function Loading() {
  const visible = useDelayedFlag(true)
  return <div className="file-preview-loading" aria-busy="true">
    {visible && <div className="file-preview-skeleton file-preview-skeleton--page" role="status" aria-label="正在准备 Office 预览" />}
  </div>
}

export function OfficeFilePreview({ file, kind, onDownload, menuContainer }: {
  file: PreviewFile
  kind: OfficeKind
  onDownload?: () => void
  menuContainer?: RefObject<HTMLDivElement | null>
}) {
  const [requestedMenu, setRequestedMenu] = useState(false)
  const [applications, setApplications] = useState<ExternalApplication[] | null>(null)
  const [listFailed, setListFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const Direct = direct[kind]
  const { name, mediaType } = file
  const desktop = supportsExternalOpen()

  useEffect(() => {
    if (!requestedMenu) return
    let disposed = false
    void queryExternalApplications({ name, mediaType }).then(result => {
      if (!disposed) setApplications(result)
    }).catch(() => { if (!disposed) setListFailed(true) })
    return () => { disposed = true }
  }, [requestedMenu, name, mediaType])

  async function useExternal(application?: ExternalApplication) {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      if (!desktop && onDownload) onDownload()
      else await openPreviewExternally(file, application)
    }
    catch { setError(desktop ? '无法用电脑应用打开这份文件。请检查系统的文件打开方式。' : '无法下载这份文件。') }
    finally { setBusy(false) }
  }

  return <div className="file-office-preview">
    <div className="file-office-toolbar">
      <span>轻量预览</span>
      <OpenSplitButton label={desktop ? '打开' : '下载原件'} busy={busy}
        title={desktop ? '用系统默认应用打开' : undefined} onOpen={() => void useExternal()}
        choices={desktop ? applications : undefined} listFailed={listFailed} container={menuContainer}
        onChoicesRequested={() => setRequestedMenu(true)} onChoose={application => void useExternal(application)} />
    </div>
    {error && <p className="file-preview-note file-office-error" role="alert">{error}</p>}
    <div className="file-office-body">
      {Direct ? <Suspense fallback={<Loading />}><Direct file={file} /></Suspense>
        : <div className="file-preview-unavailable">
          <p>旧版 Word 文件可{desktop ? '用电脑上的应用打开' : '下载后阅读'}。</p>
          <span>{file.name}</span>
        </div>}
    </div>
  </div>
}
