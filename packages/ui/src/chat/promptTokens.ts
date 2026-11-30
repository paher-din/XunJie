// 输入框内联 token 的文本协议。
//
// textarea 只能显示纯文本，所以 token 在值里是一段不可见的「原子标记」：16 个零宽位记录
// 本地序号，后接 N 个不换行空格占出标签宽度，再用零宽边界包住。可见文字照常围绕它排版，
// 换行后的下一行从容器左缘开始；真正带图标和名称的标签由 PromptInput 叠在这段标记上。
// 宿主拿到的 value 永远是剥掉标记的纯文本，标记只在组件内部存在。
const START = '\u2063' // INVISIBLE SEPARATOR
const END = '\u2064' // INVISIBLE PLUS
const BIT_ZERO = '\u2060' // WORD JOINER
const BIT_ONE = '\u200C' // ZERO WIDTH NON-JOINER
const PAD = '\u00A0' // NBSP：占宽且不允许在 token 内换行
const BITS = 16

export interface PromptTokenMark {
  /** 标记在可见文本中的起止下标（end 不含）。 */
  start: number
  end: number
  /** 组件内部分配的稳定序号，用来把标记和 contextItems 对上。 */
  serial: number
  /** 占位用的 NBSP 数，等于标签的像素宽。 */
  n: number
  /** 标记之前累计的纯文本长度。 */
  plainStart: number
}

const bitsOf = (serial: number) => serial.toString(2).padStart(BITS, '0')

export function promptTokenText(serial: number, n: number) {
  const bits = bitsOf(serial).replace(/0/g, BIT_ZERO).replace(/1/g, BIT_ONE)
  return START + bits + PAD.repeat(Math.max(0, n)) + END
}

export function parsePromptTokens(text: string): { plain: string; tokens: PromptTokenMark[] } {
  let plain = ''
  const tokens: PromptTokenMark[] = []
  let i = 0
  while (i < text.length) {
    if (text[i] === START) {
      let j = i + 1
      let bits = ''
      while (bits.length < BITS && j < text.length && (text[j] === BIT_ZERO || text[j] === BIT_ONE)) {
        bits += text[j] === BIT_ONE ? '1' : '0'
        j += 1
      }
      let k = j
      while (k < text.length && text[k] === PAD) k += 1
      if (bits.length === BITS && text[k] === END) {
        tokens.push({ start: i, end: k + 1, serial: Number.parseInt(bits, 2), n: k - j, plainStart: plain.length })
        i = k + 1
        continue
      }
    }
    plain += text[i]
    i += 1
  }
  return { plain, tokens }
}

export function stripPromptTokens(text: string) {
  return parsePromptTokens(text).plain
}

export function promptTokenSerialAt(text: string, index: number) {
  const token = parsePromptTokens(text).tokens.find(item => index >= item.start && index < item.end)
  return token?.serial
}

/** 可见文本里的光标位置换成宿主纯文本里的位置；落在 token 内时吸附到 token 左缘。 */
export function plainCaretFromVisible(text: string, caret: number) {
  const { tokens } = parsePromptTokens(text)
  let removed = 0
  for (const token of tokens) {
    if (caret <= token.start) break
    if (caret < token.end) return token.plainStart
    removed += token.end - token.start
  }
  return Math.max(0, caret - removed)
}

/** 纯文本偏移换成可见文本偏移，供插入 token 时使用。 */
export function visibleCaretFromPlain(text: string, caret: number) {
  const { tokens } = parsePromptTokens(text)
  let plain = 0
  let i = 0
  for (const token of tokens) {
    while (i < token.start) {
      if (plain >= caret) return i
      plain += 1
      i += 1
    }
    if (plain >= caret) return token.start
    i = token.end
  }
  while (i < text.length) {
    if (plain >= caret) return i
    plain += 1
    i += 1
  }
  return text.length
}

export function insertPromptToken(text: string, plainOffset: number, serial: number, n: number) {
  const at = visibleCaretFromPlain(text, plainOffset)
  return text.slice(0, at) + promptTokenText(serial, n) + text.slice(at)
}

export function removePromptToken(text: string, serial: number) {
  const token = parsePromptTokens(text).tokens.find(item => item.serial === serial)
  return token ? text.slice(0, token.start) + text.slice(token.end) : text
}

export function resizePromptToken(text: string, serial: number, n: number) {
  const token = parsePromptTokens(text).tokens.find(item => item.serial === serial)
  return token ? text.slice(0, token.start) + promptTokenText(serial, n) + text.slice(token.end) : text
}

export function buildPromptTokens(plain: string, tokens: readonly { serial: number; n: number; offset: number }[]) {
  let text = plain
  const ordered = [...tokens].sort((a, b) => a.offset - b.offset || a.serial - b.serial)
  for (const token of ordered) text = insertPromptToken(text, Math.max(0, Math.min(token.offset, plain.length)), token.serial, token.n)
  return text
}
