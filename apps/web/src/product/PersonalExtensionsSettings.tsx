import { useState } from 'react'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { FilterRail } from '@xunjie/ui/foundation'
import { Section } from '@xunjie/ui/settings'
import { PersonalSkillsPane } from './PersonalSkillsSettings'
import { PersonalPluginPane } from './PersonalPluginSettings'
import type { LearningReadCache } from './learning-read-cache'
import './skills.css'

type ExtensionKind = 'skills' | 'plugins'
type Props = { identity: SpaceIdentity; spaceKey: string; namespace: string; readOnly?: boolean; active?: boolean
  activityId?: string; courseId?: string; cache?: LearningReadCache; teacher?: boolean }
const kinds: ReadonlyArray<{ id: ExtensionKind; label: string }> = [{ id: 'skills', label: '技能' }, { id: 'plugins', label: '插件' }]

/** 技能与插件同属「拓展」：一条分段滑轨切换两类条目；面板首次打开后常驻，切换只隐藏。 */
export function PersonalExtensionsSettings({ identity, spaceKey, namespace, readOnly = false, active = true,
  activityId, courseId, cache, teacher = false }: Props) {
  const [kind, setKind] = useState<ExtensionKind>('skills')
  const [pluginsOpened, setPluginsOpened] = useState(false)
  const choose = (next: ExtensionKind) => {
    setKind(next)
    if (next === 'plugins') setPluginsOpened(true)
  }
  return <Section title="拓展">
    <div className="personal-extensions">
      <FilterRail ariaLabel="拓展类型" items={kinds} value={kind} onChange={choose} />
      <div className="personal-extensions-pane" hidden={kind !== 'skills'} inert={kind !== 'skills'}>
        <PersonalSkillsPane identity={identity} spaceKey={spaceKey} namespace={namespace} activityId={activityId}
          courseId={courseId} readOnly={readOnly} active={active && kind === 'skills'} cache={cache} teacher={teacher} />
      </div>
      <div className="personal-extensions-pane" hidden={kind !== 'plugins'} inert={kind !== 'plugins'}>
        {pluginsOpened && <PersonalPluginPane identity={identity} spaceKey={spaceKey} namespace={namespace}
          readOnly={readOnly} active={active && kind === 'plugins'} teacher={teacher} />}
      </div>
    </div>
  </Section>
}
