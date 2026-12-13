import {
  componentImportSchema,
  componentValidationReportSchema,
  type ComponentAgentInterface,
  type ComponentDependency,
  type ComponentImport,
  type ComponentSemanticReference,
  type ComponentUnifiedCapability,
  type ComponentUnifiedManifest,
  type ComponentValidationReport,
  type StateShape,
} from '@xunjie/contracts/components'
import {
  approvedComponentDependencySchema,
  componentAgentDryRunTraceSchema,
  componentPreparationDiagnosticsSummarySchema,
  componentTaskSyncResultSchema,
  componentTaskUsageSchema,
  extractableArtifactSummarySchema,
  teacherComponentDetailSchema,
  teacherComponentLibraryListSchema,
  type ApprovedComponentDependency,
  type ComponentAgentDryRunInput,
  type ComponentAgentDryRunTrace,
  type ComponentPreparationDiagnosticsSummary,
  type ComponentTaskSyncResult,
  type ComponentTaskUsage,
  type ExtractableArtifactSummary,
  type TeacherComponentAuthoredSource,
  type TeacherComponentCapabilityLevel,
  type TeacherComponentDetail,
  type TeacherComponentDraftMetadata,
  type TeacherComponentLibraryList,
  type TeacherComponentStatus,
} from '@xunjie/contracts/teacher-component-library'
import { renderAuthoredComponent } from '@xunjie/ui/course-component'
import type { SessionSubject } from '../product/agent-sessions'
import { learningSubjectRequest } from '../product/learningTransport'

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}

export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(binary)
}

