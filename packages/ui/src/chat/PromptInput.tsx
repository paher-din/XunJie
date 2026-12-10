import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent as ReactChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type SyntheticEvent as ReactSyntheticEvent, type ComponentPropsWithoutRef, type RefObject } from 'react'
import { ChatComposerTokenElement } from '@astryxdesign/core/Chat'
import { Icon } from '../icons'
import { WorkspacePopover } from '../workspace/WorkspacePopover'
import { PromptModelPicker, type PromptModelOption } from './PromptModelPicker'
export type { PromptModelOption } from './PromptModelPicker'
import { AttachmentTile, type PromptAttachment, type TileRect } from './AttachmentTile'
import { PromptAddPanel, PromptAddTrigger, type PromptAdditionsProps, type PromptContextItem } from './PromptAdditions'
export type { PromptContextItem } from './PromptAdditions'
import {
  buildPromptTokens, insertPromptToken, parsePromptTokens, plainCaretFromVisible,
  removePromptToken, resizePromptToken, visibleCaretFromPlain,
} from './promptTokens'

export interface PromptInputProps<Effort extends string = string> {
  value: string
  onChange: (value: string) => void
  onSend: () => void | Promise<void>
  canSend: boolean
  pasteImages?: boolean
  submitting?: boolean
  /** 请求已提交、正在等待服务器确认；与 busy（已有生成可停止）不同。 */
  sending?: boolean
  /** 发送接力期间只保留输入区占位，避免空输入框的大底板在飞行下方抢视线。 */
  flight?: boolean
  busy?: boolean
  onStop?: () => void
  onResume?: () => void
  resumeLabel?: string
  actionDisabled?: boolean
  autoFocus?: boolean
  inputRef?: RefObject<HTMLTextAreaElement | null>
  textareaProps?: Pick<ComponentPropsWithoutRef<'textarea'>,
    'aria-label' | 'role' | 'aria-expanded' | 'aria-controls' | 'aria-activedescendant' | 'aria-haspopup'
    | 'disabled' | 'readOnly' | 'maxLength' | 'onFocus' | 'onBlur' | 'onSelect' | 'onKeyDown' | 'onPaste' | 'onCompositionStart' | 'onCompositionEnd' | 'onScroll'>
  sendLabel?: string
  additions?: Omit<PromptAdditionsProps, 'onFiles' | 'restoreFocus'>
  contextItems?: readonly PromptContextItem[]
  referenceBar?: ReactNode
  compactToolbar?: boolean
  /** 可见输入框里的选区换算成纯文本后的位置；内联技能标记占用可见字符但不属于纯文本。 */
  onSelectionChange?: (start: number, end: number) => void
  attachments: readonly PromptAttachment[]
  /** 未接入附件的宿主可以移除入口和拖放行为。 */
  showAttachments?: boolean
  onAddFiles: (files: File[], options?: { reference?: boolean }) => void
  /** 退场动画完成后通知宿主移除；文件与 object URL 归宿主管理。 */
  onRemoveAttachment: (id: string) => void
  accept?: string
  attachmentTitle: string
  model: PromptModelOption
  models: readonly PromptModelOption[]
  onModelChange: (id: string) => void
  onModelSettings?: () => void
  modelDisabled?: boolean
  effort: string
  efforts: readonly Effort[]
  onEffortChange: (modelId: string, effort: Effort) => void
  effortDisabled?: boolean
  effortTitle?: string
  showEffort?: boolean
  status?: { role: 'alert' | 'status'; text: string }
  /** 仅容纳上下文指示，不替代输入主体或模型菜单。容量事实由宿主提供。 */
  contextIndicator?: ReactNode
}

