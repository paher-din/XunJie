import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { XunjieLogo } from '@xunjie/ui/brand'
import { Button } from '@xunjie/ui/foundation'
import { Icon, type IconName } from '@xunjie/ui/icons'
import { TextInput } from '@xunjie/ui/settings'
import { setThemePreference, useTheme } from '../lib/theme'
import { markStartupStage, takeFirstRunDraft } from './desktop-bridge'
import type { FirstRunMode, FirstRunRole } from './first-run'
import { ProductScene, type SceneId } from './scenes'
import { BrandField } from './BrandField'
import './first-run.css'

export interface SchoolConnectInput {
  endpoint: string
  loginName: string
  password: string
}

export interface PendingSchoolView {
  authorizationUrl: string
  connectionId?: string
  authenticated?: boolean
  expired?: boolean
}

export interface FirstRunFlowProps {
  stage: 'connect' | 'onboarding'
  role: FirstRunRole
  mode: FirstRunMode
  schoolName?: string
  busy?: boolean
  error?: string | null
  pending?: PendingSchoolView | null
  /** 本机服务还在启动：地址可以先填，提交按钮保持不可用。 */
  preparing?: boolean
  /** 首启诊断口径：轻量入口只报地址可编辑，正式入口才报可提交。 */
  startupStage?: 'lightweight' | 'product'
  /** Local design review: the flow owns no real connection or storage. */
  preview?: boolean
  onStartSchool?: (endpoint: string) => void | Promise<void>
  onConnectSchool?: (input: SchoolConnectInput) => void | Promise<void>
  connectMode?: 'first-run' | 'settings'
  initialSchoolEndpoint?: string
  onSchoolEndpointChange?: (endpoint: string) => void
  onInputChange?: () => void
  onCompleteSchool?: () => void | Promise<void>
  onReopenSchool?: () => void
  onRetrySchool?: () => void | Promise<void>
  onCancelPending?: () => void
  onSkipSchool?: () => void
  onDone?: () => void
  onSkip?: () => void
  initialStep?: number
  onStepChange?: (index: number) => void
}

interface TourStep {
  title: [string, string]
  body: ReactNode
  scene: SceneId
  label: string
  caption: string
  focus: string
  icon: IconName
}

const studentSteps = (mode: FirstRunMode): TourStep[] => [
  {
    title: ['课程和任务，', '都在一页里。'],
    body: <>打开首页，最近的学习和课程排在一起。<br />先选一门课，再打开任务。</>,
    scene: 'student-home',
    label: '学习总览',
    caption: '从最近的学习继续',
    focus: '.db-continue',
    icon: 'home-2',
  },
  {
    title: ['在任务里，', '边做边问。'],
    body: <>材料、作品和运行结果都在同一个工作区。<br />卡住时，引用具体内容问 Agent。</>,
    scene: 'student-workspace',
    label: '任务工作区',
    caption: '引用作品，问题留在任务里',
    focus: '.product-discussion-input',
    icon: 'chat-round-dots',
  },
  {
    title: ['提交，', '是一次明确的动作。'],
    body: mode === 'local'
      ? <>作品持续保存在本机。<br />登录学校后，提交才会交给学校；<br />反馈回到同一个工作区。</>
      : <>作品持续保存在本机。<br />只有提交时，这一版才会交给学校；<br />反馈回到同一个工作区。</>,
    scene: 'student-submit',
    label: '提交与反馈',
    caption: mode === 'local' ? '登录学校后，确认提交这一版' : '确认后，只提交这一版',
    focus: '.fr-submit-confirm',
    icon: 'send',
  },
]

const teacherSteps: TourStep[] = [
  {
    title: ['每门课，', '现在走到哪里。'],
    body: <>每门课的最新任务、提交与待审阅，<br />都汇总在教学概览里。</>,
    scene: 'teacher-overview',
    label: '教学概览',
    caption: '课程进展与反馈，一眼看清',
    focus: '.t-pulse-card',
    icon: 'target',
  },
  {
    title: ['和 Agent 一起，', '设计一项任务。'],
    body: <>任务目标、要求、清单与材料，写在同一页。<br />发布准备逐项核对。</>,
    scene: 'teacher-design',
    label: '任务设计',
    caption: '逐项核对，再发布',
    focus: '.t-readiness',
    icon: 'task-design',
  },
  {
    title: ['先看过程，', '再给判断。'],
    body: <>审阅队列按处理状态排序，<br />作品、运行记录和讨论都在同一页。<br />反馈写完后，学生回到同一个工作区。</>,
    scene: 'teacher-review',
    label: '审阅与反馈',
    caption: '看完过程，在同一页写反馈',
    focus: '.t-feedback',
    icon: 'student-review',
  },
]

