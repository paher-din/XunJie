// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AluWaveform, type AluWaveformProps } from './AluWaveform'
import type { AluBoardMapping } from './mapping'

const vcd = `$timescale 10 ps $end
$scope module tb $end
$var wire 4 ! F [3:0] $end
$var reg 1 # late $end
$upscope $end
$enddefinitions $end
#9007199254740993
bx01 !
#9007199254740994
bz10 !
1#
#9007199254740995
b1 !
#9007199254740996
`
const range = { signalIds: ['tb.F[3:0]', 'tb.late'], fromTick: '9007199254740992', toTick: '9007199254740996' }
const defaults: AluWaveformProps = { vcdText: vcd, selection: range, sourceLabel: '作品 42 · 输入 A=3', onChange: () => {} }
const mapping: AluBoardMapping = { version: 1, inputs: { A: [3, 2, 1, 0], B: [7, 6, 5, 4], M: [8], S: [10, 9], Cin: [11] },
  outputs: { F: [11, 7, 3, 12], Cout: [0] } }
const boardVcd = [
  '$scope module experiment $end', '$var wire 4 ! F [3:0] $end', '$var reg 1 # Cout $end', '$var reg 4 % A [3:0] $end',
  '$upscope $end', '$enddefinitions $end', '#0', 'b0111 !', '0#', 'b0001 %', '#10', 'b1000 !', '#20',
].join('\n')
let root: Root | null = null
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
const mount = async (patch: Partial<AluWaveformProps> = {}) => {
  await act(async () => root!.render(<AluWaveform {...defaults} {...patch} />))
}
const input = async (label: string, value: string) => {
  const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function openTool(label: '选择波形信号' | '波形视图设置') {
  const trigger = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  if (trigger.getAttribute('aria-expanded') === 'false')
    await act(async () => { trigger.focus(); trigger.click() })
  return document.getElementById(trigger.getAttribute('aria-controls')!)!
}
const openEvents = () => act(async () => container.querySelector<HTMLButtonElement>('.alu-waveform__raw-toggle')!.click())

describe('a waveform only presents retained VCD facts', () => {
  it('reveals no source, waveform or output while suppressed, including errors and loading', () => {
    const html = renderToStaticMarkup(<AluWaveform {...defaults} suppressed incomplete loading error="secret output XX01" />)
    expect(html).toContain('运行后查看波形')
    for (const hidden of ['XX01', '作品 42', 'tb.F', 'secret', '<svg', '<input', '<button']) expect(html).not.toContain(hidden)
  })

  it('shows exact large ticks, four-state values, unacquired starts and known incomplete output', async () => {
    const onChange = vi.fn()
    await mount({ incomplete: true, onChange })
    await openEvents()
    expect(container.textContent).toContain('作品 42 · 输入 A=3')
    expect(container.textContent).toContain('10 ps / tick')
    expect(container.textContent).toContain('输出不完整')
    expect(container.textContent).toContain('9007199254740992')
    expect(container.textContent).toContain('9007199254740996')
    expect(container.textContent).toContain('未取得')
    expect(container.textContent).toContain('XX01')
    expect(container.textContent).toContain('ZZ10')
    expect(container.textContent).toContain('0001')
    expect(container.querySelectorAll('svg[role="img"]')).toHaveLength(2)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('changes original tick/signal selection only through callbacks and keeps display zoom local', async () => {
    const onChange = vi.fn(), onReference = vi.fn()
    await mount({ onChange, onReference })
    const settings = await openTool('波形视图设置')
    const zoom = settings.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="显示缩放"]')!
    await act(async () => zoom.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    const list = document.getElementById(zoom.getAttribute('aria-controls')!)
    expect(list).not.toBeNull()
    const option = Array.from(list!.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent === '2×')!
    await act(async () => { option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); option.click() })
    expect(container.querySelector<HTMLElement>('.alu-waveform__timeline')?.style.width).toBe('200%')
    expect(onChange).not.toHaveBeenCalled()
    await input('起始 tick', '9007199254740993')
    await input('结束 tick', '9007199254740994')
    await act(async () => settings.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(settings.isConnected).toBe(false)
    const updated = { ...range, fromTick: '9007199254740993', toTick: '9007199254740994' }
    expect(onChange).toHaveBeenLastCalledWith(updated)
    expect(container.querySelector('svg[role="img"]')?.getAttribute('aria-label')).toContain('9007199254740992 至 9007199254740996')
    await mount({ selection: updated, onChange, onReference })
    const reference = Array.from(container.querySelectorAll('button')).find(button => button.textContent === '引用波形')!
    await act(async () => reference.click())
    expect(onReference).toHaveBeenLastCalledWith(updated, reference)
    const signals = await openTool('选择波形信号')
    const late = signals.querySelector<HTMLInputElement>('input[aria-label="选择 tb.late"]')!
    await act(async () => late.click())
    expect(onChange).toHaveBeenLastCalledWith({ ...updated, signalIds: ['tb.F[3:0]'] })
    expect(container.querySelectorAll('svg[role="img"]')).toHaveLength(2)
  })

  it('groups public ports and keeps scoped duplicates available under other signals', async () => {
    const vcdText = vcd.replace('$scope module tb $end', '$scope module experiment $end\n$var reg 4 & A [3:0] $end\n$var reg 1 % M $end')
      .replace('$upscope $end\n$enddefinitions',
      '$scope module dut $end\n$var wire 4 ! F [3:0] $end\n$var reg 1 # tap.value $end\n$upscope $end\n$upscope $end\n$enddefinitions')
    const selection = { ...range, signalIds: ['experiment.F[3:0]', 'experiment.M', 'experiment.dut.F[3:0]', 'experiment.dut.tap\\.value'] }
    const onChange = vi.fn()
    await mount({ vcdText, selection, onChange })
    const picker = await openTool('选择波形信号')
    const groups = Array.from(picker.querySelectorAll('fieldset'), fieldset =>
      Array.from(fieldset.querySelectorAll('label'), label => label.textContent))
    expect(groups).toEqual([['F[3:0]'], ['A[3:0]', 'M'], ['late', 'F[3:0]', 'tap.value']])
    const other = picker.querySelector<HTMLDetailsElement>('.alu-waveform__other-signals')!
    expect(other.open).toBe(false)
    expect(other.querySelector('summary')?.textContent).toContain('已选 2')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(container.querySelectorAll('.alu-waveform__plot')).toHaveLength(4)
    for (const name of ['输入信号（1）', '其他信号（2）']) {
      const toggle = Array.from(container.querySelectorAll('button')).find(button => button.textContent === name)!
      await act(async () => toggle.click())
    }
    expect(onChange).not.toHaveBeenCalled()
    expect(Array.from(container.querySelectorAll('.alu-waveform__row .alu-waveform__name > :first-child'), label => label.textContent))
      .toEqual(['F[3]', 'F[2]', 'F[1]', 'F[0]', 'M', 'F[3:0]', 'tap.value'])
    await openEvents()
    expect(Array.from(container.querySelectorAll('.alu-waveform__events table'), table => table.getAttribute('aria-label')))
      .toEqual(['experiment.F[3:0] 原始变化', 'experiment.M 原始变化', 'experiment.dut.F[3:0] 原始变化', 'experiment.dut.tap\\.value 原始变化'])
    const reopened = await openTool('选择波形信号')
    await act(async () => reopened.querySelector('summary')!.click())
    const duplicate = reopened.querySelector<HTMLInputElement>('label[title="experiment.dut.F[3:0]"] input')!
    await act(async () => duplicate.click())
    expect(onChange).toHaveBeenLastCalledWith({ ...selection, signalIds: ['experiment.F[3:0]', 'experiment.M', 'experiment.dut.tap\\.value'] })
  })

  it('draws level transitions without turning initial or repeated values into edges', async () => {
    const vcdText = [
      '$scope module experiment $end',
      '$var reg 1 ! M $end',
      '$var reg 1 # Cin $end',
      '$upscope $end',
      '$enddefinitions $end',
      '#0', '0!', '0#',
      '#2', '0!', '1#',
      '#4', '0#',
      '#8',
    ].join('\n')
    await mount({ vcdText, selection: { signalIds: ['experiment.Cin', 'experiment.M'], fromTick: '0', toTick: '8' } })
    const rows = container.querySelectorAll('.alu-waveform__row')
    const paths = (row: Element) => Array.from(row.querySelectorAll('.alu-waveform__trace'), path => path.getAttribute('d'))
    expect(paths(rows[0]!)).toEqual(['M0,32H1000'])
    expect(paths(rows[1]!)).toEqual(['M0,32H250', 'M250,32V8H500', 'M500,8V32H1000'])
    expect(container.querySelector('.alu-waveform__plot text, .alu-waveform__plot rect')).toBeNull()
    await openEvents()
    const original = container.querySelector('table[aria-label="experiment.M 原始变化"]')!
    expect(Array.from(original.querySelectorAll('tbody tr'), row => row.textContent)).toEqual(['0（起点保持，记录于 0）0', '00', '20'])
  })

  it('tracks each bit independently through X, Z and missing intervals and retains mixed whole-bus events', async () => {
    const vcdText = [
      '$scope module experiment $end', '$var wire 4 ! F [3:0] $end', '$upscope $end', '$enddefinitions $end',
      '#1', 'b0 !', '#2', 'b101 !', '#3', 'b1111 !', '#4', 'bx01 !', '#5', 'bz01 !', '#6', 'bxz01 !',
      '#7', 'b0 !', '#8', 'b1010 !',
    ].join('\n')
    await mount({ vcdText, selection: { signalIds: ['experiment.F[3:0]'], fromTick: '0', toTick: '8' } })
    const plots = container.querySelectorAll('.alu-waveform__plot')
    expect(plots).toHaveLength(4)
    expect(Array.from(plots[0]!.querySelectorAll('.alu-waveform__trace'), path => path.getAttribute('d'))).toEqual([
      'M0,20H125', 'M125,32H375', 'M375,32V8H500', 'M500,20H625', 'M625,20H750',
      'M750,20H875', 'M875,32H1000', 'M1000,32V8H1000',
    ])
    expect(plots[3]!.querySelector('[d="M250,32V8H875"]')).not.toBeNull()
    expect(plots[3]!.querySelector('.alu-waveform__trace--unknown,.alu-waveform__trace--highz')).toBeNull()
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="折叠 experiment.F[3:0]"]')!.click())
    expect(container.querySelectorAll('.alu-waveform__plot')).toHaveLength(1)
    expect(container.querySelector('.alu-waveform__plot rect, .alu-waveform__plot text')).toBeNull()
    const keys = container.querySelectorAll('.alu-waveform__key')
    expect(Array.from(keys, key => key.textContent)).toEqual(['未取得', 'X 未知', 'Z 高阻', '含 X 和 Z'])
    expect(container.querySelector<HTMLElement>('.alu-waveform__events')?.hidden).toBe(true)
    await openEvents()
    expect(container.querySelector('table')?.textContent).toContain('1010')
  })

  it('draws a compact digital bus for very wide signals and marks the real transition time', async () => {
    const vcdText = [
      '$scope module tb $end', '$var wire 2048 ! wide $end', '$upscope $end', '$enddefinitions $end',
      '#0', 'b0 !', '#1', 'b' + '1'.repeat(2048) + ' !', '#2',
    ].join('\n')
    await mount({ vcdText, selection: { signalIds: ['tb.wide'], fromTick: '0', toTick: '2' } })
    expect(Array.from(container.querySelectorAll('.alu-waveform__trace'), path => path.getAttribute('d')))
      .toEqual(['M0,12H494L500,20M0,28H494L500,20', 'M500,20L506,12H1000M500,20L506,28H1000'])
  })

  it('opens the five board outputs without writing a selection and reads the published pins at the shared cursor', async () => {
    const onChange = vi.fn(), onReference = vi.fn()
    await mount({ vcdText: boardVcd, selection: null, mapping, onChange, onReference })
    const pinLevels = () => Array.from(container.querySelectorAll('.alu-waveform__pin'), pin => pin.textContent)
    expect(pinLevels()).toEqual(['LED11 亮', 'LED7 灭', 'LED3 灭', 'LED12 灭', 'LED0 灭'])
    expect(container.querySelector('[aria-label="选择波形信号"]')!.getAttribute('aria-expanded')).toBe('false')
    const axis = container.querySelector<HTMLElement>('[role="slider"]')!
    await act(async () => axis.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
    expect(axis.getAttribute('aria-valuetext')).toBe('0 tick')
    expect(pinLevels()).toEqual(['LED11 灭', 'LED7 亮', 'LED3 亮', 'LED12 亮', 'LED0 灭'])
    expect(onChange).not.toHaveBeenCalled()
    const button = (text: string) => Array.from(document.querySelectorAll('button')).find(item => item.textContent === text)!
    await act(async () => button('引用波形').click())
    expect(onReference).toHaveBeenCalledWith({ signalIds: ['experiment.Cout', 'experiment.F[3:0]'], fromTick: '0', toTick: '20' }, button('引用波形'))
    const picker = await openTool('选择波形信号')
    await act(async () => button('清除选择').click())
    expect(container.querySelector('.alu-waveform__plot')).toBeNull()
    await act(async () => button('默认输出').click())
    expect(pinLevels()).toHaveLength(5)
    await act(async () => picker.querySelector<HTMLInputElement>('[aria-label="选择 experiment.A[3:0]"]')!.click())
    expect(onChange).toHaveBeenLastCalledWith({ signalIds: ['experiment.A[3:0]', 'experiment.Cout', 'experiment.F[3:0]'], fromTick: '0', toTick: '20' })
    await mount({ vcdText: boardVcd, mapping, selection: { signalIds: ['experiment.A[3:0]'], fromTick: '0', toTick: '10' } })
    expect(pinLevels()).toEqual(['SW3 低', 'SW2 低', 'SW1 低', 'SW0 高'])
    await openEvents()
    expect(container.querySelector('table[aria-label="experiment.A[3:0] 原始变化"]')).not.toBeNull()
    expect(container.querySelector('table[aria-label="experiment.F[3:0] 原始变化"]')).toBeNull()
  })

  it('keeps every edge of dense per-bit recordings without creating a DOM node for every transition', async () => {
    const header = boardVcd.slice(0, boardVcd.indexOf('#0'))
    const changes = Array.from({ length: 256 }, (_, index) => '#' + index + '\nb' + (index % 2 ? '1111' : '0000') + ' !')
    await mount({ vcdText: header + changes.join('\n'), selection: null })
    const lanes = container.querySelectorAll('.alu-waveform__plot')
    expect(lanes).toHaveLength(5)
    for (const lane of Array.from(lanes).slice(0, 4)) {
      const paths = lane.querySelectorAll('.alu-waveform__trace')
      expect(paths).toHaveLength(1)
      expect(paths[0]!.getAttribute('d')!.match(/V/g)).toHaveLength(255)
    }
    expect(container.querySelector('.alu-waveform__events table')).toBeNull()
    await openEvents()
    expect(container.querySelectorAll('table[aria-label="experiment.F[3:0] 原始变化"] tbody tr')).toHaveLength(257)
  })

  it('reads a folded bus at the cursor and lists the actual pins when the wiring is nonconsecutive', async () => {
    const onChange = vi.fn()
    await mount({ vcdText: boardVcd.replace('b1000 !', 'b1xz0 !'), selection: null, mapping, onChange })
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="折叠 experiment.F[3:0]"]')!.click())
    const row = container.querySelector('.alu-waveform__row')!
    expect(row.querySelector('.alu-waveform__pin-name')?.textContent).toBe('LED11,7,3,12')
    expect(row.querySelector('.alu-waveform__bus-value')?.textContent).toBe('1XZ0')
    const axis = container.querySelector<HTMLElement>('[role="slider"]')!
    await act(async () => axis.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
    expect(row.querySelector('.alu-waveform__bus-value')?.textContent).toBe('0111')
    expect(row.querySelector('svg text')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('uses declared bit order, real endpoint values and exact large ticks when inspecting older ranges', async () => {
    const vcdText = boardVcd.replace('F [3:0]', 'F [0:3]').replace('b1000 !', 'b1xz0 !')
      .replace('#0', '#9007199254740992').replace('#10', '#9007199254740993').replace('#20', '#9007199254740994')
    await mount({ vcdText, mapping, selection: { signalIds: ['experiment.F[0:3]'], fromTick: '9007199254740992', toTick: '9007199254740994' } })
    const axis = container.querySelector<HTMLElement>('[role="slider"]')!
    await act(async () => axis.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    expect(axis.getAttribute('aria-valuetext')).toBe('9007199254740993 tick')
    expect(Array.from(container.querySelectorAll('.alu-waveform__row .alu-waveform__name'), name => name.textContent))
      .toEqual(['F[0]LED11 亮', 'F[1]LED7 未知', 'F[2]LED3 高阻', 'F[3]LED12 灭'])
    await mount({ vcdText: boardVcd, mapping: null, selection: null })
    expect(container.querySelectorAll('.alu-waveform__plot')).toHaveLength(5)
    expect(container.querySelector('.alu-waveform__pin')).toBeNull()
  })

  it('separates missing data, undeclared units, malformed VCD and incomplete retained output', async () => {
    await mount({ vcdText: null, incomplete: true })
    expect(container.textContent).toContain('输出不完整')
    expect(container.textContent).toContain('暂无波形')
    await mount({ vcdText: vcd.replace('$timescale 10 ps $end\n', '') })
    expect(container.textContent).toContain('时间单位未声明')
    expect(container.textContent).not.toContain('10 ps')
    await mount({ vcdText: vcd + 'damaged' })
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('VCD 无法解析')
    expect(container.querySelector('svg[role="img"]')).toBeNull()
    expect(container.textContent).not.toContain('XX01')
    await mount({ loading: true })
    expect(container.textContent).toBe('正在读取波形…')
    await mount({ error: '读取失败' })
    expect(container.textContent).toBe('读取失败')
  })

  it('rejects invalid tick edits and replaces transient edits when the source changes', async () => {
    const onChange = vi.fn()
    await mount({ onChange })
    const settings = await openTool('波形视图设置')
    await input('起始 tick', '-1')
    await act(async () => settings.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(settings.querySelector('[role="alert"]')?.textContent).toContain('非负十进制整数')
    expect(onChange).not.toHaveBeenCalled()
    expect(container.querySelectorAll('svg[role="img"]')).toHaveLength(2)
    const nextRange = { signalIds: ['tb.G[3:0]'], fromTick: '9007199254740993', toTick: '9007199254740994' }
    await mount({ onChange, selection: nextRange, vcdText: vcd.replace(' F ', ' G ').replace('bx01 !', 'b10 !') })
    expect(settings.querySelector<HTMLInputElement>('input[aria-label="起始 tick"]')?.value).toBe('9007199254740993')
    expect(settings.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('.alu-waveform__bus-toggle')?.textContent).toBe('G[3:0]')
    expect(container.textContent).not.toContain('XX01')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps a point selection exact and exposes a known Icarus recording limit', async () => {
    const selection = { ...range, fromTick: '9007199254740994', toTick: '9007199254740994' }
    await mount({ selection, vcdText: vcd + '$comment Dump file limit (1024 bytes) exceeded. $end\n' })
    const points = container.querySelectorAll('.alu-waveform__sample')
    expect(Array.from(points, point => point.getAttribute('d'))).toEqual(['M500,20h0', 'M500,8h0'])
    expect(container.querySelectorAll('.alu-waveform__bounds span')).toHaveLength(1)
    expect(container.textContent).toContain('9007199254740994 tick：ZZ10')
    expect(container.textContent).toContain('9007199254740994 tick：1')
    expect(container.textContent).toContain('波形记录不完整')
  })

  it('refuses excessive display data explicitly instead of silently drawing a sampled waveform', async () => {
    const text = `$scope module tb $end\n$var wire 1 ! clock $end\n$upscope $end\n$enddefinitions $end\n`
      + Array.from({ length: 5000 }, (_, index) => `#${index}\n${index % 2}!\n`).join('')
    const onReference = vi.fn()
    await mount({ vcdText: text, selection: { signalIds: ['tb.clock'], fromTick: '0', toTick: '4999' }, onReference })
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/变化过多.*缩小/)
    expect(container.querySelector('svg[role="img"]')).toBeNull()
    const reference = Array.from(container.querySelectorAll('button')).find(button => button.textContent === '引用波形')!
    expect(reference.disabled).toBe(true)
    await act(async () => reference.click())
    expect(onReference).not.toHaveBeenCalled()
  })
})
