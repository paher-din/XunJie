import { createContext, useContext, type ComponentProps } from 'react'
import type { ModelMessageImage } from '@xunjie/contracts/model-connections'
import type { TeacherMessageFieldReference, TeacherReviewFeedback } from '@xunjie/contracts/teacher-agent'
import { Icon } from '@xunjie/ui/icons'
import { UserMessage } from '@xunjie/ui/chat'
import { WorkspacePopover } from '@xunjie/ui/workspace'
import { useAgentImagePreviews } from '../reliable-workspace/agent-images'
import type { PluginReference } from '@xunjie/contracts/agent-plugins'

export const TeacherReviewNavigationContext = createContext<((feedback: Pick<TeacherReviewFeedback, 'prefillId' | 'changeId'>) => void) | undefined>(undefined)

export function ConversationUserMessage({ scope, imageReferences = [], imageLoader, pluginRefs, teacherReferenceLabels, teacherMessageFields, teacherReviewFeedback, ...message }: Omit<ComponentProps<typeof UserMessage>, 'images' | 'unavailableImages'> & {
  scope: string; imageReferences?: readonly ModelMessageImage[]; pluginRefs?: readonly PluginReference[]
  imageLoader?: (image: ModelMessageImage) => Promise<string>
  teacherReferenceLabels?: readonly string[]
  teacherReviewFeedback?: Pick<TeacherReviewFeedback, 'prefillId' | 'changeId' | 'label'>
  teacherMessageFields?: readonly TeacherMessageFieldReference[]
}) {
  const locateFeedback = useContext(TeacherReviewNavigationContext)
  const previews = useAgentImagePreviews(scope, imageReferences, imageLoader)
  const images = imageReferences.flatMap(image => {
    const dataUrl = previews[image.imageId]
    return dataUrl ? [{ name: image.name, dataUrl }] : []
  })
  const unavailableImages = imageReferences.filter(image => !previews[image.imageId]).map(image => image.name)
  const refs = (teacherReferenceLabels ?? []).map(label => {
    const field = teacherMessageFields?.find(item => label.startsWith(item.label + ' · '))
    const task = /^(当前任务|参考任务) · /.test(label)
    const revision = task ? label.match(/ · (修订 \d+|发布版本)$/)?.[1] : undefined
    return { title: field?.label ?? (task ? label.replace(/ · (?:修订 \d+|发布版本)$/, '') : label),
      detail: field ? field.text : task && revision
        ? (revision.startsWith('修订') ? `草稿 · ${revision}` : '已发布 · 固定版本')
        : label, icon: task ? 'task-design' as const : 'student-quote' as const }
  })
  const hasReferences = !!teacherReviewFeedback || !!pluginRefs?.length || !!refs.length
  const references = hasReferences ? <span className="conversation-inline-references">
    {teacherReviewFeedback && <button type="button" className="teacher-reference-trigger" disabled={!locateFeedback}
      onClick={() => locateFeedback?.(teacherReviewFeedback)}><Icon name="student-quote" size={14} />
      <span>{teacherReviewFeedback.label}</span></button>}
    {pluginRefs?.map(ref => <span key={ref.pluginId} className="teacher-reference-trigger">
      <Icon name="emoji-puzzle-piece" size={14} /><span>{ref.pluginId} · {ref.version}</span></span>)}
    {refs.map((item, index) => <WorkspacePopover key={`${item.icon}-${index}`} bare openOnHover label={item.title}
      accessibleLabel={item.title} triggerClassName="teacher-reference-trigger"
      triggerContent={<><Icon name={item.icon} size={14} /><span title={item.title}>{item.title}</span></>}>
      <div className="teacher-prompt-reference-preview"><pre>{item.detail || '空白'}</pre></div>
    </WorkspacePopover>)}
  </span> : undefined
  return <UserMessage {...message} references={references} images={images} unavailableImages={unavailableImages} />
}
