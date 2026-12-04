import { useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Button, FilterRail, SearchField, SelectField } from '@xunjie/ui/foundation'
import { fileIconName, Icon } from '@xunjie/ui/icons'
import { EmptyState } from '@xunjie/ui/empty'
import { toast } from '@xunjie/ui/feedback'
import type { SessionSubject } from '../product/agent-sessions'
import type { TeacherCourse, TeacherTask } from './data'
import { MaterialAddPanel } from './MaterialAddPanel'
import { LibraryItemEditor } from './LibraryItemEditor'
import { forgetLibraryFiles, forgetLibraryList, peekLibraryFile, peekLibraryList, readLibraryList, storeLibraryFile, storeLibraryList } from './library-cache'
import { useDelayedFlag } from '../lib/useDelayedFlag'
import { libraryError, TeacherLibraryClient, type TeacherLibraryItem, type TeacherLibraryList } from './teacher-library'
import { LibraryPreviewDialog, type LibraryPreviewView } from './LibraryPreviewDialog'
import { previewKind, type PreviewFile, type RelativePreviewAsset } from '../product/file-preview/file-kind'

/* 归属色签：同一任务恒定同色——用 taskId 的稳定散列取色，与列表顺序、任务改名都无关。
   课程通用与「多个任务」落不到唯一任务，走中性 chip 不占色。 */
const TAG_TONES = ['blue', 'teal', 'green', 'amber', 'rose', 'violet'] as const

