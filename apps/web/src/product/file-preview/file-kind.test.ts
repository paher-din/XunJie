import { expect, it } from 'vitest'
import { fileNameForDownload, previewKind } from './file-kind'

it('selects the shared reader from the original format without converting it', () => {
  expect(previewKind('讲义.pdf', 'application/octet-stream')).toBe('pdf')
  expect(previewKind('报告.docx', 'application/octet-stream')).toBe('docx')
  expect(previewKind('旧讲义.doc', 'application/msword')).toBe('legacy-word')
  expect(previewKind('展示.pptx', 'application/octet-stream')).toBe('presentation')
  expect(previewKind('成绩.xls', 'application/vnd.ms-excel')).toBe('spreadsheet')
  expect(previewKind('说明.md', 'application/octet-stream')).toBe('markdown')
  expect(previewKind('实验网页.html', 'application/octet-stream')).toBe('html')
  expect(previewKind('数据.json', 'application/json')).toBe('text')
  expect(previewKind('alu.sv', 'application/octet-stream')).toBe('text')
  expect(previewKind('封面.png', 'application/octet-stream')).toBe('image')
  expect(previewKind('压缩包.zip', 'application/zip')).toBe('unsupported')
})

it('keeps a usable download name for files uploaded without an extension', () => {
  expect(fileNameForDownload('课程讲义', 'application/pdf')).toBe('课程讲义.pdf')
  expect(fileNameForDownload('课程讲义', 'text/markdown')).toBe('课程讲义.md')
  expect(fileNameForDownload('已经命名.docx', 'application/octet-stream')).toBe('已经命名.docx')
})
