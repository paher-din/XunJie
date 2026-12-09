import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  publicDir: false,
  build: {
    target: 'es2022',
    outDir: '../../packages/learning-space/.cache/publication-preview',
    emptyOutDir: true,
    lib: { entry: 'src/component-preparation/publication.ts', formats: ['es'], fileName: () => 'review.js' },
  },
  worker: { format: 'es' },
})
