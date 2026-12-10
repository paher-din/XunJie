import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ATTACHMENT_KIND_ICONS, ChatComposerDock, PromptInput, type PromptAttachment, type PromptAttachmentKind, type PromptContextItem, type PromptInputProps, type PromptModelOption, type QueueNoticeProps } from '@xunjie/ui/chat'
import { fileIconName, type IconName } from '@xunjie/ui/icons'
import { ContextRing } from '@xunjie/ui/foundation'
import { resolveModelProfile, type ModelReasoningEffort } from '@xunjie/contracts/model-connections'
import type { DraftSkillsController } from '../components/workspace/references/WorkspaceReferences'
import type { ModelSelectionController } from './ModelSelection'
import { useAgentModelPicker } from './AgentModelPicker'
import './composer-float.css'

export interface PromptFiles {
  items: { id: string; name: string; size?: number; progress?: number; pending?: boolean; failed?: boolean; attachmentKind?: PromptAttachmentKind; src?: string }[]
  busy: boolean; error: string
  add(files: File[]): void | Promise<void>
  remove(id: string): void
}
/** Only a whitespace-delimited command at the caret is a Skill query; URLs and paths remain plain text. */
export function skillCommandAt(value: string, caret = value.length) {
  if (caret < 0 || caret > value.length) return null
  const match = /(?:^|\s)\/([^/\s]{0,80})$/u.exec(value.slice(0, caret))
  return match ? { start: caret - match[1].length - 1, end: caret, query: match[1] } : null
}
function promptAttachmentKind(name: string): PromptAttachmentKind {
  if (/\.(?:c|h|cc|cpp|hpp|mjs|cjs|js|jsx|ts|tsx|py|java|go|rs|sh|bash|sql|xml|ya?ml|toml|html?|css)$/i.test(name)) return 'code'
  if (/\.(?:csv|tsv)$/i.test(name)) return 'spreadsheet'
  return 'document'
}

/** 文件引用在正文里的锚点：只有 `@` 指令会创建；加号入口不生成正文引用。 */
type FileAnchor = { offset: number; char: boolean; state: 'active' | 'consumed' | 'canceled' }
function fileChipIcon(name: string): IconName {
  const icon = fileIconName(name)
  return icon === 'file-unknown' ? ATTACHMENT_KIND_ICONS[promptAttachmentKind(name)] : icon
}

type FileChip = {
  id: string
  name: string
  icon: IconName
  offset: number
  /** 附件列表里当前对应的 id；上传中会从本地临时 id 切到队列 id，绑定后随瓦片一起移除。 */
  currentId: string
  /** 最近一次绑定到的附件是否仍在排队；决定 id 切换时给不给宽限。 */
  pending?: boolean
  caret: 'token' | 'preserve' | 'none'
  caretAt?: number
}

function textChange(previous: string, next: string) {
  let start = 0
  while (start < previous.length && start < next.length && previous[start] === next[start]) start += 1
  let endPrevious = previous.length, endNext = next.length
  while (endPrevious > start && endNext > start && previous[endPrevious - 1] === next[endNext - 1]) {
    endPrevious -= 1
    endNext -= 1
  }
  return {
    start,
    endPrevious,
    removedLength: endPrevious - start,
    insertedLength: endNext - start,
    inserted: next.slice(start, endNext),
  }
}

/**
 * 对话输入坞：主页 Agent 对话与工作区侧栏共用同一种悬浮形态。
 * 输入卡绝对贴在宿主底缘，宿主要 `data-composer-host` 才能收到实测高度并给消息区留底距。
 */
