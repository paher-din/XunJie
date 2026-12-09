import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSession } from '@xunjie/contracts/agent-sessions'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { chinaDateString, chinaTimeString, describeScheduledTaskSchedule, describeScheduledTaskTrigger,
  type ScheduledTaskDraft, type ScheduledTaskHome, type ScheduledTaskRun, type ScheduledTaskView } from '@xunjie/contracts/scheduled-tasks'
import { Icon } from '@xunjie/ui/icons'
import { toast } from '@xunjie/ui/feedback'
import type { ChannelsTasksClient } from './channels-tasks'
import { ScheduledTaskDialog, type CourseOption, type DeadlineTaskOption } from './ScheduledTaskDialog'
import './channels-tasks.css'

const REASON_LABELS = { schedule: '按时间', manual: '立即运行', inbox: '收件箱', deadline: '截止提醒' } as const
const STATE_LABELS = { waiting: '排队', running: '运行中', completed: '完成', failed: '失败', missed: '错过', skipped: '跳过' } as const
const DELIVERY_LABELS = { none: '只写入会话', sent: '已推送到手机', pending: '待补发', failed: '推送失败' } as const
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'] as const
const DAY_MS = 24 * 60 * 60 * 1000
const CHINA_SHIFT = 8 * 60 * 60 * 1000

function moment(at: string | null) {
  if (!at) return '—'
  const date = new Date(at)
  return `${chinaDateString(date)} ${chinaTimeString(date)}`
}

function chinaDay(at: string | number) {
  const time = typeof at === 'number' ? at : Date.parse(at)
  return Math.floor((time + CHINA_SHIFT) / DAY_MS)
}

function shortMoment(at: string | null) {
  if (!at) return '—'
  const date = new Date(at)
  const parts = chinaDateString(date).split('-').map(Number)
  const today = chinaDateString(new Date()).split('-').map(Number)
  const year = parts[0] === today[0] ? '' : `${parts[0]}年`
  return `${year}${parts[1]}月${parts[2]}日 ${chinaTimeString(date)}`
}

/** 列表右侧只回答一件事：下一次什么时候发生。 */
function nextLabel(task: ScheduledTaskView) {
  if (task.paused) return '已暂停'
  if (!task.nextRunAt) return '等待触发'
  const date = new Date(task.nextRunAt)
  const diff = chinaDay(task.nextRunAt) - chinaDay(Date.now())
  const time = chinaTimeString(date)
  if (diff === 0) return `今天 ${time}`
  if (diff === 1) return `明天 ${time}`
  if (diff > 1 && diff < 7) {
    const weekday = new Date(`${chinaDateString(date)}T12:00:00+08:00`).getDay()
    return `周${WEEKDAYS[weekday]} ${time}`
  }
  return shortMoment(task.nextRunAt)
}

function clock(task: ScheduledTaskView) {
  return task.schedule ? describeScheduledTaskSchedule(task.schedule)
    : task.trigger ? describeScheduledTaskTrigger(task.trigger) : '未设置'
}

function target(task: ScheduledTaskView) {
  if (task.target.mode === 'new') return '每次新会话'
  if (task.target.mode === 'session') return task.sessionTitle ? `绑定「${task.sessionTitle}」` : '绑定的会话已不在'
  return task.sessionTitle ? `接续「${task.sessionTitle}」` : '接续新会话'
}

function taskStatus(task: ScheduledTaskView, runs: readonly ScheduledTaskRun[]) {
  if (task.paused) return { key: 'paused', label: '已暂停', note: task.pausedReason ?? '暂停期间不会到点运行。' }
  if (runs.some(run => run.state === 'running')) return { key: 'running', label: '运行中', note: '' }
  if (task.nextRunAt) return { key: 'scheduled', label: '已排期', note: '' }
  return { key: 'waiting', label: '等待触发', note: '' }
}

function TaskSkeleton() {
  return <div className="task-loading" role="status" aria-label="正在读取定时任务">
    <div className="task-loading-list" aria-hidden="true">
      <span className="task-loading-title" /><span className="task-loading-line is-wide" />
      {[0, 1, 2, 3].map(item => <span className="task-loading-row" key={item}>
        <i /><b><span /><span /></b><em />
      </span>)}
    </div>
    <div className="task-loading-detail" aria-hidden="true">
      <span className="task-loading-title is-short" /><span className="task-loading-line is-mid" />
      <div className="task-loading-facts">{[0, 1, 2, 3].map(item =>
        <span key={item}><i /><b /></span>)}</div>
      <div className="task-loading-actions"><span /><span /><span /></div>
      <span className="task-loading-line is-wide" /><span className="task-loading-line is-mid" />
    </div>
  </div>
}

