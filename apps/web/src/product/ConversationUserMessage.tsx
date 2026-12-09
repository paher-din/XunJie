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
    return { title: field?.label ?? (task ? label.replace(/ · (?:修订 \d+|发布版本)$/, '') : label),
      detail: field ? field.text : label, icon: task ? 'task-design' as const : 'student-quote' as const }
  })
  const [first, ...rest] = refs
  const preview = (item: (typeof refs)[number]) => <div className="teacher-prompt-reference-preview">
    <strong>{item.title}</strong><pre>{item.detail || '空白'}</pre>
  </div>
  return <>{teacherReviewFeedback && <div className="teacher-prompt-references teacher-message-references">
    <button type="button" className="teacher-reference-trigger" disabled={!locateFeedback}
      onClick={() => locateFeedback?.(teacherReviewFeedback)}><Icon name="student-quote" size={14} />
      <span>{teacherReviewFeedback.label}</span></button>
  </div>}{!!pluginRefs?.length && <div className="conversation-plugin-references" aria-label="本条消息引用的插件">
    {pluginRefs.map(ref => <span key={ref.pluginId}>{ref.pluginId} · {ref.version}</span>)}
  </div>}{first && <div className="teacher-prompt-references teacher-message-references" role="group" aria-label="本条消息的任务和字段引用">
    <WorkspacePopover label="消息引用详情" accessibleLabel={first.title} triggerClassName="teacher-reference-trigger"
      triggerContent={<><Icon name={first.icon} size={14} /><span title={first.title}>{first.title}</span></>}>
      {preview(first)}
    </WorkspacePopover>
    {!!rest.length && <WorkspacePopover label="消息的其他引用" accessibleLabel={`查看消息的其余 ${rest.length} 项引用`}
      triggerClassName="teacher-reference-trigger teacher-prompt-more" triggerContent={<span>+{rest.length}</span>}>
      {rest.map((item, index) => <div key={index} className="teacher-message-reference-entry">{preview(item)}</div>)}
    </WorkspacePopover>}
  </div>}<UserMessage {...message} images={images} unavailableImages={unavailableImages} /></>
}
