import { useEffect, useState } from 'react'
import type { PdfDocument } from '@xunjie/contracts/pdf-materials'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { openPdfText } from './pdfTextEngine'

export type PdfDocumentSource = { document: PDFDocumentProxy }
export type OpenPdfDocument = () => Promise<PdfDocumentSource>
type LoadOriginal = (document: PdfDocument, signal: AbortSignal) => Promise<Uint8Array>

/** Open one local PDF.js document per retained PDF and share it across pages and thumbnails. */
export function usePdfDocument(document: PdfDocument | null, loadOriginal: LoadOriginal) {
  const [source, setSource] = useState<{ document: PdfDocument; open: OpenPdfDocument }>()
  useEffect(() => {
    if (!document) return
    const controller = new AbortController()
    let task: ReturnType<typeof openPdfText> | undefined
    let pending: Promise<PdfDocumentSource> | undefined
    const open = () => pending ??= loadOriginal(document, controller.signal)
      .then(data => {
        controller.signal.throwIfAborted()
        task = openPdfText(data)
        return task.promise
      })
      .then(document => ({ document }))
    setSource({ document, open })
    return () => {
      controller.abort()
      if (task) void task.destroy().catch(() => {})
    }
  }, [document, loadOriginal])
  return source?.document === document ? source.open : undefined
}
