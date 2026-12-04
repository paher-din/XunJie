import type { ReactNode } from 'react'
import type { CourseMaterial, CourseRelease } from '@xunjie/contracts/courses'
import { Icon } from '@xunjie/ui/icons'
import {
  WorkspaceResourceEmpty, WorkspaceResourceLibrary, WorkspaceResourceList, WorkspaceResourceRow,
} from '@xunjie/ui/workspace'
import { fileSizeLabel, fileTypeLabel, previewable } from './file-preview/file-kind'
import { courseChecklist, type CourseInstructionsContent } from './course-content'

export { WorkspaceTaskIntro } from '@xunjie/ui/workspace'
export type MaterialLocation = { releaseId: string; materialId: string }

export function CourseTools({ capabilities, components }: Pick<CourseRelease, 'capabilities' | 'components'>) {
  if (capabilities.length === 0) return null
  return <details className="capability-note"><summary>
    <span className="capability-note-chevron" aria-hidden="true"><Icon name="alt-arrow-right" size={14} /></span>
    <span className="capability-note-title">课程工具</span>
    <span className="capability-note-count">{capabilities.length} 项</span>
  </summary>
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

export function CourseInstructions({ content, taskSummary, busy, requirementsContent, objectiveProgress }: {
  content: CourseInstructionsContent; taskSummary?: string; busy: boolean
  requirementsContent?: ReactNode
  objectiveProgress?: { completed: readonly number[]; onChange?: (index: number, completed: boolean) => void }
}) {
  const checklist = courseChecklist(content)
  const completed = objectiveProgress
    ? new Set(objectiveProgress.completed.filter(index => Number.isInteger(index) && index >= 0 && index < checklist.length))
    : null
  return <div className="course-content-main">
    <section className="course-content-section"><h3>任务内容</h3>
      <p className="preserve-lines">{content.taskContent ?? taskSummary}</p>
    </section>
    <section className="course-content-section"><h3>任务要求</h3>
      {requirementsContent ?? <p className="preserve-lines">{content.requirements}</p>}
    </section>
    <section className="course-content-section">
      {completed && checklist.length > 0 ? <div className="course-section-head">
        <h3>学习清单</h3>
        <span className="course-checklist-count" role="status"
          data-complete={completed.size === checklist.length ? 'true' : undefined}>
          <strong aria-hidden="true">{completed.size}</strong><span aria-hidden="true">/{checklist.length}</span>
          <span className="course-sr-only">已完成 {completed.size} 项，共 {checklist.length} 项</span>
        </span>
      </div> : <h3>学习清单</h3>}
      {completed && checklist.length > 0 && <div className="course-checklist-track" aria-hidden="true">{checklist.map((item, index) =>
        <span key={item.itemId} data-done={completed.has(index) ? 'true' : undefined} />)}</div>}
      {checklist.length > 0 ? <ul className={objectiveProgress ? 'course-points course-objectives is-interactive' : 'course-points'}>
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
      </ul> : <p className="detail">这个任务没有清单项。</p>}
    </section>
  </div>
}

export function CourseResources({ content, busy, onOpenMaterial, onDownload, readingMaterial, showMaterialsHeading = true, query = '' }: {
  content: Pick<CourseRelease, 'releaseId' | 'materials' | 'starterWorks'>
  busy: boolean; onOpenMaterial?: (materialId: string) => void; onDownload: (item: CourseMaterial) => void
  readingMaterial: MaterialLocation | null; showMaterialsHeading?: boolean; query?: string
}) {
  const term = query.trim().toLocaleLowerCase()
  const materials = term ? content.materials.filter(item => item.title.toLocaleLowerCase().includes(term)) : content.materials
  const totalBytes = content.materials.reduce((total, item) => total + item.byteLength, 0)
  const description = term
    ? `${materials.length} 个匹配 · 共 ${content.materials.length} 份`
    : content.materials.length > 0
      ? `${content.materials.length} 份 · 共 ${fileSizeLabel(totalBytes)} · 随课程发布`
      : '随课程发布'
  return <>
    <WorkspaceResourceLibrary title={showMaterialsHeading ? '学习材料' : '课程材料'} description={description} busy={busy}>
      {content.materials.length === 0
        ? <WorkspaceResourceEmpty icon="file-text" title="这个版本没有开放材料" />
        : materials.length === 0
          ? <WorkspaceResourceEmpty icon="folder-search" title="没有匹配的材料" description="换个关键词，或清除搜索。" />
          : <WorkspaceResourceList>{materials.map(item => {
            const reading = readingMaterial?.releaseId === content.releaseId && readingMaterial.materialId === item.materialId
            const canRead = onOpenMaterial && previewable(item)
            const pending = busy || reading
            return <WorkspaceResourceRow key={item.materialId} name={item.title} disabled={pending}
              detail={reading ? `${fileTypeLabel(item.title, item.mediaType)} · 正在打开` : fileTypeLabel(item.title, item.mediaType)}
              size={fileSizeLabel(item.byteLength)} current={reading}
              onOpen={canRead ? () => onOpenMaterial(item.materialId) : undefined}
              actions={<button type="button" className="workspace-resource-row-action" disabled={pending}
                aria-label={`下载 ${item.title}`} title={`下载 ${item.title}`}
                onClick={() => onDownload(item)}><Icon name="download-minimalistic" size={16} /></button>} />
          })}</WorkspaceResourceList>}
    </WorkspaceResourceLibrary>
    {!term && content.starterWorks.length > 0 && <WorkspaceResourceLibrary title="起始作品"
      description={`${content.starterWorks.length} 份 · 任务的起点文件`}>
      <WorkspaceResourceList>{content.starterWorks.map(work => <WorkspaceResourceRow key={work.workId}
        name={work.title} detail={work.description || '起始文件'} />)}</WorkspaceResourceList>
    </WorkspaceResourceLibrary>}
  </>
}
