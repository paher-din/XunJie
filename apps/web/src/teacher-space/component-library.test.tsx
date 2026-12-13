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
import { ComponentExtractDialog } from './ComponentExtractDialog'
import { ComponentLibraryPane } from './ComponentLibraryPane'
import * as componentHomeAgent from './TeacherComponentHomeAgent'
import { TeacherComponentHomeAgent } from './TeacherComponentHomeAgent'
import { CourseComponentResult } from '../product/CourseComponentResult'
import { ComponentPluginSetup, isBundledComponentPluginOutdated } from '../product/ComponentPluginSetup'
import { ComponentDesigner } from './ComponentDesigner'
import { ComponentSyncDialog } from './ComponentSyncDialog'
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

it('filters items in ComponentLibraryPane, opens import menu/dialog, and launches starter co-creation draft without engineering jargon', async () => {
  const starter = await createStarterV4Component('实验卡片模板')
  const starterDetail = makeDetail(starter)
  const commands: Record<string, unknown>[] = []
  const listResponse: TeacherComponentLibraryList = {
    items: [makeItem()],
  }

  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/learning/agent-sessions?home=1')) {
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('/api/learning/plugins')) {
      return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('/api/learning/agent-settings')) {
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
    }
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
  expect(host.textContent).toContain('已用于 1 个任务')
  expect(host.textContent).not.toContain('formatVersion')
  expect(host.querySelector('button[role="combobox"]')).toBeNull()
  expect(commands.some(cmd => cmd.action === 'list' && cmd.status === 'all')).toBe(true)

  const draftFilterBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '草稿')
  expect(draftFilterBtn).toBeDefined()
  await act(async () => {
    draftFilterBtn!.click()
    await settle()
  })
  expect(commands.some(cmd => cmd.action === 'list' && cmd.status === 'draft')).toBe(true)

  const searchInput = host.querySelector('input[aria-label="搜索组件"]') as HTMLInputElement | null
  expect(searchInput).not.toBeNull()
  await act(async () => {
    setFormValue(searchInput!, '依据')
    await settle()
  })
  expect(commands.some(cmd => cmd.action === 'list' && cmd.query === '依据')).toBe(true)

  const importMenuTrigger = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '导入')
  expect(importMenuTrigger).toBeDefined()
  await act(async () => {
    importMenuTrigger!.click()
    await settle()
  })
  const importMenuItem = Array.from(host.querySelectorAll('[role="menuitem"]')).find(item => item.textContent?.trim() === '导入组件包') as HTMLElement | undefined
  expect(importMenuItem).toBeDefined()
  await act(async () => {
    importMenuItem!.click()
    await settle()
  })
  expect(document.body.textContent).toContain('导入组件包')

  const closeImportBtn = document.querySelector<HTMLButtonElement>('button[aria-label="关闭导入弹窗"]')
  expect(closeImportBtn).not.toBeNull()
  await act(async () => {
    closeImportBtn!.click()
    await settle()
  })

  const createBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '新建组件')
  expect(createBtn).toBeDefined()
  await act(async () => {
    createBtn!.click()
    await settle()
  })
  expect(commands.some(cmd => cmd.action === 'createDraft')).toBe(false)
  expect(host.textContent).not.toContain('共创需要关联一门课程')
  expect(host.textContent).toContain('想让学生动手做什么？')
  const sample = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent === '使用观点卡示例')
  await act(async () => { sample!.click(); await settle() })
  expect(commands.some(cmd => cmd.action === 'createDraft')).toBe(true)
  expect(host.textContent).toContain('预览')
  expect(host.textContent).not.toContain('窄屏')
  expect(host.textContent).toContain('设置')
  expect(host.textContent).not.toContain('高级调试')
})

