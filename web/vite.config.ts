import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  // The 3D scene is one lazily loaded chunk of about 1 MB (three.js); that is expected.
  build: { chunkSizeWarningLimit: 1200 },
  // The tests cover logic only (no browser), so they run in plain Node.
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8000' },
  },
})
