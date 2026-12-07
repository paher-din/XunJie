import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { teacherComponentPackageSchema, type TeacherActivityTool } from '@xunjie/contracts/teacher-agent'
import type { ComponentImport } from '@xunjie/contracts/components'
import type { TeacherComponentItem } from '@xunjie/contracts/teacher-component-library'
import type { SessionSubject } from '../product/agent-sessions'
import { designError, emptyDraftFields, TaskDesignClient, type ReleaseDesignResult, type TaskDraft } from './task-design'
import { readTaskList } from './task-design-cache'
import { latestReleaseOf, type TeacherCourse } from './data'
import { TeacherComponentLibraryClient, libraryError } from './teacher-component-library'
import './draft-activities.css'

export function ActivityOrder({ tools }: { tools?: TeacherActivityTool[] }) {
  if (!tools?.length) return null
  return <p>课堂活动　{tools.map((tool, index) => (index ? tool.placement === 'companion' ? ' ＋ ' : ' → ' : '') + tool.title).join('')}</p>
}

async function storeTool(client: TaskDesignClient, bundle: ComponentImport): Promise<TeacherActivityTool> {
  const ref = await client.request<Pick<TeacherActivityTool, 'componentId' | 'version' | 'sha256'>>({ action: 'storeActivityComponent', bundle })
  return { ...ref, key: 'tool-' + crypto.randomUUID(), title: bundle.manifest.title, placement: 'step' }
}

export function AddActivityResult({ subject, courseId, bundle, onAdded }: {
  subject: SessionSubject; courseId: string; bundle: ComponentImport; onAdded(draft: TaskDraft): void
}) {
  const client = useMemo(() => new TaskDesignClient(subject, courseId), [subject, courseId])
  const [drafts, setDrafts] = useState<TaskDraft[] | null>(null)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function open() {
    setBusy(true); setError('')
    try { const choices = await readTaskList(subject, courseId, client, 0); setDrafts(choices); setSelected(choices[0]?.draftId ?? '') }
    catch (reason) { setError(designError(reason)) } finally { setBusy(false) }
  }
  async function add() {
    setBusy(true); setError('')
    try {
      const draft = selected ? await client.request<TaskDraft>({ action: 'read', draftId: selected }) : null
      const fields = draft?.fields ?? { ...emptyDraftFields(), title: bundle.manifest.title }
      const tools = fields.activityTools ?? []
      if (draft && tools.some(tool => tool.componentId === bundle.manifest.componentId && tool.version === bundle.manifest.version
        && tool.sha256 === bundle.manifest.entry.sha256)) { onAdded(draft); return }
      if (tools.length >= 8) { setError('任务已选满 8 个组件。'); return }
      const tool = await storeTool(client, bundle)
      const next = { ...fields, activityTools: [...tools, tool] }
      const saved = await client.mutate<TaskDraft>(draft ? { action: 'save', draftId: draft.draftId, revision: draft.revision, fields: next }
        : { action: 'create', fields: next })
      setDrafts(null); onAdded(saved)
    } catch (reason) { setError(designError(reason)) } finally { setBusy(false) }
  }
  return <><Button variant="outline" disabled={busy} onClick={() => drafts ? setDrafts(null) : void open()}>加入任务</Button>
    {drafts && <div className="t-activity-picker"><label>任务草稿 <select value={selected} onChange={event => setSelected(event.target.value)}>
      {drafts.map(draft => <option key={draft.draftId} value={draft.draftId}>{draft.fields.title || '未命名任务'}</option>)}
      <option value="">新建任务草稿</option></select></label><Button variant="primary" disabled={busy} onClick={() => void add()}>加入并打开</Button></div>}
    {error && <span role="alert">{error}</span>}</>
}

