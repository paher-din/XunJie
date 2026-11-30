import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Button, SelectField, type SelectChoice } from '@xunjie/ui/foundation'
import { Icon, type IconName } from '@xunjie/ui/icons'
import type { TeacherCourse } from './data'
import { draftUpload, uploadDraftFile, type DraftUpload, type PublicMaterial, type TaskDesignClient } from './task-design'

type MaterialKind = 'text' | 'link' | 'reference'
type ReleaseMaterials = { materials: { materialId: string; title: string }[] }
type FieldKey = 'title' | 'text' | 'url' | 'source' | 'material'
type FieldErrors = Partial<Record<FieldKey, string>>
type Progress = { name: string; mediaType: string; offset: number; size: number }
type StagedItem = { key: number; material: PublicMaterial }

const UPLOAD_LIMIT = 50 * 1024 * 1024
const UPLOAD_LIMIT_TEXT = '50 MB'
const kinds: { value: MaterialKind; label: string; icon: IconName }[] = [
  { value: 'text', label: '文本', icon: 'text-square' },
  { value: 'link', label: '链接', icon: 'link' },
  { value: 'reference', label: '课程资料库', icon: 'library' },
]
const codeExtensions = new Set(['sv', 'svh', 'v', 'vh', 'py', 'ts', 'tsx', 'js', 'jsx', 'json', 'c', 'h', 'cpp', 'hpp', 'java', 'rs', 'go', 'sh', 'sql'])
const fieldOrder: FieldKey[] = ['title', 'text', 'url', 'source', 'material']

