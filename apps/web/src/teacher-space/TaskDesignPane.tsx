import { UnsavedDesignDialog } from './UnsavedDesignDialog'
import { AgentSessionRequestError } from '../product/agent-sessions'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Button, FilterRail, SearchField, SectionTabs, SelectField, anchorDialogToTrigger } from '@xunjie/ui/foundation'
import { Toggle } from '@xunjie/ui/settings'
import { answerLevel } from '@xunjie/contracts/course-help'
import type { TeacherDesignPrefill } from '@xunjie/contracts/teacher-agent'
import { answerLevelChoices, answerLevelText, isAnswerLevel } from '../lib/answer-levels'
import type { SessionSubject } from '../product/agent-sessions'
import type { TeacherAgentSeed, TeacherDesignLink, TeacherReviewJump, TeacherReviewSend, TeacherReviewSender } from '../product/ProductAgent'
import { Icon, IconText } from '@xunjie/ui/icons'
import { EmptyState } from '@xunjie/ui/empty'
import { latestReleaseOf, type TeacherCourse, type TeacherRelease, type TeacherTask } from './data'
import { readSurface, runSurfaceMorph, type SurfaceHandoff } from './morph'
import { TaskDesignClient, designError, emptyDraftFields, normalizeDraft, teacherDesignEditorSignature, teacherDesignFieldsSignature,
  type TaskDraft, type TeacherDraftFields, type ReleaseSettings, type ReleasePreview, type Publication, type RosterStudent,
  type ReleaseDesignResult, type ReleaseVersion, type DraftPublicationState } from './task-design'
import { forgetPublishedDraft, peekDesign, peekTaskList, readDesign, readTaskList, storeDesign,
  storeDraftInList, storeTaskList, type OpenedDesign } from './task-design-cache'
import { registerDesignExitGuard, registerDesignExitHost, requestDesignExit } from './design-exit'
import { DraftMaterials } from './DraftMaterials'
import { glyphOf } from './material-display'
import { ChecklistEditor, ChecklistRow } from './ChecklistEditor'
import { applyDesignReview, buildDesignReview, readPendingReviewSave, reviewFieldOrder, reviewValueText,
  type PendingReviewSave, type ReviewField, type ReviewState } from './design-review'
import { WorkspacePopover } from '@xunjie/ui/workspace'
import { ActivityOrder, DraftActivities } from './DraftActivities'
import { useDelayedFlag } from '../lib/useDelayedFlag'

