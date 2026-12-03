import { useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Icon } from '@xunjie/ui/icons'
import type { TeacherCourse } from './data'
import { uploadDraftFile, type TaskDesignClient, type PublicMaterial } from './task-design'
import { MaterialAddPanel, useFileDrop } from './MaterialAddPanel'
import { TeacherLibraryClient } from './teacher-library'
import { glyphOf, kindOf, metaOf } from './material-display'

export function DraftMaterials({ course, client, targetTaskId, ensureDraft, materials, disabled, onBusy, onChange, onAppend }: {
  course: TeacherCourse; client: TaskDesignClient; targetTaskId: string; ensureDraft: () => Promise<string>
  materials: PublicMaterial[]; disabled: boolean; onBusy: (value: boolean) => void
  onChange: (value: PublicMaterial[]) => void; onAppend: (value: PublicMaterial) => void
}) {
  const library = useMemo(() => new TeacherLibraryClient(client.subject, course.courseId), [client, course.courseId])
  const [open, setOpen] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const working = useRef(false)
  // 同时落进来的几份文件共用一次草稿创建，别为了同一份草稿 revise 出好几个。
  const pendingDraft = useRef<Promise<string> | null>(null)
  const draftId = () => (pendingDraft.current ??= ensureDraft().finally(() => { pendingDraft.current = null }))
  const changeOpen = (next: boolean) => {
    if (working.current) return
    setOpen(next); setFiles([])
  }
  const listDrop = useFileDrop(files => { setFiles(files); setOpen(true) }, !disabled)
  const releaseTitles = new Map(course.tasks.flatMap(task => task.releases.map(r => [r.releaseId, task.title] as const)))
  return <section className="t-editor-section">
    <header className="t-editor-section-head"><h3>学习材料</h3></header>
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      {materials.length
        ? <ul className="t-material-list" {...listDrop.handlers}>
          <li className="t-material-item is-add">
            <Dialog.Trigger asChild>
              <button type="button" className={'t-material-add' + (listDrop.dragging ? ' is-dragging' : '')} aria-label="添加学习材料" disabled={disabled}>
                <span className="t-material-tile is-add" aria-hidden="true"><Icon name="add" size={16} /></span>
                <span className="t-material-add-label">{listDrop.dragging ? '松开即可上传' : '添加'}</span>
              </button>
            </Dialog.Trigger>
          </li>
          {materials.map((item, index) => {
            const meta = metaOf(item, releaseTitles)
            return <li className="t-material-item" key={index}>
              <span className="t-material-tile" data-kind={kindOf(item)} aria-hidden="true">
                <Icon name={glyphOf(item)} size={16} />
              </span>
              <span className="t-material-copy">
                <span className="t-material-name" title={item.title}>{item.title}</span>
                <span className="t-material-meta" title={meta}>{meta}</span>
              </span>
              <button type="button" className="t-material-remove" aria-label={`移除材料：${item.title}`}
                disabled={disabled} onClick={() => onChange(materials.filter((_, position) => position !== index))}>
                <Icon name="trash-bin-trash" size={14} />
              </button>
            </li>
          })}
        </ul>
        : <Dialog.Trigger asChild>
          <button type="button" className={'t-material-empty' + (listDrop.dragging ? ' is-dragging' : '')}
            aria-label="添加学习材料" disabled={disabled} {...listDrop.handlers}>
            <span className="t-material-empty-tile" aria-hidden="true"><Icon name="add" size={20} /></span>
            <span className="t-material-empty-label">{listDrop.dragging ? '松开即可上传' : '添加'}</span>
          </button>
        </Dialog.Trigger>}

      {open && <MaterialAddPanel id="t-draft-add-material" title="添加学习材料" disabled={disabled} initialFiles={files}
        library={library} targetTaskId={targetTaskId} existing={materials} onClose={() => setOpen(false)}
        onBusy={value => { working.current = value; onBusy(value) }}
        onUpload={async ({ upload }, report) => ({ material: await uploadDraftFile(client, await draftId(), upload, report) })}
        onCommit={async ({ input }) => {
          if ('material' in input) onAppend(input.material)
          return null
        }} />}
    </Dialog.Root>
  </section>
}
