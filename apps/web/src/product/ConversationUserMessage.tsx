import type { ComponentProps } from 'react'
import type { ModelMessageImage } from '@xunjie/contracts/model-connections'
import { UserMessage } from '@xunjie/ui/chat'
import { useAgentImagePreviews } from '../reliable-workspace/agent-images'
import type { PluginReference } from '@xunjie/contracts/agent-plugins'

export function ConversationUserMessage({ scope, imageReferences = [], pluginRefs, ...message }: Omit<ComponentProps<typeof UserMessage>, 'images' | 'unavailableImages'> & {
  scope: string; imageReferences?: readonly ModelMessageImage[]; pluginRefs?: readonly PluginReference[]
}) {
  const previews = useAgentImagePreviews(scope, imageReferences)
  const images = imageReferences.flatMap(image => {
    const dataUrl = previews[image.imageId]
    return dataUrl ? [{ name: image.name, dataUrl }] : []
  })
  const unavailableImages = imageReferences.filter(image => !previews[image.imageId]).map(image => image.name)
  return <>{!!pluginRefs?.length && <div className="conversation-plugin-references" aria-label="本条消息引用的插件">
    {pluginRefs.map(ref => <span key={ref.pluginId}>{ref.pluginId} · {ref.version}</span>)}
  </div>}<UserMessage {...message} images={images} unavailableImages={unavailableImages} /></>
}