/** 完整受控输入 UI；不读取模型 store，不上传、读取文件或写入持久状态。 */
export function PromptInput<Effort extends string = string>({ value, onChange, onSend, canSend, pasteImages = false,
  submitting = false, sending = false, flight = false, busy = false, onStop, onResume, resumeLabel = '继续生成', actionDisabled = false,
  autoFocus, inputRef, textareaProps, sendLabel = '发送消息', additions, contextItems, referenceBar, compactToolbar, onSelectionChange,
  attachments, showAttachments = true, onAddFiles, onRemoveAttachment,
  accept, attachmentTitle, model, models, onModelChange, onModelSettings, modelDisabled, effort, efforts,
  onEffortChange, effortDisabled, effortTitle, showEffort = true, status, contextIndicator }: PromptInputProps<Effort>) {
  const [leaving, setLeaving] = useState<Record<string, TileRect>>({})
  const [dragging, setDragging] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [effortOpen, setEffortOpen] = useState(false)
  const [effortClosing, setEffortClosing] = useState(false)
  const [showAllAttachments, setShowAllAttachments] = useState(false)
  /** 面板内容在收起动画结束前继续挂载；open 只控制覆盖层的滑出/滑回。 */
  const [panelView, setPanelView] = useState<Exclude<PromptAdditionsProps['view'], null> | null>(null)
  const [panelExpanded, setPanelExpanded] = useState(false)
  /** 只有从加号/技能按钮打开时才把焦点交给面板；输入 `@` 或 `/` 唤起时正文继续接收输入。 */
  const [panelFocus, setPanelFocus] = useState(false)
  const panelMounted = useRef(false)
  const slotRef = useRef<HTMLDivElement>(null)
  const additionsView = additions?.view ?? null
  const additionsRef = useRef(additions)
  additionsRef.current = additions
  /** 附件区内容实测高度（px）：容器高度过渡到这个值，长/缩才不是直接切换。 */
  const [attachHeight, setAttachHeight] = useState(0)
  const defaultTextareaRef = useRef<HTMLTextAreaElement>(null)
  const textareaRef = inputRef ?? defaultTextareaRef
  const editorRef = useRef<HTMLDivElement>(null)
  /** 只用于量内容高度的同款隐藏框：量它不动可见输入框的布局。 */
  const measureRef = useRef<HTMLTextAreaElement>(null)
  /** 和可见输入框同宽同字体的排版镜像，只用来读每个内联标记落在第几行第几列。 */
  const mirrorRef = useRef<HTMLDivElement>(null)
  const spaceRef = useRef<HTMLSpanElement>(null)
  const chipRefs = useRef(new Map<number, HTMLElement>())
  const markerRefs = useRef(new Map<number, HTMLElement>())
  /**
   * 内联标记的稳定序号：textarea 的纯文本里没有标签，只留一段不可见标记，
   * 靠这个序号把标记和 contextItems 对上，用户从中间删掉一个也不会错位。
   */
  const tokenStore = useRef({
    bySerial: new Map<number, { id: string; n: number }>(),
    serialById: new Map<string, number>(),
    next: 1,
  })
  const [text, setText] = useState(() => {
    const store = tokenStore.current
    const tokens = (contextItems ?? []).map(item => {
      const serial = store.next++
      store.bySerial.set(serial, { id: item.id, n: 16 })
      store.serialById.set(item.id, serial)
      return { serial, n: 16, offset: item.offset ?? 0 }
    })
    return buildPromptTokens(value, tokens)
  })
  const textRef = useRef(text)
  textRef.current = text
  const [chipPositions, setChipPositions] = useState<Record<number, { left: number; top: number; visible: boolean }>>({})
  const [scrollTop, setScrollTop] = useState(0)
  const [editorWidth, setEditorWidth] = useState(0)
  const [editorHeight, setEditorHeight] = useState(0)
  const pendingCaret = useRef<{ serial?: number; at?: number; plainAt?: number; plainEnd?: number } | null>(null)
  const composing = useRef(false)
  const parsedText = useMemo(() => parsePromptTokens(text), [text])
  const tokens = parsedText.tokens
  /** 一个空格（此处量的是不换行空格）的宽度：内联标签两侧各留这么宽的空隙。 */
  const spaceSize = useRef(0)
  const fileRef = useRef<HTMLInputElement>(null)
  /** 从「添加」面板的附件入口打开的选择器；是否生成正文引用由宿主按 `@` / 加号入口决定。 */
  const referenceFiles = useRef(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const effortRef = useRef<HTMLDivElement>(null)
  const attachRowRef = useRef<HTMLDivElement>(null)
  const dragDepth = useRef(0)
  const effortCloseTimer = useRef<number | null>(null)
  const removeTimers = useRef<number[]>([])
  /** 提交期间可能因为按钮 disabled 或读屏/键盘操作把焦点丢给 body；提交结束后接回正文。 */
  const restoreFocus = useRef(false)
  const wasSubmitting = useRef(false)

  // 收起：标记 closing 并挂 140ms 定时器，播完退场动画再卸载
  const closeEffort = () => {
    if (!effortOpen || effortClosing) return
    setEffortClosing(true)
    effortCloseTimer.current = window.setTimeout(() => {
      setEffortOpen(false)
      setEffortClosing(false)
      effortCloseTimer.current = null
    }, 140)
  }
  // 打开：清掉进行中的收起定时器（退场动画中途再点 = 重新打开），
  // 并让另一枚按钮走退场动画收起
  const openEffort = () => {
    if (effortCloseTimer.current !== null) {
      clearTimeout(effortCloseTimer.current)
      effortCloseTimer.current = null
    }
    setEffortClosing(false)
    setEffortOpen(true)
    setModelOpen(false)
  }
  const toggleEffort = () => (effortOpen && !effortClosing ? closeEffort() : openEffort())

  useEffect(
    () => () => {
      if (effortCloseTimer.current !== null) clearTimeout(effortCloseTimer.current)
      removeTimers.current.forEach((t) => clearTimeout(t))
    },
    [],
  )

  // 点击选择器外部或按 Esc 收起模型 / 思考强度菜单
  useEffect(() => {
    if (!effortOpen) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!effortRef.current?.contains(target)) closeEffort()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModelOpen(false)
        closeEffort()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [effortOpen, effortClosing])

  // 命令面板：面板与 slot 同一次挂载，挂载即展开；入场由 CSS @starting-style 从输入框上沿下方位移 100% 起滑，
  // 不再等两帧 state，避免第一次绘制前先空等一帧。收起时只把面板滑回，动画播完才卸载。
  useEffect(() => {
    if (additionsView) {
      setPanelView(additionsView)
      setPanelExpanded(true)
      panelMounted.current = true
      return
    }
    setPanelExpanded(false)
    setPanelFocus(false)
    if (!panelMounted.current) return
    const timer = window.setTimeout(() => {
      panelMounted.current = false
      setPanelView(null)
    }, 260)
    return () => window.clearTimeout(timer)
  }, [additionsView])

  // slot 的裁切窗口高度 = 面板内容实测高度 + 1px 分隔线；面板本身按内容全高，用 transform 开合。
  // 首次测量必须直接贴合（不能从 0 长高），否则会变成「高度展开」而不是整层滑盖；
  // 挂载 / 收起 / 内容变短时也直接贴合，只有展开态内容真的变长才走高度过渡。
  // slot 是绝对定位覆盖层，这一高度不参与 form 布局，对话视口和滚动条不会跟着动。
  useLayoutEffect(() => {
    const panel = panelRef.current
    const slot = slotRef.current
    const inner = panel?.querySelector<HTMLElement>('.prompt-panel-inner')
    if (!panel || !slot || !inner) return
    panel.style.removeProperty('--panel-height')
    let measured = false
    const snap = (height: number) => {
      slot.style.transition = 'none'
      slot.style.setProperty('--panel-height', `${height}px`)
      void slot.offsetHeight
      slot.style.transition = ''
    }
    const sync = () => {
      const next = inner.offsetHeight + 1
      const current = slot.getBoundingClientRect().height
      // 第一次测量、窗口还没高度、或内容变短：直接贴合，不能播高度过渡。
      if (!measured || current < 1 || next < current - 0.5) {
        snap(next)
        if (next > 0) measured = true
        return
      }
      if (slot.dataset.open !== 'true') { snap(next); return }
      slot.style.setProperty('--panel-height', `${next}px`)
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(inner)
    return () => observer.disconnect()
  }, [panelView])

  // 点进正文、模型菜单或页面其它位置都收起面板；点面板自身与加号不触发。
  // 依赖只留开合状态，悬停切换高亮时不必反复装卸 document 监听。
  useEffect(() => {
    if (!additionsView) return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      additionsRef.current?.onView(null)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [additionsView])

  /** 面板内方向键移动焦点；焦点在正文时不抢键，由宿主处理斜杠候选。 */
  const handleFormKeyDown = (event: ReactKeyboardEvent<HTMLFormElement>) => {
    if (!additionsView || !additions || event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      additions.onView(null)
      // 键盘（含 @）唤起的面板收起后回到正文，不把焦点甩到左下角加号。
      textareaRef.current?.focus({ preventScroll: true })
      return
    }
    if ((event.target as HTMLElement).tagName === 'TEXTAREA') return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('.prompt-panel-item:not(:disabled)') ?? [])
    if (!items.length) return
    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    items[next]?.focus()
  }

  // 输入区自动增高，上限约 8 行（以宿主 CSS 的 max-height 为准）。
  // 不能把可见输入框压到 0 去量 scrollHeight：那一瞬间输入框变矮，上方对话滚动区随之变高，
  // 浏览器会把它的 scrollTop 夹到新的可滚动上限，下一帧再涨回去——每敲一个字对话流就上下抽一下。
  // 所以用同宽同字体的隐藏镜像量内容高度，测量过程完全不改可见布局；高度仍写入 inline style 由 CSS transition 播放。
  const fitHeight = useCallback(() => {
    const el = textareaRef.current
    const mirror = measureRef.current
    if (!el || !mirror) return
    // 镜像必须和可见输入框同宽（去掉边框与滚动条），换行位置才一致。
    const width = el.getBoundingClientRect().width - (el.offsetWidth - el.clientWidth)
    mirror.style.width = `${width}px`
    mirror.value = el.value
    const maxHeight = getComputedStyle(el).maxHeight
    const limit = maxHeight.endsWith('px') ? Number.parseFloat(maxHeight) : 200
    const next = Math.min(mirror.scrollHeight, Number.isFinite(limit) ? limit : 200)
    el.style.height = `${next}px`
    // 未到上限时用 clip：既不出内部滚动条，也禁止浏览器为把光标露出来而把内容向上卷——
    // 高度过渡还没走完时，那一下会把首行上半截切掉。
    el.style.overflowY = mirror.scrollHeight > next + 0.5 ? 'auto' : 'clip'
  }, [textareaRef])

  useLayoutEffect(fitHeight, [fitHeight, text, contextItems?.length])

  // Inline tokens and a resized workspace can change the text column without changing its value.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    let width = el.clientWidth, height = el.clientHeight
    setEditorWidth(width); setEditorHeight(height)
    const observer = new ResizeObserver(() => {
      if (el.clientHeight !== height) { height = el.clientHeight; setEditorHeight(height) }
      if (el.clientWidth !== width) { width = el.clientWidth; setEditorWidth(width); fitHeight() }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [textareaRef, fitHeight])

  // 附件区：外层容器高度 = 内层内容实测高度，增减瓦片（含换行、窗口变窄重排）都过渡过去。
  // 用 ResizeObserver 而不是按瓦片数量算：内容高度由 flex-wrap 决定，量出来最稳。
  useLayoutEffect(() => {
    const row = attachRowRef.current
    if (!row) return
    const sync = () => setAttachHeight(row.offsetHeight)
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(row)
    return () => observer.disconnect()
  }, [attachments.length])

  /** 移除：瓦片立刻转成 fixed 定在原位播 280ms 出场动效，腾出的空间当帧就开始收；280ms 后卸载并释放缩略图。 */
  const removeAttachment = (id: string, rect: TileRect) => {
    setLeaving((prev) => (prev[id] ? prev : { ...prev, [id]: rect }))
    const timer = window.setTimeout(() => {
      onRemoveAttachment(id)
      setLeaving((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
    }, 280)
    removeTimers.current.push(timer)
  }

  const readyToSend = canSend && !Object.keys(leaving).length
  const submit = () => {
    if (!readyToSend || composing.current) return
    restoreFocus.current = true
    void onSend()
  }
  const activeId = attachments.find(a => a.progress !== undefined)?.id ?? null
  const visible = attachments.filter(a => a.progress === undefined || a.id === activeId || leaving[a.id] !== undefined)
  const inFlowCount = visible.filter(a => leaving[a.id] === undefined).length
  const attachmentOverflow = compactToolbar && visible.length > 2 ? visible.length - 2 : 0
  const shownAttachments = attachmentOverflow && !showAllAttachments ? visible.slice(0, 2) : visible
  useEffect(() => { if (!attachmentOverflow) setShowAllAttachments(false) }, [attachmentOverflow])
  useEffect(() => { if (autoFocus) textareaRef.current?.focus({ preventScroll: true }) }, [autoFocus, textareaRef])
  useEffect(() => {
    if (submitting) { wasSubmitting.current = true; return }
    if (!wasSubmitting.current || !restoreFocus.current) return
    wasSubmitting.current = false
    restoreFocus.current = false
    // 只有在焦点仍停在页面空白处时才接回；用户已经主动点了别的控件就不抢。
    if (document.activeElement && document.activeElement !== document.body) return
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) textareaRef.current?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [submitting, textareaRef])
  // 发送或宿主移除后丢弃对应退场标记；不持有附件资源或上传状态。
  useEffect(() => {
    setLeaving(previous => {
      const next = Object.fromEntries(Object.entries(previous).filter(([id]) => attachments.some(a => a.id === id)))
      return Object.keys(next).length === Object.keys(previous).length ? previous : next
    })
  }, [attachments])

  const contextById = useMemo(() => new Map((contextItems ?? []).map(item => [item.id, item])), [contextItems])

  // 宿主新增/移除技能，或外部改写纯文本时，把不可见标记和文本重新对齐。
  // 标记只在组件内部；宿主拿到的始终是剥掉标记的纯文本。
  useLayoutEffect(() => {
    let next = textRef.current
    let changed = false
    const parsed = parsePromptTokens(next)
    if (value !== parsed.plain) {
      next = buildPromptTokens(value, parsed.tokens.map(token => ({
        serial: token.serial, n: token.n, offset: Math.min(token.plainStart, value.length),
      })))
      changed = true
    }
    const items = contextItems ?? []
    for (const [serial, entry] of [...tokenStore.current.bySerial]) {
      if (items.some(item => item.id === entry.id)) continue
      next = removePromptToken(next, serial)
      tokenStore.current.bySerial.delete(serial)
      tokenStore.current.serialById.delete(entry.id)
      changed = true
    }
    for (const item of items) {
      if (tokenStore.current.serialById.has(item.id)) continue
      const plain = parsePromptTokens(next).plain
      const offset = Math.max(0, Math.min(item.offset ?? plain.length, plain.length))
      const serial = tokenStore.current.next++
      const n = 16
      next = insertPromptToken(next, offset, serial, n)
      tokenStore.current.bySerial.set(serial, { id: item.id, n })
      tokenStore.current.serialById.set(item.id, serial)
      if (item.caret !== 'none') pendingCaret.current = item.caret === 'preserve' && item.caretAt !== undefined
        ? { plainAt: item.caretAt }
        : { serial }
      changed = true
    }
    if (changed) {
      textRef.current = next
      setText(next)
    }
  }, [value, contextItems])

  // 新插入的标记或标签宽度变化后，把光标放回标记右侧；否则浏览器会留在旧字符位置。
  useLayoutEffect(() => {
    const el = textareaRef.current
    const pending = pendingCaret.current
    if (!el || !pending) return
    pendingCaret.current = null
    const parsed = parsePromptTokens(textRef.current)
    const token = pending.serial === undefined ? undefined : parsed.tokens.find(item => item.serial === pending.serial)
    const position = token ? token.end
      : pending.plainAt !== undefined ? visibleCaretFromPlain(textRef.current, pending.plainAt)
      : pending.at
    if (position === undefined) return
    const end = pending.plainEnd === undefined ? position : visibleCaretFromPlain(textRef.current, pending.plainEnd)
    el.setSelectionRange(position, end)
    onSelectionChange?.(plainCaretFromVisible(textRef.current, position), plainCaretFromVisible(textRef.current, end))
  }, [text, onSelectionChange])

  // 标签实际宽度决定标记里放多少个不换行空格；量到宽度变化就原位替换标记，文字不会先跳一下。
  useLayoutEffect(() => {
    const el = textareaRef.current
    const space = spaceRef.current
    if (!el || !space) return
    const style = getComputedStyle(el)
    space.style.font = style.font
    const spaceWidth = space.getBoundingClientRect().width / 40
    if (!spaceWidth) return
    spaceSize.current = spaceWidth
    let next = textRef.current
    let changed = false
    let changedSerial = 0
    const textareaRect = el.getBoundingClientRect()
    for (const token of tokens) {
      const chip = chipRefs.current.get(token.serial)
      const width = chip?.getBoundingClientRect().width ?? 0
      if (width <= 0) continue
      // 行首标签左缘要和正文起点对齐，只保留右侧一个空格；
      // 向上取整，避免取整后右侧空隙反而小于一个空格。行中仍是两侧各一个空格。
      const markerRect = markerRefs.current.get(token.serial)?.getBoundingClientRect()
      const lineStart = token.plainStart === 0 || parsedText.plain[token.plainStart - 1] === '\n'
        || (!!markerRect && markerRect.left <= textareaRect.left + 0.5)
      const pad = (lineStart ? 1 : 2) * spaceWidth
      const n = Math.max(1, lineStart ? Math.ceil((width + pad) / spaceWidth) : Math.round((width + pad) / spaceWidth))
      if (n === token.n) continue
      next = resizePromptToken(next, token.serial, n)
      const entry = tokenStore.current.bySerial.get(token.serial)
      if (entry) entry.n = n
      changed = true
      changedSerial = token.serial
    }
    if (!changed) return
    // 宽度重算前固定正文选区，更新后按纯文本位置恢复，避免光标被拽回标签末尾。
    const caret = el.selectionStart
    const collapsed = el.selectionStart === el.selectionEnd
    const parsed = parsePromptTokens(textRef.current)
    // 光标正好停在被改宽标签的右缘时仍保持「在标签之后」，不被纯文本折叠到左缘。
    const atRightBoundary = collapsed && parsed.tokens.some(item => item.serial === changedSerial && caret === item.end)
    pendingCaret.current = atRightBoundary ? { serial: changedSerial }
      : collapsed ? { plainAt: plainCaretFromVisible(textRef.current, caret) }
      : { plainAt: plainCaretFromVisible(textRef.current, caret), plainEnd: plainCaretFromVisible(textRef.current, el.selectionEnd) }
    textRef.current = next
    setText(next)
  }, [text, tokens])

  // 用和 textarea 同宽同字体的镜像读出每个标记落在第几行第几列，标签绝对定位到同一位置。
  useLayoutEffect(() => {
    const el = textareaRef.current
    const editor = editorRef.current
    const mirror = mirrorRef.current
    if (!el || !editor || !mirror) return
    const style = getComputedStyle(el)
    mirror.style.width = `${el.clientWidth}px`
    mirror.style.left = `${el.offsetLeft}px`
    mirror.style.top = `${el.offsetTop}px`
    mirror.style.font = style.font
    mirror.style.lineHeight = style.lineHeight
    mirror.style.letterSpacing = style.letterSpacing
    const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5 || 22.5
    const editorRect = editor.getBoundingClientRect()
    const next: Record<number, { left: number; top: number; visible: boolean }> = {}
    for (const token of tokens) {
      const marker = markerRefs.current.get(token.serial)
      if (!marker) continue
      const rect = marker.getBoundingClientRect()
      if (!rect.width && !rect.height) continue
      // inline span 的 rect 是字形内容盒，行盒还有上下 leading；用行盒中线对齐标签盒中线。
      const lineTop = rect.top - Math.max(0, lineHeight - rect.height) / 2
      const top = lineTop - editorRect.top - el.scrollTop + (lineHeight - 24) / 2
      // 行中标签在占位里居中：左右两段间距一样宽；行首（含软换行后的行首）
      // 左缘贴正文起点，只把余量留在右侧，蓝色标签的起点才和文字起点对齐。
      const chipWidth = chipRefs.current.get(token.serial)?.getBoundingClientRect().width ?? 0
      const lineStart = token.plainStart === 0 || parsedText.plain[token.plainStart - 1] === '\n'
        || rect.left <= el.getBoundingClientRect().left + 0.5
      const gutter = lineStart ? 0 : Math.max(0, (token.n * spaceSize.current - chipWidth) / 2)
      next[token.serial] = {
        left: rect.left - editorRect.left + gutter,
        top,
        // 达到 max-height 后 textarea 内部滚动，标签也要随内容一起被可视区裁掉。
        visible: top >= el.offsetTop - 2 && top + 24 <= el.offsetTop + el.clientHeight + 2,
      }
    }
    setChipPositions(previous => {
      const keys = Object.keys(next)
      if (keys.length === Object.keys(previous).length && keys.every(key => {
        const a = previous[Number(key)], b = next[Number(key)]
        return a && a.visible === b.visible && Math.abs(a.left - b.left) < 0.05 && Math.abs(a.top - b.top) < 0.05
      })) return previous
      return next
    })
  }, [text, tokens, scrollTop, editorWidth, editorHeight])

  const dropInlineToken = (serial: number, caretAt: number) => {
    const current = textRef.current
    const token = parsePromptTokens(current).tokens.find(item => item.serial === serial)
    if (!token) return
    const entry = tokenStore.current.bySerial.get(serial)
    const item = entry ? contextById.get(entry.id) : undefined
    if (!item?.remove) return
    const next = removePromptToken(current, serial)
    textRef.current = next
    setText(next)
    tokenStore.current.bySerial.delete(serial)
    if (entry) tokenStore.current.serialById.delete(entry.id)
    pendingCaret.current = { at: caretAt }
    item.remove()
  }

  const handleInput = (event: ReactChangeEvent<HTMLTextAreaElement>) => {
    if (event.currentTarget.readOnly) return
    const next = event.currentTarget.value
    const parsed = parsePromptTokens(next)
    const previous = parsePromptTokens(textRef.current)
    const start = plainCaretFromVisible(next, event.currentTarget.selectionStart)
    const end = plainCaretFromVisible(next, event.currentTarget.selectionEnd)
    const restored: { serial: number; n: number; offset: number }[] = []
    const removed: (() => void)[] = []
    for (const token of previous.tokens) {
      if (parsed.tokens.some(item => item.serial === token.serial)) continue
      const entry = tokenStore.current.bySerial.get(token.serial)
      if (!entry) continue
      const item = contextById.get(entry.id)
      if (item?.preserveOnTextEdit) {
        restored.push({ serial: token.serial, n: token.n, offset: item.offset ?? token.plainStart })
        continue
      }
      tokenStore.current.bySerial.delete(token.serial)
      tokenStore.current.serialById.delete(entry.id)
      if (item?.remove) removed.push(item.remove)
    }
    const withReferences = restored.length ? buildPromptTokens(parsed.plain, [
      ...parsed.tokens.map(token => ({ serial: token.serial, n: token.n, offset: token.plainStart })), ...restored,
    ]) : next
    if (restored.length) pendingCaret.current = { plainAt: start, plainEnd: end }
    textRef.current = withReferences
    setText(withReferences)
    onSelectionChange?.(start, end)
    if (parsed.plain !== previous.plain) onChange(parsed.plain)
    for (const remove of removed) remove()
  }

  const handleSelect = (event: ReactSyntheticEvent<HTMLTextAreaElement>) => {
    const el = event.currentTarget
    const current = textRef.current
    const parsed = parsePromptTokens(current)
    if (el.selectionStart === el.selectionEnd) {
      // 标签左右边界是合法光标停留点；只有落入占位符内部（不含边界）才吸附到末尾。
      const token = parsed.tokens.find(item => el.selectionStart > item.start && el.selectionStart < item.end)
      if (token) el.setSelectionRange(token.end, token.end)
    } else {
      const hit = parsed.tokens.filter(item => item.start < el.selectionEnd && item.end > el.selectionStart)
      if (hit.length) {
        const from = Math.min(el.selectionStart, ...hit.map(item => item.start))
        const to = Math.max(el.selectionEnd, ...hit.map(item => item.end))
        el.setSelectionRange(from, to)
      }
    }
    onSelectionChange?.(plainCaretFromVisible(current, el.selectionStart), plainCaretFromVisible(current, el.selectionEnd))
    textareaProps?.onSelect?.(event)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    textareaProps?.onKeyDown?.(event)
    if (event.defaultPrevented) return
    const el = event.currentTarget
    if (el.readOnly) return
    const parsed = parsePromptTokens(textRef.current)
    if (el.selectionStart === el.selectionEnd) {
      const caret = el.selectionStart
      if (event.key === 'Backspace') {
        const token = parsed.tokens.find(item => item.end === caret)
        if (token) { event.preventDefault(); dropInlineToken(token.serial, token.start); return }
      }
      if (event.key === 'Delete') {
        const token = parsed.tokens.find(item => item.start === caret)
        if (token) { event.preventDefault(); dropInlineToken(token.serial, token.start); return }
      }
      if (event.key === 'ArrowLeft') {
        const token = parsed.tokens.find(item => item.end === caret)
        if (token) { event.preventDefault(); el.setSelectionRange(token.start, token.start); return }
      }
      if (event.key === 'ArrowRight') {
        const token = parsed.tokens.find(item => item.start === caret)
        if (token) { event.preventDefault(); el.setSelectionRange(token.end, token.end); return }
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
  }

  return (
    <form
      className={dragging ? 'prompt-input dragging' : 'prompt-input'}
      data-compact-toolbar={compactToolbar || undefined}
      data-sending={sending || undefined}
      data-flight={flight || undefined}
      aria-busy={sending || undefined}
      onKeyDown={handleFormKeyDown}
      onBlur={event => {
        // 键盘反向 Tab 离开面板时也收起；指针点在面板空白处（relatedTarget 为空）不算离开。
        if (additionsView !== 'add') return
        const next = event.relatedTarget as Node | null
        if (!next || panelRef.current?.contains(next) || triggerRef.current?.contains(next)) return
        additions?.onView(null)
      }}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      onDragEnter={(e) => {
        e.preventDefault()
        if (!showAttachments) return
        dragDepth.current += 1
        setDragging(true)
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        if (showAttachments) onAddFiles(Array.from(e.dataTransfer.files))
      }}
    >
      {/* 命令面板：整块从输入框上沿滑出/滑回；slot 是绝对定位裁切层，不参与 form 布局 */}
      {panelView && additions && (
        <div ref={slotRef} className="prompt-panel-slot" data-open={panelExpanded}>
          <PromptAddPanel rootRef={panelRef} view={panelView} open={panelExpanded}
            skills={additions.skills} plugins={additions.plugins} tasks={additions.tasks} skillStatus={additions.skillStatus}
            focusFirst={panelFocus} focusSkills={additions.focusSkills}
            listId={additions.listId} activeSkillId={additions.activeSkillId} onActiveSkill={additions.onActiveSkill}
            isSlash={additions.isSlash} onSkill={additions.onSkill}
            onFiles={() => {
              additions.onView(null)
              triggerRef.current?.focus({ preventScroll: true })
              referenceFiles.current = true
              fileRef.current?.click()
            }}
            restoreFocus={() => textareaRef.current?.focus({ preventScroll: true })} />
        </div>
      )}
      {/* 附件区常挂载：高度在 0 与内容实测高度之间过渡（CSS transition），
          空时也占 0 高度，所以长/缩都是动画而不是挂载切换 */}
      <div
        className="prompt-attachments"
        style={{ height: inFlowCount > 0 ? attachHeight : 0 }}
      >
        <div className="prompt-attachments-row" ref={attachRowRef}>
          {shownAttachments.map((a) => (
            <AttachmentTile
              key={a.id}
              attachment={a}
              leavingRect={leaving[a.id]}
              onRemove={submitting || leaving[a.id] ? undefined : rect => removeAttachment(a.id, rect)}
            />
          ))}
          {!!attachmentOverflow && <button type="button" className="prompt-attachment-more" aria-expanded={showAllAttachments}
            aria-label={showAllAttachments ? '收起其他附件' : `显示另外 ${attachmentOverflow} 个附件`}
            onClick={() => setShowAllAttachments(value => !value)}>
            {showAllAttachments ? '收起' : `+${attachmentOverflow}`}
          </button>}
        </div>
      </div>
      {referenceBar}
      <div className="prompt-editor" ref={editorRef}>
      {/* 发送/等待回执期间用 readOnly 而不是 disabled：disabled 会让浏览器立刻把焦点
          丢到 body，发送结束后用户还得重新点一次输入框。readOnly 仍可聚焦、可保留选区，
          只是暂时不接受输入；提交一结束，焦点已经在正文里，可以直接继续打字。 */}
      <textarea
        ref={textareaRef}
        rows={1}
        aria-label="向 Agent 提问"
        placeholder="输入问题或探讨任务思路…"
        {...textareaProps}
        onFocus={event => {
          textareaProps?.onFocus?.(event)
          // 焦点回到正文（Tab 或点击）时收起加号面板；斜杠面板由正文自己的候选状态控制
          if (additionsView === 'add') additions?.onView(null)
        }}
        readOnly={submitting || textareaProps?.readOnly}
        disabled={textareaProps?.disabled}
        value={text}
        onChange={handleInput}
        onSelect={handleSelect}
        onScroll={(e) => {
          setScrollTop(e.currentTarget.scrollTop)
          textareaProps?.onScroll?.(e)
        }}
        onPaste={pasteImages && showAttachments ? event => {
          const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
          if (files.length && !submitting) {
            event.preventDefault()
            void onAddFiles(files)
          } else textareaProps?.onPaste?.(event)
        } : textareaProps?.onPaste}
        onCompositionStart={event => { composing.current = true; textareaProps?.onCompositionStart?.(event) }}
        onCompositionEnd={event => { composing.current = false; textareaProps?.onCompositionEnd?.(event) }}
        onKeyDown={handleKeyDown}
      />
      <div className="prompt-inline-mirror" ref={mirrorRef} aria-hidden="true">
        {(() => {
          const parts: ReactNode[] = []
          let cursor = 0
          for (const token of tokens) {
            if (token.start > cursor) parts.push(text.slice(cursor, token.start))
            parts.push(<span key={`mark-${token.serial}`} data-inline-mark={token.serial}
              ref={node => { if (node) markerRefs.current.set(token.serial, node); else markerRefs.current.delete(token.serial) }}>
              {text.slice(token.start, token.start + 1)}
            </span>)
            parts.push(text.slice(token.start + 1, token.end))
            cursor = token.end
          }
          if (cursor < text.length) parts.push(text.slice(cursor))
          return parts
        })()}
      </div>
      <span className="prompt-inline-space" ref={spaceRef} aria-hidden="true">{'\u00A0'.repeat(40)}</span>
      {tokens.map(token => {
        const entry = tokenStore.current.bySerial.get(token.serial)
        const item = entry ? contextById.get(entry.id) : undefined
        if (!item) return null
        const position = chipPositions[token.serial]
        const element = item.kind === 'skill'
          ? <ChatComposerTokenElement token={{ value: `/${item.label}`, label: item.label, variant: 'blue', icon: <Icon name="skill" size={13} /> }} />
          : <ChatComposerTokenElement token={{ value: item.label, label: item.label, variant: 'blue',
              icon: <Icon name={item.icon ?? 'paperclip'} size={13} /> }} />
        return <span
          key={`chip-${token.serial}`}
          ref={node => { if (node) chipRefs.current.set(token.serial, node); else chipRefs.current.delete(token.serial) }}
          className="prompt-inline-token"
          data-kind={item.kind}
          title={item.label}
          style={{ left: position?.left ?? 0, top: position?.top ?? 0, visibility: position?.visible ? 'visible' : 'hidden' }}
        >
          {item.preview
            ? <WorkspacePopover bare openOnHover closeOnAction label={item.popoverLabel ?? item.label} accessibleLabel={item.label}
                triggerClassName="prompt-inline-token-trigger" triggerContent={element}>
                {item.preview}
              </WorkspacePopover>
            : element}
        </span>
      })}
      <textarea
        ref={measureRef}
        className="prompt-measure"
        rows={1}
        aria-hidden="true"
        tabIndex={-1}
      />
      </div>
      <div className="prompt-toolbar">
        {additions ? <PromptAddTrigger view={additions.view} allowFiles={additions.allowFiles} hasPlugins={!!additions.plugins} disabled={additions.disabled}
          listId={additions.listId} triggerRef={triggerRef}
          onClick={() => {
            const next = additions.view ? null : additions.allowFiles ? 'add' : 'skills'
            // 从按钮打开才把焦点送进面板；主机因正文输入 `@` / `/` 换视图时不抢焦点。
            setPanelFocus(!!next)
            additions.onView(next)
          }} /> : showAttachments && <button
          type="button"
          className="prompt-attach"
          aria-label="添加附件"
          title={attachmentTitle}
          disabled={submitting}
          onClick={() => { referenceFiles.current = false; fileRef.current?.click() }}
        >
          <Icon name="paperclip" size={16} />
        </button>}
        <div className="prompt-actions">
          {contextIndicator}
          {status && <span role={status.role}>{status.text}</span>}
          <PromptModelPicker model={model} models={models} onChange={onModelChange} disabled={modelDisabled} onSettings={onModelSettings}
            open={modelOpen} onOpenChange={value => { setModelOpen(value); if (value) closeEffort() }} />
          {showEffort && <div className="prompt-effort" ref={effortRef}>
            <button
              type="button"
              className={effortOpen ? 'prompt-model-btn open' : 'prompt-model-btn'}
              aria-label="切换思考强度"
              disabled={effortDisabled}
              title={effortTitle}
              aria-expanded={effortOpen}
              aria-haspopup="menu"
              onClick={() => toggleEffort()}
            >
              {/* 强度文案原地更新：切换模型或强度时不重挂载，避免工具行闪动 */}
              <span className="prompt-model-swap">
                <Icon name="brain" size={16} className="prompt-effort-icon" />
                <span className="prompt-effort-label">{effort}</span>
              </span>
              <Icon name="alt-arrow-down" size={12} className="caret" />
            </button>
            {effortOpen && (
              <div
                className={
                  effortClosing ? 'prompt-model-menu effort closing' : 'prompt-model-menu effort'
                }
                role="menu"
                aria-label="思考强度"
              >
                <span className="mi-effort-title">思考强度</span>
                {efforts.map((level) => (
                  <button
                    key={level}
                    type="button"
                    role="menuitemradio"
                    aria-checked={level === effort}
                    className={level === effort ? 'mi-effort-option on' : 'mi-effort-option'}
                    onClick={() => {
                      if (effortDisabled || effortClosing) return
                      onEffortChange(model.id, level)
                      closeEffort()
                    }}
                    onKeyDown={(e) => {
                      if (!effortDisabled && !effortClosing && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault()
                        onEffortChange(model.id, level)
                        closeEffort()
                      }
                    }}
                  >
                    <span>{level}</span>
                    <span className="mi-effort-check">{level === effort && <Icon name="check" size={14} />}</span>
                  </button>
                ))}
              </div>
            )}
          </div>}
          {/* 鼠标按下发送不抢走正文焦点：否则点击瞬间焦点落到按钮，按钮随后 disabled，
              浏览器再把焦点丢给 body。键盘回车发送本来就在正文里，readOnly 会保住焦点。 */}
          {busy ? (
            <button
              type="button"
              className="prompt-send stop"
              aria-label="停止生成"
              title="停止生成"
              disabled={actionDisabled}
              onClick={onStop}
            >
              <Icon name="stop" size={18} />
            </button>
          ) : onResume ? (
            <button type="button" className="prompt-send" aria-label={resumeLabel} title={resumeLabel}
              disabled={actionDisabled} onClick={onResume}><Icon name="play" size={18} /></button>
          ) : (
            <button type="submit" className="prompt-send" data-sending={sending || undefined}
              aria-label={sending ? '正在发送' : sendLabel} title={sending ? '正在发送' : sendLabel}
              onPointerDown={event => { if (event.pointerType === 'mouse') event.preventDefault() }}
              disabled={!readyToSend}>
              <Icon name="arrow-up" size={20} className="prompt-send-arrow" />
            </button>
          )}
        </div>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept={accept}
        multiple
        hidden
        onChange={(e) => {
          const reference = referenceFiles.current
          referenceFiles.current = false
          if (showAttachments && e.target.files) {
            const selected = Array.from(e.target.files)
            if (reference) onAddFiles(selected, { reference: true })
            else onAddFiles(selected)
            // 选完文件回到正文；从 @ 入口选择时引用标签落在 @ 处，加号入口只保留附件。
            textareaRef.current?.focus({ preventScroll: true })
          }
          e.target.value = ''
        }}
      />
    </form>
  )
}
