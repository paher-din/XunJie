// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest'
import { spaceIdentitySchema } from '@xunjie/contracts/spaces'
import { clearOfflineContext, readOfflineContext, writeOfflineContext } from './offline-learning-cache'

const identity = spaceIdentitySchema.parse({
  environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(),
  principalId: crypto.randomUUID(), kind: 'school', name: '离线学生',
})
const context = {
  clientNamespace: crypto.randomUUID(), profile: 'local',
  identities: [{ key: 'school', identity }],
  account: { key: 'school', accountName: '离线学校', schoolName: '离线学校' },
}

beforeEach(() => localStorage.clear())

it('persists the installed client account and clears it at a direct school sign-in surface', () => {
  writeOfflineContext(context)
  expect(readOfflineContext()).toEqual(context)
  writeOfflineContext({ ...context, profile: 'school' })
  expect(readOfflineContext()).toBeNull()
  writeOfflineContext(context)
  clearOfflineContext()
  expect(readOfflineContext()).toBeNull()
})
