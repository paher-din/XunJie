import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from '@xunjie/ui/feedback'
import { PDF_TEXT_MAX_LENGTH, questionReferenceInputSchema, questionReferenceKey, questionReferenceSourceId } from '@xunjie/contracts/question-drafts'
import type { QuestionReferenceInput } from '@xunjie/contracts/question-drafts'
import type { ReliableQuestionDraft } from '../../../reliable-workspace/draft'
import type { ReliableActions } from '../../../reliable-workspace/actions'
import { isExecutionAction } from '@xunjie/contracts/execution'
import type { ActionInput } from '@xunjie/contracts/action-intents'
import { snapshotReference, type ReferenceSelection, type ReferenceSource, type WorkspaceReference } from './model'
import { ReferencesContext, type ReferencesController, type DraftSkillsController, type PdfCropInput, type PdfTextInput } from './WorkspaceReferences'
import { composerView, rememberComposerView } from './composer-view'
import { MODEL_MESSAGE_IMAGE_LIMIT, type ModelMessageImage } from '@xunjie/contracts/model-connections'
import type { AgentImageSource } from '../../../reliable-workspace/agent-images'

const sourceIdOf = (reference: QuestionReferenceInput) => reference.source.kind === 'work'
  ? reference.source.objectId : questionReferenceSourceId(reference.source)
function displayReferences(references: readonly QuestionReferenceInput[], workspaceKey: string): WorkspaceReference[] {
  return references.map(reference => Object.freeze({ id: reference.referenceId, workspaceKey,
    sourceId: sourceIdOf(reference), sourceName: reference.sourceName, kind: reference.range.kind,
    text: reference.copy, source: reference.source,
    range: Object.freeze({ ...reference.range }) }))
}
export interface DraftReferencesProviderProps { workspaceKey: string; draft: ReliableQuestionDraft; actions: ReliableActions; children: ReactNode
  images?: { activityId: string; subject: string; upload(source: AgentImageSource): Promise<ModelMessageImage> }
  delivery?: ActionInput['delivery']; deliveryReady?: boolean; onCreated?: () => void; skillCatalog?: Omit<DraftSkillsController, 'selected' | 'choose'>; viewActive?: boolean
  /** 会话仍在建立：输入可以写，发送暂不可用，但不该显示“尚未接入”的失败提示。 */
  connecting?: boolean }
