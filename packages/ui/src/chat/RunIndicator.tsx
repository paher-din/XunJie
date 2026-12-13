import { useEffect, useState } from 'react'
import { formatDuration } from './duration'

/**
 * 回合状态行：左边一只持续变形的圈⇄无穷符号，右边一句会滚动的状态词 + 走过的秒数。
 *
 * 原型照 fluidfunctionalism 的 ThinkingIndicator 一比一搬：字形是同一组命令的五段路径
 * （圆 → 无穷 → 反向圆 → 无穷 → 圆，6s 一圈），文字是同一格里上下滚（进 240ms / 出 160ms，
 * cubic-bezier(.4, 0, .2, 1)），面上再压一道 300% 宽的渐变高光（1.5s 一次）。
 * 差别只在语义：那边按 4s 轮播装饰词，这里跟着回合相位换词，所以不做定时轮播。
 *
 * 相位：等待首个输出 → 等待响应；模型在思考 → 正在思考；工具在跑 → 正在执行；落定 → 已执行。
 * 落定那一刻字形收成 0 宽（240ms），文字回到实色——「执行完就收起」，不是又换一只图标。
 *
 * 循环动画是设计规范⑦的白名单项：字形 6s、高光 1.5s，与「呼吸点 / 光标」同档；
 * 减少动效时全部停掉，只留静态圆和实色字。
 */
export type RunPhase = 'waiting' | 'thinking' | 'executing' | 'settled'

export const RUN_PHASE_LABEL: Record<RunPhase, string> = {
  waiting: '等待响应',
  thinking: '正在思考',
  executing: '正在执行',
  settled: '已执行',
}

/* 三个形状（圆 / 无穷 / 反向圆）的命令数一致（一移四曲一闭合），CSS 才能逐点插值；
   五段路径写在 run-indicator.css 的 @keyframes 里，这里只放首帧，脚本未跑到动画时也是圆。 */
const CIRCLE_A = 'M 12 8 C 14.21 8 16 9.79 16 12 C 16 14.21 14.21 16 12 16 C 9.79 16 8 14.21 8 12 C 8 9.79 9.79 8 12 8 Z'

export interface RunIndicatorProps {
  phase: RunPhase
  activeLabel?: string | undefined
  /** 已知总时长（执行记录行）：直接显示，不再自己走表。 */
  durationMs?: number
  /** 只有开始时间时（等待行）自己每 1000ms 走一格。 */
  since?: string | number
  /** 回合身份（通常是 run.createdAt）：等待行与执行记录行是两个宿主，靠它接上前一个状态词。 */
  flowKey?: string
}

/* 等待行换成执行记录行时会整棵重挂。记住每个回合最后一个状态词，新宿主挂载时把它当作「上一句」滚出去，
   承接才连贯；10s 前的记录不再采用，免得两个回合的开场互相串词。 */
const lastPhaseByFlow = new Map<string, { phase: RunPhase; at: number }>()

function takePreviousPhase(flow: string | undefined, phase: RunPhase) {
  if (!flow || phase === 'settled') return ''
  const last = lastPhaseByFlow.get(flow)
  if (!last || last.phase === phase || Date.now() - last.at > 10_000) return ''
  return RUN_PHASE_LABEL[last.phase]
}

/** 秒表：固定时长优先；否则按开始时间走，落定后停。 */
function useElapsed(phase: RunPhase, durationMs?: number, since?: string | number) {
  const startedAt = typeof since === 'number' ? since : since ? Date.parse(since) : NaN
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (phase === 'settled' || durationMs !== undefined || !Number.isFinite(startedAt)) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [phase, durationMs, startedAt])
  if (durationMs !== undefined) return Math.max(0, durationMs)
  if (!Number.isFinite(startedAt)) return 0
  return Math.max(0, (phase === 'settled' ? now : Date.now()) - startedAt)
}

/** 两个字叠在同一格：旧字向上滚出、新字从下面滚进来，各自带面（高光只画在字面上）。 */
function RollingWord({ text, animate, initialPrevious = '' }: { text: string; animate: boolean; initialPrevious?: string }) {
  const [{ current, previous }, setWords] = useState({ current: text, previous: initialPrevious })
  useEffect(() => {
    if (!initialPrevious) return
    const timer = window.setTimeout(() => setWords(words => ({ ...words, previous: '' })), 240)
    return () => window.clearTimeout(timer)
  }, [initialPrevious])
  useEffect(() => {
    if (text === current) return
    if (!animate) { setWords({ current: text, previous: '' }); return }
    setWords({ current: text, previous: current })
    const timer = window.setTimeout(() => setWords(words => ({ ...words, previous: '' })), 240)
    return () => window.clearTimeout(timer)
  }, [text, current, animate])
  return (
    <span className="run-word-slot">
      {previous && <span key={previous} className="run-word is-out" aria-hidden="true"><span className="run-word-face">{previous}</span></span>}
      <span key={current} className={'run-word' + (previous ? ' is-in' : '')}><span className="run-word-face">{current}</span></span>
    </span>
  )
}

export function RunIndicator({ phase, activeLabel, durationMs, since, flowKey }: RunIndicatorProps) {
  const settled = phase === 'settled'
  const elapsed = useElapsed(phase, durationMs, since)
  const flow = flowKey ?? (since === undefined ? undefined : String(since))
  const [initialPrevious] = useState(() => takePreviousPhase(flow, phase))
  useEffect(() => {
    if (!flow) return
    lastPhaseByFlow.set(flow, { phase, at: Date.now() })
    for (const [key, value] of lastPhaseByFlow) if (Date.now() - value.at > 10_000) lastPhaseByFlow.delete(key)
  }, [flow, phase])
  // 历史行一挂载就是「已执行」：字形本就该是收起的，不能开场再演一次 20px→0 的收拢。
  const [entered, setEntered] = useState(false)
  useEffect(() => setEntered(true), [])
  // 字形按绝对时间取相位：等待行换成执行记录行时 SVG 会重挂，负 delay 让它从同一帧接着走，不跳回圆。
  const [phaseOffset] = useState(() => -(Date.now() % 6000))
  return (
    <span className="run-indicator" data-settled={settled || undefined} data-entered={entered || undefined}>
      <span className="run-glyph-slot" aria-hidden="true">
        <svg className="run-glyph" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
          strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
          {/* 参考图的形状只占 24 格里的 8–14 格，照原样放进 20px 框，视觉上只有 7px，比同行的 16px 图标小一档。
              按 12,12 放大 1.35 倍，无穷约 16px 宽，和下面的思考 / 工具图标同量级；描边同步收细，保持原来的发丝感。 */}
          <g transform="translate(12 12) scale(1.35) translate(-12 -12)">
            <path d={CIRCLE_A} style={{ animationDelay: `${phaseOffset}ms` }} />
          </g>
        </svg>
      </span>
      {/* 动效词只给眼睛看：等待行由外层 role=status 的静态句播报，执行记录头由 aria-label 播报。 */}
      <span aria-hidden="true">{!settled && activeLabel ? activeLabel :
        <RollingWord text={RUN_PHASE_LABEL[phase]} animate={!settled} initialPrevious={initialPrevious} />}</span>
      <span className="run-time" aria-hidden="true">{formatDuration(elapsed)}</span>
    </span>
  )
}