export function ProductComposerDock({ children, atBottom = true, onBackToBottom = () => {}, queue }: {
  children: ReactNode; atBottom?: boolean; onBackToBottom?: () => void; queue?: QueueNoticeProps
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const following = useRef(atBottom)
  following.current = atBottom
  // 输入卡高度随换行、附件与面板变化；写回宿主的 --product-composer-height，
  // 消息区按同一数值留出底距，右侧滚动条仍走完整页高。
  useLayoutEffect(() => {
    const dock = layer.current
    const host = dock?.closest<HTMLElement>('[data-composer-host]')
    if (!dock || !host) return
    let frame = 0
    let measured = false
    const sync = () => {
      const height = dock.getBoundingClientRect().height
      if (height <= 0) return
      const next = `${Math.ceil(height)}px`
      if (host.style.getPropertyValue('--product-composer-height') === next) return
      host.style.setProperty('--product-composer-height', next)
      if (!measured) { measured = true; return }
      if (!following.current) return
      const scroller = host.querySelector<HTMLElement>('.chat-wrap')
      if (!scroller) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight })
    }
    sync()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync)
    observer?.observe(dock)
    return () => { observer?.disconnect(); cancelAnimationFrame(frame) }
  }, [])
  return <div className="composer-float" ref={layer}>
    <ChatComposerDock anchorRef={anchor} atBottom={atBottom}
      suggestions={{ items: [], show: false, onPick: () => {} }}
      followUps={{ items: [], show: false, onPick: () => {}, label: '' }}
      queue={queue}
      onBackToBottom={onBackToBottom} input={children}
      disclaimer="" />
  </div>
}

const effortLabels = { auto: '默认', none: '关闭', enabled: '开启', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '更高', max: '最高' } as const satisfies Record<ModelReasoningEffort, string>

import type { DraftPlugins } from './plugins'
import { teacherTargetKey, type TeacherDraftTarget } from './session-drafts'

