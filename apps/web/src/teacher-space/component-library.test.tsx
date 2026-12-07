// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  componentAnyManifestSchema,
  type ComponentBinding,
  type ComponentImport,
  type ComponentValidationReport,
} from '@xunjie/contracts/components'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import type {
  TeacherComponentDetail,
  TeacherComponentItem,
  TeacherComponentLibraryList,
} from '@xunjie/contracts/teacher-component-library'
import { ComponentView } from '../component-host/ComponentView'
import type { SessionSubject } from '../product/agent-sessions'
import type { ModelSelectionController } from '../product/ModelSelection'
import { ComponentImportDialog } from './ComponentImportDialog'
import { ComponentLibraryPane } from './ComponentLibraryPane'
import { readTeacherEntryRoute } from './TeacherEntrySkeleton'
import {
  TeacherComponentLibraryClient,
  createStarterV4Component,
  sha256Hex,
} from './teacher-component-library'

const subject: SessionSubject = {
  identity: {
    environmentId: '00000000-0000-4000-8000-000000000001',
    spaceId: '00000000-0000-4000-8000-000000000002',
    principalId: '00000000-0000-4000-8000-000000000003',
    kind: 'school',
    name: '测试教师',
  },
  spaceKey: 'school:demo',
  namespace: 'test-ns',
}

const selectionStub: ModelSelectionController = {
  selection: null,
  error: '',
  busy: false,
  stale: false,
  reload: vi.fn(async () => {}),
  choose: vi.fn(async () => {}),
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await new Promise(resolve => setTimeout(resolve, 0))
}

function makeReport(overrides: Partial<ComponentValidationReport> = {}): ComponentValidationReport {
  return {
    valid: true,
    capabilityLevel: 'C1',
    errors: [],
    warnings: [],
    ...overrides,
  }
}

function makeItem(overrides: Partial<TeacherComponentItem> = {}): TeacherComponentItem {
  return {
    componentId: '00000000-0000-4000-8000-000000000111',
    origin: 'authored',
    title: '观点与依据梳理卡',
    summary: '梳理材料观点并关联段落依据',
    tags: ['阅读', '论证'],
    formatVersion: 4,
    capabilityLevel: 'C1',
    status: 'draft',
    latestVersion: null,
    activeDraftId: '00000000-0000-4000-8000-000000000222',
    validationValid: true,
    errorCount: 0,
    warningCount: 0,
    usageCount: 1,
    versions: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeDetail(starter: Awaited<ReturnType<typeof createStarterV4Component>>, itemOverrides: Partial<TeacherComponentItem> = {}): TeacherComponentDetail {
  const item = makeItem({ title: starter.title, summary: starter.summary, tags: starter.tags, ...itemOverrides })
  const draftId = item.activeDraftId ?? '00000000-0000-4000-8000-000000000222'
  return {
    item,
    draft: {
      draftId,
      componentId: item.componentId,
      baseVersion: item.latestVersion,
      title: item.title,
      summary: item.summary,
      tags: item.tags,
      authoredSource: starter.authoredSource,
      bundle: {
        ...starter.bundle,
        manifest: componentAnyManifestSchema.parse({
          ...starter.bundle.manifest,
          componentId: item.componentId,
        }),
      },
      metadata: {},
      validation: makeReport(),
      updatedAt: item.updatedAt,
    },
    latestBundle: null,
  }
}

function setFormValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const prototype = element instanceof HTMLSelectElement
    ? HTMLSelectElement.prototype
    : element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
  })
  Element.prototype.scrollIntoView ??= vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
    await settle()
  })
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('parses ?teacher=components and ?teacher=overview entry routes', () => {
  expect(readTeacherEntryRoute('?teacher=components')).toEqual({ view: 'components', courseId: null })
  expect(readTeacherEntryRoute('?teacher=overview')).toEqual({ view: 'overview', courseId: null })
  expect(readTeacherEntryRoute('')).toEqual({ view: 'overview', courseId: null })
})

