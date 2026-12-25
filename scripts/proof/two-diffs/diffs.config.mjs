import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/postcss'

export default defineConfig({
  root: 'web',
  plugins: [react()],
  css: { postcss: { plugins: [tailwindcss()] } },
  build: { outDir: '../dist/diffs', emptyOutDir: true, target: 'esnext', rolldownOptions: { input: fileURLToPath(new URL('web/diffs.html', import.meta.url)) } },
})
