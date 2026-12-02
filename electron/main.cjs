const { app, BrowserWindow, dialog, ipcMain, Notification, shell, Tray, Menu } = require('electron')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const PROTOCOL = 'autotest-ai'
const RUNNER_RELEASES = 'https://github.com/AritraBasakCode/AutoTest/releases'
const RUNNER_RELEASE_API = 'https://api.github.com/repos/AritraBasakCode/AutoTest/releases/latest'
let backendProcess
let viteProcess
let runnerProcess
let tray
let localApiToken
let companionMode = false
let pendingDeepLink

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()

function appPaths() {
  const appRoot = app.getAppPath()
  const userData = app.getPath('userData')
  return {
    appRoot,
    userData,
    configFile: path.join(userData, '.env'),
    dataDir: path.join(userData, 'data'),
    companionFile: path.join(userData, 'companion.json'),
    runnerFile: path.join(userData, process.platform === 'win32' ? 'autotest-runner.exe' : 'autotest-runner'),
  }
}

function runnerFileForRelease(paths, releaseTag) {
  const suffix = typeof releaseTag === 'string' ? releaseTag.replace(/[^a-zA-Z0-9._-]/g, '_') : ''
  const filename = `autotest-runner${suffix ? `-${suffix}` : ''}${process.platform === 'win32' ? '.exe' : ''}`
  return path.join(paths.userData, filename)
}

function ensureUserConfig(paths) {
  fs.mkdirSync(paths.userData, { recursive: true })
  if (fs.existsSync(paths.configFile)) return
  const legacyConfig = path.join(paths.appRoot, '.env')
  if (!app.isPackaged && fs.existsSync(legacyConfig)) {
    fs.copyFileSync(legacyConfig, paths.configFile)
    return
  }
  const template = app.isPackaged ? path.join(process.resourcesPath, '.env.example') : path.join(paths.appRoot, '.env.example')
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
  return { ...process.env, AUTOTEST_DATA_DIR: paths.dataDir, AUTOTEST_DB_PATH: path.join(paths.dataDir, 'autotest.sqlite3'), AUTOTEST_ENV_FILE: paths.configFile, AUTOTEST_HOST: '127.0.0.1', AUTOTEST_PORT: '8765', AUTOTEST_LOCAL_API_TOKEN: localApiToken }
}

function stopLocalServices() {
  backendProcess?.kill()
  viteProcess?.kill()
  backendProcess = undefined
  viteProcess = undefined
  for (const window of BrowserWindow.getAllWindows()) window.destroy()
}

function startBackend(paths) {
  const env = runtimeEnvironment(paths)
  if (app.isPackaged) {
    const executable = path.join(process.resourcesPath, 'backend', process.platform === 'win32' ? 'AutoTestBackend.exe' : 'AutoTestBackend')
    backendProcess = spawn(executable, [], { cwd: paths.userData, env, windowsHide: true, stdio: 'ignore' })
    return
  }
  const pythonCandidates = [process.env.AUTOTEST_PYTHON, path.join(paths.appRoot, '.venv314', 'Scripts', 'python.exe'), path.join(paths.appRoot, '.venv', 'Scripts', 'python.exe')].filter(Boolean)
  const python = pythonCandidates.find((candidate) => fs.existsSync(candidate)) || 'python'
  backendProcess = spawn(python, ['-m', 'backend.desktop_entry'], { cwd: paths.appRoot, env, windowsHide: true, stdio: 'ignore' })
  backendProcess.on('error', (error) => dialog.showErrorBox('AutoTest runner failed to start', error.message))
}

function startVite(paths) {
  if (app.isPackaged) return
  const viteCli = path.join(paths.appRoot, 'node_modules', 'vite', 'bin', 'vite.js')
  viteProcess = spawn(process.execPath, [viteCli, '--host', '127.0.0.1', '--port', '5173', '--strictPort'], { cwd: paths.appRoot, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: 'ignore' })
}

async function waitForService(url, headers = {}) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { if ((await fetch(url, { headers })).ok) return true } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return false
}

function createWindow(paths) {
  const window = new BrowserWindow({ width: 1440, height: 940, minWidth: 1080, minHeight: 720, title: 'AutoTest AI', backgroundColor: '#f5f5f7', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } })
  window.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' } })
  if (app.isPackaged) window.loadFile(path.join(paths.appRoot, 'dist', 'index.html'))
  else window.loadURL('http://127.0.0.1:5173')
}

