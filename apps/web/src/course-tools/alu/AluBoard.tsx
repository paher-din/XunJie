import { useEffect, useState } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { Seg7 } from '@xunjie/ui/workspace'
import boardPlate from './nexys4-ddr.webp'
import { boardParts, boardPosition, BoardSwitch, HardwareTarget, type BoardPart, type SwitchGesture } from './AluBoardHardware'
import { ALU_CONTROLS, type AluControl } from './state'
import type { AluBoardMapping } from './mapping'

export type AluReading =
  | { state: 'none' | 'waiting' | 'incomplete'; f?: string; cout?: string }
  | { state: 'binary' | 'unknown'; f: string; cout: string }

// The PCB is numbered from the right. Moving a course signal never moves its physical switch or LED.
const boardPins = Array.from({ length: 16 }, (_, index) => 15 - index)

type Selection = { kind: 'switch' | 'lamp'; pin: number } | { kind: 'part'; part: BoardPart } | { kind: 'display' | 'power' }
interface Inspection { title: string; detail: string; value?: string }

function bitLabel(bit: string | undefined) {
  if (bit === 'x') return 'X（未知）'
  if (bit === 'z') return 'Z（高阻）'
  return bit ?? '未取得'
}

// Registration matches the 1254 px plate. These identifiers are fixed by the Nexys4 DDR Rev. C.
function BoardSilkscreen() {
  return <svg className="alu-board-silk" viewBox="0 0 1254 1254" aria-hidden="true" focusable="false">
    <g fill="#003824">
      <rect x="55" y="210" width="72" height="42" />
      <rect x="225" y="287" width="61" height="45" />
      <rect x="945" y="940" width="156" height="40" />
      <rect x="617" y="716" width="36" height="23" />
      <rect x="607" y="841" width="60" height="21" />
    </g>
    <text x="91" y="237">5V ONLY</text>
    <text x="254" y="309">LD22</text>
    <text x="1024" y="964">J10 · JTAG</text>
    <text x="634" y="733">IC9</text>
    <text x="635" y="857">IC16 · DDR2</text>
    <text x="122" y="731">JD</text><text x="122" y="936">JC</text>
    <text x="1152" y="520">JXADC</text><text x="1152" y="731">JA</text><text x="1152" y="936">JB</text>
    <text x="940" y="712">BTNU (M18)</text>
    <text x="864" y="808">BTNL (P17)</text><text x="941" y="792">BTNC (N17)</text><text x="1027" y="808">BTNR (M17)</text>
    <text x="976" y="875">BTND (P18)</text>
  </svg>
}