export function ProductTasksPage({ client, scopeKey, sessions, courses, activities, readOnly, openTaskId,
  onOpenTaskConsumed, onOpenSession, onOpenAgent }: {
  client: ChannelsTasksClient
  scopeKey: string
  sessions: readonly AgentSession[]
  courses: readonly CourseOption[]
  activities: readonly LearningActivity[]
  readOnly: boolean
  openTaskId?: string | null
  onOpenTaskConsumed?: () => void
  onOpenSession: (sessionId: string) => void
  onOpenAgent?: () => void
}) {
  const [home, setHome] = useState<ScheduledTaskHome | null>(null)
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ task?: ScheduledTaskView } | null>(null)
  const [busy, setBusy] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const [detailRuns, setDetailRuns] = useState<ScheduledTaskRun[]>([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [removingId, setRemovingId] = useState<string | null>(null)
  const mounted = useRef(true)
  const detailAnchor = useRef<HTMLElement | null>(null)
  const detailTask = useRef<string | null>(null)

  const load = useCallback(async () => {
    try {
      const next = await client.tasks()
      if (!mounted.current) return
      setHome(next); setError('')
      setSelectedId(current => current && next.tasks.some(task => task.taskId === current) ? current : next.tasks[0]?.taskId ?? null)
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : '定时任务暂时无法读取。')
    }
  }, [client])

  useEffect(() => {
    mounted.current = true
    setHome(null); setSelectedId(null); setError(''); setDetailRuns([]); setDetailError(''); setDetailLoading(false)
    detailTask.current = null; setRemovingId(null)
    void load()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load() }, 8000)
    return () => { mounted.current = false; window.clearInterval(timer) }
  }, [scopeKey, load])

  const revealDetail = () => {
    if (!window.matchMedia('(max-width: 720px)').matches) return
    requestAnimationFrame(() => detailAnchor.current?.scrollIntoView({
      block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    }))
  }

  useEffect(() => {
    if (!openTaskId) return
    setSelectedId(openTaskId); onOpenTaskConsumed?.(); revealDetail()
  }, [openTaskId, onOpenTaskConsumed])

  const tasks = useMemo(() => [...(home?.tasks ?? [])].sort((a, b) => {
    if (a.paused !== b.paused) return a.paused ? 1 : -1
    if (a.nextRunAt && b.nextRunAt) return Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt)
    if (a.nextRunAt) return -1
    if (b.nextRunAt) return 1
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  }), [home])

  const selected = tasks.find(task => task.taskId === selectedId) ?? null
  useEffect(() => {
    if (!selected) {
      detailTask.current = null; setDetailRuns([]); setDetailError(''); setDetailLoading(false)
      return
    }
    const changed = detailTask.current !== selected.taskId
    detailTask.current = selected.taskId
    if (changed) { setDetailRuns([]); setDetailError(''); setDetailLoading(true) }
    let live = true
    void client.task(selected.taskId).then(detail => {
      if (!live) return
      setDetailRuns(detail.runs); setDetailError(''); setDetailLoading(false)
    }, cause => {
      if (!live) return
      setDetailLoading(false)
      if (changed) setDetailError(cause instanceof Error ? cause.message : '运行历史暂时读不到。')
    })
    return () => { live = false }
  }, [client, selected?.taskId, home])

  useEffect(() => {
    if (!removingId) return
    const timer = window.setTimeout(() => setRemovingId(null), 4000)
    return () => window.clearTimeout(timer)
  }, [removingId])

  const deadlineTasks = useMemo<DeadlineTaskOption[]>(() => activities.flatMap(activity => activity.course?.deadlineAt
    ? [{ taskId: activity.course.taskId, title: activity.course.taskTitle, courseName: activity.course.courseName,
      deadlineAt: activity.course.deadlineAt }] : []).filter((item, index, list) =>
    list.findIndex(other => other.taskId === item.taskId) === index), [activities])

  const selectTask = (taskId: string) => {
    setSelectedId(taskId); setRemovingId(null); revealDetail()
  }

  const save = async (draft: ScheduledTaskDraft) => {
    setBusy(true); setDialogError('')
    try {
      if (dialog?.task) {
        const task = await client.updateTask(dialog.task.taskId, draft)
        setSelectedId(task.taskId)
        toast.success('已保存修改。')
      } else {
        const result = await client.createTask(draft)
        setSelectedId(result.task.taskId)
        if (result.duplicate) {
          const when = result.task.paused ? '当前已暂停' : result.task.nextRunAt
            ? `下次运行：${nextLabel(result.task)}` : '正在等待触发条件'
          toast.info(`已有完全相同的任务，已定位到原任务。${when}。`)
        } else toast.success('已创建定时任务。')
      }
      setDialog(null); await load()
    } catch (cause) {
      setDialogError(cause instanceof Error ? cause.message : '保存没有完成。')
    } finally { setBusy(false) }
  }

  const act = async (task: ScheduledTaskView, action: 'run' | 'pause' | 'resume' | 'remove') => {
    setBusy(true); setRemovingId(null)
    try {
      if (action === 'run') {
        await client.runTask(task.taskId)
        toast.success('已开始运行，结果会写入目标会话。')
      } else if (action === 'remove') {
        await client.removeTask(task.taskId)
        toast.success('已删除这条任务和它的运行历史。')
      } else {
        await client.setTaskPaused(task.taskId, action === 'pause')
        toast.success(action === 'pause' ? '已暂停。暂停期间不会到点运行。' : '已恢复，下一次运行会重新排期。')
      }
      await load()
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : '操作没有完成。') }
    finally { setBusy(false) }
  }

  const selectedStatus = selected ? taskStatus(selected, detailRuns) : null
  const boundSessionId = selected?.target.mode === 'session' ? selected.target.sessionId : null

  return <div className="content task-page">
    <header className="task-page-head">
      <div>
        <h1>定时任务</h1>
        <p>到点后，助手会在你选的会话里主动说一次话。绑定手机通道时，回复还会推到手机。</p>
      </div>
      {!readOnly && <button type="button" className="primary" onClick={() => { setDialogError(''); setDialog({}) }}>
        <Icon name="add" size={16} />新建任务</button>}
    </header>

    {error && home && <div className="task-stale" role="alert">
      <Icon name="danger-triangle" size={14} /><span>{error} 当前显示的是上次读取的结果。</span>
      <button type="button" onClick={() => void load()}>重试</button>
    </div>}

    {error && !home ? <div className="task-state-panel is-error" role="alert">
      <span className="task-state-icon is-danger"><Icon name="danger-triangle" size={22} /></span>
      <div><h2>暂时读不到定时任务</h2><p>{error}</p></div>
      <button type="button" className="outline" onClick={() => void load()}>重试</button>
    </div>
      : !home ? <TaskSkeleton />
        : !tasks.length ? <div className="task-state-panel is-empty">
          <span className="task-state-icon"><Icon name="clock-circle" size={24} /></span>
          <div>
            <h2>{readOnly ? '当前空间为只读' : '还没有定时任务'}</h2>
            <p>{readOnly ? '只读空间不能创建或修改定时任务。' : '让助手在固定的时间，或新任务、教师反馈、截止日期到来时，主动在对话里说一次话。'}</p>
          </div>
          {!readOnly && onOpenAgent && <div className="task-empty-actions">
            <button type="button" className="task-text-action" onClick={onOpenAgent}>
              去 Agent 对话里创建 <Icon name="arrow-right" size={14} /></button>
          </div>}
          {!readOnly && <p className="task-empty-example">可以直接对助手说：<span>“每天 21:00 提醒我复盘今天的学习”</span></p>}
        </div>
          : <div className="task-layout">
            <section className="task-list-panel" aria-label="任务列表">
              <div className="task-list-head"><h2>任务</h2><span className="task-count">{tasks.length}</span></div>
              <div className="task-list-scroll">
                {tasks.map(task => {
                  const paused = task.paused
                  return <button key={task.taskId} type="button"
                    className={'task-row' + (task.taskId === selectedId ? ' on' : '') + (paused ? ' is-paused' : '')}
                    aria-current={task.taskId === selectedId ? 'true' : undefined} onClick={() => selectTask(task.taskId)}>
                    <span className="task-row-main">
                      <span className="task-row-name">{task.name}</span>
                      <span className="task-row-meta">{clock(task)} · {target(task)}</span>
                    </span>
                    <span className={'task-row-when' + (paused ? ' is-paused' : !task.nextRunAt ? ' is-waiting' : '')}>
                      {paused && <i aria-hidden="true" />}<span>{nextLabel(task)}</span>
                    </span>
                  </button>
                })}
              </div>
            </section>

            <aside className="task-detail" ref={detailAnchor} aria-label="任务详情">
              {selected && selectedStatus ? <>
                <header className="task-detail-head">
                  <h2>{selected.name}</h2>
                  <span className={'task-status is-' + selectedStatus.key}><i aria-hidden="true" />{selectedStatus.label}</span>
                </header>
                {selected.paused && <p className="task-alert" role="status">
                  <Icon name="clock-circle" size={15} /><span>{selectedStatus.note}</span></p>}
                <dl className="task-facts">
                  <div><dt>{selected.trigger ? '触发' : '运行'}</dt><dd>{clock(selected)}</dd></div>
                  <div><dt>下次</dt><dd>{selected.paused ? '暂停中' : selected.nextRunAt ? moment(selected.nextRunAt) : '等待事件触发'}</dd></div>
                  <div><dt>会话</dt><dd>{boundSessionId
                    ? <button type="button" className="task-link" onClick={() => onOpenSession(boundSessionId)}>{target(selected)}</button>
                    : target(selected)}</dd></div>
                  <div><dt>创建</dt><dd>{moment(selected.createdAt)}</dd></div>
                </dl>
                {!readOnly && <div className="task-detail-actions">
                  <button type="button" className="outline task-run-action" disabled={busy} aria-busy={busy || undefined}
                    onClick={() => void act(selected, 'run')}><Icon name="play" size={14} />立即运行</button>
                  <button type="button" className="task-text-action" disabled={busy}
                    onClick={() => void act(selected, selected.paused ? 'resume' : 'pause')}>
                    <Icon name={selected.paused ? 'refresh' : 'stop'} size={14} />{selected.paused ? '继续' : '暂停'}</button>
                  <button type="button" className="task-text-action" disabled={busy}
                    onClick={() => { setDialogError(''); setDialog({ task: selected }) }}>
                    <Icon name="pen-new-square" size={14} />编辑</button>
                  <button type="button" className={'task-text-action is-danger task-delete-action' + (removingId === selected.taskId ? ' is-confirming' : '')}
                    disabled={busy} onClick={() => {
                      if (removingId === selected.taskId) { setRemovingId(null); void act(selected, 'remove') }
                      else setRemovingId(selected.taskId)
                    }}><Icon name="trash-bin-trash" size={14} />{removingId === selected.taskId ? '再点一次删除' : '删除'}</button>
                </div>}
                <section className="task-runs" aria-label="运行历史">
                  <header><h3>运行历史</h3>{detailRuns.length > 0 && <span>{detailRuns.length} 次</span>}</header>
                  {detailLoading ? <div className="task-run-empty" role="status">
                    <Icon name="clock-circle" size={18} /><p>正在读取运行历史…</p>
                  </div> : detailError ? <div className="task-run-empty">
                    <Icon name="clock-circle" size={18} /><p>{detailError}</p>
                  </div> : detailRuns.length ? <ol className="task-run-list">
                    {detailRuns.map(run => <li key={run.runId} className={'task-run is-' + run.state}>
                      <time dateTime={run.scheduledFor} title={moment(run.scheduledFor)}>
                        <span>{shortMoment(run.scheduledFor).split(' ')[0]}</span>
                        <span>{chinaTimeString(new Date(run.scheduledFor))}</span>
                      </time>
                      <span className="task-run-dot" aria-hidden="true" />
                      <div className="task-run-copy">
                        <div className="task-run-line">
                          <strong>{STATE_LABELS[run.state]}</strong>
                          <span>{REASON_LABELS[run.reason]}</span>
                        </div>
                        <div className="task-run-meta">
                          <span className={'task-delivery is-' + run.delivery}>{DELIVERY_LABELS[run.delivery]}</span>
                          {run.note && <span className="task-run-note">{run.note}</span>}
                        </div>
                      </div>
                    </li>)}
                  </ol> : <div className="task-run-empty">
                    <Icon name="clock-circle" size={18} />
                    <p>还没有运行记录。到点或点「立即运行」后会出现在这里。</p>
                  </div>}
                </section>
              </> : <div className="task-detail-empty">
                <p>选一条任务查看时间、会话和运行历史。</p>
              </div>}
            </aside>
          </div>}

    <ScheduledTaskDialog open={dialog !== null} task={dialog?.task} sessions={sessions} courses={courses}
      deadlineTasks={deadlineTasks} busy={busy} error={dialogError}
      onClose={() => { setDialog(null); setDialogError('') }} onClearError={() => setDialogError('')} onSave={save} />
  </div>
}
