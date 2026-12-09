import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { canAnalyzeStudentProfiles, modelConnectionSchema, studentProfileModelSchema, type ModelConnection } from '@xunjie/contracts/model-connections'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { Button } from '@xunjie/ui/foundation'
import { SettingsSelect } from '@xunjie/ui/settings'
import { learningSubjectRequest } from './learningTransport'

const settingsRoute = 'student-profile-settings'
const savedModelSchema = studentProfileModelSchema.nullable()
type SavedModel = z.infer<typeof savedModelSchema>
type ModelSettings = { saved: SavedModel; models: ModelConnection[] }
const modelKey = (model: NonNullable<SavedModel>) => `${model.connectionId}:${model.version}`
const disabled = 'off'

export function StudentProfileModelSettings({ identity, namespace, onOpenModels, refreshAction }: {
  identity: SpaceIdentity; namespace: string; onOpenModels(): void; refreshAction?: ReactNode
}) {
  const { kind, name, environmentId, spaceId, principalId } = identity
  const modelId = useId()
  const [data, setData] = useState<ModelSettings>()
  const [draft, setDraft] = useState('')
  const [reload, setReload] = useState(0)
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>()
  const [saving, setSaving] = useState(false)
  const attempt = useRef<{ draft: string; requestId: string } | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    const personal = { kind, name, environmentId, spaceId, principalId }
    setFeedback(undefined)
    setData(undefined)
    void Promise.all([settingsRoute, 'models/connections'].map(route =>
      learningSubjectRequest(personal, 'personal', namespace, route, undefined, 15_000, controller.signal)))
      .then(([configuration, connections]) => {
        if (controller.signal.aborted) return
        const saved = savedModelSchema.parse(configuration)
        setData({ saved, models: z.array(modelConnectionSchema).parse(connections) })
        setDraft(saved ? modelKey(saved) : disabled)
        attempt.current = undefined
      }).catch(() => {
        if (!controller.signal.aborted) setFeedback({ error: true, text: '暂时无法读取画像分析模型。' })
      })
    return () => controller.abort()
  }, [kind, name, environmentId, spaceId, principalId, namespace, reload])

  const available = data?.models.filter(canAnalyzeStudentProfiles) ?? []
  const savedKey = data?.saved ? modelKey(data.saved) : disabled
  const unavailable = !!data?.saved && !available.some(model => modelKey(model) === savedKey)
  const savedName = data?.models.find(model => model.connectionId === data.saved?.connectionId)?.name
  const options = data ? [
    { value: disabled, label: '关闭自动分析' },
    ...(unavailable ? [{ value: savedKey, label: `${savedName ?? '已选模型'}（不可用）`, disabled: true }] : []),
    ...available.map(model => ({ value: modelKey(model), label: model.name })),
  ] : []

  async function save(value: string) {
    if (!data || saving || value === savedKey && !attempt.current) return
    const selected = available.find(model => modelKey(model) === value)
    if (!selected && value !== disabled) return
    const model = selected ? { connectionId: selected.connectionId, version: selected.version } : null
    if (attempt.current?.draft !== value) attempt.current = { draft: value, requestId: crypto.randomUUID() }
    setDraft(value)
    setSaving(true)
    setFeedback(undefined)
    try {
      const saved = savedModelSchema.parse(await learningSubjectRequest(identity, 'personal', namespace, settingsRoute,
        { requestId: attempt.current.requestId, model }, 15_000))
      setData({ ...data, saved })
      setDraft(saved ? modelKey(saved) : disabled)
      attempt.current = undefined
      setFeedback({ error: false, text: '已保存' })
    } catch {
      setFeedback({ error: true, text: '暂时无法确认保存。可以重试，或重新读取模型。' })
    } finally { setSaving(false) }
  }

  return <div className="student-profile-configuration">
    <div className="student-profile-toolbar">
      <div className="student-profile-model-field" aria-busy={saving || !data && !feedback || undefined}>
        <label htmlFor={modelId}>画像分析模型</label>
        <SettingsSelect id={modelId} label="画像分析模型" value={draft} options={options}
          disabled={!data || saving} onChange={value => { void save(value) }} />
      </div>
      {refreshAction}
    </div>
    {feedback && <p className={feedback.error ? 'detail product-profile-model-error' : 'detail'}
      role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {unavailable && <p className="detail">已选模型停用、移除或配置有变更。请重新选择并保存。</p>}
    {data && !available.length && <p className="detail">暂无可用的 HTTPS 文本模型。请在模型设置中添加连接并填写上下文与输出容量。</p>}
    {feedback?.error && <div className="student-profile-model-recovery">
      {data && <Button type="button" variant="outline" onClick={() => { void save(draft) }}>重试保存</Button>}
      <Button type="button" variant="outline" onClick={() => setReload(value => value + 1)}>重新读取模型</Button>
    </div>}
    {data && (unavailable || !available.length) && <Button type="button" variant="outline" onClick={onOpenModels}>前往模型设置</Button>}
  </div>
}
