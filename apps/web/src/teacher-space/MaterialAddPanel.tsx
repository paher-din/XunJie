import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Button, ConfirmationDialog, SelectField } from '@xunjie/ui/foundation'
import { Icon, type IconName } from '@xunjie/ui/icons'
import { teacherMaterialFileLimit } from '@xunjie/contracts/teacher-library'
import { draftUpload, type DraftUpload, type PublicMaterial } from './task-design'
import { fileGlyph, glyphOf, kindOf, metaOf, sizeText } from './material-display'
import { libraryError, type TeacherLibraryClient, type TeacherLibraryItem, type TeacherLibraryList } from './teacher-library'
import { peekLibraryList, readLibraryList } from './library-cache'

type MaterialKind = 'text' | 'link' | 'reference'
type FieldKey = 'title' | 'text' | 'url' | 'material'
type FieldErrors = Partial<Record<FieldKey, string>>
/** 一行文件自己的上传状态：进度条跟着行走，不跟提交走。 */
type Transfer = { state: 'uploading' | 'ready' | 'failed'; offset: number; size: number; error?: string }
export type StagedMaterial = {
  key: string
  input: { upload: DraftUpload } | { material: PublicMaterial }
  source?: TeacherLibraryItem
  confirmDuplicate?: boolean
  transfer?: Transfer
}
const fieldOrder: FieldKey[] = ['title', 'text', 'url', 'material']
const uploadFailure = (reason: unknown) => (reason as { code?: string })?.code
  ? libraryError(reason) : '上传没有完成，请检查连接后重试。'
const allKinds: { value: MaterialKind; label: string; icon: IconName }[] = [
  { value: 'text', label: '文本', icon: 'material-text' },
  { value: 'link', label: '链接', icon: 'link' },
  { value: 'reference', label: '课程资料库', icon: 'library' },
]

/** 拖入文件时用的一层计数器：经过子元素会连续触发 enter/leave，只在真正离开时收起高亮。 */
export function useFileDrop(onFiles: (files: File[]) => void, enabled: boolean) {
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)
  const reset = () => { depth.current = 0; setDragging(false) }
  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files')
  const handlers = {
    onDragEnter(event: DragEvent) {
      event.preventDefault()
      if (!carriesFiles(event) || !enabled) return
      depth.current += 1; setDragging(true)
    },
    onDragOver(event: DragEvent) {
      event.preventDefault()
      if (!carriesFiles(event)) return
      event.dataTransfer.dropEffect = enabled ? 'copy' : 'none'
      if (enabled && !dragging) setDragging(true)
    },
    onDragLeave(event: DragEvent) {
      if (!carriesFiles(event)) return
      event.preventDefault(); depth.current = Math.max(0, depth.current - 1)
      if (!depth.current) setDragging(false)
    },
    onDrop(event: DragEvent) {
      event.preventDefault(); event.stopPropagation()
      if (!carriesFiles(event)) return
      // 面板关掉上传时也要吃掉这次放下，别让浏览器直接打开文件。
      reset()
      if (!enabled) return
      const files = Array.from(event.dataTransfer.files)
      if (files.length) onFiles(files)
    },
  }
  return { dragging, reset, handlers }
}

type Props = {
  id: string; title: string; disabled: boolean; initialFiles?: File[]
  library: TeacherLibraryClient; targetTaskId?: string; existing?: PublicMaterial[]
  destination?: (locked: boolean) => ReactNode
  onBusy?: (value: boolean) => void
  /** 文件一进待添加就调用；返回这行之后提交时要用的输入（草稿给已传完的材料，资料库给已传完分片的会话）。 */
  onUpload: (input: { upload: DraftUpload }, report: (offset: number) => void) => Promise<StagedMaterial['input']>
  onCommit: (item: StagedMaterial, progress: (offset: number) => void) => Promise<TeacherLibraryItem | null>
  onClose: () => void
}

