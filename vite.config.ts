import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Electron loads the production page from file://, so built asset paths must be
// relative to dist/index.html instead of rooted at the filesystem.
// A root-relative base is correct for a hosted web app. The Electron build
// overrides this with `--base=./` so packaged file:// assets still resolve.
export default defineConfig({ base: '/', plugins: [react()] })
