import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { XunjieLogo } from '@xunjie/ui/brand'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { TextInput } from '@xunjie/ui/settings'
import { setThemePreference, useTheme } from '../lib/theme'
import type { FirstRunMode, FirstRunRole } from './first-run'
import { ProductScene, ProductStack, type SceneId } from './scenes'
import './first-run.css'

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
  /** Local design review: the flow owns no real connection or storage. */
  preview?: boolean
  onStartSchool?: (endpoint: string) => void | Promise<void>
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
  caption: string
}

const studentSteps = (mode: FirstRunMode): TourStep[] => [
  {
    title: ['课程和任务，', '都在一页里。'],
    body: <>打开首页，最近的学习和课程排在一起。<br />先选一门课，再打开任务。</>,
    scene: 'student-home',
    caption: '课程、任务与最近的学习，从同一页开始。',
  },
  {
    title: ['在任务里，', '边做边问。'],
    body: <>材料、作品和运行结果都在同一个工作区。<br />卡住时，引用具体内容问 Agent。</>,
    scene: 'student-workspace',
    caption: '引用材料和作品提问，回答留在这次任务里。',
  },
  {
    title: ['提交，', '是一次明确的动作。'],
    body: mode === 'local'
      ? <>作品持续保存在本机。<br />连接学校后，提交才会交给学校；<br />反馈回到同一个工作区。</>
      : <>作品持续保存在本机。<br />只有提交时，这一版才会交给学校；<br />反馈回到同一个工作区。</>,
    scene: 'student-submit',
    caption: mode === 'local' ? '连接学校后，提交才会离开这台设备。' : '只有提交时，这一版才离开这台设备。',
  },
]

const teacherSteps: TourStep[] = [
  {
    title: ['每门课，', '现在走到哪里。'],
    body: <>每门课的最新任务、提交与待审阅，<br />都汇总在教学概览里。</>,
    scene: 'teacher-overview',
    caption: '每门课的提交、审阅与反馈，都在这条进度里。',
  },
  {
    title: ['和 Agent 一起，', '设计一项任务。'],
    body: <>任务目标、要求、清单与材料，写在同一页。<br />发布准备逐项核对。</>,
    scene: 'teacher-design',
    caption: '从任务目标到发布准备，都在同一页。',
  },
  {
    title: ['先看过程，', '再给判断。'],
    body: <>审阅队列按处理状态排序，<br />作品、运行记录和讨论都在同一页。<br />反馈写完后，学生回到同一个工作区。</>,
    scene: 'teacher-review',
    caption: '反馈写在同一页，学生回到同一个工作区继续。',
  },
]

