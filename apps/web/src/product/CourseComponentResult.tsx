import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { componentImportSchema } from '@xunjie/contracts/components'
import { componentReturnPaths, componentStageViewSchema, courseBrowserReviewSchema, courseComponentReviewSchema } from '@xunjie/contracts/course-component-design'
import { Button } from '@xunjie/ui/foundation'
import { toast } from '@xunjie/ui/feedback'
import { z } from 'zod'
import './file-preview/file-preview.css'
import { AddActivityResult } from '../teacher-space/DraftActivities'
import { TeacherComponentLibraryClient, libraryError } from '../teacher-space/teacher-component-library'
import type { SessionSubject } from './agent-sessions'
import type { TaskDraft } from '../teacher-space/task-design'

const Preview = lazy(() => import('./file-preview/HtmlFilePreview').then(module => ({ default: module.HtmlFilePreview })))

type ResultProps = {
  result: Record<string, unknown>
  toolCallId: string
  onExpand(): void
  onTry?(bundle: z.infer<typeof componentImportSchema>, savedId?: string): void
  onRevise?(title: string): void
  reviseDisabled?: boolean
  task?: { subject: SessionSubject; courseId: string; onAdded(draft: TaskDraft): void }
  library?: { subject: SessionSubject; onOpenDesigner?(componentId: string): void }
}
export function CourseComponentStage({ result, toolCallId, onExpand, onContinue, disabled }: {
  result: Record<string, unknown>; toolCallId: string; onExpand(): void; onContinue?(title: string, stage: 'plan' | 'detail'): void; disabled: boolean
}) {
  const anchor = 'course-design-' + toolCallId
  const details = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    function reveal() {
      if (location.hash !== '#' + anchor || !details.current) return
      onExpand()
      details.current.open = true
      details.current.scrollIntoView({ block: 'center' })
    }
    reveal()
    window.addEventListener('hashchange', reveal)
    return () => window.removeEventListener('hashchange', reveal)
  }, [anchor, onExpand])
  const parsed = componentStageViewSchema.safeParse(result.view)
  if (!parsed.success) return null
  const view = parsed.data
  const constraints = view.stage === 'plan'
    ? view.plan.constraints ?? []
    : z.array(z.string().trim().min(1).max(400)).max(8).safeParse(result.constraints).data ?? []
  const returnPaths = componentReturnPaths.safeParse(result.returnPaths).data ?? []
  const title = view.stage === 'plan' ? view.plan.title : view.title
  return <details ref={details} className="course-component-review" id={anchor} onToggle={event => { if (event.currentTarget.open) onExpand() }}>
    <summary>{view.stage === 'plan' ? '已确认方案' : '详细设计'} · {title}
      {onContinue && <Button variant="outline" disabled={disabled} onClick={event => {
        event.preventDefault()
        event.stopPropagation()
        onContinue(title, view.stage)
      }}>{view.stage === 'plan' ? '继续此方案' : '继续此设计'}</Button>}
    </summary>
    {view.stage === 'plan' ? <dl>
      <dt>学习目标</dt><dd>{view.plan.goal}</dd><dt>学生操作</dt><dd>{view.plan.activity}</dd>
      <dt>反馈时机</dt><dd>{view.plan.feedback}</dd><dt>验收依据</dt><dd>{view.plan.evidence}</dd>
      {constraints.length > 0 && <><dt>必须保留</dt><dd><ol>{constraints.map((item, index) => <li key={index}>{item}</li>)}</ol></dd></>}
    </dl> : <>
      <p>{view.goal}</p><dl>
        <dt>课堂材料</dt><dd>{view.design.materials}</dd><dt>桌面布局</dt><dd>{view.design.layout}</dd>
        <dt>窄屏布局</dt><dd>{view.design.narrowLayout}</dd><dt>操作与反馈</dt><dd>{view.design.interaction}</dd>
        {view.direction && <><dt>视觉重点</dt><dd>{view.direction}</dd></>}
        {view.coverage && <><dt>学生操作验收</dt><dd>{[view.coverage.activity].flat().join('、')}</dd>
          <dt>反馈时机验收</dt><dd>{[view.coverage.feedback].flat().join('、')}</dd>
          <dt>达成依据验收</dt><dd>{[view.coverage.evidence].flat().join('、')}</dd></>}
        {returnPaths.length > 0 && <><dt>可逆操作验收</dt><dd>{returnPaths.map(path => path.promise + '（' + path.scenario + '）').join('、')}</dd></>}
        {constraints.length > 0 && <><dt>必须保留</dt><dd><ol>{constraints.map((item, index) => <li key={index}>{item}</li>)}</ol></dd></>}
      </dl><strong>验收情景</strong><ul>{view.scenarios.map(name => <li key={name}>{name}</li>)}</ul>
    </>}
  </details>
}