const extensionOf = (title: string) => title.includes('.') ? title.split('.').at(-1)!.toLowerCase() : ''
const sizeText = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
  : bytes >= 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${bytes} B`

function fileGlyph(title: string, mediaType: string): IconName {
  if (codeExtensions.has(extensionOf(title))) return 'file-code'
  const type = mediaType.toLowerCase()
  if (type.includes('presentation') || type.includes('powerpoint')) return 'file-presentation'
  if (type.includes('spreadsheet') || type.includes('excel') || type.includes('csv')) return 'file-spreadsheet'
  if (type.startsWith('video/')) return 'file-video-camera'
  if (type.startsWith('image/')) return 'file-image'
  if (type.includes('zip') || type.includes('javascript') || type.includes('json')) return 'file-code'
  return 'file-text'
}

function glyphOf(item: PublicMaterial): IconName {
  if ('assetId' in item) return fileGlyph(item.title, item.mediaType)
  if ('releaseId' in item) return 'library'
  if ('url' in item) return 'link'
  return 'text-square'
}

function kindOf(item: PublicMaterial) {
  return 'assetId' in item ? 'file' : 'releaseId' in item ? 'release' : 'url' in item ? 'link' : 'text'
}

function metaOf(item: PublicMaterial, releaseTitles: Map<string, string>): string {
  if ('assetId' in item) return `${extensionOf(item.title).toUpperCase() || '文件'} · ${sizeText(item.byteLength)}`
  if ('releaseId' in item) {
    const release = releaseTitles.get(item.releaseId)
    return release ? `引用自《${release}》` : '引用自课程资料库'
  }
  if ('url' in item) {
    try {
      const url = new URL(item.url)
      return `链接 · ${url.host}${url.pathname === '/' ? '' : url.pathname}`
    } catch { return '链接' }
  }
  return `文本 · ${item.text.trim().length.toLocaleString('zh-CN')} 字`
}

/** 拖入文件时用的一层计数器：经过子元素会连续触发 enter/leave，只在真正离开时收起高亮。 */
function useFileDrop(onFiles: (files: File[]) => void, enabled: boolean) {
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

export function DraftMaterials({ course, client, draftId, ensureDraft, materials, disabled, onBusy, onChange }: {
  course: TeacherCourse; client: TaskDesignClient; draftId: string; ensureDraft?: () => Promise<string>
  materials: PublicMaterial[]; disabled: boolean
  onBusy: (value: boolean) => void; onChange: (value: PublicMaterial[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<MaterialKind>('text')
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [url, setUrl] = useState('')
  const [source, setSource] = useState('')
  const [materialId, setMaterialId] = useState('')
  const [available, setAvailable] = useState<ReleaseMaterials['materials']>([])
  const [sourceState, setSourceState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState<Progress>({ name: '', mediaType: '', offset: 0, size: 0 })
  const [uploadError, setUploadError] = useState('')
  const [uploadNotice, setUploadNotice] = useState('')
  const [staged, setStaged] = useState<StagedItem[]>([])
  const pending = useRef<DraftUpload[]>([])
  const nextStageKey = useRef(0)
  const quietKey = useRef<number | null>(null)
  const trayScroll = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const zone = useRef<HTMLButtonElement>(null)
  const panelObserver = useRef<ResizeObserver | null>(null)
  const fieldRefs = useRef<Partial<Record<FieldKey, HTMLElement | null>>>({})
  const kindButtons = useRef<(HTMLButtonElement | null)[]>([])
  const [panelHeight, setPanelHeight] = useState<number>()
  const sourceRequest = useRef(0)
  const queueRunning = useRef(false)
  const lastDraft = useRef(draftId)
  const releases = course.tasks.flatMap(task => task.releases.map(release => ({ ...release, taskId: task.taskId, title: task.title })))
  const releaseTitles = new Map(releases.map(release => [release.releaseId, release.title]))
  const releaseOptions: SelectChoice[] = releases.map(release => ({
    value: release.releaseId, label: release.title,
    description: `发布于 ${new Date(release.publishedAt).toLocaleDateString('zh-CN')}`,
  }))
  const busy = disabled || uploading
  const canRetry = pending.current.length > 0 && !uploading
  const percent = progress.size ? Math.min(100, Math.round(progress.offset / progress.size * 100)) : 0
  const kindIndex = kinds.findIndex(entry => entry.value === kind)
  // 待添加面板只在有东西可等的时候长出来：暂存、上传中、或者上次上传没成功。
  const trayOpen = staged.length > 0 || uploading || !!uploadError

  // 类型切换与错误插入都会改变表单高度：面板高度跟内容走，过渡把它接住而不是跳一帧。
  // 观察器挂在内容节点上而不是靠挂载时机测一次——浮窗重开时内容会先以 0 高挂上。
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

  // 换到别的任务时，上一份任务里还没提交的暂存不能跟过去。
  useEffect(() => {
    if (lastDraft.current === draftId) return
    lastDraft.current = draftId
    setStaged([])
  }, [draftId])

  // 新的一行落在面板底部，面板自己跟过去，不然要点开才看得见刚放进去的东西。
  // 只在“变多”或“开始上传”时滚：重开面板不该把看过的位置甩到底部。
  const traySeen = useRef({ count: staged.length, uploading })
  useEffect(() => {
    const seen = traySeen.current
    const grew = staged.length > seen.count || (uploading && !seen.uploading)
    traySeen.current = { count: staged.length, uploading }
    const node = trayScroll.current
    if (!grew || !node) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    node.scrollTo({ top: node.scrollHeight, behavior: reduce ? 'auto' : 'smooth' })
  }, [staged.length, uploading])

  const clearError = (key: FieldKey) => setErrors(current => {
    if (!current[key]) return current
    const next = { ...current }; delete next[key]; return next
  })

  const loadSource = async (value: string) => {
    const request = ++sourceRequest.current
    setSource(value); setMaterialId(''); setAvailable([]); setErrors(current => ({ ...current, source: undefined, material: undefined }))
    const release = releases.find(item => item.releaseId === value)
    if (!release) { setSourceState('idle'); return }
    setSourceState('loading')
    try {
      const result = await client.request<ReleaseMaterials>({ action: 'release', taskId: release.taskId, releaseId: release.releaseId })
      if (request !== sourceRequest.current) return
      setAvailable(result.materials); setSourceState('ready')
    } catch {
      if (request === sourceRequest.current) setSourceState('error')
    }
  }

  const normalizedUrl = () => {
    try {
      const parsed = new URL(url.trim())
      return ['http:', 'https:'].includes(parsed.protocol) ? parsed.toString() : ''
    } catch { return '' }
  }

  const focusField = (key: FieldKey) => {
    if (key === 'source') document.getElementById(`t-material-source-${draftId}`)?.focus()
    else if (key === 'material') document.getElementById(`t-material-existing-${draftId}`)?.focus()
    else fieldRefs.current[key]?.focus()
  }

  /** quietRow：刚传完的那一行接在进度行原来的位置上，不再重放一次入场。 */
  const stage = (material: PublicMaterial, quietRow = false) => {
    const key = nextStageKey.current++
    if (quietRow) quietKey.current = key
    setStaged(current => [...current, { key, material }])
  }

  /** 表单只负责把材料放进待添加；真正写进任务草稿的是面板右下角的「全部添加」。 */
  const submit = () => {
    if (busy) return
    const name = title.trim()
    const next: FieldErrors = {}
    const link = kind === 'link' ? normalizedUrl() : ''
    if (!name) next.title = '填写名称，学生才能在学习页认出这份材料。'
    if (kind === 'text' && !text.trim()) next.text = '填写材料内容。'
    if (kind === 'link' && !link) next.url = '使用 http 或 https 开头的完整网址。'
    if (kind === 'reference' && !source) next.source = '先选择来源任务。'
    if (kind === 'reference' && source && !materialId) next.material = '再选择要引用的材料。'
    setErrors(next)
    const invalid = fieldOrder.find(key => next[key])
    if (invalid) { focusField(invalid); return }
    const material: PublicMaterial = kind === 'text' ? { title: name, text }
      : kind === 'link' ? { title: name, url: link }
        : { title: name, releaseId: source, materialId }
    stage(material)
    setTitle(''); setText(''); setUrl(''); setMaterialId(''); setErrors({})
    fieldRefs.current.title?.focus()
  }

  const commitAll = () => {
    if (!staged.length || busy) return
    onChange([...materials, ...staged.map(item => item.material)])
    setStaged([])
    setOpen(false)
  }

  const removeStaged = (key: number) => {
    const index = staged.findIndex(item => item.key === key)
    setStaged(current => current.filter(item => item.key !== key))
    requestAnimationFrame(() => {
      const buttons = document.querySelectorAll<HTMLButtonElement>('.t-material-tray [data-stage-remove]')
      if (!buttons.length) { zone.current?.focus({ preventScroll: true }); return }
      buttons[Math.min(Math.max(index, 0), buttons.length - 1)]?.focus({ preventScroll: true })
    })
  }

  /** 顺序上传待处理队列；失败时队列保留，重试从原字节位置继续。 */
  const runQueue = async () => {
    if (queueRunning.current || disabled || !pending.current.length) return
    queueRunning.current = true
    setUploadError(''); setUploading(true); onBusy(true)
    try {
      while (pending.current.length) {
        const item = pending.current[0]!
        const targetDraftId = ensureDraft ? await ensureDraft() : draftId
        setProgress({ name: item.file.name, mediaType: item.file.type, offset: item.offset, size: item.file.size })
        const material = await uploadDraftFile(client, targetDraftId, item, offset =>
          setProgress(current => ({ ...current, offset })))
        pending.current.shift()
        stage(material, true)
        setProgress(current => ({ ...current, offset: item.file.size }))
      }
    } catch {
      setUploadError('上传没有完成，可以重试。')
    } finally {
      queueRunning.current = false
      setUploading(false); onBusy(false)
    }
  }

  const addFiles = (files: File[]) => {
    if (disabled || queueRunning.current) return
    setUploadError(''); setUploadNotice('')
    const accepted = files.filter(file => file.size <= UPLOAD_LIMIT)
    const oversized = files.length - accepted.length
    if (oversized) setUploadNotice(oversized === 1
      ? `「${files.find(file => file.size > UPLOAD_LIMIT)!.name}」超过 ${UPLOAD_LIMIT_TEXT}，无法上传。`
      : `${oversized} 个文件超过 ${UPLOAD_LIMIT_TEXT}，无法上传。`)
    if (accepted.length) pending.current.push(...accepted.map(draftUpload))
    void runQueue()
  }
  const listDrop = useFileDrop(addFiles, !busy)
  const zoneDrop = useFileDrop(addFiles, !busy)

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

  const progressRow = (rowClass: string, glyphSize: number) => <li className={`${rowClass} t-material-uploading`}>
    <span className="t-material-tile" data-kind="file" aria-hidden="true">
      <Icon name={fileGlyph(progress.name, progress.mediaType)} size={glyphSize} />
    </span>
    <span className="t-material-copy">
      <span className="t-material-name" title={progress.name}>{progress.name}</span>
      <span className="t-material-progress-line">
        <span className="t-material-progress" role="progressbar" aria-label={`正在上传 ${progress.name}`}
          aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${percent}%` }} /></span>
        <span className="t-material-upload-value">{percent}%</span>
      </span>
    </span>
  </li>

  return <section className="t-editor-section">
    <header className="t-editor-section-head"><h3>学习材料</h3></header>
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {materials.length || (uploading && !open)
        ? <ul className="t-material-list" {...listDrop.handlers}>
          <li className="t-material-item">
            <Dialog.Trigger asChild>
              <button type="button" className={'t-material-add' + (listDrop.dragging ? ' is-dragging' : '')} aria-label="添加学习材料" disabled={disabled}>
                <span className="t-material-tile is-add" aria-hidden="true"><Icon name="add" size={16} /></span>
                <span className="t-material-add-label">{listDrop.dragging ? '松开即可上传' : '添加'}</span>
                {staged.length > 0 && <span className="t-material-add-count" aria-hidden="true">{staged.length}</span>}
              </button>
            </Dialog.Trigger>
          </li>
          {materials.map((item, index) => {
            const meta = metaOf(item, releaseTitles)
            return <li className="t-material-item" key={index}>
              <span className="t-material-tile" data-kind={kindOf(item)} aria-hidden="true">
                <Icon name={glyphOf(item)} size={16} />
              </span>
              <span className="t-material-copy">
                <span className="t-material-name" title={item.title}>{item.title}</span>
                <span className="t-material-meta" title={meta}>{meta}</span>
              </span>
              <button type="button" className="t-material-remove" aria-label={`移除材料：${item.title}`}
                disabled={disabled} onClick={() => onChange(materials.filter((_, position) => position !== index))}>
                <Icon name="trash-bin-trash" size={14} />
              </button>
            </li>
          })}
          {uploading && !open && progressRow('t-material-item', 16)}
        </ul>
        : <Dialog.Trigger asChild>
          <button type="button" className={'t-material-empty' + (listDrop.dragging ? ' is-dragging' : '')}
            aria-label="添加学习材料" disabled={disabled} {...listDrop.handlers}>
            <span className="t-material-empty-tile" aria-hidden="true"><Icon name="add" size={20} /></span>
            <span className="t-material-empty-label">{listDrop.dragging ? '松开即可上传' : '添加'}</span>
            {staged.length > 0 && <span className="t-material-add-count" aria-hidden="true">{staged.length}</span>}
          </button>
        </Dialog.Trigger>}

      <Dialog.Portal>
        <Dialog.Overlay className="overlay pc-overlay" />
        <Dialog.Content className={'st-dialog t-material-dialog' + (trayOpen ? ' is-expanded' : '')} aria-describedby={undefined}
          {...zoneDrop.handlers}
          onOpenAutoFocus={event => { event.preventDefault(); zone.current?.focus({ preventScroll: true }) }}
          onEscapeKeyDown={event => {
            // 归属下拉自己处理 Esc；Radix 只在最外层关闭面板。
            if (document.querySelector('.t-material-dialog [data-ui-select-trigger][data-popup-open]')) event.preventDefault()
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submit() }
          }}>
          <div className="st-dialog-head">
            <Dialog.Title className="st-dialog-title">添加学习材料</Dialog.Title>
            <Dialog.Close asChild><button type="button" className="pc-x" aria-label="关闭添加材料面板"><Icon name="close" size={18} /></button></Dialog.Close>
          </div>
          <div className="t-material-main">
            <div className="st-dialog-body t-material-dialog-body">
              <button ref={zone} type="button" className={'t-upload-zone t-material-drop' + (zoneDrop.dragging ? ' is-dragging' : '')}
                aria-label="选择要上传的文件" aria-describedby={`t-material-drop-hint-${draftId}`} disabled={busy}
                onClick={() => fileInput.current?.click()}>
                <span className="t-upload-zone-icon" aria-hidden="true"><Icon name="upload-minimalistic" size={24} /></span>
                <span className="t-upload-zone-title">{zoneDrop.dragging ? '松开即可上传' : '拖入文件，或点击选择'}</span>
                <span className="t-upload-zone-hint" id={`t-material-drop-hint-${draftId}`}>单个文件不超过 {UPLOAD_LIMIT_TEXT}</span>
              </button>
              <input ref={fileInput} className="t-upload-input" type="file" multiple hidden tabIndex={-1} aria-hidden="true"
                onChange={event => {
                  const files = Array.from(event.currentTarget.files ?? [])
                  event.currentTarget.value = ''
                  if (files.length) addFiles(files)
                }} />
              {uploadNotice && <p className="t-material-upload-notice" role="status">
                <Icon name="danger-triangle" size={13} /><span>{uploadNotice}</span></p>}
              <p className="t-material-or"><span>或按类型添加</span></p>
              <div className="t-material-kinds" role="tablist" aria-label="材料类型">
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
                <label className="t-field">
                  <span className="t-field-heading">材料名称</span>
                  <input ref={node => { fieldRefs.current.title = node }} value={title} maxLength={300} disabled={busy}
                    aria-invalid={!!errors.title || undefined}
                    aria-describedby={errors.title ? `t-material-error-title-${draftId}` : undefined}
                    onChange={event => { setTitle(event.target.value); clearError('title') }} />
                  {errors.title && <span className="t-material-error" id={`t-material-error-title-${draftId}`}>{errors.title}</span>}
                </label>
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
                      {releases.length ? <>
                        <div className="t-field">
                          <span className="t-field-heading">来源任务</span>
                          <SelectField label="来源任务" id={`t-material-source-${draftId}`} value={source} options={releaseOptions}
                            placeholder="选择任务版本" disabled={busy} aria-invalid={!!errors.source || undefined}
                            aria-describedby={errors.source ? `t-material-error-source-${draftId}` : undefined}
                            onChange={value => void loadSource(value)} />
                          {errors.source && <span className="t-material-error" id={`t-material-error-source-${draftId}`}>{errors.source}</span>}
                        </div>
                        <div className="t-field">
                          <span className="t-field-heading">已有材料</span>
                          <SelectField label="已有材料" id={`t-material-existing-${draftId}`} value={materialId} placeholder="选择材料"
                            disabled={busy || !source || sourceState === 'loading'} aria-invalid={!!errors.material || undefined}
                            aria-describedby={errors.material ? `t-material-error-material-${draftId}` : undefined}
                            options={available.map(item => ({ value: item.materialId, label: item.title }))}
                            onChange={value => {
                              setMaterialId(value); clearError('material')
                              const item = available.find(row => row.materialId === value)
                              if (item && !title.trim()) setTitle(item.title)
                            }} />
                          {errors.material
                            ? <span className="t-material-error" id={`t-material-error-material-${draftId}`}>{errors.material}</span>
                            : source && (sourceState === 'loading' || sourceState === 'error' || !available.length) && <span className="t-material-hint">
                              {sourceState === 'loading' ? '正在读取该版本的材料…'
                                : sourceState === 'error' ? <span role="alert">无法读取该任务的材料。
                                  <button type="button" className="t-material-retry" onClick={() => void loadSource(source)}>重试</button></span>
                                  : '这个版本没有公开材料。'}
                            </span>}
                        </div>
                      </> : <p className="t-material-hint">本课程还没有已发布的任务版本，暂时不能引用已有材料。</p>}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="st-dialog-foot t-material-actions">
              <Button variant="primary" disabled={busy} onClick={submit}>上传</Button>
            </div>

            <aside className="t-material-tray" aria-label="待添加的材料" aria-hidden={trayOpen ? undefined : true}>
              <div className="t-material-tray-head">
                <span className="t-material-tray-title">待添加</span>
                {staged.length > 0 && <span className="t-material-tray-count">{staged.length}</span>}
              </div>
              <div className="t-material-tray-scroll" ref={trayScroll}>
                <ul className="t-material-tray-list">
                  {staged.map(item => {
                    const meta = metaOf(item.material, releaseTitles)
                    return <li className={'t-material-tray-row' + (item.key === quietKey.current ? ' is-quiet' : '')} key={item.key}>
                      <span className="t-material-tile" data-kind={kindOf(item.material)} aria-hidden="true">
                        <Icon name={glyphOf(item.material)} size={15} />
                      </span>
                      <span className="t-material-copy">
                        <span className="t-material-name" title={item.material.title}>{item.material.title}</span>
                        <span className="t-material-meta" title={meta}>{meta}</span>
                      </span>
                      <button type="button" className="t-material-stage-remove" data-stage-remove={item.key}
                        aria-label={`从待添加中移除：${item.material.title}`} disabled={disabled}
                        onClick={() => removeStaged(item.key)}>
                        <Icon name="close" size={13} />
                      </button>
                    </li>
                  })}
                  {uploading && progressRow('t-material-tray-row', 15)}
                  {uploadError && <li className="t-material-tray-card">
                    <p className="t-material-upload-error" role="alert">
                      <span>{uploadError}</span>
                      {canRetry && <button type="button" className="t-material-retry" onClick={() => addFiles([])}>重试</button>}
                    </p>
                  </li>}
                </ul>
              </div>
              <div className="t-material-tray-foot">
                <Button variant="primary" disabled={!staged.length || busy} onClick={commitAll}>全部添加</Button>
              </div>
            </aside>
          </div>
          <p className="t-sr-only" role="status">
            {staged.length ? `待添加 ${staged.length} 项` : ''}
          </p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </section>
}
