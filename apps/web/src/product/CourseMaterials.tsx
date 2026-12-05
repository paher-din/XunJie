import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CourseActivityBinding, CourseMaterial } from '@xunjie/contracts/courses'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { questionReferenceSourceId, type QuestionReferenceSource } from '@xunjie/contracts/question-drafts'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { WorkspaceResourceLibrary } from '@xunjie/ui/workspace'
import { cacheableMaterial, materialCache } from '../component-preparation/materials'
import { locateDomRange, locateTextRange, useTextReferenceSource, useWorkspaceReferences, type LocateResult } from '../components/workspace/references'
import { renderedMarkdownRange, selectedMarkdownOffsets } from '@xunjie/ui/workspace/markdown-selection'
import { workspaceScope } from './learningTransport'
import { materialLinks } from './material-links'
import { FilePreview } from './file-preview/FilePreview'
import { highlightCode, type CodeLine } from './file-preview/code-highlight'
import { fileSizeLabel, fileTypeLabel, previewable, previewKind, type RelativePreviewAsset } from './file-preview/file-kind'
import { readCoursePreviewAssets } from './file-preview/course-preview-assets'
import { downloadPreviewFile } from './file-preview/native-open-client'
import { useDelayedFlag } from '../lib/useDelayedFlag'
import './course-material-reader.css'

const CourseMarkdown = lazy(() => import('./CourseMarkdown').catch(() => ({
  default: ({ text }: { text: string }) => <pre className="course-reader-plain">{text}</pre>,
})))
type CourseSource = Extract<QuestionReferenceSource, { kind: 'course-material' }>
export type CourseMaterialRange = { start: number; end: number; copy?: string }
type Reading = {
  scope: string
  material: CourseMaterial
  source: CourseSource
} & (
  | { state: 'loading' }
  | { state: 'ready'; file: Blob; text?: string; relativeAssets?: RelativePreviewAsset[] }
  | { state: 'error'; reason: string }
)

export { isCoursePdf } from './material-links'

function sourceOf(course: CourseActivityBinding, material: CourseMaterial): CourseSource {
  return {
    kind: 'course-material', courseId: course.courseId, taskId: course.taskId, releaseId: course.releaseId,
    contentDigest: course.contentDigest, materialId: material.materialId, materialSha256: material.sha256, mediaType: material.mediaType,
  }
}

function sameSource(left: CourseSource, right: CourseSource) {
  return left.courseId === right.courseId && left.taskId === right.taskId && left.releaseId === right.releaseId
    && left.contentDigest === right.contentDigest && left.materialId === right.materialId
    && left.materialSha256 === right.materialSha256 && left.mediaType === right.mediaType
}

export function courseMaterialOffsets(text: string, range: CourseMaterialRange) {
  const { start, end, copy } = range
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > text.length) return null
  if (copy === undefined || text.slice(start, end) === copy) return { start, end }
  // Older clients stripped the BOM. Only accept the shifted range if it reproduces the exact saved copy.
  if (text.startsWith('\uFEFF') && end < text.length && text.slice(start + 1, end + 1) === copy)
    return { start: start + 1, end: end + 1 }
  return null
}