export function MaterialAddPanel({ id: draftId, title: heading, disabled, initialFiles, library, targetTaskId,
  existing = [], destination, onBusy, onUpload, onCommit, onClose }: Props) {
  const kinds = targetTaskId ? allKinds : allKinds.slice(0, 2)
  const [kind, setKind] = useState<MaterialKind>('text')
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [url, setUrl] = useState('')
  const [materialId, setMaterialId] = useState('')
  const [scope, setScope] = useState('all')
  const [catalog, setCatalog] = useState<TeacherLibraryList | null>(() =>
    library.subject && library.courseId ? peekLibraryList(library.subject, library.courseId) ?? null : null)
  const [attempt, setAttempt] = useState(0)
  const [sourceError, setSourceError] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [working, setWorking] = useState(false)
  const lock = useRef(false)
  const [uploadError, setUploadError] = useState('')
  const [uploadNotice, setUploadNotice] = useState('')
  const [staged, setStaged] = useState<StagedMaterial[]>([])
  const [duplicate, setDuplicate] = useState<{ key: string; title: string } | null>(null)
  const [started, setStarted] = useState(false)
  const activeSelect = useRef<{ itemId: string; version: number; requestId: string } | null>(null)
  const trayScroll = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const zone = useRef<HTMLButtonElement>(null)
  const panelObserver = useRef<ResizeObserver | null>(null)
  const fieldRefs = useRef<Partial<Record<FieldKey, HTMLElement | null>>>({})
  const kindButtons = useRef<(HTMLButtonElement | null)[]>([])
  const [panelHeight, setPanelHeight] = useState<number>()
  const busy = disabled || working
  const transferring = staged.some(entry => entry.transfer?.state === 'uploading')
  const transferFailed = staged.some(entry => entry.transfer?.state === 'failed')
  const destinationLocked = busy || started || staged.some(entry => !!entry.transfer)
  const kindIndex = kinds.findIndex(entry => entry.value === kind)
  const trayOpen = staged.length > 0 || !!uploadError
  useEffect(() => {
    if (kind !== 'reference') return
    let live = true
    setSourceError('')
    // 与资料库列表共用同一份读缓存：刚看过资料库再打开面板，直接就有可选材料。
    const load = library.subject && library.courseId
      ? readLibraryList(library.subject, library.courseId, library)
      : library.list()
    void Promise.resolve(load).then(value => {
      if (live && value) setCatalog(value)
    }).catch(reason => { if (live) setSourceError(libraryError(reason)) })
    return () => { live = false }
  }, [library, kind, attempt])

  const available = (catalog?.items ?? []).filter(item => {
    const taskIds = item.taskIds ?? (item.taskId ? [item.taskId] : [])
    if (targetTaskId && taskIds.includes(targetTaskId) && !item.editable) return false
    if (scope !== 'all' && !(taskIds.includes(scope) || (scope === 'general' && taskIds.length === 0))) return false
    if (staged.some(entry => entry.source?.groupKey === item.groupKey && entry.source.version === item.version)) return false
    return !existing.some(material => material.sourceLibraryItemId === item.itemId
      && material.sourceLibraryVersion === item.version)
  })
  const uniqueItems = [...new Map(available.map(item => [item.groupKey, item])).values()]
  const setBusy = (value: boolean) => { lock.current = value; setWorking(value); onBusy?.(value) }
  const patchTransfer = (key: string, patch: Partial<Transfer>) => setStaged(current => current.map(entry =>
    entry.key === key && entry.transfer ? { ...entry, transfer: { ...entry.transfer, ...patch } } : entry))
  /** 一行文件从加入待添加起就自己开始传；传完后这行的第二行从进度条换成大小。 */
  const uploadRow = async (key: string, upload: DraftUpload) => {
    try {
      const input = await onUpload({ upload }, offset => patchTransfer(key, { offset }))
      setStaged(current => current.map(entry => entry.key === key
        ? { ...entry, input, transfer: { state: 'ready', offset: upload.file.size, size: upload.file.size } }
        : entry))
    } catch (reason) {
      patchTransfer(key, { state: 'failed', offset: upload.offset, error: uploadFailure(reason) })
    }
  }
  const retryUpload = (key: string) => {
    const entry = staged.find(row => row.key === key)
    if (!entry?.transfer || lock.current || !('upload' in entry.input)) return
    setStaged(current => current.map(row => row.key === key && row.transfer
      ? { ...row, transfer: { state: 'uploading', offset: row.transfer.offset, size: row.transfer.size } }
      : row))
    void uploadRow(key, entry.input.upload)
  }
  const addFiles = (files: File[]) => {
    if (lock.current || disabled) return
    const accepted = files.filter(file => file.size > 0 && file.size <= teacherMaterialFileLimit)
    setUploadNotice(files.filter(file => !accepted.includes(file)).map(file =>
      file.name + (file.size ? ' 超过 50 MB' : ' 是空文件')).join('，'))
    const rows = accepted.map(file => ({ key: crypto.randomUUID(), input: { upload: draftUpload(file) },
      transfer: { state: 'uploading' as const, offset: 0, size: file.size } }))
    setStaged(current => [...current, ...rows])
    for (const row of rows) void uploadRow(row.key, row.input.upload)
  }
  const firstFiles = useRef(initialFiles)
  useEffect(() => {
    if (firstFiles.current) { addFiles(firstFiles.current); firstFiles.current = undefined }
  }, [])
  const zoneDrop = useFileDrop(addFiles, !busy)
  useEffect(() => {
    const node = trayScroll.current
    node?.scrollTo?.({ top: node.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [staged.length])
  const attachPanel = useCallback((node: HTMLDivElement | null) => {
    panelObserver.current?.disconnect()
    if (!node) return
    const measure = () => {
      const height = node.offsetHeight
      if (height) setPanelHeight(height + 8)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    panelObserver.current = observer
  }, [])


  const clearError = (key: FieldKey) => setErrors(current => ({ ...current, [key]: undefined }))
  const submit = async () => {
    if (busy || lock.current) return
    const name = title.trim()
    const next: FieldErrors = {}
    if (kind !== 'reference' && !name) next.title = '请填写材料名称。'
    if (kind === 'text' && !text.trim()) next.text = '请填写材料内容。'
    let link = ''
    if (kind === 'link') {
      try { const parsed = new URL(url.trim()); if (['http:', 'https:'].includes(parsed.protocol)) link = parsed.href } catch { /* invalid */ }
      if (!link) next.url = '使用 http 或 https 开头的完整网址。'
    }
    const source = uniqueItems.find(item => item.itemId === materialId)
    if (kind === 'reference' && !source) next.material = '请选择资料。'
    setErrors(next)
    const invalid = fieldOrder.find(key => next[key])
    if (invalid) { fieldRefs.current[invalid]?.focus(); return }
    setBusy(true)
    try {
      let material: PublicMaterial
      if (kind === 'reference' && targetTaskId && source) {
        const previous = activeSelect.current
        const requestId = previous?.itemId === source.itemId && previous.version === source.version ? previous.requestId : crypto.randomUUID()
        activeSelect.current = { itemId: source.itemId, version: source.version, requestId }
        material = await library.select(source, targetTaskId, requestId)
        activeSelect.current = null
      } else material = kind === 'text' ? { title: name, text } : { title: name, url: link }
      setStaged(current => [...current, { key: crypto.randomUUID(), input: { material }, source }])
      setTitle(''); setText(''); setUrl(''); setMaterialId(''); setUploadError('')
    } catch (reason) { setErrors({ material: libraryError(reason) }) }
    finally { setBusy(false) }
  }

  const commitAll = async (queue = staged) => {
    if (!queue.length || busy || lock.current) return
    // 还没传完的行不能被当成可提交项；传失败的行先重试或移除。
    if (queue.some(entry => entry.transfer && entry.transfer.state !== 'ready')) return
    setBusy(true); setStarted(true); setUploadError('')
    try {
      for (const entry of queue) {
        const repeated = await onCommit(entry, offset => patchTransfer(entry.key, { offset, state: 'uploading' }))
        if (repeated) {
          // 重复响应会结束这次分片会话。这一行回到未上传，确认后从头再传。
          setStaged(current => current.map(row => row.key === entry.key && 'upload' in row.input
            ? { ...row, input: { upload: draftUpload(row.input.upload.file) },
                transfer: { state: 'ready', offset: 0, size: row.input.upload.file.size } }
            : row))
          setDuplicate({ key: entry.key, title: repeated.title })
          return
        }
        setStaged(current => current.filter(row => row.key !== entry.key))
      }
      onClose()
    } catch (reason) { setUploadError(libraryError(reason)) }
    finally { setBusy(false) }
  }
  const confirmDuplicate = () => {
    const queue = staged.map(entry => entry.key === duplicate?.key
      ? { ...entry, confirmDuplicate: true, key: crypto.randomUUID(),
        input: 'upload' in entry.input ? { upload: draftUpload(entry.input.upload.file) } : entry.input,
        transfer: 'upload' in entry.input
          ? { state: 'ready' as const, offset: 0, size: entry.input.upload.file.size } : entry.transfer } : entry)
    setDuplicate(null); setStaged(queue); void commitAll(queue)
  }
  const removeStaged = (key: string) => setStaged(current => current.filter(entry => entry.key !== key))
  const onKindKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    let next = -1
    if (step) next = (index + step + kinds.length) % kinds.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = kinds.length - 1
    if (next < 0) return
    event.preventDefault()
    setKind(kinds[next]!.value); setErrors({})
    kindButtons.current[next]?.focus()
  }

  return <>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay pc-overlay" />
        <Dialog.Content id={draftId} className={'st-dialog t-material-dialog' + (trayOpen ? ' is-expanded' : '')} aria-describedby={undefined}
          {...zoneDrop.handlers}
          onInteractOutside={event => { if (lock.current) event.preventDefault() }}
          onOpenAutoFocus={event => { event.preventDefault(); zone.current?.focus({ preventScroll: true }) }}
          onEscapeKeyDown={event => {
            // 归属下拉自己处理 Esc；Radix 只在最外层关闭面板。
            if (lock.current || document.querySelector('.ui-select-popup:not([data-closed])')) event.preventDefault()
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submit() }
          }}>
          <div className="st-dialog-head">
            <Dialog.Title className="st-dialog-title">{heading}</Dialog.Title>
            <Dialog.Close asChild><button type="button" className="pc-x" disabled={busy} aria-label="关闭添加材料面板"><Icon name="close" size={18} /></button></Dialog.Close>
          </div>
          <div className="t-material-main">
            <div className="st-dialog-body t-material-dialog-body">
              <button ref={zone} type="button" className={'t-upload-zone t-material-drop' + (zoneDrop.dragging ? ' is-dragging' : '')}
                aria-label="选择要上传的文件" aria-describedby={`t-material-drop-hint-${draftId}`} disabled={busy}
                onClick={() => fileInput.current?.click()}>
                <span className="t-upload-zone-icon" aria-hidden="true"><Icon name="upload-minimalistic" size={24} /></span>
                <span className="t-upload-zone-title">{zoneDrop.dragging ? '松开即可上传' : '拖入文件，或点击选择'}</span>
                <span className="t-upload-zone-hint" id={`t-material-drop-hint-${draftId}`}>单个文件不超过 50 MB</span>
              </button>
              <input ref={fileInput} className="t-upload-input" type="file" multiple hidden tabIndex={-1} aria-hidden="true"
                onChange={event => {
                  const files = Array.from(event.currentTarget.files ?? [])
                  event.currentTarget.value = ''
                  if (files.length) addFiles(files)
                }} />
              {uploadNotice && <p className="t-material-upload-notice" role="status">
                <Icon name="danger-triangle" size={13} /><span>{uploadNotice}</span></p>}
              {destination?.(destinationLocked)}
              <p className="t-material-or"><span>或按类型添加</span></p>
              <div className="t-material-kinds" data-kinds={kinds.length} role="tablist" aria-label="材料类型">
                <span className="t-material-kinds-thumb" aria-hidden="true" style={{ transform: `translateX(${kindIndex * 100}%)` }} />
                {kinds.map((entry, index) => <button key={entry.value} ref={node => { kindButtons.current[index] = node }} type="button"
                  role="tab" id={`t-material-tab-${entry.value}-${draftId}`} aria-selected={kind === entry.value}
                  aria-controls={`t-material-panel-${entry.value}-${draftId}`} tabIndex={kind === entry.value ? 0 : -1}
                  className="t-material-kind" disabled={busy} onClick={() => { setKind(entry.value); setErrors({}) }}
                  onKeyDown={event => onKindKey(event, index)}>
                  <Icon name={entry.icon} size={15} /><span>{entry.label}</span>
                </button>)}
              </div>
              <div className="t-material-form">
                {kind !== 'reference' && <label className="t-field">
                  <span className="t-field-heading">材料名称</span>
                  <input ref={node => { fieldRefs.current.title = node }} value={title} maxLength={300} disabled={busy}
                    aria-invalid={!!errors.title || undefined}
                    aria-describedby={errors.title ? `t-material-error-title-${draftId}` : undefined}
                    onChange={event => { setTitle(event.target.value); clearError('title') }} />
                  {errors.title && <span className="t-material-error" id={`t-material-error-title-${draftId}`}>{errors.title}</span>}
                </label>}
                <div className="t-material-panel" style={panelHeight === undefined ? undefined : { height: panelHeight }}>
                  <div className="t-material-panel-inner" ref={attachPanel}>
                    <div role="tabpanel" id={`t-material-panel-text-${draftId}`} aria-labelledby={`t-material-tab-text-${draftId}`} hidden={kind !== 'text'}>
                      <label className="t-field">
                        <span className="t-field-heading">材料内容</span>
                        <textarea ref={node => { fieldRefs.current.text = node }} rows={4} maxLength={20000} value={text} disabled={busy}
                          aria-invalid={!!errors.text || undefined}
                          aria-describedby={errors.text ? `t-material-error-text-${draftId}` : undefined}
                          onChange={event => { setText(event.target.value); clearError('text') }} />
                        {errors.text && <span className="t-material-error" id={`t-material-error-text-${draftId}`}>{errors.text}</span>}
                      </label>
                    </div>
                    <div role="tabpanel" id={`t-material-panel-link-${draftId}`} aria-labelledby={`t-material-tab-link-${draftId}`} hidden={kind !== 'link'}>
                      <label className="t-field">
                        <span className="t-field-heading">链接地址</span>
                        <input ref={node => { fieldRefs.current.url = node }} type="url" value={url} disabled={busy} placeholder="https://"
                          aria-invalid={!!errors.url || undefined} aria-describedby={errors.url ? `t-material-error-url-${draftId}` : undefined}
                          onChange={event => { setUrl(event.target.value); clearError('url') }} />
                        {errors.url && <span className="t-material-error" id={`t-material-error-url-${draftId}`}>{errors.url}</span>}
                      </label>
                    </div>
                    <div role="tabpanel" id={`t-material-panel-reference-${draftId}`} aria-labelledby={`t-material-tab-reference-${draftId}`} hidden={kind !== 'reference'}>
                      <div className="t-field"><span className="t-field-heading">资料归属</span>
                        <SelectField label="资料归属" value={scope} disabled={busy} options={[
                          { value: 'all', label: '全部' }, { value: 'general', label: '课程通用材料' },
                          ...(catalog?.tasks ?? []).map(task => ({ value: task.taskId, label: task.title })),
                        ]} onChange={value => { setScope(value); setMaterialId('') }} />
                      </div>
                      <div className="t-field"><span className="t-field-heading">已有材料</span>
                        {!catalog && !sourceError
                          ? <span className="t-skeleton-input t-skeleton-select" aria-hidden="true" />
                          : <SelectField label="已有材料" value={materialId} disabled={busy || !uniqueItems.length}
                            placeholder={catalog && !uniqueItems.length ? '没有可选资料' : '选择资料'}
                            options={uniqueItems.map(item => ({ value: item.itemId, label: item.title,
                              description: item.taskTitle ?? '课程通用材料' }))}
                            onChange={value => { setMaterialId(value); clearError('material') }} />}
                        {errors.material && <span role="alert" className="t-material-error">{errors.material}</span>}
                        {(sourceError || catalog?.tasks.some(task => task.error)) && <span role="alert" className="t-material-error">
                          {sourceError || '部分任务资料暂时无法读取。'}
                          <button type="button" className="t-material-retry" onClick={() => setAttempt(n => n + 1)}>重试</button>
                        </span>}
                        {!sourceError && !catalog && <span role="status" aria-label="正在读取课程资料" />}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="st-dialog-foot t-material-actions">
              <Button variant="primary" disabled={busy} onClick={() => void submit()}>加入待添加</Button>
            </div>

            <aside className="t-material-tray" aria-label="待添加的材料" aria-hidden={trayOpen ? undefined : true}>
              <div className="t-material-tray-head">
                <span className="t-material-tray-title">待添加</span>
                {staged.length > 0 && <span className="t-material-tray-count">{staged.length}</span>}
              </div>
              <div className="t-material-tray-scroll" ref={trayScroll}>
                <ul className="t-material-tray-list">
                  {staged.map(item => {
                    const input = item.input
                    const file = 'upload' in input ? input.upload.file : null
                    const material = 'material' in input ? input.material : null
                    const name = file?.name ?? material!.title
                    const meta = file ? sizeText(file.size) : metaOf(material!, new Map())
                    const transfer = item.transfer
                    const percent = transfer?.size ? Math.min(100, Math.round(transfer.offset / transfer.size * 100)) : 0
                    return <li className={'t-material-tray-row' + (transfer?.state === 'uploading' ? ' t-material-uploading' : '')}
                      key={item.key}>
                      <span className="t-material-tile" data-kind={material ? kindOf(material) : 'file'} aria-hidden="true">
                        <Icon name={file ? fileGlyph(name, file.type) : glyphOf(material!)} size={15} />
                      </span>
                      <span className="t-material-copy">
                        <span className="t-material-name" title={name}>{name}</span>
                        {transfer?.state === 'uploading'
                          ? <span className="t-material-progress-line">
                            <span className="t-material-progress" role="progressbar" aria-label={`正在上传 ${name}`}
                              aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${percent}%` }} /></span>
                            <span className="t-material-upload-value">{percent}%</span>
                          </span>
                          : transfer?.state === 'failed'
                            ? <span className="t-material-meta t-material-upload-failed" role="alert">
                              <span className="t-material-failed-text">{transfer.error}</span>
                              <button type="button" className="t-material-retry" disabled={busy}
                                onClick={() => retryUpload(item.key)}>重试</button>
                            </span>
                            : <span className="t-material-meta" title={meta}>{meta}</span>}
                      </span>
                      <button type="button" className="t-material-stage-remove" data-stage-remove={item.key}
                        aria-label={`从待添加中移除：${name}`} disabled={busy}
                        onClick={() => removeStaged(item.key)}>
                        <Icon name="close" size={13} />
                      </button>
                    </li>
                  })}
                  {uploadError && <li className="t-material-tray-card">
                    <p className="t-material-upload-error" role="alert">
                      <span>{uploadError}</span>
                      <button type="button" disabled={busy} className="t-material-retry" onClick={() => void commitAll()}>重试</button>
                    </p>
                  </li>}
                </ul>
              </div>
              <div className="t-material-tray-foot">
                <Button variant="primary" disabled={!staged.length || busy || transferring || transferFailed}
                  onClick={() => void commitAll()}>全部添加</Button>
              </div>
            </aside>
          </div>
          <p className="t-sr-only" role="status">
            {staged.length ? `待添加 ${staged.length} 项` : ''}
          </p>
        </Dialog.Content>
      </Dialog.Portal>
    <ConfirmationDialog open={!!duplicate} title="添加相同资料？" description={`此归属中已有「${duplicate?.title ?? ''}」。继续添加将保留两份条目。`}
      confirmLabel="仍然添加" onConfirm={confirmDuplicate} onClose={() => setDuplicate(null)} />
  </>
}