function schoolEntryError(value: string) {
  const text = value.trim()
  if (!text) return '填写学校提供的登录地址。'
  let url: URL
  try { url = new URL(text) } catch { return '请填写完整地址，例如 https://school.example.edu。' }
  if (url.username || url.password) return '地址里不要包含账号或密码。'
  if (url.pathname !== '/' || url.search || url.hash) return '只填学校入口根地址，不要带路径或参数。'
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return '学校入口需要以 https:// 开头。'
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

function ConnectView({ role, pending, busy, error, onStartSchool, onCompleteSchool, onReopenSchool, onRetrySchool, onCancelPending, onSkipSchool }: {
  role: FirstRunRole
  pending?: PendingSchoolView | null
  busy?: boolean
  error?: string | null
  onStartSchool?: (endpoint: string) => void | Promise<void>
  onCompleteSchool?: () => void | Promise<void>
  onReopenSchool?: () => void
  onRetrySchool?: () => void | Promise<void>
  onCancelPending?: () => void
  onSkipSchool?: () => void
}) {
  const [endpoint, setEndpoint] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const focusInput = () => requestAnimationFrame(() => document.getElementById('fr-school-endpoint')?.focus({ preventScroll: true }))
  const describedBy = useId()
  const teacher = role === 'teacher'
  useEffect(() => {
    if (pending) { heading.current?.focus({ preventScroll: true }); return }
    focusInput()
  }, [pending])
  const message = formError ?? error ?? null
  const submit = () => {
    if (busy) return
    const invalid = schoolEntryError(endpoint)
    setFormError(invalid)
    if (invalid) { focusInput(); return }
    void onStartSchool?.(endpoint.trim())
  }
  const status = pending
    ? pending.expired && !pending.connectionId ? 'expired'
      : pending.connectionId ? 'approved'
        : pending.authenticated ? 'authenticated' : 'waiting'
    : null
  const pendingCopy = status === 'expired'
    ? { title: '认证请求已过期。', body: '重新发起后，学校链接会保留，不用再填一次。', action: '重新发起认证' }
    : status === 'approved'
      ? { title: '学校认证已完成。', body: '完成连接后，课程会同步到这台设备。', action: '完成连接' }
      : status === 'authenticated'
        ? { title: '已收到学校认证。', body: '完成连接即可进入学习空间。', action: '完成连接' }
        : { title: '已打开学校登录页。', body: '在浏览器里完成登录，再回到这里。', action: '我已完成登录' }
  return <div className="fr-connect">
    <section className="fr-plate" aria-labelledby="fr-connect-title">
      <div className="fr-plate-copy">
        <h1 id="fr-connect-title" ref={heading} tabIndex={-1}>
          {teacher ? <>把一门课，<br />带成一场项目。</> : <>从一门课，<br />走到一件作品。</>}
        </h1>
        <p>{teacher
          ? <>连接学校后，课程、审阅与反馈都在这里继续。<br />Agent 在同一处协助你设计。</>
          : <>连接学校后，课程、任务、作品都在这里继续。<br />也可以先不连接，在本机开始学习。</>}</p>
      </div>
      <div className="fr-plate-visual">
        <ProductStack role={role} />
        <p className="fr-plate-caption"><span className="fr-caption-dot" />你的学习空间，从第一门课开始。</p>
      </div>
    </section>
    <section className="fr-form" aria-labelledby="fr-form-title">
      <div className="fr-form-head">
        <h2 id="fr-form-title">{teacher ? '连接学校，进入教学空间' : '连接你的学校'}</h2>
        <p>{pending ? '学校登录在浏览器中完成；回到这里后继续。' : teacher
          ? '用学校入口登录。教师账号进入教学空间，学生课程仍留在本机。'
          : '用学校入口登录。课程与提交跟随账号，其余留在本机。'}</p>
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
            aria-invalid={!!message || undefined} aria-describedby={describedBy}
            onChange={event => { setEndpoint(event.target.value); if (formError) setFormError(null) }} />
          <span id={describedBy} className={message ? 'fr-error' : 'fr-hint'} role={message ? 'alert' : undefined}>
            {message ?? '学校提供的登录地址，例如教务或课程平台首页。'}
          </span>
          <Button className="fr-action fr-action--primary" type="submit" busy={busy} disabled={busy}>
            连接学校<Icon name="arrow-right" size={15} />
          </Button>
        </form>
        {!teacher && <>
          <div className="fr-or"><span /><em>或</em><span /></div>
          <Button className="fr-action fr-action--quiet" type="button" variant="outline" disabled={busy}
            onClick={() => onSkipSchool?.()}>
            先在本机学习<Icon name="arrow-right" size={15} />
          </Button>
        </>}
        <p className="fr-footnote">{teacher
          ? '教师账号连接后自动进入教学空间。'
          : '之后可在设置中连接学校。教师账号连接后自动进入教学空间。'}</p>
      </>}
    </section>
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
  const last = step === steps.length - 1
  useEffect(() => {
    const frame = requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
      const target = event.target as HTMLElement
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      const next = event.key === 'ArrowRight'
        ? Math.min(steps.length - 1, step + 1)
        : Math.max(0, step - 1)
      if (next === step) return
      setStep(next)
      onStepChange?.(next)
      requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step, steps.length, onStepChange, setStep])
  const go = (index: number) => {
    const next = Math.max(0, Math.min(steps.length - 1, index))
    if (next === step) return
    setStep(next)
    onStepChange?.(next)
    requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
  }
  return <div className="fr-tour">
    <div className="fr-tour-copy" key={`${role}-${step}`}>
      <h1 ref={heading} tabIndex={-1}>{current.title[0]}<br />{current.title[1]}</h1>
      <p>{current.body}</p>
      <div className="fr-tour-actions">
        <Button className="fr-action fr-action--primary" onClick={() => last ? onDone?.() : go(step + 1)}>
          {last ? role === 'teacher' ? '进入教学空间' : '开始学习' : '下一步'}<Icon name="arrow-right" size={15} />
        </Button>
        <button type="button" className="fr-textbtn" disabled={step === 0} onClick={() => go(step - 1)}>
          <Icon name="arrow-left" size={14} />上一步
        </button>
      </div>
      <div className="fr-steps" role="group" aria-label="引导步骤">
        {steps.map((item, index) => <button key={item.scene} type="button"
          className={'fr-step' + (index === step ? ' active' : '') + (index < step ? ' done' : '')}
          aria-label={`第 ${index + 1} 步：${item.title.join('')}`} aria-current={index === step ? 'step' : undefined}
          onClick={() => go(index)} />)}
        <span className="fr-step-count" aria-hidden="true">{step + 1} / {steps.length}</span>
      </div>
    </div>
    <div className="fr-tour-visual" key={`${role}-${current.scene}`}>
      <div className="fr-stage">
        <ProductScene id={current.scene} />
      </div>
      <p className="fr-caption"><span className="fr-caption-dot" />{current.caption}</p>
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
export function FirstRunFlow({ stage, role, mode, busy, error, pending, onStartSchool, onCompleteSchool, onReopenSchool,
  onRetrySchool, onCancelPending, onSkipSchool, onDone, onSkip, initialStep = 0, onStepChange }: FirstRunFlowProps) {
  const [step, setStep] = useState(initialStep)
  const onboarding = stage === 'onboarding'
  useEffect(() => { setStep(initialStep) }, [role, initialStep])
  return <main className="first-run" data-stage={stage} data-role={role} data-mode={mode}>
    <header className="fr-top">
      <XunjieLogo format="horizontal" className="fr-brand" label="循阶" />
      <div className="fr-top-actions">
        {onboarding && <button type="button" className="fr-skip" onClick={() => onSkip?.()}>跳过引导</button>}
        <ThemeButton />
      </div>
    </header>
    <div className="fr-body" key={stage + role}>
      {onboarding
        ? <TourView role={role} mode={mode} step={step} setStep={setStep} onDone={onDone} onStepChange={onStepChange} />
        : <ConnectView role={role} pending={pending} busy={busy} error={error}
          onStartSchool={onStartSchool} onCompleteSchool={onCompleteSchool} onReopenSchool={onReopenSchool}
          onRetrySchool={onRetrySchool} onCancelPending={onCancelPending} onSkipSchool={onSkipSchool} />}
    </div>
    <footer className="fr-foot">
      <span>{onboarding ? '跳过引导后，可在设置中重新打开。' : '本机优先 · 数据保存在这台设备'}</span>
      <span>{onboarding ? '← → 切换步骤' : role === 'teacher' ? '教师入口' : '高校课程项目学习空间'}</span>
    </footer>
  </main>
}
