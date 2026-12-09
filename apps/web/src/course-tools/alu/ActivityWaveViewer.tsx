import { useState } from 'react'
import { activityComponentBindings, type LearningActivity } from '@xunjie/contracts/learning-data'
import { runtimeAdapter } from '@xunjie/contracts/components'
import { SelectField } from '@xunjie/ui/foundation'
import { AluExperimentTool } from './AluExperimentTool'
import { WaveFileViewer, WaveTrace } from './WaveFileViewer'
import { usePreviewTraces } from './PreviewTraces'

export function ActivityWaveViewer(props: { activity: LearningActivity; authorized: boolean; namespace: string; spaceKey: string }) {
  const { activity } = props
  const choices = activityComponentBindings(activity).filter(item => runtimeAdapter(item.definition.manifest)?.adapterId === 'icarus-alu')
  const [selected, setSelected] = useState('')
  const board = choices.find(item => item.key === selected) ?? choices[0]
  const previews = usePreviewTraces()
  const trace = board && previews?.traces[board.key]
  return <WaveFileViewer>
    {choices.length > 1 && <SelectField label="波形来源" value={board?.key ?? ''} onChange={setSelected}
      options={choices.map(item => ({ value: item.key, label: item.configuration.title }))} />}
    {activity.lessonPreview && trace ? <WaveTrace key={trace.id} text={trace.vcd} label={trace.label} />
      : activity.course && board ? <AluExperimentTool key={board.key} {...props} binding={board} waveformOnly />
      : <p role="status">{board ? '运行实验板后，这里显示同一次仿真的波形。' : '选择 .vcd 文件即可查看波形。'}</p>}
  </WaveFileViewer>
}
