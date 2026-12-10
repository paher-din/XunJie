import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Icon, type IconName } from '../icons'

export interface PromptContextItem {
  id: string
  label: string
  kind: 'attachment' | 'skill' | 'plugin' | 'task'
  /** 引用标签左侧的图标：文件用对应类型的文件图标，技能沿用 skill 图标。 */
  icon?: IconName
  /** 纯文本里的插入位置；同一位置的标记按数组顺序排列。缺省贴在开头。 */
  offset?: number
  /**
   * 新标签插入后的光标位置：默认落到标签右侧；preserve 回到 caretAt（纯文本偏移）；
   * none 交给同一批里的其它标签决定，避免多个标签同时抢光标。
   */
  caret?: 'token' | 'preserve' | 'none'
  caretAt?: number
  remove?: () => void
  /** Keep a separately selected reference when the text selection is replaced. */
  preserveOnTextEdit?: boolean
  /** 悬停详情弹层的可访问标签；存在 preview 时启用标签上的详情弹层。 */
  popoverLabel?: string
  /** 悬停详情弹层内容；缺省时标签维持原样，不包裹弹层。 */
  preview?: ReactNode
}

export interface PromptAdditionsProps {
  view: 'add' | 'skills' | null
  allowFiles?: boolean
  disabled?: boolean
  skills: readonly { id: string; label: string; description: string; disabled?: boolean; selected?: boolean }[]
  plugins?: PromptAdditionsProps['skills']
  tasks?: PromptAdditionsProps['skills']
  skillStatus?: string
  onView: (view: PromptAdditionsProps['view']) => void
  onFiles: () => void
  onSkill: (id: string) => void
  focusSkills?: boolean
  listId?: string
  activeSkillId?: string
  onActiveSkill?: (id: string) => void
  isSlash?: boolean
  restoreFocus: () => void
}

type PanelView = Exclude<PromptAdditionsProps['view'], null>
/** 添加分组里的附件项在本地高亮状态中的哨兵值；技能 id 都是外部 id，不会与它冲突。 */
const FILE_ITEM = '__files'

/** 输入框左下角的加号：只负责开合，面板本身在输入框顶部展开。 */
export function PromptAddTrigger({ view, allowFiles = true, hasPlugins = false, disabled, listId, onClick, triggerRef }: {
  view: PromptAdditionsProps['view']
  allowFiles?: boolean
  hasPlugins?: boolean
  disabled?: boolean
  listId?: string
  onClick: () => void
  triggerRef: RefObject<HTMLButtonElement | null>
}) {
  return <button ref={triggerRef} type="button" className="prompt-attach" aria-label={view ? '关闭面板' : allowFiles ? '添加' : hasPlugins ? '选择技能或插件' : '选择技能'}
    aria-haspopup={!allowFiles || view === 'skills' ? 'listbox' : 'menu'}
    aria-expanded={!!view} aria-controls={view ? listId : undefined} disabled={disabled}
    data-open={view === 'add'} data-view={view ?? undefined} onClick={onClick}><Icon name="add" size={18} /></button>
}

/**
 * 从输入框顶端长出来的命令面板：「添加」在上、「技能」在下，用分组标题和一条 hairline
 * 与输入区分开。高度由外层覆盖层实测，关闭时内容保留到收起动画结束。
 */