export function useCourseMaterials({ activity, spaceKey, namespace, authorized, reveal }: {
  activity: LearningActivity
  spaceKey: string
  namespace: string
  authorized: boolean
  reveal: (isCurrent: () => boolean) => Promise<void>
}) {
  const course = activity.course
  const scope = JSON.stringify([workspaceScope(namespace, activity), spaceKey, course?.releaseId, course?.contentDigest])
  const references = useWorkspaceReferences()
  const [reading, setReading] = useState<Reading | null>(null)
  const currentReading = reading?.scope === scope ? reading : null
  const scroll = useRef<HTMLDivElement>(null)
  const sequence = useRef(0)
  const access = useRef({ scope, authorized })
  access.current = { scope, authorized }
  useEffect(() => () => { ++sequence.current }, [scope])

  async function show(materialId: string, position?: { range?: CourseMaterialRange }): Promise<LocateResult> {
    const material = course?.materials.find(item => item.materialId === materialId
      && (cacheableMaterial(item.mediaType) || previewable(item)))
    if (!course || !material) return { ok: false, reason: '这份材料当前无法读取。引用副本仍保留。' }
    const request = ++sequence.current
    const isCurrent = () => request === sequence.current && access.current.scope === scope
    const interrupted = { ok: false, reason: '已切换阅读位置。引用副本仍保留。' } as const
    const source = sourceOf(course, material)
    try { await reveal(isCurrent) }
    catch { return { ok: false, reason: '当前输入尚未保护，请保留页面后继续。' } }
    if (!isCurrent()) return interrupted

    const entry = { scope, material, source }
    let file: Blob
    let text: string | undefined
    let relativeAssets: RelativePreviewAsset[] | undefined
    if (currentReading?.state === 'ready' && sameSource(currentReading.source, source)) {
      file = currentReading.file
      text = currentReading.text
      relativeAssets = currentReading.relativeAssets
    }
    else {
      setReading({ ...entry, state: 'loading' })
      try {
        const textual = cacheableMaterial(material.mediaType)
        const [loaded, loadedText] = await Promise.all([
          authorized
            ? materialCache.blob(activity.identity, course, spaceKey, namespace, material)
            : materialCache.cachedBlob(material),
          authorized && textual
            ? materialCache.text(activity.identity, course, spaceKey, namespace, material)
            : Promise.resolve(undefined),
        ])
        if (!loaded) throw new Error('material-not-synced')
        file = loaded
        text = textual
          ? loadedText ?? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await loaded.arrayBuffer())
          : undefined
        if (previewKind(material.title, material.mediaType) === 'html') {
          relativeAssets = await readCoursePreviewAssets(material, course.materials, sibling => authorized
            ? materialCache.blob(activity.identity, course, spaceKey, namespace, sibling)
            : materialCache.cachedBlob(sibling))
        }
      }
      catch (cause) {
        if (!isCurrent()) return interrupted
        const reason = !authorized || (cause instanceof Error && cause.message === 'material-not-synced')
          ? '这份材料尚未同步到本机。登录学校后可继续打开。'
          : '暂时无法读取课程材料。请重试或检查学校登录。'
        setReading({ ...entry, state: 'error', reason })
        return { ok: false, reason }
      }
    }
    if (!isCurrent()) return interrupted
    setReading({ ...entry, state: 'ready', file, text, relativeAssets })
    if (!position) return { ok: true }

    if (text === undefined) return { ok: true }
    const range = position.range && courseMaterialOffsets(text, position.range)
    if (range === null) return { ok: false, reason: '原选段与材料内容不一致。引用副本仍保留。' }
    const sourceId = questionReferenceSourceId(source)
    for (let attempt = 0; attempt < 120 && isCurrent(); attempt++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      if (!isCurrent()) return interrupted
      const container = scroll.current
      const target = container?.querySelector<HTMLElement>('[data-course-material-body]')
      if (!target || target.dataset.courseMaterialBody !== sourceId) continue
      if (!range) { target.focus(); return { ok: true } }
      if (target.textContent === text && locateTextRange(target, range.start, range.end, container ?? undefined)) return { ok: true }
      if (!target.querySelector('.course-reader-markdown')) continue
      const rendered = renderedMarkdownRange(target, text, range.start, range.end)
      return rendered && locateDomRange(target, rendered, container ?? undefined)
        ? { ok: true } : { ok: false, reason: '原选段当前无法在预览中定位。引用副本仍保留。' }
    }
    return isCurrent() ? { ok: false, reason: '已读取原文，当前无法打开原选段。' } : interrupted
  }

  function locate(source: CourseSource, range?: CourseMaterialRange): Promise<LocateResult> {
    const item = course?.materials.find(material => material.materialId === source.materialId)
    if (!course || !item || !sameSource(sourceOf(course, item), source))
      return Promise.resolve({ ok: false, reason: '课程材料版本不一致。引用副本仍保留。' })
    return show(item.materialId, { range })
  }

  const latest = useRef(locate)
  latest.current = locate
  // The source can be located before any reader is open, including after a reload.
  const sourceIds = JSON.stringify([...new Set([
    ...(course ? course.materials.filter(item => cacheableMaterial(item.mediaType) || previewable(item))
      .map(item => questionReferenceSourceId(sourceOf(course, item))) : []),
    ...references.references.filter(reference => reference.source?.kind === 'course-material').map(reference => reference.sourceId),
  ])].sort())
  useEffect(() => {
    const unregister = (JSON.parse(sourceIds) as string[]).map(sourceId => references.register({
      sourceId,
      locate: reference => reference.source?.kind === 'course-material' && reference.kind === 'text'
        ? latest.current(reference.source, { ...reference.range, copy: reference.text })
        : { ok: false, reason: '原引用位置不可用。引用副本仍保留。' },
    }))
    return () => unregister.forEach(stop => stop())
  }, [sourceIds, references.register])

  return {
    reading: currentReading, scroll,
    open: (materialId: string) => show(materialId),
    close: () => { ++sequence.current; setReading(null) },
    retry: () => currentReading && show(currentReading.material.materialId),
    locate,
    locateResult: (materialId: string, range?: CourseMaterialRange) => show(materialId, { range }),
  }
}

