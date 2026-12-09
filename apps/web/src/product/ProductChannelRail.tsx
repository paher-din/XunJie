import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import * as Dialog from '@radix-ui/react-dialog'
import QRCode from 'qrcode'
import { Icon } from '@xunjie/ui/icons'
import { toast } from '@xunjie/ui/feedback'
import { assistantChannelKindLabels, assistantChannelHomeSchema, type AssistantChannelBinding, type AssistantChannelHome,
  type AssistantChannelKind, type AssistantChannelLogin } from '@xunjie/contracts/assistant-channels'
import { chinaTimeString } from '@xunjie/contracts/scheduled-tasks'
import type { ChannelsTasksClient } from './channels-tasks'
import './channels-tasks.css'

const KINDS: readonly AssistantChannelKind[] = ['wechat', 'feishu']
const ICONS: Record<AssistantChannelKind, 'chat-round-dots' | 'send'> = { wechat: 'chat-round-dots', feishu: 'send' }

/** 最近一次通道状态：重新挂载先按它画出来，再静默核对。刷新失败只影响下一次核对，不打回骨架。 */
const HOME_CACHE = 'xj.assistant-channels.v1'
function readChannelHome(key: string): AssistantChannelHome | null {
  try {
    const raw = sessionStorage.getItem(`${HOME_CACHE}.${key}`)
    if (!raw) return null
    const parsed = assistantChannelHomeSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch { return null }
}
function cacheChannelHome(key: string, home: AssistantChannelHome) {
  try { sessionStorage.setItem(`${HOME_CACHE}.${key}`, JSON.stringify(home)) } catch { /* 缓存只服务首帧 */ }
}
type Rebind = 'continue' | 'archive' | 'delete'
type DialogState =
  | { step: 'choose' }
  | { step: 'rebind' | 'qr' | 'unbind'; kind: AssistantChannelKind }
const REBIND_LABELS: Record<Rebind, string> = { continue: '接续原来的对话', archive: '归档原来的对话，新开一条',
  delete: '删除原来的对话，新开一条' }

/** 二维码可能直接是图片，也可能是一段需要编码的链接；先试图片，失败再自己画。 */
function ChannelQr({ value, forceEncode }: { value: string; forceEncode: boolean }) {
  const [imageFailed, setImageFailed] = useState(false)
  const [encoded, setEncoded] = useState('')
  const direct = !forceEncode && !imageFailed && (value.startsWith('data:image/') || /\.(?:png|jpe?g|svg|webp)(?:\?|$)/i.test(value))
  useEffect(() => {
    if (direct) return
    let live = true
    void QRCode.toDataURL(value, { width: 208, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#1f2328', light: '#ffffff' } })
      .then(url => { if (live) setEncoded(url) }, () => { if (live) setEncoded('') })
    return () => { live = false }
  }, [value, direct])
  if (direct) return <img className="channel-qr" src={value} alt="扫码绑定二维码" onError={() => setImageFailed(true)} />
  return encoded ? <img className="channel-qr" src={encoded} alt="扫码绑定二维码" />
    : <div className="channel-qr channel-qr-empty" aria-hidden="true"><span className="st-spinner" data-motion="essential" /></div>
}

function channelStateLabel(binding?: AssistantChannelBinding) {
  if (!binding) return '未连接'
  return binding.state === 'connected' ? '已连接' : '已解绑'
}

export function ProductChannelRail({ client, scopeKey, enabled, readOnly, onOpenSession, variant = 'rail' }: {
  client: ChannelsTasksClient
  scopeKey: string
  enabled: boolean
  readOnly: boolean
  onOpenSession: (sessionId: string) => void
  /** 侧栏是紧凑行；设置页同一套绑定操作放进「IM 通道」页签。 */
  variant?: 'rail' | 'settings'
}) {
  /** 同一台电脑上的设置页与侧栏共用一份通道状态；缓存键带命名空间，换环境不会串号。 */
  const cacheKey = `${client.subject.namespace}:${scopeKey}`
  const [home, setHome] = useState<AssistantChannelHome | null>(() => readChannelHome(cacheKey))
  const [error, setError] = useState('')
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [login, setLogin] = useState<AssistantChannelLogin | null>(null)
  const [starting, setStarting] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const [deleteConfirm, setDeleteConfirm] = useState(false)
  const [rebind, setRebind] = useState<Rebind | null>(null)
  const [menu, setMenu] = useState<{ kind: AssistantChannelKind; top: number; left: number } | null>(null)
  const menuKind = menu?.kind ?? null
  const poll = useRef<number | undefined>(undefined)
  const successTimer = useRef<number | undefined>(undefined)
  const startEpoch = useRef(0)
  const [busyKind, setBusyKind] = useState<AssistantChannelKind | null>(null)

  const load = useCallback(async () => {
    if (!enabled) return
    try {
      const next = await client.channels()
      cacheChannelHome(cacheKey, next)
      setHome(next); setError('')
    } catch (cause) {
      // 旧数据仍在时保留列表：核对失败不该把已画出来的绑定打回骨架。
      setError(cause instanceof Error ? cause.message : '通道状态暂时无法读取。')
    }
  }, [client, enabled, cacheKey])
  /** 换空间才换数据；重新核对（同一空间、新的客户端对象）不再清空已画出的绑定。 */
  const scope = useRef(cacheKey)
  useEffect(() => {
    if (scope.current === cacheKey) return
    scope.current = cacheKey
    setHome(readChannelHome(cacheKey)); setError('')
  }, [cacheKey])
  useEffect(() => { void load() }, [load])
  useEffect(() => () => {
    window.clearInterval(poll.current)
    window.clearTimeout(successTimer.current)
  }, [])
  useEffect(() => {
    if (!menuKind) return
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || (!event.target.closest('.agent-channel-menu-shell') && !event.target.closest('.agent-channel-menu'))) setMenu(null)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(null) }
    const scroll = () => setMenu(null)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    window.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', scroll, true)
    }
  }, [menuKind])
  const stopPolling = () => { window.clearInterval(poll.current); poll.current = undefined }

  const close = () => {
    startEpoch.current += 1
    stopPolling()
    window.clearTimeout(successTimer.current)
    if (login && ['waiting', 'scanned'].includes(login.state)) void client.cancelLogin(login.loginId).catch(() => {})
    setDialog(null); setLogin(null); setDialogError(''); setStarting(false); setDeleteConfirm(false); setRebind(null); setMenu(null)
  }

  const watch = (loginId: string) => {
    stopPolling()
    poll.current = window.setInterval(() => {
      void client.login(loginId).then(next => {
        setLogin(next)
        if (next.state === 'confirmed') {
          stopPolling(); void load()
          successTimer.current = window.setTimeout(() => { setDialog(null); setLogin(null) }, 900)
        } else if (next.state === 'expired' || next.state === 'failed') stopPolling()
      }, () => { stopPolling(); setDialogError('扫码状态暂时读不到，请重新出码。') })
    }, 1400)
  }

  const begin = async (kind: AssistantChannelKind, rebind: Rebind | null) => {
    if (readOnly || home?.status.available === false) return
    const epoch = ++startEpoch.current
    setStarting(true); setDialogError(''); setRebind(rebind)
    try {
      const started = await client.startLogin(kind, rebind)
      if (epoch !== startEpoch.current) {
        if (started.state === 'waiting' || started.state === 'scanned') void client.cancelLogin(started.loginId).catch(() => {})
        return
      }
      setLogin(started); setDialog({ step: 'qr', kind })
      watch(started.loginId)
    } catch (cause) {
      if (epoch === startEpoch.current) setDialogError(cause instanceof Error ? cause.message : '暂时无法生成二维码。')
    }
    finally { if (epoch === startEpoch.current) setStarting(false) }
  }

  const chooseKind = (kind: AssistantChannelKind) => {
    setMenu(null); setDeleteConfirm(false); setDialogError(''); setRebind(null)
    const existing = home?.bindings.find(item => item.kind === kind)
    if (existing) setDialog({ step: 'rebind', kind })
    else { setDialog({ step: 'qr', kind }); void begin(kind, null) }
  }

  const openUnbind = (kind: AssistantChannelKind) => {
    setMenu(null); setDialogError('')
    setDialog({ step: 'unbind', kind })
  }

  const unbind = async (kind: AssistantChannelKind) => {
    if (busyKind || readOnly) return
    setBusyKind(kind); setDialogError('')
    try {
      await client.unbind(kind); await load()
      setDialog(null)
      toast.success(`已解绑${assistantChannelKindLabels[kind]}，原来的对话仍然可以查看。`)
    } catch (cause) {
      setDialogError(cause instanceof Error ? cause.message : '解绑没有完成。')
    } finally { setBusyKind(null) }
  }

  if (!enabled) return null
  const bindings = home?.bindings ?? []
  const unavailable = home?.status.available === false
  const managementDisabled = readOnly || unavailable
  const currentBinding = dialog?.step === 'rebind' || dialog?.step === 'unbind' || dialog?.step === 'qr'
    ? bindings.find(item => item.kind === dialog.kind) : undefined

  const row = (kind: AssistantChannelKind, binding?: AssistantChannelBinding) => {
    const connected = binding?.state === 'connected'
    const needsAttention = connected && !!binding?.notice
    const stateLabel = needsAttention ? '待重连' : channelStateLabel(binding)
    const account = connected ? binding!.accountName
      : binding ? variant === 'settings' ? '原对话仍可查看' : '已解绑 · 对话可查看' : '还没有连接'
    return <div key={kind} data-kind={kind}
      className={'agent-channel-row' + (connected ? ' is-connected' : binding ? ' is-unbound' : ' is-empty')}>
      <button type="button" className="agent-channel-open" disabled={!binding}
        onClick={() => binding && onOpenSession(binding.sessionId)}
        aria-label={binding ? `${connected ? '打开' : '查看'}${assistantChannelKindLabels[kind]}通道对话` : undefined}>
        <span className="agent-channel-icon" data-kind={kind}><Icon name={ICONS[kind]} size={16} /></span>
        <span className="agent-channel-text">
          <span className="agent-channel-title">
            <span className="agent-channel-name">{assistantChannelKindLabels[kind]}</span>
            {variant === 'settings' && binding && <span className={'agent-channel-pill ' + (needsAttention ? 'is-warn' : connected ? 'is-on' : 'is-off')}>
              <span aria-hidden="true" />{stateLabel}</span>}
          </span>
          <span className="agent-channel-account">{account}</span>
        </span>
      </button>
      <div className="agent-channel-actions">
        {variant === 'settings' ? <>
          {connected && <>
            <button type="button" className="agent-channel-text-action" disabled={managementDisabled}
              onClick={() => { setDeleteConfirm(false); setDialogError(''); setDialog({ step: 'rebind', kind }) }}>重新绑定</button>
            <button type="button" className="agent-channel-text-action is-danger" disabled={managementDisabled || busyKind === kind}
              onClick={() => openUnbind(kind)}>解绑</button>
          </>}
          {binding?.state === 'unbound' && <button type="button" className="outline agent-channel-connect"
            disabled={managementDisabled || starting} onClick={() => { setDeleteConfirm(false); setDialogError(''); setDialog({ step: 'rebind', kind }) }}>
            重新连接</button>}
          {!binding && <button type="button" className="outline agent-channel-connect"
            disabled={managementDisabled || starting} onClick={() => chooseKind(kind)}>连接</button>}
        </> : <>
          {connected && <div className="agent-channel-menu-shell">
            <button type="button" className="agent-channel-more" aria-label={`${assistantChannelKindLabels[kind]}通道操作`}
              aria-haspopup="menu" aria-expanded={menuKind === kind} disabled={managementDisabled}
              onClick={event => {
                const rect = event.currentTarget.getBoundingClientRect()
                const height = 76
                const top = rect.bottom + 4 + height > window.innerHeight ? rect.top - height - 4 : rect.bottom + 4
                setMenu(menuKind === kind ? null : { kind, top, left: Math.min(Math.max(8, rect.right - 136), window.innerWidth - 144) })
              }}>
              <Icon name="menu-dots" size={16} />
            </button>
          </div>}
          {binding?.state === 'unbound' && <button type="button" className="agent-channel-rebind"
            disabled={managementDisabled || starting} onClick={() => { setDeleteConfirm(false); setDialogError(''); setDialog({ step: 'rebind', kind }) }}>
            重绑</button>}
          {!binding && <button type="button" className="agent-channel-rebind"
            disabled={managementDisabled || starting} onClick={() => chooseKind(kind)}>连接</button>}
        </>}
      </div>
    </div>
  }

  const title = dialog?.step === 'choose' ? '连接手机通道'
    : dialog?.step === 'qr' ? `连接${assistantChannelKindLabels[dialog.kind]}`
      : dialog?.step === 'rebind' ? `重新绑定${assistantChannelKindLabels[dialog.kind]}`
        : dialog?.step === 'unbind' ? `解绑${assistantChannelKindLabels[dialog.kind]}` : ''
  const qrConfirmed = login?.state === 'confirmed'
  const qrBlocked = login?.state === 'expired' || login?.state === 'failed'
  const qrOverlay = login?.state === 'scanned' || login?.state === 'expired' || qrConfirmed
  const qrStartFailed = dialog?.step === 'qr' && !login && !!dialogError
  const qrUnavailable = qrStartFailed || login?.state === 'failed'
  const qrPreparing = dialog?.step === 'qr' && !login?.qrContent && !qrConfirmed && !qrBlocked && !qrStartFailed
  const qrStep = qrConfirmed ? 3 : login?.state === 'scanned' ? 2 : 1
  const qrStatus = qrConfirmed ? ['已连接', '正在刷新通道，马上就能在这里打开对话。']
    : login?.state === 'scanned' ? ['已扫码', `请在手机上确认登录${dialog?.step === 'qr' ? assistantChannelKindLabels[dialog.kind] : ''}。`]
      : login?.state === 'expired' ? ['二维码已过期', '重新出码后再扫一次。']
        : login?.state === 'failed' ? ['这次连接没有完成', login.message ?? '请重新出码，或稍后再试。']
          : qrStartFailed ? ['这次连接没有完成', '可以重新出码，或稍后再试。']
            : qrPreparing ? ['正在生成二维码', '请稍候，马上就好。']
              : ['等待扫码', `打开${dialog?.step === 'qr' ? assistantChannelKindLabels[dialog.kind] : '手机'}扫一扫，对准二维码。`]

  return <div className={'agent-channel-rail' + (variant === 'settings' ? ' is-settings' : '') + (bindings.length ? ' has-bindings' : '')}
    aria-label={variant === 'settings' ? 'IM 通道绑定' : '手机通道'}>
    {home ? <>
      {unavailable && <p className="agent-channel-notice" role="status">
        <Icon name="danger-triangle" size={14} />{home.status.reason ?? '这台电脑暂时不能连接手机通道。'}</p>}
      {variant === 'settings' ? <div className="channel-settings-list">
        {KINDS.map(kind => row(kind, bindings.find(item => item.kind === kind)))}
      </div> : bindings.length ? <div className="channel-rail-list">
        {KINDS.map(kind => row(kind, bindings.find(item => item.kind === kind)))}
      </div> : <button type="button" className="agent-channel-addrow" disabled={managementDisabled}
        onClick={() => { setDialogError(''); setDialog({ step: 'choose' }) }}>
        <Icon name="add" size={14} /><span>连接微信或飞书</span>
      </button>}
      {bindings.filter(item => item.notice).map(item => <p className="agent-channel-notice" role="status" key={item.bindingId}>
        <Icon name="danger-triangle" size={14} />{item.notice}</p>)}
    </> : error ? <p className="agent-channel-error" role="alert">
      <Icon name="danger-triangle" size={14} /><span>{error}</span>
      <button type="button" className="agent-side-clear" onClick={() => void load()}>重试</button>
    </p> : variant === 'settings'
      // 设置页的占位就是最终卡片的两行：名称先落位，读到的账号替换「正在读取」，面板高度不跳。
      ? <div className="channel-settings-list is-loading" role="status" aria-busy="true" aria-label="正在读取通道">
        {KINDS.map(kind => <div className="agent-channel-row is-loading" key={kind}>
          <span className="agent-channel-icon" data-kind={kind}><Icon name={ICONS[kind]} size={16} /></span>
          <span className="agent-channel-text">
            <span className="agent-channel-title"><span className="agent-channel-name">{assistantChannelKindLabels[kind]}</span></span>
            <span className="agent-channel-account">正在读取绑定…</span>
          </span>
        </div>)}
      </div>
      : <div className="agent-channel-loading" role="status" aria-label="正在读取通道">
        <span /><span />
      </div>}

    <Dialog.Root open={dialog !== null} onOpenChange={open => { if (!open) close() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay pc-overlay" />
        <Dialog.Content className="st-dialog channel-dialog" aria-describedby={undefined}>
          <div className="st-dialog-head">
            <Dialog.Title className="st-dialog-title">{title}</Dialog.Title>
            <Dialog.Close className="pc-x" aria-label="关闭"><Icon name="close" size={18} /></Dialog.Close>
          </div>
          <div className="st-dialog-body">
            {dialog?.step === 'choose' && <div className="channel-choices">
              <p className="channel-dialog-note">选一个通道，用手机扫码。绑定后，手机上的私聊会成为一条主页对话。</p>
              {KINDS.map(kind => <button key={kind} type="button" className="channel-choice" data-kind={kind}
                disabled={starting} onClick={() => chooseKind(kind)}>
                <span className="agent-channel-icon" data-kind={kind}><Icon name={ICONS[kind]} size={18} /></span>
                <span className="channel-choice-copy"><strong>{assistantChannelKindLabels[kind]}</strong>
                  <small>{kind === 'wechat' ? '用微信扫码，在这里接着回消息。' : '用能创建应用的飞书账号扫码。'}</small></span>
                <Icon name="arrow-right" size={14} className="channel-choice-arrow" />
              </button>)}
              <p className="channel-fineprint"><Icon name="shield-check" size={14} />
                绑定只保存在这台电脑。助手只回复你本人的私聊。</p>
              {dialogError && <p className="channel-dialog-error" role="alert">{dialogError}</p>}
            </div>}
            {dialog?.step === 'rebind' && <div className="channel-choices">
              <p className="channel-dialog-note">{currentBinding?.state === 'unbound' ? '这台电脑之前绑定过' : '这台电脑已经绑定了'}{assistantChannelKindLabels[dialog.kind]}
                {currentBinding && currentBinding.accountName !== assistantChannelKindLabels[dialog.kind] ? `（${currentBinding.accountName}）` : ''}。重新扫码前，先决定原来的对话怎么处理。</p>
              {(['continue', 'archive'] as const).map(choice => <button key={choice} type="button" className="channel-choice"
                data-kind={dialog.kind} disabled={starting} onClick={() => void begin(dialog.kind, choice)}>
                <span className="agent-channel-icon" data-kind={dialog.kind}><Icon name={choice === 'continue' ? 'refresh' : 'archive'} size={18} /></span>
                <span className="channel-choice-copy"><strong>{REBIND_LABELS[choice]}</strong>
                  <small>{choice === 'continue' ? '原账号和历史都保留，扫码后接着用。' : '原对话转成可回看的记录，新账号从空对话开始。'}</small></span>
              </button>)}
              <div className="channel-danger-zone">
                <p className="channel-danger-label">或者，从一条空对话重新开始</p>
                <button type="button" className="channel-choice is-danger" disabled={starting}
                  onClick={() => setDeleteConfirm(true)}>
                  <span className="agent-channel-icon is-danger"><Icon name="trash-bin-trash" size={18} /></span>
                  <span className="channel-choice-copy"><strong>{REBIND_LABELS.delete}</strong>
                    <small>原对话和运行历史都会删除，不能恢复。</small></span>
                </button>
                {deleteConfirm && <div className="channel-danger-confirm" role="alert">
                  <p>删除后不能恢复。确定删除原来的对话并继续扫码？</p>
                  <div className="channel-danger-actions">
                    <button type="button" className="outline" onClick={() => setDeleteConfirm(false)}>取消</button>
                    <button type="button" className="outline danger" disabled={starting}
                      onClick={() => void begin(dialog.kind, 'delete')}>{starting ? '正在开始…' : '删除并继续'}</button>
                  </div>
                </div>}
              </div>
              {dialogError && <p className="channel-dialog-error" role="alert">{dialogError}</p>}
            </div>}
            {dialog?.step === 'qr' && <div className="channel-qr-panel">
              <div className="channel-scan-steps" aria-label="连接步骤">
                {['扫码', '手机确认', '开始对话'].map((label, index) => <span key={label}
                  className={index + 1 < qrStep ? 'is-done' : index + 1 === qrStep ? 'is-current' : ''}
                  aria-current={index + 1 === qrStep ? 'step' : undefined}>
                  <i aria-hidden="true">{index + 1 < qrStep ? <Icon name="check" size={11} /> : index + 1}</i>{label}</span>)}
              </div>
              <div className={'channel-qr-stage' + (qrBlocked ? ' is-expired' : '')}>
                {login?.qrContent && login.state !== 'failed' ? <ChannelQr value={login.qrContent} forceEncode={dialog.kind === 'feishu'} />
                  : <div className="channel-qr channel-qr-empty" role={qrUnavailable ? 'status' : undefined} aria-hidden={!qrUnavailable || undefined}>
                    {qrUnavailable ? '二维码没有生成' : <span className="st-spinner" data-motion="essential" aria-hidden="true" />}</div>}
                {login?.state === 'scanned' && <div className="channel-qr-overlay" role="status">
                  <Icon name="check-circle" size={26} /><strong>已扫码</strong><span>请在手机上确认</span></div>}
                {qrConfirmed && <div className="channel-qr-overlay is-success" role="status">
                  <Icon name="check-circle" size={26} /><strong>已连接</strong><span>正在打开通道</span></div>}
                {login?.state === 'expired' && <div className="channel-qr-overlay is-expired" role="status">
                  <Icon name="clock-circle" size={26} /><strong>二维码已过期</strong><span>重新出码后再扫</span></div>}
              </div>
              {!qrOverlay && <div className={'channel-scan-state' + (qrBlocked ? ' is-muted' : '')} role="status">
                <strong>{qrStatus[0]}</strong><span>{qrStatus[1]}</span>
              </div>}
              <div className="channel-qr-meta">
                <span><Icon name="shield-check" size={13} />扫码后，只把这台电脑和你的账号绑定</span>
                {login?.expiresAt && !qrPreparing && !qrBlocked && !qrConfirmed && <span>二维码在 {chinaTimeString(new Date(login.expiresAt))} 前有效</span>}
              </div>
              {dialogError && <p className="channel-dialog-error" role="alert">{dialogError}</p>}
              {(qrBlocked || qrStartFailed) && <button type="button" className="outline" disabled={starting}
                onClick={() => void begin(dialog.kind, rebind)}>{starting ? '正在重新出码…' : '重新出码'}</button>}
            </div>}
            {dialog?.step === 'unbind' && <div className="channel-unbind">
              <div className="channel-unbind-head">
                <span className="agent-channel-icon is-danger"><Icon name="logout-2" size={18} /></span>
                <div><strong>{assistantChannelKindLabels[dialog.kind]}{currentBinding && currentBinding.accountName !== assistantChannelKindLabels[dialog.kind] ? ` · ${currentBinding.accountName}` : ''}</strong>
                  <p>解绑后，手机上的消息不再进来，助手也不会再推送到手机。原来的对话不会删除，可以随时重新绑定。</p></div>
              </div>
              {dialogError && <p className="channel-dialog-error" role="alert">{dialogError}</p>}
            </div>}
          </div>
          {dialog?.step === 'unbind' && <div className="st-dialog-foot channel-dialog-foot">
            <button type="button" className="outline" onClick={close} disabled={busyKind !== null}>取消</button>
            <button type="button" className="outline danger" disabled={busyKind !== null}
              onClick={() => void unbind(dialog.kind)}>{busyKind ? '正在解绑…' : '解绑'}</button>
          </div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {menu && createPortal(<div className="agent-channel-menu is-floating" role="menu"
      style={{ top: menu.top, left: menu.left }}>
      <button type="button" role="menuitem" onClick={() => {
        setMenu(null); setDeleteConfirm(false); setDialogError(''); setDialog({ step: 'rebind', kind: menu.kind })
      }}><Icon name="refresh" size={14} />重新绑定</button>
      <button type="button" role="menuitem" className="is-danger" onClick={() => openUnbind(menu.kind)}>
        <Icon name="logout-2" size={14} />解绑</button>
    </div>, document.body)}
  </div>
}
