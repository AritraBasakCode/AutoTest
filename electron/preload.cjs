const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('autotest', {
  selectFolder: () => ipcRenderer.invoke('autotest:select-folder'),
  selectApk: () => ipcRenderer.invoke('autotest:select-apk'),
  openConfigFolder: () => ipcRenderer.invoke('autotest:open-config-folder'),
  apiToken: () => ipcRenderer.invoke('autotest:api-token'),
  apiBaseUrl: () => ipcRenderer.invoke('autotest:api-base-url'),
  hasTeamWorkspace: () => ipcRenderer.invoke('autotest:has-team-workspace'),
  openTeamWorkspace: () => ipcRenderer.invoke('autotest:open-team-workspace'),
  saveRunReport: (html, filename) => ipcRenderer.invoke('autotest:save-run-report', { html, filename }),
  saveRunnerGeminiKey: (key) => ipcRenderer.invoke('autotest:save-runner-gemini-key', key),
  clearRunnerGeminiKey: () => ipcRenderer.invoke('autotest:clear-runner-gemini-key'),
})
