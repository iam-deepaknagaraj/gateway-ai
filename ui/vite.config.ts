import react from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import pkg from './package.json' with { type: 'json' }
import { defineConfig } from 'vite'

export default defineConfig({
  // marks the interface text for translation (see src/i18n)
  plugins: [babel({ plugins: [path.resolve(import.meta.dirname, 'i18n-plugin.cjs')] }), react(), tailwindcss()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
})
