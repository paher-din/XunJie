import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createServer, defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { studentEntryPreload } from './student-entry-plugin'

const targetPlatform = process.env.XUNJIE_PRODUCT_PLATFORM ?? `${process.platform}-${process.arch}`
const includeOcr = targetPlatform === 'win32-x64'

export default defineConfig({
  base: '/',
  define: { 'import.meta.env.XUNJIE_BUNDLED_OCR': JSON.stringify(includeOcr) },
  publicDir: 'public',
  plugins: [react(), studentEntryPreload(), {
    name: 'runtime-root-entry',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      async handler(_, bundle) {
        const entry = bundle['runtime.html']
        if (!entry || entry.type !== 'asset') this.error('Runtime HTML entry is missing')
        delete bundle['runtime.html']
        entry.fileName = 'index.html'
        bundle['index.html'] = entry
        // Render the same React route at build time. Custom web roots supply HTML only and are never executed by the host.
        const renderer = await createServer({ root: fileURLToPath(new URL('.', import.meta.url)), configFile: false,
          appType: 'custom', plugins: [react()], ssr: { noExternal: ['@xunjie/ui'] },
          server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } })
        try {
          const { renderLocalAccountDocument, renderLocalHomeFrame } = await renderer.ssrLoadModule('/src/runtime/local-account-document.tsx')
          const markup = renderLocalAccountDocument()
          const source = await readFile(new URL('./index.html', import.meta.url), 'utf8')
          const theme = /<script id="initial-theme">([\s\S]*?)<\/script>/.exec(source)?.[1]
          if (!theme) this.error('Missing initial theme script')
          const themeFile = this.getFileName(this.emitFile({ type: 'asset', name: 'initial-theme.js', source: theme }))
          const html = String(entry.source).replace('<head>', '<head><script async fetchpriority="high" src="/' + themeFile + '"></script>')
          const root = '<div id="root"></div>'
          if (!html.includes(root)) this.error('Missing student document root')
          // Account layout and typography need to paint with the first response. All other routes keep their shared stylesheet.
          const styled = html.replace(/<link\b[^>]*rel="stylesheet"[^>]*>/g, tag => {
            const href = /href="\/([^"]+)"/.exec(tag)?.[1]
            const asset = href && bundle[href]
            return asset && asset.type === 'asset' ? '<style>' + asset.source + '</style>' : tag
          })
          this.emitFile({ type: 'asset', fileName: 'index-local-account.html',
            source: styled.replace(root, () => '<div id="root" data-local-account-preview>' + markup + '</div>') })
          const builtAssets = new Map<string, string>()
          for (const asset of Object.values(bundle)) {
            if (asset.type !== 'asset') continue
            for (const original of asset.originalFileNames) {
              builtAssets.set(resolve(fileURLToPath(new URL('.', import.meta.url)), original).replaceAll('\\', '/'), asset.fileName)
            }
          }
          // Vite's build-time SSR dev server returns filesystem URLs for the mascot textures.
          const frame = (renderLocalHomeFrame() as string).replace(/\/@fs\/[^"'\s)<>]+/g, url => {
            const path = resolve('/', decodeURI(url.slice('/@fs/'.length))).replaceAll('\\', '/')
            const file = builtAssets.get(path)
            if (!file) this.error('Missing built personal home asset: ' + path)
            return '/' + file
          })
          if (!frame.includes('<template id="personal-home-body"></template>')) this.error('Missing personal home slot')
          const layoutFile = this.getFileName(this.emitFile({ type: 'asset', name: 'local-home-layout.js',
            source: await readFile(new URL('./src/runtime/local-home-layout.js', import.meta.url)) }))
          this.emitFile({ type: 'asset', fileName: 'index-local-home.html', source: styled
            .replace('<head>', '<head><link rel="preload" as="script" href="/' + layoutFile + '">')
            .replace(root, () => '<div id="root" hidden></div><div id="local-home-preview" data-subject="__XJ_HOME_SUBJECT__">'
              + frame + '</div><script src="/' + layoutFile + '"></script>') })
        } finally { await renderer.close() }
        // Deep links can fetch their route in parallel with the shell, before React reads the URL.
        const pages = { agent: ['ProductAgent'], session: ['ProductAgent', 'SessionConversation'], activity: ['ActivityRoute'],
          course: ['SchoolCourseTasks'], models: ['PersonalModelSettings'] }
        const chunks = Object.values(bundle).filter(chunk => chunk.type === 'chunk')
        if (!includeOcr && chunks.some(chunk => chunk.moduleIds.some(id => id.endsWith('/src/product/OcrSettings.tsx'))))
          this.error(`Windows OCR settings in ${targetPlatform} web bundle`)
        for (const [page, modules] of Object.entries(pages)) {
          const links = new Set<string>()
          const visited = new Set<string>()
          function preload(file: string) {
            const chunk = bundle[file]
            if (chunk?.type !== 'chunk' || chunk.isEntry || visited.has(file)) return
            visited.add(file)
            // Let the shell and identity check run while the history renderer is downloading.
            const priority = page === 'session' ? ' fetchpriority="low"' : ''
            links.add(`<link rel="modulepreload"${priority} crossorigin href="/${file}">`)
            for (const style of chunk.viteMetadata?.importedCss ?? [])
              links.add(`<link rel="preload" as="style" crossorigin href="/${style}">`)
            chunk.imports.forEach(preload)
          }
          for (const name of modules) {
            const chunk = chunks.find(item => item.moduleIds.some(id => id.endsWith('/src/product/' + name + '.tsx')))
            if (!chunk) this.error('Missing student route module: ' + name)
            preload(chunk.fileName)
          }
          this.emitFile({ type: 'asset', fileName: 'index-' + page + '.html',
            source: String(entry.source).replace('</head>', [...links].join('\n    ') + '\n  </head>') })
        }
      },
    },
  }],
  build: {
    outDir: 'dist-runtime',
    emptyOutDir: true,
    rollupOptions: { input: { runtime: fileURLToPath(new URL('./runtime.html', import.meta.url)), reader: fileURLToPath(new URL('./reader.html', import.meta.url)) } },
  },
})
