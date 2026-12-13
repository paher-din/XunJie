import { Children, useEffect, useRef, useState, useId, type ComponentProps, type ReactNode } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { Spinner } from '@astryxdesign/core/Spinner'
import { Icon, type IconName } from '../icons'
import { MascotSvg } from '../brand'
import { formatDuration } from './duration'
import { Markdown } from './Markdown'
import { RunIndicator } from './RunIndicator'

/**
 * Compact execution rows; multi-step runs start collapsed like Astryx ChatToolCalls.
 *
 * 折叠口径：回合进行中跟随展开，结束那一刻自动收起成一行；用户自己开合过就不再自动接管。
 * 这样现场看完的一轮和历史里读回来的一轮长得一样，长对话里不会每轮都留一堵工具墙。
 * 「自己开合过」包含在面板里点过任何东西：正在读一条工具结果时回合落定，不能把人家正在看的内容收走。
 */
export function AgentTrace({ children, className = '', active = false, grouped = false, label = '执行记录', durationMs, phase, activeLabel, flowKey, ...props }:
  ComponentProps<'div'> & { active?: boolean; grouped?: boolean; label?: string; durationMs?: number
    /** 进行中当前在做的事：思考 / 执行工具；缺省按执行算。落定后一律「已执行」。 */
    phase?: 'waiting' | 'thinking' | 'executing'
    activeLabel?: string | undefined
    /** 回合身份，用来接上等待行的状态词。 */
    flowKey?: string }) {
  const items = Children.toArray(children)
  const [open, setOpen] = useState(active)
  const manual = useRef(false)
  const wasActive = useRef(active)
  useEffect(() => {
    if (active === wasActive.current) return
    wasActive.current = active
    // 结束时自动收起；用户在这一轮里自己开合过，就尊重他的选择。
    if (!active && !manual.current) setOpen(false)
  }, [active])
  if (!grouped && items.length <= 1) return <div {...props} data-slot="trace" data-count={items.length}
    className={`agent-trace ${className}`.trim()}>{items}</div>
  const elapsed = durationMs === undefined ? null : formatDuration(durationMs)
  return <div {...props} data-slot="trace" data-count={items.length} data-active={active || undefined}
    data-run-header={durationMs === undefined ? undefined : active ? 'active' : 'settled'}
    className={`agent-trace ${className}`.trim()}>
    <Collapsible.Root open={open} onOpenChange={next => { manual.current = true; setOpen(next) }}>
      {/* 有时间口径时行内只写「已执行 3m 12s」，不再报步数；进行中改口「正在执行」，落定才叫「已执行」。
          无障碍名仍带上 label，读屏知道这是执行记录 */}
      <Collapsible.Trigger className="agent-trace-group-trigger"
        aria-label={durationMs === undefined ? undefined : `${label}，${active ? activeLabel ?? (phase === 'thinking' ? '正在思考' : '正在执行') : '已执行'} ${elapsed}`}>
        <span className="agent-trace-group-copy">
          {durationMs !== undefined ? <RunIndicator phase={active ? (phase ?? 'executing') : 'settled'} activeLabel={active ? activeLabel : undefined} durationMs={durationMs} flowKey={flowKey} />
            : <><span className="agent-trace-group-title">{label}</span>
              <span className="agent-trace-group-count">{items.length} 步</span></>}
        </span>
        <Icon name="alt-arrow-down" className="agent-trace-group-chevron" />
      </Collapsible.Trigger>
      <Collapsible.Panel className="agent-trace-group-panel" onClickCapture={() => { manual.current = true }}>
        <div className="agent-trace-group-list">{items}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  </div>
}

export { formatDuration }

/**
 * 工具调用之前的一句过程发言：属于这一轮的执行记录，不是回复。
 * 因此没有复制、没有时间戳，也不占消息气泡；与思考/工具图标左对齐，字号同「思考」、颜色同正文。
 */
export function AgentCommentary({ text }: { text: string }) {
  return <div className="agent-commentary"><Markdown text={text} variant="astryx" /></div>
}

