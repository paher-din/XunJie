import { componentSource, useSemanticSource } from '../components/workspace/references/SemanticSource'
import type { ReferenceSnapshot, LocateResult } from '../components/workspace/references/model'
import { teachingArtifactText } from '@xunjie/contracts/teaching-artifacts-reference'
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useToastFeedback } from '@xunjie/ui/feedback'
import { componentBundleSchema, componentHostMessageSchema, componentStateName, componentInitializeSchema, componentPreparationMessageSchema,
  componentPreparationReplySchema, componentReply, manifestDependencies, type ComponentBinding, type ComponentImport } from '@xunjie/contracts/components'
import { z } from 'zod'
import titleFontUrl from '@xunjie/ui/assets/fonts/lxgw-wenkai-regular.woff2?url'
import type { LearningActivity, WorkFile } from '@xunjie/contracts/learning-data'
import { ActivitySessionContext } from '../product/ActivitySession'
import { learningRequest, learningSubjectRequest } from '../product/learningTransport'
import { teacherActivityPackageSchema } from '@xunjie/contracts/teacher-agent'
import { componentPreparation, componentViewUrl, requiresPreparation, type PreparationSnapshot } from '../component-preparation/preparation'
import { observeExecutionDevice } from '../tool-execution/device'
import { componentError, createComponentBridge } from './bridge'
import { ComponentInteractions } from './interactions'
import type { ReliableWorkspace, WorkspaceState } from '../reliable-workspace'
import './components.css'

const hash = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))].map(x => x.toString(16).padStart(2, '0')).join('')

type TitleFont = { base64: string; sha256: string }
let titleFontRequest: Promise<TitleFont> | undefined
function loadTitleFont() {
  return titleFontRequest ??= (async () => {
    const response = await fetch(titleFontUrl)
    if (!response.ok) throw new Error('resource-unavailable')
    const bytes = new Uint8Array(await response.arrayBuffer())
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return { base64: btoa(binary), sha256: await hash(bytes) }
  })().catch(error => { titleFontRequest = undefined; throw error })
}

const reasonText: Record<string, string> = {
  'resource-missing': '依赖资源暂时取不到', 'resource-corrupt': '依赖资源校验未通过',
  'dependency-version-mismatch': '依赖版本与清单不符', 'dependency-load-failed': '依赖未能在组件中加载',
  'device-feature-missing': '当前浏览器缺少必需能力', 'protocol-unsupported': '当前产品未实现该准备协议',
  'budget-exceeded': '依赖超出组件声明的预算', 'storage-unavailable': '浏览器准备存储不可用',
  'permission-pending': '等待确认浏览器权限', 'self-test-failed': '组件自检未通过',
  'self-test-interrupted': '自检被中断，结果未知', 'self-test-mismatch': '自检结果与固定预期不符',
  'outcome-unknown': '准备结果未知', unsupported: '当前设备不支持该组件依赖',
}
const capabilityText: Record<string, string> = { 'workspace.read': '读取标注', 'workspace.change': '保存标注', 'material.highlight': '原文高亮' }
const stageText: Record<string, string> = {
  resolve: '解析组件声明', identity: '登记准备身份', detect: '检查浏览器能力', fetch: '取得依赖资源',
  verify: '校验依赖摘要', load: '加载依赖', 'self-test': '在独立实例自检', persist: '保存检查结果', activate: '启用已验证环境',
}
const describe = (reason: string) => reasonText[reason] ?? '准备未完成'

