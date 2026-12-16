const { app, BrowserWindow, dialog, ipcMain, Notification, shell, Tray, Menu } = require('electron')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const PROTOCOL = 'autotest-ai'
const RUNNER_RELEASES = 'https://github.com/AritraBasakCode/AutoTest/releases'
const RUNNER_RELEASE_API = 'https://api.github.com/repos/AritraBasakCode/AutoTest/releases/latest'
let backendProcess
let viteProcess
let runnerProcess
let mainWindow
let tray
let securityKeyWindow
let localApiToken
let localApiPort = 8765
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

function runtimeEnvironment(paths, port) {
  // The desktop app is a self-contained local workspace. Ignore hosted
  // database/auth settings inherited from the machine so local projects and
  // test output remain available when Render or Supabase is offline.
  return {
    ...process.env,
    DATABASE_URL: '',
    SUPABASE_URL: '',
    SUPABASE_PUBLISHABLE_KEY: '',
    AUTOTEST_DEPLOYMENT: 'local',
    AUTOTEST_DATA_DIR: paths.dataDir,
    AUTOTEST_DB_PATH: path.join(paths.dataDir, 'autotest.sqlite3'),
    AUTOTEST_ENV_FILE: paths.configFile,
    AUTOTEST_HOST: '127.0.0.1',
    AUTOTEST_PORT: String(port),
    AUTOTEST_LOCAL_API_TOKEN: localApiToken,
  }
}

function findAvailableLocalPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('Could not reserve a local API port.'))
        return
      }
      server.close((error) => error ? reject(error) : resolve(address.port))
    })
  })
}

function stopLocalServices() {
  backendProcess?.kill()
  viteProcess?.kill()
  backendProcess = undefined
  viteProcess = undefined
  for (const window of BrowserWindow.getAllWindows()) window.destroy()
}

function startBackend(paths, port) {
  const env = runtimeEnvironment(paths, port)
  const logsDir = path.join(paths.userData, 'logs')
  fs.mkdirSync(logsDir, { recursive: true })
  const logPath = path.join(logsDir, 'backend.log')
  let child
  if (app.isPackaged) {
    const executable = path.join(process.resourcesPath, 'backend', process.platform === 'win32' ? 'AutoTestBackend.exe' : 'AutoTestBackend')
    child = spawn(executable, [], { cwd: paths.userData, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  } else {
    const pythonCandidates = [process.env.AUTOTEST_PYTHON, path.join(paths.appRoot, '.venv314', 'Scripts', 'python.exe'), path.join(paths.appRoot, '.venv', 'Scripts', 'python.exe')].filter(Boolean)
    const python = pythonCandidates.find((candidate) => fs.existsSync(candidate)) || 'python'
    child = spawn(python, ['-m', 'backend.desktop_entry'], { cwd: paths.appRoot, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  }
  const outputLog = fs.createWriteStream(logPath, { flags: 'a' })
  child.stdout.pipe(outputLog, { end: false })
  child.stderr.pipe(outputLog, { end: false })
  backendProcess = child
  child.on('error', (error) => { child.startupError = error })
  child.once('close', () => outputLog.end())
  return child
}

function startVite(paths) {
  if (app.isPackaged) return
  const viteCli = path.join(paths.appRoot, 'node_modules', 'vite', 'bin', 'vite.js')
  const logsDir = path.join(paths.userData, 'logs')
  fs.mkdirSync(logsDir, { recursive: true })
  const logPath = path.join(logsDir, 'frontend.log')
  viteProcess = spawn(process.execPath, [viteCli, '--host', '127.0.0.1', '--port', '5173', '--strictPort'], { cwd: paths.appRoot, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const outputLog = fs.createWriteStream(logPath, { flags: 'a' })
  viteProcess.stdout.pipe(outputLog, { end: false })
  viteProcess.stderr.pipe(outputLog, { end: false })
  viteProcess.on('error', (error) => { viteProcess.startupError = error })
  viteProcess.once('close', () => outputLog.end())
}

async function waitForService(url, headers = {}, child) {
  let lastError = 'No response received yet.'
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (child?.startupError) throw new Error(child.startupError.message)
    if (child && child.exitCode !== null) throw new Error(`The local service exited with code ${child.exitCode}.`)
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(Math.max(1, Math.min(1500, deadline - Date.now()))) })
      if (response.ok) return true
      lastError = `The health check returned HTTP ${response.status}.`
    } catch (error) { lastError = error.message || String(error) }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`The local service did not become ready at ${url}. ${lastError}`)
}

async function startLocalWorkspace(paths) {
  localApiToken = randomBytes(32).toString('hex')
  localApiPort = await findAvailableLocalPort()
  const apiProcess = startBackend(paths, localApiPort)
  startVite(paths)
  await waitForService(`http://127.0.0.1:${localApiPort}/api/health`, { Authorization: `Bearer ${localApiToken}` }, apiProcess)
  if (!app.isPackaged) await waitForService('http://127.0.0.1:5173', {}, viteProcess)
  createWindow(paths)
}

async function showLocalWorkspace(paths = appPaths()) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    return
  }
  if (backendProcess && backendProcess.exitCode === null && !backendProcess.killed && localApiToken) {
    await waitForService(`http://127.0.0.1:${localApiPort}/api/health`, { Authorization: `Bearer ${localApiToken}` }, backendProcess)
    createWindow(paths)
    return
  }
  await startLocalWorkspace(paths)
}

