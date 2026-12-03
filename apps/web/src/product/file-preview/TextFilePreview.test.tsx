// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Markdown } from '@xunjie/ui/chat'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { TextFilePreview } from './TextFilePreview'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let mounted: Array<{ host: HTMLDivElement; root: Root }> = []

beforeEach(() => {
  mounted = []
})

afterEach(async () => {
  for (const { root, host } of mounted) {
    await act(async () => { root.unmount() })
    host.remove()
  }
})

async function mount(node: ReactNode) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ host, root })
  await act(async () => { root.render(node) })
  return { host, root }
}

async function waitFor(check: () => void) {
  for (let attempt = 0; attempt < 200; attempt++) {
    try { check(); return } catch (error) {
      if (attempt === 199) throw error
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
    }
  }
}

function sourceBlob(source: string) {
  return { arrayBuffer: async () => new TextEncoder().encode(source).buffer } as unknown as Blob
}

it('打开 .sv 文件时画出关键字与注释，而不是整篇素文', async () => {
  const source = 'module alu;\n// TODO\ninput logic A;\nendmodule'
  const view = await mount(<TextFilePreview file={{ blob: sourceBlob(source), name: 'alu.sv', mediaType: 'text/plain' }} />)
  await waitFor(() => expect(view.host.querySelector('.ast-token-keyword')).not.toBeNull())
  expect(view.host.querySelector('.ast-token-keyword')?.textContent).toBe('module')
  expect(view.host.querySelector('.ast-token-comment')?.textContent).toBe('// TODO')
  expect(view.host.querySelectorAll('.file-code-line')).toHaveLength(4)
})

it('同一段 Java 在聊天代码块与文件预览里都拿到非空 token', async () => {
  const source = 'public class Main {\n  public static void main(String[] args) {\n    System.out.println(42);\n  }\n}'
  const chat = await mount(<Markdown variant="astryx" text={'```java\n' + source + '\n```'} />)
  await waitFor(() => expect(chat.host.querySelectorAll('.ast-token-keyword').length).toBeGreaterThan(1))

  const preview = await mount(<TextFilePreview file={{ blob: sourceBlob(source), name: 'Main.java', mediaType: 'text/plain' }} />)
  await waitFor(() => expect(preview.host.querySelectorAll('.ast-token-keyword').length).toBeGreaterThan(1))

  expect(chat.host.querySelector('pre code')?.textContent).toBe(source)
  expect(preview.host.querySelector('.file-code-line')?.textContent).toContain('public class Main {')
})