function createLocalPreviewWorkspace(
  key: string,
  onStateChange?: (content: unknown) => void,
): ReliableWorkspace {
  let state: WorkspaceState = { files: [], ready: true, error: '', conflictReady: true, editorEpoch: 0 }
  const listeners = new Set<() => void>()
  const ops = new Map<string, { inputDigest: string; receipt: unknown }>()
  const emit = () => { for (const fn of listeners) fn() }
  const notifyState = (files: WorkFile[]) => {
    const file = files.find(item => item.mediaType === 'application/vnd.xunjie.component-state+json')
    if (!file || !onStateChange) return
    try {
      const parsed = JSON.parse(file.value) as { content?: unknown }
      onStateChange(parsed.content)
    } catch { /* ignore malformed preview state */ }
  }
  const shim = {
    key,
    snapshot: () => state,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    isReadOnly: () => false,
    accessDenied: () => false,
    leave: async () => {},
    trackInput: <T,>(promise: Promise<T>) => promise,
    retainInput: async <T,>(_k: string, input: T, write: (v: T) => Promise<unknown>) => { await write(input) },
    retainConflict: (files: WorkFile[]) => { state = { ...state, files: structuredClone(files) }; emit() },
    change: (files: WorkFile[]) => {
      state = { ...state, files: structuredClone(files), editorEpoch: state.editorEpoch + 1 }
      notifyState(state.files)
      emit()
    },
    applyOperation: async (
      operation: { scope: string; operationId: string; inputDigest: string; contentId: string },
      apply: () => void,
    ) => {
      const opKey = `${operation.scope}:${operation.operationId}`
      const existing = ops.get(opKey)
      if (existing) {
        if (existing.inputDigest !== operation.inputDigest) throw new Error('conflict')
        return existing.receipt
      }
      apply()
      const contentId = state.files.find(item => item.mediaType === 'application/vnd.xunjie.component-state+json')?.contentId ?? null
      const receipt = {
        inputDigest: operation.inputDigest,
        confirmation: 'local-protected' as const,
        contentId,
        requestedContentId: operation.contentId,
        superseded: contentId !== operation.contentId,
      }
      ops.set(opKey, { inputDigest: operation.inputDigest, receipt })
      return receipt
    },
  }
  return shim as unknown as ReliableWorkspace
}