function runnerAssetName() {
  if (process.platform === 'win32') return 'autotest-runner-windows.exe'
  if (process.platform === 'darwin') return 'autotest-runner-macos'
  return 'autotest-runner-linux'
}

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body }).show()
}

function configureAutoStart(enabled) {
  if (process.platform !== 'linux') {
    app.setLoginItemSettings({ openAtLogin: enabled })
    return
  }
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  const startupFolder = path.join(configHome, 'autostart')
  const desktopEntry = path.join(startupFolder, 'autotest-ai-runner.desktop')
  if (!enabled) {
    try { fs.rmSync(desktopEntry, { force: true }) } catch {}
    return
  }
  fs.mkdirSync(startupFolder, { recursive: true })
  const executablePath = process.env.APPIMAGE || process.execPath
  const executable = executablePath.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  fs.writeFileSync(desktopEntry, `[Desktop Entry]\nType=Application\nName=AutoTest AI Runner\nExec="${executable}"\nX-GNOME-Autostart-enabled=true\n`, { mode: 0o600 })
}

async function createTray() {
  if (tray) return
  let icon
  try { icon = await app.getFileIcon(process.execPath, { size: 'small' }) } catch { icon = undefined }
  if (!icon || icon.isEmpty()) throw new Error('Could not load the AutoTest tray icon.')
  tray = new Tray(icon)
  tray.setToolTip('AutoTest AI runner')
  refreshTrayMenu()
}

function refreshTrayMenu() {
  if (!tray) return
  let profile = null
  try { profile = JSON.parse(fs.readFileSync(appPaths().companionFile, 'utf8')) } catch {}
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: runnerProcess ? 'Runner connected' : 'Runner is starting or offline', enabled: false },
    ...(profile?.web ? [{ label: 'Open team workspace', click: () => shell.openExternal(profile.web) }] : []),
    ...(profile?.server ? [{ label: runnerProcess ? 'Pause runner' : 'Resume runner', click: () => { if (runnerProcess) { runnerProcess.kill(); runnerProcess = undefined; refreshTrayMenu() } else runRunner(appPaths(), false) } }] : []),
    { label: 'Quit AutoTest AI', click: () => app.quit() },
  ]))
}

async function latestRunnerRelease() {
  try {
    const response = await fetch(RUNNER_RELEASE_API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AutoTest-AI-Companion' }, signal: AbortSignal.timeout(8000) })
    if (!response.ok) return null
    const release = await response.json()
    if (typeof release.tag_name !== 'string') return null
    const assetUrls = Object.fromEntries((Array.isArray(release.assets) ? release.assets : [])
      .filter((asset) => typeof asset?.name === 'string' && typeof asset?.browser_download_url === 'string')
      .map((asset) => [asset.name, asset.browser_download_url]))
    return { tag: release.tag_name, assetUrls }
  } catch { return null }
}

async function downloadRunner(paths, force = false, release = null) {
  if (!force && fs.existsSync(paths.runnerFile)) return paths.runnerFile
  const asset = runnerAssetName()
  const downloadUrl = release?.assetUrls?.[asset]
    || (release?.tag ? `${RUNNER_RELEASES}/download/${encodeURIComponent(release.tag)}/${encodeURIComponent(asset)}` : `${RUNNER_RELEASES}/latest/download/${encodeURIComponent(asset)}`)
  const response = await fetch(downloadUrl, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
  if (!response.ok) {
    if (response.status === 404) throw new Error(`The GitHub release ${release?.tag ? `“${release.tag}”` : 'marked latest'} does not provide “${asset}”. Publish that exact runner asset, then try pairing again.`)
    throw new Error(`Could not download “${asset}” from GitHub (HTTP ${response.status}). Check your internet connection and try pairing again.`)
  }
  const contentLength = Number(response.headers.get('content-length') || 0)
  if (contentLength > 250_000_000) throw new Error('The runner download is larger than expected. Please contact your workspace owner.')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length < 100_000 || bytes.length > 250_000_000) throw new Error('The downloaded runner did not look valid. Please retry or contact your workspace owner.')
  const temporaryFile = `${paths.runnerFile}.download`
  fs.writeFileSync(temporaryFile, bytes)
  fs.renameSync(temporaryFile, paths.runnerFile)
  if (process.platform !== 'win32') fs.chmodSync(paths.runnerFile, 0o755)
  return paths.runnerFile
}

function runRunner(paths, savedProfile) {
  if (runnerProcess && !runnerProcess.killed) return
  runnerProcess = spawn(paths.runnerFile, ['run'], { cwd: paths.userData, windowsHide: true, stdio: 'ignore' })
  runnerProcess.on('error', (error) => {
    runnerProcess = undefined
    refreshTrayMenu()
    notify('AutoTest runner could not start', error.message)
  })
  runnerProcess.on('exit', (code) => {
    runnerProcess = undefined
    refreshTrayMenu()
    if (!app.isQuitting && code !== 0) notify('AutoTest runner stopped', 'Open AutoTest AI and reconnect this computer if the runner stays offline.')
  })
  refreshTrayMenu()
  if (savedProfile) notify('AutoTest runner is ready', 'This computer is connected. You can choose project folders in your browser.')
}

function stopRunnerProcess(timeoutMs = 10_000) {
  const child = runnerProcess
  if (!child) return Promise.resolve()
  if (child.exitCode !== null || child.signalCode !== null) {
    runnerProcess = undefined
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The existing local runner is still shutting down. Close AutoTest AI and try pairing again.')), timeoutMs)
    const finish = (error) => {
      clearTimeout(timer)
      if (runnerProcess === child) runnerProcess = undefined
      refreshTrayMenu()
      error ? reject(error) : resolve()
    }
    child.once('exit', () => finish())
    child.once('error', (error) => finish(error))
    try { child.kill() } catch (error) { finish(error) }
  })
}

