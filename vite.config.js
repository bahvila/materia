import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import process from 'node:process'

function computeLegacyVersion() {
  const dir = join(process.cwd(), 'public', 'legacy')
  const hash = createHash('sha256')
  for (const name of readdirSync(dir).sort()) {
    hash.update(name)
    hash.update(readFileSync(join(dir, name)))
  }
  return hash.digest('hex').slice(0, 10)
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  define: {
    'import.meta.env.VITE_LEGACY_VERSION': JSON.stringify(computeLegacyVersion()),
  },
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/pdf-origin': {
        target: 'https://bahvila.userguilhermeavila05.workers.dev',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/pdf-origin/, ''),
      },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom'],
        },
      },
    },
  },
})
