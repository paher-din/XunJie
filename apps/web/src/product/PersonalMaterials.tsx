import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { toast, useToastFeedback } from '@xunjie/ui/feedback'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { WorkspaceResourceAdd, WorkspaceResourceAddEmpty, WorkspaceResourceEmpty, WorkspaceResourceLibrary, WorkspaceResourceList, WorkspaceResourceMenu, WorkspaceResourceRow, WorkspaceResourceSkeleton } from '@xunjie/ui/workspace'
import { PERSONAL_MATERIAL_LIMITS, personalMaterialReferenceSourceSchema, personalMaterialSchema, powerPointMediaTypes,
  personalMaterialVersionContentSchema, type PersonalMaterial, type PersonalMaterialMediaType,
  type PersonalMaterialReferenceSource, type PersonalMaterialVersionContent } from '@xunjie/contracts/personal-materials'
import { questionReferenceSourceId } from '@xunjie/contracts/question-drafts'
import { locateDomRange, locateTextRange, useTextReferenceSource, useWorkspaceReferences, type LocateResult } from '../components/workspace/references'
import { acknowledgePersonalMaterialRequest, listPersonalMaterialRequests, retainPersonalMaterialRemove,
  retainPersonalMaterialSave, retainPersonalMaterialUpdate, type PersonalMaterialRequest } from '../reliable-workspace/personal-materials'
import { learningRequest, workspaceScope } from './learningTransport'
import { useResumeRefresh } from './useViewPolling'
import { useDelayedFlag } from '../lib/useDelayedFlag'
import { renderedMarkdownRange, selectedMarkdownOffsets } from '@xunjie/ui/workspace/markdown-selection'
import type { WorkspaceMarkdownEditorHandle } from '@xunjie/ui/workspace/markdown-editor'
import './PersonalMaterials.css'
import './course-material-reader.css'

const CourseMarkdown = lazy(() => import('./CourseMarkdown'))
const WorkspaceMarkdownEditor = lazy(() => import('@xunjie/ui/workspace/markdown-editor')
  .then(module => ({ default: module.WorkspaceMarkdownEditor })))

const MEDIA_LABEL: Record<PersonalMaterialMediaType, string> = { 'text/plain': '纯文本', 'text/markdown': 'Markdown',
  [powerPointMediaTypes.ppt]: 'PowerPoint', [powerPointMediaTypes.pptx]: 'PowerPoint' }
const requestLabel = (request: PersonalMaterialRequest) => request.kind === 'save' ? '保存' : request.kind === 'update' ? '更新' : '移除'

function failureText(error: unknown) {
  if (error instanceof Error && error.name === 'ZodError') return '个人笔记响应缺少必要字段或版本信息，请核对原请求。已有引用仍保留。'
  const code = (error as { code?: string })?.code
  if (code === 'forbidden') return '当前活动的访问资格已失效，请恢复原空间登录后核对。'
  if (code === 'missing') return '原服务尚未找到这份个人笔记或固定版本。原引用与待核对请求仍保留。'
  if (code === 'invalid') return '个人笔记请求未被接受，请核对名称、正文或版本。原请求仍保留。'
  if (code === 'identity-conflict') return '材料版本或原请求身份发生冲突，请打开最新版本核对；不会自动更换请求或材料身份。'
  if (code === 'conflict') return '材料版本已变化，请打开最新版本核对后再更新。原请求仍保留。'
  if (code === 'maintenance') return '学习服务正在维护，原请求已保留，请稍后核对。'
  if (code || (error instanceof Error && ['TimeoutError', 'AbortError', 'TypeError'].includes(error.name)))
    return '尚未确认原服务结果，已保留原请求。请恢复连接后重试核对。'
  return error instanceof Error ? error.message : '个人笔记操作未完成，请重试。'
}
const versionOf = (material: PersonalMaterial, version = material.currentVersion) =>
  material.versions.find(item => item.version === version)
const sourceOf = (content: PersonalMaterialVersionContent): PersonalMaterialReferenceSource => ({ kind: 'personal-material',
  activityId: content.material.activityId, materialId: content.material.materialId,
  version: content.version.version, sha256: content.version.sha256 })
