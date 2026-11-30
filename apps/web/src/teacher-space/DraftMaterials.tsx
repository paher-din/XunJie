import { useRef, useState } from 'react'
import { Button, SelectField, type SelectChoice } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import type { TeacherCourse } from './data'
import { draftUpload, uploadDraftFile, type DraftUpload, type PublicMaterial, type TaskDesignClient } from './task-design'

type ReleaseMaterials = { materials: { materialId: string; title: string }[] }
const kindChoices: SelectChoice[] = [
  { value: 'text', label: '文本', description: '直接在这里填写材料内容。' },
  { value: 'url', label: '链接', description: '填写材料所在的网页地址。' },
  { value: 'reference', label: '从课程资料库选取', description: '引用已发布任务中的材料。' },
]

export function DraftMaterials({ course, client, draftId, materials, disabled, onBusy, onChange }: {
  course: TeacherCourse; client: TaskDesignClient; draftId: string; materials: PublicMaterial[]; disabled: boolean
  onBusy: (value: boolean) => void; onChange: (value: PublicMaterial[]) => void
}) {
  const [kind, setKind] = useState<'text' | 'url' | 'reference'>('text')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [source, setSource] = useState('')
  const [available, setAvailable] = useState<ReleaseMaterials['materials']>([])
  const [materialId, setMaterialId] = useState('')
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [dragging, setDragging] = useState(false)
  const pending = useRef<DraftUpload[]>([])
  const input = useRef<HTMLInputElement>(null)
  const sourceRequest = useRef(0)
  const releases = course.tasks.flatMap(task => task.releases.map(release => ({ ...release, taskId: task.taskId, title: task.title })))
  const loadSource = async (value: string) => {
    const request = ++sourceRequest.current
    setSource(value); setMaterialId(''); setAvailable([]); setError('')
    const release = releases.find(item => item.releaseId === value)
    if (!release) return
    try {
      const result = await client.request<ReleaseMaterials>({ action: 'release', taskId: release.taskId, releaseId: release.releaseId })
      if (request === sourceRequest.current) setAvailable(result.materials)
    } catch { if (request === sourceRequest.current) setError('无法读取该任务的材料，请重试。') }
  }
  const add = () => {
    const name = title.trim()
    if (!name) { setError('请填写材料名称。'); return }
    if (kind === 'reference') {
      if (!source || !materialId) { setError('请选择已有材料。'); return }
      onChange([...materials, { title: name, releaseId: source, materialId }])
    } else if (kind === 'url') {
      try { if (!['http:', 'https:'].includes(new URL(content).protocol)) throw new Error() }
      catch { setError('请输入以 http 或 https 开头的链接。'); return }
      onChange([...materials, { title: name, url: content.trim() }])
    } else {
      if (!content.trim()) { setError('请填写材料内容。'); return }
      onChange([...materials, { title: name, text: content }])
    }
    setTitle(''); setContent(''); setError('')
  }
  const upload = async (files: File[] = []) => {
    if (disabled || uploading) return
    pending.current.push(...files.map(draftUpload))
    if (!pending.current.length) return
    setUploading(true); onBusy(true); setError('')
    const uploaded: PublicMaterial[] = []
    try {
      for (const item of pending.current.slice()) {
        setProgress(0)
        uploaded.push(await uploadDraftFile(client, draftId, item, setProgress))
        pending.current.shift()
      }
    } catch { setError('文件上传未完成，请重试。') }
    finally {
      if (uploaded.length) onChange([...materials, ...uploaded])
      setUploading(false); onBusy(false)
    }
  }
  return <section className="t-editor-section">
    <header className="t-editor-section-head"><h3>学习材料</h3></header>
    {materials.length > 0 && <ul className="t-draft-materials">{materials.map((item, index) => <li key={index}>
      <span><strong>{item.title}</strong><small>{'assetId' in item ? '文件' : 'releaseId' in item ? '已有材料' : 'url' in item ? '链接' : '文本'}</small></span>
      <Button variant="outline" disabled={disabled || uploading} aria-label={`删除材料：${item.title}`} onClick={() => onChange(materials.filter((_, i) => i !== index))}>删除</Button>
    </li>)}</ul>}
    <div className="t-draft-material-editor">
      <div className="t-field"><span className="t-field-heading">材料类型</span>
        <SelectField label="材料类型" value={kind} options={kindChoices} disabled={disabled || uploading} onChange={value => { setKind(value as typeof kind); setError('') }} />
      </div>
      <label className="t-field"><span className="t-field-heading">材料名称</span><input maxLength={300} value={title} disabled={disabled || uploading} onChange={event => setTitle(event.target.value)} /></label>
      {kind === 'reference' ? <>
        <div className="t-field"><span className="t-field-heading">来源任务</span>
          <SelectField label="来源任务" value={source} placeholder="选择任务版本" disabled={disabled || uploading} options={releases.map(release => ({
            value: release.releaseId, label: release.title, description: `发布于 ${new Date(release.publishedAt).toLocaleDateString('zh-CN')}`,
          }))} onChange={value => void loadSource(value)} />
        </div>
        <div className="t-field"><span className="t-field-heading">已有材料</span>
          <SelectField label="已有材料" value={materialId} placeholder="选择材料" disabled={disabled || uploading || !source} options={available.map(item => ({ value: item.materialId, label: item.title }))}
            onChange={value => { setMaterialId(value); const item = available.find(row => row.materialId === value); if (item && !title) setTitle(item.title) }} />
        </div>
      </> : <label className="t-field"><span className="t-field-heading">{kind === 'text' ? '材料内容' : '链接地址'}</span>{kind === 'text'
        ? <textarea rows={3} maxLength={20000} value={content} disabled={disabled || uploading} onChange={event => setContent(event.target.value)} />
        : <input type="url" value={content} disabled={disabled || uploading} onChange={event => setContent(event.target.value)} />}</label>}
      <Button variant="outline" disabled={disabled || uploading} onClick={add}>添加材料</Button>
      <button type="button" className={`t-upload-zone${dragging ? ' is-dragging' : ''}`} disabled={disabled || uploading}
        onClick={() => input.current?.click()}
        onDragOver={event => { event.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => { event.preventDefault(); setDragging(false); void upload([...event.dataTransfer.files]) }}>
        <span className="t-upload-zone-icon" aria-hidden="true"><Icon name="upload-minimalistic" size={24} /></span>
        <span className="t-upload-zone-title">{dragging ? '松开即可上传' : '拖入文件，或点击选择'}</span>
      </button>
      <input ref={input} type="file" hidden multiple onChange={event => {
        const files = [...(event.target.files ?? [])]
        event.target.value = ''
        if (files.length) void upload(files)
      }} />
      {uploading && <span role="status">正在上传 {pending.current[0]?.file.name} · {progress} / {pending.current[0]?.file.size ?? 0} 字节</span>}
      {error && <p role="alert" className="t-design-error">{error} {!!pending.current.length && !uploading && <Button variant="outline" onClick={() => void upload()}>重试上传</Button>}{error.startsWith('无法读取') && <Button variant="outline" onClick={() => void loadSource(source)}>重试读取</Button>}</p>}
    </div>
  </section>
}
