// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// `npm run dev` proxies to the pilot server an `eitri run` or `eitri pilot` started.
const target = process.env.EITRI_PILOT ?? 'http://127.0.0.1:7420'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    fs: { allow: ['..'] },
    proxy: { '/api': target, '/ws': { target: target.replace(/^http/, 'ws'), ws: true } },
  },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
})
