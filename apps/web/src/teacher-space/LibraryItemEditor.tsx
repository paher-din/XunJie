import { useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Button, ConfirmationDialog, SelectField, type SelectChoice } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { teacherMaterialFileLimit } from '@xunjie/contracts/teacher-library'
import { draftUpload, type DraftUpload } from './task-design'
import { libraryError, type TeacherLibraryClient, type TeacherLibraryItem } from './teacher-library'

export function LibraryItemEditor({ item, client, destinations, onClose, onChanged }: {
  item: TeacherLibraryItem; client: TeacherLibraryClient; destinations: SelectChoice[]
  onClose: () => void; onChanged: () => void
}) {
  const [title, setTitle] = useState(item.title)
  const [body, setBody] = useState(item.text ?? item.url ?? '')
  const [target, setTarget] = useState(item.taskId ?? 'general')
  const [upload, setUpload] = useState<DraftUpload | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<'delete' | 'duplicate' | null>(null)
  const active = useRef(false)
  const pending = useRef({ signature: '', requestId: '' })
  const confirmedUpload = useRef(false)
  const targetTaskId = target === 'general' ? null : target
  const changes = {
    ...(title.trim() !== item.title ? { title: title.trim() } : {}),
    ...(targetTaskId !== item.taskId ? { targetTaskId } : {}),
    ...(item.kind === 'text' && body !== item.text ? { text: body } : {}),
    ...(item.kind === 'link' && body.trim() !== item.url ? { url: body.trim() } : {}),
  }
  const run = async (action: 'save' | 'delete', duplicate = false) => {
    if (active.current) return
    const signature = JSON.stringify([action, changes])
    if (pending.current.signature !== signature) pending.current = { signature, requestId: crypto.randomUUID() }
    active.current = true; setBusy(true); setError(''); setConfirm(null)
    try {
      if (action === 'delete') await client.remove(item, pending.current.requestId)
      else if (upload) {
        if (duplicate) { Object.assign(upload, draftUpload(upload.file)); confirmedUpload.current = true }
        const result = await client.upload(upload, targetTaskId, () => {}, confirmedUpload.current, { ...item, title: title.trim() })
        if (result.duplicate) {
          // The first upload has reached the end. Keep replacement retryable even
          // when the teacher dismisses the confirmation dialog without replacing.
          setUpload(draftUpload(upload.file))
          setConfirm('duplicate')
          return
        }
      } else if ('targetTaskId' in changes && Object.keys(changes).length === 1) {
        await client.move(item, targetTaskId, pending.current.requestId)
      } else await client.update(item, changes, pending.current.requestId)
      onChanged(); onClose()
    } catch (reason) { setError(libraryError(reason)); onChanged() }
    finally { active.current = false; setBusy(false) }
  }
  return <Dialog.Root open onOpenChange={next => { if (!next && !busy && !confirm) onClose() }}>
    <Dialog.Portal><Dialog.Overlay className="overlay pc-overlay" />
      <Dialog.Content className="st-dialog t-upload-dialog" aria-describedby={undefined}
        onEscapeKeyDown={event => { if (confirm || document.querySelector('.ui-select-popup:not([data-closed])')) event.preventDefault() }}>
        <div className="st-dialog-head"><Dialog.Title className="st-dialog-title">编辑资料</Dialog.Title>
          <Dialog.Close asChild><button type="button" className="pc-x" disabled={busy} aria-label="关闭"><Icon name="close" size={18} /></button></Dialog.Close>
        </div>
        <form onSubmit={event => { event.preventDefault(); void run('save') }}>
          <div className="st-dialog-body t-upload-dialog-body">
            <label className="t-field"><span>资料名称</span><input required maxLength={300} value={title} disabled={busy}
              onChange={event => setTitle(event.target.value)} /></label>
            <div className="t-field"><span>归属任务</span><SelectField label="归属任务" value={target}
              options={destinations.some(d => d.value === target) ? destinations : [...destinations, { value: target, label: '原任务（已失效）' }]}
              disabled={busy} onChange={setTarget} /></div>
            {item.kind === 'text' && <label className="t-field"><span>材料内容</span>
              <textarea required maxLength={20000} rows={5} disabled={busy} value={body} onChange={e => setBody(e.target.value)} /></label>}
            {item.kind === 'link' && <label className="t-field"><span>链接地址</span>
              <input required type="url" pattern="https?://.+" disabled={busy} value={body} onChange={e => setBody(e.target.value)} /></label>}
            {item.kind === 'file' && <label className="t-field"><span>替换文件</span>
              <input type="file" disabled={busy} onChange={event => {
                const file = event.target.files?.[0]
                confirmedUpload.current = false
                if (file && (!file.size || file.size > teacherMaterialFileLimit)) {
                  event.target.value = ''; setUpload(null); setError('请选择非空且不超过 50 MB 的文件。'); return
                }
                setUpload(file ? draftUpload(file) : null); setError('')
              }} /></label>}
            {error && <p role="alert" className="t-material-error">{error}</p>}
          </div>
          <div className="st-dialog-foot">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm('delete')}>删除资料</Button>
            <Button type="submit" variant="primary" disabled={busy || !title.trim() || (!upload && !Object.keys(changes).length)}>保存</Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
    <ConfirmationDialog open={!!confirm} title={confirm === 'delete' ? '删除资料？' : '使用相同内容？'}
      description={confirm === 'delete' ? `删除「${item.title}」后，任务中已选入的材料仍可使用。` : '此归属已有相同资料。'}
      confirmLabel={confirm === 'delete' ? '删除' : '仍然替换'} onClose={() => setConfirm(null)}
      onConfirm={() => void run(confirm === 'delete' ? 'delete' : 'save', confirm === 'duplicate')} />
  </Dialog.Root>
}
