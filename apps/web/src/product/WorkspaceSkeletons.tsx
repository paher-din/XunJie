import './workspace-skeletons.css'

/** 代码行宽带差异，读起来像正文而不是条形码；一律静态，不加光带。 */
const CODE_LINES = [58, 41, 66, 33, 52, 72, 45, 63, 37, 56, 29, 47]

/**
 * 作品页签的首帧：文件条与编辑器沿用正式外框与行高，只把文字区换成结构块。
 * `.learning-workspace` 由外层提供，这里只画其中两段，替换时尺寸不变。
 */
export function ActivityWorkspaceSkeleton() {
  return <div className="workspace-skeleton" role="status" aria-label="正在读取作品">
    <div className="cw-filestrip workspace-skeleton-strip" aria-hidden="true">
      <span className="workspace-skeleton-control" />
      <span className="workspace-skeleton-tab is-active" />
      <span className="workspace-skeleton-tab" />
      <span className="workspace-skeleton-tab is-short" />
    </div>
    <div className="workspace-skeleton-editor" aria-hidden="true">
      {CODE_LINES.map((width, index) => <span key={index} style={{ width: `${width}%` }} />)}
    </div>
  </div>
}

/**
 * 学科工具的首帧：顶栏、页签行和「板卡 + 侧栏」两栏沿用实验工具的真实排布。
 * 加载更快时由 DelayedSkeleton 吞掉，不会闪；出现后至少留 500ms 的位置由调用方保证。
 */
export function CourseToolSkeleton({ compact = false }: { compact?: boolean }) {
  if (compact) return <div className="course-tool-skeleton is-compact" role="status" aria-label="正在打开实验工具">
    <div className="course-tool-skeleton-row" aria-hidden="true">
      <span className="course-tool-skeleton-line is-title" />
      <span className="course-tool-skeleton-line is-compact-action" />
    </div>
    <div className="course-tool-skeleton-compact-copy" aria-hidden="true">
      <span className="course-tool-skeleton-line" style={{ width: '82%' }} />
      <span className="course-tool-skeleton-line" style={{ width: '46%' }} />
    </div>
    <span className="course-tool-skeleton-notice" aria-hidden="true" />
    <div className="course-tool-skeleton-fields" aria-hidden="true">
      {Array.from({ length: 5 }, (_, index) => <div className="course-tool-skeleton-field" key={index}>
        <span className="course-tool-skeleton-label" />
        <span className="course-tool-skeleton-input" />
        <span className="course-tool-skeleton-hint" />
      </div>)}
    </div>
    <div className="course-tool-skeleton-readout" aria-hidden="true">
      <span className="course-tool-skeleton-line is-readout" />
      <span className="course-tool-skeleton-line is-meta" />
    </div>
  </div>
  return <div className="course-tool-skeleton" role="status" aria-label="正在打开实验工具">
    <div className="course-tool-skeleton-head" aria-hidden="true">
      <span className="course-tool-skeleton-line is-title" />
      <span className="course-tool-skeleton-line is-actions" />
    </div>
    <div className="course-tool-skeleton-toolbar" aria-hidden="true">
      <span className="course-tool-skeleton-line is-tab is-active" />
      <span className="course-tool-skeleton-line is-tab" />
      <span className="course-tool-skeleton-line is-tab is-short" />
    </div>
    <div className="course-tool-skeleton-grid" aria-hidden="true">
      <div className="course-tool-skeleton-card">
        <span className="course-tool-skeleton-board" />
        <span className="course-tool-skeleton-line" />
        <span className="course-tool-skeleton-line is-short" />
      </div>
      <div className="course-tool-skeleton-side">
        <div className="course-tool-skeleton-card is-side"><span className="course-tool-skeleton-line is-mid" />
          <span className="course-tool-skeleton-line" /><span className="course-tool-skeleton-line is-short" /></div>
        <div className="course-tool-skeleton-card is-side"><span className="course-tool-skeleton-line is-mid" />
          <span className="course-tool-skeleton-line" /></div>
        <div className="course-tool-skeleton-card is-side"><span className="course-tool-skeleton-line is-short" /></div>
      </div>
    </div>
  </div>
}
