import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { toast } from '@xunjie/ui/feedback'
import { Icon } from '../icons'

export interface StudentNoteEntry {
  version: number
  timeLabel: string
  note: string
}

interface StudentNoteProps {
  studentName: string
  note: string
  timeline: StudentNoteEntry[]
  currentVersion: number
  quoted: boolean
  feedbackLocked: boolean
  onQuote: (note: string) => void
}

/** 反馈里引用学生说明的唯一写法，按钮的“已引用”状态也按同一份文字核对。 */
export const studentNoteQuote = (note: string) => `学生说明：「${note.trim()}」`

/** 作者身份由上方封面承担；说明只留原文，展开时再沿当前学生的版本历史向上读。 */
export function StudentNote({ studentName, note, timeline, currentVersion, quoted, feedbackLocked, onQuote }: StudentNoteProps) {
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const copyTimer = useRef<number | null>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
  }, [])

  const canExpand = timeline.length > 1
  useEffect(() => {
    if (!canExpand) setExpanded(false)
  }, [canExpand])
  // 展开与收起把按钮换到了另一处，键盘操作后要让焦点跟着走，否则会掉回页首。
  useEffect(() => {
    if (!restoreFocus.current) return
    restoreFocus.current = false
    toggleRef.current?.focus()
  }, [expanded])

  const copyNote = async () => {
    if (!note) return
    try {
      await navigator.clipboard.writeText(note)
      setCopied(true)
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('复制失败，可以手动选中这段说明。')
    }
  }

  const tools = () => <div className="t-note-tools" role="group" aria-label="学生说明操作">
    <button type="button" className={'t-note-tool' + (copied ? ' is-copied' : '')}
      aria-label={copied ? '已复制学生说明' : '复制学生说明'}
      title={copied ? '已复制到剪贴板' : '把这句说明复制到剪贴板'}
      onClick={() => void copyNote()}>
      {copied ? <Icon name="check" size={14} /> : <Icon name="copy" size={14} />}
      <span>{copied ? '已复制' : '复制'}</span>
    </button>
    <button type="button" className={'t-note-tool' + (quoted ? ' is-quoted' : '')}
      disabled={feedbackLocked || quoted}
      aria-label={quoted ? '学生说明已在教师反馈中' : '把学生说明引用到教师反馈'}
      title={quoted ? '学生说明已在教师反馈中' : feedbackLocked ? '反馈发送中，暂不能引用' : '把学生说明加进教师反馈'}
      onClick={() => onQuote(note)}>
      {quoted ? <Icon name="check" size={14} /> : <Icon name="insert-prompt" size={14} />}
      <span>{quoted ? '已引用' : '引用到反馈'}</span>
    </button>
  </div>

  // 展开入口跟着说明正文走：收起态在纸面底部左侧，展开后落在时间线末尾。
  const expandToggle = () => <button ref={toggleRef} type="button"
    className={'t-note-all' + (expanded ? ' is-open' : '')}
    aria-expanded={expanded} aria-controls="t-note-timeline"
    aria-label={expanded ? '收起提交历史' : `展开${studentName}的全部 ${timeline.length} 次提交`}
    onClick={event => {
      restoreFocus.current = event.detail === 0
      setExpanded(current => !current)
    }}>
    <span>{expanded ? '收起' : '全部提交'}</span>
    {!expanded && <span className="t-note-all-count">{timeline.length} 次</span>}
    <Icon name="alt-arrow-down" size={12} />
  </button>

  return <section className="t-detail-section t-note" aria-labelledby="t-student-note">
    <h3 id="t-student-note"><Icon name="clipboard-text" size={16} />学生说明</h3>
    {expanded && canExpand ? <>
      <ul id="t-note-timeline" className="t-note-timeline"
        aria-label={`${studentName}的全部提交，共 ${timeline.length} 份，按提交时间排列`}>
        {timeline.map((entry, index) => {
          const current = entry.version === currentVersion
          return <li key={entry.version} className={'t-note-tl-item' + (current ? ' is-current' : '')}
            style={{ '--note-i': index } as CSSProperties} aria-current={current ? 'true' : undefined}>
            <span className="t-note-tl-dot" aria-hidden="true" />
            <div className="t-note-tl-body">
              <p className="t-note-tl-meta">
                <span>第 {entry.version} 次提交</span>
                <span className="t-note-tl-sep" aria-hidden="true">·</span>
                <span className="t-note-tl-time">{entry.timeLabel}</span>
                {current && <span className="t-note-tl-now">当前</span>}
              </p>
              {entry.note
                ? <p className="t-note-tl-note">{entry.note}</p>
                : <p className="t-note-tl-note is-empty">学生没有填写提交说明。</p>}
              {current && <div className="t-note-foot">
                {expandToggle()}
                {entry.note ? tools() : null}
              </div>}
            </div>
          </li>
        })}
      </ul>
    </> : note ? <div className="t-note-sheet">
      <blockquote className="t-note-quote">{note}</blockquote>
      <div className="t-note-foot">
        {canExpand ? expandToggle() : <span />}
        {tools()}
      </div>
    </div> : <div className="t-note-sheet is-empty">
      <div className="t-note-empty-body">
        <span className="t-note-empty-icon" aria-hidden="true"><Icon name="pen-new-square" size={18} /></span>
        <span className="t-note-empty-copy">
          <strong>学生没有填写提交说明。</strong>
          <small>可以先看附件和作品，再写反馈。</small>
        </span>
      </div>
      {canExpand && <div className="t-note-foot">{expandToggle()}</div>}
    </div>}
    <span className="t-sr-only" role="status">{copied ? '学生说明已复制到剪贴板' : ''}</span>
  </section>
}
