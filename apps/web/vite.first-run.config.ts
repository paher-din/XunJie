import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * 首启轻量入口单独构建：产物是相对路径的单页，直接放进桌面壳的 ASAR，
 * 不依赖本机服务，打开即可填写学校入口。
 */
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist-first-run',
    emptyOutDir: true,
    rollupOptions: {
      input: fileURLToPath(new URL('./first-run.html', import.meta.url)),
    },
  },
})