function showStartupError(error) {
  const logs = path.join(app.getPath('userData'), 'logs')
  dialog.showErrorBox('AutoTest AI could not start', `${error?.message || String(error)}\n\nStartup logs are saved here:\n${logs}\n\nRestart AutoTest after resolving the reported issue.`)
  app.quit()
}

function createWindow(paths) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show()
    mainWindow.focus()
    return mainWindow
  }
  const window = new BrowserWindow({ width: 1440, height: 940, minWidth: 1080, minHeight: 720, title: 'AutoTest AI', backgroundColor: '#f5f5f7', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } })
  mainWindow = window
  window.on('closed', () => { if (mainWindow === window) mainWindow = undefined })
  window.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' } })
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame && !app.isQuitting) showStartupError(new Error(`The app window could not load (${errorCode}: ${errorDescription}). URL: ${validatedURL}`))
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    if (!app.isQuitting) showStartupError(new Error(`The app window stopped unexpectedly (${details.reason}).`))
  })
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
    { label: 'Open local workspace (this computer)', click: () => { void showLocalWorkspace().catch(showStartupError) } },
    ...(profile?.web ? [{ label: 'Open hosted team workspace (Render)', click: () => shell.openExternal(profile.web) }] : []),
    ...(profile?.server ? [{ label: 'Configure Gemini key for security scans…', click: () => showSecurityKeyWindow() }] : []),
    ...(profile?.server ? [{ label: runnerProcess ? 'Pause runner' : 'Resume runner', click: () => { if (runnerProcess) { runnerProcess.kill(); runnerProcess = undefined; refreshTrayMenu() } else runRunner(appPaths(), false) } }] : []),
    { label: 'Quit AutoTest AI', click: () => app.quit() },
  ]))
}

