const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('autotest', {
  selectFolder: () => ipcRenderer.invoke('autotest:select-folder'),
  openConfigFolder: () => ipcRenderer.invoke('autotest:open-config-folder'),
  apiToken: () => ipcRenderer.invoke('autotest:api-token'),
  saveRunReport: (html, filename) => ipcRenderer.invoke('autotest:save-run-report', { html, filename }),
  saveRunnerGeminiKey: (key) => ipcRenderer.invoke('autotest:save-runner-gemini-key', key),
  clearRunnerGeminiKey: () => ipcRenderer.invoke('autotest:clear-runner-gemini-key'),
})
