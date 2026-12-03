import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from '@xunjie/ui/feedback'
import { Icon } from '@xunjie/ui/icons'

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

/** 展开走布局移动档（350ms）。S 曲线首帧就冲到三倍均速，纸面像被弹出去；
    这里用 ease 的显式写法，从静止起步、过半后收，147px 的行程每帧最多 16px。
    收起比展开快：退出不该让老师等。 */
const RISE_MS = 350
const FOLD_MS = 240
const RISE_EASE = 'cubic-bezier(0.25, 0.1, 0.25, 1)'
/** 同一条曲线的参数式，用来反解纸沿走到某处的时间。 */
const sCurve = (t: number, p1: number, p2: number) => {
  const u = 1 - t
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t
}
/** 纸沿走到 fraction 处时，整段动画已过去多少比例——用来排每一条的浮出时刻。 */
const paperEdgeTime = (fraction: number) => {
  const target = Math.min(1, Math.max(0, fraction))
  let low = 0
  let high = 1
  for (let step = 0; step < 22; step += 1) {
    const mid = (low + high) / 2
    if (sCurve(mid, 0.1, 1) < target) low = mid
    else high = mid
  }
  return sCurve((low + high) / 2, 0.25, 0.25)
}

/** 纸沿推拉：高度从 from 走到 to，自由边用 14px 渐变蒙开，半行字不会是被裁断的。
    收起时自由边朝卡片走，展开时朝外走，所以同一段蒙版两个方向都能用。 */
function slide(el: HTMLDivElement, from: number, to: number, ms: number, keepAuto: boolean, done: () => void) {
  const free = el.classList.contains('is-up') ? 'to top' : 'to bottom'
  const mask = `linear-gradient(${free}, transparent 0, #000 14px)`
  el.style.setProperty('-webkit-mask-image', mask)
  el.style.setProperty('mask-image', mask)
  el.style.transition = 'none'
  el.style.height = `${from}px`
  void el.offsetHeight
  el.style.transition = `height ${ms}ms ${RISE_EASE}`
  el.style.height = `${to}px`
  let settled = false
  const finish = () => {
    if (settled) return
    settled = true
    el.removeEventListener('transitionend', onEnd)
    window.clearTimeout(timer)
    el.style.transition = ''
    el.style.height = keepAuto ? 'auto' : '0px'
    el.style.removeProperty('-webkit-mask-image')
    el.style.removeProperty('mask-image')
    done()
  }
  const onEnd = (event: TransitionEvent) => {
    if (event.target === el && event.propertyName === 'height') finish()
  }
  el.addEventListener('transitionend', onEnd)
  // 过渡被打断时 transitionend 不一定来，兜底把固定高度和蒙版收掉。
  const timer = window.setTimeout(finish, ms + 120)
  return () => {
    el.removeEventListener('transitionend', onEnd)
    window.clearTimeout(timer)
  }
}

