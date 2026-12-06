import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type PointerEvent } from 'react'
import type { CourseMaterial } from '@xunjie/contracts/courses'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { useToastFeedback } from '@xunjie/ui/feedback'
import { Button } from '@xunjie/ui/foundation'
import { Icon, type IconName } from '@xunjie/ui/icons'
import { WorkspaceResourceAdd, WorkspaceResourceAddEmpty, WorkspaceResourceEmpty, WorkspaceResourceLibrary, WorkspaceResourceList, WorkspaceResourceMenu, WorkspaceResourceRow, WorkspaceResourceSkeleton } from '@xunjie/ui/workspace'
import { PDF_LIMITS, pdfDocumentSchema, type PdfDocument, type PdfRegion } from '@xunjie/contracts/pdf-materials'
import { PDF_TEXT_MAX_LENGTH, pdfRegionCopy, pdfRegionSourceSchema, pdfTextSourceSchema } from '@xunjie/contracts/question-drafts'
import { fileSizeLabel } from './file-preview/file-kind'
import { useDelayedFlag } from '../lib/useDelayedFlag'
import { useWorkspaceReferences } from '../components/workspace/references'
import { acknowledgePdfRequest, listPdfRequests, retainCoursePdf, retainPdfUpload, type PdfMaterialRequest } from '../reliable-workspace/pdf-materials'
import { learningRequest, workspaceScope } from './learningTransport'
import { PdfCanvasPage, usePdfPageSizes } from './PdfCanvasPage'
import { usePdfDocument } from './usePdfDocument'
import { renderPdfCropFromDocument } from './pdfCrop'
import { PdfThumbnails } from './PdfThumbnails'
import { useResumeRefresh } from './useViewPolling'
import { buildPdfTwoPageRows, findActivePdfPage, findPdfTwoPageRowIndex } from './pdfScroll'
import { pdfCanSpread, pdfSpreadGap, pdfZoomLimits, pdfZoomStops, type PdfSize, type PdfZoom } from './pdfZoom'
import './PdfMaterials.css'

export type PdfOrigin = 'course' | 'personal'
const documentStates: Record<PdfDocument['state'], string> = {
  received: '原文件已接收，页信息尚未准备完成。请核对并继续原请求。', ready: '可阅读',
  damaged: 'PDF 已损坏，无法读取。请检查原文件后添加有效副本。', encrypted: 'PDF 已加密，请添加解除密码后的副本。',
  limit: `PDF 超出页数或处理限制（最多 ${PDF_LIMITS.pages} 页）。请拆分后添加。`,
  timeout: 'PDF 解析超时，原文件仍保留。请添加简化后的副本。', failed: 'PDF 解析失败，原文件仍保留。请检查文件后添加有效副本。',
}
function failureText(error: unknown) {
  const code = (error as { code?: string })?.code
  if (code === 'forbidden') return '当前活动的访问资格已失效，请恢复原空间登录后核对。'
  if (code === 'missing') return '原文件或记录已不可用，引用图仍保留。'
  if (code === 'identity-conflict') return '原请求身份发生冲突，请核对原服务；不会自动更换请求或文件身份。'
  if (code === 'invalid') return 'PDF 请求未被接受，请核对文件、实际页码或选区。原文件与请求仍保留。'
  if (code === 'maintenance') return '学习服务正在维护，原请求已保留，请稍后核对。'
  if (code || (error instanceof Error && ['TimeoutError', 'AbortError', 'TypeError'].includes(error.name)))
    return '尚未确认原服务结果，已保留原请求。请恢复连接后重试核对。'
  return error instanceof Error ? error.message : 'PDF 操作未完成，请重试。'
}
/** Keep a locally known document visible until the server list catches up. */
function mergePdfDocuments(remote: PdfDocument[], requests: readonly PdfMaterialRequest[]) {
  const merged = new Map(remote.map(document => [document.documentId, document]))
  for (const request of requests) {
    const local = request.document
    if (!local) continue
    const current = merged.get(local.documentId)
    if (!current) { merged.set(local.documentId, local); continue }
    if (!current.removedAt && local.removedAt) merged.set(local.documentId, local)
    else if (current.state !== 'ready' && local.state === 'ready') merged.set(local.documentId, local)
  }
  return [...merged.values()]
}

