// Starts the Smart Check web server with the repo's Python environment.
// Usage: npm run web:server   (then open http://127.0.0.1:8787)
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const candidates = [
  process.env.AUTOTEST_PYTHON,
  path.join(root, '.venv314', 'Scripts', 'python.exe'),
  path.join(root, '.venv', 'Scripts', 'python.exe'),
  path.join(root, '.venv', 'bin', 'python'),
].filter(Boolean)
const python = candidates.find((candidate) => fs.existsSync(candidate)) || (process.platform === 'win32' ? 'python' : 'python3')
const child = spawn(python, ['-m', 'backend.smartcheck_server'], { cwd: root, stdio: 'inherit', env: process.env })
console.log(`AutoTest Smart Check: http://${process.env.AUTOTEST_HOST || '127.0.0.1'}:${process.env.AUTOTEST_PORT || 8787}`)
child.on('exit', (code) => process.exit(code ?? 0))