function showSecurityKeyWindow() {
  if (securityKeyWindow && !securityKeyWindow.isDestroyed()) {
    securityKeyWindow.focus()
    return
  }
  securityKeyWindow = new BrowserWindow({
    width: 500, height: 500, minWidth: 440, minHeight: 440, resizable: false,
    title: 'Configure Strix Gemini key', backgroundColor: '#f5f5f7',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  securityKeyWindow.on('closed', () => { securityKeyWindow = undefined })
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Strix Gemini key</title><style>
    *{box-sizing:border-box}body{margin:0;padding:28px;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#202024;background:#f5f5f7}main{max-width:440px;margin:14px auto;padding:26px;border:1px solid #e3e3e8;border-radius:16px;background:#fff;box-shadow:0 12px 38px #17171d12}h1{margin:0 0 10px;font-size:22px;letter-spacing:-.4px}p{color:#66666f;line-height:1.55}label{display:block;margin:18px 0 7px;font-weight:600}input{width:100%;height:42px;border:1px solid #d6d6dc;border-radius:8px;padding:0 12px;font:14px inherit;outline:none}input:focus{border-color:#7562d7;box-shadow:0 0 0 3px #7562d722}.note{padding:12px;border-radius:9px;background:#f4f2fc;color:#59516f;font-size:12px}.actions{display:flex;justify-content:flex-end;gap:9px;margin-top:20px}button{height:38px;padding:0 14px;border:1px solid #dedee4;border-radius:8px;background:#fff;color:#333;cursor:pointer;font-weight:600}button.primary{background:#1d1d21;border-color:#1d1d21;color:#fff}button:disabled{opacity:.55;cursor:wait}#status{min-height:20px;margin-top:12px;font-size:12px;color:#5b5b64}#status.error{color:#b72f2a}small{color:#85858d}
  </style></head><body><main><h1>Gemini key for Strix</h1><p>Enter the key this computer should use for security scans.</p><div class="note">The key is saved in this computer’s secure credential store. Strix sends model requests directly to Google; the key and model traffic do not pass through Render.</div><label for="key">Gemini API key</label><input id="key" type="password" autocomplete="new-password" spellcheck="false"><label for="confirm">Confirm key</label><input id="confirm" type="password" autocomplete="new-password" spellcheck="false"><div class="actions"><button id="clear" type="button">Remove saved key</button><button id="save" class="primary" type="button">Save on this computer</button></div><div id="status" role="status" aria-live="polite"></div><small>Each connected computer needs its own key. You can close this window when the status says it is saved.</small></main><script>
    const key=document.getElementById('key'),confirmKey=document.getElementById('confirm'),status=document.getElementById('status'),save=document.getElementById('save'),clear=document.getElementById('clear');
    function message(text,error=false){status.textContent=text;status.className=error?'error':''}
    save.addEventListener('click',async()=>{if(!key.value){message('Enter a Gemini key first.',true);return}if(key.value!==confirmKey.value){message('The keys do not match. Please check and try again.',true);return}save.disabled=true;clear.disabled=true;try{await window.autotest.saveRunnerGeminiKey(key.value);key.value='';confirmKey.value='';message('Saved securely on this computer. The runner will report ready shortly.')}catch(error){message(error.message||'Could not save the key.',true)}finally{save.disabled=false;clear.disabled=false}});
    clear.addEventListener('click',async()=>{save.disabled=true;clear.disabled=true;try{await window.autotest.clearRunnerGeminiKey();key.value='';confirmKey.value='';message('Saved Gemini key removed from this computer.')}catch(error){message(error.message||'Could not remove the key.',true)}finally{save.disabled=false;clear.disabled=false}});
  </script></body></html>`
  securityKeyWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
}

function runRunnerSecurityKeyCommand(operation, key) {
  const paths = appPaths()
  try {
    const profile = JSON.parse(fs.readFileSync(paths.companionFile, 'utf8'))
    if (profile?.runner_release) paths.runnerFile = runnerFileForRelease(paths, profile.runner_release)
  } catch {}
  if (!fs.existsSync(paths.runnerFile)) throw new Error('The local runner is not installed yet. Reconnect this computer to download it.')
  return new Promise((resolve, reject) => {
    const args = ['security-key', operation]
    if (operation === 'set') args.push('--stdin')
    const child = spawn(paths.runnerFile, args, { cwd: paths.userData, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
    let errorOutput = ''
    child.stderr.on('data', (chunk) => { errorOutput += chunk.toString().slice(0, 2000) })
    child.once('error', (error) => reject(new Error(`Could not start the local runner: ${error.message}`)))
    child.once('close', (code) => code === 0 ? resolve(true) : reject(new Error(errorOutput.trim() || `The local key update failed (exit code ${code}).`)))
    child.stdin.end(operation === 'set' ? `${key}\n` : '')
  })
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
      await startLocalWorkspace(paths)
    }
  } catch (error) {
    dialog.showErrorBox('AutoTest could not connect this computer', `${error.message}\n\nReturn to the website, create a new pairing code, and try again.`)
    companionMode = false
    await startLocalWorkspace(paths)
  }
}

function openDeepLink(rawUrl) {
  if (!rawUrl) return
  if (!app.isReady()) { pendingDeepLink = rawUrl; return }
  void handlePairingUrl(rawUrl).catch(showStartupError)
}

if (process.defaultApp) {
  if (process.argv.length >= 2) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])])
} else app.setAsDefaultProtocolClient(PROTOCOL)

const launchLink = process.argv.find((arg) => arg.startsWith(`${PROTOCOL}://`))
if (launchLink) pendingDeepLink = launchLink

app.on('second-instance', (_event, commandLine) => {
  const pairingLink = commandLine.find((arg) => arg.startsWith(`${PROTOCOL}://`))
  if (pairingLink) openDeepLink(pairingLink)
  else void showLocalWorkspace().catch(showStartupError)
})
app.on('open-url', (event, url) => { event.preventDefault(); openDeepLink(url) })

app.whenReady().then(async () => {
  if (!gotLock) return
  const paths = appPaths()
  ensureUserConfig(paths)
  migrateDevelopmentDatabase(paths)
  ipcMain.handle('autotest:select-folder', async () => { const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] }); return result.canceled ? null : result.filePaths[0] })
  ipcMain.handle('autotest:select-apk', async () => { const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Android APK', extensions: ['apk'] }] }); return result.canceled ? null : result.filePaths[0] })
  ipcMain.handle('autotest:open-config-folder', () => shell.openPath(paths.userData))
  ipcMain.handle('autotest:api-token', () => localApiToken)
  ipcMain.handle('autotest:api-base-url', () => `http://127.0.0.1:${localApiPort}/api`)
  ipcMain.handle('autotest:has-team-workspace', () => {
    try {
      const profile = JSON.parse(fs.readFileSync(paths.companionFile, 'utf8'))
      return typeof profile.web === 'string' && /^https:\/\//i.test(profile.web)
    } catch { return false }
  })
  ipcMain.handle('autotest:open-team-workspace', async () => {
    const profile = JSON.parse(fs.readFileSync(paths.companionFile, 'utf8'))
    if (typeof profile.web !== 'string' || !/^https:\/\//i.test(profile.web)) throw new Error('No hosted team workspace is configured on this computer.')
    await shell.openExternal(profile.web)
  })
  ipcMain.handle('autotest:save-runner-gemini-key', async (event, key) => {
    if (!securityKeyWindow || event.sender !== securityKeyWindow.webContents) throw new Error('This key can only be set from the local runner settings window.')
    if (typeof key !== 'string' || key.trim().length < 20 || key.length > 512) throw new Error('Enter a valid Gemini API key.')
    await runRunnerSecurityKeyCommand('set', key.trim())
    return { status: 'saved' }
  })
  ipcMain.handle('autotest:clear-runner-gemini-key', async (event) => {
    if (!securityKeyWindow || event.sender !== securityKeyWindow.webContents) throw new Error('This key can only be changed from the local runner settings window.')
    await runRunnerSecurityKeyCommand('clear')
    return { status: 'cleared' }
  })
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
    await startLocalWorkspace(paths)
  } else {
    await startLocalWorkspace(paths)
  }
}).catch(showStartupError)

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void showLocalWorkspace().catch(showStartupError)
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
