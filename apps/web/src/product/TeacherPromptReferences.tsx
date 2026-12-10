import type { ReactNode } from 'react'
import { teacherFieldNames } from '@xunjie/contracts/teacher-agent'
import type { PromptContextItem } from '@xunjie/ui/chat'
import { teacherTargetKey, type SessionDraftValue, type TeacherDraftTarget } from './session-drafts'

type ReferenceArgs = {
  current?: TeacherDraftTarget; bound: boolean
  references?: TeacherDraftTarget[]; fields?: SessionDraftValue['teacherFields']
  onOpenTask?(target: TeacherDraftTarget): void
  onRemoveTask(target: TeacherDraftTarget): void
  onRemoveField(field: keyof typeof teacherFieldNames): void
  focusEditor(): void
  disabled: boolean
}

type ReferenceEntry = {
  id: string
  icon: 'task-design' | 'student-quote'
  label: string
  detail: string
  text?: string
  open?: () => void
  remove?: () => void
}

export function teacherPromptReferencePreview(item: ReferenceEntry, disabled: boolean, focusEditor: () => void): ReactNode {
  // 标题由 WorkspacePopover 的 heading 层统一呈现，这里只放修订/版本、字段正文与操作，避免重复标题。
  return <div className="teacher-prompt-reference-preview">
    <p>{item.detail}</p>
    {item.text !== undefined && <pre>{item.text || '空白'}</pre>}
    {item.open && <button type="button" className="ws-btn ghost" onClick={item.open}>查看任务</button>}
    {item.remove && <button type="button" className="ws-btn ghost" disabled={disabled} onClick={() => {
      item.remove?.()
      requestAnimationFrame(focusEditor)
    }} aria-label={`移除${item.label}`}>移除引用</button>}
  </div>
}

export function teacherPromptReferenceItems({ current, bound, references = [], fields = [], onOpenTask,
  onRemoveTask, onRemoveField, focusEditor, disabled }: ReferenceArgs): PromptContextItem[] {
  const taskItem = (target: TeacherDraftTarget, isCurrent: boolean): ReferenceEntry => {
    const name = target.title.trim() || '未命名任务'
    return {
      id: teacherTargetKey(target)!,
      icon: 'task-design',
      label: `${isCurrent ? '当前任务' : '参考任务'} · ${name}`,
      detail: target.kind === 'draft' ? `草稿 · 修订 ${target.revision}` : '已发布 · 固定版本',
      open: onOpenTask && (() => onOpenTask(target)),
      remove: !isCurrent || !bound ? () => onRemoveTask(target) : undefined,
    }
  }
  const entries: ReferenceEntry[] = [
    ...(current ? [taskItem(current, true)] : []),
    ...references.map(target => taskItem(target, false)),
    ...fields.map(({ field, text }) => {
      const short = text.trim() && !text.trim().includes('\n') && Array.from(text.trim()).length <= 36
      return {
        id: 'field-' + field,
        icon: 'student-quote' as const,
        label: `${teacherFieldNames[field]}${short ? ` · ${text.trim()}` : ''}`,
        detail: `${teacherFieldNames[field]} · 未保存`,
        text,
        open: undefined,
        remove: () => onRemoveField(field),
      }
    }),
  ]
  return entries.map(item => ({
    id: item.id,
    label: item.label,
    kind: 'task',
    icon: item.icon,
    offset: 0,
    caret: 'none',
    preserveOnTextEdit: true,
    popoverLabel: item.label,
    preview: teacherPromptReferencePreview(item, disabled, focusEditor),
    ...(item.remove && !disabled ? { remove: item.remove } : {}),
  }))
}