export interface AgentTraceItemProps extends Omit<ComponentProps<typeof Collapsible.Root>, 'title' | 'className'> {
  title: ReactNode; description?: ReactNode; status?: ReactNode; className?: string; icon?: IconName | null
  tone?: 'running' | 'done' | 'error' | 'waiting' | 'neutral'
}
export function AgentTraceItem({ title, description, status, tone = 'neutral', icon = 'code-square', children, className = '', ...props }: AgentTraceItemProps) {
  return <Collapsible.Root {...props} className={`agent-trace-item ${className}`.trim()} data-slot="trace-collapsible" data-tone={tone}>
    <Collapsible.Trigger className="agent-trace-trigger" data-slot="trace-collapsible-trigger">
      <span className="agent-trace-line" data-slot="trace-line" data-status={tone}>
        {icon && <span className="agent-trace-icon" data-slot="trace-icon" aria-hidden="true"><Icon name={icon} tone="neutral" /></span>}
        <span className="agent-trace-copy"><span className="agent-trace-title" data-slot="trace-title">{title}</span>
          {description && <span className="agent-trace-description" data-slot="trace-description">{description}</span>}</span>
        <Icon name="alt-arrow-down" className="agent-trace-chevron" />
        {status && <span className="agent-trace-status"><span aria-hidden="true" className="agent-trace-state-icon">
          {tone === 'running' ? <Spinner size="md" shade="inherit" /> : tone === 'done' ? <Icon name="check-circle" /> : tone === 'error' ? <Icon name="info-circle" /> : tone === 'waiting' ? <Icon name="clock-circle" /> : null}
        </span>{status}</span>}
      </span>
    </Collapsible.Trigger>
    <Collapsible.Panel className="agent-trace-panel" data-slot="trace-collapsible-content"><div className="agent-trace-content">{children}</div></Collapsible.Panel>
  </Collapsible.Root>
}

export interface AgentRunStatusProps extends ComponentProps<'div'> {
  label?: ReactNode; phase?: 'preparing' | 'generating' | 'waiting' | 'stopped' | 'failed' | 'paused' | 'readonly'
}
export function AgentRunStatus({ label, phase = 'generating', children, className = '', ...props }: AgentRunStatusProps) {
  const busy = phase === 'generating' || phase === 'preparing'
  return <div {...props} role="status" className={`agent-run-status ${className}`.trim()} data-phase={phase}>
    <div className="agent-run-heading"><MascotSvg className="agent-run-mascot" motion={busy ? 'think' : 'idle'} /><span className="agent-run-label">{label}</span></div>
    <div className="agent-run-actions">{children}</div>
  </div>
}

export interface ReferenceAttachmentProps {
  name: string; excerpt: string; kind?: 'text' | 'code' | 'semantic'; locateLabel: string; removeLabel: string
  readOnly?: boolean; onLocate(): void; onRemove(): void
}
export function ReferenceAttachment({ name, excerpt, kind, locateLabel, removeLabel, readOnly, onLocate, onRemove }: ReferenceAttachmentProps) {
  return <div className="agent-reference"><div className="agent-reference-heading">
    <Icon name={kind === 'code' ? 'code-square' : 'clipboard-text'} />
    <button type="button" className="agent-reference-name" aria-label={locateLabel} onClick={onLocate}>{name}</button>
    <button type="button" className="agent-reference-remove" aria-label={removeLabel} disabled={readOnly} onClick={onRemove}><Icon name="close" /></button>
    </div><details><summary>查看引用片段</summary><pre data-kind={kind}>{excerpt}</pre></details></div>
}

export interface AgentQuestionProps {
  prompt: string; options: readonly { id: string; label: string }[]; allowText: boolean
  mode: 'choice' | 'text'; optionId: string; text: string; disabled: boolean; valid: boolean
  pending: boolean; skippable: boolean; onMode(mode: 'choice' | 'text', optionId?: string): void
  onText(text: string): void; onSubmit(skip?: boolean): void
}
/** Controlled presentation only: answer protection, receipts and retries belong to the host. */
export function AgentQuestion({ prompt, options, allowText, mode, optionId, text, disabled, valid, pending, skippable, onMode, onText, onSubmit }: AgentQuestionProps) {
  const id = useId()
  return <div className="agent-question-content"><p className="agent-question-prompt">{prompt}</p><form onSubmit={event => { event.preventDefault(); onSubmit() }}>
    {!!options.length && <fieldset disabled={disabled}><legend>选择你的回答</legend>
      {options.map(option => <label key={option.id} className="agent-question-option" data-selected={mode === 'choice' && optionId === option.id}>
        <input type="radio" name={id} checked={mode === 'choice' && optionId === option.id} onChange={() => onMode('choice', option.id)} /><span>{option.label}</span>
      </label>)}
      {allowText && <label className="agent-question-option" data-selected={mode === 'text'}><input type="radio" name={id} checked={mode === 'text'} onChange={() => onMode('text')} /><span>用自己的话回答</span></label>}
    </fieldset>}
    {allowText && mode === 'text' && <div className="agent-question-text"><label htmlFor={id}>你的回应</label>
      <textarea id={id} disabled={disabled} value={text} maxLength={4000} rows={3} onChange={event => onText(event.target.value)} /></div>}
    <div className="agent-question-actions"><button type="submit" className="primary" disabled={disabled || !valid}>提交回应</button>
      {skippable && <button type="button" className="outline" disabled={disabled} onClick={() => onSubmit(true)}>跳过这次提问</button>}</div>
    {pending && <p role="status" className="agent-question-hint">正在提交你的回应，输入已保留。</p>}
  </form></div>
}