export function base64ToUtf8(encoded: string): string {
  const binary = atob(encoded)
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

export function libraryError(reason: unknown): string {
  const code = (reason as { code?: string })?.code
  if (code === 'invalid') return '组件格式或契约校验未通过，请先修正阻断错误后再试。'
  if (code === 'conflict') return '草稿状态已更新，请重新读取最新草稿后再保存或发布。'
  if (code === 'identity-conflict') return '版本号或标识与已发布版本冲突，请新建草稿或派生后再发布。'
  if (code === 'forbidden') return '当前账号没有访问本机组件库的权限。'
  if (code === 'missing') return '未找到对应的组件或版本记录。'
  return reason instanceof Error ? reason.message : '组件库请求未能完成，请重试。'
}

export function applyApprovedDependenciesToV4Bundle(
  bundle: ComponentImport,
  approvedDependencies: readonly ApprovedComponentDependency[],
  managedDependencyIds: readonly string[] = approvedDependencies.map(dep => dep.dependencyId),
): ComponentImport {
  if (bundle.manifest.formatVersion !== 4) return bundle
  const chosenSet = new Set(approvedDependencies.map(dep => dep.dependencyId))
  const managedSet = new Set(managedDependencyIds)
  const keptDeps = (bundle.manifest.dependencies ?? []).filter(dep => !managedSet.has(dep.dependencyId) && !chosenSet.has(dep.dependencyId))
  const nextDeps: ComponentDependency[] = [
    ...keptDeps,
    ...approvedDependencies.map((dep, index) => ({
      dependencyId: dep.dependencyId,
      package: dep.package,
      version: dep.version,
      role: dep.role,
      resourceId: dep.resourceId,
      sha256: dep.sha256,
      byteLength: dep.byteLength,
      mediaType: dep.mediaType,
      loadOrder: keptDeps.length + index,
      preparationTypes: ['browser' as const],
    })),
  ]
  const keptTopResources = (bundle.dependencies ?? []).filter(res => !nextDeps.some(d => d.resourceId === res.resourceId) && keptDeps.some(d => d.resourceId === res.resourceId))
  const nextTopResources = [
    ...keptTopResources,
    ...approvedDependencies.map(dep => ({ resourceId: dep.resourceId, contentBase64: dep.contentBase64 })),
  ]
  const caps = new Set<ComponentUnifiedCapability>(bundle.manifest.requiredCapabilities)
  if (nextDeps.length === 0 && bundle.manifest.dependencies?.length) {
    caps.delete('material.highlight')
  }
  for (const dep of approvedDependencies) caps.add(dep.capability)
  const entryBytes = bundle.manifest.entry.byteLength
  const depsBytes = nextDeps.reduce((sum, dep) => sum + dep.byteLength, 0)
  const capabilityDependencies = nextDeps.length
    ? Array.from(
      approvedDependencies.reduce((acc, dep) => {
        const list = acc.get(dep.capability) ?? []
        list.push(dep.dependencyId)
        acc.set(dep.capability, list)
        return acc
      }, new Map<ComponentUnifiedCapability, string[]>()),
    ).map(([capability, dependencyIds]) => ({ capability, dependencyIds }))
    : undefined
  const selfTest = approvedDependencies.length
    ? {
      selfTestVersion: 1,
      material: {
        title: '示例课堂材料',
        text: '重点句子与概念需要核查原文证据。',
      },
      steps: approvedDependencies.flatMap(dep => dep.selfTestSteps),
    }
    : bundle.manifest.selfTest
  const { dependencies: _dropDeps, environment: _dropEnv, budget: _dropBudget, ...restManifest } = bundle.manifest
  const { dependencies: _dropBundleDeps, ...restBundle } = bundle
  return componentImportSchema.parse({
    ...restBundle,
    manifest: {
      ...restManifest,
      requiredCapabilities: [...caps],
      ...(nextDeps.length ? {
        dependencies: nextDeps,
        environment: {
          preparationType: 'browser',
          preparationProtocolVersion: 2,
          requiredFeatures: ['sandboxed-iframe'],
          selfTestVersion: 1,
          capabilityDependencies,
        },
        budget: {
          resourceCount: Math.max(4, nextDeps.length + 1),
          totalResourceBytes: entryBytes + depsBytes + 2048,
          preparationTimeoutMs: 15000,
          selfTestTimeoutMs: 15000,
          cacheScope: 'device-local',
        },
      } : {
        ...(bundle.manifest.execution && _dropEnv ? { environment: _dropEnv } : {}),
        ...(bundle.manifest.execution && _dropBudget ? { budget: _dropBudget } : {}),
      }),
      ...(selfTest ? { selfTest } : {}),
    },
    ...(nextTopResources.length ? { dependencies: nextTopResources } : {}),
  })
}

export async function buildAuthoredV4Bundle(options: {
  componentId?: string
  version?: number
  title: string
  summary?: string
  tags?: string[]
  authoredSource: TeacherComponentAuthoredSource
  semanticReferences?: ComponentSemanticReference[]
  agentInterface?: ComponentAgentInterface
  selfTest?: ComponentUnifiedManifest['selfTest']
  sampleConfiguration?: Record<string, unknown>
  previewPrompts?: string[]
  previousManifest?: ComponentImport['manifest']
  approvedDependencies?: readonly ApprovedComponentDependency[]
}): Promise<ComponentImport> {
  const html = renderAuthoredComponent({
    title: options.title,
    markup: options.authoredSource.markup,
    css: options.authoredSource.css,
    script: options.authoredSource.script,
    ...(options.authoredSource.work ? { work: options.authoredSource.work } : {}),
  })
  const bytes = new TextEncoder().encode(html)
  const entrySha256 = await sha256Hex(bytes)
  const entryId = options.previousManifest?.entry.resourceId ?? crypto.randomUUID()
  const componentId = options.componentId ?? options.previousManifest?.componentId ?? crypto.randomUUID()
  const prevV4 = options.previousManifest?.formatVersion === 4 ? options.previousManifest : undefined
  const stateShape: StateShape = options.authoredSource.work?.shape
    ?? options.previousManifest?.stateShape
    ?? {
      type: 'object',
      properties: {
        cards: {
          type: 'array',
          maxItems: 24,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', maxLength: 64 },
              title: { type: 'string', maxLength: 160 },
              note: { type: 'string', maxLength: 500 },
            },
          },
        },
      },
    }
  const initialState = options.authoredSource.work?.initial
    ?? options.previousManifest?.initialState
    ?? { cards: [] }

  const approvedDeps = options.approvedDependencies ?? []
  const baseBundle = componentImportSchema.parse({
    requestId: crypto.randomUUID(),
    manifest: {
      formatVersion: 4,
      componentId,
      version: options.version ?? options.previousManifest?.version ?? 1,
      hostApiVersion: 1,
      preparationProtocolVersion: 2,
      title: options.title,
      entry: {
        resourceId: entryId,
        sha256: entrySha256,
        byteLength: bytes.byteLength,
        mediaType: 'text/html',
      },
      stateVersion: options.previousManifest?.stateVersion ?? 1,
      stateShape,
      initialState,
      requiredCapabilities: ['workspace.read', 'workspace.change'],
      meta: {
        ...(options.summary ?? prevV4?.meta?.summary ? { summary: options.summary ?? prevV4?.meta?.summary } : {}),
        ...(options.tags ?? prevV4?.meta?.tags ? { tags: options.tags ?? prevV4?.meta?.tags } : {}),
        ...(options.sampleConfiguration ?? prevV4?.meta?.sampleConfiguration
          ? { sampleConfiguration: options.sampleConfiguration ?? prevV4?.meta?.sampleConfiguration } : {}),
        ...(options.previewPrompts ?? prevV4?.meta?.previewPrompts
          ? { previewPrompts: options.previewPrompts ?? prevV4?.meta?.previewPrompts } : {}),
      },
      ...(options.semanticReferences ?? prevV4?.semanticReferences
        ? { semanticReferences: options.semanticReferences ?? prevV4?.semanticReferences } : {}),
      ...(options.agentInterface ?? prevV4?.agentInterface
        ? { agentInterface: options.agentInterface ?? prevV4?.agentInterface } : {}),
      ...(options.selfTest ?? prevV4?.selfTest
        ? { selfTest: options.selfTest ?? prevV4?.selfTest } : {}),
    },
    contentBase64: utf8ToBase64(html),
  })
  return approvedDeps.length ? applyApprovedDependenciesToV4Bundle(baseBundle, approvedDeps) : baseBundle
}