it('filters items in ComponentLibraryPane, opens import dialog, and launches starter co-creation draft', async () => {
  const starter = await createStarterV4Component('实验卡片模板')
  const starterDetail = makeDetail(starter)
  const commands: Record<string, unknown>[] = []
  const listResponse: TeacherComponentLibraryList = {
    items: [makeItem()],
  }

  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe('/api/learning/teacher-component-library')
    const command = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    commands.push(command)
    if (command.action === 'list') {
      return new Response(JSON.stringify(listResponse), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (command.action === 'createDraft') {
      return new Response(JSON.stringify(starterDetail), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error(`Unexpected action: ${String(command.action)}`)
  }))

  await act(async () => {
    root.render(
      <ComponentLibraryPane
        subject={subject}
        courses={[]}
        selection={selectionStub}
        onOpenModelSettings={vi.fn()}
      />,
    )
    await settle()
  })

  expect(host.textContent).toContain('观点与依据梳理卡')
  expect(commands.some(cmd => cmd.action === 'list' && cmd.status === 'all')).toBe(true)

  const draftFilterBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '草稿')
  expect(draftFilterBtn).toBeDefined()
  await act(async () => {
    draftFilterBtn!.click()
    await settle()
  })
  expect(commands.some(cmd => cmd.action === 'list' && cmd.status === 'draft')).toBe(true)

  const capSelect = host.querySelector<HTMLButtonElement>('button[role="combobox"]')
  expect(capSelect).not.toBeNull()
  await act(async () => {
    capSelect!.click()
    await settle()
  })
  const c2Option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(item => item.textContent?.includes('C2 受控依赖'))
  expect(c2Option).toBeDefined()
  await act(async () => {
    c2Option!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    c2Option!.click()
    await settle()
  })
  expect(commands.some(cmd => cmd.action === 'list' && cmd.capabilityLevel === 'C2')).toBe(true)

  const searchInput = host.querySelector('input[aria-label="搜索组件"]') as HTMLInputElement | null
  expect(searchInput).not.toBeNull()
  await act(async () => {
    setFormValue(searchInput!, '依据')
    await settle()
  })
  expect(commands.some(cmd => cmd.action === 'list' && cmd.query === '依据')).toBe(true)

  const importBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.includes('导入组件包'))
  expect(importBtn).toBeDefined()
  await act(async () => {
    importBtn!.click()
    await settle()
  })
  expect(document.body.textContent).toContain('导入组件包（开发者 / C1–C4）')

  const closeImportBtn = document.querySelector<HTMLButtonElement>('button[aria-label="关闭导入弹窗"]')
  expect(closeImportBtn).not.toBeNull()
  await act(async () => {
    closeImportBtn!.click()
    await settle()
  })

  const createBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.includes('新建组件（共创）'))
  expect(createBtn).toBeDefined()
  await act(async () => {
    createBtn!.click()
    await settle()
  })
  expect(commands.some(cmd => cmd.action === 'createDraft')).toBe(true)
  expect(host.textContent).toContain('实时预览')
  expect(host.textContent).toContain('契约与检验')
})