const sourceIdOf = (source: PersonalMaterialReferenceSource) => questionReferenceSourceId(source)
const materialSourceId = (material: PersonalMaterial) => {
  const version = versionOf(material)
  return version ? questionReferenceSourceId({ kind: 'personal-material', activityId: material.activityId,
    materialId: material.materialId, version: version.version, sha256: version.sha256 }) : ''
}
function mergeMaterials(remote: PersonalMaterial[], requests: PersonalMaterialRequest[]) {
  const result = new Map(remote.map(material => [material.materialId, material]))
  for (const request of requests) {
    if (!request.material) continue
    const material = request.material, existing = result.get(material.materialId)
    if (!existing || material.currentVersion > existing.currentVersion
      || (material.currentVersion === existing.currentVersion && material.removedAt && !existing.removedAt))
      result.set(material.materialId, material)
  }
  return [...result.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.materialId.localeCompare(b.materialId))
}
const nextFrame = () => new Promise<void>(resolve => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
  else setTimeout(resolve, 0)
})
function escapeAttribute(value: string) {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value) : value.replace(/[^a-zA-Z0-9_-]/g, char => `\\${char}`)
}
/** Kept by ActivityPage, so changing/closing a center tab cannot reset pending operations. */
export function usePersonalMaterials({ activity, spaceKey, namespace, authorized, reveal }: {
  activity: LearningActivity; spaceKey: string; namespace: string; authorized: boolean; reveal(): Promise<void>
}) {
  const references = useWorkspaceReferences()
  const scope = workspaceScope(namespace, activity)
  const [materials, setMaterials] = useState<PersonalMaterial[]>([])
  const [requests, setRequests] = useState<PersonalMaterialRequest[]>([])
  const [reading, setReading] = useState<PersonalMaterialVersionContent | null>(null)
  const [editing, setEditing] = useState(false)
  const [addForm, setAddForm] = useState({ open: false, name: '', text: '', mediaType: 'text/plain' as PersonalMaterialMediaType })
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  useToastFeedback(error)
  useToastFeedback(notice, 'success')
  const alive = useRef(false), operation = useRef(false), readEpoch = useRef(0), listEpoch = useRef(0)
  const current = useRef({ authorized, readOnly: !!references.readOnly, reveal })
  current.current = { authorized, readOnly: !!references.readOnly, reveal }
  const api = useCallback((suffix = '', body?: unknown) => learningRequest(activity, spaceKey, namespace,
    `materials/${activity.activityId}${suffix}`, body), [scope, spaceKey, namespace])
  const canWrite = () => alive.current && current.current.authorized && !current.current.readOnly

  const loadVersion = useCallback(async (materialId: string, version: number): Promise<PersonalMaterialVersionContent> => {
    const value = await api(`/${materialId}/versions/${version}`)
    if (value === null || value === undefined) throw Object.assign(new Error('个人笔记固定版本尚不可用。'), { code: 'missing' })
    const content = personalMaterialVersionContentSchema.parse(value)
    if (content.material.materialId !== materialId || content.material.activityId !== activity.activityId
      || content.version.materialId !== materialId || content.version.version !== version)
      throw new Error('固定版本内容与所选材料或版本不一致，请核对原请求。')
    return content
  }, [api, activity.activityId])

  const adopt = (material: PersonalMaterial) => {
    if (material.activityId !== activity.activityId) throw new Error('个人笔记不属于当前活动。')
    if (!alive.current) return material
    setMaterials(items => {
      const next = items.filter(item => item.materialId !== material.materialId)
      if (!material.removedAt) next.push(material)
      return next.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.materialId.localeCompare(b.materialId))
    })
    return material
  }
  const loudLoads = useRef(0), loadedOnce = useRef(false), syncingList = useRef(false), initializing = useRef(true)
  const loadList = useCallback(async (quiet: boolean) => {
    const epoch = ++listEpoch.current
    if (!quiet) { loudLoads.current += 1; setLoading(true) }
    try {
      const local = await listPersonalMaterialRequests(scope)
      if (alive.current && epoch === listEpoch.current) {
        setRequests(local)
        setMaterials(items => mergeMaterials(items, local))
      }
      if (!current.current.authorized) return
      const value = await api()
      if (!Array.isArray(value)) throw new Error('个人笔记列表不完整，请重新读取。')
      const list = value.map(item => personalMaterialSchema.parse(item))
      if (list.some(item => item.activityId !== activity.activityId)) throw new Error('个人笔记列表不属于当前活动。')
      if (alive.current && epoch === listEpoch.current) {
        setMaterials(mergeMaterials(list, local)); setError(''); setLoadError(''); loadedOnce.current = true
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
  /** Background reconciliation; never runs over a save, update or unconfirmed request. */
  const sync = useCallback(async () => {
    if (!alive.current || initializing.current || operation.current || loudLoads.current || syncingList.current) return
    syncingList.current = true
    try { await loadList(true) } finally { syncingList.current = false }
  }, [loadList])
  useEffect(() => {
    loadedOnce.current = false
    loudLoads.current = 0
    syncingList.current = false
    initializing.current = true
    setMaterials([]); setRequests([]); setReading(null); setEditing(false); setError(''); setLoadError(''); setNotice('')
    setBusy(false); setLoading(false)
  }, [scope])
  useEffect(() => {
    alive.current = true
    void refresh()
    return () => { alive.current = false; ++readEpoch.current; ++listEpoch.current }
  }, [refresh])
  const previousAuthorized = useRef(authorized)
  useEffect(() => {
    if (authorized && !previousAuthorized.current) void refresh()
    previousAuthorized.current = authorized
  }, [authorized, refresh])

  async function reconcileRequest(record: PersonalMaterialRequest): Promise<PersonalMaterial | undefined> {
    if (!canWrite() || operation.current) return
    ++listEpoch.current; setLoading(false)
    operation.current = true; setBusy(true); setError(''); setNotice('')
    try {
      let value: unknown
      // Query before replay; an unknown outcome never creates a replacement request identity.
      try { value = await api(`/requests/${record.input.requestId}`) }
      catch (error) { if ((error as { code?: string }).code !== 'missing') throw error }
      if (value === null || value === undefined) {
        const route = record.kind === 'save' ? '' : record.kind === 'update' ? `/${record.input.materialId}` : `/${record.input.materialId}/remove`
        value = await api(route, record.input)
      }
      const material = await acknowledgePersonalMaterialRequest(record, value)
      if (material.activityId !== activity.activityId) throw new Error('个人笔记接收结果不属于当前活动。')
      if (!alive.current) return
      const saved = await listPersonalMaterialRequests(scope)
      if (!alive.current) return
      setRequests(saved); adopt(material)
      setNotice(record.kind === 'save' ? `已保存「${record.name}」。` : record.kind === 'update'
        ? `已保存「${record.name}」的第 ${record.input.expectedVersion + 1} 版。` : `已移除「${record.name}」。`)
      return material
    } catch (error) {
      if (alive.current) setError(failureText(error))
      return undefined
    } finally { operation.current = false; if (alive.current) setBusy(false) }
  }

  async function save(input: { name: string; mediaType: PersonalMaterialMediaType; text: string }) {
    if (!canWrite() || operation.current) return
    ++listEpoch.current; setLoading(false)
    operation.current = true; setBusy(true); setError(''); setNotice('')
    try {
      const record = await retainPersonalMaterialSave(scope, activity.activityId, input)
      if (!canWrite()) return
      const saved = await listPersonalMaterialRequests(scope)
      if (!canWrite()) return
      setRequests(saved)
      operation.current = false; setBusy(false)
      return await reconcileRequest(record)
    } catch (error) { if (alive.current) setError(failureText(error)) }
    finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  async function update(input: { text: string }) {
    const target = reading
    if (!target || !canWrite() || operation.current) return
    ++listEpoch.current; setLoading(false)
    operation.current = true; setBusy(true); setError(''); setNotice('')
    try {
      const record = await retainPersonalMaterialUpdate(scope, activity.activityId, target.material, input)
      if (!canWrite()) return
      const saved = await listPersonalMaterialRequests(scope)
      if (!canWrite()) return
      setRequests(saved)
      operation.current = false; setBusy(false)
      const material = await reconcileRequest(record)
      if (!material || !alive.current) return
      const version = versionOf(material, record.input.expectedVersion + 1)
      if (version) setReading(currentReading => currentReading && currentReading.material.materialId === material.materialId
        ? { material, version, text: input.text } : currentReading)
      setEditing(false)
      return material
    } catch (error) { if (alive.current) setError(failureText(error)) }
    finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  async function remove(material: PersonalMaterial) {
    if (!canWrite() || operation.current) return
    ++listEpoch.current; setLoading(false)
    operation.current = true; setBusy(true); setError(''); setNotice('')
    try {
      const record = await retainPersonalMaterialRemove(scope, activity.activityId, material)
      if (!canWrite()) return
      const saved = await listPersonalMaterialRequests(scope)
      if (!canWrite()) return
      setRequests(saved)
      operation.current = false; setBusy(false)
      const updated = await reconcileRequest(record)
      if (updated) setReading(currentReading => currentReading && currentReading.material.materialId === updated.materialId
        ? { ...currentReading, material: updated } : currentReading)
      return !!updated
    } catch (error) { if (alive.current) setError(failureText(error)) }
    finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  async function open(material: PersonalMaterial) {
    if (!alive.current || operation.current) return
    const epoch = ++readEpoch.current
    operation.current = true; setBusy(true); setError(''); setNotice(''); setEditing(false)
    try {
      await current.current.reveal()
      if (!alive.current || epoch !== readEpoch.current) return
      const content = await loadVersion(material.materialId, material.currentVersion)
      if (!alive.current || epoch !== readEpoch.current) return
      setReading(content)
    } catch (error) { if (alive.current && epoch === readEpoch.current) setError(failureText(error)) }
    finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  async function beginUpdate(material: PersonalMaterial) {
    if (!alive.current || operation.current) return
    const epoch = ++readEpoch.current
    operation.current = true; setBusy(true); setError(''); setNotice('')
    try {
      await current.current.reveal()
      if (!alive.current || epoch !== readEpoch.current) return
      if (reading && reading.material.materialId === material.materialId && reading.version.version === material.currentVersion) {
        setEditing(true); return
      }
      const content = await loadVersion(material.materialId, material.currentVersion)
      if (!alive.current || epoch !== readEpoch.current) return
      setReading(content); setEditing(true)
    } catch (error) { if (alive.current && epoch === readEpoch.current) setError(failureText(error)) }
    finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  const beginEditing = () => { if (reading && !reading.material.removedAt) setEditing(true) }
  const cancelEditing = () => setEditing(false)
  const clearReading = useCallback(() => {
    if (!alive.current) return
    ++readEpoch.current
    setReading(null); setEditing(false)
  }, [])
  const locate = async (value: unknown, referenceRange?: { start?: number; end?: number }): Promise<LocateResult> => {
    const parsed = personalMaterialReferenceSourceSchema.safeParse(value)
    if (!parsed.success) return { ok: false, reason: '个人笔记引用格式不完整，固定副本仍保留。' }
    if (parsed.data.activityId !== activity.activityId)
      return { ok: false, reason: '个人笔记引用不属于当前活动，固定副本仍保留。' }
    if (operation.current) return { ok: false, reason: '正在处理个人笔记，请完成后再定位原引用。' }
    if (editing) return { ok: false, reason: '请先保存或取消当前编辑，再定位笔记引用。' }
    const source = parsed.data
    const exact = reading && reading.material.materialId === source.materialId
      && reading.version.version === source.version && reading.version.sha256 === source.sha256
    const epoch = ++readEpoch.current
    operation.current = true; setBusy(true); setError('')
    try {
      await current.current.reveal()
      if (!alive.current || epoch !== readEpoch.current) return { ok: false, reason: '已离开原活动。' }
      let content = exact ? reading : null
      if (!content) {
        content = await loadVersion(source.materialId, source.version)
        if (content.material.activityId !== activity.activityId || content.material.materialId !== source.materialId
          || content.version.version !== source.version || content.version.sha256 !== source.sha256)
          throw new Error('固定版本内容与引用不一致，原引用仍保留。')
        if (!alive.current || epoch !== readEpoch.current) return { ok: false, reason: '已离开原活动。' }
        setReading(content); setEditing(false)
      }
      const key = `${source.materialId}:${source.version}`
      for (let attempt = 0; attempt < 120 && alive.current && epoch === readEpoch.current; attempt++) {
        await nextFrame()
        const root = window.document.querySelector<HTMLElement>(
          `[data-personal-material-reading="${escapeAttribute(key)}"] .wr-text-source`)
        if (!root) continue
        root.scrollIntoView({ block: 'nearest' })
        if (referenceRange?.start !== undefined && referenceRange.end !== undefined) {
          const { start, end } = referenceRange
          if (root.textContent === content.text) {
            if (locateTextRange(root, start, end, root)) return { ok: true }
          } else {
            const range = renderedMarkdownRange(root, content.text, start, end)
            if (range && locateDomRange(root, range, root)) return { ok: true }
          }
          root.focus({ preventScroll: true })
          return { ok: false, reason: '已打开固定版本，引用选段无法在预览中定位。' }
        }
        root.focus({ preventScroll: true })
        return { ok: true }
      }
      return { ok: false, reason: '固定版本已读取，但当前布局未能打开阅读位置。' }
    } catch (error) {
      const reason = failureText(error)
      if (alive.current && epoch === readEpoch.current) setError(reason)
      return { ok: false, reason }
    } finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  const latest = useRef({ locate })
  latest.current = { locate }
  const sourceIds = JSON.stringify([...new Set([
    ...materials.map(materialSourceId).filter(Boolean),
    ...references.references.filter(reference => reference.source?.kind === 'personal-material').map(reference => reference.sourceId),
    ...(reading ? [sourceIdOf(sourceOf(reading))] : []),
  ])].sort())
  useEffect(() => {
    const unregister = (JSON.parse(sourceIds) as string[]).map(sourceId => references.register({ sourceId,
        locate: reference => latest.current.locate(reference.source, reference.range) }))
    return () => unregister.forEach(stop => stop())
  }, [sourceIds, references.register])

  return { materials, requests, reading, editing, busy, loading, error, loadError, notice,
    writable: authorized && !references.readOnly, canQuote: references.draftReady && !!reading && !reading.material.removedAt,
    sync, save, update, remove, open, beginUpdate, beginEditing, cancelEditing, clearReading, receive: reconcileRequest, locate,
    addForm, setAddForm }
}
export type PersonalMaterialsController = ReturnType<typeof usePersonalMaterials>

function PersonalMaterialEntries({ personal, query = '' }: { personal: PersonalMaterialsController; query?: string }) {
  const { open: adding, name, text, mediaType } = personal.addForm
  const updateForm = (patch: Partial<typeof personal.addForm>) => personal.setAddForm(previous => ({ ...previous, ...patch }))
  useResumeRefresh(personal.sync)
  const localErrorToast = useRef<string | number | undefined>(undefined)
  const setLocalError = (message: string) => {
    if (message) localErrorToast.current = toast.error(message, { id: localErrorToast.current, duration: 8000 })
    else if (localErrorToast.current !== undefined) toast.dismiss(localErrorToast.current)
  }
  const term = query.trim().toLocaleLowerCase()
  const visible = personal.materials.filter(material => !material.removedAt
    && (!term || material.name.toLocaleLowerCase().includes(term)))
  // 列表多半在 300ms 内读完：先不铺骨架，真的慢了才出现，并且至少留满 500ms。
  const showListSkeleton = useDelayedFlag(personal.loading && visible.length === 0)
  const pending = personal.requests.filter(request => !request.material)
  const choose = async (file: File) => {
    setLocalError('')
    const markdown = /\.(md|markdown)$/i.test(file.name) || file.type === 'text/markdown'
    if (!/\.(txt|md|markdown)$/i.test(file.name) && !['text/plain', 'text/markdown'].includes(file.type)) {
      setLocalError('仅支持 .txt 或 .md 文本文件。'); return
    }
    try {
      const content = await file.text()
      if (!content.trim()) { setLocalError('所选文件没有可保存的文本内容。'); return }
      personal.setAddForm(previous => ({ ...previous, text: content, mediaType: markdown ? 'text/markdown' : 'text/plain',
        name: previous.name.trim() ? previous.name : file.name.replace(/\.(txt|md|markdown)$/i, '').slice(0, PERSONAL_MATERIAL_LIMITS.nameLength) }))
    } catch { setLocalError('无法读取所选文件，请复制正文后粘贴。') }
  }
  const save = async () => {
    if (!name.trim()) { setLocalError('请填写个人笔记名称。'); return }
    if (!text.trim()) { setLocalError('请粘贴或选择个人笔记内容。'); return }
    setLocalError('')
    const saved = await personal.save({ name: name.trim(), mediaType, text })
    if (saved) updateForm({ open: false, name: '', text: '', mediaType: 'text/plain' })
  }
  return <WorkspaceResourceLibrary title="个人笔记" surface="personal" busy={personal.busy}>
    {adding && <div className="personal-material-form">
      <label>名称<input aria-label="个人笔记名称" value={name} maxLength={PERSONAL_MATERIAL_LIMITS.nameLength}
        disabled={personal.busy} onChange={event => updateForm({ name: event.target.value })} placeholder="例如：课堂笔记" /></label>
      <label>正文<textarea aria-label="个人笔记正文" value={text} disabled={personal.busy} rows={7}
        onChange={event => updateForm({ text: event.target.value })} placeholder="粘贴个人笔记正文…" /></label>
      <label>从文件读取<input type="file" aria-label="选择个人笔记文件" accept=".txt,.md,.markdown,text/plain,text/markdown"
        disabled={personal.busy} onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void choose(file)
        }} /></label>
      <div className="personal-material-actions">
        <Button type="button" disabled={!personal.writable || personal.busy || !name.trim() || !text.trim()}
          onClick={() => void save()}>保存笔记</Button>
        <Button type="button" variant="outline" disabled={personal.busy}
          onClick={() => { updateForm({ open: false }); setLocalError('') }}>取消</Button>
      </div>
    </div>}
    {showListSkeleton
      ? <WorkspaceResourceSkeleton label="正在读取个人笔记列表" />
      : personal.loading && visible.length === 0 ? null
        : visible.length > 0 ? <WorkspaceResourceList label="个人笔记列表">
        {!adding && !term && <WorkspaceResourceAdd label="添加笔记" disabled={!personal.writable || personal.busy}
          onClick={() => { updateForm({ open: true }); setLocalError('') }} />}
        {visible.map(material => <WorkspaceResourceRow key={material.materialId} name={material.name}
          detail={`第 ${material.currentVersion} 版 · ${MEDIA_LABEL[material.mediaType]}`}
          disabled={personal.busy} onOpen={() => void personal.open(material)}
          actions={personal.writable && <WorkspaceResourceMenu name={material.name} disabled={personal.busy} items={[
            { label: '更新', onSelect: () => void personal.beginUpdate(material) },
            { label: '移除', onSelect: () => void personal.remove(material) },
          ]} />} />)}
      </WorkspaceResourceList>
        : term ? <WorkspaceResourceEmpty icon="file-text"
          title={`没有匹配「${query.trim()}」的个人笔记`} description="换个关键词，或清除搜索。" />
        : !personal.busy && !personal.loadError && !pending.length && !adding && <WorkspaceResourceAddEmpty label="添加笔记"
          disabled={!personal.writable || personal.busy} onClick={() => { updateForm({ open: true }); setLocalError('') }} />}
    {pending.map(request => <div className="personal-material-pending" key={request.key}>
      <span>「{request.name}」· {requestLabel(request)}尚未确认</span>
      <button type="button" className="ws-btn ghost" disabled={!personal.writable || personal.busy}
        onClick={() => void personal.receive(request)}>核对并继续原请求</button>
    </div>)}
    {personal.busy && <p className="workspace-resource-status" role="status">正在保存或读取个人笔记…</p>}
    {personal.loadError && <p className="workspace-resource-error" role="alert">{personal.loadError}</p>}
  </WorkspaceResourceLibrary>
}

function PersonalMarkdown({ reading, source }: { reading: PersonalMaterialVersionContent; source: PersonalMaterialReferenceSource }) {
  const root = useRef<HTMLDivElement>(null)
  useTextReferenceSource(root, sourceIdOf(source), reading.version.name, reading.text, source,
    { registerSource: false, renderedOffsets: selectedMarkdownOffsets })
  return <div ref={root} className="wr-text-source personal-material-markdown" tabIndex={0} aria-label={reading.version.name}>
    <CourseMarkdown text={reading.text} preservePlainText />
  </div>
}

export function PersonalMaterials({ personal, query = '', part = 'all' }: {
  personal: PersonalMaterialsController; query?: string
  /** 资料页会把列表与阅读区挂成两处共享同一控制器；只有真正承载阅读区的一处负责离开时清空。 */
  part?: 'all' | 'shelf' | 'reader'
}) {
  const { reading, editing } = personal
  const [text, setText] = useState('')
  const noteEditor = useRef<WorkspaceMarkdownEditorHandle>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(false)
  useEffect(() => { setText(reading?.text ?? '') }, [reading?.text, editing])
  useEffect(() => {
    if (!editing && wasEditing.current) editButton.current?.focus({ preventScroll: true })
    wasEditing.current = editing
  }, [editing])
  useEffect(() => part === 'shelf' ? undefined : () => { personal.clearReading() }, [part, personal.clearReading])
  if (!reading || part === 'shelf') {
    return part === 'reader' ? null : <PersonalMaterialEntries personal={personal} query={query} />
  }
  return <section className="personal-materials" aria-label="个人笔记阅读区" aria-busy={personal.busy}>
    <header className="personal-material-toolbar">
      <button type="button" className="personal-material-back" disabled={personal.busy || editing}
        onClick={personal.clearReading}><Icon name="alt-arrow-left" size={14} />返回资料</button>
      <div className="personal-material-heading">
        <strong>{reading.version.name}</strong>
        <span className="personal-material-version">第 {reading.version.version} 版 · {MEDIA_LABEL[reading.material.mediaType]}</span>
      </div>
      {reading.version.version !== reading.material.currentVersion
        && <span className="personal-material-muted">当前材料已到第 {reading.material.currentVersion} 版</span>}
      <div className="personal-material-toolbar-actions">
        {editing ? <>
          <Button type="button" variant="outline" disabled={personal.busy} onClick={personal.cancelEditing}>取消</Button>
          <Button type="button" disabled={!personal.writable || personal.busy || !text.trim()}
            onClick={() => void personal.update({ text: noteEditor.current?.readDraft() ?? text })}>保存新版本</Button>
        </> : <Button ref={editButton} type="button" variant="outline"
          disabled={!personal.writable || personal.busy || !!reading.material.removedAt}
          onClick={personal.beginEditing}>编辑笔记</Button>}
      </div>
    </header>
    {reading.material.removedAt && <p className="personal-material-notice" role="status">这份材料已移除；固定版本仍可阅读和引用。</p>}
    <div className="personal-material-reading" data-personal-material-reading={`${reading.material.materialId}:${reading.version.version}`}>
      <Suspense fallback={<p className="personal-material-muted" role="status">正在排版…</p>}>
        {editing ? <WorkspaceMarkdownEditor ref={noteEditor} initialText={reading.text} ariaLabel="更新个人笔记正文"
          readOnly={personal.busy || !personal.writable} onChange={setText} autoFocus />
          : <PersonalMarkdown reading={reading} source={sourceOf(reading)} />}
      </Suspense>
    </div>
    {personal.busy && <p className="personal-material-muted" role="status">正在保存或读取个人笔记…</p>}
  </section>
}
