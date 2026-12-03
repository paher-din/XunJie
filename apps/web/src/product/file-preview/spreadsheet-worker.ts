import * as XLSX from 'xlsx'

type Cell = { value: string; formula?: string; type: string }
type SheetMessage = {
  type: 'sheet-result'
  requestId: number
  error?: string
  name?: string
  names?: string[]
  rows?: Cell[][]
  truncated?: boolean
}

let workbook: XLSX.WorkBook | null = null

function sheetData(name?: string) {
  if (!workbook) throw new Error('Workbook unavailable')
  const sheetName = workbook.SheetNames.includes(name ?? '') ? name! : workbook.SheetNames[0]
  if (!sheetName) throw new Error('Workbook has no sheets')
  const sheet = workbook.Sheets[sheetName]!
  const dense = (sheet as XLSX.WorkSheet & { '!data'?: XLSX.CellObject[][] })['!data']
  const range = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : { s: { r: 0, c: 0 }, e: { r: -1, c: -1 } }
  const lastRow = Math.min(range.e.r, range.s.r + 999)
  const lastColumn = Math.min(range.e.c, range.s.c + 119)
  const rows: Cell[][] = []
  for (let row = range.s.r; row <= lastRow; row++) {
    const cells: Cell[] = []
    for (let column = range.s.c; column <= lastColumn; column++) {
      const address = XLSX.utils.encode_cell({ r: row, c: column })
      const cell = (dense?.[row]?.[column] ?? sheet[address]) as XLSX.CellObject | undefined
      cells.push({
        value: cell ? XLSX.utils.format_cell(cell) : '',
        ...(cell?.f ? { formula: cell.f } : {}),
        type: cell?.t ?? 'z',
      })
    }
    rows.push(cells)
  }
  return {
    name: sheetName,
    names: workbook.SheetNames,
    rows,
    truncated: range.e.r > lastRow || range.e.c > lastColumn,
  }
}

self.addEventListener('message', event => {
  const input = event.data as
    | { type: 'open'; requestId: number; buffer: ArrayBuffer }
    | { type: 'sheet'; requestId: number; name: string }
  try {
    if (input.type === 'open') {
      // Keep formulas from workbooks saved before a spreadsheet app calculated their values.
      workbook = XLSX.read(input.buffer, { cellDates: true, cellFormula: true, dense: true, sheetStubs: true })
    }
    const result = sheetData(input.type === 'sheet' ? input.name : undefined)
    self.postMessage({ type: 'sheet-result', requestId: input.requestId, ...result } satisfies SheetMessage)
  } catch (error) {
    self.postMessage({
      type: 'sheet-result',
      requestId: input.requestId,
      error: error instanceof Error ? error.message : 'Spreadsheet unavailable',
    } satisfies SheetMessage)
  }
})
