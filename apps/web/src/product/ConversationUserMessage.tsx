import type { ComponentProps } from 'react'
import type { ModelMessageImage } from '@xunjie/contracts/model-connections'
import { UserMessage } from '@xunjie/ui/chat'
import { useAgentImagePreviews } from '../reliable-workspace/agent-images'

export function ConversationUserMessage({ scope, imageReferences = [], ...message }: Omit<ComponentProps<typeof UserMessage>, 'images' | 'unavailableImages'> & {
  scope: string; imageReferences?: readonly ModelMessageImage[]
}) {
  const previews = useAgentImagePreviews(scope, imageReferences)
  const images = imageReferences.flatMap(image => {
    const dataUrl = previews[image.imageId]
    return dataUrl ? [{ name: image.name, dataUrl }] : []
  })
  const unavailableImages = imageReferences.filter(image => !previews[image.imageId]).map(image => image.name)
  return <UserMessage {...message} images={images} unavailableImages={unavailableImages} />
}
