export type CodePart = { start: number; end: number; type: string }
export type CodeLine = { line: string; parts: CodePart[] }

/**
 * 文本预览的高亮入口：语言解析和 Astryx 词法都在首次打开预览时再加载。
 * 任何一步失败都退回无 token 的纯文本，预览本身不因高亮失败而不可用。
 */
export async function highlightCode(text: string, name: string, mediaType: string): Promise<CodeLine[]> {
  const lines = text.split('\n')
  try {
    const [{ tokenize }, { sourceLanguage }] = await Promise.all([
      import('@astryxdesign/core/CodeBlock'),
      import('./code-language'),
    ])
    const highlighted = tokenize(text, sourceLanguage(name, mediaType))
    return lines.map((line, index) => ({ line, parts: highlighted[index] ?? [] }))
  } catch {
    return lines.map(line => ({ line, parts: [] }))
  }
}