// Only the original bundled example is eligible for the optional editor upgrade.
export async function isOriginalCardExample(source: TeacherComponentAuthoredSource) {
  const bytes = new TextEncoder().encode([source.markup, source.css, source.script].join('\0'))
  return await sha256Hex(bytes) === '2bb15329a28331861d63bcbba3fcbcd28b968277bca543769290bca21a210c9d'
}

export async function createStarterV4Component(title = '新建课堂学习组件'): Promise<{
  title: string
  summary: string
  tags: string[]
  authoredSource: TeacherComponentAuthoredSource
  bundle: ComponentImport
}> {
  const authoredSource: TeacherComponentAuthoredSource = {
    markup: [
      '<section class="card-board">',
      '  <header class="board-head">',
      '    <h2 id="board-title">观点与依据梳理</h2>',
      '    <button id="add-card" class="primary" type="button">添加卡片</button>',
      '  </header>',
      '  <p id="material-preview" class="board-hint">请先在右侧课堂材料区阅读背景材料。</p>',
      '  <ul id="card-list" class="card-list"></ul>',
      '</section>',
    ].join('\n'),
    css: [
      '.card-board { max-width: 680px; margin-inline: auto; }',
      '.board-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; }',
      '.board-hint { color: var(--muted); margin: 8px 0 20px; }',
      '.card-list { display: grid; gap: 16px; padding: 0; list-style: none; }',
      '.card-item { display: grid; gap: 8px; border-top: 1px solid var(--line); padding-block: 12px; }',
      '.card-item textarea { width: 100%; }',
    ].join('\n'),
    script: [
      'let state = { cards: [] };',
      'const list = document.getElementById("card-list");',
      'const add = document.getElementById("add-card");',
      'function append(card) {',
      '  const row = document.createElement("li"); row.className = "card-item";',
      '  const position = list.children.length + 1;',
      '  const heading = document.createElement("label"); heading.textContent = "观点 " + position;',
      '  const title = document.createElement("input"); title.id = "title-" + card.id; heading.htmlFor = title.id;',
      '  title.value = card.title; title.maxLength = 160; title.placeholder = "写下你的观点";',
      '  title.addEventListener("input", () => { card.title = title.value; window.courseWork.save(state); });',
      '  const label = document.createElement("label"); label.textContent = "支持观点 " + position + " 的依据";',
      '  const note = document.createElement("textarea"); note.id = "note-" + card.id; label.htmlFor = note.id;',
      '  note.value = card.note; note.maxLength = 500; note.placeholder = "写下支持这个观点的原文或理由";',
      '  note.addEventListener("input", () => { card.note = note.value; window.courseWork.save(state); });',
      '  row.append(heading, title, label, note); list.append(row); return title;',
      '}',
      'function materials(items) {',
      '  document.getElementById("material-preview").textContent = items?.length ? "关联材料：" + items.map(m => m.title).join("、") : "添加观点卡，记录你的依据。";',
      '}',
      'window.addEventListener("coursehostcontext", () => materials(window.courseWork.materials));',
      'window.courseWork.onRestore((saved, ctx) => {',
      '  state = saved && Array.isArray(saved.cards) ? saved : { cards: [] };',
      '  list.replaceChildren(); state.cards.forEach(append); add.disabled = state.cards.length >= 24;',
      '  materials(ctx?.materials ?? window.courseWork.materials);',
      '});',
      'add.addEventListener("click", () => {',
      '  if (state.cards.length >= 24) return;',
      '  const number = state.cards.length + 1;',
      '  const card = { id: "c-" + number, title: "观点 " + number, note: "" };',
      '  state.cards.push(card); append(card).focus(); add.disabled = number >= 24; window.courseWork.save(state);',
      '});',
    ].join('\n'),
    work: {
      shape: {
        type: 'object',
        properties: {
          cards: {
            type: 'array',
            maxItems: 24,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', maxLength: 64 },
                title: { type: 'string', maxLength: 160 },
                note: { type: 'string', maxLength: 500 },
              },
            },
          },
        },
      },
      initial: { cards: [] },
    },
  }

  const semanticReferences: ComponentSemanticReference[] = [{
    kind: 'state-objects',
    typeId: 'component-state-objects',
    version: 1,
    origin: 'state',
    listPath: 'cards',
    idField: 'id',
    titleField: 'title',
    summaryFields: ['note'],
  }]
  const agentInterface: ComponentAgentInterface = {
    version: 1,
    stateViews: [{
      viewId: 'cards-view',
      description: '读取学生整理的观点与依据卡片',
      fields: [
        { path: 'cards[].title', meaning: '卡片标题', maxChars: 160 },
        { path: 'cards[].note', meaning: '学生记录的依据说明', maxChars: 500 },
      ],
    }],
    agentGuidance: {
      summary: '展示学生围绕课堂材料整理的观点卡片。',
      nonClaims: ['卡片结构仅记录学生草稿思路，不代表最终评分判定。'],
    },
  }
  const summary = '基于课堂阅读材料整理观点与依据卡片的起步模板。'
  const tags = ['共创起步', '观点整理']
  const bundle = await buildAuthoredV4Bundle({
    title,
    summary,
    tags,
    authoredSource,
    semanticReferences,
    agentInterface,
    selfTest: {
      selfTestVersion: 1,
      kind: 'state-roundtrip',
      checks: [
        { checkId: 'valid-cards', description: '接受合法卡片列表', sampleState: { cards: [{ id: '1', title: '核心论点', note: '材料第二段' }] }, expectValid: true },
        { checkId: 'invalid-cards', description: '拒绝非数组状态', sampleState: { cards: 'bad' }, expectValid: false },
      ],
    },
  })
  return { title, summary, tags, authoredSource, bundle }
}

