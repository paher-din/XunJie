import { useEffect, useRef, useState } from 'react'
import { ocrInstallStatusSchema, type OcrInstallStatus } from '@xunjie/contracts/ocr-component'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { Button } from '@xunjie/ui/foundation'
import { Section, SettingsStatus } from '@xunjie/ui/settings'
import { learningSubjectHeaders, learningSubjectRequest } from './learningTransport'

const labels: Record<OcrInstallStatus['phase'], string> = {
  idle: '首次打开项目时自动准备', downloading: '正在接收组件', verifying: '正在校验并试运行',
  ready: '已就绪，可离线识别', 'waiting-network': '等待联网准备 OCR',
  'awaiting-release': '当前版本可通过离线包安装', error: '组件准备未完成',
}
const reasons = {
  'disk-space': '存储空间不足。请释放空间后重试。',
  'invalid-package': '文件与当前版本不匹配，请重新选择组件包。',
  'self-test': '组件未通过识别自检，请重新准备。',
  storage: '组件目录暂时无法读写，请重试。', source: '下载地址暂不可用，可导入当前版本的离线包。',
}
type Scope = { identity: SpaceIdentity; spaceKey: string; namespace: string }
export default function OcrSettings({ identity, spaceKey, namespace }: Scope) {
  const [state, setState] = useState<OcrInstallStatus>()
  const [revision, refresh] = useState(0)
  const [error, setError] = useState(''), [readError, setReadError] = useState(false), [busy, setBusy] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      let poll = true
      try {
        const result = ocrInstallStatusSchema.parse(await learningSubjectRequest(identity, spaceKey, namespace,
          'ocr/status', undefined, 15000, controller.signal))
        if (controller.signal.aborted) return
        setState(result); setReadError(false)
        poll = result.phase !== 'ready'
      } catch { if (!controller.signal.aborted) setReadError(true) }
      if (poll && !controller.signal.aborted) timer = setTimeout(() => { void read() }, 2500)
    }
    void read()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [identity, spaceKey, namespace, revision])
  async function act(file?: File) {
    setBusy(true); setError('')
    try {
      if (file) {
        if (state && file.size !== state.totalBytes) throw new Error('invalid-package')
        const response = await fetch('/api/learning/ocr/import', { method: 'POST', body: file, credentials: 'same-origin',
          redirect: 'error', headers: { ...learningSubjectHeaders(identity, spaceKey, namespace), 'content-type': 'application/zip' } })
        if (!response.ok) throw new Error((await response.json()).error)
      } else await learningSubjectRequest(identity, spaceKey, namespace, 'ocr/retry', {})
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : ''
      setError(Object.hasOwn(reasons, reason) ? reasons[reason as keyof typeof reasons] : '操作未完成，请重试。')
    } finally { setBusy(false); refresh(value => value + 1) }
  }
  const receiving = state?.phase === 'downloading'
  const inProgress = receiving || state?.phase === 'verifying'
  const description = state?.reason ? reasons[state.reason] : receiving
    ? Math.floor(100 * state.receivedBytes / state.totalBytes) + '%'
    : state?.phase === 'ready' ? '版本 ' + state.activeVersion : undefined
  return <Section title="扫描资料文字识别" tip="在这台电脑上识别扫描版 PDF 中的文字，让你可以按关键词搜索学习资料。">
    <SettingsStatus className="product-ocr-status" tone={error || readError || state?.phase === 'error' ? 'error' : inProgress || !state && !readError ? 'loading' : 'neutral'}
      title={readError ? '暂时无法读取组件状态' : state ? labels[state.phase] : '正在读取组件状态'}
      description={[error || description, state?.activeVersion && state.phase !== 'ready' ? '当前可用版本 ' + state.activeVersion : ''].filter(Boolean).join(' ')}
      action={readError ? <Button variant="outline" onClick={() => refresh(value => value + 1)}>重新读取</Button>
        : state && state.phase !== 'ready' ? <>
          {!inProgress && state.phase !== 'awaiting-release' && <Button variant="outline" disabled={busy}
            onClick={() => void act()}>{state.phase === 'idle' ? '立即准备' : '重试'}</Button>}
          {state.phase !== 'verifying' && <Button variant="outline" disabled={busy} onClick={() => picker.current?.click()}>导入离线包</Button>}
        </> : undefined} />
    <input hidden ref={picker} type="file" accept=".zip,application/zip" aria-label="选择 OCR 离线包"
      onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void act(file) }} />
  </Section>
}
