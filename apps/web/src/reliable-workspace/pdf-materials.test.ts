import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { listPdfRequests, retainCoursePdf } from './pdf-materials'

it('concurrent first opens share one durable course PDF request and only one first receive', async () => {
  const scope = crypto.randomUUID(), material = crypto.randomUUID()
  const opened = await Promise.all([retainCoursePdf(scope, material), retainCoursePdf(scope, material)])
  expect(opened[0].record.input).toEqual(opened[1].record.input)
  expect(opened.filter(result => result.firstReceive)).toHaveLength(1)
  expect(await listPdfRequests(scope)).toHaveLength(1)
  expect(await retainCoursePdf(scope, material)).toEqual({ record: opened[0].record, firstReceive: false })
})
