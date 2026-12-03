import type { ComponentBinding } from '@xunjie/contracts/components'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { ComponentView } from '../component-host/ComponentView'
import { ExecutionPanel } from './ExecutionPanel'
import { NativeSessionPanel } from './NativeSessionPanel'
import { RuntimeTool, type ComponentResultLocation } from './RuntimeTool'

export default function CourseComponentTool({ activity, binding, spaceKey, namespace, authorized, nativeAvailable, compact, location }: {
  activity: LearningActivity; binding: ComponentBinding; spaceKey: string; namespace: string; authorized: boolean
  nativeAvailable: boolean; compact?: boolean; location?: ComponentResultLocation
}) {
  const manifest = binding.definition.manifest
  const viewProps = { activity, binding, spaceKey, namespace, authorized }
  if (manifest.formatVersion === 3) return <RuntimeTool {...viewProps} compact={compact} location={location} />
  const hasSession = manifest.formatVersion === 1 && !!manifest.session
  const hasOperations = manifest.formatVersion === 1 && !!manifest.operations?.length
  return <div className={hasSession || hasOperations ? 'component-tool' : undefined}
    style={hasSession || hasOperations ? undefined : { height: '100%' }} data-component-key={binding.key} tabIndex={-1}>
    <ComponentView {...viewProps} />
    {hasSession ? nativeAvailable || activity.course?.executionPlan ? <NativeSessionPanel {...viewProps} />
      : <p className="execution-hint">当前运行方式不提供原生会话；已有作品与记录仍保留。</p>
      : hasOperations && <ExecutionPanel activity={activity} binding={binding} authorized={authorized} />}
  </div>
}
