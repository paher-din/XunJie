// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AluBoard } from './AluBoard'
import { parseAluBoardMapping } from './mapping'

const mapping = { version: 1 as const,
  inputs: { A: [3, 2, 1, 0], B: [7, 6, 5, 4], M: [8], S: [10, 9], Cin: [11] },
  outputs: { F: [3, 2, 1, 0], Cout: [4] } }
const values = { A: 8, B: 0, M: 0, S: 0, Cin: 0 }
const render = (patch: Partial<Parameters<typeof AluBoard>[0]> = {}) => renderToStaticMarkup(
  <AluBoard values={values} reading={{ state: 'binary', f: '1000', cout: '1' }}
    canPractice waiting={false} onChange={vi.fn()} {...{ mapping }} {...patch} />)

describe('the ALU board displays the selected observation and published wiring', () => {
  it('keeps MSB-first output strings aligned with the actual F bit numbers', () => {
    const html = render()
    expect(html).toMatch(/data-signal="1"[^>]*aria-label="F3[^\"]*: 1"/)
    expect(html).toMatch(/data-signal="0"[^>]*aria-label="F0[^\"]*: 0"/)
    const mixed = render({ reading: { state: 'unknown', f: 'x01z', cout: 'z' } })
    expect(mixed).toMatch(/data-signal="x"[^>]*aria-label="F3[^\"]*: X（未知）"/)
    expect(mixed).toMatch(/data-signal="z"[^>]*aria-label="F0[^\"]*: Z（高阻）"/)
  })

  it('hides the old seven-segment digit, hexadecimal value and lights while waiting', () => {
    const html = render({ waiting: true })
    expect(html).toContain('等待观察')
    expect(html).toContain('F 暂无数值显示')
    expect(html).not.toContain('data-lit="true"')
    expect(html).not.toContain('0x8')
    expect(html).not.toContain('data-signal="1"')
  })

  it('lights the middle segment for hexadecimal eight so it cannot be mistaken for zero', () => {
    expect(render().match(/data-lit="true"/g)).toHaveLength(7)
    expect(render({ reading: { state: 'binary', f: '0000', cout: '0' } }).match(/data-lit="true"/g)).toHaveLength(6)
  })

  it('uses the course mapping for every input and output label', () => {
    const custom = { version: 1 as const,
      inputs: { A: [15, 14, 13, 12], B: [11, 10, 9, 8], M: [7], S: [6, 5], Cin: [4] },
      outputs: { F: [12, 9, 7, 2], Cout: [15] } }
    const html = render({ ...{ mapping: custom } })
    expect(html).toContain('A 位 3，SW15，当前 1')
    expect(html).toContain('Cin 位 0，SW4，当前 0')
    expect(html).toContain('F3 · LED12: 1')
    expect(html).toContain('F2 · LED9: 0')
    expect(html).toContain('Cout · LED15: 1')
    expect(Array.from(html.matchAll(/data-pin="(\d+)"/g), match => Number(match[1])))
      .toEqual([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0])
    expect(html).toContain('SW0 未绑定')
    expect(html).not.toContain('SW15 未绑定')
    expect(html).not.toContain('SW15…SW12、按钮')
  })

  it('rejects missing, duplicated, out-of-range and incompatible published wiring', () => {
    expect(parseAluBoardMapping(mapping)).toEqual(mapping)
    expect(parseAluBoardMapping(undefined)).toBeNull()
    expect(parseAluBoardMapping({ ...mapping, version: 2 })).toBeNull()
    expect(parseAluBoardMapping({ ...mapping, inputs: { ...mapping.inputs, A: [3, 2, 1] } })).toBeNull()
    expect(parseAluBoardMapping({ ...mapping, inputs: { ...mapping.inputs, Cin: [8] } })).toBeNull()
    expect(parseAluBoardMapping({ ...mapping, outputs: { ...mapping.outputs, Cout: [3] } })).toBeNull()
    expect(parseAluBoardMapping({ ...mapping, outputs: { ...mapping.outputs, Cout: [16] } })).toBeNull()
  })

  it('keeps practice controls local and updates an open probe when observation visibility changes', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div'), root = createRoot(host), onChange = vi.fn()
    document.body.append(host)
    const draw = (patch: Partial<Parameters<typeof AluBoard>[0]> = {}) => act(() => root.render(
      <AluBoard values={values} mapping={mapping} reading={{ state: 'binary', f: '1000', cout: '1' }}
        canPractice waiting={false} onChange={onChange} {...patch} />))
    const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!
    const click = (selector: string) => act(() => button(selector).click())
    const info = () => host.querySelector('[aria-label="器件信息"]')!.textContent
    try {
      await draw()
      const spare = '[data-pin="15"] .alu-pin-switch'
      await click(spare)
      expect(button(spare).getAttribute('aria-pressed')).toBe('true')
      await click('[aria-label="VGA 接口"]')
      await click('.alu-board-power')
      expect(button('[data-pin="0"] .alu-pin-switch').disabled).toBe(false)
      await click(spare)
      expect(button(spare).getAttribute('aria-pressed')).toBe('false')
      expect(host.querySelectorAll('[data-lit="true"]')).toHaveLength(0)
      await click('.alu-board-power')
      expect(button(spare).getAttribute('aria-pressed')).toBe('false')
      expect(onChange).not.toHaveBeenCalled()

      await click('[data-pin="3"] .alu-lamp-target')
      expect(info()).toContain('LD3 ← F3')
      expect(host.querySelector('.alu-part-info span')?.textContent).toBe('1')
      await draw({ predictionHeld: true })
      expect(info()).toContain('待比较')
      await draw({ waiting: true })
      expect(info()).toContain('等待观察')
      await draw({ reading: { state: 'unknown', f: 'z001', cout: 'x' } })
      expect(info()).toContain('Z（高阻）')
      await draw({ disabledReason: '作品存在分歧' })
      expect(button('[data-pin="3"] .alu-pin-switch').disabled).toBe(true)
      await click(spare)
      expect(button(spare).getAttribute('aria-pressed')).toBe('true')
      expect(info()).toContain('SW15 · 未接线')
      await draw({ disabledReason: '当前环境只读', canPractice: false })
      expect(button(spare).disabled).toBe(true)
      expect(button('[data-pin="3"] .alu-pin-switch').title).toBe('当前环境只读')
      await click('[data-pin="3"] .alu-pin-switch')
      expect(onChange).not.toHaveBeenCalled()
      await draw()
      await click('[data-pin="3"] .alu-pin-switch')
      expect(onChange).toHaveBeenCalledExactlyOnceWith('A', expect.any(Function))
      expect(onChange.mock.calls[0]![1](values.A)).toBe(0)
    } finally {
      await act(() => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })
})