export function downloadComponentJson(bundle: ComponentImport, filename?: string) {
  const safeName = (filename || bundle.manifest.title || 'component').replace(/[\\/:*?"<>|]/g, '-')
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeName}-v${bundle.manifest.version}.component.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export class TeacherComponentLibraryClient {
  private pending = new Map<string, string>()

  constructor(readonly subject: SessionSubject) {}

  async request<T>(command: object): Promise<T> {
    const { identity, spaceKey, namespace } = this.subject
    return await learningSubjectRequest(
      identity,
      spaceKey,
      namespace,
      'teacher-component-library',
      command,
      'action' in command && ['validate', 'publishVersion', 'importPackage', 'extractFromArtifact'].includes(String(command.action)) ? 90000 : 30000,
      undefined,
      true,
    ) as T
  }

  async mutate<T>(command: object): Promise<T> {
    const key = JSON.stringify(command)
    const requestId = this.pending.get(key) ?? crypto.randomUUID()
    this.pending.set(key, requestId)
    const value = await this.request<T>({ ...command, requestId })
    this.pending.delete(key)
    return value
  }

  async list(filter?: {
    status?: 'all' | TeacherComponentStatus
    query?: string
    capabilityLevel?: TeacherComponentCapabilityLevel
  }): Promise<TeacherComponentLibraryList> {
    return teacherComponentLibraryListSchema.parse(await this.request({ action: 'list', ...filter }))
  }

  async read(componentId: string, version?: number): Promise<TeacherComponentDetail> {
    return teacherComponentDetailSchema.parse(await this.request({ action: 'read', componentId, ...(version ? { version } : {}) }))
  }

  async exportVersion(componentId: string, version?: number): Promise<ComponentImport> {
    return componentImportSchema.parse(await this.request({ action: 'exportVersion', componentId, ...(version ? { version } : {}) }))
  }

  async validate(bundle: unknown, authoredSource?: TeacherComponentAuthoredSource, checks?: TeacherComponentDraftMetadata['checks']): Promise<ComponentValidationReport> {
    return componentValidationReportSchema.parse(await this.request({
      action: 'validate',
      bundle,
      ...(checks?.length ? { checks } : {}),
      ...(authoredSource ? { authoredSource } : {}),
    }))
  }

  async createDraft(input: {
    origin?: 'authored' | 'imported' | 'forked'
    title: string
    summary?: string
    tags?: string[]
    authoredSource?: TeacherComponentAuthoredSource
    bundle: ComponentImport
    metadata?: TeacherComponentDraftMetadata
  }): Promise<TeacherComponentDetail> {
    return teacherComponentDetailSchema.parse(await this.mutate({
      action: 'createDraft',
      origin: input.origin ?? 'authored',
      title: input.title,
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.tags ? { tags: input.tags } : {}),
      ...(input.authoredSource ? { authoredSource: input.authoredSource } : {}),
      bundle: input.bundle,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    }))
  }

  async saveDraft(input: {
    componentId: string
    draftId: string
    title?: string
    summary?: string
    tags?: string[]
    authoredSource?: TeacherComponentAuthoredSource
    bundle: ComponentImport
    metadata?: TeacherComponentDraftMetadata
  }): Promise<TeacherComponentDetail> {
    return teacherComponentDetailSchema.parse(await this.mutate({ action: 'saveDraft', ...input }))
  }

  async publishVersion(componentId: string, draftId: string): Promise<TeacherComponentDetail> {
    return teacherComponentDetailSchema.parse(await this.mutate({ action: 'publishVersion', componentId, draftId }))
  }

  async importPackage(input: {
    bundle: ComponentImport
    summary?: string
    tags?: string[]
    publishImmediately?: boolean
  }): Promise<TeacherComponentDetail> {
    return teacherComponentDetailSchema.parse(await this.mutate({ action: 'importPackage', ...input }))
  }

  async forkVersion(sourceComponentId: string, sourceVersion: number, title?: string): Promise<TeacherComponentDetail> {
    return teacherComponentDetailSchema.parse(await this.mutate({
      action: 'forkVersion',
      sourceComponentId,
      sourceVersion,
      ...(title ? { title } : {}),
    }))
  }

  async deleteComponent(componentId: string): Promise<void> {
    await this.mutate({ action: 'delete', componentId })
  }

  async archive(componentId: string, archived: boolean): Promise<TeacherComponentDetail> {
    return teacherComponentDetailSchema.parse(await this.mutate({ action: 'archive', componentId, archived }))
  }

  async listApprovedDependencies(): Promise<ApprovedComponentDependency[]> {
    const res = await this.request<unknown[]>({ action: 'listApprovedDependencies' })
    return res.map(item => approvedComponentDependencySchema.parse(item))
  }

  async listExtractableArtifacts(): Promise<ExtractableArtifactSummary[]> {
    const res = await this.request<unknown[]>({ action: 'listExtractableArtifacts' })
    return res.map(item => extractableArtifactSummarySchema.parse(item))
  }

  async extractFromArtifact(input: {
    artifactId?: string
    revisionId?: string
    payload?: unknown
    title?: string
    summary?: string
    tags?: string[]
  }): Promise<TeacherComponentDetail> {
    return teacherComponentDetailSchema.parse(await this.mutate({ action: 'extractFromArtifact', ...input }))
  }

  async listTaskUsages(componentId: string): Promise<ComponentTaskUsage[]> {
    const res = await this.request<unknown[]>({ action: 'listTaskUsages', componentId })
    return res.map(item => componentTaskUsageSchema.parse(item))
  }

  async syncTaskDrafts(componentId: string, targetVersion: number, draftIds: string[]): Promise<ComponentTaskSyncResult> {
    return componentTaskSyncResultSchema.parse(await this.mutate({
      action: 'syncTaskDrafts',
      componentId,
      targetVersion,
      draftIds,
    }))
  }

  async simulateAgent(input: ComponentAgentDryRunInput): Promise<ComponentAgentDryRunTrace> {
    return componentAgentDryRunTraceSchema.parse(await this.request({
      action: 'simulateAgent',
      ...input,
    }))
  }

  async readPreparationDiagnostics(componentId: string, version?: number): Promise<ComponentPreparationDiagnosticsSummary> {
    return componentPreparationDiagnosticsSummarySchema.parse(await this.request({
      action: 'readPreparationDiagnostics',
      componentId,
      ...(version !== undefined ? { version } : {}),
    }))
  }
}
