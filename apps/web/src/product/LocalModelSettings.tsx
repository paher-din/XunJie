import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { onDeviceFoldersSchema, onDeviceInstallStateSchema, onDeviceModelProbeSchema, onDeviceModelStatusSchema, type OnDeviceInstallCommand, type OnDeviceInstallState } from '@xunjie/contracts/model-connections'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { toast } from '@xunjie/ui/feedback'
import { ConfirmationDialog } from '@xunjie/ui/foundation'
import { OnDeviceModelSettings, type OnDeviceModelInstallState, type OnDeviceModelSettingsState } from '@xunjie/ui/settings'
import { LocalModelPresence } from './ProductSettings'

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`
function gb(bytes: number, round = Math.round) {
  const hundredths = round(bytes / 10_000_000)
  return `${(hundredths / 100).toFixed(2)} GB`
}
const checkTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hourCycle: 'h23' })
function installView(job: OnDeviceInstallState | null): OnDeviceModelInstallState {
  if (!job || job.phase === 'idle') return { status: 'idle' }
  if (job.phase === 'ready') return { status: 'installed' }
  if (job.phase === 'retained') return { status: 'retained' }
  if (job.phase === 'removing') return { status: 'removing', message: job.error }
  if (job.phase === 'failed') return { status: 'error', message: job.error ?? '配置未完成，请重试。' }
  if (job.phase === 'starting' || job.phase === 'verifying') return { status: 'verifying',
    stage: job.phase === 'starting' ? '正在加载模型并连接个人工作区' : '正在校验并解包' }
  return { status: job.phase, percent: job.totalBytes ? job.downloadedBytes / job.totalBytes * 100 : 0,
    downloaded: gb(job.downloadedBytes), total: gb(job.totalBytes) }
}

export function LocalModelSettings({ identity, namespace, showHeading = false }: {
  identity: SpaceIdentity
  namespace: string
  showHeading?: boolean
}) {
  const [state, setState] = useState<OnDeviceModelSettingsState>({ status: 'closed' })
  const [job, setJob] = useState<OnDeviceInstallState | null>()
  const hasLocal = useContext(LocalModelPresence)?.present
  const [message, setMessage] = useState('')
  const [retainedTarget, setRetainedTarget] = useState<string | null>(null)
  const [removingRetained, setRemovingRetained] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const revision = useRef(0)
  const subject = [identity.environmentId, identity.spaceId, identity.principalId].join('.')
  const storageKey = 'xj.local-model.opened.' + namespace + '.' + subject
  const closeSetup = useCallback(() => {
    sessionStorage.removeItem(storageKey)
    setState({ status: 'closed' })
    setMessage('')
  }, [storageKey])
  const request = useCallback((route: string, signal: AbortSignal, body?: object, timeoutMs = 12_000) => fetch('/api/learning/models/on-device/' + route, {
    headers: { 'x-xj-space': 'personal', 'x-xj-namespace': namespace, 'x-xj-expected-subject': subject,
      ...(body ? { 'content-type': 'application/json' } : {}) }, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  }), [namespace, subject])

  const readInstall = useCallback(async (signal: AbortSignal) => {
    const reply = await request('install', signal)
    if (reply.status === 404) return null
    if (!reply.ok) throw Error('Install status unavailable')
    return onDeviceInstallStateSchema.parse(await reply.json())
  }, [request])

  const browse = useCallback(async (path: string | undefined, signal: AbortSignal) => {
    const response = await request('folders', signal, path ? { path } : {})
    if (!response.ok) throw Error('Folder unavailable')
    const listing = onDeviceFoldersSchema.parse(await response.json())
    return { ...listing, free: gb(listing.freeBytes, Math.floor) }
  }, [request])

  const detect = useCallback(async (notifyUnsupported = false) => {
    pending.current?.abort()
    const run = new AbortController()
    pending.current = run
    ++revision.current
    setState({ status: 'loading' })
    setMessage('')
    try {
      const response = await request('probe', run.signal)
      if (!response.ok) throw new Error('Device detection unavailable')
      const result = onDeviceModelProbeSchema.parse(await response.json())
      if (run.signal.aborted) return
      if (result.status === 'unsupported') {
        setJob(null)
        const isMac = result.platform === 'darwin' || (!result.platform && /\bMac(?:intosh| OS X)\b/i.test(navigator.userAgent))
        const unsupportedMessage = isMac
          ? 'Mac 端暂不支持配置本地模型，目前仅支持 Windows x64 电脑。请切换至「云端模型」管理云端连接。'
          : '当前设备暂不支持配置本地模型，目前仅支持 Windows x64 电脑。请切换至「云端模型」管理云端连接。'
        setState({ status: 'unsupported', message: unsupportedMessage })
        if (notifyUnsupported) {
          toast.info(isMac ? 'Mac 端暂不支持配置本地模型' : '当前设备暂不支持配置本地模型', { id: 'on-device-model-unsupported' })
        }
        return
      }
      const [active, installation] = await Promise.all([
        request('status', run.signal).then(async reply =>
          reply.ok ? onDeviceModelStatusSchema.parse(await reply.json()) : null).catch(() => null),
        readInstall(run.signal),
      ])
      if (run.signal.aborted) return
      setJob(installation)
      if (installation?.phase === 'ready') window.dispatchEvent(new Event('xj:model-selection-changed'))
      const model = active ? null : result.recommendation
      const location = installation?.location
      const freeBytes = location ? location.freeBytes : result.freeDiskBytes
      const shortfall = model && freeBytes !== null ? model.requiredDiskBytes - freeBytes : 0
      setState({ status: 'detected', device: { cpu: result.cpu, graphics: result.graphics,
        memory: gib(result.memoryBytes), freeMemory: gib(result.freeMemoryBytes), freeDisk: freeBytes === null ? '暂不可用' : gb(freeBytes, Math.floor),
        checkedAt: checkTime.format(new Date()) },
        ...(location ? { location: location.path } : {}),
        ...(active ? { activeModel: { name: active.modelId === 'wepocketmodel-4b' ? 'WePocketModel 1.0 4B' : 'WePocketModel 1.0 2B',
          backend: active.backend === 'cuda' ? 'CUDA' : 'CPU · GGUF', ready: active.ready, contextWindow: active.contextWindow,
          maxOutputTokens: active.maxOutputTokens, selected: installation?.selected } } : {}),
        recommendation: model ? { model: model.model, backend: model.backend,
          download: gb(model.downloadBytes), space: gb(model.requiredDiskBytes, Math.ceil), locationUnavailable: freeBytes === null,
          ...(shortfall > 0 ? { shortfall: gb(shortfall, Math.ceil) } : {}) } : null })
    } catch {
      if (!run.signal.aborted) setState({ status: 'error' })
    } finally {
      if (pending.current === run) pending.current = null
    }
  }, [request, readInstall])

  useEffect(() => {
    setState({ status: 'closed' }); setJob(undefined); setMessage('')
    const refresh = async (event?: Event) => {
      pending.current?.abort()
      const run = new AbortController()
      pending.current = run
      ++revision.current
      try {
        const next = await readInstall(run.signal)
        if (run.signal.aborted) return
        setJob(next)
        if (next?.phase === 'ready' || (event && (!next || next.phase === 'idle'))) {
          closeSetup()
        } else if (next && next.phase !== 'idle' || sessionStorage.getItem(storageKey)) {
          await detect()
        }
      } catch {
        if (!run.signal.aborted) { setJob(null); setState({ status: 'error' }) }
      } finally { if (pending.current === run) pending.current = null }
    }
    void refresh()
    window.addEventListener('xj:local-model-install-changed', refresh)
    return () => {
      window.removeEventListener('xj:local-model-install-changed', refresh)
      ++revision.current; pending.current?.abort()
    }
  }, [closeSetup, detect, readInstall, storageKey])
  const polling = job?.phase === 'downloading' || job?.phase === 'verifying' || job?.phase === 'starting' || job?.phase === 'removing' && !job.error
  useEffect(() => {
    if (!polling) return
    const run = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      const current = revision.current
      try {
        const response = await request('install', run.signal)
        if (!response.ok) throw Error()
        const next = onDeviceInstallStateSchema.parse(await response.json())
        if (run.signal.aborted || current !== revision.current) return
        setMessage(''); setJob(next)
        if (next.phase === 'ready' || next.phase === 'idle') {
          closeSetup()
          window.dispatchEvent(new Event('xj:model-selection-changed'))
        }
      } catch { if (!run.signal.aborted && current === revision.current) setMessage('暂时无法读取安装进度，正在重新连接。') }
      finally { if (!run.signal.aborted) timer = setTimeout(poll, 800) }
    }
    timer = setTimeout(poll, 400)
    return () => { run.abort(); clearTimeout(timer) }
  }, [polling, request, closeSetup])

  async function command(input: OnDeviceInstallCommand) {
    if (pending.current) return false
    const { action } = input
    const removal = action === 'retry-removal' || action === 'remove-retained-files'
    const run = new AbortController()
    pending.current = run; ++revision.current; setMessage('')
    try {
      const response = await request('install', run.signal, input, removal ? 180_000 : undefined)
      if (!response.ok) throw Error()
      const next = onDeviceInstallStateSchema.parse(await response.json())
      if (run.signal.aborted) return false
      setJob(next)
      if (next.phase === 'ready' || (removal && next.phase === 'idle')) {
        closeSetup()
        window.dispatchEvent(new Event('xj:model-selection-changed'))
      } else if (action === 'location' || removal) await detect()
      return true
    } catch {
      if (!run.signal.aborted && removal) await detect()
      else if (!run.signal.aborted && action !== 'location') setMessage(action === 'start'
        ? '无法开始下载，请确认位置可写、空间充足，再重新检测。' : '操作结果尚未确认，请重新检测安装状态。')
      return false
    }
    finally { if (pending.current === run) pending.current = null }
  }
  async function removeRetained() {
    if (!retainedTarget || removingRetained) return
    setRemovingRetained(true)
    try { await command({ action: 'remove-retained-files', connectionId: retainedTarget }) }
    finally { setRemovingRetained(false); setRetainedTarget(null) }
  }

  const retainedConnectionId = job?.retainedConnectionId
  if (job === undefined || job?.phase === 'ready' || hasLocal && (!job || job.phase === 'idle') && state.status !== 'error') return null
  return (
    <><OnDeviceModelSettings
      state={state}
      install={installView(job)}
      showHeading={showHeading}
      onConfigure={() => { sessionStorage.setItem(storageKey, '1'); void detect(true) }}
      onRetryRemoval={() => void command({ action: 'retry-removal' })}
      {...(retainedConnectionId ? { onRemoveRetainedFiles: () => setRetainedTarget(retainedConnectionId) } : {})}
      {...(job ? { onInstall: () => void command({ action: 'start', path: job.location?.path }), onPauseInstall: () => void command({ action: 'pause' }),
        onResumeInstall: () => void command({ action: 'resume' }), onCancelInstall: () => void command({ action: 'cancel' }) } : {})}
      {...(job?.location && job.phase === 'idle' ? { onBrowseFolder: browse, onChooseFolder: (path: string) => command({ action: 'location', path }) } : {})}
    />{message && <p role="alert">{message}</p>}
    <ConfirmationDialog open={!!retainedTarget} title="删除已下载的模型文件？" description="将从安装磁盘移除此模型的文件。历史对话会保留。"
      confirmLabel="删除" busy={removingRetained} onClose={() => setRetainedTarget(null)} onConfirm={() => void removeRetained()} /></>
  )
}
