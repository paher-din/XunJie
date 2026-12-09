import './settings-skeleton.css'

type SettingsSkeletonVariant = 'agent' | 'models' | 'interaction' | 'skills'

/**
 * Settings first paint. The shapes follow the real Agent/模型 panes so the
 * content does not jump when the module and its first read arrive; the loading
 * state stays available to assistive technology without printing a status line.
 */
export function SettingsSkeleton({ variant = 'agent', label = '正在读取个人设置', showTitle = true }: {
  variant?: SettingsSkeletonVariant
  label?: string
  showTitle?: boolean
}) {
  return <div className={`settings-skeleton settings-skeleton--${variant}`} role="status" aria-label={label} aria-busy="true">
    <div className="settings-skeleton-visual" aria-hidden="true">
      {variant === 'agent' ? <AgentSkeleton /> : variant === 'models' ? <ModelsSkeleton /> : variant === 'interaction'
        ? <InteractionSkeleton /> : <SkillsSkeleton showTitle={showTitle} />}
    </div>
  </div>
}

function Line({ width, height = 10, faint = false }: { width: string; height?: number; faint?: boolean }) {
  return <span className={'settings-skeleton-line' + (faint ? ' is-faint' : '')} style={{ width, height }} />
}

function Choice({ selected = false }: { selected?: boolean }) {
  return <div className={'settings-skeleton-choice' + (selected ? ' is-selected' : '')}>
    <span className="settings-skeleton-radio" />
    <div className="settings-skeleton-choice-copy">
      <Line width="76px" height={11} />
      <Line width="92%" height={8} faint />
    </div>
    <span className="settings-skeleton-check" />
  </div>
}

function AgentSkeleton() {
  return <>
    <section className="settings-skeleton-section">
      <Line width="124px" height={13} />
      <div className="settings-skeleton-cards">
        <Choice selected />
        <Choice />
      </div>
    </section>
    <SkillsSkeleton />
  </>
}

function SkillsSkeleton({ showTitle = true }: { showTitle?: boolean }) {
  return <section className="settings-skeleton-section">
    {showTitle && <><Line width="44px" height={13} />
      <div className="settings-skeleton-rail"><span /><span /></div></>}
    <div className="settings-skeleton-toolbar">
      <div className="settings-skeleton-search"><span className="settings-skeleton-search-icon" /><Line width="42%" height={8} faint /></div>
      <span className="settings-skeleton-button"><Line width="48px" height={8} faint /></span>
    </div>
    <div className="settings-skeleton-list">
      {[0, 1, 2].map(index => <div className="settings-skeleton-skill" key={index}>
        <span className="settings-skeleton-skill-icon" />
        <div className="settings-skeleton-skill-copy">
          <Line width={index === 1 ? '58%' : '44%'} height={10} />
          <Line width={index === 2 ? '76%' : '88%'} height={8} faint />
        </div>
        <span className="settings-skeleton-toggle" />
      </div>)}
    </div>
  </section>
}

function ModelsSkeleton() {
  return <>
    <div className="settings-skeleton-add">
      <span className="settings-skeleton-add-icon" />
      <Line width="84px" height={9} />
    </div>
    {[0, 1].map(index => <section className="settings-skeleton-provider" key={index}>
      <div className="settings-skeleton-provider-head">
        <span className="settings-skeleton-provider-logo" />
        <div className="settings-skeleton-provider-copy">
          <Line width={index === 0 ? '108px' : '88px'} height={12} />
          <Line width={index === 0 ? '164px' : '136px'} height={8} faint />
        </div>
        <div className="settings-skeleton-provider-actions">
          <span /><span /><span />
        </div>
      </div>
      <div className="settings-skeleton-model-list">
        {[0, 1].map(model => <div className="settings-skeleton-model" key={model}>
          <Line width={model === 0 ? '128px' : '102px'} height={10} />
          <div className="settings-skeleton-model-actions"><span /><span /></div>
        </div>)}
      </div>
    </section>)}
  </>
}

function InteractionSkeleton() {
  return <div className="settings-skeleton-cards">
    <Choice selected />
    <Choice />
  </div>
}