export function schoolEntryError(value: string) {
  const text = value.trim()
  if (!text) return '填写学校提供的登录地址。'
  let url: URL
  try { url = new URL(text) } catch { return '请填写完整地址，例如 https://school.example.edu。' }
  if (url.username || url.password) return '地址里不要包含账号或密码。'
  if (url.pathname !== '/' || url.search || url.hash) return '只填学校入口根地址，不要带路径或参数。'
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return '学校入口需要以 https:// 开头。'
  if (url.origin === location.origin) return '学校入口不能是当前设备。'
  return null
}

function hostOf(value?: string) {
  if (!value) return ''
  try { return new URL(value).host } catch { return '' }
}

function ThemeButton() {
  const { resolved } = useTheme()
  const next = resolved === 'dark' ? 'light' : 'dark'
  const label = next === 'dark' ? '切换到深色外观' : '切换到浅色外观'
  return <button type="button" className="fr-iconbtn" aria-label={label} title={label}
    onClick={() => setThemePreference(next)}>
    <Icon name={resolved === 'dark' ? 'sun' : 'moon'} size={16} />
  </button>
}

function ConnectView({ role, pending, busy, preparing, startupStage, error, settings, initialSchoolEndpoint, onSchoolEndpointChange, onInputChange, onStartSchool, onConnectSchool, onCompleteSchool, onReopenSchool, onRetrySchool, onCancelPending, onSkipSchool }: {
  role: FirstRunRole
  pending?: PendingSchoolView | null
  busy?: boolean
  preparing?: boolean
  startupStage?: 'lightweight' | 'product'
  error?: string | null
  onStartSchool?: (endpoint: string) => void | Promise<void>
  onConnectSchool?: (input: SchoolConnectInput) => void | Promise<void>
  settings?: boolean
  initialSchoolEndpoint?: string
  onSchoolEndpointChange?: (endpoint: string) => void
  onInputChange?: () => void
  onCompleteSchool?: () => void | Promise<void>
  onReopenSchool?: () => void
  onRetrySchool?: () => void | Promise<void>
  onCancelPending?: () => void
  onSkipSchool?: () => void
}) {
  const [endpoint, setEndpoint] = useState(initialSchoolEndpoint ?? takeFirstRunDraft() ?? '')
  const [loginName, setLoginName] = useState('')
  const [password, setPassword] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const focusInput = () => requestAnimationFrame(() => document.getElementById('fr-school-endpoint')?.focus({ preventScroll: true }))
  const describedBy = useId()
  const teacher = role === 'teacher'
  useEffect(() => {
    if (pending) { heading.current?.focus({ preventScroll: true }); return }
    focusInput()
  }, [pending])
  // 首启诊断：地址一出现就算可编辑；只有运行时就绪后的正式入口才算可提交。
  useEffect(() => {
    if (settings || pending) return
    markStartupStage('school-address-editable')
  }, [pending, settings])
  useEffect(() => {
    if (settings || pending || preparing || startupStage === 'lightweight') return
    markStartupStage('connect-submittable')
  }, [pending, preparing, settings, startupStage])
  const message = formError ?? error ?? null
  const submit = () => {
    if (busy || preparing) return
    const invalid = schoolEntryError(endpoint)
    if (invalid) { setFormError(invalid); focusInput(); return }
    if (onConnectSchool && (!loginName.trim() || !password)) { setFormError('请填写学校账号和密码。'); return }
    setFormError(null)
    if (onConnectSchool) void onConnectSchool({ endpoint: endpoint.trim(), loginName: loginName.trim(), password })
    else void onStartSchool?.(endpoint.trim())
  }
  const status = pending
    ? pending.expired && !pending.connectionId ? 'expired'
      : pending.connectionId ? 'approved'
        : pending.authenticated ? 'authenticated' : 'waiting'
    : null
  const pendingCopy = status === 'expired'
    ? { title: '认证请求已过期。', body: '重新发起后，学校链接会保留，不用再填一次。', action: '重新发起认证' }
    : status === 'approved'
      ? { title: '学校认证已完成。', body: '完成登录后，课程会同步到这台设备。', action: '完成登录' }
      : status === 'authenticated'
        ? { title: '已收到学校认证。', body: '完成登录即可进入学习空间。', action: '完成登录' }
        : { title: '已打开学校登录页。', body: '在浏览器里完成登录，再回到这里。', action: '我已完成登录' }
  return <div className="fr-connect">
    <section className="fr-plate" aria-labelledby="fr-connect-title">
      <div className="fr-plate-copy">
        <h1 id="fr-connect-title" ref={heading} tabIndex={-1}>
          {teacher ? <>把一门课，<br />带成一场项目。</> : <>从一门课，<br />走到一件作品。</>}
        </h1>
        <p>{teacher
          ? <>登录学校后，课程、审阅与反馈都在这里继续。<br />Agent 在同一处协助你设计。</>
          : settings
            ? <>登录学校后，课程、任务、作品都在这里继续。<br />也可以稍后返回设置完成登录。</>
            : <>登录学校后，课程、任务、作品都在这里继续。<br />也可以先不登录，在本机开始学习。</>}</p>
      </div>
      <div className="fr-plate-visual">
        <BrandField role={role} />
      </div>
    </section>
    <div className="fr-form-brand"><XunjieLogo format="horizontal" label="循阶" /></div>
    <section className="fr-form" aria-labelledby="fr-form-title">
      <div className="fr-form-head">
        <h2 id="fr-form-title">{teacher ? '登录学校，进入教学空间' : '登录你的学校'}</h2>
      </div>
      {pending ? <div className="fr-pending">
        <div className={`fr-status fr-status--${status}`} role="status" aria-live="polite">
          <span className="fr-status-dot" aria-hidden="true" />
          <div><strong>{pendingCopy.title}</strong><p>{pendingCopy.body}</p></div>
        </div>
        <div className="fr-pending-host">
          <Icon name="link" size={14} />
          <span>{hostOf(pending.authorizationUrl) || '学校登录页'}</span>
          {(status === 'waiting' || status === 'authenticated') && <em>15 分钟内有效</em>}
        </div>
        {message && <p className="fr-error" role="alert">{message}</p>}
        <Button className="fr-action fr-action--primary" busy={busy} disabled={busy}
          onClick={() => { if (status === 'expired') void onRetrySchool?.(); else void onCompleteSchool?.() }}>
          {pendingCopy.action}<Icon name="arrow-right" size={15} />
        </Button>
        <div className="fr-pending-links">
          {!pending.connectionId && status !== 'expired' && onReopenSchool && <button type="button" disabled={busy} onClick={onReopenSchool}>重新打开登录页</button>}
          {onCancelPending && <button type="button" disabled={busy} onClick={onCancelPending}>换一个学校</button>}
        </div>
      </div> : <>
        <form className="fr-form-fields" noValidate onSubmit={event => { event.preventDefault(); submit() }}>
          <label htmlFor="fr-school-endpoint">学校入口</label>
          <TextInput id="fr-school-endpoint" className="fr-input" type="url" inputMode="url" autoComplete="url"
            placeholder="https://school.example.edu" value={endpoint} disabled={busy}
            aria-invalid={!!message || undefined} aria-describedby={message ? describedBy : undefined}
            onChange={event => { setEndpoint(event.target.value); onSchoolEndpointChange?.(event.target.value); onInputChange?.(); if (formError) setFormError(null) }} />
          {onConnectSchool && <>
            <label htmlFor="fr-school-account">账号</label>
            <TextInput id="fr-school-account" className="fr-input" autoComplete="username" placeholder="学校账号"
              value={loginName} disabled={busy}
              onChange={event => { setLoginName(event.target.value); onInputChange?.(); if (formError) setFormError(null) }} />
            <label htmlFor="fr-school-password">密码</label>
            <TextInput id="fr-school-password" className="fr-input" type="password" autoComplete="current-password" placeholder="密码"
              value={password} disabled={busy}
              onChange={event => { setPassword(event.target.value); onInputChange?.(); if (formError) setFormError(null) }} />
          </>}
          {message && <span id={describedBy} className="fr-error" role="alert">{message}</span>}
          <Button className="fr-action fr-action--primary" type="submit" busy={busy} disabled={busy || preparing}>
            {preparing ? '正在启动本机服务…' : <>登录<Icon name="arrow-right" size={15} /></>}
          </Button>
        </form>
        {settings ? <Button className="fr-action fr-action--quiet" type="button" variant="outline" disabled={busy}
          onClick={() => onSkipSchool?.()}>返回设置</Button> : !teacher && <>
          <div className="fr-or"><span /><em>或</em><span /></div>
          <Button className="fr-action fr-action--quiet" type="button" variant="outline" disabled={busy || preparing}
            onClick={() => onSkipSchool?.()}>
            先在本机学习<Icon name="arrow-right" size={15} />
          </Button>
        </>}
      </>}
      {!settings && <p className="fr-footnote">{teacher
        ? '教师账号登录后自动进入教学空间。'
        : '之后可在设置中登录学校。'}</p>}
    </section>
  </div>
}

