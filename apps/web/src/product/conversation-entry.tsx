import { use, useState, type ComponentType } from 'react'

/** Route preparation and rendering share the same module and its resolved component. */
function conversationComponent<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let ready: ComponentType<Props> | undefined
  let pending: Promise<ComponentType<Props>> | undefined
  const preload = () => pending ??= load().then(component => ready = component)
  function PendingPage(props: Props) {
    const Component = use(preload())
    return <Component {...props} />
  }
  function Page(props: Props) {
    // Keep the mounted component stable when the shared preload finishes.
    const [Component] = useState<ComponentType<Props>>(() => ready ?? PendingPage)
    return <Component {...props} />
  }
  return { Page, preload }
}

export const studentAgentEntry = conversationComponent(() => import('./ProductAgent').then(module => module.ProductAgent))
export const sessionConversationEntry = conversationComponent(() => import('./SessionConversation').then(module => module.SessionConversation))