export function PromptAddPanel({ view, open, skills, plugins, tasks, skillStatus, onSkill, onFiles, focusSkills, focusFirst,
  listId: suppliedId, activeSkillId, onActiveSkill, isSlash, restoreFocus, rootRef }: {
  view: PanelView
  open: boolean
  skills: PromptAdditionsProps['skills']
  plugins?: PromptAdditionsProps['skills']
  tasks?: PromptAdditionsProps['skills']
  skillStatus?: string
  onSkill: (id: string) => void
  onFiles: () => void
  focusSkills?: boolean
  /** 从加号/技能按钮打开时为真；输入 `@` 或 `/` 唤起时焦点留在正文。 */
  focusFirst?: boolean
  listId?: string
  activeSkillId?: string
  onActiveSkill?: (id: string) => void
  isSlash?: boolean
  restoreFocus: () => void
  rootRef?: RefObject<HTMLDivElement | null>
}) {
  const fallbackId = useId(), listId = suppliedId ?? fallbackId
  const [localActive, setLocalActive] = useState('')
  const options = [...skills, ...plugins ?? [], ...tasks ?? []]
  const active = options.find(skill => skill.id === (activeSkillId || localActive) && !skill.disabled)?.id
  const fileActive = view === 'add' && localActive === FILE_ITEM
  const firstEnabledId = skills.find(skill => !skill.disabled)?.id
  const hasEnabled = options.some(skill => !skill.disabled)
  const highlight = (id: string) => { setLocalActive(id); onActiveSkill?.(id) }
  const highlightFile = () => { setLocalActive(FILE_ITEM); onActiveSkill?.('') }
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open || view !== 'skills' || !active) return
    document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [open, view, active, listId])

  // 加号打开时默认落在第一项，并把焦点送进去；斜杠唤起时焦点留在正文，方向键由输入框接管。
  // 输入 `@` 唤起时同样留在正文：面板只是提示，用户还要接着把问题写完。
  // 面板刚挂载时行还是 0 高度，focus 不一定派发 focus 事件，所以高亮状态单独设一次。
  // 「添加」在上后第一项是附件，用 FILE_ITEM 哨兵让高亮和焦点指向同一行；allowFiles=false 时回落到首个技能。
  useEffect(() => {
    if (!open) return
    if (!(focusFirst || view === 'skills' && focusSkills)) return
    const first = scroller.current?.querySelector<HTMLButtonElement>('.prompt-panel-item:not(:disabled)')
    if (!first) { if (view === 'add') setLocalActive(''); return }
    setLocalActive(first.dataset.kind === 'file' ? FILE_ITEM : first.dataset.skill ?? '')
    first.focus({ preventScroll: true })
  }, [open, view, focusFirst, focusSkills, firstEnabledId])

  /** 面板已经接管焦点时才跟着鼠标走；正文还在输入时，悬停只换高亮底色。 */
  const ownsFocus = () => !!scroller.current && scroller.current.contains(document.activeElement)

  const skillRow = (skill: PromptAdditionsProps['skills'][number], plugin = false) => <button key={skill.id} id={`${listId}-${skill.id}`} type="button"
    className="prompt-panel-item" data-kind="skill" data-active={active === skill.id} data-skill={skill.id}
    role={view === 'add' ? 'menuitemcheckbox' : 'option'} aria-checked={view === 'add' ? !!skill.selected : undefined}
    aria-selected={view === 'skills' ? !!skill.selected : undefined} aria-label={skill.label}
    aria-describedby={skill.description ? `${listId}-${skill.id}-desc` : undefined}
    disabled={skill.disabled} title={skill.description}
    onFocus={() => highlight(skill.id)} onPointerEnter={event => {
      if (skill.disabled) return
      highlight(skill.id)
      if (open && view === 'add' && ownsFocus()) event.currentTarget.focus({ preventScroll: true })
    }}
    onClick={() => { onSkill(skill.id); restoreFocus() }}>
    <span className="prompt-panel-icon"><Icon name={skill.id.startsWith('task-') ? 'task-design' : plugin ? 'emoji-puzzle-piece' : 'skill'} size={18} /></span>
    <span className="prompt-panel-copy"><strong>{skill.label}</strong>{skill.description && <small id={`${listId}-${skill.id}-desc`}>{skill.description}</small>}</span>
    {skill.selected && <span className="prompt-panel-check"><Icon name="check" size={14} /></span>}
  </button>

  return <div className="prompt-panel" ref={rootRef} data-open={open} data-view={view}>
    <div className="prompt-panel-clip">
      <div className="prompt-panel-inner">
        <div className="prompt-panel-scroll" ref={scroller} id={listId}
          role={view === 'add' ? 'menu' : 'listbox'}
          aria-multiselectable={view === 'skills' ? true : undefined} aria-label={view === 'add' ? '添加' : plugins ? '选择技能或插件' : '选择技能'}>
          {view === 'add' && <div role="group" aria-labelledby={`${listId}-actions`}>
            <div className="prompt-panel-group" id={`${listId}-actions`}>
              <span className="prompt-panel-label">添加</span>
              <span className="prompt-panel-hint" aria-hidden="true">输入 @ 快速调用</span>
            </div>
            <button type="button" className="prompt-panel-item" data-kind="file" role="menuitem" data-active={fileActive}
              aria-label="附件" aria-describedby={`${listId}-files-desc`}
              onFocus={highlightFile} onPointerEnter={event => {
                highlightFile()
                if (open && view === 'add' && ownsFocus()) event.currentTarget.focus({ preventScroll: true })
              }}
              onClick={() => onFiles()}>
              <span className="prompt-panel-icon"><Icon name="paperclip" size={18} /></span>
              <span className="prompt-panel-copy"><strong>附件</strong><small id={`${listId}-files-desc`}>添加文本、代码文件或 PDF</small></span>
            </button>
          </div>}
          {view === 'add' && !!tasks?.length && <div role="group" aria-labelledby={`${listId}-tasks`}>
            <div className="prompt-panel-group" id={`${listId}-tasks`}><span className="prompt-panel-label">任务</span></div>
            {tasks.map(item => skillRow(item))}
          </div>}
          <div role="group" aria-labelledby={`${listId}-skills`}>
            <div className="prompt-panel-group" id={`${listId}-skills`}>
              <span className="prompt-panel-label">技能</span>
              <span className="prompt-panel-count">({skills.length})</span>
              {view === 'add' && <span className="prompt-panel-hint" aria-hidden="true">输入 / 快速调用</span>}
            </div>
            {skills.map(skill => skillRow(skill))}
            {skillStatus ? <p className="prompt-panel-status" role="status">{skillStatus}</p>
              : !skills.length && <p className="prompt-panel-status" role="status">{isSlash ? '没有匹配的技能' : '暂无可用技能'}</p>}
          </div>
          {plugins && <div role="group" aria-labelledby={`${listId}-plugins`}>
            <div className="prompt-panel-group" id={`${listId}-plugins`}><span className="prompt-panel-label">插件</span>
              <span className="prompt-panel-count">({plugins.length})</span>
              {view === 'add' && <span className="prompt-panel-hint" aria-hidden="true">输入 / 快速调用</span>}
            </div>
            {plugins.map(plugin => skillRow(plugin, true))}
            {!plugins.length && <p className="prompt-panel-status" role="status">{isSlash ? '没有匹配的插件' : '还没有可用插件，可在设置中安装。'}</p>}
          </div>}
        </div>
        {view === 'skills' && isSlash && hasEnabled && <div className="prompt-panel-footer" aria-hidden="true">↑↓ 选择 · Enter 确认 · Esc 关闭</div>}
      </div>
    </div>
  </div>
}