interface FocusRect { x: number; y: number; width: number; height: number }

/** The guide annotates the real scene without changing or intercepting it. */
function SceneFocus({ target, caption, icon, scene }: { target: string; caption: string; icon: IconName; scene: SceneId }) {
  const overlay = useRef<HTMLDivElement>(null)
  const note = useRef<HTMLSpanElement>(null)
  const [rect, setRect] = useState<FocusRect | null>(null)
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null)

  useLayoutEffect(() => {
    const stage = overlay.current?.parentElement
    if (!stage) return
    let active = true
    const measure = () => {
      if (!active) return
      const anchor = stage.querySelector<HTMLElement>(target)
      if (!anchor) { setRect(null); return }
      const outer = stage.getBoundingClientRect()
      const box = anchor.getBoundingClientRect()
      if (!outer.width || !box.width || !box.height) { setRect(null); return }
      const inset = 5
      setRect({
        x: Math.max(4, box.left - outer.left - inset),
        y: Math.max(4, box.top - outer.top - inset),
        width: Math.min(outer.width - 8, box.width + inset * 2),
        height: Math.min(outer.height - 8, box.height + inset * 2),
      })
    }
    const frame = requestAnimationFrame(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    const anchor = stage.querySelector<HTMLElement>(target)
    if (anchor) observer.observe(anchor)
    void document.fonts.ready.then(measure)
    return () => { active = false; cancelAnimationFrame(frame); observer.disconnect() }
  }, [target, scene])

  useLayoutEffect(() => {
    const stage = overlay.current?.parentElement
    if (!stage || !rect || !note.current) { setPosition(null); return }
    const stageWidth = stage.clientWidth
    const stageHeight = stage.clientHeight
    const noteWidth = note.current.offsetWidth
    const noteHeight = note.current.offsetHeight
    const gutter = 12
    const x = Math.max(gutter, Math.min(stageWidth - noteWidth - gutter, rect.x + rect.width / 2 - noteWidth / 2))
    const below = rect.y + rect.height + 12
    const y = below + noteHeight <= stageHeight - gutter ? below : Math.max(gutter, rect.y - noteHeight - 12)
    setPosition({ x, y })
  }, [rect, caption])

  return <div ref={overlay} className="fr-scene-focus" data-scene={scene} aria-hidden="true">
    {rect && <>
      <span className="fr-scene-focus-ring" style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />
      <span ref={note} className="fr-scene-focus-note" data-positioned={position ? 'true' : undefined}
        style={{ left: position?.x ?? 0, top: position?.y ?? 0 }}>
        <span className="fr-scene-focus-icon"><Icon name={icon} size={15} /></span>
        <span>{caption}</span>
      </span>
    </>}
  </div>
}

