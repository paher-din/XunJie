import { useRef, type ComponentPropsWithoutRef } from 'react'

type Bounds = readonly [left: number, top: number, width: number, height: number]

export interface BoardPart {
  id: string
  title: string
  description: string
  bounds: Bounds
  pressedLevel?: 0 | 1
}

// Coordinates are on the same 1254 × 1254 plate as the instrument artwork.
export const boardParts: BoardPart[] = [
  { id: 'fpga', title: 'Artix-7 FPGA', bounds: [550, 553, 163, 162], description: '已启用作品的组合逻辑在这里接收 A、B、M、S 和 Cin，产生 F 和 Cout。' },
  { id: 'ddr', title: 'DDR2 存储器', bounds: [569, 758, 144, 82], description: '这是板上的外部内存。本次 ALU 由当前输入直接计算结果，无需读写 DDR2。' },
  ...([
    ['up', 'BTNU 上键', [901, 641, 77, 62]], ['left', 'BTNL 左键', [838, 707, 57, 87]],
    ['center', 'BTNC 中键', [902, 720, 79, 63]], ['right', 'BTNR 右键', [997, 707, 56, 87]],
    ['down', 'BTND 下键', [908, 801, 81, 62]],
  ] as const).map(([id, title, bounds]) => ({ id, title, bounds, pressedLevel: 1 as const,
    description: '按住时按钮引脚为 1，松开回到 0。此键未接入本次 ALU。' })),
  { id: 'reset', title: 'CPU RESET 复位键', bounds: [833, 471, 78, 57], pressedLevel: 0, description: '板上的复位引脚低电平有效。本次组合 ALU 没有复位输入。' },
  { id: 'prog', title: 'PROG 配置键', bounds: [993, 471, 77, 57], pressedLevel: 0, description: '实板用此键重新配置 FPGA。实验中的作品通过页头的运行按钮启用。' },
  { id: 'supply', title: '外接电源插座', bounds: [127, 94, 92, 164], description: '这是开发板的外部供电入口。旁边的电源开关可以开关虚拟板面。' },
  { id: 'usb-host', title: 'USB HOST 接口', bounds: [350, 95, 147, 179], description: '实板通过这里接入 USB 外设。本实验从底部的拨码开关读取输入。' },
  { id: 'ethernet', title: '以太网接口', bounds: [551, 92, 163, 228], description: 'RJ45 插座用于以太网通信。本实验的输入和输出均在板上。' },
  { id: 'vga', title: 'VGA 接口', bounds: [730, 38, 321, 234], description: 'VGA 用于向外接显示器输出图像。本实验的结果显示在数码管和指示灯上。' },
  { id: 'audio', title: '单声道音频输出', bounds: [1065, 92, 82, 161], description: '这是板上的音频输出插座，本实验的 ALU 输出为 F 和 Cout。' },
  { id: 'usb-prog', title: 'USB 编程与串口', bounds: [32, 354, 72, 89], description: '实板通过这里连接电脑，提供 JTAG 编程与串口通信。' },
  { id: 'jtag', title: 'J10 JTAG 接口', bounds: [947, 911, 155, 32], description: '这是外接 JTAG 下载器的接口，用于配置和调试 FPGA。' },
  { id: 'xadc', title: 'JXADC 模拟扩展口', bounds: [1107, 347, 136, 152], description: '外部模拟信号可从这里接入 FPGA 的模数转换器。' },
  ...([
    ['JD', [17, 556, 126, 153]], ['JC', [17, 763, 126, 155]],
    ['JA', [1120, 556, 122, 153]], ['JB', [1120, 763, 122, 155]],
  ] as const).map(([id, bounds]) => ({ id, bounds, title: `${id} Pmod 扩展口`, description: 'Pmod 用来连接数字外设。本次 ALU 的信号映射到板上开关和指示灯。' })),
  { id: 'mode', title: '启动模式跳线', bounds: [891, 380, 77, 43], description: '实板用跳线选择配置来源。本实验使用已启用的学生作品。' },
  { id: 'power-source', title: '供电选择跳线', bounds: [94, 273, 79, 62], description: '实板用这组跳线选择 USB 或外接供电。虚拟板的电源开关位于上沿。' },
  { id: 'media', title: 'SD / USB 选择跳线', bounds: [228, 489, 40, 90], description: '实板可从存储介质装载配置，跳线用于选择 microSD 卡或 USB 存储器。' },
  { id: 'temperature', title: '温度传感器', bounds: [1145, 951, 52, 49], description: '它用于测量板上温度。本次组合逻辑实验未采集温度。' },
]

export function boardPosition([x, y, width, height]: Bounds) {
  const percent = (value: number) => `${value / 1254 * 100}%`
  return { left: percent(x), top: percent(y), width: percent(width), height: percent(height) }
}

export function HardwareTarget({ part, selected, pressed, disabled, inspect, press }: {
  part: BoardPart; selected: boolean; pressed: boolean; disabled: boolean
  inspect: () => void; press: (down: boolean) => void
}) {
  const isKey = part.pressedLevel !== undefined
  const heldPointer = useRef<number | null>(null)
  function releasePointer(id: number) {
    if (heldPointer.current !== id) return
    heldPointer.current = null
    press(false)
  }
  return <button type="button" className="alu-part-target" data-key={isKey || undefined}
    data-selected={selected || undefined} style={boardPosition(part.bounds)}
    aria-label={part.title} title={part.title} aria-pressed={isKey ? pressed : undefined}
    disabled={isKey && disabled} onClick={inspect}
    onPointerDown={isKey ? event => {
      if (event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      heldPointer.current = event.pointerId
      press(true)
    } : undefined}
    onPointerUp={isKey ? event => releasePointer(event.pointerId) : undefined}
    onPointerCancel={isKey ? event => releasePointer(event.pointerId) : undefined}
    onLostPointerCapture={isKey ? event => releasePointer(event.pointerId) : undefined}
    onKeyDown={isKey ? event => {
      if (event.key !== ' ' && event.key !== 'Enter') return
      event.preventDefault()
      if (!event.repeat) press(true)
    } : undefined}
    onKeyUp={isKey ? event => {
      if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); press(false) }
    } : undefined}
    onBlur={isKey ? event => {
      if (heldPointer.current === null || !event.currentTarget.hasPointerCapture(heldPointer.current)) press(false)
    } : undefined} />
}

export type SwitchGesture = 'toggle' | 0 | 1

export function BoardSwitch({ pressed, operate, ...button }: ComponentPropsWithoutRef<'button'> & {
  pressed: boolean; operate: (gesture: SwitchGesture) => void
}) {
  const start = useRef<{ x: number; y: number; pointer: number } | null>(null)
  const gesture = useRef<SwitchGesture>('toggle')
  return <button {...button} type="button" aria-pressed={pressed}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return
      gesture.current = 'toggle'
      start.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY }
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerUp={event => {
      if (start.current?.pointer !== event.pointerId) return
      const dx = event.clientX - start.current.x, dy = event.clientY - start.current.y
      start.current = null
      const travel = Math.max(8, Math.min(16, event.currentTarget.clientHeight * .2))
      if (Math.abs(dy) >= travel && Math.abs(dy) > Math.abs(dx)) gesture.current = dy < 0 ? 1 : 0
    }}
    onLostPointerCapture={() => { start.current = null }}
    onPointerCancel={() => { start.current = null }}
    onClick={event => {
      // Native activation commits once, including keyboard and assistive clicks.
      operate(event.detail === 0 ? 'toggle' : gesture.current)
      gesture.current = 'toggle'
    }} />
}
