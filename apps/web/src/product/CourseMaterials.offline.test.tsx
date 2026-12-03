// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { Blob as NodeBlob } from 'node:buffer'
import { useEffect } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { courseMaterialContentSchema } from '@xunjie/contracts/courses'
import { activitySchema, type LearningActivity } from '@xunjie/contracts/learning-data'
import { WorkspaceReferencesProvider } from '../components/workspace/references'
import { preparationStore } from '../component-preparation/store'
import { materialCache } from '../component-preparation/materials'
import { CourseMaterialReader, useCourseMaterials } from './CourseMaterials'

function Harness({ activity, namespace, materialId }: {
  activity: LearningActivity
  namespace: string
  materialId: string
}) {
  const reader = useCourseMaterials({
    activity,
    spaceKey: 'school',
    namespace,
    authorized: false,
    reveal: async () => {},
  })
  useEffect(() => { void reader.open(materialId) }, [])
  return <CourseMaterialReader reader={reader} library={<div />} title="课程材料" description="本机材料" />
}

it('opens a verified course original while the school is offline', async () => {
  const identity = {
    environmentId: crypto.randomUUID(),
    spaceId: crypto.randomUUID(),
    principalId: crypto.randomUUID(),
    kind: 'school' as const,
    name: '离线学生',
  }
  const text = '# 离线讲义\n\n断网后继续阅读。'
  const bytes = new TextEncoder().encode(text)
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    value => value.toString(16).padStart(2, '0')).join('')
  const material = {
    materialId: crypto.randomUUID(),
    title: '离线讲义.md',
    mediaType: 'text/markdown',
    byteLength: bytes.byteLength,
    sha256: digest,
  }
  const activity = activitySchema.parse({
    activityId: crypto.randomUUID(), identity,
    target: { environmentId: identity.environmentId, serviceId: crypto.randomUUID(), version: 1 },
    goal: '离线阅读', question: '', references: [], status: 'open', createdAt: new Date().toISOString(),
    course: {
      associationId: crypto.randomUUID(), courseId: crypto.randomUUID(), courseName: '课程',
      taskId: crypto.randomUUID(), taskTitle: '任务', releaseId: crypto.randomUUID(),
      contentDigest: 'a'.repeat(64), objectives: ['阅读'], requirements: '阅读材料',
      materials: [material], starterWorks: [], capabilities: [],
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
  })
  courseMaterialContentSchema.parse({ ...material, contentBase64: Buffer.from(bytes).toString('base64') })
  await preparationStore.writeResource({
    sha256: digest,
    byteLength: bytes.byteLength,
    mediaType: material.mediaType,
    bytes,
    storedAt: new Date().toISOString(),
  })
  expect((await preparationStore.readResource(digest))?.bytes).toEqual(bytes)
  vi.stubGlobal('Blob', NodeBlob)
  const cached = await materialCache.cachedBlob(material)
  expect(cached && Buffer.from(await cached.arrayBuffer()).toString()).toBe(text)
  const fetch = vi.fn(() => Promise.reject(new TypeError('offline')))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  Element.prototype.scrollIntoView ??= vi.fn()

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(<WorkspaceReferencesProvider workspaceKey="offline" onSubmit={() => {}}>
      <Harness activity={activity} namespace={crypto.randomUUID()} materialId={material.materialId} />
    </WorkspaceReferencesProvider>)
    await new Promise(resolve => setTimeout(resolve, 20))
  })

  await vi.waitFor(() => expect(host.textContent).toContain('断网后继续阅读'))
  expect(host.textContent).toContain('离线讲义')
  expect(fetch).not.toHaveBeenCalled()
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
