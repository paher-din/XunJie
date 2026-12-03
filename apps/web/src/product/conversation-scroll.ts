import { useCallback, useRef, useState, type UIEvent } from 'react'
import { useFollowBottom } from '@xunjie/ui/chat'

/** 课程页签切换时留下的阅读位置；换课程时由新的页面作用域丢弃。 */
export interface ConversationScrollPosition { sessionId: string; top: number; atBottom: boolean }

/** Both conversation surfaces follow new output until the reader scrolls into history. */
export function useConversationScroll(visible = true) {
  const scroller = useRef<HTMLDivElement>(null), stick = useRef(true), ours = useRef(-1)
  const [atBottom, setAtBottom] = useState(true)
  useFollowBottom({ scroller, stick, ours, enabled: visible })
  const pauseFollowing = useCallback(() => {
    stick.current = false
    setAtBottom(false)
  }, [])
  const backToBottom = useCallback(() => {
    stick.current = true; setAtBottom(true)
    const element = scroller.current
    if (element) {
      element.scrollTop = element.scrollHeight
      ours.current = element.scrollTop
    }
  }, [])
  const restore = useCallback((position: ConversationScrollPosition) => {
    stick.current = position.atBottom; setAtBottom(position.atBottom)
    const element = scroller.current
    if (!element) return
    const max = Math.max(0, element.scrollHeight - element.clientHeight)
    element.scrollTop = position.atBottom ? max : Math.min(Math.max(0, position.top), max)
    ours.current = element.scrollTop
  }, [])
  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget
    const bottom = element.scrollHeight - element.clientHeight - element.scrollTop < 64
    // 只有跟随时写下的位置才是自己搬的：滑行途中离底不能当成用户接手。
    // 反过来，用户松手/回滚到上一次自动滚动停下的同一位置时，位置虽然相等，却不是我们写的；
    // 只看位置相等就跳过，会让“回到底部”卡在离底挡位（上滑再滑回底部，按钮不退）。
    if (stick.current && Math.abs(element.scrollTop - ours.current) <= 1) return
    stick.current = bottom; setAtBottom(bottom)
  }, [])
  const onJump = useCallback((element: HTMLElement, last: boolean) => {
    if (last) backToBottom()
    else { stick.current = false; setAtBottom(false); element.scrollIntoView({ block: 'center' }) }
  }, [backToBottom])
  return { scroller, atBottom, backToBottom, pauseFollowing, restore, onScroll, onJump }
}