function TourView({ role, mode, step, setStep, onDone, onStepChange }: {
  role: FirstRunRole
  mode: FirstRunMode
  step: number
  setStep: (index: number) => void
  onDone?: () => void
  onStepChange?: (index: number) => void
}) {
  const steps = role === 'teacher' ? teacherSteps : studentSteps(mode)
  const current = steps[Math.min(step, steps.length - 1)]
  const heading = useRef<HTMLHeadingElement>(null)
  const [direction, setDirection] = useState<'forward' | 'backward'>('forward')
  const last = step === steps.length - 1

  const go = useCallback((index: number) => {
    const next = Math.max(0, Math.min(steps.length - 1, index))
    if (next === step) return
    setDirection(next > step ? 'forward' : 'backward')
    setStep(next)
    onStepChange?.(next)
    requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
  }, [step, steps.length, onStepChange, setStep])
  const advance = useCallback(() => {
    if (last) onDone?.()
    else go(step + 1)
  }, [go, last, onDone, step])

  useEffect(() => {
    const frame = requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Enter') return
      const target = event.target as HTMLElement
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return
      if (event.key === 'Enter') {
        if (target.closest('button, a, [role="button"]')) return
        event.preventDefault()
        advance()
        return
      }
      event.preventDefault()
      go(step + (event.key === 'ArrowRight' ? 1 : -1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [advance, go, step])

  return <div className="fr-tour" data-direction={direction}>
    <div className="fr-tour-copy">
      <div className="fr-tour-message" key={`${role}-${step}`}>
        <h1 ref={heading} tabIndex={-1}>{current.title[0]}<br />{current.title[1]}</h1>
        <p>{current.body}</p>
      </div>
      <div className="fr-tour-actions">
        <Button className="fr-action fr-action--primary" onClick={advance}>
          {last ? role === 'teacher' ? '进入教学空间' : '开始学习' : '下一步'}<Icon name="arrow-right" size={15} />
        </Button>
        <button type="button" className="fr-textbtn" disabled={step === 0} onClick={() => go(step - 1)}>
          <Icon name="arrow-left" size={14} />上一步
        </button>
      </div>
      <nav className="fr-chapters" aria-label={`${role === 'teacher' ? '教师' : '学生'}引导步骤`}>
        {steps.map((item, index) => <button key={item.scene} type="button"
          className={'fr-chapter' + (index === step ? ' active' : '') + (index < step ? ' done' : '')}
          aria-label={`第 ${index + 1} 步：${item.label}`} aria-current={index === step ? 'step' : undefined}
          onClick={() => go(index)}>
          <span className="fr-chapter-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
          <span className="fr-chapter-label">{item.label}</span>
          <span className="fr-chapter-state" aria-hidden="true">
            {index === step ? <Icon name="arrow-right" size={14} /> : index < step ? <Icon name="check-circle" size={14} /> : null}
          </span>
        </button>)}
      </nav>
    </div>
    <div className="fr-tour-visual" key={`${role}-${current.scene}`}>
      <div className="fr-stage">
        <ProductScene id={current.scene} />
        <SceneFocus target={current.focus} caption={current.caption} icon={current.icon} scene={current.scene} />
      </div>
    </div>
  </div>
}

/** A quiet branded hold while the initial context is confirmed. */
export function FirstRunBoot() {
  return <main className="first-run fr-boot" aria-busy="true">
    <header className="fr-top"><XunjieLogo format="horizontal" className="fr-brand" label="循阶" /></header>
    <div className="fr-boot-body">
      <span className="fr-boot-mark"><XunjieLogo format="mark" /></span>
      <p>正在打开学习空间…</p>
      <span className="fr-boot-line" />
    </div>
    <footer className="fr-foot"><span>本机优先 · 数据保存在这台设备</span><span>高校课程项目学习空间</span></footer>
  </main>
}

/**
 * First-run surface: the connection door, then the role's guide. It owns layout,
 * focus, keyboard and motion only; authentication and persistence stay with the host.
 */
export function FirstRunFlow({ stage, role, mode, busy, preparing, startupStage, error, pending, connectMode, initialSchoolEndpoint, onSchoolEndpointChange, onInputChange, onStartSchool, onConnectSchool, onCompleteSchool, onReopenSchool,
  onRetrySchool, onCancelPending, onSkipSchool, onDone, onSkip, initialStep = 0, onStepChange }: FirstRunFlowProps) {
  const [step, setStep] = useState(initialStep)
  const onboarding = stage === 'onboarding'
  useEffect(() => { setStep(initialStep) }, [role, initialStep])
  return <main className="first-run" data-stage={stage} data-role={role} data-mode={mode}>
    {onboarding && <header className="fr-top">
      <XunjieLogo format="horizontal" className="fr-brand" label="循阶" />
      <div className="fr-top-actions">
        <button type="button" className="fr-skip" onClick={() => onSkip?.()}>跳过引导</button>
        <ThemeButton />
      </div>
    </header>}
    <div className="fr-body" key={stage + role}>
      {onboarding
        ? <TourView role={role} mode={mode} step={step} setStep={setStep} onDone={onDone} onStepChange={onStepChange} />
        : <ConnectView role={role} pending={pending} busy={busy} preparing={preparing} startupStage={startupStage} error={error} settings={connectMode === 'settings'} initialSchoolEndpoint={initialSchoolEndpoint} onSchoolEndpointChange={onSchoolEndpointChange} onInputChange={onInputChange}
          onStartSchool={onStartSchool} onConnectSchool={onConnectSchool} onCompleteSchool={onCompleteSchool} onReopenSchool={onReopenSchool}
          onRetrySchool={onRetrySchool} onCancelPending={onCancelPending} onSkipSchool={onSkipSchool} />}
    </div>
    {onboarding && <footer className="fr-foot">
      <span>跳过引导后，可在设置中重新打开。</span>
      <span className="fr-keyboard-hint"><span><kbd>←</kbd><kbd>→</kbd>切换步骤</span><span><kbd>↵</kbd>继续</span></span>
    </footer>}
  </main>
}