type DesignFilter = 'all' | 'published' | 'draft'
type DesignCheck = { id: 'title' | 'summary' | 'requirements'; label: string; short: string; done: boolean }
type TaskEntry = {
  id: string; kind: 'published' | 'draft'
  title: string; summary: string; updatedAt: string
  release?: TeacherRelease; recentPublishedAt?: string
}
const questionRuleHelp = '关闭后，学生在本任务中无法向 Agent 提问。'
const workspaceRuleHelp = '关闭后，Agent 仍可查看代码与资料，但不能替学生编写或修改代码、运行编译、做开发板模拟、提交任务或执行组件操作。'
const answerRuleHelp = '越靠前越克制：反问只追问，概念只解释，步骤给思路，局部示例可给片段，完整答案可直接给成品。'
const pad2 = (value: number) => String(value).padStart(2, '0')
const dateTimeText = (value: string) => new Date(value).toLocaleString('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})
const publishedText = (value: string) => {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`
  return date.getFullYear() === new Date().getFullYear() ? monthDay
    : `${date.getFullYear()}年${monthDay}`
}
/** 发布记录里的日期戳：日号单列，月与时刻压在下面；跨年时补一行年份。 */
const releaseStamp = (value: string) => {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  return {
    day: pad2(date.getDate()),
    month: `${date.getMonth() + 1}月`,
    time: `${pad2(date.getHours())}:${pad2(date.getMinutes())}`,
    year: date.getFullYear() === new Date().getFullYear() ? null : String(date.getFullYear()),
  }
}
const activityText = (value: string) => {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const now = new Date()
  const day = (input: Date) => new Date(input.getFullYear(), input.getMonth(), input.getDate()).getTime()
  const days = Math.round((day(now) - day(date)) / 86400000)
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  if (days === 0) return `今天 ${clock}`
  if (days === 1) return `昨天 ${clock}`
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}
const signature = teacherDesignFieldsSignature
const localDate = (value?: string) => {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const newDesign: OpenedDesign = { draft: null, release: null, versions: [] }

export function TaskDesignPane({ course, subject, readOnly, openId, agentPreview, agentPrefill, reviewJump, reviewSessionId, onReviewSend, refreshRevision, onOpen, onPublished, onDiscuss, onSaved, assistantSlot, assistantHistorySlot, onExpandAssistant, onOpenComponentLibrary }: {
  course: TeacherCourse; subject: SessionSubject; readOnly?: boolean; openId: string | null
  agentPreview?: TeacherDesignLink | undefined
  agentPrefill?: TeacherDesignPrefill
  reviewJump?: TeacherReviewJump
  reviewSessionId?: string
  onReviewSend?: TeacherReviewSender
  refreshRevision?: number
  onSaved?: (draft: TaskDraft) => void
  assistantSlot?(node: HTMLDivElement | null): void
  assistantHistorySlot?(node: HTMLDivElement | null): void
  onExpandAssistant?(): void
  onOpen: (id: string | null) => void; onPublished: (task: TeacherTask) => void; onDiscuss: (seed: TeacherAgentSeed) => void
  onOpenComponentLibrary?: (context: { taskId?: string; draftId?: string; label?: string }) => void
}) {
  const client = useMemo(() => new TaskDesignClient(subject, course.courseId), [subject, course.courseId])
  // 有缓存就先画缓存；没有缓存才让骨架承接这段等待。
  const [drafts, setDrafts] = useState<TaskDraft[] | null>(() => peekTaskList(subject, course.courseId) ?? null)
  const [opened, setOpened] = useState<{ id: string; design: OpenedDesign } | null>(null)
  const [filter, setFilter] = useState<DesignFilter>('all')
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const active = useRef(false)
  const listGeneration = useRef(0)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const generation = ++listGeneration.current
    let live = true
    setError('')
    void readTaskList(subject, course.courseId, client).then(items => {
      if (live && generation === listGeneration.current) setDrafts(items)
    }).catch(reason => {
      // 已画出的列表不被一次失败的校准清掉；只有完全没有内容时才用错误状态接管。
      if (live && generation === listGeneration.current && peekTaskList(subject, course.courseId) === undefined) setError(designError(reason))
    })
    return () => { live = false }
  }, [client, subject, course.courseId, attempt, refreshRevision])
  const publishedOpen = !!openId && course.tasks.some(task => task.taskId === openId)
  const unsavedNew = !!agentPrefill && !agentPrefill.target && agentPrefill.prefillId === openId
  useEffect(() => {
    if (!openId) { setOpened(null); setBusy(false); return }
    if (unsavedNew) { setError(''); setBusy(false); return }
    let live = true
    const cached = peekDesign(subject, course.courseId, openId)
    setError(''); setBusy(!cached && !opened)
    void readDesign(subject, course.courseId, openId, publishedOpen, client).then(value => {
      if (live) { setOpened({ id: openId, design: value.value }); setBusy(false) }
    }).catch(reason => {
      if (live) { setBusy(false); if (!cached) setError(designError(reason)) }
    })
    return () => { live = false }
  }, [client, subject, course.courseId, openId, publishedOpen, unsavedNew, attempt, refreshRevision])
  const warmDesign = (id: string) => {
    void readDesign(subject, course.courseId, id, course.tasks.some(task => task.taskId === id), client).catch(() => {})
  }
  // 详情态主卡没有滚动量（滚动交给正文），进出详情时把列表的阅读位置接住：
  // 进详情先记下主卡滚到哪儿，回列表再放回去，长列表不用从头重找。
  const listScroll = useRef(0)
  const designHandoff = useRef<SurfaceHandoff | null>(null)
  const backHandoff = useRef<{ id: string; surface: SurfaceHandoff } | null>(null)
  const morphCleanup = useRef<(() => void) | null>(null)
  const backToList = () => {
    const el = document.querySelector<HTMLElement>('.t-designer')
    if (openId && el) {
      const surface = readSurface(el, el.querySelector('.t-designer-title h2'))
      if (surface) backHandoff.current = { id: openId, surface }
    }
    openDesign(null)
  }
  const openDesign = (id: string | null) => {
    const main = () => document.querySelector<HTMLElement>('.main')
    if (id) listScroll.current = main()?.scrollTop ?? 0
    else designHandoff.current = null
    onOpen(id)
    // 两帧：等列表重新排完版再落位，否则会被当次布局夹回 0。
    if (!id) requestAnimationFrame(() => requestAnimationFrame(() => {
      const target = main()
      if (target) target.scrollTop = listScroll.current
    }))
  }
  const start = async (origin?: DOMRect) => {
    if (active.current || readOnly) return
    if (origin) designHandoff.current = { frame: origin, title: origin, titleFont: 15, titleText: '' }
    listGeneration.current += 1
    active.current = true; setBusy(true); setError(''); setNotice('')
    try {
      const draft = normalizeDraft(await client.mutate<TaskDraft>({ action: 'create', fields: emptyDraftFields() }))
      storeDraftInList(subject, course.courseId, draft)
      storeDesign(subject, course.courseId, draft.draftId, { release: null, draft, versions: [] })
      setDrafts(items => [draft, ...(items ?? []).filter(item => item.draftId !== draft.draftId)])
      openDesign(draft.draftId)
    } catch (reason) { designHandoff.current = null; setError(designError(reason)) }
    finally { active.current = false; setBusy(false) }
  }
  const design = unsavedNew ? newDesign : openId
    ? (opened?.id === openId ? opened.design : peekDesign(subject, course.courseId, openId)?.value) : undefined
  // 列表卡 → 编辑器：整块编辑器从卡片长出来（这条一直保留原样，收起才用交接层）。
  useLayoutEffect(() => {
    if (!openId || !design) return
    const handoff = designHandoff.current
    if (!handoff) return
    designHandoff.current = null
    const el = document.querySelector<HTMLElement>('.t-designer')
    if (!el) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return
    const to = el.getBoundingClientRect()
    if (!to.width || !to.height) return
    const { frame } = handoff
    const dx = frame.left - to.left
    const dy = frame.top - to.top
    const scaleX = Math.min(1, frame.width / to.width)
    const scaleY = Math.min(1, frame.height / to.height)
    el.style.transition = 'none'
    el.style.transformOrigin = 'top left'
    el.style.transform = `translate(${dx}px, ${dy}px) scale(${scaleX}, ${scaleY})`
    el.style.opacity = '0.55'
    el.classList.add('is-handoff')
    const raf = window.requestAnimationFrame(() => {
      el.style.transition = 'transform 350ms var(--ease-s), opacity 150ms var(--ease-s)'
      el.style.transform = ''
      el.style.opacity = ''
    })
    const timer = window.setTimeout(() => {
      el.style.transition = ''
      el.style.transformOrigin = ''
      el.style.transform = ''
      el.style.opacity = ''
      el.classList.remove('is-handoff')
    }, 420)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
      el.style.transition = ''
      el.style.transformOrigin = ''
      el.style.transform = ''
      el.style.opacity = ''
      el.classList.remove('is-handoff')
    }
  }, [openId, design])
  // 编辑器 → 卡片：同一对轨道反向走，卡片本体不参与缩放。
  // 滚动位置在这一帧先落定，否则会先看到卡片在原位闪一下再被交接层盖住。
  useLayoutEffect(() => {
    if (openId) return
    const handoff = backHandoff.current
    if (!handoff) return
    backHandoff.current = null
    const main = document.querySelector<HTMLElement>('.main')
    if (main) main.scrollTop = listScroll.current
    const row = document.querySelector<HTMLElement>(`.t-project-row[data-task-id="${CSS.escape(handoff.id)}"]`)
    if (!row) return
    const surface = readSurface(row, row.querySelector('.t-project-title strong'))
    if (!surface) return
    morphCleanup.current?.()
    morphCleanup.current = runSurfaceMorph(handoff.surface, surface, row)
    return () => {
      morphCleanup.current?.()
      morphCleanup.current = null
    }
  }, [openId])
  const showListSkeleton = useDelayedFlag(drafts === null && !error)
  const showDetailSkeleton = useDelayedFlag(!!openId && !design && !error)
  if (openId && design && !showDetailSkeleton) return <DraftDesigner key={openId} editorKey={openId} client={client} course={course} initial={design}
    readOnly={readOnly} agentPreview={agentPreview} agentPrefill={unsavedNew || opened?.id === openId ? agentPrefill : undefined}
    reviewJump={reviewJump} reviewSessionId={reviewSessionId} onReviewSend={onReviewSend}
    onBack={backToList} onDiscuss={onDiscuss} assistantSlot={assistantSlot} assistantHistorySlot={assistantHistorySlot} onExpandAssistant={onExpandAssistant}
    {...(onOpenComponentLibrary ? { onOpenComponentLibrary } : {})}
    onSaved={draft => {
      onSaved?.(draft)
      storeDesign(subject, course.courseId, openId, { ...design, draft })
      storeDraftInList(subject, course.courseId, draft)
      setDrafts(items => [draft, ...(items ?? []).filter(item => item.draftId !== draft.draftId)])
      const generation = ++listGeneration.current
      void client.request<TaskDraft[]>({ action: 'list' }).then(items => {
        if (generation !== listGeneration.current) return
        const next = items.map(normalizeDraft)
        setDrafts(next); storeTaskList(subject, course.courseId, next)
      }).catch(() => {})
    }}
    onPublished={(result, fields) => {
      const previous = course.tasks.find(task => task.taskId === result.taskId)
      onPublished({ taskId: result.taskId, title: fields.title, summary: fields.summary,
        releases: [{ releaseId: result.releaseId, publishedAt: result.publishedAt, objectives: fields.checklist?.map(item => item.text) ?? fields.objectives },
          ...(previous?.releases ?? []).filter(release => release.releaseId !== result.releaseId)] })
      forgetPublishedDraft(subject, course.courseId, openId, result.taskId)
      listGeneration.current += 1
      setDrafts(items => (items ?? []).filter(item => item.taskId !== result.taskId && item.draftId !== openId))
      setNotice(draftPublishedText(design.draft)); openDesign(null)
    }} />
  if (openId) return <div className="t-projects" aria-busy={busy}>
    {error ? <>
      <Button variant="outline" onClick={() => openDesign(null)}>任务列表</Button>
      <div role="alert" className="t-design-error">{error}<Button variant="outline" onClick={() => setAttempt(value => value + 1)}>重试读取</Button></div>
    </> : showDetailSkeleton
      ? <TaskDesignerSkeleton onBack={() => openDesign(null)} />
      : <span className="t-sr-only" role="status" aria-label="正在读取任务" />}
  </div>
  const draftByTask = new Map((drafts ?? []).flatMap(draft => draft.taskId ? [[draft.taskId, draft] as const] : []))
  const publishedEntries: TaskEntry[] = course.tasks.flatMap(task => {
    const release = latestReleaseOf(task)
    if (!release) return []
    const draft = draftByTask.get(task.taskId)
    return [{
      id: task.taskId, kind: draft ? 'draft' : 'published',
      title: draft?.fields.title || task.title, summary: draft?.fields.summary ?? task.summary,
      updatedAt: draft?.updatedAt ?? release.publishedAt,
      release, recentPublishedAt: release.publishedAt,
    }]
  })
  const taskIds = new Set(course.tasks.map(task => task.taskId))
  const standaloneDrafts: TaskEntry[] = (drafts ?? []).filter(draft => !draft.taskId || !taskIds.has(draft.taskId)).map(draft => ({
    id: draft.draftId, kind: 'draft', title: draft.fields.title || '未命名任务',
    summary: draft.fields.summary, updatedAt: draft.updatedAt,
  }))
  const entries = [...publishedEntries, ...standaloneDrafts].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const term = query.trim().toLocaleLowerCase()
  const visible = entries.filter(entry => (filter === 'all' || entry.kind === filter)
    && (!term || `${entry.title} ${entry.summary}`.toLocaleLowerCase().includes(term)))
  return <div className="t-projects" aria-busy={busy}>
    <div className="t-project-toolbar">
      <FilterRail ariaLabel="按状态筛选任务" value={filter} onChange={setFilter}
        items={([['all', '全部'], ['published', '已发布'], ['draft', '草稿']] as const).map(([id, label]) => ({
          id, label,
          count: drafts !== null ? (id === 'all' ? entries.length : entries.filter(entry => entry.kind === id).length) : undefined,
        }))} />
      <div className="t-project-tools">
        <SearchField ariaLabel="搜索任务" placeholder="搜索任务" value={query} onChange={setQuery} />
        <Button type="button" variant="primary" disabled={busy || !!readOnly || drafts === null} onClick={event => void start(event.currentTarget.getBoundingClientRect())}><Icon name="add" size={15} />新建任务</Button>
      </div>
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <div role="alert" className="t-design-error">{error}<Button variant="outline" onClick={() => setAttempt(value => value + 1)}>重新读取任务</Button></div>}
    {drafts === null && !error && <span className="t-sr-only" role="status" aria-label="正在读取任务" />}
    {(visible.length > 0 || (drafts === null && !error)) && <div className="t-project-list">
      {visible.map(entry => <article key={entry.id}
        data-task-id={entry.id}
        className={`t-project-row is-${entry.kind}${!entry.release && readOnly ? ' is-locked' : ''}`}
        onPointerEnter={() => warmDesign(entry.id)} onFocus={() => warmDesign(entry.id)}>
        <span className="t-project-watermark" aria-hidden="true">
          {entry.kind === 'published' ? <WatermarkCheck /> : <WatermarkPencil />}
        </span>
        <div className="t-project-head">
          <div className="t-project-body">
            <span className="t-project-title"><strong>{entry.title}</strong></span>
            <span className={`t-project-summary${entry.summary ? '' : ' is-empty'}`}>{entry.summary || '尚未填写任务内容'}</span>
          </div>
          <span className={`t-project-status${entry.kind === 'published' ? ' is-published' : ''}`}>
            {entry.kind === 'published' ? '已发布' : '草稿'}
          </span>
        </div>
        <div className="t-project-foot">
          <TaskFacts entry={entry} />
          <span className="t-project-row-arrow" aria-hidden="true"><Icon name="alt-arrow-right" size={16} /></span>
        </div>
        <button type="button" className="t-project-hit" disabled={!entry.release && !!readOnly}
          aria-label={`${entry.kind === 'draft' ? '继续设计' : '打开任务'}：${entry.title}`}
          onClick={event => {
            const row = event.currentTarget.closest<HTMLElement>('.t-project-row')
            if (row) {
              const surface = readSurface(row, row.querySelector('.t-project-title strong'))
              if (surface) designHandoff.current = surface
            }
            openDesign(entry.id)
          }} />
      </article>)}
      {showListSkeleton && Array.from({ length: Math.max(0, 2 - visible.length) },
        (_, index) => <TaskListSkeletonCard key={'skeleton-' + index} />)}
    </div>}
    {drafts !== null && !visible.length && <div className="t-projects-empty">
      {entries.length
        ? <EmptyState icon={<Icon name="folder-search" size={24} />}
          title={term ? `没有匹配「${query.trim()}」的任务` : '没有匹配的任务'}
          description="搜索只看任务标题和摘要；换个词，或把筛选调回全部。"
          actions={<Button variant="outline" onClick={() => { setFilter('all'); setQuery('') }}>清除筛选</Button>} />
        : <EmptyState art="tasks" title="还没有任务"
          description="任务写清要求并发布后，学生才能在课程页开始。"
          actions={<Button disabled={busy || !!readOnly} onClick={event => void start(event.currentTarget.getBoundingClientRect())}>新建任务</Button>} />}
    </div>}
  </div>
}
function draftPublishedText(draft: TaskDraft | null) { return draft?.baseReleaseId ? '任务更新已发布' : '任务已发布' }

/** 正文才是详情的滚动区（主卡在详情态不滚），分隔线跟着正文的滚动量亮灭：
 *  停在顶部时保持纸面干净，不拿一条横线把标题和表单切开。 */
function DetailHead({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement>(null)
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const scroller = ref.current?.closest<HTMLElement>('.t-designer')?.querySelector<HTMLElement>('.t-designer-body')
    if (!scroller) return
    // 2px 容差：触控板回弹和亚像素滚动不来回闪那条线。
    const sync = () => setScrolled(scroller.scrollTop > 2)
    sync()
    scroller.addEventListener('scroll', sync, { passive: true })
    return () => scroller.removeEventListener('scroll', sync)
  }, [])
  return <header ref={ref} className={'t-designer-head' + (scrolled ? ' is-scrolled' : '')}>{children}</header>
}

/** 详情层只有一枚返回，图标不带文字，去向写在 tooltip 与读屏名里。
 *  标签栏那枚 chevron 表示「离开课程」，这枚 arrow-left 表示「回到任务列表」；
 *  两枚上下相邻，图形不同才不会读成同一个控件被画了两遍。 */
function DetailBack({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return <button type="button" className="t-detail-back" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
    <Icon name="arrow-left" size={16} />
  </button>
}

/** 首帧骨架只画结构不写字；读屏靠外层 role="status" 得知正在读取。 */
function TaskListSkeletonCard() {
  return <div className="t-project-row t-project-row--skeleton" aria-hidden="true">
    <div className="t-project-head">
      <div className="t-project-body">
        <span className="t-skeleton-line" style={{ width: '46%', height: 15 }} />
        <span className="t-skeleton-line" style={{ width: '88%', height: 12 }} />
        <span className="t-skeleton-line" style={{ width: '64%', height: 12 }} />
      </div>
      <span className="t-skeleton-chip" />
    </div>
    <div className="t-project-foot"><span className="t-skeleton-line" style={{ width: 128, height: 12 }} /></div>
  </div>
}

function TaskDesignerSkeleton({ onBack }: { onBack: () => void }) {
  return <div className="t-designer t-designer--skeleton">
    <span className="t-sr-only" role="status" aria-label="正在读取任务" />
    <DetailHead>
      <div className="t-designer-heading">
        <DetailBack label="返回任务列表" onClick={onBack} />
        <div className="t-designer-title" aria-hidden="true">
          <span className="t-skeleton-line" style={{ width: 176, height: 20 }} />
          <span className="t-skeleton-chip" />
        </div>
      </div>
      <div className="t-designer-actions" aria-hidden="true">
        <span className="t-skeleton-button" style={{ width: 96 }} />
        <span className="t-skeleton-button" style={{ width: 76 }} />
      </div>
    </DetailHead>
    <div className="t-designer-body" aria-hidden="true">
      <div className="t-designer-main">
        {['基本信息', '任务内容'].map((section, index) => <section className="t-editor-section" key={section}>
          <span className="t-skeleton-line" style={{ width: 96, height: 17 }} />
          <div className="t-field">
            <span className="t-skeleton-line" style={{ width: 72, height: 12 }} />
            <span className="t-skeleton-input" />
          </div>
          <div className="t-field">
            <span className="t-skeleton-line" style={{ width: 72, height: 12 }} />
            <span className={index === 0 ? 't-skeleton-area t-skeleton-area--short' : 't-skeleton-area'} />
          </div>
        </section>)}
      </div>
      <aside className="t-designer-rail">
        <span className="t-skeleton-line" style={{ width: 92, height: 15 }} />
        <div className="t-skeleton-checklist">
          {[0, 1, 2].map(index => <span key={index} className="t-skeleton-line"
            style={{ width: `${92 - index * 9}%`, height: 12 }} />)}
        </div>
        <div className="t-skeleton-facts">
          {[0, 1].map(index => <span key={index} className="t-skeleton-line" style={{ width: '78%', height: 12 }} />)}
        </div>
      </aside>
    </div>
  </div>
}

function WatermarkPencil() {
  return <svg viewBox="0 0 200 200" aria-hidden="true">
    <g transform="rotate(38 100 100)" fill="currentColor" fillRule="evenodd">
      <path d="M82 20H118V140L100 184L82 140ZM82 34H118V44H82ZM82 138H118V140H82Z" />
    </g>
  </svg>
}

function WatermarkCheck() {
  return <svg viewBox="0 0 200 200" fill="none" aria-hidden="true">
    <path stroke="currentColor" strokeWidth="20" d="M34 98L72 136L154 44" />
  </svg>
}

function TaskFacts({ entry }: { entry: TaskEntry }) {
  return <div className="t-project-meta">
    {entry.kind === 'published'
      ? <span className="t-project-fact"><span>发布于</span>
        <time className="t-project-fact-value" dateTime={entry.updatedAt}>{publishedText(entry.updatedAt)}</time></span>
      : <>
        <span className="t-project-fact"><span>更新于</span>
          <time className="t-project-fact-value" dateTime={entry.updatedAt}>{activityText(entry.updatedAt)}</time></span>
        {entry.recentPublishedAt && <span className="t-project-fact t-recent-release"><span>最近发布</span>
          <time className="t-project-fact-value" dateTime={entry.recentPublishedAt}>{publishedText(entry.recentPublishedAt)}</time></span>}
      </>}
  </div>
}

/** 与 Solar Linear 同一几何：24 画布、r=10、1.5 笔触；勾随状态在同一圆环内画入。 */
function ReadinessMark({ done }: { done: boolean }) {
  return <svg className={`t-readiness-mark${done ? ' is-done' : ''}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="10" />
    <path className="t-readiness-tick" d="M8.5 12.5L10.5 14.5L15.5 9.5" />
  </svg>
}

function DesignChecklist({ checks, onSelect }: { checks: DesignCheck[]; onSelect?: (id: DesignCheck['id']) => void }) {
  return <ul className={`t-design-checklist${onSelect ? ' is-actionable' : ''}`}>{checks.map(check => {
    const content = <>
      <ReadinessMark done={check.done} />
      <span className="t-check-label">{onSelect ? check.short : check.label}</span>
      <span className="t-check-state">{check.done ? '已完成' : onSelect ? '去填写' : '待完善'}</span>
      {onSelect && <span className="t-check-arrow" aria-hidden="true"><Icon name="alt-arrow-right" size={13} /></span>}
    </>
    return <li key={check.id} className={check.done ? 'is-done' : ''}>{onSelect
      ? <button type="button" onClick={() => onSelect(check.id)}>{content}</button> : <div>{content}</div>}</li>
  })}</ul>
}

type PublishMode = 'details' | 'publish' | 'settings'
const settingsSignature = (settings: ReleaseSettings) => JSON.stringify({
  scope: settings.scope,
  studentIds: settings.scope === 'selected' ? [...(settings.studentIds ?? [])].sort() : [],
  deadlineAt: settings.deadlineAt ?? '',
})


function DraftDesigner({ course, initial, client, editorKey, readOnly, agentPreview, agentPrefill, reviewJump, reviewSessionId, onReviewSend, onBack, onSaved, onPublished, onDiscuss, assistantSlot, assistantHistorySlot, onExpandAssistant, onOpenComponentLibrary }: {
  course: TeacherCourse; initial: OpenedDesign; client: TaskDesignClient; readOnly?: boolean; onBack: () => void
  editorKey: string
  onSaved: (draft: TaskDraft) => void; onPublished: (result: Publication, fields: TeacherDraftFields) => void
  onDiscuss: (seed: TeacherAgentSeed) => void
  assistantSlot?(node: HTMLDivElement | null): void
  assistantHistorySlot?(node: HTMLDivElement | null): void
  onExpandAssistant?(): void
  agentPreview?: TeacherDesignLink | undefined
  agentPrefill?: TeacherDesignPrefill
  reviewJump?: TeacherReviewJump
  reviewSessionId?: string
  onReviewSend?: TeacherReviewSender
  onOpenComponentLibrary?: ((context: { taskId?: string; draftId?: string; label?: string }) => void) | undefined
}) {
  const openedFields = initial.draft?.fields ?? initial.release?.fields ?? emptyDraftFields()
  const initialFields: TeacherDraftFields = { ...openedFields, helpPolicy: { ...openedFields.helpPolicy, scope: 'course' } }
  const [draft, setDraft] = useState<TaskDraft | null>(initial.draft)
  const draftRef = useRef<TaskDraft | null>(initial.draft)
  const formKey = JSON.stringify(['xj.teacher-task-form', client.subject, course.courseId, editorKey])
  const [fields, setFields] = useState(() => {
    if (readOnly) return initialFields
    try {
      const saved = JSON.parse(sessionStorage.getItem(formKey) ?? 'null') as Partial<TeacherDraftFields> | null
      return saved ? { ...initialFields, ...saved } : initialFields
    } catch { return initialFields }
  })
  const reviewKey = agentPrefill && JSON.stringify(['xj.teacher-review', client.subject, course.courseId, agentPrefill.prefillId])
  const [review, setReview] = useState<ReviewState>({})
  const reviewRef = useRef(review); reviewRef.current = review
  const activeReviewStorage = useRef(reviewKey); activeReviewStorage.current = reviewKey
  const commentSends = useRef(new Set<string>())
  const [sendingComment, setSendingComment] = useState<string[]>([])
  const [commentErrors, setCommentErrors] = useState<Record<string, string>>({})
  const [focusedManualField, setFocusedManualField] = useState<ReviewField>()
  const lastReviewJump = useRef<number | undefined>(undefined)
  const [pendingSave, setPendingSave] = useState<PendingReviewSave | null>(null)
  const [reviewFocus, setReviewFocus] = useState<string>()
  const [editReviewField, setEditReviewField] = useState<ReviewField>()
  const [rail, setRail] = useState<'publish' | 'assistant'>('publish')
  const fieldsRef = useRef(fields)
  const [savedFields, setSavedFields] = useState(initialFields)
  // 最近一次确认保存的字段也留一份 ref：离开守卫在重渲染前就要读到正确基线。
  const savedFieldsRef = useRef(initialFields)
  const dirtyRef = useRef(false)
  const [exitAsk, setExitAsk] = useState<{ proceed: () => void } | null>(null)
  const [exitError, setExitError] = useState('')
  const [publishOpen, setPublishOpen] = useState(false)
  const [publishMode, setPublishMode] = useState<PublishMode>(initial.release ? 'details' : 'publish')
  const [settings, setSettings] = useState<ReleaseSettings>(initial.release?.settings ?? { scope: 'course' })
  const [roster, setRoster] = useState<RosterStudent[] | null>(null)
  const [rosterError, setRosterError] = useState('')
  const [rosterAttempt, setRosterAttempt] = useState(0)
  const [studentQuery, setStudentQuery] = useState('')
  const [preview, setPreview] = useState<ReleasePreview | null>(null)
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const [uploadBusy, setUploadBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyBusy, setHistoryBusy] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [historical, setHistorical] = useState<ReleaseDesignResult | null>(null)
  const cancelPublishRef = useRef<HTMLButtonElement>(null)
  const publishButtonRef = useRef<HTMLButtonElement>(null)
  const attachPublishDialog = useCallback((node: HTMLDivElement | null) => {
    if (node && publishOpen) anchorDialogToTrigger(node, publishButtonRef.current)
  }, [publishOpen])
  const recoveredPublication = useRef<string | null>(null)
  const release = initial.release
  const publishedSignature = release ? signature(release.fields) : null
  const differsFromPublished = !!release && signature(fields) !== publishedSignature
  const isPublished = !!release && !differsFromPublished
  const stamp = release ? releaseStamp(release.publishedAt) : null
  const reviewModel = useMemo(() => agentPrefill && buildDesignReview(agentPrefill, fields), [agentPrefill, fields])
  const reviewChanges = reviewModel ? reviewFieldOrder.flatMap(field => reviewModel[field].changes) : []
  const pendingChanges = reviewChanges.filter(item => !review[item.id]?.decision
    || (review[item.id]?.decision === 'accept' && item.conflict))
  const accepted = new Set(reviewChanges.filter(item => review[item.id]?.decision === 'accept').map(item => item.id))
  const readyAccepted = reviewChanges.filter(item => accepted.has(item.id) && !item.conflict).length
  const acceptedAttachments = reviewChanges.filter(item => item.attachment && accepted.has(item.id) && !item.conflict)
  const displayed = reviewModel && readyAccepted ? applyDesignReview(fields, reviewModel, accepted).fields : fields
  const displayedReview = displayed !== fields && agentPrefill ? buildDesignReview(agentPrefill, displayed) : reviewModel
  const dirty = teacherDesignEditorSignature(fields) !== teacherDesignEditorSignature(savedFields) || !!accepted.size || !!pendingSave
  dirtyRef.current = dirty
  useEffect(() => {
    if (readOnly) return
    const changes = Object.fromEntries((Object.keys(fields) as (keyof TeacherDraftFields)[])
      .filter(field => JSON.stringify(fields[field]) !== JSON.stringify(savedFields[field])).map(field => [field, fields[field]]))
    try {
      if (Object.keys(changes).length) sessionStorage.setItem(formKey, JSON.stringify(changes))
      else sessionStorage.removeItem(formKey)
    } catch { /* The in-memory editor still retains the value. */ }
  }, [fields, savedFields, formKey, readOnly])
  const locked = busy || uploadBusy || !!readOnly
  const designKey = draft?.draftId ?? release?.taskId ?? 'new'
  const checks: DesignCheck[] = [
    { id: 'title', label: '填写任务标题', short: '任务标题', done: !!displayed.title.trim() },
    { id: 'summary', label: '填写任务内容', short: '任务内容', done: !!displayed.summary.trim() },
    { id: 'requirements', label: '填写任务要求', short: '任务要求', done: !!displayed.requirements.trim() },
  ]
  const completedCount = checks.filter(check => check.done).length
  const ready = completedCount === checks.length
  const objectiveCount = displayed.checklist.filter(item => item.text.trim()).length
  const questionsAllowed = displayed.helpPolicy.questions !== 'disabled'
  const workspaceOpsAllowed = displayed.helpPolicy.workspaceOps !== 'disabled'
  const answerDepth = answerLevel(displayed.helpPolicy)
  const settingsChanged = !release || settingsSignature(settings) !== settingsSignature(release.settings)
  const selectedStudentsValid = settings.scope !== 'selected' || !!roster && !rosterError
    && !!settings.studentIds?.length
    && settings.studentIds.every(id => roster.some(student => student.principalId === id))
  const setWorkingDraft = (value: TaskDraft | null) => {
    draftRef.current = value
    setDraft(value)
  }
  const ensureTaskDraft = async () => {
    if (draftRef.current) return draftRef.current
    if (!release) {
      const command = { action: 'create', fields: emptyDraftFields() }
      const created = normalizeDraft(await (agentPrefill ? client.request<TaskDraft>({ ...command, requestId: agentPrefill.prefillId })
        : client.mutate<TaskDraft>(command)))
      setWorkingDraft(created)
      return created
    }
    // revise 只是把已发布内容复制成一份更新草稿；基线仍是这份已保存内容，不推进。
    const created = normalizeDraft(await client.mutate<TaskDraft>({ action: 'revise', releaseId: release.releaseId }))
    setWorkingDraft(created)
    return created
  }
  const ensureDraftId = async () => (await ensureTaskDraft()).draftId
  useEffect(() => {
    const latest = initial.draft
    const current = draftRef.current
    if (!latest || (current?.draftId === latest.draftId && current.revision >= latest.revision)) return
    if (dirtyRef.current || active.current) {
      setNote('草稿已有新修订。当前输入已保留，请核对后再保存。')
      return
    }
    draftRef.current = latest
    fieldsRef.current = latest.fields
    savedFieldsRef.current = latest.fields
    setDraft(latest)
    setFields(latest.fields)
    setSavedFields(latest.fields)
    setPreview(null)
    setPublishOpen(false)
  }, [initial.draft])
  useEffect(() => {
    const current = draftRef.current
    if (!current || readOnly || recoveredPublication.current === current.draftId) return
    let live = true
    const stateRequest = agentPreview?.requestId && agentPreview.previewId && agentPreview.draftId === current.draftId
      ? client.request<ReleasePreview & { result?: Publication }>({ action: 'publication', requestId: agentPreview.requestId }).then(value => {
        const { result, ...preview } = value
        if (preview.previewId !== agentPreview.previewId) throw new Error('预览已经变化')
        return { preview, result: result ?? null }
      }) : client.request<DraftPublicationState | null>({ action: 'publicationForDraft', draftId: current.draftId })
    void stateRequest.then(state => {
      if (!live) return
      recoveredPublication.current = current.draftId
      if (!state) return
      if (state.preview.draftId !== current.draftId || state.preview.revision !== current.revision ||
        draftRef.current?.revision !== current.revision || dirtyRef.current) {
        if (agentPreview) setNote('草稿已更新，请重新预览发布。')
        return
      }
      if (state.result) {
        onPublished(state.result, state.preview.fields)
        return
      }
      setSettings({
        scope: state.preview.scope,
        ...(state.preview.studentIds?.length ? { studentIds: state.preview.studentIds } : {}),
        ...(state.preview.deadlineAt ? { deadlineAt: state.preview.deadlineAt } : {}),
      })
      setPreview(state.preview)
      setPublishMode('publish')
      setPublishOpen(true)
      setNote('已恢复未完成的发布，请确认后继续。')
    }).catch(() => { if (live && agentPreview) setNote('无法读回这份发布预览，请重新预览。') })
    return () => { live = false }
  }, [agentPreview, client, onPublished, readOnly])
  useEffect(() => {
    if (!publishOpen) return
    let live = true
    setRosterError('')
    void client.request<RosterStudent[]>({ action: 'roster' }).then(items => { if (live) setRoster(items) })
      .catch(() => { if (live) setRosterError('学生名单暂时无法读取，请重试。') })
    return () => { live = false }
  }, [client, publishOpen, rosterAttempt])
  useEffect(() => {
    if (!dirty) return
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [dirty])
  const commitFields = (mutate: (current: TeacherDraftFields) => TeacherDraftFields) => {
    const next = mutate(fieldsRef.current)
    fieldsRef.current = next
    setFields(next)
    dirtyRef.current = teacherDesignEditorSignature(next) !== teacherDesignEditorSignature(savedFieldsRef.current) || !!accepted.size || !!pendingSave
    setPreview(null); setNote(''); setError('')
  }
  const updateDraft = (patch: Partial<TeacherDraftFields>) => commitFields(current => ({ ...current, ...patch }))
  useLayoutEffect(() => {
    setReviewFocus(undefined)
    setEditReviewField(undefined)
    try {
      const saved = reviewKey ? JSON.parse(localStorage.getItem(reviewKey) ?? '{}') : {}
      setReview(saved === 'saved' && agentPrefill ? Object.fromEntries(reviewFieldOrder
        .flatMap(field => buildDesignReview(agentPrefill, fieldsRef.current)[field].changes)
        .map(item => [item.id, { decision: 'saved' as const }])) : saved && typeof saved === 'object' ? saved : {})
      setPendingSave(readPendingReviewSave(reviewKey ? sessionStorage.getItem(reviewKey + ':save') : null))
    }
    catch { setReview({}); setPendingSave(null) }
  }, [reviewKey])
  const changeReview = (next: typeof review) => {
    reviewRef.current = next
    setReview(next)
    if (reviewKey) try { localStorage.setItem(reviewKey, JSON.stringify(next)) } catch { setError('审阅意见暂时无法保存在本机。') }
  }
  const editDisplayed = (patch: Partial<TeacherDraftFields>) => {
    const replaced = reviewChanges.filter(item => accepted.has(item.id) && !item.conflict && !item.attachment && item.field in patch)
    if (replaced.length) changeReview({ ...review, ...Object.fromEntries(replaced.map(item =>
      [item.id, { ...review[item.id], decision: 'reject' as const }])) })
    updateDraft(patch)
  }
  const trackSave = (value: PendingReviewSave | null) => {
    if (reviewKey) {
      if (value) sessionStorage.setItem(reviewKey + ':save', JSON.stringify(value))
      else sessionStorage.removeItem(reviewKey + ':save')
    }
    setPendingSave(value)
  }
  const markReviewSaved = (ids: string[]) => {
    if (!ids.length) return
    changeReview({ ...review, ...Object.fromEntries(ids.map(id => [id, { ...review[id], decision: 'saved' as const }])) })
  }
  const writeDraft = async (command: PendingReviewSave['command'], applied: string[]) => {
    if (!agentPrefill) {
      const { requestId: _requestId, ...payload } = command
      return client.mutate<TaskDraft>(payload)
    }
    trackSave({ command, ids: applied })
    try {
      return await client.request<TaskDraft>(command)
    } catch (reason) {
      if (['conflict', 'forbidden', 'invalid', 'incompatible', 'missing'].includes((reason as { code?: string })?.code ?? ''))
        trackSave(null)
      throw reason
    }
  }
  const save = async (next = fieldsRef.current, sessionAttachments: NonNullable<TeacherDesignPrefill['attachments']> = [], applied: string[] = []) => {
    const originalForm = fieldsRef.current
    if (!draftRef.current && !release) {
      const checklist = next.checklist.filter(item => item.text.trim())
      const requestId = agentPrefill?.prefillId ?? crypto.randomUUID()
      const fields = { ...next, checklist, objectives: checklist.map(item => item.text.trim()) }
      const created = normalizeDraft(await writeDraft(sessionAttachments?.length
        ? { action: 'createWithSessionMaterials', requestId, fields, attachments: sessionAttachments }
        : { action: 'create', requestId, fields }, applied))
      setWorkingDraft(created)
      savedFieldsRef.current = created.fields
      setSavedFields(created.fields)
      if (fieldsRef.current === originalForm) { fieldsRef.current = created.fields; setFields(created.fields) }
      dirtyRef.current = teacherDesignEditorSignature(fieldsRef.current) !== teacherDesignEditorSignature(created.fields)
      onSaved(created)
      return created
    }
    const current = await ensureTaskDraft()
    const sent = teacherDesignEditorSignature(originalForm)
    // 语义上已与服务器一致时不再写版本；顺手把本地空白/旧清单 id 收敛到草稿。
    if (!sessionAttachments?.length && teacherDesignFieldsSignature(next) === teacherDesignFieldsSignature(current.fields) && !current.requiresChecklistUpgrade) {
      if (teacherDesignEditorSignature(fieldsRef.current) === sent) {
        fieldsRef.current = current.fields
        setFields(current.fields)
      }
      savedFieldsRef.current = current.fields
      setSavedFields(current.fields)
      dirtyRef.current = teacherDesignEditorSignature(fieldsRef.current) !== teacherDesignEditorSignature(current.fields)
      return current
    }
    const checklist = next.checklist.filter(item => item.text.trim())
    const command = { draftId: current.draftId, revision: current.revision, requestId: crypto.randomUUID(),
      fields: { ...next, checklist, objectives: checklist.map(item => item.text.trim()) } }
    const value = normalizeDraft(await writeDraft(sessionAttachments?.length
      ? { ...command, action: 'saveWithSessionMaterials', attachments: sessionAttachments }
      : { ...command, action: 'save' }, applied))
    setWorkingDraft(value)
    savedFieldsRef.current = value.fields
    setSavedFields(value.fields)
    // 请求期间若又产生了新输入，不用服务器响应把它盖掉。
    if (teacherDesignEditorSignature(fieldsRef.current) === sent) {
      fieldsRef.current = value.fields
      setFields(value.fields)
    }
    dirtyRef.current = teacherDesignEditorSignature(fieldsRef.current) !== teacherDesignEditorSignature(value.fields)
    onSaved(value)
    return value
  }
  const run = async (operation: () => Promise<void>) => {
    if (active.current || readOnly || uploadBusy) return
    active.current = true; setBusy(true); setError(''); setNote('')
    try { await operation() } catch (reason) { setError(designError(reason)) }
    finally { active.current = false; setBusy(false) }
  }
  const saveReviewed = async () => {
    if (pendingSave) {
      const saved = await client.request<TaskDraft | null>({ action: 'draftSaveResult', requestId: pendingSave.command.requestId })
        ?? await writeDraft(pendingSave.command, pendingSave.ids)
      const confirmed = normalizeDraft(saved)
      setWorkingDraft(confirmed)
      fieldsRef.current = confirmed.fields
      savedFieldsRef.current = confirmed.fields
      setFields(confirmed.fields)
      setSavedFields(confirmed.fields)
      onSaved(confirmed)
      markReviewSaved(pendingSave.ids)
      trackSave(null)
      return
    }
    const current = draftRef.current
    if (current) {
      const latest = normalizeDraft(await client.request<TaskDraft>({ action: 'read', draftId: current.draftId }))
      if (latest.revision !== current.revision) {
        const manual = buildDesignReview({ status: 'prefilled', prefillId: current.draftId, courseId: course.courseId,
          before: savedFieldsRef.current, fields: fieldsRef.current }, latest.fields)
        const edits = reviewFieldOrder.flatMap(field => manual[field].changes)
        if (edits.some(item => item.conflict)) throw Object.assign(new Error('教师的编辑与最新草稿重叠'), { code: 'conflict' })
        const merged = applyDesignReview(latest.fields, manual, new Set(edits.map(item => item.id))).fields
        setWorkingDraft(latest)
        savedFieldsRef.current = latest.fields
        setSavedFields(latest.fields)
        fieldsRef.current = merged
        setFields(merged)
      }
    }
    if (!agentPrefill) { await save(); return }
    const next = applyDesignReview(fieldsRef.current, buildDesignReview(agentPrefill, fieldsRef.current), accepted)
    await save(next.fields, next.attachments, next.applied)
    markReviewSaved(next.applied)
    trackSave(null)
    return accepted.size - next.applied.length
  }
  const saveDraft = () => run(async () => {
    const blocked = await saveReviewed()
    setNote(blocked ? `草稿已保存，${blocked} 处重叠改动仍待核对。` : '草稿已保存')
  })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLocaleLowerCase() !== 's') return
      event.preventDefault(); if (!locked && dirty && !publishOpen) void saveDraft()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })
  const saveForExit = async (): Promise<string | null> => {
    if (readOnly) return '当前为只读模式，无法保存。'
    if (active.current || uploadBusy) return '正在处理其他操作，请稍后再试。'
    active.current = true; setBusy(true); setError(''); setNote('')
    try { await saveReviewed(); setNote('草稿已保存'); return null }
    catch (reason) { const message = designError(reason); setError(message); return message }
    finally { active.current = false; setBusy(false) }
  }
  const confirmSaveExit = async () => {
    const ask = exitAsk
    if (!ask || busy) return
    setExitError('')
    const failure = await saveForExit()
    if (failure) { setExitError(failure); return }
    setExitAsk(null)
    ask.proceed()
  }
  const discardAndExit = () => {
    const ask = exitAsk
    if (!ask || busy) return
    // 明确放弃本次输入：回到最近一次确认保存的内容，再执行离开动作。
    fieldsRef.current = savedFields
    setFields(savedFields)
    dirtyRef.current = false
    setPreview(null); setNote(''); setError('')
    setExitError(''); setExitAsk(null)
    ask.proceed()
  }
  useEffect(() => registerDesignExitGuard({ get dirty() { return dirtyRef.current } }), [])
  useEffect(() => registerDesignExitHost(proceed => { setExitError(''); setExitAsk({ proceed }) }), [])
  const focusCheck = (id: DesignCheck['id']) => {
    document.getElementById(`t-draft-${id}-${designKey}`)?.focus()
  }
  const assistantTarget = (): TeacherAgentSeed['target'] => {
    const saved = draftRef.current
    const title = (saved?.fields.title ?? release?.fields.title)?.trim() || '未命名任务'
    return saved ? { kind: 'draft', draftId: saved.draftId, revision: saved.revision, title }
      : release ? { kind: 'release', taskId: release.taskId, releaseId: release.releaseId, title } : undefined
  }
  const openAssistant = (text = '', snapshot?: NonNullable<TeacherAgentSeed['fields']>[number]) => {
    onDiscuss({ text, ...(snapshot ? { fields: [snapshot] } : {}), target: assistantTarget() })
    setRail('assistant')
  }
  const labels: Partial<Record<keyof TeacherDraftFields, string>> = {
    title: '任务标题', summary: '任务内容', requirements: '任务要求', checklist: '学习清单',
    publicMaterials: '学习材料', activityTools: '课堂活动', helpPolicy: 'Agent 辅导规则', assessment: '评价说明', componentSource: '实验组件',
  }
  const describe = (value: TeacherDraftFields[keyof TeacherDraftFields]) =>
    Array.isArray(value) ? value.map(item => typeof item === 'string' ? item : 'text' in item && 'itemId' in item
      ? item.text : 'title' in item ? item.title : '').join('\n') : typeof value === 'string' ? value : JSON.stringify(value ?? '')
  const attachField = (field: 'title' | 'summary' | 'requirements' | 'checklist') => !readOnly &&
    <button type="button" className="t-design-inline-icon" title="添加到对话" onMouseDown={event => event.preventDefault()} onClick={() => {
      const form = document.getElementById(`t-review-field-${designKey}-${field}`)
      const active = document.activeElement
      const editor = field === 'checklist' && form?.contains(active)
        ? active : document.getElementById(`t-draft-${field}-${designKey}`)
      const excerpt = (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement)
        && editor.selectionStart !== null && editor.selectionEnd !== null && editor.selectionEnd > editor.selectionStart
        ? editor.value.slice(editor.selectionStart, editor.selectionEnd) : undefined
      const text = excerpt ?? describe(displayed[field])
      openAssistant('', { field, text: text.slice(0, 17000), ...(excerpt !== undefined ? { excerpt: true } : {}) })
    }} aria-label={`添加到对话 · ${labels[field]}`}><Icon name="chat-round-dots" size={15} /></button>
  const jumpReview = (id: string) => {
    setReviewFocus(id)
    setEditReviewField(undefined)
    requestAnimationFrame(() => {
      const element = document.getElementById(`t-review-${designKey}-${id}`)
      element?.scrollIntoView({ block: 'nearest' })
      const focus = element?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? element
      focus?.focus({ preventScroll: true })
    })
  }
  const reviewPosition = pendingChanges.findIndex(item => item.id === reviewFocus)
  const nextReview = (direction: number) => {
    const ordered = direction < 0 ? pendingChanges.slice().reverse() : pendingChanges
    const anchor = reviewChanges.findIndex(item => item.id === reviewFocus)
    const item = anchor < 0 ? ordered[0] : ordered.find(change => direction * (reviewChanges.indexOf(change) - anchor) > 0) ?? ordered[0]
    if (item) jumpReview(item.id)
  }
  const resolveChange = (id: string, field: ReviewField, decision: 'accept' | 'reject') => {
    const form = document.getElementById(`t-review-field-${designKey}-${field}`)
    const scroller = form?.closest<HTMLElement>('.t-designer-body')
    // Keep the field in place when the diff above the current reading position shrinks.
    const previousScroll = scroller?.scrollTop
    changeReview({ ...review, [id]: { ...review[id], decision } })
    setReviewFocus(id)
    requestAnimationFrame(() => {
      const remaining = document.getElementById(`t-review-field-${designKey}-${field}`) ?? form
      remaining?.focus({ preventScroll: true })
      if (scroller && previousScroll !== undefined) scroller.scrollTop = previousScroll
    })
  }
  useEffect(() => {
    if (!reviewJump || reviewJump.sequence === lastReviewJump.current || reviewJump.prefillId !== agentPrefill?.prefillId) return
    const item = reviewJump.changeId && reviewChanges.find(change => change.id === reviewJump.changeId)
    const pending = pendingChanges.find(change => change.id === reviewJump.changeId) ?? (!item ? pendingChanges[0] : undefined)
    lastReviewJump.current = reviewJump.sequence
    if (pending) jumpReview(pending.id)
    else if (item) {
      const field = document.getElementById(`t-review-field-${designKey}-${item.field}`)
      field?.scrollIntoView({ block: 'nearest' }); field?.focus({ preventScroll: true })
    }
  }, [reviewJump, agentPrefill?.prefillId, designKey])
  const sendReviewComment = async (command: TeacherReviewSend, element: HTMLDetailsElement | null) => {
    const { changeId: id, prefillId } = command.feedback
    if (!onReviewSend || commentSends.current.has(id) || agentPrefill?.prefillId !== prefillId) return
    commentSends.current.add(id)
    setSendingComment(current => [...current, id])
    setCommentErrors(current => ({ ...current, [id]: '' }))
    changeReview({ ...reviewRef.current, [id]: { ...reviewRef.current[id], delivery: { command } } })
    setRail('assistant')
    try {
      await onReviewSend(command)
      const delivery = { command, sent: true }
      if (activeReviewStorage.current === reviewKey)
        changeReview({ ...reviewRef.current, [id]: { ...reviewRef.current[id], delivery } })
      else if (reviewKey) {
        const stored = JSON.parse(localStorage.getItem(reviewKey) ?? '{}') as ReviewState
        localStorage.setItem(reviewKey, JSON.stringify({ ...stored, [id]: { ...stored[id], delivery } }))
      }
      if (element?.isConnected) {
        const restoreFocus = element.contains(document.activeElement)
        element.open = false
        if (restoreFocus) element.querySelector('summary')?.focus({ preventScroll: true })
      }
    } catch (cause) {
      if (cause instanceof AgentSessionRequestError && cause.rejected && activeReviewStorage.current === reviewKey) {
        changeReview({ ...reviewRef.current, [id]: { ...reviewRef.current[id], delivery: undefined } })
      }
      setCommentErrors(current => ({ ...current, [id]: cause instanceof Error ? cause.message : '发送尚未确认，请重试。' }))
    } finally {
      commentSends.current.delete(id)
      setSendingComment(current => current.filter(value => value !== id))
    }
  }
  const hasUnsentComment = (id: string) => !!review[id]?.comment?.trim()
    && !review[id]?.delivery
  const inlineReview = (field: ReviewField, editor?: ReactNode) => {
    const model = displayedReview?.[field]
    const changes = model && model.changes.filter(item => !review[item.id]?.decision || review[item.id]?.decision === 'accept' && item.conflict)
    if (!model || !changes || !changes.length || focusedManualField === field) return editor
    const separator = ['title', 'summary', 'requirements', 'assessment'].includes(field) ? '' : '\n'
    const print = (values: unknown[]) => values.map(reviewValueText).join(separator)
    let checklistPosition = 0
    const normal = (start: number, end: number) => field === 'checklist'
      ? model.values.slice(start, end).map((value, index) => <ChecklistRow key={start + index} index={++checklistPosition}>
        <div className="t-objective-review-text">{reviewValueText(value)}</div>
      </ChecklistRow>) : <p className="t-agent-inline-same">{print(model.values.slice(start, end))}</p>
    const checklistDifference = (values: unknown[]) => values.length === 1 && Array.isArray(values[0])
      ? <ol>{values[0].map((value, index) => <li key={index}>{reviewValueText(value)}</li>)}</ol> : print(values)
    let cursor = 0
    return <section className="t-agent-inline-review" data-field={field} aria-label={`${labels[field]}的 Agent 建议`}>
      <div className="t-agent-inline-head">
        {!editor && <strong>{labels[field]}</strong>}
        {editor && <button type="button" onClick={() => setEditReviewField(editReviewField === field ? undefined : field)}>
          {editReviewField === field ? '查看改动' : '编辑我的内容'}
        </button>}
      </div>
      {editReviewField === field && editor ? editor : <div className={field === 'checklist' ? 't-objective-list t-checklist-review' : 't-agent-inline-content'}>
        {changes.map((item, index) => {
          const common = cursor < item.start ? normal(cursor, item.start) : null
          const current = print(model.values.slice(Math.max(cursor, item.start), item.end))
          cursor = Math.max(cursor, item.end)
          const state = review[item.id]
          const difference = <>
            {item.conflict && <p role="status">{agentPrefill?.conflicts?.includes(field)
              ? '课程服务标记了此处冲突，请核对后处理。' : '此处与当前填写重叠。请核对后在表单中手动编辑。'}</p>}
            {print(item.before).trim() && <del><span className="t-sr-only">删除</span>{field === 'checklist' ? checklistDifference(item.before) : print(item.before)}</del>}
            {item.conflict && current && <p className="t-agent-inline-same">当前填写：{current}</p>}
            {print(item.after).trim() && <ins><span className="t-sr-only">新增</span>{field === 'checklist' ? checklistDifference(item.after) : print(item.after)}</ins>}
            {item.attachment && <span className="t-sr-only">待保存的会话附件</span>}
          </>
          return <div key={item.id}>
            {common}
            <div className="t-agent-inline-change" id={`t-review-${designKey}-${item.id}`} tabIndex={-1}
              role="group" aria-label={`${labels[field]}第 ${index + 1} 处改动`}
              data-active={reviewFocus === item.id || undefined}>
              {field === 'checklist' ? <ChecklistRow index={++checklistPosition}>
                <div className="t-objective-review-text">{difference}</div>
              </ChecklistRow> : difference}
              <div className="t-agent-review-actions">
                <button type="button" className="t-review-secondary" disabled={item.conflict} title="保留" aria-label="保留"
                  onClick={() => resolveChange(item.id, field, 'accept')}><Icon name="check-circle" size={15} /></button>
                <button className="t-review-secondary" type="button" title="撤销" aria-label="撤销"
                  onClick={() => resolveChange(item.id, field, 'reject')}><Icon name="undo-left-round" size={15} /></button>
                <details className="t-agent-inline-comment"><summary className="t-design-inline-icon" title="批注"
                  aria-label={state?.comment ? '编辑批注' : '批注'}><Icon name="chat-round-dots" size={15} /></summary>
                  <form className="t-review-comment-form" onSubmit={event => {
                    event.preventDefault()
                    if (locked || !agentPrefill || !onReviewSend || !state?.comment?.trim() || state.delivery?.sent) return
                    const command = state.delivery?.command ?? { requestId: crypto.randomUUID(), text: state.comment.trim(),
                      sessionId: reviewSessionId, target: assistantTarget(), feedback: { prefillId: agentPrefill.prefillId,
                        changeId: item.id, field, label: `${labels[field]} · 第 ${index + 1} 处改动`,
                        before: print(item.before).slice(0, 4000), after: print(item.after).slice(0, 4000) } }
                    void sendReviewComment(command, event.currentTarget.closest('details'))
                  }}>
                    <textarea aria-label={`${labels[field]}第 ${index + 1} 处的批注`} maxLength={1000} rows={2}
                      readOnly={!!state?.delivery && !state.delivery.sent}
                      value={state?.comment ?? ''} onChange={event => {
                        setCommentErrors(current => ({ ...current, [item.id]: '' }))
                        changeReview({ ...reviewRef.current, [item.id]: { ...reviewRef.current[item.id],
                          comment: event.target.value, delivery: undefined } })
                      }}
                      onKeyDown={event => {
                        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
                        event.preventDefault()
                        if (!event.repeat) event.currentTarget.form?.requestSubmit()
                      }} />
                    <div className="t-review-comment-footer">
                      <span role={commentErrors[item.id] ? 'alert' : 'status'}>{commentErrors[item.id]
                        || (sendingComment.includes(item.id) ? '正在发送…' : state?.delivery?.sent ? '已发送'
                          : state?.delivery ? '发送待确认，可核对并重试。' : '')}</span>
                      <button className="prompt-send" type="submit" aria-label={state?.delivery && !state.delivery.sent ? '核对并重试批注' : '发送批注'}
                        title={state?.delivery && !state.delivery.sent ? '核对并重试批注 · Enter' : '发送批注 · Enter'}
                        disabled={!onReviewSend || locked || !state?.comment?.trim() || !!state.delivery?.sent || sendingComment.includes(item.id)}>
                        <Icon name="arrow-up" size={18} />
                      </button>
                    </div>
                  </form>
                </details>
                {state?.delivery?.sent && <span className="t-review-comment-sent" role="status">已发送</span>}
              </div>
            </div>
          </div>
        })}
        {cursor < model.values.length && normal(cursor, model.values.length)}
      </div>}
    </section>
  }
  const changeSettings = (patch: Partial<ReleaseSettings>) => {
    setSettings(current => ({ ...current, ...patch, ...(patch.scope === 'course' ? { studentIds: [] } : {}) }))
    setPreview(null); setError('')
  }
  const openPublish = () => {
    if (accepted.size || pendingSave) { setNote('请先保存已保留的改动，再预览发布。'); return }
    setError(''); setPreview(null)
    setPublishMode(isPublished ? 'details' : 'publish')
    setPublishOpen(true)
  }
  const previewRelease = () => run(async () => {
    const saved = await save()
    const value = await client.mutate<ReleasePreview>({ action: 'preview', draftId: saved.draftId, revision: saved.revision,
      scope: settings.scope, ...(settings.scope === 'selected' ? { studentIds: settings.studentIds ?? [] } : {}),
      ...(settings.deadlineAt ? { deadlineAt: settings.deadlineAt } : {}) })
    setPreview(value)
  })
  const confirmRelease = () => run(async () => {
    if (!preview || preview.blocking.length) return
    const command = { action: 'confirm', requestId: preview.requestId, previewId: preview.previewId }
    let result: Publication | null
    try { result = await client.request<Publication>(command) }
    catch (reason) {
      result = await client.request<Publication | null>({ action: 'result', requestId: preview.requestId }).catch(() => null)
      if (!result) throw reason
    }
    if (!result?.releaseId || !result.taskId || !result.publishedAt) throw new Error('Incomplete publication receipt')
    onPublished(result, preview.fields)
  })
  const openHistorical = async (version: ReleaseVersion) => {
    if (!release || historyBusy) return
    setHistoryBusy(true); setHistoryError('')
    try {
      const value = await client.request<ReleaseDesignResult>({
        action: 'releaseDesign', taskId: release.taskId, releaseId: version.releaseId,
      })
      setHistorical(value)
      setHistoryOpen(false)
    } catch (reason) { setHistoryError(designError(reason)) }
    finally { setHistoryBusy(false) }
  }
  return <>
    {historical && <HistoricalDesign course={course} result={historical} onBack={() => setHistorical(null)} />}
    <div className="t-designer" aria-busy={locked} hidden={!!historical}>
    <DetailHead>
      <div className="t-designer-heading">
        <DetailBack label="返回任务列表" disabled={busy || uploadBusy} onClick={() => requestDesignExit(onBack)} />
        <div className="t-designer-title"><h2>{displayed.title.trim() || '未命名任务'}</h2>
          <span className={`t-state ${isPublished ? 't-state-done' : 't-state-draft'}`}>
            {isPublished ? '已发布' : differsFromPublished ? '更新草稿' : '草稿'}
          </span></div>
      </div>
      <div className="t-designer-actions">
        <span role="status" className={`t-designer-save-state${note ? ' is-saved' : ''}`}>{busy ? '正在提交…'
          : uploadBusy ? '正在上传材料…' : note || (readyAccepted ? `${readyAccepted} 处待保存` : dirty ? '有未保存的修改' : '')}</span>
        {initial.versions.length > 0 && <Button variant="outline" disabled={busy || uploadBusy}
          onClick={() => { setHistoryError(''); setHistoryOpen(true) }}>
          <Icon name="clock-circle" size={15} />发布历史</Button>}
        {!readOnly && (pendingChanges.length > 0 || readyAccepted > 0 || reviewChanges.some(item => hasUnsentComment(item.id))) &&
          <nav className="t-agent-review-summary" aria-label="备课建议">
            {pendingChanges.length > 0 && <div className="t-agent-review-navigation">
              <button type="button" className="t-design-inline-icon" aria-label="上一处改动" disabled={locked || !!pendingSave || pendingChanges.length === 1}
                onClick={() => nextReview(-1)}><Icon name="alt-arrow-down" size={14} className="t-review-prev-icon" /></button>
              <button type="button" className="t-review-position" title="定位改动" aria-label={`${pendingChanges.length} 处待审阅，定位改动`}
                disabled={locked || !!pendingSave} onClick={() => jumpReview(pendingChanges[Math.max(0, reviewPosition)]!.id)}>
                <Icon name="target" size={13} />{Math.max(1, reviewPosition + 1)}/{pendingChanges.length}</button>
              <button type="button" className="t-design-inline-icon" aria-label="下一处改动" disabled={locked || !!pendingSave}
                onClick={() => nextReview(1)}><Icon name="alt-arrow-down" size={14} /></button>
            </div>}
            <WorkspacePopover label="审阅操作" accessibleLabel="审阅操作" triggerClassName="t-review-menu" align="end" closeOnAction
              triggerContent={<Icon name="menu-dots" size={15} />}>
              {pendingChanges.length > 0 && <button type="button" className="ws-btn ghost" onClick={() => nextReview(1)}><IconText name="target" size={14}>定位待审阅改动</IconText></button>}
              <button type="button" className="ws-btn ghost" disabled={locked || !!pendingSave || !pendingChanges.some(item => !item.conflict)}
                onClick={() => changeReview({ ...review, ...Object.fromEntries(pendingChanges.filter(item => !item.conflict)
                  .map(item => [item.id, { ...review[item.id], decision: 'accept' as const }])) })}><IconText name="checklist" size={14}>全部保留</IconText></button>
              <button type="button" className="ws-btn ghost" disabled={!reviewChanges.some(item => review[item.id]?.comment?.trim())}
                onClick={() => openAssistant(`请根据我对备课建议 ${agentPrefill?.prefillId} 的批注给出新版建议。\n` + reviewChanges.flatMap(item =>
                  hasUnsentComment(item.id) ? [`${labels[item.field]}（${item.after.map(reviewValueText).join(' ').slice(0, 100)}）：${review[item.id].comment}`] : []).join('\n'))}><IconText name="chat-round-dots" size={14}>汇总未发送批注</IconText></button>
            </WorkspacePopover>
          </nav>}
        {!readOnly && <Button variant="outline" onClick={() => openAssistant()}><Icon name="chat-round-dots" size={15} />和 Agent 讨论</Button>}
        <Button variant="outline" disabled={!dirty || locked} aria-keyshortcuts="Meta+S Control+S" onClick={() => void saveDraft()}>
          {pendingSave ? '核对保存结果' : '保存草稿'}
        </Button>
        <Button ref={publishButtonRef} variant={isPublished ? 'outline' : 'primary'} disabled={locked}
          className={isPublished ? 't-published-action' : undefined} onClick={openPublish}>
          {isPublished ? <><Icon name="check-circle" size={15} />已发布</> : differsFromPublished ? '更新' : '发布任务'}
        </Button>
      </div>
    </DetailHead>
    {error && !publishOpen && <p role="alert" className="t-design-error">{error}</p>}
    <div className="t-designer-body">
      <fieldset disabled={locked || !!pendingSave} className="t-designer-main t-design-fields"
        onFocusCapture={event => {
          if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
            || event.target.closest('.t-review-comment-form')) return
          setFocusedManualField(event.target.closest<HTMLElement>('[data-review-edit-field]')?.dataset.reviewEditField as ReviewField | undefined)
        }}
        onBlurCapture={event => {
          if (event.relatedTarget instanceof HTMLElement && event.target.closest('[data-review-edit-field]')?.contains(event.relatedTarget)
            && event.relatedTarget.matches('input, textarea') && !event.relatedTarget.closest('.t-review-comment-form')) return
          setFocusedManualField(undefined)
        }}>
        <section className="t-editor-section">
          <header className="t-editor-section-head"><h3>基本信息</h3></header>
          <div className="t-field" id={`t-review-field-${designKey}-title`} data-review-edit-field="title" tabIndex={-1}>
            <div className="t-field-heading"><label htmlFor={`t-draft-title-${designKey}`}>任务标题</label><small>必填</small>{focusedManualField === 'title' && pendingChanges.some(item => item.field === 'title') && <small role="status">有待审阅改动</small>}{attachField('title')}</div>
            {inlineReview('title', <input id={`t-draft-title-${designKey}`} maxLength={300} value={displayed.title}
              onChange={event => editDisplayed({ title: event.target.value })} />)}
          </div>
          <div className="t-field" id={`t-review-field-${designKey}-summary`} data-review-edit-field="summary" tabIndex={-1}>
            <div className="t-field-heading"><label htmlFor={`t-draft-summary-${designKey}`}>任务内容</label><small>必填</small>{focusedManualField === 'summary' && pendingChanges.some(item => item.field === 'summary') && <small role="status">有待审阅改动</small>}{attachField('summary')}</div>
            {inlineReview('summary', <textarea id={`t-draft-summary-${designKey}`} rows={5} maxLength={4000}
              value={displayed.summary} placeholder="交代背景与目标：学生需要完成什么任务、解决什么问题。"
              onChange={event => editDisplayed({ summary: event.target.value })} />)}
          </div>
          <div className="t-field" id={`t-review-field-${designKey}-requirements`} data-review-edit-field="requirements" tabIndex={-1}>
            <div className="t-field-heading"><label htmlFor={`t-draft-requirements-${designKey}`}>任务要求</label><small>必填</small>{focusedManualField === 'requirements' && pendingChanges.some(item => item.field === 'requirements') && <small role="status">有待审阅改动</small>}{attachField('requirements')}</div>
            {inlineReview('requirements', <textarea id={`t-draft-requirements-${designKey}`} rows={4} maxLength={17000}
              value={displayed.requirements} placeholder="列出完成标准：步骤、约束、交付物和验收方式。"
              onChange={event => editDisplayed({ requirements: event.target.value })} />)}
          </div>
        </section>
        <section className="t-editor-section" id={`t-review-field-${designKey}-checklist`} data-review-edit-field="checklist" tabIndex={-1}>
          <header className="t-editor-section-head"><h3>学习清单</h3>{focusedManualField === 'checklist' && pendingChanges.some(item => item.field === 'checklist') && <small role="status">有待审阅改动</small>}{attachField('checklist')}</header>
          {inlineReview('checklist', <ChecklistEditor items={displayed.checklist} disabled={locked}
            onChange={checklist => editDisplayed({ checklist })} />)}
        </section>
        <DraftActivities course={course} client={client} tools={fields.activityTools ?? []} published={!!(release || draft?.baseReleaseId)} disabled={locked} onBusy={setUploadBusy}
          onChange={activityTools => updateDraft({ activityTools })}
          {...(onOpenComponentLibrary ? {
            onOpenComponentLibrary: () => {
              const taskId = draft?.taskId ?? release?.taskId
              onOpenComponentLibrary({
                ...(taskId ? { taskId } : {}),
                ...(draft?.draftId ? { draftId: draft.draftId } : {}),
                label: fields.title.trim() || '当前任务',
              })
            },
          } : {})}
          onPreview={() => {
            if (active.current || locked) return
            active.current = true; setBusy(true); setError('')
            void save().then(async fixed => {
              const { activityId } = await client.request<{ activityId: string }>({ action: 'tryActivities', draftId: fixed.draftId, revision: fixed.revision })
              location.assign('/?' + new URLSearchParams({ space: client.subject.spaceKey, activity: activityId, 'lesson-preview': '1' }))
            }).catch(reason => setError(designError(reason))).finally(() => { active.current = false; setBusy(false) })
          }} />
        <div id={`t-review-field-${designKey}-publicMaterials`} tabIndex={-1}>
        {inlineReview('publicMaterials', <DraftMaterials course={course} client={client} targetTaskId={draft?.taskId ?? release?.taskId ?? designKey} ensureDraft={ensureDraftId}
          materials={displayed.publicMaterials} disabled={busy || !!readOnly}
          onAppend={material => commitFields(current => ({
            ...current, publicMaterials: [...current.publicMaterials, material],
          }))}
          onBusy={setUploadBusy} onChange={materials => editDisplayed({ publicMaterials: materials })} />)}
        {acceptedAttachments.length > 0 && <ul className="t-accepted-materials">{acceptedAttachments.map(item =>
          <li key={item.id}>{item.attachment?.name} <small>待保存</small></li>)}</ul>}
        </div>
        {(['componentSource', 'assessment'] as const).map(field => displayedReview?.[field].changes.some(item =>
          !review[item.id]?.decision || review[item.id]?.decision === 'accept' && item.conflict) &&
          <div key={field} id={`t-review-field-${designKey}-${field}`} tabIndex={-1}>{inlineReview(field)}</div>)}
        <section className="t-editor-section" id={`t-review-field-${designKey}-helpPolicy`} data-review-edit-field="helpPolicy" tabIndex={-1}>
          <header className="t-editor-section-head"><h3>Agent 辅导规则</h3>{focusedManualField === 'helpPolicy' && pendingChanges.some(item => item.field === 'helpPolicy') && <small role="status">有待审阅改动</small>}</header>
          {inlineReview('helpPolicy', <>
          <div className="t-rule-row">
            <div className="t-rule-copy">
              <span className="t-rule-title">允许学生提问</span>
              <span className="t-tip" tabIndex={0} aria-label={questionRuleHelp} data-tip={questionRuleHelp}>
                <Icon name="info-circle" size={16} />
              </span>
            </div>
            <div className="t-rule-control">
              <span className="t-rule-state">{questionsAllowed ? '允许' : '关闭'}</span>
              <Toggle checked={questionsAllowed} label="允许学生提问" onChange={value => editDisplayed({
                helpPolicy: { ...displayed.helpPolicy, questions: value ? 'allowed' : 'disabled' },
              })} />
            </div>
          </div>
          <div className="t-rule-row">
            <div className="t-rule-copy">
              <span className="t-rule-title">允许 Agent 操作工作区</span>
              <span className="t-tip" tabIndex={0} aria-label={workspaceRuleHelp} data-tip={workspaceRuleHelp}>
                <Icon name="info-circle" size={16} />
              </span>
            </div>
            <div className="t-rule-control">
              <span className="t-rule-state">{workspaceOpsAllowed ? '允许' : '关闭'}</span>
              <Toggle checked={workspaceOpsAllowed} label="允许 Agent 操作工作区" onChange={value => editDisplayed({
                helpPolicy: { ...displayed.helpPolicy, workspaceOps: value ? 'allowed' : 'disabled' },
              })} />
            </div>
          </div>
          <div className="t-rule-row">
            <div className="t-rule-copy">
              <span className="t-rule-title">Agent 回答深度</span>
              <span className="t-tip" tabIndex={0} aria-label={answerRuleHelp} data-tip={answerRuleHelp}>
                <Icon name="info-circle" size={16} />
              </span>
            </div>
            <div className="t-rule-control">
              <SelectField className="t-rule-select" popupClassName="t-rule-select-popup" label="Agent 回答深度" value={answerDepth} options={answerLevelChoices}
                onChange={value => { if (isAnswerLevel(value)) updateDraft({
                  helpPolicy: { ...fields.helpPolicy, answers: value },
                }) }} />
            </div>
          </div>
          <div className="t-rule-fields">
            <label className="t-field"><span className="t-field-heading">补充规则</span>
              <textarea rows={3} maxLength={2000} value={displayed.helpPolicy.note ?? ''} placeholder="例如：先让学生说清思路，再给出提示。"
                onChange={event => editDisplayed({ helpPolicy: { ...displayed.helpPolicy, note: event.target.value } })} />
            </label>
          </div>
          </>)}
        </section>
      </fieldset>
      <aside className={`t-designer-rail${rail === 'assistant' ? ' t-designer-rail--assistant' : ''}`} aria-label="任务发布与备课">
        {!readOnly && assistantSlot && <SectionTabs className="t-designer-rail-tabs" ariaLabel="任务侧栏" activeId={rail}
          onActivate={id => { if (id === 'assistant') openAssistant(); else setRail('publish') }}
          items={[
            { id: 'publish', label: '发布准备', icon: <Icon name="readiness-ready" size={14} />, tabId: `t-rail-publish-${designKey}`, panelId: `t-rail-publish-panel-${designKey}` },
            { id: 'assistant', label: '备课助手', icon: <Icon name="chat-round-dots" size={14} />, tabId: `t-rail-assistant-${designKey}`, panelId: `t-rail-assistant-panel-${designKey}` },
          ]} actions={<div className="t-design-rail-actions">
            {rail === 'assistant' && <div ref={assistantHistorySlot} className="t-design-history-slot" />}
            {rail === 'assistant' && onExpandAssistant && <button type="button" className="t-design-rail-icon"
              aria-label="在工作区展开" data-tooltip="在工作区展开" onClick={onExpandAssistant}>
              <Icon name="workbench" size={16} />
            </button>}
          </div>} />}
        <div className="t-design-assistant" role={!readOnly && assistantSlot ? 'tabpanel' : undefined}
          id={`t-rail-assistant-panel-${designKey}`} aria-labelledby={`t-rail-assistant-${designKey}`}
          hidden={rail !== 'assistant'}>
          <div ref={rail === 'assistant' ? assistantSlot : undefined} className="t-design-assistant-chat" />
        </div>
        <section className={`t-readiness${ready ? ' is-ready' : ''}`} id={`t-rail-publish-panel-${designKey}`}
          role={!readOnly && assistantSlot ? 'tabpanel' : undefined}
          hidden={rail !== 'publish'}
          aria-labelledby={`t-${!readOnly && assistantSlot ? 'rail-publish' : 'readiness-title'}-${designKey}`}>
          <header>
            <div className="t-readiness-heading">
              <span className={`t-readiness-glyph${ready ? ' is-ready' : ''}`} aria-hidden="true">
                <Icon name={ready ? 'readiness-ready' : 'readiness-todo'} size={16} />
              </span>
              <h3 id={`t-readiness-title-${designKey}`}>发布准备</h3>
            </div>
            <span className="t-readiness-count" aria-hidden="true"><strong key={completedCount}>{completedCount}</strong><span> / {checks.length}</span></span>
          </header>
          <div className="t-readiness-meter" aria-hidden="true">
            {checks.map((check, index) => <span key={check.id} className={index < completedCount ? 'is-on' : ''} />)}
          </div>
          <span className="t-sr-only" role="status">已完成 {completedCount} 项，共 {checks.length} 项</span>
          <DesignChecklist checks={checks} onSelect={readOnly ? undefined : focusCheck} />
          {ready
            ? readOnly
              ? <p className="t-readiness-hint is-ready"><Icon name="check-circle" size={13} />内容已就绪</p>
              : <button type="button" className="t-readiness-go" disabled={locked} onClick={openPublish}>
                {release ? differsFromPublished ? '预览并更新' : '查看发布详情' : '预览并发布'}
                <Icon name="alt-arrow-right" size={12} />
              </button>
            : <p className="t-readiness-hint"><Icon name="publish-gate" size={13} />{readOnly ? '内容尚未完整' : completedCount === 0
              ? '完成后即可发布' : `还差${checks.filter(check => !check.done).map(check => `「${check.short}」`).join('')}`}</p>}
        </section>
        <section className={`t-release-record${release ? ' is-published' : ''}`} aria-labelledby={`t-record-title-${designKey}`} hidden={rail !== 'publish'}>
          <h4 className="t-record-kicker" id={`t-record-title-${designKey}`}><Icon name="release-record" size={12} />发布记录</h4>
          <div className="t-record-body">
            <div className="t-record-date">
              <span className="t-record-label">发布于</span>
              {release && stamp
                ? <time className="t-record-stamp" dateTime={release.publishedAt} aria-label={publishedText(release.publishedAt)}>
                  <strong>{stamp.day}</strong>
                  <span className="t-record-month">{stamp.year ? `${stamp.year}年` : ''}{stamp.month}</span>
                  <span className="t-record-time">{stamp.time}</span>
                </time>
                : <><span className="t-record-waiting">待发布</span>
                  <span className="t-record-empty">尚无记录</span></>}
            </div>
            <dl className="t-record-terms">
              <div><dt><Icon name="release-audience" size={12} />发放范围</dt><dd className={release ? undefined : 'is-pending'}>{release
                ? release.settings.scope === 'selected' ? `指定学生 · ${release.settings.studentIds?.length ?? 0} 人` : '本课程全部学生'
                : '发布时选择'}</dd></div>
              <div><dt><Icon name="release-deadline" size={12} />截止时间</dt><dd className={release ? undefined : 'is-pending'}>{release
                ? release.settings.deadlineAt ? publishedText(release.settings.deadlineAt) : '不设截止时间'
                : '发布时设置'}</dd></div>
            </dl>
          </div>
          <p className="t-record-course"><span className="t-record-course-label"><Icon name="release-course" size={12} />课程</span><span className="t-record-course-name">{course.name}</span></p>
        </section>
      </aside>
    </div>
    <Dialog.Root open={publishOpen} onOpenChange={open => { if (!busy) setPublishOpen(open) }}>
      <Dialog.Portal><Dialog.Overlay className="t-publish-overlay" />
        <Dialog.Content ref={attachPublishDialog} className="t-publish-dialog" onOpenAutoFocus={event => {
          event.preventDefault()
          cancelPublishRef.current?.focus()
        }}
          onCloseAutoFocus={event => { event.preventDefault(); publishButtonRef.current?.focus() }}>
          <div className="t-publish-head"><div>
            <Dialog.Title>{publishMode === 'details' ? '已发布' : publishMode === 'settings' ? '调整发布设置' : release ? '发布更新' : '发布任务'}</Dialog.Title>
            <Dialog.Description>{publishMode === 'details'
              ? '查看当前学生正在使用的发布版本。'
              : '核对任务内容、发放范围与截止时间后发布。'}</Dialog.Description></div>
            <Dialog.Close asChild><button type="button" className="t-icon-btn" disabled={busy} aria-label="关闭发布对话框"><Icon name="close" size={16} /></button></Dialog.Close>
          </div>
          {publishMode === 'details' && release ? <>
            <div className="t-publish-summary"><span><Icon name="check-circle" size={20} /></span><div>
              <strong>{release.fields.title}</strong><small>{course.name} · 发布于 {dateTimeText(release.publishedAt)}</small></div></div>
            <section className="t-release-preview" aria-label="已发布内容"><h3>学生当前看到</h3>
              <strong>{release.fields.title}</strong>
              <p>{release.fields.summary || '该版本没有保存任务内容。'}</p>
              {release.fields.requirements && <p>{release.fields.requirements}</p>}
              {!!release.fields.checklist.length && <ul>{release.fields.checklist.map(item =>
                <li key={item.itemId}>{item.text}</li>)}</ul>}
              {!!release.fields.publicMaterials.length && <p>公开材料：{release.fields.publicMaterials.map(item => item.title).join('、')}</p>}
              <ActivityOrder tools={release.fields.activityTools} />
            </section>
            <section className="t-release-status" aria-label="当前发布设置">
              <h3>发放设置</h3>
              <p>{release.settings.scope === 'selected'
                ? `指定学生 · ${release.settings.studentIds?.length ?? 0} 人` : '本课程全部学生'}</p>
              <p>{release.settings.deadlineAt ? `截止 ${dateTimeText(release.settings.deadlineAt)}` : '不设截止时间'}</p>
            </section>
            <div className="t-dialog-actions">
              <Dialog.Close asChild><Button ref={cancelPublishRef} variant="outline">返回编辑</Button></Dialog.Close>
              <Button variant="primary" onClick={() => { setPreview(null); setPublishMode('settings') }}>调整发布设置</Button>
            </div>
          </> : <>
            <div className="t-publish-summary"><Icon name="readiness-ready" size={20} /><div><strong>{fields.title || '未命名任务'}</strong><small>{course.name} · {objectiveCount} 项学习清单</small></div></div>
            <DesignChecklist checks={checks} />
            <fieldset className="t-scope" disabled={busy}><legend>发放范围</legend>
              <label><input type="radio" name={`scope-${designKey}`} checked={settings.scope === 'course'} onChange={() => changeSettings({ scope: 'course' })} /><span><strong>本课程全部学生</strong>{roster && <small>{roster.length} 人</small>}</span></label>
              <label><input type="radio" name={`scope-${designKey}`} checked={settings.scope === 'selected'} onChange={() => changeSettings({ scope: 'selected' })} /><span><strong>指定学生</strong><small>{settings.studentIds?.length ?? 0} 人已选</small></span></label>
            </fieldset>
            {settings.scope === 'selected' && <div className="t-publish-students">
              {rosterError ? <div role="alert">{rosterError}<Button variant="outline" onClick={() => setRosterAttempt(value => value + 1)}>重试读取名单</Button></div>
                : roster === null ? <p role="status">正在读取学生名单…</p> : <>
                  <label className="t-field"><span className="t-field-heading">搜索学生</span><input value={studentQuery} onChange={event => setStudentQuery(event.target.value)} /></label>
                  <div className="t-student-choices">{roster.filter(student => `${student.name} ${student.principalId}`.toLocaleLowerCase().includes(studentQuery.trim().toLocaleLowerCase())).map(student => <label key={student.principalId}>
                    <input type="checkbox" disabled={busy} checked={settings.studentIds?.includes(student.principalId) ?? false} onChange={event => changeSettings({ studentIds: event.target.checked
                      ? [...(settings.studentIds ?? []), student.principalId] : settings.studentIds?.filter(id => id !== student.principalId) })} />{student.name}
                  </label>)}</div>
                  {!roster.length && <p>课程中还没有学生。</p>}
                  {!!settings.studentIds?.some(id => !roster.some(student => student.principalId === id)) && <p role="alert">原发放范围中有学生已不在课程名单中。<Button variant="outline" onClick={() => changeSettings({ studentIds: settings.studentIds?.filter(id => roster.some(student => student.principalId === id)) })}>移除已离课学生</Button></p>}
                </>}
            </div>}
            <label className="t-field"><span className="t-field-heading">截止时间（可选）</span><input type="datetime-local" disabled={busy} value={localDate(settings.deadlineAt)} onChange={event => changeSettings({ deadlineAt: event.target.value ? new Date(event.target.value).toISOString() : undefined })} /></label>
            {preview && <section className="t-release-preview" aria-label="发布预览"><h3>学生将看到</h3>
              <strong>{preview.fields.title}</strong><p>{preview.fields.summary}</p>
              {preview.fields.requirements && <p>{preview.fields.requirements}</p>}
              <ul>{preview.fields.checklist?.map(item => <li key={item.itemId}>{item.text}</li>)}</ul>
              {!!preview.visibleMaterialTitles?.length && <p>公开材料：{preview.visibleMaterialTitles.join('、')}</p>}
              <ActivityOrder tools={preview.fields.activityTools} />
              {!!preview.componentPreparation?.length && <ul>
                {preview.componentPreparation.map((prep, index) => <li key={index}>{prep.detail}</li>)}
              </ul>}
              <p>{preview.scope === 'selected' ? `指定学生 · ${preview.studentIds?.length ?? settings.studentIds?.length ?? 0} 人` : '本课程全部学生'}{preview.deadlineAt ? ` · 截止 ${new Date(preview.deadlineAt).toLocaleString('zh-CN')}` : ' · 不设截止时间'}</p>
              {preview.blocking.map((message, index) => <p role="alert" className="t-design-error" key={index}>{message}</p>)}
            </section>}
            {error && <p role="alert" className="t-design-error">{error}</p>}
            <div className="t-dialog-actions"><Dialog.Close asChild><Button ref={cancelPublishRef} variant="outline" disabled={busy}>返回编辑</Button></Dialog.Close>
              {preview ? <Button variant="primary" disabled={busy || !!preview.blocking.length || !!readOnly} onClick={() => void confirmRelease()}>{busy ? '正在发布…' : '确认发布'}</Button>
                : <Button variant="primary" disabled={busy || !ready || !!readOnly || publishMode === 'settings' && !settingsChanged
                  || !selectedStudentsValid} onClick={() => void previewRelease()}>{busy ? '正在准备…' : '预览发布'}</Button>}
            </div>
          </>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    <Dialog.Root open={historyOpen} onOpenChange={setHistoryOpen}>
      <Dialog.Portal><Dialog.Overlay className="t-publish-overlay" />
        <Dialog.Content className="t-history-dialog" aria-describedby="t-history-description">
          <div className="t-publish-head"><div><Dialog.Title>发布历史</Dialog.Title>
            <Dialog.Description id="t-history-description">选择一个版本查看当时发布给学生的内容。</Dialog.Description></div>
            <Dialog.Close asChild><button type="button" className="t-icon-btn" aria-label="关闭发布历史"><Icon name="close" size={16} /></button></Dialog.Close>
          </div>
          <ol className="t-history-list">{initial.versions.map((version, index) => <li key={version.releaseId}>
            <button type="button" disabled={historyBusy} onClick={() => void openHistorical(version)}>
              <span className="t-history-version">
                <strong>{version.title}</strong>
                {version.isCurrent && <span className="t-state t-state-done">当前发布</span>}
              </span>
              <time dateTime={version.publishedAt}>{dateTimeText(version.publishedAt)}</time>
              <small>{index === 0 ? '最新版本' : `第 ${initial.versions.length - index} 个历史版本`}</small>
            </button>
          </li>)}</ol>
          {historyBusy && <p role="status">正在读取发布版本…</p>}
          {historyError && <p role="alert" className="t-design-error">{historyError}</p>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    </div>
    <UnsavedDesignDialog open={!!exitAsk} title={fields.title.trim() || '未命名任务'}
      busy={busy} error={exitError} onSave={() => void confirmSaveExit()}
      onDiscard={discardAndExit} onClose={() => { setExitAsk(null); setExitError('') }} />
  </>
}

function HistoricalDesign({ course, result, onBack }: {
  course: TeacherCourse; result: ReleaseDesignResult; onBack: () => void
}) {
  const { selected } = result
  const { fields, settings } = selected
  const questionsAllowed = fields.helpPolicy.questions !== 'disabled'
  const workspaceOpsAllowed = fields.helpPolicy.workspaceOps !== 'disabled'
  const answerDepth = answerLevel(fields.helpPolicy)
  return <div className="t-designer t-history-reader">
    <DetailHead>
      <div className="t-designer-heading">
        <DetailBack label="返回当前设计" onClick={onBack} />
        <div className="t-designer-title"><h2>{fields.title.trim() || '未命名任务'}</h2>
          <span className="t-state t-state-done">{selected.isCurrent ? '当前发布 · 只读' : '历史发布 · 只读'}</span></div>
      </div>
      <span className="t-history-published">发布于 {dateTimeText(selected.publishedAt)}</span>
    </DetailHead>
    <div className="t-designer-body">
      <div className="t-designer-main t-history-content">
        <section className="t-editor-section">
          <header className="t-editor-section-head"><h3>基本信息</h3></header>
          <div className="t-history-field"><span>任务标题</span><p>{fields.title}</p></div>
          <div className="t-history-field"><span>任务内容</span><p>{fields.summary || '该版本没有保存任务内容。'}</p></div>
          <div className="t-history-field"><span>任务要求</span><p>{fields.requirements || '该版本没有保存任务要求。'}</p></div>
        </section>
        <section className="t-editor-section">
          <header className="t-editor-section-head"><h3>学习清单</h3></header>
          {fields.checklist.length
            ? <ol className="t-history-checklist">{fields.checklist.map(item => <li key={item.itemId}>{item.text}</li>)}</ol>
            : <p className="t-history-empty">该版本没有学习清单。</p>}
        </section>
        <section className="t-editor-section">
          <header className="t-editor-section-head"><h3>学习材料</h3></header>
          {fields.publicMaterials.length
            ? <ul className="t-history-materials">{fields.publicMaterials.map((item, index) => <li key={index}>
              <Icon name={glyphOf(item)} size={16} />
              <span>{item.title}</span></li>)}</ul>
            : <p className="t-history-empty">该版本没有公开材料。</p>}
        </section>
        <section className="t-editor-section">
          <header className="t-editor-section-head"><h3>Agent 辅导规则</h3></header>
          <div className="t-history-field"><span>允许学生提问</span><p>{questionsAllowed ? '允许' : '关闭'}</p></div>
          <div className="t-history-field"><span>允许 Agent 操作工作区</span><p>{workspaceOpsAllowed ? '允许' : '关闭'}</p></div>
          <div className="t-history-field"><span>Agent 回答深度</span><p>{answerLevelText(answerDepth)}</p></div>
          <div className="t-history-field"><span>补充规则</span><p>{fields.helpPolicy.note || '未填写补充规则。'}</p></div>
        </section>
      </div>
      <aside className="t-designer-rail t-history-rail" aria-label="历史发布信息">
        <dl className="t-design-facts">
          <div><dt>所属课程</dt><dd>{course.name}</dd></div>
          <div><dt>发放范围</dt><dd>{settings.scope === 'selected'
            ? `指定学生 · ${settings.studentIds?.length ?? 0} 人` : '本课程全部学生'}</dd></div>
          <div><dt>截止时间</dt><dd>{settings.deadlineAt ? dateTimeText(settings.deadlineAt) : '不设截止时间'}</dd></div>
        </dl>
      </aside>
    </div>
  </div>
}
