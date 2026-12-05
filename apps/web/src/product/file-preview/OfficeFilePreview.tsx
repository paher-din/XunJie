import { lazy, Suspense, type ComponentType } from 'react'
import { useDelayedFlag } from '../../lib/useDelayedFlag'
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

export function OfficeFilePreview({ file, kind }: {
  file: PreviewFile
  kind: OfficeKind
}) {
  const Direct = direct[kind]

  return <div className="file-office-preview">
    <div className="file-office-body">
      {Direct ? <Suspense fallback={<Loading />}><Direct file={file} /></Suspense>
        : <div className="file-preview-unavailable">
          <p>旧版 Word 文件暂不支持应用内预览。</p>
          <span>{file.name}</span>
        </div>}
    </div>
  </div>
}