function CourseMaterialBody({ reading }: { reading: Extract<Reading, { state: 'ready' }> }) {
  const file = useMemo(() => ({ blob: reading.file, name: reading.material.title, mediaType: reading.material.mediaType,
    path: reading.material.previewPath }), [reading.file, reading.material.title, reading.material.mediaType, reading.material.previewPath])
  const kind = previewKind(file.name, file.mediaType)
  const markdown = /\.(md|markdown)$/i.test(reading.material.title)
    || reading.material.mediaType.split(';', 1)[0].trim().toLowerCase() === 'text/markdown'
  const uriList = reading.material.mediaType.split(';', 1)[0].trim().toLowerCase() === 'text/uri-list'
  if (!markdown && !['text', 'unsupported'].includes(kind))
    return <div className="course-reader-file"><FilePreview file={file} relativeAssets={reading.relativeAssets}
      onDownload={() => downloadPreviewFile(file)} /></div>
  return <CourseMaterialText reading={reading} markdown={markdown} uriList={uriList} />
}

function CourseMaterialText({ reading, markdown, uriList }: {
  reading: Extract<Reading, { state: 'ready' }>; markdown: boolean; uriList: boolean
}) {
  const text = reading.text ?? ''
  const links = markdown ? [] : materialLinks(text, uriList)
  const sourceId = questionReferenceSourceId(reading.source)
  const body = useRef<HTMLDivElement>(null)
  useTextReferenceSource(body, sourceId, reading.material.title, text, reading.source, {
    registerSource: false, renderedOffsets: markdown ? selectedMarkdownOffsets : undefined,
  })
  return <>
    {links.length > 0 && <details className="course-reader-links">
      <summary>{uriList ? '打开附件链接' : '打开补学资料来源'}</summary>
      <ul>{links.map(link => <li key={link.href}><a href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a></li>)}</ul>
    </details>}
    <div className="course-reader-body" role="document" tabIndex={0} aria-label={reading.material.title}
      data-course-material-body={sourceId} ref={body}>
      {!text.trim() ? <p className="detail">这份材料没有正文。</p>
        : markdown ? <Suspense fallback={<p className="detail" role="status">正在排版…</p>}>
          <CourseMarkdown text={text} />
        </Suspense> : <HighlightedCourseText text={text} name={reading.material.title} mediaType={reading.material.mediaType} />}
    </div>
  </>
}

function HighlightedCourseText({ text, name, mediaType }: { text: string; name: string; mediaType: string }) {
  const [lines, setLines] = useState<CodeLine[] | null>(null)
  useEffect(() => {
    let live = true
    void highlightCode(text, name, mediaType).then(next => { if (live) setLines(next) })
    return () => { live = false }
  }, [mediaType, name, text])

  return <pre className="course-reader-plain course-reader-code">{lines
    ? lines.map(({ line, parts }, lineIndex) => {
      let offset = 0
      const content: ReactNode[] = []
      for (const part of parts) {
        if (part.start > offset) content.push(line.slice(offset, part.start))
        content.push(<span key={part.start} className={`ast-token-${part.type}`}>{line.slice(part.start, part.end)}</span>)
        offset = part.end
      }
      if (offset < line.length) content.push(line.slice(offset))
      return <Fragment key={lineIndex}>{content.length ? content : ' '}{lineIndex < lines.length - 1 ? '\n' : null}</Fragment>
    })
    : text}</pre>
}

function CourseMaterialPending() {
  const visible = useDelayedFlag(true)
  return <div className="file-preview-loading" aria-busy="true">
    {visible && <div className="file-preview-skeleton" role="status" aria-label="正在准备任务材料">
      {Array.from({ length: 9 }, (_, index) => <span key={index} className={index % 4 === 3 ? 'short' : undefined} />)}
    </div>}
  </div>
}

export function CourseMaterialReader({ reader, library, title }: {
  reader: ReturnType<typeof useCourseMaterials>; library: ReactNode; title: string
}) {
  const { reading } = reader
  // 换材料时在绘制前归零：旧正文不会先跳到顶部再被换掉。同一份材料里的引用定位不归零，
  // 由 locate 自己把目标段落滚进视野。
  useLayoutEffect(() => {
    const node = reader.scroll.current
    if (node) node.scrollTop = 0
  }, [reader.scroll, reading?.material.materialId])
  if (!reading) return <WorkspaceResourceLibrary title={title}>{library}</WorkspaceResourceLibrary>
  return <section className="course-reader" aria-label="任务材料阅读">
    <header className="course-reader-header">
      <button type="button" className="course-reader-back" onClick={reader.close}>
        <Icon name="alt-arrow-left" size={14} />返回资料
      </button>
      <div className="course-reader-heading">
        <h2>{reading.material.title}</h2>
        <p>{fileTypeLabel(reading.material.title, reading.material.mediaType)} · {fileSizeLabel(reading.material.byteLength)}</p>
      </div>
    </header>
    <div className="course-reader-scroll" ref={reader.scroll}>
      {reading.state === 'loading' ? <CourseMaterialPending />
        : reading.state === 'error' ? <div className="course-reader-error">
          <p role="alert">{reading.reason}</p>
          <Button type="button" variant="outline" onClick={() => void reader.retry()}>重新读取</Button>
        </div>
        : <CourseMaterialBody reading={reading} />}
    </div>
  </section>
}
