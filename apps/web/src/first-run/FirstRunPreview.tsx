import { useEffect, useRef, useState } from 'react'
import { XunjieLogo } from '@xunjie/ui/brand'
import { Button } from '@xunjie/ui/foundation'
import { FirstRunFlow, type PendingSchoolView } from './FirstRunFlow'
import type { FirstRunMode, FirstRunRole } from './first-run'

type PreviewView = 'connect' | 'student' | 'teacher'

function PreviewBar({ view, onPick }: { view: PreviewView; onPick: (next: PreviewView) => void }) {
  return <div className="fr-preview-bar" role="group" aria-label="设计预览">
    <span className="fr-preview-label">预览</span>
    {(['connect', 'student', 'teacher'] as const).map(item =>
      <button key={item} type="button" className={view === item ? 'active' : ''}
        onClick={() => onPick(item)}>{item === 'connect' ? '连接页' : item === 'student' ? '学生引导' : '教师引导'}</button>)}
    <span className="fr-preview-sep" />
    <button type="button" onClick={() => onPick(view)}>重播</button>
  </div>
}

/**
 * Design review surface (`?welcome=preview`). It exercises the real flow with a
 * simulated school hand-off and never writes first-run state. Not part of the
 * product path; `bare=1` hides the switch for clean captures.
 */
export function FirstRunPreview() {
  const params = new URLSearchParams(location.search)
  const initial = params.get('view')
  const bare = params.get('bare') === '1'
  const [view, setView] = useState<PreviewView>(initial === 'student' || initial === 'teacher' ? initial : 'connect')
  const [step, setStep] = useState(0)
  const [pending, setPending] = useState<PendingSchoolView | null>(null)
  const [mode, setMode] = useState<FirstRunMode>('school')
  const [finished, setFinished] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const role: FirstRunRole = view === 'teacher' ? 'teacher' : 'student'
  const stage = view === 'connect' ? 'connect' : 'onboarding'
  const reset = (next: PreviewView, nextMode: FirstRunMode = 'school') => {
    if (timer.current) clearTimeout(timer.current)
    setPending(null); setMode(nextMode); setFinished(false); setBusy(false); setError(null); setStep(0); setView(next)
  }
  const startSchool = async (endpoint: string) => {
    setBusy(true); setError(null)
    await new Promise(resolve => { timer.current = setTimeout(resolve, 620) })
    setPending({ authorizationUrl: endpoint, authenticated: false })
    setBusy(false)
    timer.current = setTimeout(() => setPending(current => current ? { ...current, authenticated: true } : current), 1500)
  }
  const completeSchool = async () => {
    if (!pending) return
    if (!pending.authenticated) {
      setError('学校认证还没有完成。请先在打开的学校页面登录。')
      return
    }
    setBusy(true)
    await new Promise(resolve => { timer.current = setTimeout(resolve, 420) })
    setBusy(false); setPending(null); setStep(0); setView(role)
  }
  if (finished) return <>
    <main className="first-run fr-preview-done">
      <header className="fr-top"><XunjieLogo format="horizontal" className="fr-brand" label="循阶" /></header>
      <div className="fr-body">
        <div className="fr-done">
          <span className="fr-done-mark"><XunjieLogo format="mark" /></span>
          <h1>{role === 'teacher' ? '教学空间已准备好。' : '学习空间已准备好。'}</h1>
          <p>{mode === 'local'
            ? <>本机学习已记录。<br />下次打开会直接进入学习空间，不会再出现连接页。</>
            : <>学校连接已保存。<br />下次打开会直接进入学习空间。</>}</p>
          <div className="fr-done-actions">
            <Button className="fr-action fr-action--primary" onClick={() => reset(view, mode)}>重新查看引导</Button>
          </div>
        </div>
      </div>
      <footer className="fr-foot"><span>本机优先 · 数据保存在这台设备</span><span>高校课程项目学习空间</span></footer>
    </main>
    {!bare && <PreviewBar view={view} onPick={reset} />}
  </>

  return <>
    <FirstRunFlow stage={stage} role={role} mode={mode} pending={pending} busy={busy} error={error}
      schoolName={pending ? '示例大学' : undefined}
      onStartSchool={startSchool}
      onCompleteSchool={completeSchool}
      onReopenSchool={() => { setError('已重新打开学校登录页。'); }}
      onRetrySchool={() => { if (pending) setPending({ ...pending, expired: false, authenticated: false }) }}
      onCancelPending={() => { setPending(null); setError(null) }}
      onSkipSchool={() => { setPending(null); setMode('local'); setStep(0); setView('student') }}
      onDone={() => setFinished(true)}
      onSkip={() => setFinished(true)}
      initialStep={step}
      onStepChange={setStep} />
    {!bare && <PreviewBar view={view} onPick={reset} />}
  </>

}