export function ProductPromptInput({ selection, readOnly, onModelSettings, onModelSelected, applyingModel, modelLocked = false, contextUsage, files, skills, plugins, tasks, selectedTasks, onTask, allowFiles = true, teacherReferences, ...input }:
  Pick<PromptInputProps, 'value' | 'onChange' | 'onSend' | 'canSend' | 'autoFocus' | 'submitting' | 'sending' | 'flight' | 'inputRef' | 'textareaProps' | 'sendLabel'
    | 'busy' | 'onStop' | 'onResume' | 'resumeLabel' | 'actionDisabled' | 'pasteImages' | 'referenceBar' | 'compactToolbar'> & {
  selection: ModelSelectionController; readOnly: boolean; onModelSettings?: () => void
  onModelSelected?: Parameters<ModelSelectionController['choose']>[1]; applyingModel?: boolean; contextUsage?: { model: { connectionId: string; version: number }; tokens: number; lowerBound: boolean }
  /** A Turn fixes its model; the next Turn adopts any later picker change. */
  modelLocked?: boolean
  files: PromptFiles; skills?: DraftSkillsController; plugins?: DraftPlugins; allowFiles?: boolean
  tasks?: TeacherDraftTarget[]; selectedTasks?: TeacherDraftTarget[]; onTask?(task: TeacherDraftTarget, text: string): void
  /** 教师任务/字段引用：与正文一起以蓝色标签行内显示，带悬停详情弹层。 */
  teacherReferences?: readonly PromptContextItem[]
}) {
  const picker = useAgentModelPicker(selection)
  const [menu, setMenu] = useState<'add' | 'skills' | 'slash' | null>(null)
  const fallbackInput = useRef<HTMLTextAreaElement>(null), editor = input.inputRef ?? fallbackInput
  const skillListId = useId()
  const command = useRef<ReturnType<typeof skillCommandAt>>(null), composing = useRef(false)
  /** 纯文本光标位置；输入框里的内联技能标记占可见字符但不属于纯文本，不能直接读 textarea 的 selectionStart。 */
  const plainCaret = useRef(0)
  /** 技能在纯文本里的锚点：用户在哪个 `/` 位置选中它，标签就出现在哪里。 */
  const skillAnchors = useRef(new Map<string, number>())
  /** 通过 `@` 附件入口选择的文件：选中即生成正文引用标签，附件 id 由绑定 effect 补上。 */
  const [fileChips, setFileChips] = useState<FileChip[]>([])
  const fileSerial = useRef(0)
  const referenceTimers = useRef<number[]>([])
  const chipTimers = useRef(new Map<string, number>())
  const filesRef = useRef(files.items)
  filesRef.current = files.items
  const anchors = useRef<FileAnchor[]>([])
  /** 最近一次 `@` 打开的锚点；选中技能或插入文件后置空。 */
  const atAnchor = useRef<FileAnchor | null>(null)
  const expectAt = useRef(false), atKey = useRef(false), lastValue = useRef(input.value)
  const expectTimer = useRef<number | null>(null)
  const [activeSkill, setActiveSkill] = useState('')
  const disabled = readOnly || input.submitting || input.textareaProps?.disabled || files.busy
  const query = menu === 'slash' ? (command.current?.query ?? '').toLocaleLowerCase() : ''
  const visibleSkills = (skills?.options ?? []).filter(option => !option.disabled && `${option.name} ${option.description}`.toLocaleLowerCase().includes(query))
  const enabledSkills = visibleSkills.filter(option => !option.fixed && !option.unavailable && !disabled && !skills?.loading && !skills?.error)
  const visiblePlugins = (plugins?.options ?? []).filter(({ manifest }) => `${manifest.name} ${manifest.description}`.toLocaleLowerCase().includes(query))
  const taskId = (item: TeacherDraftTarget) => 'task-' + teacherTargetKey(item)
  const activeIds = menu === 'add' ? (tasks ?? []).map(taskId)
    : [...enabledSkills.map(option => option.skillId), ...(!disabled && menu === 'slash' ? visiblePlugins.map(({ manifest }) => 'plugin-' + manifest.id) : [])]
  const active = activeIds.includes(activeSkill) ? activeSkill : activeIds[0]
  const updateCommand = (value: string, caret: number) => {
    const next = !disabled && !composing.current ? skillCommandAt(value, caret) : null
    command.current = next; setActiveSkill('')
    if (next) setMenu('slash')
    else setMenu(current => current === 'slash' ? null : current)
  }
  const selectedSkills = skills?.selected ?? []
  const pickSkill = (id: string) => {
    if (id.startsWith('task-')) {
      const match = tasks?.find(item => taskId(item) === id)
      if (!match || disabled || !onTask) return
      const at = atAnchor.current
      const text = at?.state === 'active' && at.char
        ? input.value.slice(0, at.offset) + input.value.slice(at.offset + 1) : input.value
      atAnchor.current = null
      onTask(match, text)
      setMenu(null)
      requestAnimationFrame(() => editor.current?.focus({ preventScroll: true }))
      return
    }
    if (id.startsWith('plugin-')) {
      const plugin = visiblePlugins.find(({ manifest }) => id === 'plugin-' + manifest.id)?.manifest
      const slash = command.current
      if (!plugin || !plugins || disabled || (!slash && menu !== 'add')) return
      const selected = plugins.selected.filter(item => item.pluginId !== plugin.id)
      const alreadySelected = selected.length !== plugins.selected.length
      if (menu === 'add' && alreadySelected) plugins.choose(selected)
      else if (selected.length < 8) plugins.choose([...selected, { pluginId: plugin.id, version: plugin.version }])
      if (slash) input.onChange(input.value.slice(0, slash.start) + input.value.slice(slash.end))
      else if (atAnchor.current?.state === 'active' && atAnchor.current.char) {
        const at = atAnchor.current
        const start = at.offset > 0 && /[ \t]/u.test(input.value[at.offset - 1]!) ? at.offset - 1 : at.offset
        input.onChange(input.value.slice(0, start) + input.value.slice(at.offset + 1))
        at.state = 'canceled'
        atAnchor.current = null
      }
      command.current = null
      setMenu(null)
      return
    }
    const option = visibleSkills.find(item => item.skillId === id)
    if (!option || option.fixed || option.unavailable || disabled || skills?.loading || skills?.error || !skills) return
    const existing = selectedSkills.find(item => item.skillId === id)
    const slash = menu === 'slash' ? command.current : null
    const atCommand = menu === 'add' && atAnchor.current?.state === 'active' && atAnchor.current.char
      ? atAnchor.current.offset : undefined
    // 标签自己带与前后文字等宽的空隙：把 `/` 或 `@` 前那一个空格一并吞掉，标签两侧才一样宽。
    const commandStart = atCommand !== undefined && atCommand > 0 && /[ \t]/u.test(input.value[atCommand - 1]!)
      ? atCommand - 1 : atCommand
    const at = slash && slash.start > 0 && /[ \t]/u.test(input.value[slash.start - 1]!) ? slash.start - 1 : slash?.start ?? commandStart
    const turningOff = existing?.version === option.version && menu !== 'slash'
    const key = `${id}:${option.version}`
    if (turningOff) skillAnchors.current.delete(key)
    else skillAnchors.current.set(key, at ?? plainCaret.current)
    const next = selectedSkills.filter(item => item.skillId !== id)
    skills.choose(existing?.version === option.version ? menu === 'slash' ? selectedSkills : next : [...next, { skillId: id, version: option.version }])
    if (slash && at !== undefined) input.onChange(input.value.slice(0, at) + input.value.slice(slash.end))
    else if (atCommand !== undefined && commandStart !== undefined) {
      // 选中技能后 `@` 已完成使命，和它前面吞掉的空格一起从正文消失。
      input.onChange(input.value.slice(0, commandStart) + input.value.slice(atCommand + 1))
      if (atAnchor.current) atAnchor.current.state = 'canceled'
      atAnchor.current = null
    }
    command.current = null
    setMenu(null)
  }
  const queueFileReferences = (selected: File[]) => {
    if (!selected.length) return
    // 文件引用落在 `@` 上；整批文件共享同一个锚点。
    const anchor: FileAnchor = atAnchor.current?.state === 'active' && atAnchor.current.char
      ? atAnchor.current
      : { offset: plainCaret.current, char: false, state: 'active' }
    const originalAt = anchor.offset
    if (anchor.char && input.value[originalAt] !== '@') {
      anchor.state = 'canceled'
      if (atAnchor.current === anchor) atAnchor.current = null
      return
    }
    const space = anchor.char && originalAt > 0 && /[ \t]/u.test(input.value[originalAt - 1]!) ? 1 : 0
    const start = anchor.char ? originalAt - space : originalAt
    anchor.offset = start
    anchor.state = 'consumed'
    if (atAnchor.current === anchor) atAnchor.current = null
    // 用户在打开文件选择器前已经接着写了问题：标签落位后光标要留在原文末尾，不要被拽回标签。
    const plain = plainCaret.current
    let caret: FileChip['caret'] = 'token'
    let caretAt: number | undefined
    if (anchor.char) {
      if (plain === originalAt + 1) caret = 'token'
      else if (plain > originalAt) { caret = 'preserve'; caretAt = Math.max(0, plain - 1 - space) }
      else { caret = 'preserve'; caretAt = plain }
    } else if (plain !== originalAt) { caret = 'preserve'; caretAt = plain }
    const stamp = ++fileSerial.current
    const created: FileChip[] = selected.map((file, index) => ({
      id: `file:${stamp}:${index}`,
      name: file.name,
      icon: fileChipIcon(file.name),
      offset: start,
      currentId: '',
      pending: true,
      caret: index === selected.length - 1 ? caret : 'none',
      ...(index === selected.length - 1 && caretAt !== undefined ? { caretAt } : {}),
    }))
    setFileChips(previous => [...previous, ...created])
    // 标签直接出现；如果文件始终没有进入附件列表（例如当前会话不可写），撤掉这条空引用。
    const ids = new Set(created.map(chip => chip.id))
    referenceTimers.current.push(window.setTimeout(() => {
      setFileChips(previous => {
        const next = previous.filter(chip => !ids.has(chip.id) || !!chip.currentId)
        return next.length === previous.length ? previous : next
      })
    }, 2500))
    if (anchor.char) input.onChange(input.value.slice(0, start) + input.value.slice(originalAt + 1))
  }
  useEffect(() => () => {
    for (const timer of referenceTimers.current) window.clearTimeout(timer)
    for (const timer of chipTimers.current.values()) window.clearTimeout(timer)
  }, [])
  useEffect(() => () => {
    if (expectTimer.current !== null) window.clearTimeout(expectTimer.current)
  }, [])
  // 跟随正文编辑移动所有文件锚点；期望中的 `@` 只有在真的出现在新文本里才建立锚点。
  useEffect(() => {
    const previous = lastValue.current, next = input.value
    if (previous === next) return
    lastValue.current = next
    const change = textChange(previous, next)
    if (expectAt.current) {
      expectAt.current = false
      if (expectTimer.current !== null) { window.clearTimeout(expectTimer.current); expectTimer.current = null }
      if (change.inserted.startsWith('@')) {
        const anchor: FileAnchor = { offset: change.start, char: true, state: 'active' }
        anchors.current.push(anchor)
        atAnchor.current = anchor
        setMenu('add')
        return
      }
    }
    for (const anchor of anchors.current) {
      if (anchor.state === 'canceled') continue
      const at = anchor.offset
      let offset = at
      if (at < change.start) { /* 编辑发生在锚点之前，位置不变 */ }
      else if (at >= change.endPrevious) offset = at + change.insertedLength - change.removedLength
      else offset = change.start + change.insertedLength
      offset = Math.max(0, Math.min(offset, next.length))
      // `@` 被删掉或替换，这个锚点不再生成标签；已落位的标签已被消费，只跟随移动。
      if (anchor.char && anchor.state === 'active' && next[offset] !== '@') {
        anchor.state = 'canceled'
        if (atAnchor.current === anchor) atAnchor.current = null
        continue
      }
      anchor.offset = offset
    }
  }, [input.value])
  // 正文标签先于上传完成出现；附件瓦片进列表后按文件名绑定，并跟随临时 id → 队列 id 的切换。
  // 切换的瞬间可能有一两帧两边都不在列表里，给 500ms 宽限，超时仍找不到才撤掉引用。
  useEffect(() => {
    if (!fileChips.length) return
    const clearTimer = (id: string) => {
      const timer = chipTimers.current.get(id)
      if (timer !== undefined) { window.clearTimeout(timer); chipTimers.current.delete(id) }
    }
    const used = new Set<string>()
    for (const chip of fileChips) {
      if (!chip.currentId) continue
      if (files.items.some(item => item.id === chip.currentId && !item.failed)) used.add(chip.currentId)
    }
    const next: FileChip[] = []
    const grace: { id: string; name: string; currentId: string }[] = []
    let changed = false
    for (const chip of fileChips) {
      const current = chip.currentId ? files.items.find(item => item.id === chip.currentId) : undefined
      if (current) {
        if (current.failed) { clearTimer(chip.id); changed = true; continue }
        clearTimer(chip.id)
        const pending = !!current.pending
        if (chip.pending !== pending) { next.push({ ...chip, pending }); changed = true }
        else next.push(chip)
        continue
      }
      const candidate = files.items.find(item => item.name.trim() === chip.name.trim() && !item.failed && !used.has(item.id))
      if (candidate) {
        used.add(candidate.id)
        clearTimer(chip.id)
        next.push({ ...chip, currentId: candidate.id, pending: !!candidate.pending })
        changed = true
        continue
      }
      // 同名文件已经失败：引用立即撤掉，不留下一个指向失败附件的标签。
      if (files.items.some(item => item.name.trim() === chip.name.trim() && item.failed)) {
        clearTimer(chip.id)
        changed = true
        continue
      }
      if (chip.currentId && chip.pending) {
        next.push(chip)
        grace.push({ id: chip.id, name: chip.name, currentId: chip.currentId })
      } else if (chip.currentId) { changed = true }
      else next.push(chip)
    }
    if (changed) setFileChips(next)
    for (const chip of grace) {
      if (chipTimers.current.has(chip.id)) continue
      const timer = window.setTimeout(() => {
        chipTimers.current.delete(chip.id)
        setFileChips(latest => {
          const target = latest.find(item => item.id === chip.id)
          if (!target || target.currentId !== chip.currentId) return latest
          const replacement = filesRef.current.find(item => item.name.trim() === chip.name.trim() && !item.failed)
          if (replacement) return latest.map(item => item.id === chip.id
            ? { ...item, currentId: replacement.id, pending: !!replacement.pending } : item)
          return latest.filter(item => item.id !== chip.id)
        })
      }, 500)
      chipTimers.current.set(chip.id, timer)
    }
  }, [files.items, fileChips])
  // 只保留仍留在正文里的 `@` 锚点；文件选中后锚点已经消费。
  useEffect(() => {
    anchors.current = anchors.current.filter(anchor => anchor.state === 'active' && anchor.char)
    if (atAnchor.current && !anchors.current.includes(atAnchor.current)) atAnchor.current = null
  }, [fileChips, input.value])
  const choices = selection.selection?.options ?? []
  const byId = new Map<string, (typeof choices)[number]>()
  for (const choice of choices) {
    if (!choice.connection.enabled || !choice.connection.hasCredential || choice.connection.adapterState !== 'ready') continue
    const id = `${choice.kind}:${choice.connection.connectionId}`
    const previous = byId.get(id)
    if (!previous || previous.kind === 'personal' && previous.grantId && choice.kind === 'personal' && !choice.grantId) byId.set(id, choice)
  }
  const options: PromptModelOption[] = picker.models
  const selected = selection.selection?.selected
  const selectedId = selected ? `${selected.kind}:${selected.connection.connectionId}` : ''
  const model = picker.model
  const connection = selected?.connection
  const profile = connection ? resolveModelProfile(connection) : undefined
  const efforts = (profile?.efforts ?? ['auto']).map(level => effortLabels[level])
  const supportedEffort = !!profile && profile.efforts.some(level => level !== 'auto')
  const disabledEffort = '此模型连接采用默认思考设置'
  const effort = effortLabels[selected?.reasoningEffort ?? connection?.reasoningEffort ?? profile?.defaultEffort ?? 'auto']
  const measured = contextUsage && contextUsage.model.connectionId === connection?.connectionId
    && contextUsage.model.version === connection.version ? contextUsage : undefined
  const modelBusy = readOnly || input.submitting || selection.busy || applyingModel || modelLocked

  const skillStatus = skills?.loading ? '正在读取技能…' : skills?.error || (!visibleSkills.length
    ? query ? '没有匹配的技能' : '还没有可用技能，可在设置中导入。' : undefined)
  const contextItems: NonNullable<PromptInputProps['contextItems']> = [
    ...plugins?.selected.map(ref => ({
      id: 'plugin-' + ref.pluginId, label: plugins.options.find(({ manifest }) => manifest.id === ref.pluginId)?.manifest.name ?? ref.pluginId,
      kind: 'plugin' as const, icon: 'emoji-puzzle-piece' as const,
      remove: disabled ? undefined : () => plugins.choose(plugins.selected.filter(item => item.pluginId !== ref.pluginId)),
    })) ?? [],
    ...(skills?.explicit ? selectedSkills.map(skill => {
      const key = `${skill.skillId}:${skill.version}`
      const option = skills.options.find(item => item.skillId === skill.skillId && item.version === skill.version)
      return { id: skill.skillId, label: option?.name ?? `技能 · v${skill.version}`, kind: 'skill' as const,
        offset: skillAnchors.current.get(key) ?? 0,
        remove: disabled || option?.fixed || skills.loading || skills.error ? undefined : () => {
          skillAnchors.current.delete(key)
          skills.choose(selectedSkills.filter(item => item.skillId !== skill.skillId))
        } }
    }) : []),
    // 文件标签与技能标签同一套渲染；反序插入，让正文里先出现的仍是先选的文件。
    ...fileChips.slice().reverse().map(chip => ({
      id: chip.id, label: chip.name, kind: 'attachment' as const, icon: chip.icon, offset: chip.offset,
      caret: chip.caret,
      ...(chip.caretAt !== undefined ? { caretAt: chip.caretAt } : {}),
      remove: disabled ? undefined : () => {
        const target = (chip.currentId && files.items.find(item => item.id === chip.currentId))
          ?? files.items.find(item => item.name.trim() === chip.name.trim())
        if (target) files.remove(target.id)
        setFileChips(previous => previous.filter(item => item.id !== chip.id))
      },
    })),
    // 教师任务/字段引用：没有正文锚点，统一贴在正文开头，与其它引用同套蓝色标签渲染。
    ...(teacherReferences ?? []),
  ]
  const attachments: PromptAttachment[] = files.items.map(file => ({ id: file.id, name: file.name,
    size: file.size ?? 0, kind: file.attachmentKind ?? promptAttachmentKind(file.name), ...(file.src ? { src: file.src } : {}),
    ...(file.progress !== undefined ? { progress: file.progress } : {}), ...(file.pending ? { pending: true } : {}),
    ...(file.failed ? { failed: true } : {}) }))
  return <PromptInput {...input} inputRef={editor} attachments={attachments} showAttachments={allowFiles}
    onAddFiles={(selected, options) => {
      if (disabled) return
      // 只有 `@` 唤起的附件入口生成正文引用；加号、回形针、拖拽和粘贴都只作为附件。
      if (options?.reference && atAnchor.current?.state === 'active' && atAnchor.current.char) queueFileReferences(selected)
      void files.add(selected)
    }} onRemoveAttachment={files.remove}
    attachmentTitle={input.pasteImages ? '添加图片、文本、代码文件、PDF 或 PowerPoint' : '添加文本、代码文件、PDF 或 PowerPoint'}
    canSend={input.canSend && !files.busy && !selection.busy && !skills?.loading && !skills?.error && menu !== 'slash'}
    onSelectionChange={start => { plainCaret.current = start }}
    onChange={value => {
      input.onChange(value)
      if (atKey.current) {
        // 刚输入的 `@` 留在正文里，同时把面板切到「添加」；这一次不再回退成斜杠检索。
        atKey.current = false
        command.current = null
        setActiveSkill('')
        setMenu('add')
        return
      }
      updateCommand(value, plainCaret.current)
    }}
    textareaProps={{ ...input.textareaProps,
      role: menu === 'slash' && !disabled ? 'combobox' : undefined,
      'aria-expanded': menu === 'slash' && !disabled ? true : undefined,
      'aria-controls': menu === 'slash' && !disabled ? skillListId : undefined,
      'aria-haspopup': menu === 'slash' && !disabled ? 'listbox' : undefined,
      'aria-activedescendant': menu === 'slash' && !disabled && active ? `${skillListId}-${active}` : undefined,
      onSelect: event => {
        input.textareaProps?.onSelect?.(event)
        if (menu === 'slash' && command.current && !composing.current) {
          const next = event.currentTarget.selectionStart === event.currentTarget.selectionEnd
            ? skillCommandAt(input.value, plainCaret.current) : null
          if (!next) { command.current = null; setMenu(null) }
          else if (next.start !== command.current?.start || next.end !== command.current?.end) updateCommand(input.value, plainCaret.current)
        }
      },
      onCompositionStart: event => { composing.current = true; setMenu(null); input.textareaProps?.onCompositionStart?.(event) },
      onCompositionEnd: event => { composing.current = false; input.textareaProps?.onCompositionEnd?.(event); updateCommand(input.value, plainCaret.current) },
      onKeyDown: event => {
        input.textareaProps?.onKeyDown?.(event)
        if (event.defaultPrevented) return
        // @ 是左下角加号面板的键盘入口：字符本身保留在正文里，作为之后文件引用标签的位置。
        if (event.key === '@' && !disabled && !event.metaKey && !event.ctrlKey && !event.altKey) {
          command.current = null
          setActiveSkill('')
          setMenu('add')
          atKey.current = true
          expectAt.current = true
          if (expectTimer.current !== null) window.clearTimeout(expectTimer.current)
          expectTimer.current = window.setTimeout(() => {
            expectAt.current = false
            atKey.current = false
          }, 600)
          return
        }
        if (menu !== 'slash' && (menu !== 'add' || !atAnchor.current?.char || !tasks?.length)) return
        if (event.key === 'Escape') { event.preventDefault(); command.current = null; setMenu(null) }
        if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault()
          if (activeIds.length) {
            const index = activeIds.indexOf(active ?? '')
            setActiveSkill(activeIds[(index + (event.key === 'ArrowDown' ? 1 : -1) + activeIds.length) % activeIds.length]!)
          }
        }
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (active) pickSkill(active) }
      } }}
    additions={{ allowFiles, view: disabled ? null : menu === 'slash' ? 'skills' : menu, disabled, skills: visibleSkills.map(option => ({ id: option.skillId,
      label: option.name, description: option.unavailable || option.description, selected: option.fixed || selectedSkills.some(item => item.skillId === option.skillId && item.version === option.version),
      disabled: !!(option.fixed || option.unavailable || disabled || skills?.loading || skills?.error) })),
      plugins: plugins ? visiblePlugins.map(({ manifest }) => ({
        id: 'plugin-' + manifest.id, label: manifest.name, description: manifest.description,
        selected: plugins.selected.some(item => item.pluginId === manifest.id), disabled,
      })) : undefined,
      tasks: menu === 'add' ? tasks?.map(item => ({ id: taskId(item), label: item.title, disabled,
        description: item.kind === 'draft' ? `草稿 · 修订 ${item.revision}` : '已发布 · 固定版本',
        selected: selectedTasks?.some(task => taskId(task) === taskId(item)) })) : undefined,
      skillStatus, listId: skillListId, activeSkillId: active, onActiveSkill: setActiveSkill, isSlash: menu === 'slash',
      onView: view => {
        command.current = null
        setActiveSkill('')
        // 加号是光标入口：不要复用之前留下、已经关闭面板的 `@` 锚点。
        if (view === 'add') atAnchor.current = null
        setMenu(view)
      }, onSkill: pickSkill, focusSkills: menu === 'skills' }}
    contextItems={contextItems}
    contextIndicator={<ContextRing tokens={measured?.tokens} limit={connection?.contextWindow} lowerBound={measured?.lowerBound} usageLabel="上次调用" />}
    model={model} models={selection.stale ? [] : options} onModelSettings={onModelSettings}
    modelDisabled={modelBusy || (!onModelSettings && (selection.stale || !options.length))}
    onModelChange={id => { const choice = byId.get(id); if (choice && id !== selectedId) void selection.choose(choice, onModelSelected) }}
    effort={effort} efforts={efforts} showEffort={!!connection}
    effortDisabled={modelBusy || selection.stale || !supportedEffort || !byId.has(selectedId)} effortTitle={supportedEffort ? undefined : disabledEffort}
    onEffortChange={(_id, level) => {
      const next = (Object.keys(effortLabels) as ModelReasoningEffort[]).find(key => effortLabels[key] === level) ?? 'auto'
      if (selected && supportedEffort && level !== effort) void selection.choose(selected, undefined, next)
    }}
    status={files.error ? { role: 'alert', text: files.error } : files.busy ? { role: 'status', text: '正在准备附件…' }
      : selection.error ? { role: 'status', text: selection.error } : undefined} />
}
