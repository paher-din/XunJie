import { useState } from 'react'
import { CodeEditorHost, FileStripView } from '@xunjie/ui/workspace'
import { workFileSchema } from '@xunjie/contracts/learning-data'
import { WaveFileViewer, WaveTrace } from '../course-tools/alu/WaveFileViewer'
import starter from '../../../../components/alu-experiment/alu.sv?raw'
import exampleTrace from './preview.vcd?raw'
import '../course-tools/alu/alu.css'

export function WorkspaceToolPreview({ kind }: { kind: 'editor' | 'waveform' }) {
  const [key] = useState(() => crypto.randomUUID())
  const [files, setFiles] = useState([{ id: key, name: 'alu.sv', text: starter }])
  const [open, setOpen] = useState<string[]>([key])
  const [selected, setSelected] = useState<string>(key)
  if (kind === 'waveform') return <WaveFileViewer><WaveTrace text={exampleTrace} label="示例加法 · trace.vcd" /></WaveFileViewer>
  const openFiles = files.filter(file => open.includes(file.id))
  const active = openFiles.find(file => file.id === selected) ?? openFiles[0]
  const show = (id: string) => { setOpen(old => old.includes(id) ? old : [...old, id]); setSelected(id) }
  const nameFile = (name: string, id?: string) => {
    if (!workFileSchema.shape.name.safeParse(name).success) return '请输入有效的文件名。'
    if (files.some(file => file.name === name && file.id !== id)) return '已有同名文件。'
    if (id) setFiles(old => old.map(file => file.id === id ? { ...file, name } : file))
    else {
      const next = crypto.randomUUID()
      setFiles(old => [...old, { id: next, name, text: '' }]); show(next)
    }
  }
  return <div className="ws-component-editor learning-workspace" aria-label="代码编辑器预览">
    <FileStripView files={files} openFiles={openFiles} activeId={active?.id ?? null} readOnly={false} canManage={() => true}
      onOpen={show} onClose={id => setOpen(old => old.filter(item => item !== id))}
      onCreate={name => nameFile(name)} onRename={(id, name) => nameFile(name, id)}
      onDelete={async id => { setFiles(old => old.filter(file => file.id !== id)); setOpen(old => old.filter(item => item !== id)) }}
      onExport={() => {
        const link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([JSON.stringify(files)], { type: 'application/json' }))
        link.download = '预览作品.json'; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      }} />
    {active ? <CodeEditorHost workspaceKey={key} fileId={active.id} language={/\.(v|sv|vh|svh)$/i.test(active.name) ? 'verilog' : /\.c(pp|c)?$/i.test(active.name) ? 'cpp' : 'plaintext'}
      initialText={active.text} readOnly={false} readOnlyReason={null}
      onTextChange={(id, text) => setFiles(old => old.map(file => file.id === id ? { ...file, text } : file))} onCursorChange={() => {}} />
      : <p>从「文件」中创建或打开作品。</p>}
  </div>
}
