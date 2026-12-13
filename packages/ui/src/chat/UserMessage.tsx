import { Icon } from '../icons'
import { MessageAttachments } from './MessageAttachments'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { formatMessageTime } from './chatTime'
import type {ChatImage} from './types'

/** 发送链路在消息操作行里显示的短暂状态；成功后由宿主在约 1.2s 后收起。 */
export type UserMessageSendState = 'sending' | 'sent' | 'unconfirmed'

/**
 * 一条学生消息：气泡 + 消息级操作（复制 / 编辑，已确认 2026-10-11 第 24 条）。
 * 编辑就地改写：气泡隐掉、原位换成输入区，由宿主确认改写；可提供持久化的受控编辑草稿。
 * 原文留在 DOM 里，消息导航导轨的摘要不跟着断。
 */
export interface UserMessageProps {
  text: string
  images?:ChatImage[]
  attachmentNames?: readonly string[]
  unavailableImages?: readonly string[]
  /** 这条说出来的时刻；有就标在操作键左侧。 */
  at?: string
  /** 保存改写；不传则不给编辑键。 */
  onEdit?: (next: string) => void | Promise<void>
  /** Optional host-owned edit state survives view unmounts. */
  editDraft?: { text: string; editing: boolean }
  onEditDraftChange?: (draft: { text: string; editing: boolean }) => void
  onRequestEdit?: () => Promise<void>
  /** 回合生成中：这一问正在被回答，编辑键先禁用。 */
  busy?: boolean
  /** 发送请求 id，用于发送接力的目标匹配。 */
  sendId?: string
  /** sending / sent / unconfirmed；不传则不占操作行。 */
  sendState?: UserMessageSendState
  /** 发送接力期间由接力层接管显示，消息本身等落位后再出现。 */
  sendFlight?: boolean
  /** 与正文一起排布在气泡内的引用标签（任务/字段/插件等蓝色标签）。 */
  references?: ReactNode
}

export function UserMessage({
  text,
  at,
  onEdit,
  busy,
  images,
  attachmentNames,
  unavailableImages,
  editDraft,
  onEditDraftChange,
  onRequestEdit,
  sendId,
  sendState,
  sendFlight,
  references,
}: UserMessageProps) {
  const [localEditing, setLocalEditing] = useState(false)
  const [localDraft, setLocalDraft] = useState(text)
  const editing = editDraft?.editing ?? localEditing
  const draft = editDraft?.text ?? localDraft
  const changeEdit = (text: string, editing: boolean) => {
    if (editDraft) onEditDraftChange?.({ text, editing })
    else { setLocalDraft(text); setLocalEditing(editing) }
  }
  const [copied, setCopied] = useState(false)
  const [copyError,setCopyError]=useState(false)
  const fieldRef = useRef<HTMLTextAreaElement>(null)

  // 编辑区跟内容长，不出内层滚动条
  const grow = () => {
    const el = fieldRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 240) + 'px'
    el.style.overflowY = el.scrollHeight > 240 ? 'auto' : 'hidden'
  }

  const save = () => {
    const next = draft.trim()
    if (!editDraft) {
      setLocalEditing(false)
      if (next && next !== text) void onEdit?.(next)
    } else if (next && next !== text) {
      void Promise.resolve().then(() => onEdit?.(next)).then(() => changeEdit(next, false)).catch(() => {})
    } else changeEdit(draft, false)
  }

  useLayoutEffect(() => {
    if (!editing) return
    const el = fieldRef.current
    if (!el) return
    grow()
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editing, draft])

  return (
    <div className={'chat-message user' + (editing ? ' editing' : '') + (sendFlight ? ' is-send-flight' : '')}
      {...(sendId ? { 'data-request-id': sendId } : {})}
      data-send-state={sendState}
      {...(at ? { 'data-at': at } : {})}>
      <MessageAttachments images={images} attachmentNames={attachmentNames} unavailableImages={unavailableImages} />
      {text&&<div className="bubble">{references}{text}</div>}
      {editing ? (
        <div className="user-edit">
          <textarea
            ref={fieldRef}
            className="user-edit-field"
            rows={1}
            aria-label="修改这条消息"
            value={draft}
            disabled={busy}
            onChange={(e) => {
              changeEdit(e.target.value, true)
              grow()
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                changeEdit(text, false)
              } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                save()
              }
            }}
          />
          <div className="user-edit-btns">
            <button className="outline" disabled={busy} onClick={() => changeEdit(text, false)}>
              取消
            </button>
            <button className="primary" disabled={busy || !draft.trim()} onClick={save}>
              发送
            </button>
          </div>
        </div>
      ) : (
        <div className="turn-actions">
          {sendState && (
            <span className="turn-send-state" data-state={sendState} role="status">
              {sendState === 'sending' ? <><i aria-hidden="true" />发送中</>
                : sendState === 'sent' ? <><Icon name="check" size={12} />已发送</>
                  : <><i aria-hidden="true" />待确认</>}
            </span>
          )}
          {/* 学生侧时间戳在操作键左边：先看到这条是何时说，再看到能对它做什么 */}
          {at && (
            <time className="turn-time" dateTime={at}>
              {formatMessageTime(at)}
            </time>
          )}
          <button
            aria-label={copied ? '已复制' : '复制这条消息'}
            title={copied ? '已复制' : '复制'}
            onClick={async () => {
              setCopied(false);setCopyError(false)
              try {await navigator.clipboard.writeText(text);setCopied(true);window.setTimeout(() => setCopied(false), 1500)}
              catch {setCopyError(true)}
            }}
          >
            <Icon className={copied ? 'copied' : ''} name={copied ? 'check' : 'copy'} size={16} />
          </button>
          {copyError&&<span role="status">复制失败，请选择正文手动复制</span>}
          {onEdit && (
            <button
              aria-label="编辑这条消息"
              title={busy ? '正在核对操作' : '编辑'}
              disabled={busy}
              onClick={() => {
                // 没有宿主确认步骤时直接进入编辑：少一次无意义的 microtask，
                // 编辑框和焦点在同一帧出现，不会出现“点开了但焦点还在按钮上”的空档。
                if (!onRequestEdit) { changeEdit(text, true); return }
                void (async () => {
                  try { await onRequestEdit(); changeEdit(text, true) } catch {}
                })()
              }}
            >
              <Icon name="pen" size={16} />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
