import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type ComponentPropsWithoutRef, type RefObject } from 'react'
import { Icon } from '../icons'
import { PromptModelPicker, type PromptModelOption } from './PromptModelPicker'
export type { PromptModelOption } from './PromptModelPicker'
import { AttachmentTile, type PromptAttachment, type TileRect } from './AttachmentTile'
import { PromptAdditions, PromptContextChips, type PromptAdditionsProps, type PromptContextItem } from './PromptAdditions'

export interface PromptInputProps<Effort extends string = string> {
  value: string
  onChange: (value: string) => void
  onSend: () => void | Promise<void>
  canSend: boolean
  pasteImages?: boolean
  submitting?: boolean
  busy?: boolean
  onStop?: () => void
  onResume?: () => void
  resumeLabel?: string
  actionDisabled?: boolean
  autoFocus?: boolean
  inputRef?: RefObject<HTMLTextAreaElement | null>
  textareaProps?: Pick<ComponentPropsWithoutRef<'textarea'>,
    'aria-label' | 'role' | 'aria-expanded' | 'aria-controls' | 'aria-activedescendant' | 'aria-haspopup'
    | 'disabled' | 'readOnly' | 'maxLength' | 'onFocus' | 'onBlur' | 'onSelect' | 'onKeyDown' | 'onPaste' | 'onCompositionStart' | 'onCompositionEnd'>
  sendLabel?: string
  additions?: Omit<PromptAdditionsProps, 'onFiles' | 'restoreFocus'>
  contextItems?: readonly PromptContextItem[]
  attachments: readonly PromptAttachment[]
  /** 未接入附件的宿主可以移除入口和拖放行为。 */
  showAttachments?: boolean
  onAddFiles: (files: File[]) => void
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
  submitting = false, busy = false, onStop, onResume, resumeLabel = '继续生成', actionDisabled = false,
  autoFocus, inputRef, textareaProps, sendLabel = '发送消息', additions, contextItems,
  attachments, showAttachments = true, onAddFiles, onRemoveAttachment,
  accept, attachmentTitle, model, models, onModelChange, onModelSettings, modelDisabled, effort, efforts,
  onEffortChange, effortDisabled, effortTitle, showEffort = true, status, contextIndicator }: PromptInputProps<Effort>) {
  const [leaving, setLeaving] = useState<Record<string, TileRect>>({})
  const [dragging, setDragging] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [effortOpen, setEffortOpen] = useState(false)
  const [effortClosing, setEffortClosing] = useState(false)
  /** 附件区内容实测高度（px）：容器高度过渡到这个值，长/缩才不是直接切换。 */
  const [attachHeight, setAttachHeight] = useState(0)
  const defaultTextareaRef = useRef<HTMLTextAreaElement>(null)
  const textareaRef = inputRef ?? defaultTextareaRef
  /** 只用于量内容高度的同款隐藏框：量它不动可见输入框的布局。 */
  const measureRef = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const effortRef = useRef<HTMLDivElement>(null)
  const attachRowRef = useRef<HTMLDivElement>(null)
  const dragDepth = useRef(0)
  const effortCloseTimer = useRef<number | null>(null)
  const removeTimers = useRef<number[]>([])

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

  useLayoutEffect(fitHeight, [fitHeight, value, contextItems?.length])

  // Inline tokens and a resized workspace can change the text column without changing its value.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    let width = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      fitHeight()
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
  }, [])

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
  const submit = () => { if (readyToSend && !composing.current) void onSend() }
  const activeId = attachments.find(a => a.progress !== undefined)?.id ?? null
  const visible = attachments.filter(a => a.progress === undefined || a.id === activeId || leaving[a.id] !== undefined)
  const inFlowCount = visible.filter(a => leaving[a.id] === undefined).length
  useEffect(() => { if (autoFocus) textareaRef.current?.focus({ preventScroll: true }) }, [autoFocus, textareaRef])
  // 发送或宿主移除后丢弃对应退场标记；不持有附件资源或上传状态。
  useEffect(() => {
    setLeaving(previous => {
      const next = Object.fromEntries(Object.entries(previous).filter(([id]) => attachments.some(a => a.id === id)))
      return Object.keys(next).length === Object.keys(previous).length ? previous : next
    })
  }, [attachments])
  return (
    <form
      className={dragging ? 'prompt-input dragging' : 'prompt-input'}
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
      {/* 附件区常挂载：高度在 0 与内容实测高度之间过渡（CSS transition），
          空时也占 0 高度，所以长/缩都是动画而不是挂载切换 */}
      <div
        className="prompt-attachments"
        style={{ height: inFlowCount > 0 ? attachHeight : 0 }}
      >
        <div className="prompt-attachments-row" ref={attachRowRef}>
          {visible.map((a) => (
            <AttachmentTile
              key={a.id}
              attachment={a}
              leavingRect={leaving[a.id]}
              onRemove={submitting || leaving[a.id] ? undefined : rect => removeAttachment(a.id, rect)}
            />
          ))}
        </div>
      </div>
      <div className="prompt-editor">
      {contextItems && <PromptContextChips items={contextItems} restoreFocus={() => textareaRef.current?.focus({ preventScroll: true })} />}
      <textarea
        ref={textareaRef}
        rows={1}
        aria-label="向 Agent 提问"
        placeholder="输入问题或探讨任务思路…"
        {...textareaProps}
        disabled={submitting || textareaProps?.disabled}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onPaste={pasteImages && showAttachments ? event => {
          const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
          if (files.length && !submitting) {
            event.preventDefault()
            void onAddFiles(files)
          } else textareaProps?.onPaste?.(event)
        } : textareaProps?.onPaste}
        onCompositionStart={event => { composing.current = true; textareaProps?.onCompositionStart?.(event) }}
        onCompositionEnd={event => { composing.current = false; textareaProps?.onCompositionEnd?.(event) }}
        onKeyDown={(e) => {
          if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
          textareaProps?.onKeyDown?.(e)
          if (e.defaultPrevented) return
          const last = contextItems?.at(-1)
          if (e.key === 'Backspace' && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0 && last?.remove) {
            e.preventDefault(); last.remove(); return
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            submit()
          }
        }}
      />
      <textarea
        ref={measureRef}
        className="prompt-measure"
        rows={1}
        aria-hidden="true"
        tabIndex={-1}
      />
      </div>
      <div className="prompt-toolbar">
        {additions ? <PromptAdditions {...additions} onFiles={() => fileRef.current?.click()}
          restoreFocus={() => textareaRef.current?.focus({ preventScroll: true })} /> : showAttachments && <button
          type="button"
          className="prompt-attach"
          aria-label="添加附件"
          title={attachmentTitle}
          disabled={submitting}
          onClick={() => fileRef.current?.click()}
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
            <button type="submit" className="prompt-send" aria-label={sendLabel} title={sendLabel} disabled={!readyToSend}>
              <Icon name="arrow-up" size={20} />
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
          if (showAttachments && e.target.files) onAddFiles(Array.from(e.target.files))
          e.target.value = ''
        }}
      />
    </form>
  )
}
