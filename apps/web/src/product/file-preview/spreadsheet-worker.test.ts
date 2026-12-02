import * as XLSX from 'xlsx'
import { expect, it, vi } from 'vitest'

it('returns formulas with and without a saved value', async () => {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, {
    '!ref': 'A1:B1', A1: { t: 'n', v: 2, f: '1+1' }, B1: { t: 'n', v: 4, f: '2+2' },
  }, '汇总')
  const archive = XLSX.CFB.read(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' })
  const sheet = XLSX.CFB.find(archive, '/xl/worksheets/sheet1.xml')
  sheet.content = Buffer.from(Buffer.from(sheet.content).toString('utf8')
    .replace('<c r="A1"><f>1+1</f><v>2</v></c>', '<c r="A1" t="n"><f>1+1</f><v></v></c>'))
  sheet.size = sheet.content.length
  const bytes = Uint8Array.from(XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip' }))
  const worker = new EventTarget()
  const postMessage = vi.fn()
  vi.stubGlobal('self', Object.assign(worker, { postMessage }))
  try {
    await import('./spreadsheet-worker')
    worker.dispatchEvent(new MessageEvent('message', { data: { type: 'open', requestId: 1, buffer: bytes.buffer } }))
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      rows: [[expect.objectContaining({ formula: '1+1', value: '' }), expect.objectContaining({ formula: '2+2', value: '4' })]],
    }))
  } finally {
    vi.unstubAllGlobals()
  }
})