async function handlePairingUrl(rawUrl) {
  let url
  try { url = new URL(rawUrl) } catch { return }
  if (url.protocol !== `${PROTOCOL}:` || url.hostname !== 'pair') return
  const server = url.searchParams.get('server')
  const code = url.searchParams.get('code')
  const web = url.searchParams.get('web')
  if (!server || !code || !web || !/^https:\/\//i.test(server) || !/^https:\/\//i.test(web)) {
    dialog.showErrorBox('Cannot connect AutoTest AI', 'The pairing link is incomplete. Return to the website and create a new pairing code.')
    return
  }

  const approval = await dialog.showMessageBox({
    type: 'question',
    title: 'Connect this computer to AutoTest AI?',
    message: 'Allow this team workspace to use the AutoTest runner on this computer?',
    detail: `Workspace: ${new URL(web).host}\nRunner service: ${new URL(server).host}\n\nThe runner can access only project folders you choose in the website and can run test commands in those folders. Continue only if you trust this workspace.`,
    buttons: ['Connect computer', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  })
  if (approval.response !== 0) return

  const paths = appPaths()
  let previousProfile = null
  try { previousProfile = JSON.parse(fs.readFileSync(paths.companionFile, 'utf8')) } catch {}
  companionMode = true
  stopLocalServices()
  fs.mkdirSync(paths.userData, { recursive: true })
  try {
    await stopRunnerProcess()
    await createTray()
    const release = await latestRunnerRelease()
    paths.runnerFile = runnerFileForRelease(paths, release?.tag || previousProfile?.runner_release)
    const runnerMissing = !fs.existsSync(paths.runnerFile)
    const executable = await downloadRunner(paths, runnerMissing, release)
    const connected = await new Promise((resolve, reject) => {
      const child = spawn(executable, ['connect', '--server', server, '--code', code, '--name', `${require('node:os').hostname()} (${process.platform})`], { cwd: paths.userData, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
      let errorOutput = ''
      child.stderr.on('data', (chunk) => { errorOutput += chunk.toString().slice(0, 4000) })
      child.on('error', reject)
      child.on('close', (exitCode) => exitCode === 0 ? resolve(true) : reject(new Error(errorOutput.trim() || `Pairing failed (exit code ${exitCode}). The code may have expired.`)))
    })
    if (connected) {
      const profile = { server, web, runner_release: release?.tag ?? previousProfile?.runner_release ?? null, paired_at: new Date().toISOString() }
      fs.writeFileSync(paths.companionFile, JSON.stringify(profile, null, 2), { mode: 0o600 })
      configureAutoStart(true)
      runRunner(paths, true)
    }
  } catch (error) {
    dialog.showErrorBox('AutoTest could not connect this computer', `${error.message}\n\nReturn to the website, create a new pairing code, and try again.`)
    companionMode = false
    localApiToken = randomBytes(32).toString('hex')
    startBackend(paths)
    startVite(paths)
    await waitForService('http://127.0.0.1:8765/api/health', { Authorization: `Bearer ${localApiToken}` })
    if (!app.isPackaged) await waitForService('http://127.0.0.1:5173')
    createWindow(paths)
  }
}

function openDeepLink(rawUrl) {
  if (!rawUrl) return
  if (!app.isReady()) { pendingDeepLink = rawUrl; return }
  void handlePairingUrl(rawUrl)
}

if (process.defaultApp) {
  if (process.argv.length >= 2) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])])
} else app.setAsDefaultProtocolClient(PROTOCOL)