/** Kept by ActivityPage, so changing/closing a center tab cannot reset pending operations. */
export function usePdfMaterials({ activity, spaceKey, namespace, authorized, reveal }: {
  activity: LearningActivity; spaceKey: string; namespace: string; authorized: boolean; reveal(origin: PdfOrigin): Promise<void>
}) {
  const references = useWorkspaceReferences()
  const scope = workspaceScope(namespace, activity)
  const [documents, setDocuments] = useState<PdfDocument[]>([])
  const [requests, setRequests] = useState<PdfMaterialRequest[]>([])
  const [document, setDocument] = useState<PdfDocument | null>(null)
  const [lastOpenedPersonalId, setLastOpenedPersonalId] = useState<string | null>(null)
  const [pageJump, setPageJump] = useState<{ documentId: string; page: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  useToastFeedback(error)
  useToastFeedback(notice, 'success')
  const alive = useRef(false), operation = useRef(false), listEpoch = useRef(0)
  const current = useRef({ authorized, readOnly: !!references.readOnly, reveal })
  current.current = { authorized, readOnly: !!references.readOnly, reveal }
  const api = useCallback((suffix = '', body?: unknown, signal?: AbortSignal) => learningRequest(activity, spaceKey, namespace,
    `pdf/${activity.activityId}${suffix}`, body, signal), [scope, spaceKey, namespace])
  const loadOriginal = useCallback(async (expected: PdfDocument, signal: AbortSignal) => {
    if (!current.current.authorized || expected.activityId !== activity.activityId)
      throw new Error('当前无法访问 PDF 原件。')
    const value = await api(`/originals/${expected.documentId}`, undefined, signal) as { document?: unknown; dataBase64?: unknown }
    const original = pdfDocumentSchema.parse(value?.document)
    if (original.activityId !== expected.activityId || original.documentId !== expected.documentId
      || original.sha256 !== expected.sha256 || original.byteLength !== expected.byteLength
      || typeof value.dataBase64 !== 'string' || value.dataBase64.length !== Math.ceil(expected.byteLength / 3) * 4)
      throw new Error('PDF 原件与当前文件身份不一致。')
    const bytes = Uint8Array.from(atob(value.dataBase64), char => char.charCodeAt(0))
    if (bytes.length !== expected.byteLength) throw new Error('PDF 原件大小不一致。')
    return bytes
  }, [api, activity.activityId])
  const canWrite = useCallback(() => alive.current && current.current.authorized && !current.current.readOnly, [])
  const adopt = (doc: PdfDocument) => {
    if (doc.activityId !== activity.activityId) throw new Error('PDF 不属于当前活动。')
    if (alive.current) setDocuments(items => [...items.filter(item => item.documentId !== doc.documentId), doc])
    return doc
  }
  const loudLoads = useRef(0), loadedOnce = useRef(false), syncingList = useRef(false), initializing = useRef(true)
  const loadList = useCallback(async (quiet: boolean) => {
    const epoch = ++listEpoch.current
    if (!quiet) { loudLoads.current += 1; setLoading(true) }
    try {
      const local = await listPdfRequests(scope)
      if (alive.current && epoch === listEpoch.current) {
        setRequests(local)
        setDocuments(items => [...items, ...local.flatMap(item => item.document && !items.some(doc => doc.documentId === item.document!.documentId) ? [item.document] : [])])
      }
      if (!current.current.authorized) return
      const value = await api()
      if (!Array.isArray(value)) throw new Error('PDF 列表不完整，请重新读取。')
      const docs = value.map(item => pdfDocumentSchema.parse(item))
      if (docs.some(item => item.activityId !== activity.activityId)) throw new Error('PDF 列表不属于当前活动。')
      if (alive.current && epoch === listEpoch.current) {
        setDocuments(mergePdfDocuments(docs, local)); setError(''); setLoadError(''); loadedOnce.current = true
      }
    } catch (error) {
      if (!alive.current || epoch !== listEpoch.current) return
      const message = failureText(error)
      // A failed background read keeps the last verified list; only a list that never loaded explains itself.
      if (!quiet) { setError(message); setLoadError(message) }
      else if (!loadedOnce.current) setLoadError(message)
    } finally {
      if (!quiet && alive.current) {
        loudLoads.current = Math.max(0, loudLoads.current - 1)
        if (!loudLoads.current) { setLoading(false); initializing.current = false }
      }
    }
  }, [scope, api, activity.activityId])
  const refresh = useCallback(() => loadList(false), [loadList])
  /** Background reconciliation; never runs over an upload, removal or unconfirmed receipt. */
  const sync = useCallback(async () => {
    if (!alive.current || initializing.current || operation.current || loudLoads.current || syncingList.current) return
    syncingList.current = true
    try { await loadList(true) } finally { syncingList.current = false }
  }, [loadList])
  useEffect(() => {
    alive.current = true
    loadedOnce.current = false
    loudLoads.current = 0
    syncingList.current = false
    initializing.current = true
    void refresh()
    return () => { alive.current = false; ++listEpoch.current }
  }, [refresh])
  const previousAuthorized = useRef(authorized)
  useEffect(() => {
    if (authorized && !previousAuthorized.current) void refresh()
    previousAuthorized.current = authorized
  }, [authorized, refresh])

  async function openDocument(doc: PdfDocument, targetPage = 1) {
    if (!alive.current || operation.current) return false
    operation.current = true; setBusy(true)
    try {
      await current.current.reveal(doc.courseSource ? 'course' : 'personal')
      if (!alive.current) return false
      setDocument(doc); setPageJump({ documentId: doc.documentId, page: targetPage })
      setError(''); setNotice('')
      if (!doc.courseSource) setLastOpenedPersonalId(doc.documentId)
      return true
    } catch (error) { if (alive.current) setError(failureText(error)); return false }
    finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  async function receive(record: PdfMaterialRequest, firstReceive = false, targetPage?: number) {
    if (!canWrite() || operation.current) return
    ++listEpoch.current; setLoading(false)
    operation.current = true; setBusy(true); setError(''); setNotice('')
    try {
      let value: unknown
      // Query before replay; an unknown outcome never creates a new upload identity.
      if (!firstReceive) {
        try { value = await api(`/documents/${record.input.documentId}`) }
        catch (error) { if ((error as { code?: string }).code !== 'missing') throw error }
      }
      const prior = value === undefined ? undefined : pdfDocumentSchema.parse(value)
      if (!prior || (prior.state === 'received' && !prior.removedAt)) {
        if (!canWrite()) return
        value = await api(record.kind === 'course' ? '/course' : '', record.input)
      }
      const candidate = pdfDocumentSchema.parse(value)
      if (candidate.activityId !== activity.activityId) throw new Error('PDF 接收结果不属于当前活动。')
      if (record.kind === 'course' && (candidate.sha256 !== activity.course?.materials.find(item => item.materialId === record.input.materialId)?.sha256
        || candidate.courseSource?.releaseId !== activity.course?.releaseId || candidate.courseSource?.materialId !== record.input.materialId))
        throw new Error('课程 PDF 与本活动绑定的发布版本不一致，原请求仍保留。')
      if (record.kind === 'upload' && candidate.courseSource)
        throw new Error('个人 PDF 的接收结果来源不一致，原请求仍保留。')
      const doc = await acknowledgePdfRequest(record, candidate)
      if (!alive.current) return
      const saved = await listPdfRequests(scope)
      if (!alive.current) return
      adopt(doc); setRequests(saved)
      operation.current = false; setBusy(false)
      if (!doc.removedAt) await openDocument(doc, targetPage)
    } catch (error) { if (alive.current) setError(failureText(error)) }
    finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  async function upload(file: File) {
    if (!canWrite() || operation.current) return
    ++listEpoch.current; setLoading(false)
    operation.current = true; setBusy(true); setError('')
    try {
      const record = await retainPdfUpload(scope, file)
      // Navigation may finish while File.arrayBuffer/IndexedDB is pending. Keep its original scope.
      if (!canWrite()) return
      const saved = await listPdfRequests(scope)
      if (!canWrite()) return
      setRequests(saved)
      operation.current = false; setBusy(false)
      await receive(record, true)
    } catch (error) { if (alive.current) setError(failureText(error)) }
    finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  async function remove(doc: PdfDocument) {
    if (!canWrite() || operation.current || doc.courseSource || doc.removedAt) return
    ++listEpoch.current; setLoading(false)
    operation.current = true; setBusy(true); setError(''); setNotice('')
    try {
      const removed = pdfDocumentSchema.parse(await api(`/documents/${doc.documentId}/remove`, { requestId: crypto.randomUUID() }))
      if (removed.activityId !== activity.activityId || removed.documentId !== doc.documentId
        || removed.sha256 !== doc.sha256 || removed.courseSource || !removed.removedAt)
        throw new Error('PDF 移除回执与当前文件不一致，列表会自动重新核对。')
      const record = requests.find(item => item.input.documentId === doc.documentId)
      if (record) {
        // The owner already confirmed removal. Update the browser's fallback copy when available.
        try { await acknowledgePdfRequest(record, removed) } catch { /* The owner's list remains authoritative. */ }
      }
      if (!alive.current) return
      adopt(removed)
      setRequests(items => items.map(item => item.input.documentId === doc.documentId ? { ...item, document: removed } : item))
      setLastOpenedPersonalId(previous => previous === doc.documentId ? null : previous)
      setNotice(`已移除「${doc.name}」。已有引用图仍保留。`)
    } catch (error) {
      if (alive.current) setError(error instanceof Error && !(error.name === 'ZodError' || 'code' in error)
        ? error.message : '尚未确认 PDF 是否已移除，列表会自动重新核对。')
    } finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  async function openCourse(materialId: string, targetPage?: number) {
    if (!canWrite() || operation.current) return false
    const existing = documents.find(doc => doc.courseSource?.releaseId === activity.course?.releaseId && doc.courseSource?.materialId === materialId)
    if (existing && existing.state !== 'received') return openDocument(existing, targetPage)
    ++listEpoch.current; setLoading(false)
    operation.current = true; setBusy(true); setError('')
    try {
      await current.current.reveal('course')
      if (!canWrite()) return false
      const { record, firstReceive } = await retainCoursePdf(scope, materialId, existing)
      if (!canWrite()) return false
      const saved = await listPdfRequests(scope)
      if (!canWrite()) return false
      setRequests(saved)
      operation.current = false; setBusy(false)
      await receive(record, firstReceive, targetPage)
      return true
    } catch (error) { if (alive.current) setError(failureText(error)); return false }
    finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  async function openSearchPage(source: { documentId?: string; materialId?: string; releaseId?: string; sha256?: string }, page: number) {
    if (!canWrite() || operation.current) return { ok: false as const, reason: '请等待读取完成并确认当前空间可用。' }
    let opened = false
    try {
      if (source.releaseId && source.materialId) {
        const course = activity.course, material = course?.materials.find(m => m.materialId === source.materialId)
        if (!course || !material || course.releaseId !== source.releaseId || material.sha256 !== source.sha256)
          return { ok: false as const, reason: '该结果对应的课程材料版本已变化。' }
        opened = await openCourse(source.materialId, page)
      } else if (source.documentId) {
        const doc = pdfDocumentSchema.parse(await api('/documents/' + source.documentId))
        if (!canWrite() || doc.activityId !== activity.activityId || doc.documentId !== source.documentId || doc.sha256 !== source.sha256
          || doc.removedAt || doc.courseSource || page < 1 || page > doc.pageCount) return { ok: false as const, reason: '该版本的个人 PDF 已不可用。' }
        opened = await openDocument(doc, page)
      }
    } catch { /* The reader retains its detailed error; the search result can be retried. */ }
    return opened ? { ok: true as const } : { ok: false as const, reason: '未能打开原页，请稍后重试。' }
  }
  const locate = async (value: unknown) => {
    const region = pdfRegionSourceSchema.safeParse(value)
    const text = pdfTextSourceSchema.safeParse(value)
    const source = region.success ? region.data : text.success ? text.data : null
    if (!source || source.activityId !== activity.activityId)
      return { ok: false as const, reason: 'PDF 引用不属于当前活动，引用内容仍保留。' }
    if (operation.current) return { ok: false as const, reason: '正在处理 PDF，请完成后再定位原引用。' }
    operation.current = true; setBusy(true); setError('')
    const quote = source.kind === 'pdf-text'
    try {
      const doc = pdfDocumentSchema.parse(await api(`/documents/${source.documentId}`))
      if (doc.activityId !== source.activityId || doc.documentId !== source.documentId
        || doc.removedAt || source.page > doc.pageCount)
        return { ok: false as const, reason: quote ? '原文件已移除或页码已变化，引用文字仍保留。' : '原文件已移除或页码已变化，引用图仍保留。' }
      if (!alive.current) return { ok: false as const, reason: '已离开原活动。' }
      await current.current.reveal(doc.courseSource ? 'course' : 'personal')
      if (!alive.current) return { ok: false as const, reason: '已离开原活动。' }
      adopt(doc); setDocument(doc); setPageJump({ documentId: doc.documentId, page: source.page })
      setNotice('')
      if (!doc.courseSource) setLastOpenedPersonalId(doc.documentId)
      return { ok: true as const }
    } catch (error) {
      const reason = failureText(error)
      if (alive.current) setError(reason)
      return { ok: false as const, reason }
    } finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  const latest = useRef({ locate })
  latest.current = { locate }
  const sourceIds = JSON.stringify([...new Set(references.references
    .filter(reference => reference.source?.kind === 'pdf-region' || reference.source?.kind === 'pdf-text')
    .map(reference => reference.sourceId))].sort())
  useEffect(() => {
    const unregister = (JSON.parse(sourceIds) as string[]).map(sourceId => references.register({ sourceId,
      locate: reference => latest.current.locate(reference.source) }))
    return () => unregister.forEach(stop => stop())
  }, [sourceIds, references.register])
  const closeDocument = () => {
    if (operation.current) return
    setDocument(null); setPageJump(null)
  }
  return { documents, requests, document, lastOpenedPersonalId, pageJump, openSearchPage, busy, loading, error, loadError, notice,
    authorized, loadOriginal, writable: authorized && !references.readOnly, draftReady: references.draftReady,
    sync, upload, remove, receive, openCourse, openDocument, locate, closeDocument,
    addPdfCrop: references.addPdfCrop, canAddPdfCrop: !!references.addPdfCrop,
    addPdfText: references.addPdfText, canAddPdfText: !!references.addPdfText, imageSubject: references.imageSubject }
}
export type PdfMaterialsController = ReturnType<typeof usePdfMaterials>

function PendingPdf({ pdf, request, title }: { pdf: PdfMaterialsController; request: PdfMaterialRequest; title: string }) {
  return <div className="pdf-pending">
    <span>{title} · 尚未确认处理结果</span>
    <button type="button" className="ws-btn ghost" disabled={!pdf.writable || pdf.busy}
      onClick={() => void pdf.receive(request)}>核对并继续原请求</button>
  </div>
}

export function PendingCoursePdfs({ pdf, materials }: { pdf: PdfMaterialsController; materials: readonly CourseMaterial[] }) {
  return pdf.requests.map(request => {
    if (request.kind !== 'course' || request.document) return null
    const material = materials.find(item => item.materialId === request.input.materialId)
    return material ? <PendingPdf key={request.key} pdf={pdf} request={request} title={material.title} /> : null
  })
}

export function PersonalPdfLibrary({ pdf, query = '' }: { pdf: PdfMaterialsController; query?: string }) {
  const input = useRef<HTMLInputElement>(null)
  useResumeRefresh(pdf.sync)
  const term = query.trim().toLocaleLowerCase()
  const pending = pdf.requests.filter(item => item.kind === 'upload').filter(item => !item.document)
  const personal = pdf.documents.filter(doc => !doc.courseSource && !doc.removedAt)
  const personalDocuments = personal.filter(doc => !term || doc.name.toLocaleLowerCase().includes(term))
  const empty = personalDocuments.length === 0 && !pdf.loading && !pdf.loadError && pending.length === 0
  // 列表多半在 300ms 内读完：先不铺骨架，真的慢了才出现，并且至少留满 500ms。
  const showListSkeleton = useDelayedFlag(pdf.loading && personalDocuments.length === 0)
  return <WorkspaceResourceLibrary title="个人 PDF" surface="personal" busy={pdf.busy}>
    <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ''; if (file) void pdf.upload(file)
    }} />
    {showListSkeleton
      ? <WorkspaceResourceSkeleton label="正在读取 PDF 列表" />
      : pdf.loading && personalDocuments.length === 0 ? null
        : personalDocuments.length > 0 ? <WorkspaceResourceList label="PDF 列表">
        {!term && <WorkspaceResourceAdd label="添加 PDF" disabled={!pdf.writable || pdf.busy}
          onClick={() => input.current?.click()} />}
        {personalDocuments.map(doc => {
        const current = doc.documentId === pdf.lastOpenedPersonalId
        return <WorkspaceResourceRow key={doc.documentId} name={doc.name}
          detail={doc.state === 'ready' ? `${doc.pageCount} 页${current ? ' · 最近打开' : ''}` : documentStates[doc.state]}
          size={fileSizeLabel(doc.byteLength)} current={current}
          disabled={pdf.busy || !pdf.writable} onOpen={() => void pdf.openDocument(doc)}
          actions={pdf.writable && <WorkspaceResourceMenu name={doc.name} disabled={pdf.busy}
            items={[{ label: '移除', onSelect: () => void pdf.remove(doc) }]} />} />
      })}</WorkspaceResourceList>
        : term ? <WorkspaceResourceEmpty icon="file-pdf"
          title={`没有匹配「${query.trim()}」的 PDF`} description="换个关键词，或清除搜索。" />
        : empty && <WorkspaceResourceAddEmpty label="添加 PDF" disabled={!pdf.writable || pdf.busy}
          onClick={() => input.current?.click()} />}
    {pending.map(item => <PendingPdf key={item.key} pdf={pdf} request={item} title={item.input.name} />)}
    {pdf.busy && <p className="workspace-resource-status" role="status">正在保存或读取 PDF…</p>}
    {pdf.loadError && <p className="workspace-resource-error" role="alert">{pdf.loadError}</p>}
  </WorkspaceResourceLibrary>
}

function pdfZoomPosition(percent: number, min: number, range: number): CSSProperties {
  return { '--pdf-zoom-position': `${100 * (percent - min) / range}%` } as CSSProperties
}

const pdfZoomDotSize = 6

function PdfZoomControls({ zoom, percent, limits, cropped, disabled, onChange }: {
  zoom: PdfZoom; percent: number; limits: ReturnType<typeof pdfZoomLimits>
  cropped: boolean; disabled: boolean; onChange(zoom: PdfZoom): void
}) {
  const slider = useRef<HTMLInputElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const [trackWidth, setTrackWidth] = useState(0)
  const pointer = useRef<{ id: number; x: number; dragging: boolean } | null>(null)
  useLayoutEffect(() => {
    const element = track.current
    if (!element) return
    setTrackWidth(element.getBoundingClientRect().width)
    const observer = new ResizeObserver(([entry]) => setTrackWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const { min, max } = limits
  const stops = pdfZoomStops.map(stop => ({ ...stop, percent: limits[stop.value] }))
  const range = Math.max(1, max - min)
  const distance = Math.abs(stops[0].percent - stops[1].percent) * trackWidth / range
  const overlap = distance < pdfZoomDotSize
  const combineFits = cropped && overlap
  const visibleStops = combineFits ? [{ ...stops[zoom === 'fit-width' ? 1 : 0], label: '适合选区' }] : stops
  const moveStop = (event: PointerEvent<HTMLButtonElement>) => {
    const active = pointer.current
    if (!active || active.id !== event.pointerId || !(event.buttons & 1)) return
    if (!active.dragging) {
      if (Math.abs(event.clientX - active.x) < 3) return
      active.dragging = true
      slider.current?.focus()
    }
    const bounds = track.current?.getBoundingClientRect()
    if (!bounds?.width) return
    const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
    onChange(Math.round(min + ratio * range))
  }
  return <div className="pdf-zoom" role="group" aria-label="PDF 缩放">
    <Button type="button" variant="outline" className="pdf-zoom-reset" disabled={disabled}
      aria-pressed={zoom === 'reading'} onClick={() => onChange('reading')}>默认</Button>
    <div className="pdf-zoom-slider">
      <div className="pdf-zoom-scale">
        <input ref={slider} type="range" min={min} max={max} step={1} value={percent} disabled={disabled || min === max}
          style={pdfZoomPosition(percent, min, range)} aria-label="PDF 缩放比例" aria-valuetext={`${percent}%`}
          onChange={event => onChange(event.currentTarget.valueAsNumber)} />
        <div ref={track} className="pdf-zoom-stops" data-overlap={overlap && !combineFits || undefined}
          style={{ '--pdf-zoom-dot-size': `${pdfZoomDotSize}px`, '--pdf-zoom-stop-width': `${overlap ? 20 : Math.min(20, distance)}px` } as CSSProperties}>
          {visibleStops.map(({ value, label, edge, percent: position }) => <button key={combineFits ? 'fit-region' : value} type="button" className="pdf-zoom-stop"
            data-edge={edge} data-current={percent === position || undefined} aria-label={label} aria-pressed={zoom === value} disabled={disabled}
            style={pdfZoomPosition(position, min, range)}
            onPointerDown={event => {
              if (!event.isPrimary || event.button !== 0) return
              pointer.current = { id: event.pointerId, x: event.clientX, dragging: false }
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={moveStop} onPointerCancel={() => { pointer.current = null }}
            onClick={event => {
              const dragged = event.detail > 0 && pointer.current?.dragging
              pointer.current = null
              if (!dragged) onChange(value)
            }}>
            <span className="pdf-zoom-stop-tip" aria-hidden="true">{label}</span>
          </button>)}
        </div>
      </div>
    </div>
    <output aria-hidden="true">{disabled ? '—' : `${percent}%`}</output>
  </div>
}

function keepPdfZoomPosition(area: HTMLDivElement) {
  const bounds = area.getBoundingClientRect()
  const offset = Math.min(48, area.clientHeight / 4)
  const left = bounds.left + area.clientWidth / 2
  const top = bounds.top + offset
  const frame = Array.from(area.querySelectorAll('.pdf-page-canvas'))
    .find(item => item.getBoundingClientRect().bottom > top)
  if (!frame) return
  const before = frame.getBoundingClientRect()
  const x = (left - before.left) / before.width
  const y = (top - before.top) / before.height
  const wasScrolled = area.scrollTop > 0
  return () => {
    const after = frame.getBoundingClientRect()
    area.scrollBy({ left: after.left + x * after.width - left,
      top: wasScrolled ? after.top + y * after.height - top : 0 })
  }
}

function PdfIconButton({ icon, label, ...props }: Omit<ComponentProps<typeof Button>, 'children' | 'variant'> & {
  icon: IconName; label: string
}) {
  return <Button {...props} type={props.type ?? 'button'} variant="outline" className="pdf-icon-button" aria-label={label} title={label}>
    <Icon name={icon} size={16} variant="linear" />
  </Button>
}

export function PdfMaterials({ pdf, active, onBackToList, supportsImages = true }: {
  pdf: PdfMaterialsController; active: boolean; onBackToList(): void; supportsImages?: boolean
}) {
  const { document: doc, pageJump } = pdf
  const [currentPage, setCurrentPage] = useState(1)
  const [layoutMode, setLayoutMode] = useState<'single' | 'two-page'>('single')
  const [twoPageAnchor, setTwoPageAnchor] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [zoom, setZoom] = useState<PdfZoom>('reading')
  const [viewportSize, setViewportSize] = useState<PdfSize>({ width: 0, height: 0 })
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [selecting, setSelecting] = useState(false)
  const [selection, setSelection] = useState<{ page: number; region: PdfRegion } | null>(null)
  const [textSelection, setTextSelection] = useState<{ page: number; text: string } | null>(null)
  const [cropBusy, setCropBusy] = useState(false)
  const sidebarId = useId()
  const sidebarToggle = useRef<HTMLButtonElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const restoreZoomPosition = useRef<(() => void) | undefined>(undefined)
  const pageInputFocused = useRef(false)
  const ignoreScrollUntil = useRef(0)
  const pendingScrollPage = useRef<number | null>(null)
  const prevDocId = useRef<string | undefined>(undefined)
  const [localError, setLocalError] = useState('')
  useToastFeedback(localError)
  const composing = useRef(false)
  const ready = doc?.state === 'ready'
  const open = usePdfDocument(ready && pdf.authorized ? doc : null, pdf.loadOriginal)
  const sizes = usePdfPageSizes(open, ready ? doc : null)
  const twoPages = layoutMode === 'two-page'
  const page = Math.min(Math.max(1, currentPage), doc?.pageCount || 1)
  const twoPageRows = useMemo(() => (twoPages && doc ? buildPdfTwoPageRows(doc.pageCount, twoPageAnchor) : []), [twoPages, doc?.pageCount, twoPageAnchor])
  const activeRowIndex = twoPages ? findPdfTwoPageRowIndex(twoPageRows, page) : -1
  const activePages = twoPages ? (twoPageRows[activeRowIndex] ?? [page]) : [page]
  const activeTwoPages = activePages.length === 2
  const layoutRows = useMemo(() => twoPages
    ? twoPageRows.map(row => row.map(number => sizes.get(number)))
    : Array.from({ length: doc?.pageCount ?? 0 }, (_, index) => [sizes.get(index + 1)]), [twoPages, twoPageRows, sizes, doc?.pageCount])
  const limits = useMemo(() => pdfZoomLimits(viewportSize, layoutRows, twoPages), [viewportSize, layoutRows, twoPages])
  const percent = typeof zoom === 'number' ? Math.min(limits.max, Math.max(limits.min, zoom)) : limits[zoom]
  const spread = twoPages && layoutRows.some(row => pdfCanSpread(viewportSize, row))
  const canNavigate = !pdf.busy && pdf.writable && !cropBusy
  const canAdd = ready && !pdf.busy && !cropBusy && pdf.draftReady && pdf.canAddPdfCrop && supportsImages && pdf.writable
  const canAddText = ready && !pdf.busy && pdf.draftReady && pdf.canAddPdfText && pdf.writable
  const scrollToPage = useCallback((target: number) => {
    const area = viewport.current
    if (!area) return
    const el = area.querySelector<HTMLElement>(`[data-pdf-page="${target}"]`)
    if (!el) return
    ignoreScrollUntil.current = performance.now() + 150
    const top = Math.max(0, el.getBoundingClientRect().top - area.getBoundingClientRect().top + area.scrollTop - 8)
    area.scrollTo({ top })
  }, [])
  useEffect(() => {
    setCurrentPage(1)
    setLayoutMode('single')
    setTwoPageAnchor(1)
    setSelection(null)
    setSelecting(false)
    setTextSelection(null)
    pendingScrollPage.current = null
  }, [doc?.documentId])
  useEffect(() => { setTextSelection(null) }, [layoutMode, zoom])
  useEffect(() => {
    const area = viewport.current
    if (!ready || !area) return
    let frame = 0
    const update = () => {
      frame = 0
      const current = window.getSelection()
      if (!current || current.isCollapsed || !current.rangeCount) { setTextSelection(null); return }
      const range = current.getRangeAt(0)
      const start = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer
      const end = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer
      const startPage = start instanceof Element ? start.closest('[data-pdf-page]') : null
      const endPage = end instanceof Element ? end.closest('[data-pdf-page]') : null
      if (!startPage || startPage !== endPage || !area.contains(startPage)) { setTextSelection(null); return }
      const text = current.toString().replace(/\s+/g, ' ').trim()
      if (!text) { setTextSelection(null); return }
      setTextSelection({ page: Number(startPage.getAttribute('data-pdf-page')), text })
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update) }
    document.addEventListener('selectionchange', schedule)
    return () => { cancelAnimationFrame(frame); document.removeEventListener('selectionchange', schedule) }
  }, [ready])
  useEffect(() => {
    if (!pageInputFocused.current) setPageInput(String(page))
    setLocalError('')
  }, [page, doc?.documentId])
  useLayoutEffect(() => {
    const area = viewport.current
    if (!ready || !area) return
    const measure = () => {
      const style = getComputedStyle(area)
      const width = Math.max(0, area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))
      const height = Math.max(0, area.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom))
      setViewportSize(previous => previous.width === width && previous.height === height ? previous : { width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    return () => observer.disconnect()
  }, [ready])
  useLayoutEffect(() => {
    if (restoreZoomPosition.current) {
      ignoreScrollUntil.current = performance.now() + 150
      restoreZoomPosition.current()
      restoreZoomPosition.current = undefined
    }
  }, [zoom, percent])
  useLayoutEffect(() => {
    const area = viewport.current
    const docChanged = prevDocId.current !== doc?.documentId
    prevDocId.current = doc?.documentId
    if (!area) return
    if (docChanged) {
      pendingScrollPage.current = null
      ignoreScrollUntil.current = performance.now() + 150
      area.scrollTo(0, 0)
      return
    }
    if (pendingScrollPage.current !== null) {
      const target = pendingScrollPage.current
      pendingScrollPage.current = null
      scrollToPage(target)
    }
  }, [doc?.documentId, layoutMode, scrollToPage])
  useLayoutEffect(() => {
    if (!pageJump || pageJump.documentId !== doc?.documentId) return
    setCurrentPage(pageJump.page)
    setPageInput(String(pageJump.page))
    scrollToPage(pageJump.page)
  }, [pageJump, doc?.documentId, scrollToPage])
  useEffect(() => {
    const area = viewport.current
    if (!ready || !area) return
    let frame = 0
    const update = () => {
      frame = 0
      if (performance.now() < ignoreScrollUntil.current) return
      const areaTop = area.getBoundingClientRect().top
      const spans = Array.from(area.querySelectorAll<HTMLElement>('[data-pdf-page]')).map(el => {
        const rect = el.getBoundingClientRect()
        return { page: Number(el.dataset.pdfPage), top: rect.top - areaTop + area.scrollTop, bottom: rect.bottom - areaTop + area.scrollTop }
      }).filter(span => Number.isInteger(span.page) && span.page >= 1)
      setCurrentPage(previous => {
        const hit = findActivePdfPage(spans, area.scrollTop, area.clientHeight, area.scrollHeight, previous)
        if (twoPages && twoPageRows.length) return twoPageRows[findPdfTwoPageRowIndex(twoPageRows, hit)]?.[0] ?? hit
        return hit
      })
    }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update) }
    const userScroll = () => { ignoreScrollUntil.current = 0 }
    area.addEventListener('scroll', onScroll, { passive: true })
    area.addEventListener('wheel', userScroll, { passive: true })
    area.addEventListener('touchstart', userScroll, { passive: true })
    area.addEventListener('pointerdown', userScroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      area.removeEventListener('scroll', onScroll)
      area.removeEventListener('wheel', userScroll)
      area.removeEventListener('touchstart', userScroll)
      area.removeEventListener('pointerdown', userScroll)
    }
  }, [ready, twoPages, twoPageRows])
  const changeZoom = (next: PdfZoom) => {
    if (next === zoom) return
    if (viewport.current) restoreZoomPosition.current = keepPdfZoomPosition(viewport.current)
    setZoom(next)
  }
  const navigate = (next: number, two = false) => {
    if (!doc || !Number.isInteger(next) || next < 1 || next > doc.pageCount || (two && !twoPages && next >= doc.pageCount)) {
      setLocalError(`请输入 1 到 ${doc?.pageCount ?? 1} 之间的实际页码。`); return
    }
    setLocalError('')
    setSelection(null); setSelecting(false)
    if (two) {
      setLayoutMode('two-page')
      setTwoPageAnchor(next)
      pendingScrollPage.current = next
      setCurrentPage(next)
      setPageInput(String(next))
      return
    }
    setLayoutMode('single')
    setCurrentPage(next)
    setPageInput(String(next))
    pendingScrollPage.current = next
  }
  const startSelection = () => {
    setSelecting(true)
    setSelection(null)
    setTextSelection(null)
    window.getSelection()?.removeAllRanges()
  }
  const cancelSelection = () => {
    setSelecting(false); setSelection(null)
  }
  const addTextSelection = () => {
    if (!textSelection || !doc || !pdf.addPdfText || pdf.busy || textSelection.text.length > PDF_TEXT_MAX_LENGTH) return
    const saved = pdf.addPdfText({ activityId: doc.activityId, documentId: doc.documentId, page: textSelection.page,
      sourceName: pdfRegionCopy(doc.name, textSelection.page), copy: textSelection.text })
    if (!saved) return
    setTextSelection(null)
    window.getSelection()?.removeAllRanges()
  }
  const addSelection = async () => {
    if (!selection || !doc || !open || !pdf.addPdfCrop || cropBusy) return
    if (!supportsImages) { setLocalError('请选择支持图片输入的模型。'); return }
    if (pdf.busy) return
    setCropBusy(true); setLocalError('')
    try {
      const source = await open()
      const name = pdfRegionCopy(doc.name, selection.page)
      const image = await renderPdfCropFromDocument(source.document, selection.page, selection.region, name)
      const saved = await pdf.addPdfCrop({ activityId: doc.activityId, documentId: doc.documentId,
        page: selection.page, image, copy: name })
      if (!saved) { setLocalError('引用未能加入草稿，请保持 PDF 打开后重试。'); return }
      setSelection(null); setSelecting(false)
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '选区图片未能生成，请重试。')
    } finally { setCropBusy(false) }
  }
  if (!doc) return null
  return <section className="pdf-reader" data-active={active || undefined} aria-label="PDF 阅读区" aria-busy={pdf.busy || cropBusy} onKeyDown={event => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      if (selecting) { event.preventDefault(); cancelSelection(); return }
      if (sidebarOpen) { event.preventDefault(); setSidebarOpen(false); sidebarToggle.current?.focus() }
    }
  }}>
    <header className="pdf-toolbar">
      <div className="pdf-toolbar-document">
        <div className="pdf-toolbar-nav">
          {ready && <Button ref={sidebarToggle} type="button" variant="outline" className="pdf-icon-button"
            aria-label="PDF 工具侧栏" title={sidebarOpen ? '收起 PDF 工具' : '展开 PDF 工具'}
            aria-expanded={sidebarOpen} aria-controls={sidebarId} onClick={() => {
              if (sidebarOpen) cancelSelection()
              setSidebarOpen(!sidebarOpen)
            }}><Icon name="panel-left-close" className={sidebarOpen ? undefined : 'panel-left-open'} /></Button>}
        </div>
        <Button type="button" variant="outline" className="pdf-library-link" disabled={pdf.busy || cropBusy}
          aria-label={doc.courseSource ? '返回材料列表' : '返回 PDF 列表'} onClick={onBackToList}>资料</Button>
        <Icon name="alt-arrow-right" size={12} variant="linear" />
        <h2 title={doc.name}>{doc.name}</h2>
      </div>
      {ready && <div className="pdf-toolbar-controls">
        <div className="pdf-page-controls" role="group" aria-label="PDF 翻页">
          <PdfIconButton icon="alt-arrow-left" label="上一页"
            disabled={!canNavigate || (twoPages ? activeRowIndex <= 0 : page <= 1)}
            onClick={() => {
              if (twoPages) {
                const prevRow = twoPageRows[activeRowIndex - 1]
                if (prevRow) navigate(prevRow[0], true)
              } else navigate(page - 1)
            }} />
          <form onSubmit={event => {
            event.preventDefault()
            if (!composing.current) { pageInputFocused.current = false; navigate(Number(pageInput), twoPages) }
          }}>
            <input aria-label="实际 PDF 页码" inputMode="numeric" autoComplete="off" title="输入页码，按 Enter 跳转"
              value={pageInput} disabled={!canNavigate} onChange={event => setPageInput(event.target.value)}
              onFocus={event => { pageInputFocused.current = true; event.currentTarget.select() }}
              onBlur={() => { pageInputFocused.current = false; setPageInput(String(page)) }}
              onCompositionStart={() => { composing.current = true }}
              onCompositionEnd={() => { composing.current = false }} onKeyDown={event => {
                if (event.key === 'Enter' && (composing.current || event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault()
              }} />
            <span className="pdf-page-count">{activeTwoPages && <span aria-label={`至第 ${activePages[1]} 页`}>– {activePages[1]} </span>}/ {doc.pageCount}</span>
          </form>
          <PdfIconButton icon="alt-arrow-right" label="下一页"
            disabled={!canNavigate || (twoPages ? activeRowIndex >= twoPageRows.length - 1 : page >= doc.pageCount)}
            onClick={() => {
              if (twoPages) {
                const nextRow = twoPageRows[activeRowIndex + 1]
                if (nextRow) navigate(nextRow[0], true)
              } else navigate(page + 1)
            }} />
        </div>
        <PdfZoomControls zoom={zoom} percent={percent} limits={limits} cropped={!!selection}
          disabled={!ready || !open} onChange={changeZoom} />
      </div>}
    </header>
    {!ready ? <div className="pdf-empty"><p role="status">{documentStates[doc.state]}</p>{doc.detail && <p>{doc.detail}</p>}</div>
      : <div className="pdf-reader-body">
        <aside className="pdf-reader-sidebar" id={sidebarId} aria-label="PDF 工具" hidden={!sidebarOpen}>
          <div role="group" aria-label="阅读方式" className="pdf-reader-modes">
            <Button type="button" variant="outline" aria-pressed={!twoPages}
              disabled={!canNavigate} onClick={() => navigate(page, false)}>
              <Icon name="file-pdf" variant="linear" tone="neutral" />单页
            </Button>
            <Button type="button" variant="outline" aria-pressed={twoPages}
              disabled={!canNavigate || (!twoPages && page >= doc.pageCount)} onClick={() => navigate(page, true)}>
              <Icon name="book-2" variant="linear" tone="neutral" />相邻两页
            </Button>
          </div>
          <div role="group" aria-label="引用与附件" className="pdf-reader-actions">
            <Button type="button" variant="outline" aria-pressed={selecting}
              disabled={!canNavigate || !open} onClick={selecting ? cancelSelection : startSelection}>
              <Icon name="pen-new-square" variant="linear" tone="neutral" />框选区域
            </Button>
            <Button type="button" variant="outline" disabled={!canAdd || !selection || cropBusy}
              onPointerDown={event => event.preventDefault()} onClick={() => void addSelection()}>
              <Icon name="link" variant="linear" tone="neutral" />{cropBusy ? '正在生成…' : '引用选区'}
            </Button>
            <Button type="button" variant="outline" disabled={!canAddText || !textSelection || textSelection.text.length > PDF_TEXT_MAX_LENGTH}
              title={textSelection ? undefined : '先在页面上拖动选中文字'}
              onPointerDown={event => event.preventDefault()} onClick={addTextSelection}>
              <Icon name="student-quote" variant="linear" tone="neutral" />引用文字
            </Button>
            {selecting && <p className="pdf-hint">在页图上拖动框选，再点「引用选区」。</p>}
            {!selecting && textSelection && <p className="pdf-hint">已选 {textSelection.text.length} 字 · 第 {textSelection.page} 页</p>}
            {textSelection && textSelection.text.length > PDF_TEXT_MAX_LENGTH && <p className="pdf-hint" role="alert">选中文字过长，请缩短到 {PDF_TEXT_MAX_LENGTH} 字以内。</p>}
            {!supportsImages && <p className="pdf-hint">当前模型不支持图片输入，选区图不能加入引用。</p>}
          </div>
          {doc.pageCount > 1 && open && <PdfThumbnails key={doc.documentId} open={open} pageCount={doc.pageCount}
            page={page} facingPage={activePages[1]} visible={sidebarOpen} enabled={canNavigate}
            onNavigate={next => navigate(next, twoPages)} />}
        </aside>
        <div className="pdf-reader-stage">
          <div className="pdf-reading" ref={viewport} tabIndex={0} aria-label="PDF 页图">
            {!open ? <span role="status" aria-label="正在打开 PDF" />
              : <div className="pdf-pages" data-spread={spread || undefined}>
                {twoPages
                  ? twoPageRows.map(row => <div className="pdf-page-row" key={row[0]} data-spread={spread || undefined}
                    style={spread ? { gap: pdfSpreadGap } : undefined}>
                    {row.map(number => <PdfCanvasPage key={number} open={open} pageNumber={number} label={doc.pageLabels[number - 1]}
                      size={sizes.get(number)} percent={Math.max(1, percent)} selecting={selecting}
                      selection={selection} onSelect={(target, region) => {
                        if (!region) { setSelection(current => current?.page === target ? null : current); return }
                        setSelection({ page: target, region })
                      }} viewport={viewport} lazy />)}
                  </div>)
                  : Array.from({ length: doc.pageCount }, (_, index) => {
                    const number = index + 1
                    return <PdfCanvasPage key={number} open={open} pageNumber={number} label={doc.pageLabels[index]}
                      size={sizes.get(number)} percent={Math.max(1, percent)} selecting={selecting}
                      selection={selection} onSelect={(target, region) => {
                        if (!region) { setSelection(current => current?.page === target ? null : current); return }
                        setSelection({ page: target, region })
                      }} viewport={viewport} lazy />
                  })}
              </div>}
          </div>
        </div>
      </div>}
  </section>
}