function toneOfTask(taskId?: string | null) {
  if (!taskId) return null
  let hash = 2166136261
  for (let index = 0; index < taskId.length; index += 1) {
    hash ^= taskId.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return TAG_TONES[(hash >>> 0) % TAG_TONES.length]
}

const MATERIAL_TYPE_LABELS: [RegExp, string][] = [
  [/pdf/, 'PDF'], [/markdown/, 'Markdown'], [/presentation|powerpoint/, '演示文稿'],
  [/spreadsheet|csv|excel/, '表格'], [/zip|compressed/, '压缩包'],
  [/^image\//, '图片'], [/^video\//, '视频'], [/^audio\//, '音频'], [/^text\//, '文本'],
]

function materialTypeText(mediaType: string) {
  const normalized = mediaType.toLowerCase()
  return MATERIAL_TYPE_LABELS.find(([pattern]) => pattern.test(normalized))?.[1] ?? (mediaType || '文件')
}

function materialSizeText(byteLength: number) {
  if (!byteLength) return '大小未知'
  if (byteLength < 1024) return `${byteLength} B`
  if (byteLength < 1024 * 1024) return `${(byteLength / 1024).toFixed(1)} KB`
  return `${(byteLength / 1024 / 1024).toFixed(1)} MB`
}

function materialFileName(title: string, mediaType: string) {
  if (/\.\w{1,8}$/.test(title)) return title
  const normalized = mediaType.toLowerCase()
  const extension = normalized.includes('pdf') ? '.pdf' : normalized.includes('markdown') ? '.md'
    : normalized.includes('presentation') ? '.pptx' : normalized.includes('spreadsheet') ? '.xlsx'
      : normalized.includes('zip') ? '.zip' : normalized.startsWith('image/') ? '.png'
        : normalized.startsWith('video/') ? '.mp4' : normalized.startsWith('audio/') ? '.mp3'
          : normalized.startsWith('text/') ? '.txt' : ''
  return title + extension
}

function materialIcon(title: string, mediaType: string) {
  return fileIconName(title, mediaType)
}

const TASK_RECENTS_KEY = 'xj.teacher-task-recents.v1'
/* 筛选里的「课程通用」是一个伪任务号：它和新增面板的目标取值一致，真任务号都是 UUID，不会撞。 */
const GENERAL_SCOPE = 'general'
/* 轨道上的「全部」用伪任务号承载 null，避免把空值塞进按钮。 */
const ALL_SCOPE = 'all'
const recentTasksKey = (courseId: string) => `${TASK_RECENTS_KEY}:${courseId}`
function readRecentTasks(course: TeacherCourse) {
  let stored: unknown = []
  try { stored = JSON.parse(window.localStorage.getItem(recentTasksKey(course.courseId)) ?? '[]') } catch { stored = [] }
  const known = course.tasks.map(task => task.taskId)
  const recent = Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string' && known.includes(id)) : []
  const unique = [...new Set(recent)]
  for (const id of known) {
    if (unique.length >= 3) break
    if (!unique.includes(id)) unique.push(id)
  }
  return unique.slice(0, 3)
}
function rememberTask(courseId: string, ids: string[]) {
  try { window.localStorage.setItem(recentTasksKey(courseId), JSON.stringify(ids)) } catch { /* private mode can reject writes */ }
}

/** Three recent task shortcuts plus a menu that can reach every task. */
function TaskScopeBar({ tasks, recents, value, onSelect }: {
  tasks: Pick<TeacherTask, 'taskId' | 'title'>[]; recents: string[]; value: string | null; onSelect: (id: string | null) => void
}) {  const [open, setOpen] = useState(false)
  const more = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const quick = recents.flatMap(id => tasks.filter(task => task.taskId === id))
  const remaining = tasks.filter(task => !recents.includes(task.taskId))
  useEffect(() => {
    if (!open) return
    const first = menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    if (first) first.focus({ preventScroll: true })
    else menu.current?.focus({ preventScroll: true })
    const outside = (event: PointerEvent) => { if (!more.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  const choose = (id: string) => {
    setOpen(false)
    onSelect(id)
    trigger.current?.focus({ preventScroll: true })
  }
  const showMore = tasks.length > 3
  const items = [
    { id: ALL_SCOPE, label: '全部' },
    ...(tasks.length > 0 ? [{ id: GENERAL_SCOPE, label: '课程通用' }] : []),
    ...quick.map(task => ({ id: task.taskId, label: task.title, tooltip: task.title, className: 't-task-filter-tab' })),
  ]
  return <div className="t-task-scope">
    <FilterRail ariaLabel="按归属筛选资料" items={items} value={value ?? ALL_SCOPE}
      onChange={id => onSelect(id === ALL_SCOPE ? null : id)}
      trailing={showMore ? <div className="t-task-more" ref={more}>
        <button ref={trigger} type="button" className={'t-task-more-trigger' + (open ? ' open' : '')}
          disabled={!tasks.length} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? 't-task-scope-more' : undefined}
          onClick={() => setOpen(current => !current)}>
          <span>更多</span><Icon name="alt-arrow-down" size={14} />
        </button>
        <div id="t-task-scope-more" ref={menu} className={'t-task-more-menu' + (open ? ' on' : '')} role="menu" aria-label="更多任务"
          tabIndex={-1} inert={!open} onKeyDown={event => {
            if (event.key === 'Tab') { setOpen(false); return }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
            event.preventDefault()
            const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
            const index = options.indexOf(document.activeElement as HTMLButtonElement)
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
              : index < 0 ? (event.key === 'ArrowDown' ? 0 : options.length - 1)
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
            options[next]?.focus()
          }}>
          {remaining.length ? remaining.map(task => <button key={task.taskId} type="button" role="menuitemradio" aria-checked={false}
            className="t-task-more-item" onClick={() => choose(task.taskId)}>
            <span className="t-task-more-label">{task.title}</span>
          </button>) : <button type="button" role="menuitemradio" aria-checked={false} disabled className="t-task-more-item">
            <span className="t-task-more-label">没有更多任务</span>
          </button>}
        </div>
      </div> : undefined} />
  </div>
}

export function LibraryPane({ course, subject, revision, readOnly }: {
  course: TeacherCourse; subject: SessionSubject; revision: number; readOnly: boolean
}) {
  const client = useMemo(() => new TeacherLibraryClient(subject, course.courseId), [subject, course.courseId])
  // 上一份列表先上屏：页签切回来是零等待，只有完全没读过才让骨架承接。
  const [catalog, setCatalog] = useState<TeacherLibraryList | null>(() => peekLibraryList(subject, course.courseId) ?? null)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [taskFilter, setTaskFilter] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [recents, setRecents] = useState(() => readRecentTasks(course))
  const [adding, setAdding] = useState(false)
  const [target, setTarget] = useState<string | null>(null)
  const [editing, setEditing] = useState<TeacherLibraryItem | null>(null)
  const [peek, setPeek] = useState<LibraryPreviewView | null>(null)
  const [peekClosing, setPeekClosing] = useState(false)
  const [reading, setReading] = useState('')
  const peekRequest = useRef<{ id: number; controller: AbortController; itemId: string } | null>(null)
  const peekSequence = useRef(0)
  const peekReturnFocus = useRef<HTMLElement | null>(null)
  const closeTimer = useRef(0)
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())
  const libraryRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const working = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const refresh = () => {
    forgetLibraryList(subject, course.courseId)
    forgetLibraryFiles(subject, course.courseId)
    setAttempt(n => n + 1)
  }
  useEffect(() => () => {
    peekRequest.current?.controller.abort()
    window.clearTimeout(closeTimer.current)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    let live = true
    let loading = false
    setError('')
    const pull = async (force: boolean) => {
      if (loading) return
      loading = true
      try {
        const list = force
          ? await client.list(controller.signal)
          : await readLibraryList(subject, course.courseId, client)
        if (!live || controller.signal.aborted) return
        storeLibraryList(subject, course.courseId, list)
        setCatalog(list); setError('')
      } catch (reason) {
        if (!live || controller.signal.aborted) return
        if ((reason as { code?: string })?.code === 'forbidden') {
          forgetLibraryList(subject, course.courseId)
          setCatalog(null); setAdding(false); setEditing(null)
          peekRequest.current?.controller.abort()
          window.clearTimeout(closeTimer.current)
          setPeek(null); setPeekClosing(false); setReading('')
          setError(libraryError(reason))
          return
        }
        // 已画出的列表不被一次失败的校准清掉；只有完全没有内容时才让错误状态接管。
        if (peekLibraryList(subject, course.courseId) === undefined) setError(libraryError(reason))
      } finally { loading = false }
    }
    // 任务设计里存过稿或发布过，列表的归属任务可能已变；手动刷新与提交后同理。旧列表继续在屏上。
    void pull(revision > 0 || attempt > 0)
    const foreground = () => { if (document.visibilityState === 'visible') void pull(false) }
    const timer = window.setInterval(foreground, 60_000)
    window.addEventListener('focus', foreground)
    document.addEventListener('visibilitychange', foreground)
    return () => {
      live = false
      controller.abort(); clearInterval(timer); window.removeEventListener('focus', foreground)
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [client, subject, course.courseId, revision, attempt])

  const tasks = [...new Map([...(catalog?.tasks ?? []), ...course.tasks]
    .map(task => [task.taskId, task] as const)).values()]
  const known = tasks.map(task => task.taskId)
  const taskTitleById = new Map(tasks.map(task => [task.taskId, task.title] as const))
  const shortcuts = [...new Set([...recents.filter(id => known.includes(id)), ...known])].slice(0, 3)
  const chooseTask = (id: string | null) => {
    setTaskFilter(id)
    // 「课程通用」不是任务，不进最近任务槽。
    if (!id || id === GENERAL_SCOPE || shortcuts.includes(id)) return
    const next = [id, ...shortcuts].slice(0, 3)
    setRecents(next); rememberTask(course.courseId, next)
  }
  const destinations = [{ value: GENERAL_SCOPE, label: '课程通用材料' }, ...tasks.map(t => ({ value: t.taskId, label: t.title }))]
  const all = catalog?.items ?? []
  const term = query.trim().toLocaleLowerCase()
  const byGroup = new Map<string, TeacherLibraryItem>()
  for (const item of all) {
    const taskIds = item.taskIds ?? (item.taskId ? [item.taskId] : [])
    // 「课程通用」只看没有任务归属的资料；选中具体任务时仍按任务号过滤。
    if (taskFilter === GENERAL_SCOPE ? taskIds.length > 0 : taskFilter && !taskIds.includes(taskFilter)) continue
    const titles = item.taskTitles ?? (item.taskTitle ? [item.taskTitle] : [])
    if (term && ![item.title, ...titles, materialTypeText(item.mediaType), item.kind === 'link' ? '链接' : ''].join(' ')
      .toLocaleLowerCase().includes(term)) continue
    if (!byGroup.has(item.groupKey) || item.editable) byGroup.set(item.groupKey, item)
  }
  const failed = catalog?.tasks.filter(task => task.error
    && (!taskFilter || (taskFilter !== GENERAL_SCOPE && task.taskId === taskFilter)))
  const visibleItems = [...byGroup.values()]
  const peekItems = visibleItems
  const belongOf = (item: TeacherLibraryItem) => {
    const taskIds = item.taskIds ?? (item.taskId ? [item.taskId] : [])
    const titles = item.taskTitles?.length ? item.taskTitles : item.taskTitle ? [item.taskTitle] : []
    const onlyTaskId = taskIds.length === 1 ? taskIds[0] : null
    return taskIds.length > 1 ? `${taskIds.length} 个任务`
      : onlyTaskId ? titles[0] ?? taskTitleById.get(onlyTaskId) ?? '原任务' : '课程通用材料'
  }
  const peekMetaOf = (item: TeacherLibraryItem) => {
    if (item.kind === 'link') return `链接 · ${belongOf(item)}`
    return `${materialTypeText(item.mediaType)} · ${materialSizeText(item.byteLength)} · ${belongOf(item)}`
  }

  const abortPeek = () => {
    peekRequest.current?.controller.abort()
    peekRequest.current = null
    setReading(current => current && current === peek?.item.itemId ? '' : current)
  }
  const finishClose = (itemId: string, focus: boolean) => {
    window.clearTimeout(closeTimer.current)
    setPeek(null)
    setPeekClosing(false)
    setReading(current => current === itemId ? '' : current)
    if (!focus) return
    if (listRef.current) listRef.current.inert = false
    const row = rowRefs.current.get(itemId)
    if (!row?.isConnected) return
    // 等 Radix 真正卸载它的焦点陷阱后再落焦点，否则会被 Dialog 的卸载抢回 body。
    window.setTimeout(() => {
      if (!row.isConnected) return
      row.focus({ preventScroll: true })
    }, 50)
  }
  const closePeek = (focus = true) => {
    if (!peek || peekClosing) return
    abortPeek()
    const itemId = peek.item.itemId
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      finishClose(itemId, focus)
      return
    }
    setPeekClosing(true)
    // 240ms 是运动时长；与末帧同一拍卸载，避免白纸在目标行上多停一帧。
    closeTimer.current = window.setTimeout(() => finishClose(itemId, focus), 240)
  }
  const openPeek = (item: TeacherLibraryItem, trigger?: HTMLElement | null) => {
    window.clearTimeout(closeTimer.current)
    setPeekClosing(false)
    if (trigger) peekReturnFocus.current = trigger
    else if (!peekReturnFocus.current?.isConnected) peekReturnFocus.current = rowRefs.current.get(item.itemId) ?? null
    const sameKey = peek?.key === `${item.itemId}:${item.version}`
    // 已读完的同版本直接复用；同版本正在读则沿用原请求。关闭时 abort 过、但旧 view 还留在
    // 退场帧上的情况不能早退，否则会卡在 loading 且再也没有请求。
    if (sameKey && (peek.status === 'ready' || (peek.status === 'loading' && peekRequest.current?.itemId === item.itemId))) return
    abortPeek()
    setReading('')
    const base: Omit<LibraryPreviewView, 'file' | 'assets' | 'status' | 'error' | 'progress'> = {
      key: `${item.itemId}:${item.version}`,
      item,
      kind: item.kind,
      title: item.title,
      meta: peekMetaOf(item),
      fileName: item.kind === 'link' ? item.title : materialFileName(item.title, item.mediaType),
      url: item.kind === 'link' ? item.url ?? '' : '',
      stage: 'reading',
    }
    // 链接只有地址，直接换态；不读 blob、不锁列表、不出骨架。
    if (item.kind === 'link') {
      setPeek({ ...base, file: null, assets: [], status: 'ready', error: '', progress: null })
      return
    }
    // 文本资料的内联正文就在列表行里，本地拼成文件即可；已发布到任务的文本只有服务端字节，
    // 和文件走同一条分片读取。两条路都交给 FilePreview，同一份 .md 不因来源不同换一套排版。
    const inlineText = item.kind === 'text' ? item.text ?? '' : ''
    if (inlineText) {
      setPeek({ ...base, file: { blob: new Blob([inlineText], { type: item.mediaType || 'text/plain' }),
        name: base.fileName, mediaType: item.mediaType }, assets: [], status: 'ready', error: '', progress: null })
      return
    }
    const cached = peekLibraryFile(subject, course.courseId, item)
    if (cached) {
      setPeek({ ...base, file: cached.file, assets: cached.assets, status: 'ready', error: '', progress: null })
      return
    }
    setPeek({ ...base, file: null, assets: [], status: 'loading', error: '', progress: { loaded: 0, total: item.byteLength } })
    const id = ++peekSequence.current
    const controller = new AbortController()
    peekRequest.current = { id, controller, itemId: item.itemId }
    setReading(item.itemId)
    void (async () => {
      try {
        const blob = await client.read(item, controller.signal, loaded => {
          if (peekRequest.current?.id !== id) return
          setPeek(current => current?.key === base.key ? { ...current, progress: { loaded, total: item.byteLength } } : current)
        })
        if (controller.signal.aborted || peekRequest.current?.id !== id) return
        const file: PreviewFile = { blob, name: base.fileName, mediaType: item.mediaType }
        let assets: RelativePreviewAsset[] = []
        if (previewKind(file.name, file.mediaType) === 'html') {
          const siblings = all.filter(candidate => candidate.itemId !== item.itemId && candidate.kind === 'file'
            && candidate.groupKey === item.groupKey && previewKind(candidate.title, candidate.mediaType) !== 'unsupported'
            && /^(?:text\/|image\/|audio\/|video\/|application\/(?:json|javascript|xml|octet-stream))/.test(candidate.mediaType))
            .slice(0, 48)
          setPeek(current => current?.key === base.key ? { ...current, stage: 'preparing' } : current)
          const loaded = await Promise.allSettled(siblings.map(async sibling => ({
            name: sibling.title,
            mediaType: sibling.mediaType,
            blob: await client.read(sibling, controller.signal),
          })))
          if (controller.signal.aborted || peekRequest.current?.id !== id) return
          assets = loaded.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
        }
        storeLibraryFile(subject, course.courseId, item, { file, assets })
        if (peekRequest.current?.id !== id) return
        setPeek(current => current?.key === base.key
          ? { ...current, file, assets, status: 'ready', error: '', progress: null, stage: 'reading' } : current)
      } catch (reason) {
        if (controller.signal.aborted || peekRequest.current?.id !== id) return
        setPeek(current => current?.key === base.key
          ? { ...current, status: 'error', error: libraryError(reason), progress: null, stage: 'reading' } : current)
      } finally {
        if (peekRequest.current?.id === id) {
          peekRequest.current = null
          setReading('')
        }
      }
    })()
  }
  const openItem = (item: TeacherLibraryItem, trigger: HTMLButtonElement) => {
    openPeek(item, trigger)
  }
  const peekIndex = peek ? peekItems.findIndex(item => item.itemId === peek.item.itemId) : -1
  const stepPeek = (delta: number) => {
    if (peekIndex < 0) return
    const next = peekItems[peekIndex + delta]
    if (!next) return
    const row = rowRefs.current.get(next.itemId) ?? null
    openPeek(next, row)
    window.requestAnimationFrame(() => row?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  }
  const openAdd = () => { setTarget(taskFilter); setAdding(true) }
  const mayAdd = !readOnly && !!catalog
  const loading = !catalog && !error
  const showSkeleton = useDelayedFlag(loading)
  const showReading = useDelayedFlag(!!reading)
  return <div className="t-library" ref={libraryRef} aria-busy={loading || undefined}>
    <div className="t-library-toolbar">
      <div className="t-library-scope"><TaskScopeBar tasks={tasks} recents={shortcuts} value={taskFilter} onSelect={chooseTask} /></div>
      <div className="t-library-tools">
        <SearchField ariaLabel="搜索资料" placeholder="搜索资料" value={query} onChange={setQuery} />
        <Dialog.Root open={adding} onOpenChange={next => { if (!working.current) { if (next) openAdd(); else setAdding(false) } }}>
          <Dialog.Trigger asChild><Button ref={trigger} variant="primary" className="t-library-upload-button" disabled={!mayAdd}>
            <Icon name="upload-minimalistic" size={15} />上传资料
          </Button></Dialog.Trigger>
          {adding && <MaterialAddPanel id="t-library-upload-panel" title="上传资料" library={client} disabled={readOnly}
            destination={locked => <div className="t-field"><span>归属任务</span>
              <SelectField label="归属任务" options={destinations} value={target ?? 'general'} disabled={locked}
                onChange={value => setTarget(value === 'general' ? null : value)} /></div>}
            onBusy={value => { working.current = value }}
            onClose={() => setAdding(false)}
            onUpload={async ({ upload }, report) => { await client.stage(upload, target, report); return { upload } }}
            onCommit={async ({ input, key, confirmDuplicate }, progress) => {
              let result
              if ('upload' in input) result = await client.upload(input.upload, target, progress, confirmDuplicate)
              else if ('url' in input.material || 'text' in input.material)
                result = await client.add(input.material, target, key, confirmDuplicate)
              else throw new Error('Unexpected library input')
              if (result.duplicate) return result.duplicate.item
              if (!result.item) throw { code: 'corrupt' }
              toast.success(`已添加「${result.item.title}」`)
              chooseTask(target); setQuery(''); refresh()
              return null
            }} />}
        </Dialog.Root>
      </div>
    </div>
    {loading && <>{showSkeleton && <LibraryListSkeleton belong={!taskFilter} />}
      <span className="t-sr-only" role="status" aria-label="正在读取课程资料" /></>}
    {(error || !!failed?.length) && <EmptyState scale="row" tone="danger" role="alert" icon={<Icon name="danger-triangle" size={16} />}
      title={failed?.length ? '部分任务的资料没有读出来' : '资料列表没有读出来'}
      description={failed?.length
        ? `其他资料照常可用；重试会重新读取缺的那部分：${failed.map(task => task.title).join('、')}。`
        : '学校这次没有返回资料列表；重试会重新读取一次。'}
      actions={<Button variant="outline" onClick={refresh}>重试</Button>} />}
    {catalog && !byGroup.size && <div className="t-library-empty">
      {term
        ? <EmptyState icon={<Icon name="folder-search" size={24} />}
          title={`没有匹配「${query.trim()}」的资料`}
          description={taskFilter && taskFilter !== GENERAL_SCOPE
            ? `搜索匹配资料名、所属任务和类型；也可以清除「${taskTitleById.get(taskFilter) ?? '当前任务'}」筛选。`
            : '搜索匹配资料名、所属任务和类型；也可以切回全部任务。'}
          actions={<Button variant="outline" onClick={() => { setQuery(''); chooseTask(null) }}>清除筛选</Button>} />
        : <EmptyState art="library"
          title={taskFilter === GENERAL_SCOPE ? '课程还没有通用资料' : taskFilter ? '这个任务还没有资料' : '这门课程还没有资料'}
          description={taskFilter === GENERAL_SCOPE
            ? '不归属任何任务的资料会放在这里，供任务设计时引用。'
            : taskFilter ? '补一份和这个任务相关的材料；在任务里引用并发布后，学生才能读到。' : '上传的资料先留在资料库；在任务设计里引用并发布后，学生才能看到。'}
          actions={<Button disabled={!mayAdd} onClick={openAdd}>上传资料</Button>} />}
    </div>}
    {!!byGroup.size && <div className="t-library-list" ref={listRef}>{visibleItems.map(item => {
      const editable = item.editable && !readOnly
      // 归属与筛选同源：都以 taskIds 为基准。任务名优先取条目自带的，缺失时用目录里的任务名补；
      // 只有任务号、名字已经查不到（任务被删）才落「原任务」，一个任务号都没有才是课程通用材料。
      const taskIds = item.taskIds ?? (item.taskId ? [item.taskId] : [])
      const onlyTaskId = taskIds.length === 1 ? taskIds[0] : null
      const belong = belongOf(item)
      const tone = onlyTaskId ? toneOfTask(onlyTaskId) : null
      const selected = peek?.item.itemId === item.itemId
      const rowReading = reading === item.itemId
      return <div className="t-library-line" key={item.itemId}>
        <button type="button" ref={node => {
          if (node) rowRefs.current.set(item.itemId, node)
          else rowRefs.current.delete(item.itemId)
        }} className={`t-library-row${taskFilter ? ' t-library-row--flat' : ''}${selected ? ' is-selected' : ''}`}
          onClick={event => openItem(item, event.currentTarget)}
          aria-busy={rowReading || undefined}
          aria-current={selected ? 'true' : undefined}
          aria-label={`${selected ? '已打开资料' : rowReading ? '正在读取资料' : '查看资料'}：${item.title}`}>
          <span className="t-library-row-icon"><Icon name={item.kind === 'link' ? 'link' : materialIcon(item.title, item.mediaType)} size={24} /></span>
          <span className="t-library-row-main"><strong>{item.title}</strong>
            <small>{item.kind === 'link' ? '链接' : materialTypeText(item.mediaType)} · {materialSizeText(item.byteLength)}</small>
          </span>
          {!taskFilter && <span className="t-library-row-belong">
            <span className="t-library-row-tag" data-tone={tone ?? undefined} title={belong}>{belong}</span>
          </span>}
          <span className="t-library-row-action">{rowReading && showReading
            ? <span className="t-library-row-spinner" data-motion="essential" aria-hidden="true" />
            : <Icon name="eye" size={16} />}</span>
        </button>
        {editable && <button type="button" className="t-icon-btn t-library-line-edit"
          aria-label={`编辑资料：${item.title}`} onClick={() => setEditing(item)}>
          <Icon name="pen" size={16} /></button>}
      </div>
    })}</div>}
    {editing && <LibraryItemEditor item={editing} client={client} destinations={destinations}
      onClose={() => { setEditing(null); trigger.current?.focus() }} onChanged={refresh} />}
    {peek && <LibraryPreviewDialog view={peek} origin={peekReturnFocus.current} closing={peekClosing}
      index={peekIndex} count={peekItems.length}
      onPrev={() => stepPeek(-1)} onNext={() => stepPeek(1)}
      onRetry={() => openPeek(peek.item, peekReturnFocus.current)}
      onClose={() => closePeek(true)} />}
  </div>
}

/** 首帧只画列表结构：行高、图标位、归属列与两行文字和正式行一致，不留任何可见加载文案。 */
function LibraryListSkeleton({ belong }: { belong: boolean }) {
  const widths = [[216, 292], [168, 236]]
  return <div className="t-library-list t-library-list--skeleton" aria-hidden="true">
    {widths.map(([title, meta], index) => <div className="t-library-line" key={index}>
      <div className={`t-library-row t-library-row--skeleton${belong ? '' : ' t-library-row--flat'}`}>
        <span className="t-library-row-icon" />
        <span className="t-library-row-main">
          <span className="t-skeleton-line" style={{ width: title, height: 14 }} />
          <span className="t-skeleton-line" style={{ width: meta, height: 11 }} />
        </span>
        {belong && <span className="t-library-row-belong">
          <span className="t-skeleton-line" style={{ width: 72, height: 20, borderRadius: 6 }} />
        </span>}
        <span className="t-library-row-action"><span className="t-skeleton-line" style={{ width: 14, height: 14 }} /></span>
      </div>
    </div>)}
  </div>
}
