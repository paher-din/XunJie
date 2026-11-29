import { describe, expect, it } from 'vitest'
import {
  buildPromptTokens, insertPromptToken, parsePromptTokens, plainCaretFromVisible,
  removePromptToken, resizePromptToken, stripPromptTokens, visibleCaretFromPlain,
} from './promptTokens'

describe('prompt inline tokens', () => {
  it('keeps the host text plain while markers stay invisible in the visible value', () => {
    const visible = buildPromptTokens('前面中间后面', [
      { serial: 1, n: 8, offset: 2 },
      { serial: 2, n: 5, offset: 4 },
    ])
    const parsed = parsePromptTokens(visible)
    expect(parsed.plain).toBe('前面中间后面')
    expect(parsed.tokens.map(token => token.serial)).toEqual([1, 2])
    expect(parsed.tokens.map(token => token.plainStart)).toEqual([2, 4])
    expect(stripPromptTokens(visible)).toBe('前面中间后面')
  })

  it('maps caret offsets across a marker and inserts/removes tokens at plain positions', () => {
    const visible = buildPromptTokens('abcd', [{ serial: 7, n: 4, offset: 2 }])
    expect(visibleCaretFromPlain(visible, 2)).toBe(2)
    expect(plainCaretFromVisible(visible, 2)).toBe(2)
    expect(plainCaretFromVisible(visible, 3)).toBe(2)
    expect(plainCaretFromVisible(visible, parsePromptTokens(visible).tokens[0].end)).toBe(2)
    expect(plainCaretFromVisible(visible, parsePromptTokens(visible).tokens[0].end + 1)).toBe(3)

    const inserted = insertPromptToken(visible, 0, 9, 3)
    expect(parsePromptTokens(inserted).plain).toBe('abcd')
    expect(parsePromptTokens(inserted).tokens.map(token => token.serial)).toEqual([9, 7])
    expect(removePromptToken(visible, 7)).toBe('abcd')
    expect(parsePromptTokens(resizePromptToken(visible, 7, 10)).tokens[0].n).toBe(10)
    expect(stripPromptTokens(visible)).toBe('abcd')
  })
})
