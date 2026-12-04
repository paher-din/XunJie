import './ConversationSkeleton.css'

/** 对话加载骨架：只给形状，不使用任何“正在打开…”文字。 */
export const CONVERSATION_SKELETON_CLASS = 'conversation-skeleton'

export function ConversationSkeleton({ label = '正在准备课程对话' }: { label?: string } = {}) {
  return <div className={CONVERSATION_SKELETON_CLASS} role="status" aria-label={label}>
    <span className="conversation-skeleton-row is-user" aria-hidden="true" />
    <span className="conversation-skeleton-row is-wide" aria-hidden="true" />
    <span className="conversation-skeleton-row is-mid" aria-hidden="true" />
    <span className="conversation-skeleton-row is-short" aria-hidden="true" />
  </div>
}
