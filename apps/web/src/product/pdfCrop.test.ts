// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest'
import { Blob as NodeBlob } from 'node:buffer'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { renderPdfCropFromDocument } from './pdfCrop'

const viewport = (scale: number) => ({ width: 600 * scale, height: 800 * scale })
let rendered: { width: number; height: number } | undefined

beforeAll(() => {
  globalThis.Blob = NodeBlob as typeof Blob
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { value: () => ({
    fillStyle: '', fillRect() {}, drawImage() {},
  }) })
  Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', { value: function (callback: BlobCallback) {
    const bytes = Math.ceil(this.width * this.height / 2)
    callback(new Blob([new Uint8Array(bytes)]))
  } })
})

const pdf = (): PDFDocumentProxy => ({
  getPage: async () => ({
    getViewport: ({ scale }: { scale: number }) => viewport(scale),
    render: async ({ canvas }: { canvas: HTMLCanvasElement }) => {
      rendered = { width: canvas.width, height: canvas.height }
      return { promise: Promise.resolve() }
    },
  }),
}) as unknown as PDFDocumentProxy

describe('renderPdfCropFromDocument', () => {
  it('compresses a full page under the message image limit and keeps the page label', async () => {
    const result = await renderPdfCropFromDocument(pdf(), 1, undefined, '讲义.pdf · 第 1 页')
    const bytes = Uint8Array.from(atob(result.dataBase64), char => char.charCodeAt(0))
    expect(bytes.length).toBeGreaterThan(0)
    expect(bytes.length).toBeLessThanOrEqual(262_144)
    expect(result.name).toBe('讲义.pdf · 第 1 页')
    expect(rendered).toMatchObject({ width: 1200, height: 1600 })
  })

  it('trims labels and rejects an out-of-bounds region before rendering', async () => {
    await expect(renderPdfCropFromDocument(pdf(), 1, { x: 0, y: 0, width: 1.2, height: 1 }))
      .rejects.toThrow()
    const result = await renderPdfCropFromDocument(pdf(), 1, undefined, '长'.repeat(300))
    expect(result.name).toHaveLength(240)
  })
})
