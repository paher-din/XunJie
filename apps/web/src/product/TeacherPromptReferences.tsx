import { teacherFieldNames } from '@xunjie/contracts/teacher-agent'
import { Icon } from '@xunjie/ui/icons'
import { WorkspacePopover } from '@xunjie/ui/workspace'
import { teacherTargetKey, type SessionDraftValue, type TeacherDraftTarget } from './session-drafts'

export function TeacherPromptReferences({ current, bound, references = [], fields = [], onOpenTask, onRemoveTask,
  onRemoveField, focusEditor, disabled }: {
  current?: TeacherDraftTarget; bound: boolean
  references?: TeacherDraftTarget[]; fields?: SessionDraftValue['teacherFields']
  onOpenTask?(target: TeacherDraftTarget): void
  onRemoveTask(target: TeacherDraftTarget): void
  onRemoveField(field: keyof typeof teacherFieldNames): void
  focusEditor(): void
  disabled: boolean
}) {
  const taskItem = (target: TeacherDraftTarget, isCurrent: boolean) => {
    const name = target.title.trim() || '未命名任务'
    return {
      id: teacherTargetKey(target)!, icon: 'task-design' as const,
      label: `${isCurrent ? '当前任务' : '参考任务'} · ${name}`,
      detail: target.kind === 'draft' ? `草稿 · 修订 ${target.revision}` : '已发布 · 固定版本',
      open: onOpenTask && (() => onOpenTask(target)),
      remove: !isCurrent || !bound ? () => onRemoveTask(target) : undefined,
    }
  }
  const items = [
    ...(current ? [taskItem(current, true)] : []),
    ...references.map(target => taskItem(target, false)),
    ...fields.map(({ field, text }) => {
      const short = text.trim() && !text.trim().includes('\n') && Array.from(text.trim()).length <= 36
      return { id: 'field-' + field, icon: 'student-quote' as const, label: `${teacherFieldNames[field]}${short ? ` · ${text.trim()}` : ''}`,
        detail: `${teacherFieldNames[field]} · 未保存`, text, open: undefined, remove: () => onRemoveField(field) }
    }),
  ]
  const [first, ...rest] = items
  if (!first) return null
  const preview = (item: (typeof items)[number]) => <div className="teacher-prompt-reference-preview" key={item.id}>
    <strong>{item.label}</strong>
    <p>{item.detail}</p>
    {'text' in item && <pre>{item.text || '空白'}</pre>}
    {item.open && <button type="button" className="ws-btn ghost" onClick={item.open}>查看任务</button>}
    {item.remove && <button type="button" className="ws-btn ghost" disabled={disabled} onClick={() => {
      item.remove?.()
      requestAnimationFrame(focusEditor)
    }} aria-label={`移除${item.label}`}>移除引用</button>}
  </div>
  return <div className="teacher-prompt-references" role="group" aria-label="本条消息的引用">
    <WorkspacePopover label="引用详情" align="start" closeOnAction triggerClassName="teacher-prompt-reference teacher-reference-trigger"
      accessibleLabel={first.label}
      triggerContent={<><Icon name={first.icon} size={14} /><span title={first.label}>{first.label}</span></>}>
      {preview(first)}
    </WorkspacePopover>
    {!!rest.length && <WorkspacePopover label="其他引用" align="start" closeOnAction triggerClassName="teacher-prompt-more"
      accessibleLabel={`查看其余 ${rest.length} 项引用`} triggerContent={<span>+{rest.length}</span>}>
      {rest.map(preview)}
    </WorkspacePopover>}
  </div>
}
