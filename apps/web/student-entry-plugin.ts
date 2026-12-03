import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

/** Issue verified first-page data reads while the browser is still downloading React. */
export function studentEntryPreload(): Plugin {
  let building = false
  return {
    name: 'student-entry-preload',
    configResolved(config) { building = config.command === 'build' && config.mode !== 'prep' },
    buildStart() {
      if (building) this.emitFile({ type: 'chunk', id: fileURLToPath(new URL('./src/runtime/student-preload.ts', import.meta.url)), name: 'student-preload' })
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, context) {
        if (!/\/(?:runtime|index)\.html$/.test(context.filename.replaceAll('\\', '/'))) return
        if (!building && (!context.server || context.server.config.mode === 'prep')) return
        const chunk = building && context.bundle ? Object.values(context.bundle).find(item => item.type === 'chunk' && item.name === 'student-preload') : undefined
        if (building && !chunk) throw new Error('Student preload entry missing')
        return [{ tag: 'script', attrs: { type: 'module', async: true, src: chunk ? '/' + chunk.fileName : '/src/runtime/student-preload.ts' }, injectTo: 'head-prepend' }]
      },
    },
  }
}
