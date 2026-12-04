import { describe, expect, it } from 'vitest'
import { highlightCode } from './code-highlight'

describe('源码预览高亮', () => {
  it('SystemVerilog 的模块、端口、注释、位宽都有 token', async () => {
    const lines = await highlightCode(
      'module alu (\n  input logic [3:0] A, B,\n  // TODO: behaviour\n);\nendmodule',
      'alu.sv',
      'text/plain',
    )
    expect(lines[0]?.parts).toContainEqual({ type: 'keyword', start: 0, end: 6 })
    expect(lines[1]?.parts.filter(part => part.type === 'keyword').map(part => part.start)).toEqual([2, 8])
    expect(lines[1]?.parts.some(part => part.type === 'number')).toBe(true)
    expect(lines[2]?.parts).toEqual([{ type: 'comment', start: 2, end: 20 }])
    expect(lines[4]?.parts).toContainEqual({ type: 'keyword', start: 0, end: 9 })
  })

  it('Astryx 只以模块形式提供的语言也能高亮', async () => {
    const lines = await highlightCode('class Main {}', 'Main.java', 'text/plain')
    expect(lines[0]?.parts.some(part => part.type === 'keyword')).toBe(true)
  })

  it('未登记的语言仍有注释、字符串和数字的基础 token', async () => {
    const lines = await highlightCode('// 说明\nconst answer = 42', 'notes.zzz', 'text/plain')
    expect(lines[0]?.parts).toEqual([{ type: 'comment', start: 0, end: 5 }])
    expect(lines[1]?.parts).toContainEqual({ type: 'number', start: 15, end: 17 })
  })

  it('纯文本保持素文', async () => {
    const lines = await highlightCode('# 标题\n42', 'notes.txt', 'text/plain')
    expect(lines.every(line => line.parts.length === 0)).toBe(true)
  })
})
