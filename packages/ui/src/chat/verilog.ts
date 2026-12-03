/**
 * Verilog / SystemVerilog 迷你词法：聊天代码块与资料库源码预览共用一套判词。
 * 输出绝对偏移；跨行的块注释按行拆开，按行切片的调用方不会拿到越界的 token。
 */
export const VERILOG_LANGS = new Set(['verilog', 'systemverilog', 'sv', 'v'])

export type VerilogTokenType = 'comment' | 'string' | 'number' | 'function' | 'keyword'

export type VerilogToken = { type: VerilogTokenType; start: number; end: number }

const SV_KEYWORDS = (
  'module endmodule macromodule interface endinterface program endprogram package endpackage class endclass'
  + ' function endfunction task endtask input output inout ref'
  + ' wire reg logic bit byte shortint int longint integer real realtime shortreal time string chandle event'
  + ' struct union enum typedef packed parameter localparam specparam defparam'
  + ' assign always always_ff always_comb always_latch initial final generate endgenerate genvar'
  + ' if else begin end case casez casex endcase default for while repeat forever do'
  + ' return break continue fork join join_any join_none wait disable'
  + ' posedge negedge edge unique unique0 priority wildcard signed unsigned automatic static const var'
  + ' import export extern virtual pure extends implements super this new null local protected rand randc constraint'
  + ' assert assume cover property endproperty sequence endsequence covergroup endgroup coverpoint cross bins'
  + ' and or not xor nand nor xnor buf bufif0 bufif1 notif0 notif1 supply0 supply1 tri tri0 tri1 triand trior trireg wand wor uwire'
).trim().split(/\s+/).join('|')

const SV_TOKEN = new RegExp(
  String.raw`(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))` // 注释
  + String.raw`|("(?:[^"\\\n]|\\.)*"?)` // 字符串
  + String.raw`|(\d*'[sS]?[bdhoBDHO][0-9a-fA-F_xXzZ?]+|'[01xXzZ?]\b|\b\d+(?:\.\d+)?\b)` // 数字与位宽字面量
  + String.raw`|(\$[a-zA-Z_]\w*)` // 系统任务
  + '|(`[a-zA-Z_]\\w*)' // 编译指令
  + String.raw`|\b(${SV_KEYWORDS})\b`,
  'g',
)

export function scanVerilog(code: string): VerilogToken[] {
  const tokens: VerilogToken[] = []
  for (const match of code.matchAll(SV_TOKEN)) {
    const type: VerilogTokenType = match[1] ? 'comment' : match[2] ? 'string' : match[3] ? 'number'
      : match[4] ? 'function' : 'keyword'
    pushLineTokens(tokens, type, match.index ?? 0, match[0])
  }
  return tokens
}

function pushLineTokens(tokens: VerilogToken[], type: VerilogTokenType, start: number, text: string) {
  let offset = 0
  for (;;) {
    const newline = text.indexOf('\n', offset)
    const end = newline < 0 ? text.length : newline
    if (end > offset) tokens.push({ type, start: start + offset, end: start + end })
    if (newline < 0) return
    offset = newline + 1
  }
}
