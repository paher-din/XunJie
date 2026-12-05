import type { PDFDocumentProxy } from 'pdfjs-dist'
import { pdfRegionSchema, PDF_LIMITS, type PdfRegion } from '@xunjie/contracts/pdf-materials'
import { openPdfText } from './pdfTextEngine'

const targetLongEdge = 1600
const maxPixels = 8 * 1024 * 1024
const maxBytes = 262_144
const minScale = 0.2

function base64(bytes: Uint8Array) {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 32768)
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)))
  return btoa(chunks.join(''))
}

function canvasSize(viewport: { width: number; height: number }, region: PdfRegion) {
  const scale = Math.min(1, Math.sqrt(maxPixels / Math.max(1, viewport.width * region.width * viewport.height * region.height)))
  return {
    width: Math.max(1, Math.round(viewport.width * region.width * scale)),
    height: Math.max(1, Math.round(viewport.height * region.height * scale)),
    scale,
  }
}

function shrink(canvas: HTMLCanvasElement, ratio: number) {
  const target = window.document.createElement('canvas')
  target.width = Math.max(1, Math.round(canvas.width * ratio))
  target.height = Math.max(1, Math.round(canvas.height * ratio))
  const context = target.getContext('2d', { alpha: false })
  if (!context) throw new Error('当前浏览器无法处理 PDF 图片。')
  context.fillStyle = 'white'
  context.fillRect(0, 0, target.width, target.height)
  context.drawImage(canvas, 0, 0, target.width, target.height)
  return target
}

function png(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob)
    : reject(new Error('PDF 选区无法导出为图片。')), 'image/png'))
}

/** Render one page region with the same viewport and rotation PDF.js uses for reading. */
export async function renderPdfCropFromDocument(pdf: PDFDocumentProxy, pageNumber: number,
  value?: PdfRegion, name = `PDF 第 ${pageNumber} 页`): Promise<{ name: string; dataBase64: string }> {
  const region = value ? pdfRegionSchema.parse(value) : { x: 0, y: 0, width: 1, height: 1 }
  const page = await pdf.getPage(pageNumber)
  const base = page.getViewport({ scale: 96 / 72 })
  const longest = Math.max(base.width * region.width, base.height * region.height)
  const targetScale = Math.max(minScale, Math.min(3, targetLongEdge / Math.max(1, longest)))
  const viewport = page.getViewport({ scale: (96 / 72) * targetScale })
  const size = canvasSize(viewport, region)
  const canvas = window.document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const left = viewport.width * region.x
  const top = viewport.height * region.y
  try {
    await page.render({ canvas, viewport, background: 'rgb(255,255,255)',
      transform: [size.scale, 0, 0, size.scale, -left * size.scale, -top * size.scale] }).promise
    let output = canvas
    for (let ratio = 1; ratio >= 0.25; ratio *= 0.8) {
      const candidate = ratio === 1 ? output : shrink(canvas, ratio)
      const blob = await png(candidate)
      if (blob.size <= maxBytes || candidate.width <= 48 && candidate.height <= 48) {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        if (!bytes.length || bytes.length > PDF_LIMITS.imageBytes) throw new Error('PDF 选区压缩后仍超出大小限制。')
        return { name: name.slice(0, 240), dataBase64: base64(bytes) }
      }
      if (candidate !== output) { candidate.width = 0; candidate.height = 0 }
    }
    throw new Error('PDF 选区过大，无法压缩到可发送的大小。')
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

/** Open a detached PDF copy, render, and release the worker immediately. */
export async function renderPdfCrop(data: Uint8Array, page: number, region?: PdfRegion,
  name?: string): Promise<{ name: string; dataBase64: string }> {
  const task = openPdfText(data)
  try {
    return await renderPdfCropFromDocument(await task.promise, page, region, name)
  } finally {
    await task.destroy().catch(() => {})
  }
}
