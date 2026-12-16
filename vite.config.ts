import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Electron loads the production page from file://, so its build uses `--base=./`.
// The web build (served by backend/smartcheck_server.py) uses the root base.
// In `npm run web:dev`, API calls are proxied to the Smart Check server on 8787.
export default defineConfig({
  base: '/',
  plugins: [react()],
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
})
