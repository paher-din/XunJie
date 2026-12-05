import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AccountAvatar } from '@xunjie/ui/foundation'
import { XunjieLogo } from '@xunjie/ui/brand'
import { Icon, IconText, type IconName } from '@xunjie/ui/icons'
import { Section, SettingsEmptyState, SettingsStatus } from '@xunjie/ui/settings'
import { SettingsSkeleton } from '../components/settings/SettingsSkeleton'
import { SkeletonSwap } from '../components/SkeletonGate'
import { checkAppUpdate, readAppVersion } from './app-update'
import './product-settings.css'

export type ProductSettingsTab = 'account' | 'portrait' | 'agent' | 'models' | 'about'
type ProductModelSubTab = 'cloud' | 'local'
type UpdateCheckState =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'current' }
  | { state: 'available'; latestVersion: string; pageUrl: string }
  | { state: 'error' }
export type ProductSettingsAccountState = {
  status: 'loading' | 'ready' | 'error'
  message?: string
  busy?: boolean
  onRetry?: () => void
}

export interface ProductSettingsProps {
  accountName: string
  schoolName?: string
  isLocal?: boolean
  readOnly?: boolean
  /** The noun this surface uses for its current account space. */
  spaceLabel?: string
  accountState?: ProductSettingsAccountState
  schoolControls: ReactNode
  accountFeedback?: ReactNode
  modelSettings: ReactNode
  localModelSettings?: ReactNode
  /** Initial selection only; use "models" when opening from a learning activity. */
  initialTab?: ProductSettingsTab
  /** Tabs that do not apply to this surface, e.g. the student portrait in the teacher space. */
  hiddenTabs?: ProductSettingsTab[]
  focusSchool?: boolean
  onTabChange?: (tab: ProductSettingsTab) => void
  /** Opens the role's first-run guide from the settings navigation. */
  onReplayGuide?: () => void
}