/** Production host consumes the common workspace; availability comes only from registered receivers. */
export function DraftReferencesProvider(props: DraftReferencesProviderProps) {
  return <DraftReferencesSession key={props.workspaceKey} {...props} />
}
function DraftReferencesSession({ workspaceKey, draft, actions, children, delivery, deliveryReady = true, onCreated, skillCatalog, images, viewActive = true, connecting = false }: DraftReferencesProviderProps) {
  const state = useSyncExternalStore(draft.subscribe, draft.snapshot)
  const actionState = useSyncExternalStore(actions.subscribe, actions.snapshot)
  const receiver = actionState.receivers.find(item => item.kind === 'question')
  const [busy, setBusy] = useState(false)
  const [addingImages, setAddingImages] = useState(false)
  const [addingPdfCrop, setAddingPdfCrop] = useState(false)
  const uploading = useRef(false)
  const creating = useRef(false)
  const actionIds = useRef(new Map<string, string>())
  const [open, setOpenState] = useState(() => composerView(workspaceKey).open)
  const [pending, setPending] = useState<ReferenceSelection | null>(null)
  const [notice, setNotice] = useState('')
  const sources = useRef(new Map<string, ReferenceSource>())
  const locateSequence = useRef(0)
  useEffect(() => () => { locateSequence.current++ }, [viewActive])
  const gestures = useRef(new WeakSet<object>())
  const refs = useMemo(() => displayReferences(state.references, workspaceKey), [state.references, workspaceKey])
  const view = useRef({ open, pending }); view.current = { open, pending }
  const inputs = () => draft.snapshot().references.map(reference => ({ ...reference,
    range: { ...reference.range } }))
  const add = useCallback((selection: ReferenceSelection) => {
    if (draft.isReadOnly()) return false
    if (!draft.snapshot().ready) { setNotice('问题草稿尚未就绪，请稍后重试。'); return false }
    const snapshot = snapshotReference(selection.snapshot)
    if (!snapshot || snapshot.workspaceKey !== workspaceKey || !sources.current.has(snapshot.sourceId)) return false
    if (!snapshot.source) { setNotice('来源未登记，不能加入引用。'); return false }
    const candidate: QuestionReferenceInput = { referenceId: crypto.randomUUID(), source: snapshot.source,
      range: { ...snapshot.range, kind: snapshot.kind } as QuestionReferenceInput['range'],
      copy: snapshot.text, sourceName: snapshot.sourceName }
    const current = inputs()
    if (current.some(reference => questionReferenceKey(reference) === questionReferenceKey(candidate))) return true
    draft.change(draft.snapshot().question, [...current, candidate], snapshot.basis ? [snapshot.basis] : [])
    return true
  }, [draft, workspaceKey])
  const select = useCallback((selection: ReferenceSelection | null, gesture?: object) => {
    if (draft.isReadOnly()) return
    if (selection && (selection.snapshot.workspaceKey !== workspaceKey || !sources.current.has(selection.snapshot.sourceId))) return
    if (selection) {
      const snapshot = snapshotReference(selection.snapshot)
      selection = snapshot ? { snapshot, anchor: selection.anchor } : null
    }
    view.current.pending = selection
    setPending(selection)
    if (gesture && !gestures.current.has(gesture)) {
      gestures.current.add(gesture)
      if (selection && view.current.open) add(selection)
    }
  }, [workspaceKey, add])
  const clearSelection = useCallback((sourceId: string) => {
    if (view.current.pending?.snapshot.sourceId === sourceId) {
      view.current.pending = null
      setPending(null)
    }
  }, [])
  const register = useCallback((source: ReferenceSource) => {
    if (sources.current.has(source.sourceId)) throw new Error(`Duplicate reference source: ${source.sourceId}`)
    sources.current.set(source.sourceId, source)
    return () => {
      if (sources.current.get(source.sourceId) === source) {
        sources.current.delete(source.sourceId)
        clearSelection(source.sourceId)
      }
    }
  }, [clearSelection])
  const setOpen = (value: boolean) => {
    rememberComposerView(workspaceKey, { open: value })
    view.current.open = value
    setOpenState(value)
    view.current.pending = null
    setPending(null)
  }
  const addImages = async (files: readonly AgentImageSource[]) => {
    if (!images || !files.length || uploading.current || creating.current || !draft.snapshot().ready || draft.isReadOnly()) return
    if (inputs().filter(reference => reference.source.kind === 'image' || reference.source.kind === 'pdf-region').length
      + files.length > MODEL_MESSAGE_IMAGE_LIMIT
      || inputs().length + files.length > 64) {
      toast.warning(`每条消息最多附带 ${MODEL_MESSAGE_IMAGE_LIMIT} 张图片，请先移除部分附件或引用。`); return
    }
    uploading.current = true; setAddingImages(true); setNotice(''); setOpen(true)
    try {
      for (const file of files) {
        const image = await images.upload(file)
        if (!draft.snapshot().ready || draft.isReadOnly()) return
        const current = inputs()
        if (current.some(reference => reference.source.kind === 'image' &&
          reference.source.image.sha256 === image.sha256 && reference.source.image.name === image.name)) continue
        if (current.length >= 64) throw new Error('引用已满，请先移除部分引用。')
        draft.change(draft.snapshot().question, [...current, { referenceId: crypto.randomUUID(),
          source: { kind: 'image', activityId: images.activityId, image }, sourceName: image.name, copy: image.name,
          range: { kind: 'text', start: 0, end: image.name.length } }])
      }
    } catch (error) { toast.error(error instanceof Error && !('code' in error) ? error.message : '图片添加失败，请重新添加。') }
    finally { uploading.current = false; setAddingImages(false) }
  }
  const ask = () => {
    const selected = view.current.pending
    if (!selected) return
    if (!sources.current.get(selected.snapshot.sourceId)) { setNotice('来源当前不可用，请重新选择。'); return }
    if (!add(selected)) return
    setOpen(true)
    setNotice('')
  }
  const addPdfText = (input: PdfTextInput) => {
    if (!draft.snapshot().ready || draft.isReadOnly()) return false
    const copy = input.copy.trim()
    if (!copy || copy.length > PDF_TEXT_MAX_LENGTH) return false
    const current = inputs()
    if (current.length >= 64) { toast.warning('引用已满，请先移除部分引用。'); return false }
    const reference: QuestionReferenceInput = { referenceId: crypto.randomUUID(),
      source: { kind: 'pdf-text', activityId: input.activityId, documentId: input.documentId,
        page: input.page, text: copy },
      sourceName: input.sourceName, copy, range: { kind: 'text', start: 0, end: copy.length } }
    const parsed = questionReferenceInputSchema.safeParse(reference)
    if (!parsed.success) { toast.error('文字引用不符合当前草稿格式。'); return false }
    const key = questionReferenceKey(parsed.data)
    if (current.some(item => questionReferenceKey(item) === key)) { setOpen(true); setNotice(''); return true }
    draft.change(draft.snapshot().question, [...current, parsed.data])
    setOpen(true); setNotice('')
    return true
  }
  const addPdfCrop = async (input: PdfCropInput) => {
    if (!images || uploading.current || creating.current || !draft.snapshot().ready || draft.isReadOnly()
      || input.activityId !== images.activityId) return false
    if (inputs().filter(reference => reference.source.kind === 'image' || reference.source.kind === 'pdf-region').length
      >= MODEL_MESSAGE_IMAGE_LIMIT || inputs().length >= 64) {
      toast.warning(`每条消息最多附带 ${MODEL_MESSAGE_IMAGE_LIMIT} 张图片，请先移除部分附件或引用。`); return false
    }
    uploading.current = true; setAddingPdfCrop(true); setNotice('')
    try {
      const image = await images.upload(input.image)
      if (!draft.snapshot().ready || draft.isReadOnly()) return false
      const current = inputs()
      const reference: QuestionReferenceInput = { referenceId: crypto.randomUUID(),
        source: { kind: 'pdf-region', activityId: input.activityId, documentId: input.documentId,
          page: input.page, image },
        sourceName: input.copy, copy: input.copy, range: { kind: 'text', start: 0, end: input.copy.length } }
      const parsed = questionReferenceInputSchema.safeParse(reference)
      if (!parsed.success) throw new Error('选区引用不符合当前草稿格式。')
      const key = questionReferenceKey(parsed.data)
      if (current.some(item => questionReferenceKey(item) === key)) { setOpen(true); return true }
      if (current.filter(item => item.source.kind === 'image' || item.source.kind === 'pdf-region').length
        >= MODEL_MESSAGE_IMAGE_LIMIT || current.length >= 64) throw new Error('引用已满，请先移除部分图片或引用。')
      draft.change(draft.snapshot().question, [...current, parsed.data])
      setOpen(true)
      return true
    } catch (error) {
      toast.error(error instanceof Error && !('code' in error) ? error.message : '选区引用添加失败，请重试。')
      return false
    } finally { uploading.current = false; setAddingPdfCrop(false) }
  }
  const remove = (id: string) => {
    draft.change(draft.snapshot().question, inputs().filter(reference => reference.referenceId !== id))
  }
  const setQuestion = (text: string) => { draft.change(text, inputs()) }
  const locate = async (reference: WorkspaceReference) => {
    const sequence = ++locateSequence.current
    if (reference.workspaceKey !== workspaceKey || !reference.source) { setNotice('引用属于其他工作区，当前无法定位。'); return }
    const fallback = reference.source.kind === 'course-field' || reference.source.kind === 'component'
      ? '原来源已不可用，引用副本仍保留。' : '原文件已不可用，引用副本仍保留。'
    const showFailure = (message: string) => {
      setNotice('')
      toast.warning(message, { id: `reference-locate-${reference.id}` })
    }
    try {
      const result = await sources.current.get(reference.sourceId)?.locate(reference)
      if (sequence !== locateSequence.current) return
      if (result?.ok) setNotice('已定位引用来源。')
      else showFailure(result?.reason ?? fallback)
    } catch { if (sequence === locateSequence.current) showFailure(fallback) }
  }
  const submit: ReferencesController['submit'] = async pluginRefs => {
    if (!receiver || !actionState.ready) { setNotice('真实 Agent 尚未接入，暂不能发送；问题与引用会自动保存在原工作区。'); return }
    if (!deliveryReady) { setNotice('本次发送方式尚未就绪，原问题与引用仍保留。'); return }
    if (creating.current || uploading.current || !draft.snapshot().question.trim()) return
    creating.current = true; setBusy(true)
    try {
      const draftToken = draft.capture().token
      const token = draftToken + ':' + JSON.stringify(receiver)
      const handsOffToSession = receiver.location === 'local' && receiver.receiverId.startsWith('teaching-agent:')
      const items = actions.snapshot().items
      // Only question actions are ever resumed from a draft token; an execution record has no draft.
      const pending = items.find(item => !isExecutionAction(item.input)
        && item.input.draft.token + ':' + JSON.stringify(item.input.receiver) === token
        && !['accepted', 'cancelled', 'failed'].includes(item.phase))
      if (pending) { setNotice('仍在沿原请求核实这次问题，请查看待发与接收记录。'); return }
      const remembered = actionIds.current.get(token)
      const previous = items.find(item => item.input.requestId === remembered)
      const requestId = remembered && !previous ? remembered : crypto.randomUUID()
      actionIds.current.set(token, requestId)
      await actions.create({ requestId, receiver, ...(pluginRefs?.length ? { pluginRefs } : {}),
        ...(delivery && receiver.receiverId.startsWith('teaching-agent:') ? { delivery } : {}) })
      // The action now owns a durable copy. A delayed receipt must not keep its text
      // in the composer or clear anything the student has added since sending.
      if (handsOffToSession && draft.acknowledge(draftToken)) void draft.protect().catch(() => {})
      onCreated?.()
      setNotice('已保留这次问题，可继续编辑；接收情况见下方记录。')
      return true
    } catch { setNotice('这次问题尚未可靠保留，未继续派发。请保留此页，原文仍可复制。') }
    finally { creating.current = false; setBusy(false) }
  }
  const resolveConflict = async (side: 'local' | 'other') => {
    const conflict = draft.snapshot().conflict
    if (!conflict) return
    const chosen = side === 'local' ? conflict.local : conflict.other
    try {
      await draft.resolve(chosen.question, chosen.references.map(reference => ({ ...reference, range: { ...reference.range } })), chosen.bases, chosen.skills)
      setNotice(side === 'local' ? '已采用本页草稿。' : '已采用另一版本。')
    } catch { setNotice('草稿分歧尚未完成选择，请稍后重试。') }
  }
  const conflict = state.conflict ? {
    local: { question: state.conflict.local.question, references: displayReferences(state.conflict.local.references, workspaceKey), skills: state.conflict.local.skills },
    other: { question: state.conflict.other.question, references: displayReferences(state.conflict.other.references, workspaceKey), skills: state.conflict.other.skills },
  } : undefined
  const value: ReferencesController = { workspaceKey, open, setOpen, question: state.question, setQuestion, references: refs, viewActive,
    ...(images ? { addImages, addingImages, addPdfCrop, addingPdfCrop, imageSubject: images.subject } : {}),
    addPdfText,
    ...(skillCatalog ? { skills: { ...skillCatalog, selected: state.skills ?? skillCatalog.defaults ?? [], explicit: state.skills !== undefined, choose: skills => {
      const current = draft.snapshot()
      if (!current.ready || draft.isReadOnly() || skillCatalog.loading || skillCatalog.error || skillCatalog.isCurrent?.() === false) return
      draft.selectSkills(skills)
    } } } : {}),
    pending, select, clearSelection, ask, remove, locate, register, submit, busy,
    notice, sendAvailable: !!receiver && actionState.ready && actionState.active, connecting, draftReady: state.ready, readOnly: draft.isReadOnly(),
    draftError: state.error, ...(conflict ? { draftConflict: conflict } : {}), draftConflictReady: state.conflictReady,
    resolveDraftConflict: resolveConflict }
  return <ReferencesContext.Provider value={value}>{children}</ReferencesContext.Provider>
}