export function AluBoard({ values, reading, mapping, disabledReason, canPractice, waiting, predictionHeld = false, onChange }: {
  values: Record<AluControl, number>
  reading: AluReading
  mapping: AluBoardMapping
  disabledReason?: string
  canPractice: boolean
  waiting: boolean
  predictionHeld?: boolean
  onChange: (control: AluControl, update: (word: number) => number) => void
}) {
  const [selection, select] = useState<Selection | null>(null)
  const [guides, setGuides] = useState(true)
  const [powered, setPowered] = useState(true)
  const [unwiredBits, setUnwiredBits] = useState(0)
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const release = () => setPressed(previous => previous.size ? new Set() : previous)
    const onVisibility = () => { if (document.hidden) release() }
    window.addEventListener('blur', release)
    document.addEventListener('visibilitychange', onVisibility)
    if (!canPractice || !powered) release()
    return () => {
      window.removeEventListener('blur', release)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [canPractice, powered])

  const binary = reading.state === 'binary'
  const known = binary || reading.state === 'unknown'
  const f = known ? reading.f ?? '' : ''
  const cout = known ? reading.cout ?? '' : ''
  const show = powered && known && !waiting && !predictionHeld
  const hex = binary && show && /^[01]{4}$/.test(f) ? Number.parseInt(f, 2) : null
  const status = !powered ? '板面电源已关闭' : predictionHeld ? '待比较' : waiting || reading.state === 'waiting' ? '等待观察…'
    : reading.state === 'unknown' ? '输出含 X/Z，不能当作零。' : reading.state === 'incomplete' ? '观察不完整，未显示为成功。'
    : reading.state === 'none' ? '尚未取得当前输入的观察。' : '已取得当前输入的读数'
  const switches = new Map<number, { control: AluControl; bit: number; label: string }>()
  for (const control of ALU_CONTROLS) {
    const pins = mapping.inputs[control]
    pins.forEach((pin, index) => {
      const bit = pins.length - 1 - index
      switches.set(pin, { control, bit, label: pins.length === 1 ? control : `${control}${bit}` })
    })
  }
  const lights = new Map<number, { label: string; value?: string }>()
  mapping.outputs.F.forEach((pin, index) => lights.set(pin, { label: `F${3 - index}`, value: show ? f[index] : undefined }))
  lights.set(mapping.outputs.Cout[0]!, { label: 'Cout', value: show ? cout[0] : undefined })

  function switchBit(pin: number) {
    const wire = switches.get(pin)
    return wire ? (values[wire.control] >> wire.bit) & 1 : (unwiredBits >> pin) & 1
  }
  function operate(pin: number, gesture: SwitchGesture) {
    const wire = switches.get(pin)
    if (!canPractice || (wire && disabledReason)) return
    select({ kind: 'switch', pin })
    const mask = 1 << (wire?.bit ?? pin)
    const moveBit = (word: number) => {
      if (gesture === 'toggle') return word ^ mask
      return gesture ? word | mask : word & ~mask
    }
    if (wire) onChange(wire.control, moveBit)
    else setUnwiredBits(moveBit)
  }
  function press(part: BoardPart, down: boolean) {
    if (down) {
      if (!canPractice || !powered) return
      select({ kind: 'part', part })
    }
    setPressed(previous => {
      if (previous.has(part.id) === down) return previous
      const next = new Set(previous)
      if (down) next.add(part.id)
      else next.delete(part.id)
      return next
    })
  }
  function inspect(): Inspection {
    if (disabledReason && (!selection || (selection.kind === 'switch' && switches.has(selection.pin)))) {
      return { title: '实验输入已锁定', detail: disabledReason }
    }
    if (selection?.kind === 'switch') {
      const { pin } = selection, wire = switches.get(pin)
      if (!wire) return { title: `SW${pin} · 未接线`, value: `开关位 ${switchBit(pin)}`, detail: '这个拨码可单独试拨，本课程未给它分配 ALU 输入。' }
      const word = values[wire.control].toString(2).padStart(mapping.inputs[wire.control].length, '0')
      return { title: `SW${pin} → ${wire.label}`, value: `开关位 ${switchBit(pin)}`, detail: `当前 ${wire.control} = ${word}（二进制），十进制值为 ${values[wire.control]}。` }
    }
    if (selection?.kind === 'lamp') {
      const { pin } = selection, led = lights.get(pin)
      if (!led) return { title: `LD${pin} · 未接线`, detail: '当前课程没有为这盏灯分配输出信号。' }
      return { title: `LD${pin} ← ${led.label}`, value: show ? bitLabel(led.value) : status,
        detail: led.label === 'Cout' ? '这盏灯对应进位输出 Cout，实测为 1 时点亮。' : `这盏灯对应结果 F 的第 ${led.label.slice(1)} 位，实测为 1 时点亮。` }
    }
    if (selection?.kind === 'display') return { title: '七段数码管 · F', value: !show ? status : hex === null ? `F = ${f.toUpperCase()}` : `${f} → 0x${hex.toString(16).toUpperCase()}`,
      detail: '最右一位显示四位结果 F 的十六进制值。F 含未知位时保持熄灭。' }
    if (selection?.kind === 'power') return { title: '板面电源', value: powered ? '已开启' : '已关闭', detail: '断电时仍可预置拨码。上电后，指示灯和数码管显示当前读数。' }
    if (selection?.kind === 'part') {
      const { part } = selection
      if (part.pressedLevel !== undefined) {
        const down = pressed.has(part.id)
        return { title: part.title, value: powered ? `${down ? '按下' : '松开'} · 引脚 ${down ? part.pressedLevel : 1 - part.pressedLevel}` : status, detail: part.description }
      }
      if (part.id === 'fpga') return { title: part.title, value: show ? `F=${f}  Cout=${cout}` : status,
        detail: `当前组合逻辑输入 A=${values.A}  B=${values.B}  M=${values.M}  S=${values.S}  Cin=${values.Cin}。` }
      return { title: part.title, detail: part.description }
    }
    return { title: '板上操作', detail: '点击或拖动拨码，按住按键。点选灯、数码管或芯片可查看信号。' }
  }
  const info = inspect()
  return <section className="alu-board-wrap" aria-label="ALU 虚拟板">
    <div className="alu-board-tools">
      <div className="alu-part-info" role="status" aria-label="器件信息" aria-atomic="true">
        <div><strong>{info.title}</strong>{info.value && <span>{info.value}</span>}</div>
        <p>{info.detail}</p>
      </div>
      <Button type="button" variant="outline" className="alu-board-guides" aria-pressed={guides} onClick={() => setGuides(previous => !previous)}>标出器件</Button>
    </div>
    <div className="alu-board" role="group" aria-label="Nexys4 DDR 开发板" data-guides={guides} data-powered={powered}>
      <img className="alu-board-plate" src={boardPlate} alt="" width="1254" height="1254" draggable={false} />
      <BoardSilkscreen />
      <button type="button" className="alu-seg" aria-label={hex === null ? '七段数码管，F 暂无数值显示' : `七段数码管，F 十六进制 ${hex.toString(16).toUpperCase()}`}
        data-selected={selection?.kind === 'display' || undefined} onClick={() => select({ kind: 'display' })}>
        {[0, 1].map(bank => <span className="alu-seg-bank" key={bank} aria-hidden="true">
          {[0, 1, 2, 3].map(digit => <span className="alu-seg-digit" key={digit}>
            <Seg7 n={bank === 1 && digit === 3 ? hex ?? -1 : -1} />
          </span>)}
        </span>)}
      </button>
      <div className="alu-pin-bank" role="group" aria-label="板上开关与指示灯，左侧编号 15，右侧编号 0">
        {boardPins.map(pin => {
          const led = lights.get(pin), wire = switches.get(pin)
          const bit = switchBit(pin)
          const locked = !canPractice || (!!wire && !!disabledReason)
          const ledLabel = led ? `${led.label} · LED${pin}: ${bitLabel(led.value)}` : `LED${pin} 未绑定`
          const switchLabel = wire ? `${wire.control} 位 ${wire.bit}，SW${pin}，当前 ${bit}` : `SW${pin} 未绑定，当前 ${bit}`
          return <div className="alu-pin" key={pin} data-pin={pin}>
            <button type="button" className="alu-lamp-target" data-signal={led ? led.value ?? 'unavailable' : 'unbound'} aria-label={ledLabel}
              title={ledLabel} data-selected={selection?.kind === 'lamp' && selection.pin === pin || undefined}
              onClick={() => select({ kind: 'lamp', pin })}>
              <span className="alu-pin-led" aria-hidden="true">{led?.value === 'x' || led?.value === 'z' ? led.value.toUpperCase() : ''}</span>
              <span className="alu-pin-ld" aria-hidden="true">LD{pin}</span>
            </button>
            <BoardSwitch className="alu-pin-switch" aria-label={switchLabel} title={locked ? disabledReason : switchLabel} pressed={bit === 1} disabled={locked}
              data-selected={selection?.kind === 'switch' && selection.pin === pin || undefined} operate={gesture => operate(pin, gesture)}>
              <span className="alu-pin-number" aria-hidden="true">SW{pin}</span>
              <span className="alu-pin-rocker" aria-hidden="true"><span /></span>
              <span className="alu-pin-input" aria-hidden="true">{wire?.label}</span>
            </BoardSwitch>
          </div>
        })}
      </div>
      <BoardSwitch className="alu-part-target alu-board-power" style={boardPosition([238, 126, 56, 123])}
        aria-label="板面电源" title="板面电源" pressed={powered} data-selected={selection?.kind === 'power' || undefined}
        operate={gesture => { setPowered(previous => gesture === 'toggle' ? !previous : gesture === 1); select({ kind: 'power' }) }}>
        <span aria-hidden="true" />
      </BoardSwitch>
      {boardParts.map(part => <HardwareTarget key={part.id} part={part} pressed={pressed.has(part.id)}
        disabled={!canPractice || !powered} selected={selection?.kind === 'part' && selection.part.id === part.id}
        inspect={() => select({ kind: 'part', part })} press={down => press(part, down)} />)}
    </div>
    <div className="alu-board-caption">
      <div className="alu-output-copy">
        <span>F <b>{show ? f : '—'}</b>{hex !== null && <small> (0x{hex.toString(16).toUpperCase()} · {hex})</small>}</span>
        <span>Cout <b>{show ? cout : '—'}</b></span>
      </div>
      <p className="alu-board-status" role="status">{status}</p>
    </div>
  </section>
}