const tabs: ReadonlyArray<{ id: ProductSettingsTab; label: string; icon: IconName }> = [
  { id: 'account', label: '账户', icon: 'user-rounded' },
  { id: 'portrait', label: '学生画像', icon: 'user-id' },
  { id: 'agent', label: 'Agent 个性化', icon: 'sprout' },
  { id: 'models', label: '模型', icon: 'model' },
  { id: 'about', label: '关于', icon: 'badge-info' },
]
const modelSubTabs: ReadonlyArray<{ id: ProductModelSubTab; label: string }> = [
  { id: 'cloud', label: '云端模型' },
  { id: 'local', label: '本机模型' },
]
/** Business operations and identity changes remain owned by the caller. */
export function ProductSettings({ accountName, schoolName, isLocal = false, readOnly = false, spaceLabel = '学习空间', accountState = { status: 'ready' },
  schoolControls, accountFeedback, modelSettings, localModelSettings, initialTab = 'account', focusSchool = false, hiddenTabs, onTabChange, onReplayGuide }: ProductSettingsProps) {
  const visibleTabs = tabs.filter(tab => !hiddenTabs?.includes(tab.id))
  const visibleKey = hiddenTabs?.join('|') ?? ''
  const initialVisible = visibleTabs.some(tab => tab.id === initialTab) ? initialTab : 'account'
  const [active, setActive] = useState<ProductSettingsTab>(initialVisible)
  const [personalVisited, setPersonalVisited] = useState(initialVisible === 'agent' || initialVisible === 'models')
  const [modelTab, setModelTab] = useState<ProductModelSubTab>('cloud')
  const [localVisited, setLocalVisited] = useState(false)
  const [appVersion, setAppVersion] = useState<string | null>(null)
  const [update, setUpdate] = useState<UpdateCheckState>({ state: 'idle' })
  const hasLocalModels = Boolean(localModelSettings)
  const activeModelTab: ProductModelSubTab = hasLocalModels ? modelTab : 'cloud'
  const showModelSubTabs = active === 'models' && hasLocalModels
  const activeTabIndex = Math.max(0, visibleTabs.findIndex(tab => tab.id === active))
  const id = useId()
  const body = useRef<HTMLDivElement>(null)
  const school = useRef<HTMLDivElement>(null)
  useEffect(() => { setActive(initialVisible) }, [initialTab, visibleKey])
  useEffect(() => { if (active === 'agent' || active === 'models') setPersonalVisited(true) }, [active])
  useEffect(() => { if (active === 'models' && activeModelTab === 'local') setLocalVisited(true) }, [active, activeModelTab])
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0
  }, [active, activeModelTab])
  useEffect(() => {
    let live = true
    void readAppVersion().then(version => { if (live) setAppVersion(version) })
    return () => { live = false }
  }, [])
  const runUpdateCheck = async () => {
    setUpdate({ state: 'checking' })
    try {
      const result = await checkAppUpdate()
      setUpdate(result.status === 'available'
        ? { state: 'available', latestVersion: result.latestVersion, pageUrl: result.pageUrl }
        : { state: 'current' })
    } catch { setUpdate({ state: 'error' }) }
  }
  const select = (tab: ProductSettingsTab) => { setActive(tab); onTabChange?.(tab) }
  const revealSchool = () => {
    school.current?.focus({ preventScroll: true })
    school.current?.scrollIntoView?.({ block: 'start' })
  }
  useEffect(() => {
    if (!focusSchool || active !== 'account') return
    const frame = requestAnimationFrame(revealSchool)
    return () => cancelAnimationFrame(frame)
  }, [accountState.status, active, focusSchool])
  // SettingsLayout keys its body by the active tab. Reuse its visual structure,
  // keeping these panes mounted so drafts and in-flight operations survive navigation.
  return <div className="settings student-settings product-settings">
    <aside className="st-nav">
      <p className="st-title">设置</p>
      <nav aria-label="设置导航" style={{ '--product-settings-tab-index': activeTabIndex } as CSSProperties}>
        {visibleTabs.map(tab => <button key={tab.id} type="button" id={`${id}-${tab.id}-nav`}
          className={active === tab.id ? 'st-nav-item active' : 'st-nav-item'}
          aria-current={active === tab.id ? 'page' : undefined}
          aria-controls={`${id}-${tab.id === 'agent' || tab.id === 'models' ? 'personal' : tab.id}`} onClick={() => select(tab.id)}>
          <IconText name={tab.icon} size={17}>{tab.label}</IconText>
        </button>)}
        {onReplayGuide && <>
          <span className="product-settings-nav-rule" aria-hidden="true" />
          <button type="button" className="st-nav-item product-settings-guide-tab" onClick={onReplayGuide}>
            <IconText name="guide-compass" size={17}>使用引导</IconText>
            <Icon name="arrow-right" size={14} className="product-settings-guide-arrow" />
          </button>
        </>}
      </nav>
    </aside>
    <div className="st-body" ref={body}>
      <div className="st-body-in">
        <header className={showModelSubTabs ? 'product-settings-heading has-subtabs' : 'product-settings-heading'} key={active}>
          <h1>{visibleTabs.find(tab => tab.id === active)?.label ?? visibleTabs[0]?.label}</h1>
        </header>
        {showModelSubTabs && (
          <div className="product-settings-subtabs" role="tablist" aria-label="模型分类">
            {modelSubTabs.map((tab, index) => {
              const selected = activeModelTab === tab.id
              return <button
                key={tab.id}
                type="button"
                role="tab"
                id={`${id}-model-${tab.id}-tab`}
                aria-selected={selected}
                aria-controls={`${id}-model-${tab.id}-panel`}
                tabIndex={selected ? 0 : -1}
                className={selected ? 'product-settings-subtab active' : 'product-settings-subtab'}
                onClick={() => setModelTab(tab.id)}
                onKeyDown={event => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                  event.preventDefault()
                  const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? modelSubTabs.length - 1
                    : (index + (event.key === 'ArrowLeft' ? -1 : 1) + modelSubTabs.length) % modelSubTabs.length
                  const nextTab = modelSubTabs[nextIndex]
                  if (!nextTab) return
                  setModelTab(nextTab.id)
                  const buttons = [...event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
                  buttons[nextIndex]?.focus()
                }}
              >
                {tab.label}
              </button>
            })}
          </div>
        )}
        <section id={`${id}-account`} aria-labelledby={`${id}-account-nav`}
          hidden={active !== 'account'} inert={active !== 'account'} className="product-settings-pane">
          {accountState.status === 'loading' ? <SettingsStatus tone="loading" title={`正在读取当前${spaceLabel}`} />
            : accountState.status === 'error' ? <SettingsStatus tone="error" title="账号信息暂时无法读取"
              description={accountState.message}
              action={accountState.onRetry && <button type="button" className="outline" disabled={accountState.busy}
                aria-busy={accountState.busy || undefined} onClick={accountState.onRetry}>
                {accountState.busy ? '正在重新读取…' : '重新读取账号'}
              </button>} />
            : <>
              <Section title={`当前${spaceLabel}`}>
                <div className="product-settings-identity">
                  <div className="product-settings-current">
                    <AccountAvatar name={accountName} />
                    <div className="product-settings-account">
                      {isLocal ? <><span>本机</span><strong>个人学习空间</strong></> : <><strong>{accountName}</strong>{schoolName && <span>{schoolName}</span>}</>}
                    </div>
                  </div>
                </div>
              </Section>
              {readOnly && <SettingsStatus tone="neutral" title={`当前${spaceLabel}为只读`} />}
              <div className="product-settings-school" ref={school} tabIndex={-1} role="region" aria-label="学校登录">
                {accountFeedback}
                <fieldset className="product-settings-school-controls" disabled={readOnly} inert={readOnly}>
                  {schoolControls ?? <SettingsStatus tone="loading" title="正在读取学校登录" />}
                </fieldset>
              </div>
            </>}
        </section>
        <section id={`${id}-portrait`} aria-labelledby={`${id}-portrait-nav`} hidden={active !== 'portrait'} inert={active !== 'portrait'} className="product-settings-pane">
          <SettingsEmptyState icon={<Icon name="user-id" size={24} />} title="还没有形成学生画像" />
        </section>
        <section id={`${id}-personal`} aria-labelledby={`${id}-${active === 'agent' ? 'agent' : 'models'}-nav`}
          hidden={active !== 'agent' && active !== 'models'} inert={active !== 'agent' && active !== 'models'}
          data-settings-section={active === 'models' && activeModelTab === 'local' ? 'models-local' : active}
          className="product-settings-pane product-settings-model">
          <div
            id={hasLocalModels ? `${id}-model-cloud-panel` : undefined}
            role={showModelSubTabs ? 'tabpanel' : undefined}
            aria-labelledby={showModelSubTabs ? `${id}-model-cloud-tab` : undefined}
            hidden={active === 'models' && activeModelTab !== 'cloud'}
            inert={active === 'models' && activeModelTab !== 'cloud'}
            className="product-settings-subpanel product-settings-cloud-panel"
          >
            {(personalVisited || active === 'agent' || active === 'models') && (
              <SkeletonSwap loading={accountState.status === 'loading'} label="正在读取个人设置"
                skeleton={<SettingsSkeleton variant={active === 'models' ? 'models' : 'agent'} />}>
                {accountState.status === 'error'
                  ? <SettingsStatus tone="error" title="个人设置暂时无法读取" description={accountState.message}
                    action={accountState.onRetry && <button type="button" className="outline" disabled={accountState.busy}
                      aria-busy={accountState.busy || undefined} onClick={accountState.onRetry}>
                      {accountState.busy ? '正在重新读取…' : '重新读取账号'}
                    </button>} />
                  : modelSettings ?? <SettingsStatus tone="neutral" title="个人设置暂不可用" />}
              </SkeletonSwap>
            )}
          </div>
          {hasLocalModels && (
            <div
              id={`${id}-model-local-panel`}
              role="tabpanel"
              aria-labelledby={`${id}-model-local-tab`}
              hidden={active !== 'models' || activeModelTab !== 'local'}
              inert={active !== 'models' || activeModelTab !== 'local'}
              className="product-settings-subpanel product-settings-local-panel"
            >
              {(localVisited || active === 'models' && activeModelTab === 'local') && localModelSettings}
            </div>
          )}
        </section>
        <section id={`${id}-about`} aria-labelledby={`${id}-about-nav`} hidden={active !== 'about'} inert={active !== 'about'} className="product-settings-pane">
          <div className="st-brand"><XunjieLogo format="stacked" className="st-brand-logo" label="循阶" /></div>
          {appVersion && <Section title="版本">
            <dl className="product-settings-facts">
              <div>
                <dt>当前版本</dt>
                <dd><span className="st-mono">v{appVersion}</span></dd>
              </div>
              <div>
                <dt>检查更新</dt>
                <dd className="product-settings-update">
                  {update.state === 'available'
                    ? <a className="outline" href={update.pageUrl} target="_blank" rel="noreferrer">
                      <Icon name="download-minimalistic" size={14} />下载 v{update.latestVersion}
                    </a>
                    : <button type="button" className="outline" disabled={update.state === 'checking'}
                      aria-busy={update.state === 'checking' || undefined} onClick={() => void runUpdateCheck()}>
                      {update.state === 'checking'
                        ? <><span className="st-spinner" data-motion="essential" aria-hidden="true" />正在检查…</>
                        : <><Icon name="refresh" size={13} />{update.state === 'error' ? '重新检查' : '检查更新'}</>}
                    </button>}
                  {update.state === 'current' && <span className="st-test-result inline ok" role="status">
                    <Icon name="check-circle" size={13} />已是最新版本
                  </span>}
                  {update.state === 'error' && <span className="product-settings-update-error" role="status">
                    检查更新失败，请稍后重试。
                  </span>}
                </dd>
              </div>
            </dl>
          </Section>}
          <Section title="数据与隐私">
            <h3 className="product-settings-subheading">对话整理</h3>
            <dl className="product-settings-facts">
              <div><dt>归档</dt><dd>从对话列表收起，可在归档箱恢复。</dd></div>
              <div><dt>删除对话入口</dt><dd>移除侧栏中的对话入口，学习活动和作品仍保留。</dd></div>
            </dl>
          </Section>
          <Section title="项目仓库">
            <a className="product-settings-repository" href="https://github.com/paher-din/XunJie" target="_blank" rel="noreferrer">
              <IconText name="brand-github" size={16}>https://github.com/paher-din/XunJie</IconText>
            </a>
          </Section>
        </section>
      </div>
    </div>
  </div>
}
