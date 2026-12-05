import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { captureSendFlightText, sendFlightStarted, subscribeSendFlight } from '@xunjie/ui/chat'
import { HomeAssistant } from '@xunjie/ui/foundation'
import { stageHomeSend } from './home-send'

export function ProductHomeAssistant({ onOpen, onSend, sending = false }: {
  onOpen(): void; onSend(text: string): void; sending?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [departed, setDeparted] = useState(false)
  const assistant = useRef<HTMLDivElement>(null)

  const close = useCallback(() => {
    if (sending) return
    setOpen(false)
    assistant.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
  }, [sending])
  const expand = useCallback(() => { if (sending) return; onOpen(); setOpen(true) }, [onOpen, sending])
  const toggle = useCallback(() => { if (open) close(); else expand() }, [open, close, expand])
  // 发送前拍下气泡里的正文与字体：路由这一帧就换走，首页输入框随即卸载，
  // 只有这张快照能让同一行字在对话页接上。文字用 onSend 的口径（已去首尾空白），
  // 与首条消息、会话标题逐字一致。
  const send = useCallback((text: string) => {
    if (sending) return
    const source = captureSendFlightText(assistant.current?.querySelector<HTMLInputElement>('.ask-form input') ?? null)
    if (source) stageHomeSend(text, { text: { ...source, text }, items: [] })
    onSend(text)
  }, [onSend, sending])

  // 对话页的接力层真正把正文摆上屏之后，首页气泡才开始收光；否则点击到换页之间
  // 会出现一段没有文字的空白输入框。
  useLayoutEffect(() => {
    if (!sending) { setDeparted(false); return }
    const sync = () => { if (sendFlightStarted()) setDeparted(true) }
    sync()
    return subscribeSendFlight(sync)
  }, [sending])

  useEffect(() => {
    if (sending) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]')) return
      const shortcut = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'j'
      if (!shortcut && !(open && event.key === 'Escape')) return
      event.preventDefault()
      if (!event.repeat) toggle()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, toggle, sending])

  return <div ref={assistant}>
    <HomeAssistant open={open} value={draft} onChange={setDraft} onSend={send}
      onToggle={toggle} onOpen={expand} onClose={close} sending={sending} departed={departed} />
  </div>
}