function TaskActivityPicker({ course, client, disabled, choose }: {
  course: TeacherCourse; client: TaskDesignClient; disabled: boolean; choose(tool: TeacherActivityTool): void
}) {
  const [drafts, setDrafts] = useState<TaskDraft[]>([])
  const [source, setSource] = useState('')
  const [available, setAvailable] = useState<TeacherActivityTool[] | null>(null)
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const sources = useMemo(() => [
    ...drafts.filter(draft => draft.fields.activityTools?.length).map(draft => ({ id: draft.draftId, label: draft.fields.title || '未命名任务',
      tools: draft.fields.activityTools, releaseId: undefined })),
    ...course.tasks.flatMap(task => { const release = latestReleaseOf(task); return release
      ? [{ id: task.taskId, label: task.title, tools: undefined, releaseId: release.releaseId }] : [] }),
  ], [drafts, course.tasks])
  useEffect(() => {
    let live = true
    void readTaskList(client.subject, course.courseId, client).then(items => { if (live) setDrafts(items) })
      .catch(reason => { if (live) setError(designError(reason)) })
    return () => { live = false }
  }, [client, course.courseId])
  useEffect(() => {
    let live = true
    const choice = sources.find(item => (item.releaseId ?? item.id) === source)
    setAvailable(null); setSelected('')
    if (choice) {
      const load = choice.releaseId ? client.request<ReleaseDesignResult>({ action: 'releaseDesign', taskId: choice.id, releaseId: choice.releaseId })
        .then(value => value.selected.fields.activityTools ?? []) : Promise.resolve(choice.tools ?? [])
      void load.then(items => { if (live) { setAvailable(items); setSelected(items[0]?.key ?? '') } })
        .catch(reason => { if (live) setError(designError(reason)) })
    }
    return () => { live = false }
  }, [client, sources, source])
  return <div className="t-activity-picker">
    <label>来源任务 <select aria-label="来源任务" value={source} disabled={disabled} onChange={event => { setError(''); setSource(event.target.value) }}>
      <option value="">请选择任务</option>{sources.map(item => <option key={item.releaseId ?? item.id} value={item.releaseId ?? item.id}>
        {item.label}{item.releaseId ? ' · 已发布' : ' · 草稿'}</option>)}</select></label>
    {source && available === null && !error && <span role="status">正在读取组件…</span>}
    {available?.length === 0 && <span role="status">此任务没有可单独选用的课堂组件。</span>}
    {!!available?.length && <><label>课堂组件 <select aria-label="课堂组件" disabled={disabled} value={selected} onChange={event => setSelected(event.target.value)}>
      {available.map(tool => <option key={tool.key} value={tool.key}>{tool.title}</option>)}</select></label>
      <Button variant="primary" disabled={disabled || !selected} onClick={() => { const tool = available.find(item => item.key === selected); if (tool) choose(tool) }}>添加所选组件</Button></>}
    {error && <span role="alert">{error}</span>}
  </div>
}

function LibraryActivityPicker({ subject, disabled, defaultPlacement, choose }: {
  subject: SessionSubject; disabled: boolean; defaultPlacement: TeacherActivityTool['placement']; choose(tool: TeacherActivityTool): void
}) {
  const libClient = useMemo(() => new TeacherComponentLibraryClient(subject), [subject])
  const [items, setItems] = useState<TeacherComponentItem[] | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    void libClient.list({ status: 'active' }).then(res => {
      if (!live) return
      const active = res.items.filter(item => item.latestVersion !== null && item.versions.length > 0)
      setItems(active)
      setSelectedId(active[0]?.componentId ?? '')
    }).catch(reason => {
      if (live) setError(libraryError(reason))
    })
    return () => { live = false }
  }, [libClient])

  const selected = items?.find(item => item.componentId === selectedId)
  const latest = selected?.versions.find(v => v.version === selected.latestVersion) ?? selected?.versions[0]

  return <div className="t-activity-picker">
    {items === null && !error && <span role="status">正在读取教师组件库…</span>}
    {items?.length === 0 && <span role="status">组件库尚无已发布的可用版本，可先前往「组件库」创建并发布。</span>}
    {!!items?.length && <>
      <label>组件库可用版本 <select aria-label="组件库可用版本" disabled={disabled} value={selectedId} onChange={e => setSelectedId(e.target.value)}>
        {items.map(item => <option key={item.componentId} value={item.componentId}>
          {item.title}（{item.capabilityLevel} · v{item.latestVersion}）
        </option>)}
      </select></label>
      <Button
        variant="primary"
        disabled={disabled || !selected || !latest}
        onClick={() => {
          if (!selected || !latest) return
          choose({
            key: 'tool-' + crypto.randomUUID(),
            title: selected.title,
            placement: defaultPlacement,
            componentId: selected.componentId,
            version: latest.version,
            sha256: latest.entrySha256,
            sourceKind: 'library',
            formatVersion: latest.formatVersion,
            materialIds: [],
          })
        }}
      >
        装配所选组件
      </Button>
    </>}
    {error && <span role="alert">{error}</span>}
  </div>
}