const launchLink = process.argv.find((arg) => arg.startsWith(`${PROTOCOL}://`))
if (launchLink) pendingDeepLink = launchLink

app.on('second-instance', (_event, commandLine) => openDeepLink(commandLine.find((arg) => arg.startsWith(`${PROTOCOL}://`))))
app.on('open-url', (event, url) => { event.preventDefault(); openDeepLink(url) })

app.whenReady().then(async () => {
  if (!gotLock) return
  const paths = appPaths()
  ensureUserConfig(paths)
  migrateDevelopmentDatabase(paths)
  ipcMain.handle('autotest:select-folder', async () => { const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] }); return result.canceled ? null : result.filePaths[0] })
  ipcMain.handle('autotest:open-config-folder', () => shell.openPath(paths.userData))
  ipcMain.handle('autotest:api-token', () => localApiToken)
  ipcMain.handle('autotest:save-run-report', async (_event, { html, filename }) => {
    if (typeof html !== 'string' || html.length > 8_000_000) throw new Error('The report content is invalid or too large.')
    const { canceled, filePath } = await dialog.showSaveDialog({ defaultPath: filename || 'AutoTest-run-report.pdf', filters: [{ name: 'PDF report', extensions: ['pdf'] }] })
    if (canceled || !filePath) return null
    const reportWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
    try { await reportWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`); const pdf = await reportWindow.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 } }); fs.writeFileSync(filePath, pdf); return filePath } finally { reportWindow.destroy() }
  })

  let savedProfile
  try { savedProfile = JSON.parse(fs.readFileSync(paths.companionFile, 'utf8')) } catch {}
  if (savedProfile?.runner_release) paths.runnerFile = runnerFileForRelease(paths, savedProfile.runner_release)
  if (pendingDeepLink) {
    const link = pendingDeepLink
    pendingDeepLink = undefined
    await handlePairingUrl(link)
  } else if (savedProfile?.server && fs.existsSync(paths.runnerFile)) {
    companionMode = true
    await createTray()
    const release = await latestRunnerRelease()
    if (release && release.tag !== savedProfile.runner_release) {
      try {
        const updatedPaths = { ...paths, runnerFile: runnerFileForRelease(paths, release.tag) }
        await downloadRunner(updatedPaths, !fs.existsSync(updatedPaths.runnerFile), release)
        paths.runnerFile = updatedPaths.runnerFile
        savedProfile.runner_release = release.tag
        fs.writeFileSync(paths.companionFile, JSON.stringify(savedProfile, null, 2), { mode: 0o600 })
      } catch (error) { notify('AutoTest runner update skipped', error.message) }
    }
    runRunner(paths, false)
  } else {
    localApiToken = randomBytes(32).toString('hex')
    startBackend(paths)
    startVite(paths)
    await waitForService('http://127.0.0.1:8765/api/health', { Authorization: `Bearer ${localApiToken}` })
    if (!app.isPackaged) await waitForService('http://127.0.0.1:5173')
    createWindow(paths)
  }
})

app.on('activate', () => {
  if (!companionMode && BrowserWindow.getAllWindows().length === 0) createWindow(appPaths())
})

app.on('before-quit', () => {
  app.isQuitting = true
  backendProcess?.kill()
  viteProcess?.kill()
  runnerProcess?.kill()
})

app.on('window-all-closed', () => {
  if (!companionMode && process.platform !== 'darwin') app.quit()
})
