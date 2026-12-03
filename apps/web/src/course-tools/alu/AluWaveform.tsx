import { Fragment, memo, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { Button, SelectField } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { WorkspacePopover } from '@xunjie/ui/workspace'
import { describeAluVcdRange, normalizeAluWaveRange, parseAluVcd, type AluVcd, type AluVcdSignal,
  type AluWaveRange } from '@xunjie/contracts/alu-waveform'
import type { AluBoardMapping } from './mapping'
import { groupSignals, plotWidth, plotX, signalName, signalTracks, specialStates, valueAtTick,
  type RangeCopy, type TraceSample } from './waveform-tracks'
import './waveform.css'

type SignalSection = 'inputs' | 'other'
type SectionState = Partial<Record<SignalSection, boolean>>

export type AluWaveformProps = {
  vcdText: string | null
  mapping?: AluBoardMapping | null
  selection: AluWaveRange | null
  onChange: (selection: AluWaveRange | null) => void
  onReference?: (range: AluWaveRange, anchor: HTMLElement) => void
  sourceLabel: string
  incomplete?: boolean
  suppressed?: boolean
  loading?: boolean
  error?: string
}

/** Rendering only. The caller owns execution, resources, saved selection and references. */
export function AluWaveform(props: AluWaveformProps) {
  if (props.suppressed) return <p className="alu-waveform__message" role="status">运行后查看波形</p>
  if (props.loading) return <p className="alu-waveform__message" role="status">正在读取波形…</p>
  if (props.error) return <p className="alu-waveform__message" role="alert">{props.error}</p>
  if (props.vcdText === null) return <p className="alu-waveform__message" role="status">{props.incomplete ? '输出不完整 · 暂无波形' : '暂无波形'}</p>
  return <ParsedWaveform {...props} vcdText={props.vcdText} />
}

function selectedView(parsed: AluVcd, selection: AluWaveRange | null): { copy: RangeCopy | null; error: string } {
  if (!selection || parsed.status !== 'valid') return { copy: null, error: '' }
  try {
    const normalized = normalizeAluWaveRange(parsed, selection)
    if (normalized.signalIds.length > 64) throw new Error('一次最多展示 64 条信号，请减少所选信号。')
    const copy = JSON.parse(describeAluVcdRange(parsed, normalized)) as RangeCopy
    if (copy.signals.reduce((count, signal) => count + signal.changes.length, 0) > 4096)
      throw new Error('所选范围变化过多，请缩小时间范围或减少信号。')
    return { copy, error: '' }
  } catch (error) { return { copy: null, error: error instanceof Error ? error.message : '无法读取所选波形范围。' } }
}

function ParsedWaveform(props: AluWaveformProps & { vcdText: string }) {
  const panel = useRef<HTMLElement>(null)
  const parsed = useMemo(() => parseAluVcd(props.vcdText), [props.vcdText])
  const groups = useMemo(() => groupSignals(parsed.signals), [parsed])
  const defaultOutputs = useMemo(() => groups.outputs.length ? { signalIds: groups.outputs.map(signal => signal.id),
    fromTick: '0', toTick: parsed.lastTick } : null, [groups, parsed])
  const [cleared, setCleared] = useState<AluVcd | null>(null)
  const [openSections, setOpenSections] = useState<SectionState>({})
  const showSection = (section: SignalSection, open: boolean) => setOpenSections(previous => ({ ...previous, [section]: open }))
  const selection = props.selection ?? (cleared === parsed ? null : defaultOutputs)
  const view = useMemo(() => selectedView(parsed, selection), [parsed, selection])
  const [zoom, setZoom] = useState(1)
  const [draft, setDraft] = useState<{ source: AluVcd; key: string; fromTick: string; toTick: string; issue: string } | null>(null)
  const key = JSON.stringify(selection)
  const current = draft?.source === parsed && draft.key === key ? draft : { source: parsed, key,
    fromTick: selection?.fromTick ?? '0', toTick: selection?.toTick ?? parsed.lastTick, issue: '' }
  const edit = (field: 'fromTick' | 'toTick', value: string) => setDraft({ ...current, [field]: value, issue: '' })
  const choose = (range: AluWaveRange) => {
    try {
      const normalized = normalizeAluWaveRange(parsed, range)
      props.onChange(normalized)
      setDraft(null)
      return true
    } catch (error) {
      setDraft({ ...current, issue: error instanceof Error ? error.message : '无法选择波形范围。' })
      return false
    }
  }
  function resetSelection(useOutputs: boolean) {
    setCleared(useOutputs ? null : parsed)
    setOpenSections({})
    if (props.selection) props.onChange(null)
    setDraft(null)
  }
  if (parsed.status !== 'valid') return <p className="alu-waveform__message" role="alert">
    {parsed.status === 'incomplete' ? 'VCD 语法不完整' : 'VCD 无法解析'}：{parsed.issues[0]?.message}
  </p>
  const selected = new Set(selection?.signalIds)
  const showingDefault = Boolean(defaultOutputs && selection?.fromTick === '0' && selection.toTick === parsed.lastTick
    && selected.size === groups.outputs.length && groups.outputs.every(signal => selected.has(signal.id)))
  const hasPublicPorts = groups.inputs.length > 0 || groups.outputs.length > 0
  const otherSelected = groups.other.filter(signal => selected.has(signal.id)).length
  const signalChoices = (signals: readonly AluVcdSignal[], section?: SignalSection) => signals.map(signal => <label key={signal.id} title={signal.id}>
    <input type="checkbox" aria-label={`选择 ${signal.id}`} checked={selected.has(signal.id)}
      onChange={event => {
        if (section && event.currentTarget.checked) showSection(section, true)
        const signalIds = event.currentTarget.checked ? [...selected, signal.id]
          : [...selected].filter(id => id !== signal.id)
        if (!signalIds.length) resetSelection(false)
        else choose({ signalIds, fromTick: selection?.fromTick ?? '0', toTick: selection?.toTick ?? parsed.lastTick })
      }} />
    <span>{signalName(signal.id)}</span>
  </label>)
  return <section className="alu-waveform" aria-label="实验波形" ref={panel} tabIndex={-1}>
    <header className="alu-waveform__header">
      <div className="alu-waveform__heading">
        <h4 title={props.sourceLabel}>时序波形</h4>
        <span className="alu-waveform__unit">{parsed.timescale
          ? `${parsed.timescale.magnitude} ${parsed.timescale.unit} / tick` : '时间单位未声明'}</span>
        {props.incomplete && <span className="alu-waveform__incomplete" role="status">输出不完整</span>}
        {!props.incomplete && parsed.issues.some(issue => issue.code === 'recording-limited')
          && <span className="alu-waveform__incomplete" role="status">波形记录不完整</span>}
      </div>
      <div className="alu-waveform__tools" role="group" aria-label="波形工具">
        <WorkspacePopover label="信号" accessibleLabel="选择波形信号">
          <div className="alu-waveform__signals">
            {hasPublicPorts ? <>
              {groups.outputs.length > 0 && <fieldset><legend>输出</legend>{signalChoices(groups.outputs)}</fieldset>}
              {groups.inputs.length > 0 && <fieldset><legend>输入</legend>{signalChoices(groups.inputs, 'inputs')}</fieldset>}
              {groups.other.length > 0 && <details className="alu-waveform__other-signals">
                <summary>其他信号（{groups.other.length}）{otherSelected > 0 && ` · 已选 ${otherSelected}`}</summary>
                <fieldset aria-label="其他信号">{signalChoices(groups.other, 'other')}</fieldset>
              </details>}
            </> : <fieldset aria-label="波形信号">{signalChoices(groups.other)}</fieldset>}
            <div className="alu-waveform__selection">
              <span>已选 {selected.size} / {parsed.signals.length}</span>
              {defaultOutputs && !showingDefault && <button type="button" onClick={() => resetSelection(true)}>默认输出</button>}
              {selection && <button type="button" onClick={() => resetSelection(false)}>清除选择</button>}
            </div>
          </div>
        </WorkspacePopover>
        <WorkspacePopover label="视图" accessibleLabel="波形视图设置">
          <form className="alu-waveform__controls" aria-label="波形范围" onSubmit={event => {
            event.preventDefault()
            if (choose({ signalIds: selection?.signalIds ?? [], fromTick: current.fromTick, toTick: current.toTick }))
              panel.current?.focus({ preventScroll: true })
          }}>
            <label>起始 tick<input type="text" inputMode="numeric" aria-label="起始 tick" value={current.fromTick}
              onChange={event => edit('fromTick', event.currentTarget.value)} /></label>
            <label>结束 tick<input type="text" inputMode="numeric" aria-label="结束 tick" value={current.toTick}
              onChange={event => edit('toTick', event.currentTarget.value)} /></label>
            <label>缩放<SelectField label="显示缩放" popupClassName="alu-select-popup" value={String(zoom)} onChange={value => setZoom(Number(value))}
              options={[1, 2, 4, 8].map(value => ({ value: String(value), label: `${value}×` }))} /></label>
            <Button type="submit" variant="outline" disabled={!selected.size}>查看范围</Button>
            {current.issue && <p className="alu-waveform__message" role="alert">{current.issue}</p>}
          </form>
          <p className="alu-waveform__help">点击波形定位光标，左右方向键可逐 tick 移动。总线交叉处表示数值变化。</p>
        </WorkspacePopover>
        {props.onReference && <Button type="button" variant="outline" className="alu-waveform__cite" disabled={!view.copy} onClick={event => {
          if (view.copy) props.onReference?.(normalizeAluWaveRange(parsed, view.copy.range), event.currentTarget)
        }}><Icon name="link" size={14} />引用波形</Button>}
      </div>
    </header>
    {view.error && <p className="alu-waveform__message" role="alert">{view.error}</p>}
    {view.copy && <WaveRows copy={view.copy} sourceLabel={props.sourceLabel} zoom={zoom} mapping={props.mapping}
      openSections={openSections} showSection={showSection} />}
    {!selection && <p className="alu-waveform__message">{parsed.signals.length ? '在「信号」中选择要查看的波形。' : 'VCD 中没有信号'}</p>}
  </section>
}

function WaveRows({ copy, sourceLabel, zoom, mapping, openSections, showSection }: { copy: RangeCopy; sourceLabel: string; zoom: number; mapping?: AluBoardMapping | null;
  openSections: SectionState; showSection: (section: SignalSection, open: boolean) => void }) {
  const { range } = copy
  const start = BigInt(range.fromTick), end = BigInt(range.toTick), span = end - start
  const singleTick = span === 0n
  const [expansion, setExpansion] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [cursor, setCursor] = useState<bigint | null>(null)
  const tick = cursor === null || cursor > end || cursor < start ? end : cursor
  const position = 100 * plotX(tick, start, span) / plotWidth
  const middle = span > 1n && span % 2n === 0n ? String(start + span / 2n) : null
  const axis = useRef<HTMLDivElement>(null)
  const cursorHint = useId()
  const { sections, legend } = useMemo(() => {
    const bySection = groupSignals(copy.signals)
    const legend = new Set<keyof typeof specialStates>()
    const sections = (['outputs', 'inputs', 'other'] as const).map(section => {
      const signals = bySection[section]
      const foldable = section !== 'outputs' && bySection.outputs.length > 0
      const open = !foldable || Boolean(openSections[section])
      const groups = open ? signals.map(signal => signalTracks(signal, copy.range, mapping, expansion)) : []
      for (const group of groups) {
        for (const track of group.tracks) for (const sample of track.samples) {
          if (sample.kind !== 'binary') legend.add(sample.kind)
        }
      }
      return { section, count: signals.length, foldable, open, groups }
    })
    return { sections, legend: [...legend] }
  }, [copy, mapping, expansion, openSections])
  const seek = (event: PointerEvent<HTMLDivElement>) => {
    const node = event.currentTarget
    if (event.type === 'pointerdown') {
      if (event.button !== 0) return
      node.setPointerCapture(event.pointerId)
      axis.current?.focus({ preventScroll: true })
    } else if (!node.hasPointerCapture(event.pointerId)) return
    const bounds = node.getBoundingClientRect()
    if (!bounds.width) return
    const fraction = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
    const precision = 1000000n
    setCursor(start + (BigInt(Math.round(fraction * Number(precision))) * span + precision / 2n) / precision)
  }
  const plot = (id: string, samples: TraceSample[], bus = false) => <div className="alu-waveform__lane" onPointerDown={seek} onPointerMove={seek}>
    <SignalPlot id={id} samples={samples} range={range} bus={bus} />
  </div>
  return <>
    <div className="alu-waveform__scroll" tabIndex={0} role="region" aria-label="波形，可横向滚动">
      <div className="alu-waveform__timeline" data-mapped={mapping ? '' : undefined}
        style={{ width: `${zoom * 100}%`, '--alu-cursor': `${position}%` } as CSSProperties}>
        <div className="alu-waveform__axis">
          <div className="alu-waveform__axis-name"><span>信号</span>{mapping && <span>引脚</span>}<span>光标值</span></div>
          <div ref={axis} className={`alu-waveform__bounds${singleTick ? ' alu-waveform__bounds--point' : ''}`}
            role="slider" tabIndex={0} aria-label="波形时间光标" aria-valuemin={0} aria-valuemax={100} aria-valuenow={position}
            aria-valuetext={`${tick} tick`} aria-describedby={cursorHint} onPointerDown={seek} onPointerMove={seek}
            onKeyDown={event => {
              const next = { ArrowLeft: tick - 1n, ArrowRight: tick + 1n, Home: start, End: end }[event.key]
              if (next === undefined) return
              event.preventDefault()
              setCursor(next < start ? start : next > end ? end : next)
            }}>
            <span>{range.fromTick} tick</span>
            {middle && middle.length <= 10 && <span className="alu-waveform__mid">{middle}</span>}
            {!singleTick && <span>{range.toTick} tick</span>}
          </div>
        </div>
        {sections.filter(section => section.count).map(({ section, count, foldable, open, groups }) => <div key={section}
          className="alu-waveform__section" data-section={section}>
          {(section !== 'other' || foldable) && <div className="alu-waveform__section-head">
            {foldable && section !== 'outputs'
              ? <button type="button" className="alu-waveform__section-toggle" aria-expanded={open} onClick={() => showSection(section, !open)}>
                <Icon name="alt-arrow-right" size={12} variant="linear" tone="neutral" />
                <span>{section === 'inputs' ? '输入信号' : '其他信号'}（{count}）</span>
              </button>
              : <span className="alu-waveform__section-title">{section === 'outputs' ? '输出信号' : '输入信号'}</span>}
          </div>}
          {groups.map(({ signal, expandable, expanded, tracks, busPins }) => <Fragment key={signal.id}>
            {expandable && <div className={expanded ? 'alu-waveform__bus' : 'alu-waveform__row'}>
              <div className="alu-waveform__name">
                <button type="button" className="alu-waveform__bus-toggle" title={signal.id}
                  aria-label={`${expanded ? '折叠' : '展开'} ${signal.id}`} aria-expanded={expanded}
                  onClick={() => setExpansion(previous => new Map(previous).set(signal.id, !expanded))}>
                  <Icon name="alt-arrow-right" size={12} variant="linear" tone="neutral" /><span>{signalName(signal.id)}</span>
                </button>
                {mapping && <span className="alu-waveform__pin-name" title={busPins}>{busPins}</span>}
                {!expanded && <BusValue value={valueAtTick(tracks[0]!.samples, tick)} />}
              </div>
              {!expanded && plot(signal.id, tracks[0]!.samples, true)}
            </div>}
            {(!expandable || expanded) && tracks.map(track => <div className="alu-waveform__row" key={track.id}>
              <div className="alu-waveform__name" title={track.id}>
                <span className={expanded ? 'alu-waveform__bit-name' : 'alu-waveform__signal-name'}>{track.name}</span>
                {expanded || signal.width === 1
                  ? <PinLevel pin={track.pin} mapped={Boolean(mapping)} value={valueAtTick(track.samples, tick)} />
                  : <>{mapping && <span />}<BusValue value={valueAtTick(track.samples, tick)} /></>}
              </div>
              {plot(track.id, track.samples, !expanded && signal.width > 1)}
            </div>)}
          </Fragment>)}
        </div>)}
      </div>
    </div>
    <span id={cursorHint} hidden>点击波形或用左右方向键移动光标。Home 和 End 分别移至起点和终点。</span>
    <WaveFooter copy={copy} tick={tick} legend={legend} sourceLabel={sourceLabel} />
  </>
}

function BusValue({ value }: { value: string | null }) {
  return <span className="alu-waveform__bus-value" title={value ?? '未取得'}>{value ?? '未取得'}</span>
}

function PinLevel({ pin, value, mapped }: { pin?: string; value: string | null; mapped: boolean }) {
  const led = pin?.startsWith('LED')
  const label = value === '1' ? (led ? '亮' : '高') : value === '0' ? (led ? '灭' : '低')
    : value === 'X' ? '未知' : value === 'Z' ? '高阻' : '未取得'
  return <span className={pin ? 'alu-waveform__pin' : 'alu-waveform__unmapped'}>
    {mapped && <span className="alu-waveform__pin-name">{pin}</span>}{' '}
    <span className="alu-waveform__level" data-level={value ?? 'missing'}>{label}</span>
  </span>
}

function WaveFooter({ copy, tick, legend, sourceLabel }: {
  copy: RangeCopy; tick: bigint; legend: (keyof typeof specialStates)[]; sourceLabel: string
}) {
  const [open, setOpen] = useState(false)
  const eventsId = useId()
  return (
    <footer className="alu-waveform__footer">
      <div className="alu-waveform__status">
        <span className="alu-waveform__readout">光标 <strong>{String(tick)} tick</strong></span>
        {!legend.length && <span className="alu-waveform__cursor-tip">点击波形移动光标</span>}
        {legend.map(kind => <span className="alu-waveform__key" key={kind}>
          <svg width="18" height="8" aria-hidden="true"><path className={`alu-waveform__trace alu-waveform__trace--${kind}`} d="M0,4H18" /></svg>
          {specialStates[kind]}
        </span>)}
        <button className="alu-waveform__raw-toggle" type="button" aria-expanded={open} aria-controls={eventsId} onClick={() => setOpen(!open)}>
          原始变化<Icon name="alt-arrow-down" size={12} />
        </button>
      </div>
      <div id={eventsId} className="alu-waveform__events" hidden={!open}>
        {open && <RawEvents copy={copy} sourceLabel={sourceLabel} />}
      </div>
    </footer>
  )
}

const RawEvents = memo(function RawEvents({ copy, sourceLabel }: { copy: RangeCopy; sourceLabel: string }) {
  const { outputs, inputs, other } = groupSignals(copy.signals)
  return <><p className="alu-waveform__source">{sourceLabel}</p>{[...outputs, ...inputs, ...other].map(signal => <div key={signal.id}>
    <p className="alu-waveform__name" title={signal.id}>{signalName(signal.id)}</p>
    <table aria-label={`${signal.id} 原始变化`}>
      <thead><tr><th scope="col">原始 tick</th><th scope="col">四态值</th></tr></thead>
      <tbody>
        <tr><td>{copy.range.fromTick}（起点保持{signal.atFrom ? `，记录于 ${signal.atFrom.timeTick}` : ''}）</td>
          <td>{signal.atFrom?.value ?? '未取得'}</td></tr>
        {signal.changes.map((change, index) => <tr key={index}><td>{change.timeTick}</td><td>{change.value}</td></tr>)}
      </tbody>
    </table>
  </div>)}</>
})

const SignalPlot = memo(function SignalPlot({ id, range, samples, bus }: {
  id: string; range: AluWaveRange; samples: TraceSample[]; bus: boolean
}) {
  const singleTick = range.fromTick === range.toTick
  const paths: { className: string; d: string; title?: string }[] = []
  const fills: string[] = []
  // Long bit traces share a path per stroke style. Preserve every edge while keeping the SVG small.
  const batches = new Map<string, string[]>()
  samples.forEach(({ tick, value, kind, x, y }, index) => {
    const previous = samples[index - 1], next = samples[index + 1]
    const endTick = next?.tick ?? range.toTick
    // Only known adjacent levels have an edge. An unknown or unrecorded interval breaks the trace.
    const edge = !bus && kind === 'binary' && previous?.kind === 'binary' && previous.y !== y
    const point = tick === endTick && !edge
    const end = next?.x ?? plotWidth
    let path = edge ? `M${x},${previous.y}V${y}H${end}` : `M${x},${y}` + (point ? 'h0' : `H${end}`)
    if (bus && kind === 'binary' && !point) {
      const inset = Math.min(6, (end - x) / 2)
      const left = previous?.kind === 'binary' ? inset : 0
      const right = next?.kind === 'binary' ? inset : 0
      const top = `M${x},${left ? 20 : 12}L${x + left},12H${end - right}`
      const turn = right ? `L${end},20` : `V28`
      fills.push(top + turn + `L${end - right},28H${x + left}L${x},${left ? 20 : 28}Z`)
      path = [12, 28].map(level => (left ? `M${x},20L${x + left},${level}` : `M${x},${level}`)
        + `H${end - right}` + (right ? `L${end},20` : '')).join('')
    }
    const className = `alu-waveform__trace alu-waveform__trace--${kind}${point ? ' alu-waveform__sample' : ''}`
    if (samples.length > 128) {
      const batch = batches.get(className)
      if (batch) batch.push(path)
      else batches.set(className, [path])
    } else {
      const time = tick === endTick ? tick : `${tick} 至 ${endTick}`
      paths.push({ className, d: path, title: `${time} tick：${value ?? '未取得'}` })
    }
  })
  for (const [className, batch] of batches) paths.push({ className, d: batch.join('') })
  return <svg className="alu-waveform__plot" data-bus={bus || undefined} viewBox={`0 0 ${plotWidth} 40`} preserveAspectRatio="none" role="img"
    aria-label={`${id}，${range.fromTick} 至 ${range.toTick} tick；精确事件见原始变化`}>
    <path className="alu-waveform__guides" aria-hidden="true"
      d={singleTick ? 'M500,0V40' : 'M250,0V40M500,0V40M750,0V40'} />
    {fills.length > 0 && <path className="alu-waveform__band" d={fills.join('')} aria-hidden="true" />}
    {paths.map(({ className, d, title }, index) => <path key={index} className={className} d={d}>
      {title && <title>{title}</title>}
    </path>)}
  </svg>
})
