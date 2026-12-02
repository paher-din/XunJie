// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openPreviewExternally, queryExternalApplications } from './native-open-client'
import type { PreviewFile } from './file-kind'

const file = (name = '报告.docx'): PreviewFile => ({
  name, mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  blob: new Blob(['original'], { type: 'application/octet-stream' }),
})
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('URL', class extends URL {
  static createObjectURL = vi.fn(() => 'blob:test')
  static revokeObjectURL = vi.fn()
  })
})
afterEach(async () => {
  await vi.runAllTimersAsync()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const bridge = (available: boolean) => {
  const applications = vi.fn(async () => [{ id: '/Applications/Sample.app', name: 'Sample', default: true }])
  const open = vi.fn(async () => {})
  ;(window as typeof window & Record<string, unknown>).xunjieDesktop = available
    ? { available: true, applications, open } : undefined
  return { applications, open }
}

it('reports desktop availability and registered applications', async () => {
  const desktop = bridge(true)
  const result = await queryExternalApplications(file())
  expect(result).toEqual([
    { id: '/Applications/Sample.app', name: 'Sample', default: true },
  ])
  expect(desktop.applications).toHaveBeenCalledWith({
    name: '报告.docx',
    mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  })
})

it('falls back to downloading the original without the desktop bridge', async () => {
  const desktop = bridge(false)
  const anchorUrl = { click: vi.fn(), href: '', download: '' } as unknown as HTMLAnchorElement
  const createAnchor = vi.spyOn(document, 'createElement').mockReturnValue(anchorUrl)
  await openPreviewExternally(file())
  expect(anchorUrl.href).toBe('blob:test')
  expect(anchorUrl.download).toBe('报告.docx')
  expect(anchorUrl.click).toHaveBeenCalledOnce()
  expect(URL.createObjectURL).toHaveBeenCalledOnce()
  expect(desktop.open).not.toHaveBeenCalled()
  createAnchor.mockRestore()
})

it('passes original bytes and a selected application to the desktop bridge', async () => {
  const desktop = bridge(true)
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])
  const blob = { arrayBuffer: async () => bytes.buffer } as unknown as Blob
  await openPreviewExternally({ ...file('讲义.pptx'), blob }, { id: '/Applications/Slides.app', name: 'Slides', default: false })
  expect(desktop.open).toHaveBeenCalledWith({
    name: '讲义.pptx', mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    content: bytes.buffer,
  }, '/Applications/Slides.app')
})