export function CourseComponentResult({ result, toolCallId, onExpand, onRevise, reviseDisabled, task, library, onTry }: ResultProps) {
  const anchor = 'course-component-' + toolCallId
  const preview = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(() => location.hash === '#' + anchor)
  const initialDraftId = (result.libraryDraft as { componentId?: string } | undefined)?.componentId
  const [savedComponentId, setSavedComponentId] = useState<string | null>(() =>
    z.uuid().safeParse(initialDraftId).data ?? null,
  )
  const [savingToLibrary, setSavingToLibrary] = useState(false)
  // The toolbar can be the last visible item above the floating composer.
  // Position the newly inserted canvas once, without following later chat polls.
  useLayoutEffect(() => {
    if (open) preview.current?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
  }, [open])
  useEffect(() => {
    function reveal() {
      if (location.hash !== '#' + anchor) return
      onExpand()
      setOpen(true)
      preview.current?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
    }
    reveal()
    window.addEventListener('hashchange', reveal)
    return () => window.removeEventListener('hashchange', reveal)
  }, [anchor, onExpand])
  // The parent keys completed results by tool call. Keep the same frame while the conversation polls.
  const [component] = useState(() => {
    const parsed = componentImportSchema.safeParse(result.bundle)
    if (!parsed.success || (parsed.data.manifest.formatVersion !== 1 && parsed.data.manifest.formatVersion !== 4)) return null
    const { title } = parsed.data.manifest
    try {
      const bytes = Uint8Array.from(atob(parsed.data.contentBase64), character => character.charCodeAt(0))
      const review = courseComponentReviewSchema.safeParse(result.review)
      const browser = courseBrowserReviewSchema.safeParse(result.browserReview)
      return { bundle: parsed.data, title, revisedFrom: z.uuid().safeParse(result.revisedFrom).data, designId: z.uuid().safeParse(result.designId).data, review: review.success ? review.data : undefined,
        browser: browser.success ? browser.data : undefined,
        file: { blob: new Blob([bytes], { type: 'text/html' }), name: title, mediaType: 'text/html' } }
    } catch { return null }
  })
  if (!component) return <p role="alert">无法读取这次制作的组件，请重新制作。</p>
  function download(format: 'html' | 'bundle') {
    if (!component) return
    const file = format === 'html' ? component.file.blob : new Blob([JSON.stringify(component.bundle)], { type: 'application/json' })
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = component.title + (format === 'html' ? '.html' : '.json')
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const review = component.review
  const browser = component.browser
  return <section id={anchor} aria-label={component.title}>
    <div className="course-component-actions">{onTry && <Button onClick={() => onTry(component.bundle, savedComponentId ?? undefined)}>在工作区试用这版</Button>}<Button variant="outline" aria-expanded={open} onClick={() => {
      if (!open) onExpand()
      setOpen(value => !value)
    }}>
      {open ? '收起预览' : '预览组件'} · {component.title}
    </Button>
    {browser && onRevise && <Button variant="outline" disabled={reviseDisabled} onClick={() => onRevise(component.title)}>修改这版</Button>}
    {browser && <Button variant="outline" onClick={() => download('html')}>下载 HTML</Button>}
    <Button variant="outline" onClick={() => download('bundle')}>导出组件包</Button>
    {library && (savedComponentId ? (
      library.onOpenDesigner ? (
        <Button variant="outline" onClick={() => library.onOpenDesigner?.(savedComponentId)}>在设计器打开</Button>
      ) : null
    ) : (
      <Button
        variant="outline"
        disabled={savingToLibrary}
        onClick={() => {
          if (savingToLibrary || !component) return
          setSavingToLibrary(true)
          const client = new TeacherComponentLibraryClient(library.subject)
          void client.importPackage({ bundle: component.bundle }).then(detail => {
            setSavedComponentId(detail.item.componentId)
            toast.success('已存入教师组件库。')
          }).catch(reason => {
            toast.error(libraryError(reason))
          }).finally(() => {
            setSavingToLibrary(false)
          })
        }}
      >
        {savingToLibrary ? '正在存入…' : '存入组件库'}
      </Button>
    ))}
    {task && <AddActivityResult {...task} bundle={component.bundle} />}
    {component.designId && <a href={'#course-design-' + component.designId}
      onClick={() => document.getElementById('course-design-' + component.designId)?.setAttribute('open', '')}>查看详细设计</a>}
    {component.revisedFrom && <a href={'#course-component-' + component.revisedFrom}>查看修改前的版本</a>}
    </div>
    {review && <details className="course-component-review"><summary>教学目标与样例校验</summary>
      <p>{review.goal}</p>
      <dl><dt>对照操作</dt><dd>{review.action}</dd>
        <dt>{review.observation}</dt><dd>{String(review.before)} → {String(review.after)}</dd>
        {review.layout && <><dt>画布布局</dt><dd>{review.layout.join(' → ')}</dd></>}
        {review.connections.length > 0 && <><dt>{review.layout ? '目标接线' : '样本接线'}</dt><dd>{review.connections.join('，')}</dd></>}
      </dl>
    </details>}
    {browser && <details className="course-component-review"><summary>浏览器实测 · {browser.cases.length} 个情景</summary>
      <p>{browser.goal}</p><p>Chrome · {browser.widths.join(' / ')} px</p>
      {!!browser.returnPaths?.length && <p>已实际操作并恢复原态：{browser.returnPaths.join('、')}。</p>}
      {browser.presentation && <><p>主要材料在两种宽度下横向完整。起步控件有可访问名称，按 Tab 可达，中心可点击。</p>
        <ul>{browser.presentation.map(item => <li key={item.width}>{item.width} px 下操作区为 {item.entryWidth} × {item.entryHeight} px。
          {item.contrastSamples ? '已测 ' + item.contrastSamples + ' 处纯色材料文字，最低对比度 ' + item.minContrast + ':1。' : '材料文字对比度需目视复核。'}</li>)}</ul></>}
      <ul>{browser.cases.map((item, index) => <li key={index}>{item.name} · {item.actions} 次操作
        {item.drags > 0 && (item.verifiedDrags === undefined ? '（含 ' + item.drags + ' 次拖拽）'
          : '（拖拽 ' + item.drags + ' 次，其中 ' + item.verifiedDrags + ' 次单独核实了结果变化）')}，{item.assertions} 项结果核对</li>)}</ul>
    </details>}
    {open && <div ref={preview} className={'course-component-preview' + (browser || review?.layout ? ' course-component-preview--canvas' : '')}><Suspense fallback={<p role="status">正在打开组件…</p>}>
      <Preview file={component.file} />
    </Suspense></div>}
  </section>
}
