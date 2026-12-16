const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const windows = process.platform === 'win32'
const activeEnvironmentPython = process.env.VIRTUAL_ENV
  ? path.join(process.env.VIRTUAL_ENV, windows ? 'Scripts/python.exe' : 'bin/python')
  : null
const candidates = [
  process.env.PYTHON,
  activeEnvironmentPython,
  ...(windows
    ? [path.join(root, '.venv314', 'Scripts', 'python.exe'), path.join(root, '.venv', 'Scripts', 'python.exe'), 'python']
    : [path.join(root, '.venv', 'bin', 'python'), path.join(root, '.venv312', 'bin', 'python'), 'python3', 'python']),
].filter(Boolean)
const args = [
  '-m', 'PyInstaller', '--noconfirm', '--clean', '--onefile', '--name', 'AutoTestBackend',
  '--distpath', 'build/backend', '--workpath', 'build/pyinstaller', '--specpath', 'build/pyinstaller-spec',
  '--paths', '.', '--collect-all', 'dotenv', '--add-data',
  `${path.join(root, 'backend', 'app', 'autonomous_ui_agent.cjs')}${path.delimiter}backend/app`,
  'backend/desktop_entry.py',
]

for (const candidate of candidates) {
  if (candidate.includes(path.sep) && !fs.existsSync(candidate)) continue
  const result = spawnSync(candidate, args, { cwd: root, stdio: 'inherit', shell: false })
  if (result.error?.code === 'ENOENT') continue
  if (result.status === 0) process.exit(0)
  if (result.status !== null) process.exit(result.status)
  console.error(result.error?.message || 'PyInstaller could not build the local backend.')
  process.exit(1)
}

console.error('Python with PyInstaller was not found. Activate your project environment and install it with: python -m pip install pyinstaller')
process.exit(1)
