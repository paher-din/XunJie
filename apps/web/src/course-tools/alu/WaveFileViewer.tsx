import { useRef, useState, type ReactNode } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { ALU_VCD_LIMITS, type AluWaveRange } from '@xunjie/contracts/alu-waveform'
import { AluWaveform } from './AluWaveform'

export function WaveTrace({ text, label }: { text: string; label: string }) {
  const [selection, setSelection] = useState<AluWaveRange | null>(null)
  return <AluWaveform vcdText={text} sourceLabel={label} selection={selection} onChange={setSelection} />
}

export function WaveFileViewer({ children }: { children?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null)
  const revision = useRef(0)
  const [file, setFile] = useState<{ name: string; text: string; revision: number }>()
  const [error, setError] = useState('')
  return <section className="ws-signal-viewer">
    <div className="execution-actions">
      <Button variant="outline" onClick={() => input.current?.click()}>打开 VCD 文件</Button>
      {file && <Button variant="outline" onClick={() => { revision.current++; setFile(undefined); setError('') }}>关闭文件</Button>}
      <input ref={input} hidden type="file" accept=".vcd,text/plain" aria-label="选择 VCD 文件" onChange={async event => {
        const selected = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (!selected) return
        const ticket = ++revision.current
        setError('')
        try {
          if (selected.size > ALU_VCD_LIMITS.inputBytes) throw new Error('文件超过 8 MiB。')
          const text = await selected.text()
          if (ticket === revision.current) setFile({ name: selected.name, text, revision: ticket })
        } catch (reason) { if (ticket === revision.current) setError(reason instanceof Error ? reason.message : '读取失败。') }
      }} />
    </div>
    {error && <p role="alert">{error}</p>}
    {file ? <WaveTrace key={file.revision} text={file.text} label={file.name} /> : children ?? <p>打开 .vcd 文件即可查看信号。</p>}
  </section>
}
