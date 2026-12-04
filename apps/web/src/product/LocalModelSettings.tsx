import { useCallback, useEffect, useRef, useState } from 'react'
import { onDeviceFoldersSchema, onDeviceInstallStateSchema, onDeviceModelProbeSchema, onDeviceModelStatusSchema, type OnDeviceInstallState } from '@xunjie/contracts/model-connections'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { toast } from '@xunjie/ui/feedback'
import { OnDeviceModelSettings, type OnDeviceModelInstallState, type OnDeviceModelSettingsState } from '@xunjie/ui/settings'

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`
function gb(bytes: number, round = Math.round) {
  const hundredths = round(bytes / 10_000_000)
  return `${(hundredths / 100).toFixed(2)} GB`
}
const checkTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hourCycle: 'h23' })
function installView(job: OnDeviceInstallState | null): OnDeviceModelInstallState {
  if (!job || job.phase === 'idle') return { status: 'idle' }
  if (job.phase === 'ready') return { status: 'installed' }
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
  const [job, setJob] = useState<OnDeviceInstallState | null>(null)
  const [message, setMessage] = useState('')
  const pending = useRef<AbortController | null>(null)
  const revision = useRef(0)
  const subject = [identity.environmentId, identity.spaceId, identity.principalId].join('.')
  const storageKey = 'xj.local-model.opened.' + namespace + '.' + subject
  const request = useCallback((route: string, signal: AbortSignal, body?: Record<string, string>) => fetch('/api/learning/models/on-device/' + route, {
    headers: { 'x-xj-space': 'personal', 'x-xj-namespace': namespace, 'x-xj-expected-subject': subject,
      ...(body ? { 'content-type': 'application/json' } : {}) }, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]), ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  }), [namespace, subject])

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
          ? 'Mac 端暂不支持配置本机模型，目前仅支持 Windows x64 电脑。请切换至「云端模型」管理云端连接。'
          : '当前设备暂不支持配置本机模型，目前仅支持 Windows x64 电脑。请切换至「云端模型」管理云端连接。'
        setState({ status: 'unsupported', message: unsupportedMessage })
        if (notifyUnsupported) {
          toast.info(isMac ? 'Mac 端暂不支持配置本机模型' : '当前设备暂不支持配置本机模型', { id: 'on-device-model-unsupported' })
        }
        return
      }
      const [active, installation] = await Promise.all([
        request('status', run.signal).then(async reply =>
          reply.ok ? onDeviceModelStatusSchema.parse(await reply.json()) : null).catch(() => null),
        request('install', run.signal).then(async reply => {
          if (reply.status === 404) return null
          if (!reply.ok) throw Error()
          return onDeviceInstallStateSchema.parse(await reply.json())
        }),
      ])
      if (run.signal.aborted) return
      setJob(installation)
      if (installation?.phase === 'ready' && installation.selected) window.dispatchEvent(new Event('xj:model-selection-changed'))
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
  }, [request])

  useEffect(() => {
    setState({ status: 'closed' }); setJob(null); setMessage('')
    if (sessionStorage.getItem(storageKey)) void detect()
    return () => { ++revision.current; pending.current?.abort() }
  }, [detect, storageKey])
  const polling = job?.phase === 'downloading' || job?.phase === 'verifying' || job?.phase === 'starting'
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
        if (next.phase === 'ready') { await detect(); return }
      } catch { if (!run.signal.aborted && current === revision.current) setMessage('暂时无法读取安装进度，正在重新连接。') }
      finally { if (!run.signal.aborted) timer = setTimeout(poll, 800) }
    }
    timer = setTimeout(poll, 400)
    return () => { run.abort(); clearTimeout(timer) }
  }, [polling, request, detect])

  async function command(action: 'start' | 'pause' | 'resume' | 'cancel' | 'select' | 'location', path?: string) {
    if (pending.current) return false
    const run = new AbortController()
    pending.current = run; ++revision.current; setMessage('')
    try {
      const response = await request('install', run.signal, path ? { action, path } : { action })
      if (!response.ok) throw Error()
      const next = onDeviceInstallStateSchema.parse(await response.json())
      if (run.signal.aborted) return false
      setJob(next)
      if (next.phase === 'ready' || action === 'location') await detect()
      return true
    } catch {
      if (!run.signal.aborted && action !== 'location') setMessage(action === 'start'
        ? '无法开始下载，请确认位置可写、空间充足，再重新检测。' : '操作结果尚未确认，请重新检测安装状态。')
      return false
    }
    finally { if (pending.current === run) pending.current = null }
  }

  return (
    <><OnDeviceModelSettings
      state={state}
      install={installView(job)}
      showHeading={showHeading}
      onConfigure={() => { sessionStorage.setItem(storageKey, '1'); void detect(true) }}
      {...(job ? { onInstall: () => void command('start', job.location?.path), onPauseInstall: () => void command('pause'),
        onResumeInstall: () => void command('resume'), onCancelInstall: () => void command('cancel') } : {})}
      {...(job?.location && job.phase === 'idle' ? { onBrowseFolder: browse, onChooseFolder: (path: string) => command('location', path) } : {})}
      {...(job?.phase === 'ready' && !job.selected ? { onSelect: () => void command('select') } : {})}
    />{message && <p role="alert">{message}</p>}</>
  )
}
