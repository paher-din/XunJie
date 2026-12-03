import type { ReactNode } from 'react'
import type { CourseMaterial, CourseRelease } from '@xunjie/contracts/courses'
import { Button } from '@xunjie/ui/foundation'
import { IconText } from '@xunjie/ui/icons'
import { WorkspaceResourceList, WorkspaceResourceRow } from '@xunjie/ui/workspace'
import { previewable } from './file-preview/file-kind'
import { courseChecklist, type CourseInstructionsContent } from './course-content'

export { WorkspaceTaskIntro } from '@xunjie/ui/workspace'
export type MaterialLocation = { releaseId: string; materialId: string }

const formatBytes = (value: number) => value < 1024 ? `${value} B` : value < 1024 * 1024 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1024 / 1024).toFixed(1)} MB`

export function CourseTools({ capabilities, components }: Pick<CourseRelease, 'capabilities' | 'components'>) {
  if (capabilities.length === 0) return null
  return <details className="capability-note"><summary>课程工具详情</summary>
    <ul className="course-tool-list">{capabilities.map((item, index) => {
      const bindings = item.kind === 'component' ? (components ?? []).filter(binding =>
        binding.definition.manifest.componentId === item.objectId && binding.definition.manifest.version === item.version) : []
      const names = [...new Set(bindings.map(binding => binding.configuration.title.trim() || binding.definition.manifest.title))]
      const title = names.join('、') || (item.kind === 'component' ? '学习工具' : '运行工具')
      const isAlu = bindings.some(binding => binding.definition.manifest.formatVersion === 3
        && binding.definition.manifest.runtime.adapterId === 'icarus-alu')
      const description = isAlu ? '用于观察运算结果和检查你的 ALU 实现。'
        : item.kind === 'executor' ? '用于执行本课程中的程序或检查任务。'
        : bindings.length > 0 ? '用于本课程的交互学习活动。' : '课程未提供工具名称，使用方式请查看任务要求。'
      return <li key={`${item.kind}:${item.objectId}:${item.version}:${index}`}>
        <strong className="course-tool-name">{title}</strong>
        <p className="course-tool-description">{description}{bindings.length > 0 && '使用说明和运行状态见学习工作区。'}</p>
        <details className="course-tool-technical"><summary>技术信息</summary>
          <dl>
            <div><dt>类型</dt><dd>{item.kind === 'component' ? '课程组件' : '运行工具'}</dd></div>
            <div><dt>版本</dt><dd>第 {item.version} 版</dd></div>
            <div><dt>内部编号</dt><dd><code>{item.objectId}</code></dd></div>
          </dl>
        </details>
      </li>
    })}</ul>
  </details>
}

export function CourseInstructions({ content, busy, requirementsContent, objectiveProgress }: {
  content: CourseInstructionsContent; busy: boolean
  requirementsContent?: ReactNode
  objectiveProgress?: { completed: readonly number[]; onChange?: (index: number, completed: boolean) => void }
}) {
  const checklist = courseChecklist(content)
  const modern = content.taskContent !== undefined || content.checklist !== undefined
  const completed = objectiveProgress
    ? new Set(objectiveProgress.completed.filter(index => Number.isInteger(index) && index >= 0 && index < checklist.length))
    : null
  return <div className="course-content-main">
    {content.taskContent !== undefined && <section className="course-content-section"><h3>学习内容</h3>
      <p className="preserve-lines">{content.taskContent}</p>
    </section>}
    <section className="course-content-section"><h3>任务要求</h3>
      {requirementsContent ?? <p className="preserve-lines">{content.requirements}</p>}
    </section>
    {checklist.length > 0 && <section className="course-content-section">
      {completed ? <div className="course-section-head">
        <h3>{modern ? '学习清单' : '学习目标'}</h3>
        <span className="course-checklist-count" role="status"
          data-complete={completed.size === checklist.length ? 'true' : undefined}>
          <strong aria-hidden="true">{completed.size}</strong><span aria-hidden="true">/{checklist.length}</span>
          <span className="course-sr-only">已完成 {completed.size} 项，共 {checklist.length} 项</span>
        </span>
      </div> : <h3>{modern ? '学习清单' : '学习目标'}</h3>}
      {completed && <div className="course-checklist-track" aria-hidden="true">{checklist.map((item, index) =>
        <span key={item.itemId} data-done={completed.has(index) ? 'true' : undefined} />)}</div>}
      <ul className={objectiveProgress ? 'course-points course-objectives is-interactive' : 'course-points'}>
        {checklist.map((item, index) => <li key={item.itemId} data-done={completed?.has(index) ? 'true' : undefined}>
          {objectiveProgress ? <label data-disabled={!objectiveProgress.onChange ? 'true' : undefined}>
            <input type="checkbox" checked={completed?.has(index) ?? false} disabled={!objectiveProgress.onChange}
              aria-disabled={busy || undefined} onChange={event => {
                if (!busy) objectiveProgress.onChange?.(index, event.currentTarget.checked)
              }} />
            <span className="course-check" aria-hidden="true" />
            <span className="course-check-text">{item.text}</span>
          </label> : item.text}
        </li>)}
      </ul>
    </section>}
  </div>
}

export function CourseResources({ content, busy, onOpenMaterial, onDownload, readingMaterial, showMaterialsHeading = true, query = '' }: {
  content: Pick<CourseRelease, 'releaseId' | 'materials' | 'starterWorks'>
  busy: boolean; onOpenMaterial?: (materialId: string) => void; onDownload: (item: CourseMaterial) => void
  readingMaterial: MaterialLocation | null; showMaterialsHeading?: boolean; query?: string
}) {
  const term = query.trim().toLocaleLowerCase()
  const materials = term ? content.materials.filter(item => item.title.toLocaleLowerCase().includes(term)) : content.materials
  return <div className="course-content-resources">
    <section className="course-content-section" aria-label={showMaterialsHeading ? undefined : '学习材料'}>
      {showMaterialsHeading && <h3>学习材料</h3>}
      {content.materials.length === 0 ? <p className="detail">这个版本没有开放材料。</p>
        : materials.length === 0 ? <p className="detail">没有匹配的材料。</p>
        : <WorkspaceResourceList>{materials.map(item => {
          const reading = readingMaterial?.releaseId === content.releaseId && readingMaterial.materialId === item.materialId
          const canRead = onOpenMaterial && previewable(item)
          return <WorkspaceResourceRow key={item.materialId} name={item.title} disabled={busy}
            onOpen={canRead ? () => onOpenMaterial(item.materialId) : undefined}
            actions={<div className="material-action" data-reading={reading} aria-live="polite">
              <span className="detail material-size">{formatBytes(item.byteLength)}</span>
              <span className="material-download">
                <Button className="material-download-trigger" type="button" variant="outline" disabled={busy}
                  aria-label={`下载 ${item.title}`} aria-disabled={reading || undefined} aria-busy={reading || undefined}
                  onClick={() => { if (!reading) onDownload(item) }}>
                  {reading ? '读取中…' : <IconText name="download-minimalistic">下载</IconText>}
                </Button>
              </span>
            </div>} />
        })}</WorkspaceResourceList>}
    </section>
    {content.starterWorks.length > 0 && <section className="course-content-section"><h3>起始作品</h3>
      <ul className="course-points">{content.starterWorks.map(work => <li key={work.workId}>
        <strong>{work.title}</strong>{work.description ? ` · ${work.description}` : ''}</li>)}</ul>
    </section>}
  </div>
}
