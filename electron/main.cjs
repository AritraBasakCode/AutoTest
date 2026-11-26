const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

let backendProcess
let viteProcess
let localApiToken

function appPaths() {
  const appRoot = app.getAppPath()
  const userData = app.getPath('userData')
  return {
    appRoot,
    userData,
    configFile: path.join(userData, '.env'),
    dataDir: path.join(userData, 'data'),
  }
}

function ensureUserConfig(paths) {
  fs.mkdirSync(paths.userData, { recursive: true })
  if (fs.existsSync(paths.configFile)) return
  const legacyConfig = path.join(paths.appRoot, '.env')
  if (!app.isPackaged && fs.existsSync(legacyConfig)) {
    fs.copyFileSync(legacyConfig, paths.configFile)
    return
  }
  const template = app.isPackaged
    ? path.join(process.resourcesPath, '.env.example')
    : path.join(paths.appRoot, '.env.example')
  if (fs.existsSync(template)) fs.copyFileSync(template, paths.configFile)
  else fs.writeFileSync(paths.configFile, 'OPENROUTER_API_KEY=\nGEMINI_API_KEY=\n')
}

function migrateDevelopmentDatabase(paths) {
  const currentDb = path.join(paths.dataDir, 'autotest.sqlite3')
  const oldDb = path.join(paths.appRoot, 'backend', '.data', 'autotest.sqlite3')
  if (!app.isPackaged && !fs.existsSync(currentDb) && fs.existsSync(oldDb)) {
    fs.mkdirSync(paths.dataDir, { recursive: true })
    fs.copyFileSync(oldDb, currentDb)
  }
}

function runtimeEnvironment(paths) {
  return {
    ...process.env,
    AUTOTEST_DATA_DIR: paths.dataDir,
    AUTOTEST_DB_PATH: path.join(paths.dataDir, 'autotest.sqlite3'),
    AUTOTEST_ENV_FILE: paths.configFile,
    AUTOTEST_HOST: '127.0.0.1',
    AUTOTEST_PORT: '8765',
    AUTOTEST_LOCAL_API_TOKEN: localApiToken,
  }
}

function startBackend(paths) {
  const env = runtimeEnvironment(paths)
  if (app.isPackaged) {
    const executable = path.join(process.resourcesPath, 'backend', 'AutoTestBackend.exe')
    backendProcess = spawn(executable, [], { cwd: paths.userData, env, windowsHide: true, stdio: 'ignore' })
    return
  }

  const pythonCandidates = [
    process.env.AUTOTEST_PYTHON,
    path.join(paths.appRoot, '.venv314', 'Scripts', 'python.exe'),
    path.join(paths.appRoot, '.venv', 'Scripts', 'python.exe'),
  ].filter(Boolean)
  const python = pythonCandidates.find((candidate) => fs.existsSync(candidate)) || 'python'
  backendProcess = spawn(python, ['-m', 'backend.desktop_entry'], {
    cwd: paths.appRoot,
    env,
    windowsHide: true,
    stdio: 'ignore',
  })
  backendProcess.on('error', (error) => dialog.showErrorBox('AutoTest runner failed to start', error.message))
}

function startVite(paths) {
  if (app.isPackaged) return
  const viteCli = path.join(paths.appRoot, 'node_modules', 'vite', 'bin', 'vite.js')
  const node = process.execPath
  viteProcess = spawn(node, [viteCli, '--host', '127.0.0.1', '--port', '5173', '--strictPort'], {
    cwd: paths.appRoot,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
    stdio: 'ignore',
  })
}

async function waitForService(url, headers = {}) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(url, { headers })
      if (response.ok) return true
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return false
}

function createWindow(paths) {
  const window = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1080,
    minHeight: 720,
    title: 'AutoTest AI',
    backgroundColor: '#f5f5f7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  if (app.isPackaged) window.loadFile(path.join(paths.appRoot, 'dist', 'index.html'))
  else window.loadURL('http://127.0.0.1:5173')
}

app.whenReady().then(async () => {
  const paths = appPaths()
  localApiToken = randomBytes(32).toString('hex')
  ensureUserConfig(paths)
  migrateDevelopmentDatabase(paths)
  ipcMain.handle('autotest:select-folder', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('autotest:open-config-folder', () => shell.openPath(paths.userData))
  ipcMain.handle('autotest:api-token', () => localApiToken)
  ipcMain.handle('autotest:save-run-report', async (_event, { html, filename }) => {
    if (typeof html !== 'string' || html.length > 8_000_000) throw new Error('The report content is invalid or too large.')
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: filename || 'AutoTest-run-report.pdf',
      filters: [{ name: 'PDF report', extensions: ['pdf'] }],
    })
    if (canceled || !filePath) return null
    const reportWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
    try {
      await reportWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      const pdf = await reportWindow.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 } })
      fs.writeFileSync(filePath, pdf)
      return filePath
    } finally {
      reportWindow.destroy()
    }
  })
  startBackend(paths)
  startVite(paths)
  await waitForService('http://127.0.0.1:8765/api/health', { Authorization: `Bearer ${localApiToken}` })
  if (!app.isPackaged) await waitForService('http://127.0.0.1:5173')
  createWindow(paths)
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow(appPaths())
})

app.on('before-quit', () => {
  backendProcess?.kill()
  viteProcess?.kill()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