it('shows L1 validation blockers in ComponentImportDialog and publishes valid v4 C1 bundles', async () => {
  const starter = await createStarterV4Component('已校验的 v4 组件')
  const validBundle: ComponentImport = starter.bundle
  const brokenBundle: ComponentImport = {
    ...validBundle,
    manifest: {
      ...validBundle.manifest,
      entry: {
        ...validBundle.manifest.entry,
        sha256: '0'.repeat(64),
      },
    },
  }
  const expectedDetail = makeDetail(starter, {
    status: 'active',
    latestVersion: 1,
    activeDraftId: null,
    versions: [{
      componentId: '00000000-0000-4000-8000-000000000111',
      version: 1,
      formatVersion: 4,
      title: starter.title,
      summary: starter.summary,
      tags: starter.tags,
      capabilityLevel: 'C1',
      definitionDigest: 'a'.repeat(64),
      entrySha256: validBundle.manifest.entry.sha256,
      resourceCount: 1,
      totalResourceBytes: validBundle.manifest.entry.byteLength,
      publishedAt: '2026-12-01T00:00:00.000Z',
    }],
  })
  expectedDetail.draft = null
  expectedDetail.latestBundle = validBundle

  const l1FailReport = makeReport({
    valid: false,
    errors: [{
      code: 'RESOURCE_SHA256_MISMATCH',
      severity: 'error',
      category: 'security',
      message: '入口文件 SHA-256 摘要与声明不一致。',
      location: { field: 'manifest.entry.sha256' },
      fixHint: '重新计算入口 HTML 的 SHA-256 并更新 manifest.entry.sha256。',
    }],
  })
  const l1PassReport = makeReport({ valid: true, errors: [], warnings: [] })

  const commands: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const command = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    commands.push(command)
    if (command.action === 'validate') {
      const candidate = command.bundle as ComponentImport
      const valid = candidate.manifest.entry.sha256 === validBundle.manifest.entry.sha256
      return new Response(JSON.stringify(valid ? l1PassReport : l1FailReport), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (command.action === 'importPackage') {
      return new Response(JSON.stringify(expectedDetail), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    throw new Error(`Unexpected action: ${String(command.action)}`)
  }))

  const client = new TeacherComponentLibraryClient(subject)
  const onImported = vi.fn()
  const onOpenChange = vi.fn()

  await act(async () => {
    root.render(
      <ComponentImportDialog
        open={true}
        client={client}
        onOpenChange={onOpenChange}
        onImported={onImported}
      />,
    )
    await settle()
  })

  const textarea = document.querySelector<HTMLTextAreaElement>('#cd-import-json')
  expect(textarea).not.toBeNull()
  await act(async () => {
    setFormValue(textarea!, JSON.stringify(brokenBundle))
    await settle()
  })

  const validateBtn = Array.from(document.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '先预检契约')
  expect(validateBtn).toBeDefined()
  await act(async () => {
    validateBtn!.click()
    await settle()
  })

  expect(document.body.textContent).toContain('L1 阻断 1 项')
  expect(document.body.textContent).toContain('RESOURCE_SHA256_MISMATCH')

  const publishBtn = Array.from(document.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '校验并发布')
  expect(publishBtn).toBeDefined()
  await act(async () => {
    publishBtn!.click()
    await settle()
  })

  expect(document.body.textContent).toContain('存在 L1 阻断错误，无法直接发布')
  expect(commands.some(cmd => cmd.action === 'importPackage')).toBe(false)

  await act(async () => {
    setFormValue(textarea!, JSON.stringify(validBundle))
    await settle()
  })
  await act(async () => {
    publishBtn!.click()
    await settle()
  })

  const importCall = commands.find(cmd => cmd.action === 'importPackage')
  expect(importCall).toBeDefined()
  expect(importCall?.publishImmediately).toBe(true)
  expect(onImported).toHaveBeenCalledTimes(1)
  expect(onOpenChange).toHaveBeenCalledWith(false)
})

it('renders ComponentView in isolated localBundle + localMaterials mode without ActivitySessionContext or activity.course', async () => {
  const starter = await createStarterV4Component('沙箱隔离预览')
  const digest = await sha256Hex(new TextEncoder().encode(JSON.stringify(starter.bundle.manifest)))
  const activityWithoutCourse: LearningActivity = {
    activityId: starter.bundle.manifest.componentId,
    identity: subject.identity,
    target: {
      environmentId: subject.identity.environmentId,
      serviceId: subject.identity.spaceId,
      version: 1,
    },
    goal: '在无课程元数据上下文中直接预览组件',
    question: '在无课程元数据上下文中直接预览组件',
    references: [],
    status: 'open',
    createdAt: '2026-12-01T00:00:00.000Z',
  }
  const binding: ComponentBinding = {
    key: 'preview',
    definition: {
      manifest: starter.bundle.manifest,
      digest,
    },
    configuration: {
      title: starter.title,
      placement: 'step',
    },
    materialIds: [],
  }

  await act(async () => {
    root.render(
      <ComponentView
        activity={activityWithoutCourse}
        binding={binding}
        spaceKey={subject.spaceKey}
        namespace={subject.namespace}
        authorized={true}
        localBundle={starter.bundle}
        localMaterials={[{ title: '示例材料', text: '第一段正文' }]}
        onLocalStateChange={vi.fn()}
        onLocalReferenceSelect={vi.fn()}
      />,
    )
    await settle()
  })

  await vi.waitFor(() => {
    const iframe = host.querySelector('iframe')
    expect(iframe, `Rendered DOM: ${host.innerHTML}`).not.toBeNull()
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
  }, { timeout: 3000 })
})
