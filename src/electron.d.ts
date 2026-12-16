export {}

declare global {
  interface Window {
    autotest?: {
      selectFolder: () => Promise<string | null>
      selectApk: () => Promise<string | null>
      openConfigFolder: () => Promise<void>
      apiToken: () => Promise<string>
      apiBaseUrl: () => Promise<string>
      hasTeamWorkspace: () => Promise<boolean>
      openTeamWorkspace: () => Promise<void>
      saveRunReport: (html: string, filename: string) => Promise<string | null>
    }
  }
}
