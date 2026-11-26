export {}

declare global {
  interface Window {
    autotest?: {
      selectFolder: () => Promise<string | null>
      openConfigFolder: () => Promise<void>
      apiToken: () => Promise<string>
      saveRunReport: (html: string, filename: string) => Promise<string | null>
    }
  }
}