export function DraftActivities({ course, client, tools, disabled, onChange, onPreview, onBusy, onOpenComponentLibrary }: {
  course: TeacherCourse; client: TaskDesignClient; tools: TeacherActivityTool[]; disabled: boolean; onChange(value: TeacherActivityTool[]): void
  onPreview(): void; onBusy(value: boolean): void; onOpenComponentLibrary?(): void
}) {
  const file = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [picking, setPicking] = useState<'none' | 'task' | 'library'>('none')
  async function copy(tool: TeacherActivityTool) {
    setError(''); onBusy(true)
    try {
      const bundle = await client.request<ComponentImport>({ action: 'readActivityComponent', tool })
      update([...tools, { ...await storeTool(client, bundle), title: tool.title }]); setPicking('none')
    } catch (reason) { setError(designError(reason)) } finally { onBusy(false) }
  }
  function update(items: TeacherActivityTool[]) {
    onChange(items.map((tool, index) => index === 0 && tool.placement !== 'step' ? { ...tool, placement: 'step' } : tool))
  }
  function move(index: number, direction: number) {
    const items = [...tools]
    items.splice(index + direction, 0, items.splice(index, 1)[0])
    update(items)
  }
  async function add(input: File) {
    setError(''); onBusy(true)
    try {
      if (input.size > 16000000) { setError('组件包过大。'); return }
      const bundle = teacherComponentPackageSchema.safeParse(JSON.parse(await input.text()))
      if (!bundle.success) { setError('请选择有效的课程组件包 JSON（支持 v1–v4）。'); return }
      update([...tools, await storeTool(client, bundle.data)])
    } catch (reason) { setError(reason instanceof SyntaxError ? '文件不是有效的 JSON 组件包。' : designError(reason)) }
    finally { onBusy(false) }
  }
  return <section className="t-editor-section"><header className="t-editor-section-head"><h3>课堂活动</h3></header>
    {tools.length > 0 && <ol className="t-activity-list">{tools.map((tool, index) => <li key={tool.key}>
      <strong>{tool.title}</strong>
      <select aria-label={tool.title + '的呈现方式'} disabled={disabled || index === 0} value={tool.placement}
        onChange={event => update(tools.map((item, i) => i === index ? { ...item, placement: event.target.value as TeacherActivityTool['placement'] } : item))}>
        <option value="step">独立步骤</option><option value="companion">与上一步一起看</option>
      </select>
      <div className="t-activity-controls">
        <Button variant="outline" aria-label={'上移' + tool.title} disabled={disabled || index === 0} onClick={() => move(index, -1)}>上移</Button>
        <Button variant="outline" aria-label={'下移' + tool.title} disabled={disabled || index === tools.length - 1} onClick={() => move(index, 1)}>下移</Button>
        <Button variant="outline" aria-label={'移除' + tool.title} disabled={disabled} onClick={() => update(tools.filter((_, i) => i !== index))}>移除</Button>
      </div></li>)}</ol>}
    <div className="t-activity-controls"><input type="file" hidden accept=".json,application/json" ref={file}
      onChange={event => { const chosen = event.target.files?.[0]; event.target.value = ''; if (chosen) void add(chosen) }} />
      <Button variant="outline" disabled={disabled || tools.length >= 8} aria-expanded={picking === 'library'} onClick={() => setPicking(value => value === 'library' ? 'none' : 'library')}>从组件库装配</Button>
      <Button variant="outline" disabled={disabled || tools.length >= 8} aria-expanded={picking === 'task'} onClick={() => setPicking(value => value === 'task' ? 'none' : 'task')}>从已有任务选择</Button>
      <Button variant="outline" disabled={disabled || tools.length >= 8} onClick={() => file.current?.click()}>导入组件包</Button>
      {onOpenComponentLibrary && <Button variant="outline" disabled={disabled} onClick={onOpenComponentLibrary}>去组件库新建 / 微调</Button>}
      {tools.length > 0 && <Button variant="outline" disabled={disabled} onClick={onPreview}>学生视角试玩</Button>}</div>
    {picking === 'library' && <LibraryActivityPicker subject={client.subject} disabled={disabled || tools.length >= 8} defaultPlacement={tools.length === 0 ? 'step' : 'companion'} choose={tool => { update([...tools, tool]); setPicking('none') }} />}
    {picking === 'task' && <TaskActivityPicker course={course} client={client} disabled={disabled || tools.length >= 8} choose={tool => void copy(tool)} />}
    {error && <p role="alert">{error}</p>}
  </section>
}
