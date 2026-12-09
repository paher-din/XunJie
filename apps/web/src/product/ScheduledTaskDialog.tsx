import { useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import { scheduledTaskDraftSchema, scheduledTaskEventLabels,
  type ScheduledTaskDraft, type ScheduledTaskEvent, type ScheduledTaskSchedule, type ScheduledTaskTrigger,
  type ScheduledTaskView } from '@xunjie/contracts/scheduled-tasks'
import { SelectField } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'

export interface CourseOption { courseId: string; name: string }
export interface DeadlineTaskOption { taskId: string; title: string; courseName: string; deadlineAt: string }

const EVENT_ORDER: readonly ScheduledTaskEvent[] = ['new-task', 'task-update', 'teacher-feedback', 'teacher-message']
const REPEATS = [['once', '只运行一次'], ['daily', '每天'], ['weekly', '每周'], ['workdays', '工作日'],
  ['every-hours', '每隔几小时'], ['dates', '指定日期']] as const
const WEEK = [['1', '一'], ['2', '二'], ['3', '三'], ['4', '四'], ['5', '五'], ['6', '六'], ['7', '日']] as const
const WEEK_LABELS = ['日', '一', '二', '三', '四', '五', '六'] as const

function tomorrow() {
  const date = new Date(Date.now() + 8 * 60 * 60 * 1000 + 24 * 60 * 60 * 1000)
  return date.toISOString().slice(0, 10)
}
function dateIn(offset: number) {
  return new Date(Date.now() + 8 * 60 * 60 * 1000 + offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
}
function dateLabel(date: string) {
  const [year, month, day] = date.split('-').map(Number)
  if (!year || !month || !day) return date
  const weekday = new Date(`${date}T12:00:00+08:00`).getDay()
  const today = new Date(Date.now() + 8 * 60 * 60 * 1000)
  const prefix = year === today.getUTCFullYear() ? '' : `${year}年`
  return `${prefix}${month}月${day}日 周${WEEK_LABELS[weekday]}`
}
function advanceLabel(minutes: number) {
  if (minutes < 60) return `${minutes} 分钟`
  if (minutes < 1440) return `${Math.round(minutes / 60 * 10) / 10} 小时`
  return `${Math.round(minutes / 1440 * 10) / 10} 天`
}

interface FormState {
  name: string
  way: 'schedule' | 'trigger'
  repeat: 'once' | 'daily' | 'weekly' | 'workdays' | 'every-hours' | 'dates'
  time: string
  date: string
  weekdays: number[]
  hours: number
  dates: string[]
  events: ScheduledTaskEvent[]
  courseId: string
  deadline: boolean
  advanceMinutes: number
  deadlineScope: 'all' | 'course' | 'tasks'
  deadlineTaskIds: string[]
  targetMode: 'continue' | 'new' | 'session'
  sessionId: string
}

function initial(task?: ScheduledTaskView): FormState {
  const base: FormState = { name: '', way: 'schedule', repeat: 'daily', time: '09:00', date: tomorrow(),
    weekdays: [1], hours: 2, dates: [tomorrow()], events: ['new-task'], courseId: '', deadline: false,
    advanceMinutes: 720, deadlineScope: 'all', deadlineTaskIds: [], targetMode: 'continue', sessionId: '' }
  if (!task) return base
  const schedule = task.schedule
  const trigger = task.trigger
  return { ...base, name: task.name, way: schedule ? 'schedule' : 'trigger',
    ...(schedule ? { repeat: schedule.kind, ...(schedule.kind === 'once' ? { date: schedule.date } : {}),
      ...(schedule.kind === 'weekly' ? { weekdays: schedule.weekdays } : {}),
      ...(schedule.kind === 'every-hours' ? { hours: schedule.hours } : {}),
      ...(schedule.kind === 'dates' ? { dates: schedule.dates } : {}),
      ...('time' in schedule ? { time: schedule.time } : {}) } : {}),
    ...(trigger ? { events: trigger.events, courseId: trigger.courseId ?? '',
      deadline: !!trigger.deadline, ...(trigger.deadline ? { advanceMinutes: trigger.deadline.advanceMinutes,
        deadlineScope: trigger.deadline.scope.kind,
        ...(trigger.deadline.scope.kind === 'tasks' ? { deadlineTaskIds: trigger.deadline.scope.taskIds } : {}) } : {}) } : {}),
    targetMode: task.target.mode, sessionId: task.target.mode === 'session' ? task.target.sessionId : '' }
}

function build(state: FormState): ScheduledTaskDraft | string {
  if (!state.name.trim()) return '先写下这条任务要做什么。'
  if (state.way === 'schedule') {
    let schedule: ScheduledTaskSchedule | null = null
    if (state.repeat === 'once') schedule = { kind: 'once', date: state.date, time: state.time }
    else if (state.repeat === 'daily') schedule = { kind: 'daily', time: state.time }
    else if (state.repeat === 'workdays') schedule = { kind: 'workdays', time: state.time }
    else if (state.repeat === 'weekly') schedule = state.weekdays.length ? { kind: 'weekly', time: state.time, weekdays: state.weekdays } : null
    else if (state.repeat === 'every-hours') schedule = { kind: 'every-hours', hours: state.hours }
    else {
      const dates = [...new Set(state.dates)].filter(Boolean).sort()
      if (!dates.length) return '至少加一个日期。'
      schedule = { kind: 'dates', time: state.time, dates }
    }
    if (!schedule) return state.repeat === 'weekly' ? '至少选一个星期。' : '时间还没填完整。'
    if (state.targetMode === 'session' && !state.sessionId) return '选一条要绑定已有的会话。'
    return {
      name: state.name.trim(), schedule, trigger: null,
      target: state.targetMode === 'session' ? { mode: 'session', sessionId: state.sessionId } : { mode: state.targetMode },
    }
  }
  if (!state.events.length && !state.deadline) return '至少选一种触发，或打开截止提醒。'
  const trigger: ScheduledTaskTrigger = {
    events: state.events, courseId: state.courseId || null,
    deadline: state.deadline ? { advanceMinutes: state.advanceMinutes,
      scope: state.deadlineScope === 'course' ? { kind: 'course', courseId: state.courseId || '' }
        : state.deadlineScope === 'tasks' ? { kind: 'tasks', taskIds: state.deadlineTaskIds } : { kind: 'all' } } : null,
  }
  if (state.deadline && state.deadlineScope === 'tasks' && !state.deadlineTaskIds.length) return '选几个要提醒截止的任务。'
  if (state.deadline && state.deadlineScope === 'course' && !state.courseId) return '截止提醒限定课程时，先选一门课。'
  if (state.targetMode === 'session' && !state.sessionId) return '选一条要绑定已有的会话。'
  return {
    name: state.name.trim(), schedule: null, trigger,
    target: state.targetMode === 'session' ? { mode: 'session', sessionId: state.sessionId } : { mode: state.targetMode },
  }
}

function preview(state: FormState, sessions: readonly AgentSession[]) {
  let when = '设置运行时间'
  if (state.way === 'schedule') {
    if (state.repeat === 'once') when = `${dateLabel(state.date)} ${state.time}`
    else if (state.repeat === 'daily') when = `每天 ${state.time}`
    else if (state.repeat === 'workdays') when = `工作日 ${state.time}`
    else if (state.repeat === 'weekly') when = state.weekdays.length
      ? `每周${state.weekdays.map(day => WEEK.find(item => Number(item[0]) === day)?.[1] ?? '').join('、')} ${state.time}`
      : '每周（还没选星期）'
    else if (state.repeat === 'every-hours') when = `每 ${state.hours} 小时`
    else when = state.dates.length ? `${state.dates.length} 个日期 · ${state.time}` : '还没加日期'
  } else {
    const parts = []
    if (state.events.length) parts.push(state.events.map(event => scheduledTaskEventLabels[event]).join('、'))
    if (state.deadline) parts.push(`截止前 ${advanceLabel(state.advanceMinutes)}`)
    when = parts.join(' · ') || '还没选触发条件'
  }
  const where = state.targetMode === 'continue' ? '接续新会话'
    : state.targetMode === 'new' ? '每次新会话'
      : sessions.find(item => item.sessionId === state.sessionId)?.title || '绑定会话'
  return `${when} · ${where}`
}

export function ScheduledTaskDialog({ open, task, sessions, courses, deadlineTasks, busy, error, onClose, onClearError, onSave }: {
  open: boolean
  task?: ScheduledTaskView
  sessions: readonly AgentSession[]
  courses: readonly CourseOption[]
  deadlineTasks: readonly DeadlineTaskOption[]
  busy: boolean
  error: string
  onClose: () => void
  onClearError?: () => void
  onSave: (draft: ScheduledTaskDraft) => Promise<void>
}) {
  const [state, setState] = useState<FormState>(initial(task))
  const [localError, setLocalError] = useState('')
  const [dateDraft, setDateDraft] = useState(dateIn(1))
  const nameRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (open) { setState(initial(task)); setLocalError(''); setDateDraft(dateIn(1)) }
  }, [open, task])
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setLocalError(''); onClearError?.()
    setState(previous => ({ ...previous, [key]: value }))
  }
  const openSessions = useMemo(() => sessions.filter(item => !item.deleted)
    .sort((a, b) => Number(a.archived) - Number(b.archived) || Date.parse(b.createdAt) - Date.parse(a.createdAt)), [sessions])
  const currentCourse = state.courseId ? courses.find(item => item.courseId === state.courseId) : undefined
  const submit = async () => {
    const draft = build(state)
    if (typeof draft === 'string') {
      setLocalError(draft)
      if (draft.includes('要做什么')) requestAnimationFrame(() => nameRef.current?.focus())
      return
    }
    try { scheduledTaskDraftSchema.parse(draft) } catch { setLocalError('时间或范围还不完整，请再检查一次。'); return }
    setLocalError('')
    await onSave(draft)
  }
  const addDate = () => {
    onClearError?.()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateDraft)) { setLocalError('选一个有效日期。'); return }
    if (state.dates.includes(dateDraft)) { setLocalError('这个日期已经加过了。'); return }
    if (state.dates.length >= 31) { setLocalError('最多添加 31 个日期。'); return }
    setLocalError('')
    set('dates', [...state.dates, dateDraft].sort())
  }
  const scheduleOptions = REPEATS.map(([value, label]) => ({ value, label,
    description: value === 'once' ? '只在指定日期运行一次' : value === 'daily' ? '每天在同一时间运行'
      : value === 'weekly' ? '每周选中的几天运行' : value === 'workdays' ? '周一到周五运行'
        : value === 'every-hours' ? '从创建后按间隔重复' : '只在列出的日期运行' }))
  const hourOptions = Array.from({ length: 23 }, (_, index) => {
    const hours = index + 1
    return { value: String(hours), label: `每 ${hours} 小时` }
  })
  const advanceOptions = [60, 180, 360, 720, 1440, 2880, 10080].map(minutes => ({
    value: String(minutes), label: `提前 ${advanceLabel(minutes)}`,
  }))
  const scopeOptions = [
    { value: 'all', label: '全部有截止日期的任务' },
    { value: 'course', label: currentCourse ? `只提醒「${currentCourse.name}」` : '只提醒当前课程',
      description: currentCourse ? undefined : '先在上方选择限定课程', disabled: !currentCourse },
    { value: 'tasks', label: '点名任务', description: '只提醒勾选的任务' },
  ]
  const sessionOptions = openSessions.map(item => ({
    value: item.sessionId, label: item.title || '新对话', description: item.archived ? '已归档' : undefined,
  }))
  const scheduleVisible = state.way === 'schedule'
  const trigger = state.way === 'trigger'
  const taskCount = deadlineTasks.length
  const nameError = localError.includes('要做什么') ? localError : ''
  const taken = nameError ? error : localError || error

  return <Dialog.Root open={open} onOpenChange={value => { if (!value && !busy) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="overlay pc-overlay" />
      <Dialog.Content className="st-dialog task-dialog" aria-describedby={undefined}
        onOpenAutoFocus={event => {
          if (window.matchMedia('(max-width: 720px)').matches) return
          event.preventDefault(); requestAnimationFrame(() => nameRef.current?.focus())
        }}>
        <div className="st-dialog-head">
          <Dialog.Title className="st-dialog-title">{task ? '编辑定时任务' : '新建定时任务'}</Dialog.Title>
          <Dialog.Close className="pc-x" aria-label="关闭" disabled={busy}><Icon name="close" size={18} /></Dialog.Close>
        </div>
        <div className="st-dialog-body task-dialog-body">
          <section className="task-form-section">
            <div className="task-form-heading">
              <h3 id="task-name-heading">要做什么</h3>
              <p>到点后，这句话会作为你的消息发给助手。</p>
            </div>
            <textarea className="task-name-input" aria-labelledby="task-name-heading" rows={3} value={state.name}
              ref={nameRef} aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? 'task-name-error' : undefined}
              maxLength={2000} placeholder="例如：复盘今天的学习，列出明天最重要的三件事。"
              onChange={event => set('name', event.target.value)}
              onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') void submit() }} />
            {nameError ? <p className="task-field-error" id="task-name-error" role="alert">{nameError}</p>
              : <div className="task-field-note"><span>任务名也会用这句话。</span><span>{state.name.length} / 2000</span></div>}
          </section>

          <section className="task-form-section">
            <div className="task-form-heading">
              <h3>什么时候运行</h3>
              <p>按时间重复，或由收件箱事件和截止日期触发。</p>
            </div>
            <div className="task-way" role="group" aria-label="触发方式">
              <button type="button" className={scheduleVisible ? 'on' : ''} aria-pressed={scheduleVisible}
                onClick={() => set('way', 'schedule')}><Icon name="clock-circle" size={15} />按时间</button>
              <button type="button" className={trigger ? 'on' : ''} aria-pressed={trigger}
                onClick={() => set('way', 'trigger')}><Icon name="inbox" size={15} />用触发</button>
            </div>

            {scheduleVisible ? <>
              <div className="task-field-grid">
                <div className="task-field"><span>重复</span>
                  <SelectField label="重复" value={state.repeat} options={scheduleOptions}
                    onChange={value => set('repeat', value as FormState['repeat'])} />
                </div>
                {state.repeat !== 'every-hours' ? <label className="task-field"><span>中国时间</span>
                  <input type="time" value={state.time} onChange={event => set('time', event.target.value)} />
                </label> : <div className="task-field"><span>间隔</span>
                  <SelectField label="间隔" value={String(state.hours)} options={hourOptions}
                    onChange={value => set('hours', Number(value))} />
                </div>}
              </div>
              {state.repeat === 'once' && <label className="task-field"><span>日期</span>
                <input type="date" value={state.date} min={dateIn(0)} onChange={event => set('date', event.target.value)} />
              </label>}
              {state.repeat === 'weekly' && <fieldset className="task-field">
                <legend>星期</legend>
                <div className="task-weekdays">{WEEK.map(([value, label]) => {
                  const day = Number(value)
                  const on = state.weekdays.includes(day)
                  return <button key={value} type="button" aria-pressed={on} className={on ? 'on' : ''}
                    onClick={() => set('weekdays', on ? state.weekdays.filter(item => item !== day) : [...state.weekdays, day].sort())}>{label}</button>
                })}</div>
              </fieldset>}
              {state.repeat === 'dates' && <div className="task-field">
                <span>日期</span>
                {state.dates.length > 0 && <div className="task-date-chips">{state.dates.map(date =>
                  <span className="task-date-chip" key={date}><time dateTime={date}>{dateLabel(date)}</time>
                    <button type="button" aria-label={`移除 ${dateLabel(date)}`} onClick={() => set('dates', state.dates.filter(item => item !== date))}>
                      <Icon name="close" size={12} /></button>
                  </span>)}</div>}
                <div className="task-date-add">
                  <input type="date" aria-label="添加日期" value={dateDraft} min={dateIn(0)}
                    onChange={event => setDateDraft(event.target.value)} />
                  <button type="button" className="outline" onClick={addDate}><Icon name="add" size={14} />添加日期</button>
                </div>
                <small>时间使用上面的中国时间；最多 31 个日期。</small>
              </div>}
            </> : <>
              <fieldset className="task-field">
                <legend>收件箱事件</legend>
                <div className="task-events">{EVENT_ORDER.map(event => {
                  const on = state.events.includes(event)
                  return <label key={event} className={'task-event' + (on ? ' on' : '')}>
                    <input type="checkbox" checked={on} onChange={() => set('events', on
                      ? state.events.filter(item => item !== event) : [...state.events, event])} />
                    <span>{scheduledTaskEventLabels[event]}</span>
                  </label>
                })}</div>
              </fieldset>
              <div className="task-field"><span>限定课程</span>
                <SelectField label="限定课程" value={state.courseId} options={[
                  { value: '', label: '全部课程', description: '所有课程的动态都会触发' },
                  ...courses.map(course => ({ value: course.courseId, label: course.name })),
                ]} onChange={value => {
                  set('courseId', value)
                  if (!value && state.deadlineScope === 'course') set('deadlineScope', 'all')
                }} />
              </div>
              <div className="task-field">
                <label className={'task-toggle' + (state.deadline ? ' on' : '')}>
                  <input type="checkbox" checked={state.deadline} onChange={() => {
                    set('deadline', !state.deadline)
                    if (state.deadline && state.deadlineScope === 'course' && !state.courseId) set('deadlineScope', 'all')
                  }} />
                  <span><strong>截止日期提醒</strong><small>在任务截止前提醒我，而不是等到截止之后。</small></span>
                </label>
                {state.deadline && <div className="task-deadline-fields">
                  <div className="task-field-grid">
                    <div className="task-field"><span>提前</span>
                      <SelectField label="提前" value={String(state.advanceMinutes)} options={advanceOptions}
                        onChange={value => set('advanceMinutes', Number(value))} />
                    </div>
                    <div className="task-field"><span>范围</span>
                      <SelectField label="范围" value={state.deadlineScope} options={scopeOptions}
                        onChange={value => set('deadlineScope', value as FormState['deadlineScope'])} />
                    </div>
                  </div>
                  {state.deadlineScope === 'tasks' && <div className="task-tasklist">
                    {taskCount ? deadlineTasks.map(item => {
                      const checked = state.deadlineTaskIds.includes(item.taskId)
                      return <label key={item.taskId} className={'task-check-row' + (checked ? ' on' : '')}>
                        <input type="checkbox" checked={checked} onChange={() => set('deadlineTaskIds', checked
                          ? state.deadlineTaskIds.filter(id => id !== item.taskId) : [...state.deadlineTaskIds, item.taskId])} />
                        <span><strong>{item.title}</strong><small>{item.courseName} · {dateLabel(item.deadlineAt.slice(0, 10))}</small></span>
                      </label>
                    }) : <p className="task-hint">目前没有带截止日期的学习任务。</p>}
                  </div>}
                </div>}
              </div>
            </>}
          </section>

          <section className="task-form-section">
            <div className="task-form-heading">
              <h3>发到哪里</h3>
              <p>每次运行都发到这条会话；之后可以回来改。</p>
            </div>
            <div className="task-targets" role="radiogroup" aria-label="运行方式">
              {([['continue', '接续新会话', '第一次新建一条主页对话，之后都在这条里继续。'],
                ['new', '每次新会话', '每次单独新建，标题带任务名和日期。'],
                ['session', '绑定已有会话', '始终发到选中的那条，包括手机通道对话。']] as const).map(([mode, label, note]) =>
                <label key={mode} className={'task-target' + (state.targetMode === mode ? ' on' : '')}>
                  <input type="radio" name="task-target" checked={state.targetMode === mode}
                    onChange={() => set('targetMode', mode)} />
                  <span><strong>{label}</strong><small>{note}</small></span>
                </label>)}
            </div>
            {state.targetMode === 'session' && <div className="task-field">
              <span>会话</span>
              <SelectField label="会话" value={state.sessionId} options={sessionOptions} placeholder="选一条会话"
                onChange={value => set('sessionId', value)} />
              {!openSessions.length && <small>还没有主页会话。先去 Agent 对话里说一句话，再回来绑定。</small>}
            </div>}
          </section>
        </div>
        <div className="st-dialog-foot task-dialog-foot">
          <div className="task-dialog-foot-note">
            {taken ? <p className="task-dialog-error" role="alert"><Icon name="danger-triangle" size={14} />{taken}</p>
              : <><Icon name="clock-circle" size={14} /><span>{preview(state, openSessions)}</span></>}
          </div>
          <div className="task-dialog-foot-actions">
            <button type="button" className="outline" onClick={onClose} disabled={busy}>取消</button>
            <button type="button" className="primary" onClick={() => void submit()} disabled={busy} aria-busy={busy || undefined}>
              {busy ? '正在保存…' : task ? '保存修改' : '创建任务'}</button>
          </div>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