it('shows validation blockers in ComponentImportDialog and publishes valid v4 C1 bundles', async () => {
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
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/learning/agent-sessions?home=1')) {
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('/api/learning/plugins')) {
      return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('/api/learning/agent-settings')) {
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
    }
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

  const validateBtn = Array.from(document.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '预检')
  expect(validateBtn).toBeDefined()
  await act(async () => {
    validateBtn!.click()
    await settle()
  })

  expect(document.body.textContent).toContain('发现 1 项错误')
  expect(document.body.textContent).toContain('RESOURCE_SHA256_MISMATCH')

  const publishBtn = Array.from(document.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '导入并发布')
  expect(publishBtn).toBeDefined()
  await act(async () => {
    publishBtn!.click()
    await settle()
  })

  expect(document.body.textContent).toContain('校验未通过，无法直接发布')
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

it('extracts WP09 artifacts in ComponentExtractDialog and syncs compatible drafts in ComponentSyncDialog', async () => {
  const starter = await createStarterV4Component('从产物提取的组件')
  const extractedDetail = makeDetail(starter, { origin: 'artifact-extracted', title: '史料摘录卡' })
  extractedDetail.draft!.metadata = { extractedFromArtifact: { artifactId: '00000000-0000-4000-8000-000000000501', revisionId: '00000000-0000-4000-8000-000000000502', strippedCapabilities: ['student.respond'] } }
  const commands: Record<string, unknown>[] = []

  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/learning/agent-sessions?home=1')) {
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('/api/learning/plugins')) {
      return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('/api/learning/agent-settings')) {
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const command = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    commands.push(command)
    if (command.action === 'listExtractableArtifacts') {
      return new Response(JSON.stringify([{
        artifactId: '00000000-0000-4000-8000-000000000501',
        activityId: '00000000-0000-4000-8000-000000000500',
        revisionId: '00000000-0000-4000-8000-000000000502',
        version: 1,
        title: '史料摘录卡',
        display: 'card',
        createdAt: '2026-12-01T00:00:00.000Z',
        payload: {
          formatVersion: 1,
          title: '史料摘录卡',
          display: 'card',
          html: '<section>card</section>',
          css: '',
          javascript: '',
          hostApiVersion: 1,
          stateVersion: 1,
          stateShape: { type: 'object', properties: {} },
          initialState: {},
          semanticFields: [],
          semanticObjects: [],
          requiredCapabilities: ['workspace.read', 'student.respond'],
        },
      }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (command.action === 'extractFromArtifact') {
      return new Response(JSON.stringify(extractedDetail), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (command.action === 'listTaskUsages') {
      return new Response(JSON.stringify([{
        courseId: '00000000-0000-4000-8000-000000000601',
        draftId: '00000000-0000-4000-8000-000000000602',
        revision: 1,
        taskTitle: '第一周任务草稿',
        toolKey: 'tool-1',
        toolTitle: '观点卡',
        pinnedVersion: 1,
        pinnedSha256: 'b'.repeat(64),
        latestVersion: 2,
        compatibility: 'compatible',
        needsUpdate: true,
      }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (command.action === 'syncTaskDrafts') {
      return new Response(JSON.stringify({
        componentId: command.componentId,
        targetVersion: 2,
        syncedDraftIds: command.draftIds,
        skippedDraftIds: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error(`Unexpected action: ${String(command.action)}`)
  }))

  const client = new TeacherComponentLibraryClient(subject)
  const onExtracted = vi.fn()
  const onCloseExtract = vi.fn()

  await act(async () => {
    root.render(<ComponentExtractDialog open={true} client={client} onOpenChange={onCloseExtract} onExtracted={onExtracted} />)
    await settle()
  })
  expect(document.body.textContent).toContain('史料摘录卡')
  const extractBtn = Array.from(document.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '提取为组件草稿')
  expect(extractBtn).toBeDefined()
  await act(async () => {
    extractBtn!.click()
    await settle()
  })
  expect(commands.some(cmd => cmd.action === 'extractFromArtifact' && cmd.artifactId === '00000000-0000-4000-8000-000000000501')).toBe(true)
  expect(onExtracted).toHaveBeenCalledTimes(1)

  const onSynced = vi.fn()
  await act(async () => {
    root.render(
      <ComponentSyncDialog
        open={true}
        client={client}
        componentId="00000000-0000-4000-8000-000000000111"
        componentTitle="观点卡"
        latestVersion={2}
        onOpenChange={vi.fn()}
        onSynced={onSynced}
      />,
    )
    await settle()
  })
  expect(document.body.textContent).toContain('第一周任务草稿')
  expect(document.body.textContent).toContain('可升级')
  const syncBtn = Array.from(document.querySelectorAll('button')).find(btn => btn.textContent?.includes('同步所选'))
  await act(async () => {
    syncBtn!.click()
    await settle()
  })
  expect(commands.some(cmd => cmd.action === 'syncTaskDrafts' && Array.isArray(cmd.draftIds) && cmd.draftIds.length === 1)).toBe(true)
  expect(onSynced).toHaveBeenCalledTimes(1)
})

it('supports C2 mark-js whitelist selection in settings and Agent Dry-Run Trace in advanced mode', async () => {
  const starter = await createStarterV4Component('支持 C2 与 DryRun 的组件')
  const detail = makeDetail(starter)
  const markDep = {
    dependencyId: 'mark-js',
    package: 'mark.js',
    version: '8.11.1',
    role: 'script' as const,
    mediaType: 'text/javascript' as const,
    capability: 'material.highlight' as const,
    globalName: 'Mark',
    description: '在受限沙箱内高亮材料文本',
    license: 'MIT',
    resourceId: '0445d39b-51ce-4481-9a60-798b92d3a2e6',
    sha256: await sha256Hex(new TextEncoder().encode('window.Mark=function(){};')),
    byteLength: 25,
    contentBase64: btoa('window.Mark=function(){};'),
    selfTestSteps: [{ kind: 'dependency-loads' as const, checkId: 'loads-highlight-library', dependencyIds: ['mark-js'], expect: { globalName: 'Mark' } }],
  }
  const commands: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/learning/agent-sessions?home=1')) {
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('/api/learning/plugins')) {
      return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('/api/learning/agent-settings')) {
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const command = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    commands.push(command)
    if (command.action === 'listApprovedDependencies') {
      return new Response(JSON.stringify([markDep]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (command.action === 'saveDraft') {
      return new Response(JSON.stringify({ ...detail, item: { ...detail.item, capabilityLevel: 'C2' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (command.action === 'simulateAgent') {
      return new Response(JSON.stringify({
        effectivePolicy: {
          questionsAllowed: true,
          workspaceOpsAllowed: false,
          answerLevel: 'socratic',
          predictionGateActive: true,
          predictionSubmitted: false,
          predictionHidden: true,
        },
        projectedStateViews: [{ viewId: 'cards-view', description: 'view', redacted: true, reason: '预测未提交', fields: [] }],
        projectedObservations: [],
        exposedTools: [],
        hiddenTools: [{ operationId: 'verify-case', reason: 'helpPolicy disabled' }],
        guidance: { role: 'source-data', summary: 'guidance', nonClaims: ['non-claim'] },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error(`Unexpected action: ${String(command.action)}`)
  }))

  const client = new TeacherComponentLibraryClient(subject)
  await act(async () => {
    root.render(
      <ComponentDesigner
        client={client}
        detail={detail}
        courses={[]}
        selection={selectionStub}
        onOpenModelSettings={vi.fn()}
        onBack={vi.fn()}
        onUpdated={vi.fn()}
        onForked={vi.fn()}
      />,
    )
    await settle()
  })

  expect(host.querySelector('.cd-inspector')).toBeNull()
  expect(host.textContent).not.toContain('高级调试')

  const settingsTab = Array.from(host.querySelectorAll('[role="tab"]')).find(tab => tab.textContent?.includes('设置')) as HTMLElement | undefined
  await act(async () => {
    settingsTab!.click()
    await settle()
  })
  expect(host.textContent).toContain('原文高亮')
  expect(host.textContent).not.toContain('MIT')

  const markCheckbox = host.querySelector<HTMLInputElement>('.cd-dep-card input[type="checkbox"]')
  expect(markCheckbox).not.toBeNull()
  await act(async () => {
    markCheckbox!.click()
    await settle()
  })
  const saveBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '保存')
  await act(async () => {
    saveBtn!.click()
    await settle()
  })
  const saveCmd = commands.find(cmd => cmd.action === 'saveDraft') as { bundle?: ComponentImport } | undefined
  expect(saveCmd?.bundle?.manifest.requiredCapabilities).toContain('material.highlight')

  const moreBtn = host.querySelector<HTMLButtonElement>('button[aria-label*="更多操作"]')
  expect(moreBtn).not.toBeNull()
  await act(async () => {
    moreBtn!.click()
    await settle()
  })
  const enableDevItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    .find(item => item.textContent?.trim() === '开启高级模式')
  expect(enableDevItem).toBeDefined()
  await act(async () => {
    enableDevItem!.click()
    await settle()
  })

  const debugTab = Array.from(host.querySelectorAll('[role="tab"]')).find(tab => tab.textContent?.includes('高级调试')) as HTMLElement | undefined
  expect(debugTab).toBeDefined()
  await act(async () => {
    debugTab!.click()
    await settle()
  })
  const runDryRunBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '运行试跑')
  await act(async () => {
    runDryRunBtn!.click()
    await settle()
  })
  expect(commands.some(cmd => cmd.action === 'simulateAgent')).toBe(true)
  expect(host.textContent).toContain('预测门控：隐藏中')
  expect(host.textContent).toContain('状态视图投影 (1)')
})

it('only a current full check can report publication success, never a draft check', async () => {
  const detail = makeDetail(await createStarterV4Component('发布状态'))
  const client = new TeacherComponentLibraryClient(subject)
  vi.spyOn(client, 'listApprovedDependencies').mockResolvedValue([])
  const checks = [{ name: '打开', steps: [{ action: 'click', target: 'start' }] }]
  detail.draft!.metadata = { checks }
  let finish!: (report: ComponentValidationReport) => void
  const check = new Promise<ComponentValidationReport>(resolve => { finish = resolve })
  const validate = vi.spyOn(client, 'validate').mockReturnValueOnce(check).mockRejectedValueOnce(new Error('unavailable'))
  vi.spyOn(componentHomeAgent, 'TeacherComponentHomeAgent').mockReturnValue(<></>)
  await act(async () => {
    root.render(<ComponentDesigner client={client} detail={detail} selection={selectionStub}
      courses={[]} readOnly={false} onOpenModelSettings={vi.fn()} onBack={vi.fn()}
      onUpdated={vi.fn()} onForked={vi.fn()} />)
    await settle()
  })
  const settings = Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]')).find(t => t.textContent === '设置')!
  await act(async () => { settings.click(); await settle() })
  expect(host.textContent).not.toContain('已通过发布检查')
  expect(host.textContent).toContain('待发布检查')
  const recheck = () => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === '重新检查')!.click()
  await act(async () => { recheck(); await settle() })
  expect(host.textContent).toContain('正在检查')
  expect(validate.mock.calls[0]?.[2]).toEqual(checks)
  await act(async () => { finish(makeReport()); await settle() })
  expect(host.textContent).toContain('已通过发布检查')
  await act(async () => { recheck(); await settle() })
  expect(host.textContent).not.toContain('已通过发布检查')
  await act(async () => { setFormValue(host.querySelector<HTMLInputElement>('input[aria-label="组件名称"]')!, '已改动') })
  expect(host.textContent).toContain('修改待检查')
})

it('protects unsaved edits when opening another component from the conversation', async () => {
  const detail = makeDetail(await createStarterV4Component('当前组件'))
  const client = new TeacherComponentLibraryClient(subject)
  vi.spyOn(client, 'listApprovedDependencies').mockResolvedValue([])
  const openDesigner = vi.fn()
  const otherId = '00000000-0000-4000-8000-000000000112'
  vi.spyOn(componentHomeAgent, 'TeacherComponentHomeAgent').mockImplementation(({ onOpenComponentDesigner }) =>
    <button onClick={() => onOpenComponentDesigner?.(otherId)}>在设计器打开</button>)
  await act(async () => {
    root.render(<ComponentDesigner client={client} detail={detail} selection={selectionStub}
      courses={[]} readOnly={false} onOpenModelSettings={vi.fn()} onBack={vi.fn()}
      onUpdated={vi.fn()} onForked={vi.fn()} onOpenComponentDesigner={openDesigner} />)
    await settle()
  })
  const title = host.querySelector<HTMLInputElement>('input[aria-label="组件名称"]')!
  await act(async () => { setFormValue(title, '待保存名称') })
  async function click(label: string) {
    const button = Array.from(document.querySelectorAll('button')).find(item => item.textContent === label)
    expect(button).toBeDefined()
    await act(async () => { button!.click(); await settle() })
  }
  await click('在设计器打开')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('待保存名称')
  await click('继续编辑')
  expect(openDesigner).not.toHaveBeenCalled()
  expect(title.value).toBe('待保存名称')
  await click('在设计器打开')
  await click('直接退出')
  expect(openDesigner).toHaveBeenCalledExactlyOnceWith(otherId)
})

it('tries a co-created result without changing the current component until adoption', async () => {
  const detail = makeDetail(await createStarterV4Component('当前组件'))
  const candidate = await createStarterV4Component('候选组件')
  const client = new TeacherComponentLibraryClient(subject)
  vi.spyOn(client, 'listApprovedDependencies').mockResolvedValue([])
  const saved = vi.spyOn(client, 'saveDraft').mockResolvedValue(detail)
  vi.spyOn(componentHomeAgent, 'TeacherComponentHomeAgent').mockImplementation(({ componentDesign }) => {
    expect(componentDesign?.workspace).toMatchObject({ mode: 'edit', componentId: detail.item.componentId,
      entrySha256: detail.draft!.bundle.manifest.entry.sha256 })
    return <CourseComponentResult toolCallId="candidate-call" result={{ bundle: candidate.bundle }}
      onExpand={() => {}} onTry={componentDesign?.onTry} />
  })
  const onUpdated = vi.fn()
  await act(async () => {
    root.render(<ComponentDesigner client={client} detail={detail} selection={selectionStub}
      courses={[]} onOpenModelSettings={vi.fn()}
      onBack={vi.fn()} onUpdated={onUpdated} onForked={vi.fn()} />)
    await settle()
  })
  async function click(label: string) {
    const button = Array.from(host.querySelectorAll('button')).find(item => item.textContent === label)
    expect(button).toBeDefined()
    await act(async () => { button!.click(); await settle() })
  }
  await click('在工作区试用这版')
  expect(host.querySelector('.cd-version-strip')?.textContent).toContain('候选组件')
  await click('返回当前版本')
  expect(host.querySelector('.cd-version-strip')).toBeNull()
  expect(saved).not.toHaveBeenCalled()
  await click('在工作区试用这版')
  await click('采用并保存')
  expect(saved).toHaveBeenCalledTimes(1)
  expect(saved).toHaveBeenCalledWith(expect.objectContaining({
    componentId: detail.item.componentId, draftId: detail.draft!.draftId, bundle: candidate.bundle,
  }))
  expect(onUpdated).toHaveBeenCalledWith(detail)
})

it('defaults component co-creation to an isolated Home Agent session and supports switching existing home sessions', async () => {
  const existingSessionId = '00000000-0000-4000-8000-000000000888'
  const now = '2026-12-09T01:00:00.000Z'
  const owner = {
    version: 1,
    connectionId: '00000000-0000-4000-8000-000000000010',
    installationId: '00000000-0000-4000-8000-000000000011',
    target: {
      environmentId: subject.identity.environmentId,
      serviceId: '00000000-0000-4000-8000-000000000012',
      unit: 'teaching-agent' as const,
      endpoint: 'http://127.0.0.1:1',
      protocolVersion: 1,
      capabilities: ['agent.sessions.v3'],
    },
  }
  const existingSession = {
    sessionId: existingSessionId,
    requestId: '00000000-0000-4000-8000-000000000889',
    identity: subject.identity,
    scenario: 'teacher-home-assistant' as const,
    title: '历史教学规划对话',
    pinned: false,
    archived: false,
    deleted: false,
    state: 'ready' as const,
    createdAt: now,
    updatedAt: now,
    readyAt: now,
    owner,
  }
  const requestedUrls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    requestedUrls.push(url)
    if (url.startsWith('/api/learning/agent-sessions?home=1')) {
      return new Response(JSON.stringify({ items: [existingSession] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.endsWith(`/${existingSessionId}/conversation?after=0`) || url.includes(`/${existingSessionId}/conversation`)) {
      return new Response(JSON.stringify({
        session: existingSession,
        messages: [],
        inputs: [],
        turns: [],
        tools: [],
        questions: [],
        cursor: 0,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('/api/learning/plugins')) {
      return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
  }))

  await act(async () => {
    root.render(
      <TeacherComponentHomeAgent
        subject={subject}
        selection={selectionStub}
        readOnly={false}
        componentDesign={{ sessionKey: 'session-switcher-test', workspace: { mode: 'new' } }}
        onSettings={vi.fn()}
      />,
    )
    await settle()
  })

  const selector = host.querySelector<HTMLSelectElement>('select[aria-label="主页会话"]')
  expect(selector).not.toBeNull()
  expect(selector!.value).toBe('')
  expect(host.textContent).toContain('想让学生动手做什么？')
  expect(requestedUrls.some(url => url.includes(`/${existingSessionId}/conversation`))).toBe(false)

  await act(async () => {
    setFormValue(selector!, existingSessionId)
    await settle()
  })
  expect(selector!.value).toBe(existingSessionId)
  expect(requestedUrls.some(url => url.includes(`/${existingSessionId}/conversation`))).toBe(true)

  const newBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '新对话')
  expect(newBtn).toBeDefined()
  await act(async () => {
    newBtn!.click()
    await settle()
  })
  expect(selector!.value).toBe('')
})

it('ComponentPluginSetup offers the review update to teachers already using 6.3.1', async () => {
  expect(isBundledComponentPluginOutdated('6.2.0')).toBe(true)
  expect(isBundledComponentPluginOutdated('6.3.1')).toBe(true)
  expect(isBundledComponentPluginOutdated('6.3.2')).toBe(true)
  expect(isBundledComponentPluginOutdated('6.3.3')).toBe(false)
  expect(isBundledComponentPluginOutdated('6.4.0')).toBe(false)

  await act(async () => {
    root.render(
      <ComponentPluginSetup
        scope={{ identity: subject.identity, spaceKey: subject.spaceKey, namespace: subject.namespace, teacher: true }}
        readOnly={false}
        scenario="teacher-home-assistant"
        catalog={{
          key: 'test-catalog',
          loading: false,
          error: false,
          entries: [
            {
              manifest: {
                schemaVersion: 1,
                id: 'teacher-component-design',
                version: '6.3.1',
                name: '课程组件设计',
                description: 'old',
                scenarios: ['teacher-assistant', 'teacher-home-assistant'],
                skills: ['course-component-design', 'component-design-review'],
                tools: ['design_course_component', 'build_course_component'],
                hooks: [],
              },
              digest: 'a'.repeat(64),
              enabled: true,
            },
          ],
          retry: vi.fn(),
        }}
      />,
    )
    await settle()
  })

  expect(host.textContent).toContain('v6.3.1')
  expect(host.textContent).toContain('v6.3.3')
  const updateBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.trim() === '更新到 6.3.3')
  expect(updateBtn).toBeDefined()
})
