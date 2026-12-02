// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { buildPreviewHtml } from './html-document'

it('inlines same-group resources and blocks external network requests in the sandbox document', async () => {
  const png = new Uint8Array([137, 80, 78, 71])
  const blob = (value: string | Uint8Array) => ({
    arrayBuffer: async () => value instanceof Uint8Array ? value.slice().buffer : new TextEncoder().encode(value).buffer,
    text: async () => typeof value === 'string' ? value : new TextDecoder().decode(value),
  }) as unknown as Blob
  const assets = new Map([
    ['styles.css', { name: 'styles.css', mediaType: 'text/css', blob: blob('body{background:url(icon.png)}') }],
    ['app.js', { name: 'app.js', mediaType: 'text/javascript', blob: blob('window.previewRan = true') }],
    ['icon.png', { name: 'icon.png', mediaType: 'image/png', blob: blob(png) }],
  ])
  const html = await buildPreviewHtml(`<!doctype html><html><head>
    <link rel="stylesheet" href="styles.css">
  </head><body>
    <img id="local" src="icon.png">
    <img id="remote" src="https://example.com/private.png">
    <script src="app.js"></script>
  </body></html>`, assets)
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  expect(parsed.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'))
    .toContain("default-src 'none'")
  expect(parsed.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'))
    .toContain("connect-src 'none'")
  expect(parsed.querySelector('#local')?.getAttribute('src')).toMatch(/^data:image\/png;base64,/)
  expect(parsed.querySelector('#remote')).toBeNull()
  expect(parsed.querySelector('style')?.textContent).toContain('data:image/png;base64')
  expect(parsed.querySelector('script[src]')).toBeNull()
  expect(parsed.body.textContent).toContain('window.previewRan = true')
  expect(html).toContain('Resource unavailable in this preview')
  expect(html).toContain('new Response(bytes')
})