/** Imported code has an opaque origin, no credentials or direct resource URLs, and a fixed bounded capability. */
export function ComponentView({ activity, binding, spaceKey, namespace, authorized, localBundle, localMaterials, onLocalStateChange, onLocalReferenceSelect }: {
  activity: LearningActivity; binding: ComponentBinding; spaceKey: string; namespace: string; authorized: boolean
  localBundle?: ComponentImport
  localMaterials?: { title: string; text: string }[]
  onLocalStateChange?: (content: unknown) => void
  onLocalReferenceSelect?: (selection: unknown) => void
}) {
  const session = useContext(ActivitySessionContext)
  if (!session && !localBundle) throw new Error('ActivitySessionContext is required')
  const localStateChangeRef = useRef(onLocalStateChange)
  localStateChangeRef.current = onLocalStateChange
  const localReferenceRef = useRef(onLocalReferenceSelect)
  localReferenceRef.current = onLocalReferenceSelect
  const previewWorkspace = useMemo(
    () => (session ? null : createLocalPreviewWorkspace(`designer-preview:${activity.activityId}:${binding.key}`, content => localStateChangeRef.current?.(content))),
    [session, activity.activityId, binding.key],
  )
  const previewInteractions = useMemo(() => new ComponentInteractions(), [])
  const workspace = session?.workspace ?? previewWorkspace!
  const execution = session?.execution
  const interactions = session?.interactions ?? previewInteractions
  const readOnly = workspace.isReadOnly()
  const frame = useRef<HTMLIFrameElement>(null)
  const work = useSyncExternalStore(workspace.subscribe, workspace.snapshot)
  const stateFile = work.files.find(file => file.name === componentStateName(binding.key))
  let stateContent: unknown
  try { stateContent = JSON.parse(stateFile?.value ?? '{}').content } catch { stateContent = null }
  const locateReference = useRef<(reference: ReferenceSnapshot) => Promise<LocateResult>>(async () => ({ ok: false, reason: '组件当前无法定位，副本仍保留。' }))
  const openTextsRef = useRef<string[]>([])
  const semanticContext = useMemo(() => (
    binding.definition.manifest.formatVersion === 4
      ? {
        declarations: binding.definition.manifest.semanticReferences ?? [],
        openTexts: openTextsRef.current,
      }
      : undefined
  ), [binding.definition.manifest])
  const selectReference = useSemanticSource({ source: stateFile && authorized ? componentSource(activity, binding, stateFile.objectId, stateFile.contentId) : null,
    title: binding.configuration.title, content: stateContent,
    ...(semanticContext ? { semanticContext } : {}),
    ...(stateFile ? { basis: stateFile as import('@xunjie/contracts/question-drafts').QuestionWorkBasis } : {}),
    locate: reference => locateReference.current(reference) })
  const selection = useRef(selectReference); selection.current = selectReference

  const loaded = useRef<() => void>(() => {})
  const [document, setDocument] = useState<{ src: string; key: number } | null>(null)
  const documentRevision = useRef(0)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [preparation, setPreparation] = useState<PreparationSnapshot | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [retryIssue, setRetryIssue] = useState('')
  useToastFeedback(retryIssue)
  // One identity per mounted view: a retry continues the original preparation instead of minting a second one.
  const requestId = useRef(crypto.randomUUID())
  const preparationId = useRef<string | null>(null)
  const requestScope = useRef('')
  const allowed = useRef(authorized)
  allowed.current = authorized
  const prepared = requiresPreparation(binding) && !readOnly && !localBundle
  // The plan the activity was opened with, not the current release: an opening activity keeps the
  // arrangement the teacher reviewed even after a newer release exists.
  const plan = activity.course?.executionPlan
  const waitingForWork = binding.definition.manifest.requiredCapabilities.some(value => value === 'workspace.read') && !work.ready
  useEffect(() => {
    if (waitingForWork) return
    let live = true
    const target = { activity, binding, spaceKey, namespace }
    const scope = prepared ? componentPreparation.scopeKey(target) : `${namespace}:${activity.activityId}:${binding.key}`
    if (requestScope.current !== scope) {
      requestScope.current = scope; requestId.current = crypto.randomUUID(); preparationId.current = null
      setPreparation(null)
    }
    const materials: { title: string; text: string }[] = []
    let titleFont: TitleFont | undefined
    let bridge: ReturnType<typeof createComponentBridge> | undefined
    let port: MessagePort | undefined
    let handshakeTimer: ReturnType<typeof setTimeout> | undefined
    let dependencyTimer: ReturnType<typeof setTimeout> | undefined
    let dependencyRequestId: string | undefined
    let dependencies: { dependencyId: string; scriptBase64: string }[] = []
    let inlineHtml: string | undefined
    let previewDelivered = false
    const unsubscribe = prepared ? componentPreparation.subscribe(componentPreparation.scopeKey(target),
      snapshot => { if (live) setPreparation(snapshot) }) : () => {}
    const initialize = () => {
      if (!live || !bridge || !port) return
      const root = window.document.documentElement
      const styles = getComputedStyle(root)
      const aliases: Record<string, string> = { canvas: 'paper', hover: 'hover-bg', chip: 'chip-bg', 'on-solid': 'on-primary' }
      const theme = {
        ...Object.fromEntries(['canvas', 'ink', 'ink-soft', 'muted', 'line', 'line-strong', 'hover', 'chip', 'primary', 'on-solid', 'accent', 'accent-deep', 'raised', 'faint', 'focus-ring']
          .map(key => [key, styles.getPropertyValue('--' + (aliases[key] ?? key)).trim()])),
        'theme-mode': root.dataset.theme === 'dark' ? 'dark' : 'light',
      }
      return componentInitializeSchema.parse({ hostApiVersion: 1, connectionId: bridge.connectionId, instanceId: bridge.instanceId,
        messageId: crypto.randomUUID(), method: 'host.initialize',
        payload: { binding, theme, materials, ...(prepared ? {} : { titleFont }), readOnly: readOnly || !allowed.current,
          ...(prepared ? { preparation: { preparationProtocolVersion: 1, mode: 'production' as const } } : {}) } })
    }
    const failDependency = () => setPreparation(snapshot => snapshot && { ...snapshot,
      reason: 'dependency-load-failed', status: 'repairable', capabilities: snapshot.capabilities.map(item => {
        const manifest = binding.definition.manifest
        const capDeps = manifest.formatVersion === 2
          ? manifest.environment.capabilityDependencies
          : manifest.formatVersion === 4
            ? (manifest.environment?.capabilityDependencies ?? [])
            : []
        const needsDependency = capDeps
          .some(declaration => declaration.capability === item.capability && declaration.dependencyIds.length > 0)
        return needsDependency ? { ...item, availability: 'unavailable', verification: 'failed', reason: 'dependency-load-failed' } : item
      }) })
    const locations = new Map<string, (located: boolean) => void>()
    const retire = () => { for (const settle of locations.values()) settle(false); locations.clear(); bridge?.close(); port?.close(); clearTimeout(handshakeTimer); clearTimeout(dependencyTimer); dependencyRequestId = undefined }
    let previewReadyListener: ((event: MessageEvent) => void) | null = null
    let previewReadyTimer: ReturnType<typeof setTimeout> | undefined
    const stopPreviewReady = () => {
      if (previewReadyListener) window.removeEventListener('message', previewReadyListener)
      previewReadyListener = null
      clearTimeout(previewReadyTimer)
      previewReadyTimer = undefined
    }
    const connectHost = () => {
      if (!live || !frame.current?.contentWindow) return
      stopPreviewReady()
      retire()
      const mount = createComponentBridge(workspace, activity.activityId, binding,
        () => live && allowed.current && !workspace.accessDenied(),
        execution ? { controller: execution, canRun: () => live && allowed.current && !readOnly && !workspace.accessDenied() && authorized } : undefined,
        event => interactions.accept({ instanceId: mount.instanceId, connectionId: mount.connectionId, event }), {
          select: async ({ expectedContentId, ...requested }, assertCurrent) => {
            await workspace.leave(); assertCurrent()
            if (workspace.snapshot().files.find(file => file.name === componentStateName(binding.key))?.contentId !== expectedContentId) throw new Error('conflict')
            if (localBundle) {
              localReferenceRef.current?.(requested)
              return { selected: true as const }
            }
            return selection.current({ kind: 'semantic', formatVersion: 1, ...requested, start: 0, end: 1 }, () => frame.current?.getBoundingClientRect() ?? null)
          },
          locate: async (reference, assertCurrent) => {
            assertCurrent()
            const current = workspace.snapshot().files.find(file => file.name === componentStateName(binding.key))
            return { located: !!current && JSON.stringify(reference.source) === JSON.stringify(componentSource(activity, binding, current.objectId, current.contentId)) }
          },
        }, plan ? { plan, device: observeExecutionDevice(),
          // This page has observed no eligible school node. Unobserved is reported as "not available",
          // which never turns a run that could start here into a run somewhere else.
          remoteAvailable: false } : undefined, readOnly)
      const channel = new MessageChannel()
      bridge = mount; port = channel.port1
      locateReference.current = reference => new Promise(resolve => {
        if (!live || bridge !== mount || !allowed.current || workspace.accessDenied()) { resolve({ ok: false, reason: '组件当前不可用，副本仍保留。' }); return }
        const messageId = crypto.randomUUID()
        const timer = setTimeout(() => { locations.delete(messageId); resolve({ ok: false, reason: '组件定位不可用，副本仍保留。' }) }, 3000)
        locations.set(messageId, located => { clearTimeout(timer); resolve(located ? { ok: true } : { ok: false, reason: '来源已变化或不可用，副本仍保留。' }) })
        channel.port1.postMessage({ hostApiVersion: 1, connectionId: mount.connectionId, instanceId: mount.instanceId,
          messageId, method: 'reference.locate', payload: { source: reference.source, range: { ...reference.range, kind: reference.kind } } })
      })
      setReady(false); setError('')
      // A port is bound to this document, unlike the WindowProxy, which survives iframe navigation.
      channel.port1.onmessage = async (event: MessageEvent) => {
        if (!live || bridge !== mount) return
        const raw = event.data
        if (raw?.replyTo && locations.has(raw.replyTo)) {
          const reply = componentHostMessageSchema.safeParse(raw)
          if (reply.success && raw.connectionId === mount.connectionId && raw.instanceId === mount.instanceId && raw.method === 'reference.locate') {
            locations.get(raw.replyTo)?.(raw.payload?.located === true); locations.delete(raw.replyTo)
          }
          return
        }
        if (!raw || typeof raw !== 'object') return
        if ((raw as { preparationProtocolVersion?: unknown }).preparationProtocolVersion === 1) {
          // The component reports what the delivered bytes really defined; a failure costs only the gated capability.
          const reply = componentPreparationReplySchema.safeParse(raw)
          if (!reply.success || reply.data.connectionId !== mount.connectionId || reply.data.instanceId !== mount.instanceId
            || reply.data.replyTo !== dependencyRequestId) return
          clearTimeout(dependencyTimer); dependencyRequestId = undefined
          const observation = reply.data.observation
          const manifest = binding.definition.manifest
          const selfTestSteps = manifest.formatVersion === 2
            ? manifest.selfTest.steps
            : manifest.formatVersion === 4 && manifest.selfTest && 'steps' in manifest.selfTest
              ? manifest.selfTest.steps
              : []
          if (reply.data.error || observation?.kind !== 'loaded'
            || !dependencies.every(dependency => observation.loaded.some(item => item.dependencyId === dependency.dependencyId))
            || !selfTestSteps.every(step => step.kind !== 'dependency-loads'
              || step.dependencyIds.every(id => observation.loaded.some(item => item.dependencyId === id && item.globals.includes(step.expect.globalName))))) failDependency()
          return
        }
        if (!z.uuid().safeParse(raw.messageId).success) return
        const request = { messageId: raw.messageId, method: typeof raw.method === 'string' && raw.method.length > 0 && raw.method.length <= 80 ? raw.method : 'component.invalid' }
        try {
          const payload = await mount.handle(raw)
          if (!live || bridge !== mount) return
          if (raw.method === 'component.ready') {
            clearTimeout(handshakeTimer); setReady(true)
            // Sent only after the view initialized, so the component never receives bytes before its connection.
            if (dependencies.length) {
              try {
                dependencyRequestId = crypto.randomUUID()
                const message = componentPreparationMessageSchema.parse({
                  preparationProtocolVersion: 1, connectionId: mount.connectionId, instanceId: mount.instanceId,
                  messageId: dependencyRequestId, request: { method: 'preparation.load', payload: { dependencies } } })
                const manifest = binding.definition.manifest
                const msgBudget = manifest.formatVersion === 2
                  ? manifest.budget.messageBytes
                  : manifest.formatVersion === 4 ? manifest.budget?.messageBytes : undefined
                if (msgBudget && new TextEncoder().encode(JSON.stringify(message)).byteLength > msgBudget)
                  throw new Error('budget-exceeded')
                channel.port1.postMessage(message)
                const selfTestTimeout = manifest.formatVersion === 2
                  ? manifest.budget.selfTestTimeoutMs
                  : manifest.formatVersion === 4 ? (manifest.budget?.selfTestTimeoutMs ?? 10000) : 10000
                dependencyTimer = setTimeout(() => {
                  if (live && bridge === mount) { dependencyRequestId = undefined; failDependency() }
                }, selfTestTimeout)
              } catch {
                // Never degrade silently: a delivery that cannot be built is a failed capability, not a passing one.
                dependencyRequestId = undefined; failDependency()
              }
            }
          }
          channel.port1.postMessage(componentReply(mount, request, { payload }, crypto.randomUUID()))
        } catch (failure) {
          if (!live || bridge !== mount) return
          channel.port1.postMessage(componentReply(mount, request, { error: componentError(failure) }, crypto.randomUUID()))
        }
      }
      frame.current.contentWindow.postMessage(initialize(), '*', [channel.port2])
      handshakeTimer = setTimeout(() => {
        if (live && bridge === mount) { retire(); setError('组件未能完成连接。已有作品仍保留，请切换回「作品」核对后重新打开。') }
      }, 10000)
    }
    loaded.current = () => {
      if (!live || !frame.current?.contentWindow) return
      if (inlineHtml === undefined) { connectHost(); return }
      if (previewDelivered) return
      previewDelivered = true
      const target = frame.current.contentWindow
      // document.open replaces the preview document and neuters a port already queued for it.
      // Wait until that document says it is listening, then transfer the port.
      previewReadyListener = (event: MessageEvent) => {
        if (event.source !== target || event.data?.kind !== 'xunjie-file-preview-ready') return
        connectHost()
      }
      window.addEventListener('message', previewReadyListener)
      previewReadyTimer = setTimeout(() => {
        if (!live) return
        stopPreviewReady()
        setError('组件未能完成连接。已有作品仍保留，请切换回「作品」核对后重新打开。')
      }, 10000)
      target.postMessage({ kind: 'xunjie-file-preview', html: inlineHtml }, '*')
    }
    const observer = new MutationObserver(() => { const message = initialize(); if (message) port?.postMessage(message) })
    observer.observe(window.document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    setDocument(null); setError(''); setReady(false)
    void (async () => {
      if (!prepared) titleFont = await (localBundle ? loadTitleFont().catch(() => undefined) : loadTitleFont())
      const preview = localBundle ? undefined : activity.lessonPreview
      const manifest = binding.definition.manifest
      const draftPackage = preview && teacherActivityPackageSchema.parse(await learningSubjectRequest(activity.identity, spaceKey, namespace,
        'teacher-task-design', { courseId: preview.courseId, command: { action: 'readActivityComponent', tool: {
          key: binding.key, ...binding.configuration, componentId: manifest.componentId, version: manifest.version, sha256: manifest.entry.sha256,
          sourceReleaseId: preview.sourceReleases[binding.key],
        } } }, 30000, undefined, true))
      const bundle = localBundle
        ? { definition: { manifest: localBundle.manifest, digest: binding.definition.digest }, contentBase64: localBundle.contentBase64 }
        : draftPackage ? { definition: { manifest: draftPackage.manifest, digest: binding.definition.digest }, contentBase64: draftPackage.contentBase64 }
        : componentBundleSchema.parse(await learningRequest(activity, spaceKey, namespace, `releases/${activity.course!.releaseId}/components/${binding.key}`))
      const text = new TextEncoder().encode(JSON.stringify(bundle.definition.manifest))
      if (!localBundle && (bundle.definition.digest !== binding.definition.digest || await hash(text) !== binding.definition.digest)) throw new Error('组件版本校验未通过。')
      const bytes = Uint8Array.from(atob(bundle.contentBase64), value => value.charCodeAt(0))
      if (bytes.length !== binding.definition.manifest.entry.byteLength || await hash(bytes) !== binding.definition.manifest.entry.sha256) throw new Error('组件资源校验未通过。')
      const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (localMaterials) {
        materials.push(...localMaterials)
      } else if (activity.course) {
        for (const id of binding.materialIds) {
          const material = await learningRequest(activity, spaceKey, namespace, `releases/${activity.course.releaseId}/materials/${id}`) as { title: string; contentBase64: string; sha256: string }
          const expected = activity.course.materials.find(item => item.materialId === id)
          const content = Uint8Array.from(atob(material.contentBase64), char => char.charCodeAt(0))
          if (!expected || content.length !== expected.byteLength || await hash(content) !== expected.sha256) throw new Error('resource-unavailable')
          materials.push({ title: expected.title, text: new TextDecoder('utf-8', { fatal: true }).decode(content) })
        }
      }
      if (localBundle && localBundle.dependencies?.length) {
        const depsByResId = new Map(localBundle.dependencies.map(item => [item.resourceId, item.contentBase64]))
        dependencies = manifestDependencies(manifest).flatMap(dep => {
          const scriptBase64 = depsByResId.get(dep.resourceId)
          return scriptBase64 ? [{ dependencyId: dep.dependencyId, scriptBase64 }] : []
        })
      }
      openTextsRef.current.splice(0, openTextsRef.current.length, teachingArtifactText(html), ...materials.map(item => item.text))
      if (prepared) {
        try {
          const result = attempt > 0 && preparationId.current
            ? await componentPreparation.resume(target, preparationId.current, requestId.current)
            : await componentPreparation.prepare(target, requestId.current)
          if (!live) return
          preparationId.current = result.preparationId
          setPreparation(result.snapshot)
          // Without an activated environment nothing mounts: a failed new version never runs in place of the old one.
          if (!result.snapshot.environmentId) return
          dependencies = await componentPreparation.dependencies(target)
        } catch {
          // Preparation could not even record its identity, so there is no snapshot to render: name the real blocker.
          if (live) setError('组件依赖准备未能开始：浏览器准备存储不可用。已有标注仍保留，可在「作品」中读取或导出后重试。')
          return
        }
      }
      if (live) {
        inlineHtml = preview || localBundle ? html : undefined
        previewDelivered = false
        setDocument({ src: preview || localBundle ? '/file-preview-frame.html' : componentViewUrl(target), key: ++documentRevision.current })
      }
    })().catch(failure => {
      if (!live) return
      setError(failure instanceof Error && failure.message.startsWith('组件') ? failure.message
        : '组件暂时无法打开。已有作品仍保留，可在「作品」中读取或导出后重试。')
    })
    return () => { live = false; stopPreviewReady(); retire(); loaded.current = () => {}; observer.disconnect(); unsubscribe() }
  }, [activity, binding, namespace, spaceKey, workspace, execution, interactions, authorized, prepared, attempt, readOnly, waitingForWork, localBundle, localMaterials])
  const blocked = prepared && !!preparation && !preparation.environmentId
  const working = blocked && (preparation.status === 'preparing' || preparation.status === 'unprepared')
  const degraded = prepared && !!preparation?.environmentId
    ? preparation.capabilities.filter(item => item.availability !== 'available') : []
  const retry = () => {
    const scope = requestScope.current
    void workspace.leave().then(() => {
      if (scope !== requestScope.current) return
      setRetryIssue(''); setAttempt(value => value + 1)
    }).catch(() => {
      if (scope === requestScope.current) setRetryIssue('当前标注尚未受到本机保护，暂不能重新装入组件。请保留当前界面，可复制输入后再继续。')
    })
  }
  return <section className="component-view" aria-label={binding.configuration.title}>
    {error ? <p role="alert" className="learning-error">{error}</p> : <>
      {working && <p role="status" className="ws-pane-note">
        正在准备{binding.configuration.title}：{stageText[preparation.stage] ?? preparation.stage}…</p>}
      {blocked && !working && <p role="alert" className="learning-error">
        {describe(preparation.reason)}。已有标注仍保留，可在「作品」中读取或导出。
        <span className="component-view-actions">
          <button type="button" className="ws-btn ghost" onClick={retry}>按原准备身份继续</button>
        </span>
      </p>}
      {degraded.length > 0 && <p role="status" className="component-view-note">
        {degraded.map(item => `${capabilityText[item.capability] ?? item.capability}暂不可用（${describe(item.reason)}）`).join('；')}。其余已可用能力不受影响。
        <button type="button" className="ws-btn ghost" onClick={retry}>按原准备身份继续</button>
      </p>}
      {!ready && !blocked && <p role="status" className="ws-pane-note">正在打开{binding.configuration.title}…</p>}
      {document && <iframe key={document.key} ref={frame} onLoad={() => loaded.current()} title={binding.configuration.title} sandbox="allow-scripts" referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
        src={document.src} />}
    </>}
  </section>
}