/** 作者身份由上方封面承担；说明只留原文，展开时再沿当前学生的版本历史向上读。 */
export function StudentNote({ studentName, note, timeline, currentVersion, quoted, feedbackLocked, onQuote }: StudentNoteProps) {
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  // 收起要先把纸折回去再换回折叠态，这段时间由 closing 撑着时间线不卸载。
  const [closing, setClosing] = useState(false)
  const copyTimer = useRef<number | null>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const riseUpRef = useRef<HTMLDivElement>(null)
  const riseDownRef = useRef<HTMLDivElement>(null)
  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
  }, [])

  const canExpand = timeline.length > 1
  const currentEntry = timeline.find(entry => entry.version === currentVersion) ?? timeline[timeline.length - 1]
  // 当前这份可能不是最后一次：更早的往上长，更晚的往下长，两段都从卡片边缘起。
  const older = timeline.filter(entry => entry.version < (currentEntry?.version ?? 0))
  const newer = timeline.filter(entry => entry.version > (currentEntry?.version ?? 0))
  // 折回去的这一小段仍然渲染时间线，按钮也就还留在原地，不会先跳一下再换位置。
  const showTimeline = canExpand && (expanded || closing)
  const toggleOpen = expanded || closing
  useEffect(() => {
    if (!canExpand) { setExpanded(false); setClosing(false) }
  }, [canExpand])
  // 展开与收起把按钮换到了另一处，键盘操作后要让焦点跟着走，否则会掉回页首。
  // 收起时按钮要等纸折回去才换位置，所以焦点等动画落定再给。
  useEffect(() => {
    if (!restoreFocus.current || closing) return
    restoreFocus.current = false
    toggleRef.current?.focus()
  }, [expanded, closing])
  // 展开是纸面沿墨线滑出，收起是原路折回去：高度只走布局，条目按纸沿经过它的时刻逐条浮出。
  // 高度用 rect 量（带小数），到位后设回 auto，末帧不会为半像素回弹一下。
  const animatedRef = useRef(false)
  useLayoutEffect(() => {
    const blocks = [riseUpRef.current, riseDownRef.current].filter((el): el is HTMLDivElement => el !== null)
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (!expanded) {
      animatedRef.current = false
      if (!closing) return
      if (!blocks.length || reduce) {
        for (const el of blocks) el.style.height = '0px'
        setClosing(false)
        return
      }
      let left = blocks.length
      const stops: Array<() => void> = []
      const one = () => {
        left -= 1
        if (left <= 0) setClosing(false)
      }
      for (const el of blocks) {
        const inner = el.firstElementChild as HTMLElement | null
        const from = inner ? inner.getBoundingClientRect().height : 0
        if (from < 2) { el.style.height = '0px'; one(); continue }
        stops.push(slide(el, from, 0, FOLD_MS, false, one))
      }
      return () => stops.forEach(stop => stop())
    }

    if (!blocks.length) return
    const animate = !animatedRef.current
    animatedRef.current = true
    if (!animate || reduce) {
      for (const el of blocks) {
        el.style.transition = ''
        el.style.height = 'auto'
        el.style.removeProperty('-webkit-mask-image')
        el.style.removeProperty('mask-image')
      }
      return
    }
    const cleanups: Array<() => void> = []
    for (const el of blocks) {
      const inner = el.firstElementChild as HTMLElement | null
      if (!inner) continue
      const target = inner.getBoundingClientRect().height
      if (target < 2) { el.style.transition = ''; el.style.height = 'auto'; continue }
      const items = Array.from(inner.children) as HTMLElement[]
      // 收起途中又点开：从当前高度接着长，不跳回 0，也不再重排一遍逐条浮出。
      const current = el.getBoundingClientRect().height
      const fresh = current < 2
      if (fresh) {
        // 先量条目的自然位置，反解同一条缓动得到纸沿压过它上沿的时刻；
        // 条目在那之后 170ms 内从纸下 6px 浮回原位，不是整段一起淡入。
        const innerTop = inner.getBoundingClientRect().top
        for (const item of items) {
          const offset = item.getBoundingClientRect().top - innerTop
          const delay = Math.max(0, Math.round(paperEdgeTime(offset / target) * RISE_MS) - 20)
          item.style.setProperty('--rise-delay', `${delay}ms`)
        }
        el.classList.add('is-opening')
      }
      const span = Math.max(0, target - current)
      const ms = fresh ? RISE_MS : Math.max(140, Math.round(RISE_MS * (span / target)))
      const stop = slide(el, current, target, ms, true, () => {})
      // 高度到位时最后一条还在淡入，等它走完再摘动画类，避免末帧闪一下。
      const timer = window.setTimeout(() => {
        el.classList.remove('is-opening')
        for (const item of items) item.style.removeProperty('--rise-delay')
      }, ms + 280)
      cleanups.push(() => {
        stop()
        window.clearTimeout(timer)
        el.classList.remove('is-opening')
        for (const item of items) item.style.removeProperty('--rise-delay')
      })
    }
    return () => cleanups.forEach(run => run())
  }, [expanded, closing, canExpand, currentVersion])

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
    className={'t-note-all' + (toggleOpen ? ' is-open' : '')}
    aria-expanded={expanded} aria-controls="t-note-timeline"
    aria-label={expanded ? '收起提交历史' : `展开${studentName}的全部 ${timeline.length} 次提交`}
    onClick={event => {
      restoreFocus.current = event.detail === 0
      if (expanded) {
        setExpanded(false)
        if (canExpand) setClosing(true)
      } else {
        setClosing(false)
        setExpanded(true)
      }
    }}>
    <span>{toggleOpen ? '收起' : '全部提交'}</span>
    {!toggleOpen && <span className="t-note-all-count">{timeline.length} 次</span>}
    <Icon name="alt-arrow-down" size={12} />
  </button>

  const entryRow = (entry: StudentNoteEntry) => <div key={entry.version} role="listitem" className="t-note-tl-item">
    <span className="t-note-tl-dot" aria-hidden="true" />
    <div className="t-note-tl-body">
      <p className="t-note-tl-meta">
        <span>第 {entry.version} 次提交</span>
        <span className="t-note-tl-sep" aria-hidden="true">·</span>
        <span className="t-note-tl-time">{entry.timeLabel}</span>
      </p>
      {entry.note
        ? <p className="t-note-tl-note">{entry.note}</p>
        : <p className="t-note-tl-note is-empty">学生没有填写提交说明。</p>}
    </div>
  </div>

  return <section className="t-detail-section t-note" aria-labelledby="t-student-note">
    <h3 id="t-student-note"><Icon name="student-quote" size={16} />学生说明</h3>
    {showTimeline ? <>
      <div id="t-note-timeline" className="t-note-timeline" role="list"
        aria-label={`${studentName}的全部提交，共 ${timeline.length} 份，按提交时间排列`}>
        {/* 卡片是锚点：更早的从它上沿往上长，更晚的从它下沿往下长，两段都贴着卡片边缘收放。 */}
        {older.length > 0 && <div ref={riseUpRef} className="t-note-tl-rise is-up" role="presentation">
          <div className="t-note-tl-rise-inner" role="presentation">{older.map(entryRow)}</div>
        </div>}
        <div role="listitem" aria-current="true" className="t-note-tl-item is-current">
          <span className="t-note-tl-dot" aria-hidden="true" />
          <div className="t-note-tl-body">
            <div className="t-note-tl-main">
              <span className="t-note-tl-now">当前</span>
              {note
                ? <p className="t-note-tl-note">{note}</p>
                : <p className="t-note-tl-note is-empty">学生没有填写提交说明。</p>}
            </div>
            <div className="t-note-foot">
              {expandToggle()}
              {note ? tools() : null}
            </div>
          </div>
        </div>
        {newer.length > 0 && <div ref={riseDownRef} className="t-note-tl-rise is-down" role="presentation">
          <div className="t-note-tl-rise-inner" role="presentation">{newer.map(entryRow)}</div>
        </div>}
      </div>
    </> : note ? <div className="t-note-sheet">
      <div className="t-note-text">
        <blockquote className="t-note-quote">{note}</blockquote>
      </div>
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
