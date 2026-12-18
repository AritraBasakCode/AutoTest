// Client for the Smart Check API. Works in the desktop app (token over IPC)
// and in any browser (same-origin /api, optional access key).

export type StepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'warning' | 'failed'
export type CheckStatus = 'passed' | 'failed' | 'flagged' | 'not_verified'
export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled'

export type Project = { id: string; name: string; root: string; source: 'local' | 'git' | 'upload'; added_at: string; available?: boolean }
export type Status = { gemini_configured: boolean; model: string; local_paths_allowed: boolean; node_available: boolean; git_available: boolean }
export type PlanArea = { id: string; kind: string; title: string; files: string[]; reason: string }
export type ScanResult = {
  name: string; root: string; framework_label: string; supported: boolean; unsupported_reason: string; package_manager: string
  has_node_modules: boolean; screens: { path: string; route: string; client: boolean }[]; areas: PlanArea[]; not_found: string[]; uses_toasts: boolean
}
export type Check = { title: string; kind: 'must' | 'flag'; status: CheckStatus; explanation: string; error: string; reviews?: string[] }
export type AreaResult = {
  id: string; kind: string; title: string; files: string[]; reason: string; test_file: string | null; note: string | null
  status?: CheckStatus; checks: Check[]; error?: string; reviews?: string[]
  coverage?: { item: string; tests: string[]; not_applicable: string }[]
}
export type AIUsage = { calls: number; input_tokens: number; output_tokens: number; max_calls: number; max_tokens: number; stopped_by_budget: boolean; model: string; estimated_cost_usd: number | null }
export type Summary = { passed: number; failed: number; flagged: number; not_verified: number; total: number; verified: number; score: number | null }
export type Run = {
  id: string; project_id: string; project_name: string; root: string; status: RunStatus; started_at: string; finished_at: string | null
  error: string | null; steps: { id: string; label: string; status: StepStatus; detail: string }[]; log: string[]
  scan: { framework: string; screens: number; not_found: string[] } | null; areas: AreaResult[]; summary: Summary | null; notes: string[]; ai_usage?: AIUsage | null
}
export type RunListItem = Pick<Run, 'id' | 'project_id' | 'project_name' | 'status' | 'started_at' | 'finished_at' | 'summary' | 'error'>

const ACCESS_KEY = 'smartcheck.accessKey'
let cachedBase: Promise<{ root: string; token?: string }> | null = null

function base() {
  if (!cachedBase) {
    cachedBase = (async () => {
      if (window.autotest) {
        const [root, token] = await Promise.all([window.autotest.apiBaseUrl(), window.autotest.apiToken()])
        return { root: `${root.replace(/\/$/, '')}/smartcheck`, token }
      }
      return { root: '/api/smartcheck', token: localStorage.getItem(ACCESS_KEY) ?? undefined }
    })()
  }
  return cachedBase
}

export class AccessKeyRequired extends Error {}

export function setAccessKey(key: string) {
  localStorage.setItem(ACCESS_KEY, key.trim())
  cachedBase = null
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { root, token } = await base()
  const headers: Record<string, string> = { ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) }
  if (token) headers.Authorization = `Bearer ${token}`
  let response: Response
  try {
    response = await fetch(`${root}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) } })
  } catch {
    throw new Error('Cannot reach the AutoTest server. Check that it is running.')
  }
  if (response.status === 401 && !window.autotest) throw new AccessKeyRequired('Access key required.')
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { detail?: unknown } | null
    const detail = typeof data?.detail === 'string' ? data.detail
      : Array.isArray(data?.detail) ? data.detail.map((item: { msg?: string }) => item.msg).join('; ') : ''
    throw new Error(detail || `Request failed (${response.status})`)
  }
  return response.json() as Promise<T>
}

const json = (value: unknown) => JSON.stringify(value)

export const smartApi = {
  status: () => request<Status>('/status'),
  saveGemini: (api_key: string, model?: string) => request<Status>('/settings/gemini', { method: 'PUT', body: json({ api_key, model }) }),
  projects: () => request<Project[]>('/projects'),
  addLocal: (path: string) => request<Project>('/projects/local', { method: 'POST', body: json({ path }) }),
  addGit: (url: string, branch?: string) => request<Project>('/projects/git', { method: 'POST', body: json({ url, branch: branch || null }) }),
  upload: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<Project>('/projects/upload', { method: 'POST', body: form })
  },
  removeProject: (id: string) => request<{ deleted: string }>(`/projects/${id}`, { method: 'DELETE' }),
  scan: (id: string) => request<ScanResult>(`/projects/${id}/scan`),
  startRun: (id: string) => request<Run>(`/projects/${id}/runs`, { method: 'POST' }),
  runs: (projectId?: string) => request<RunListItem[]>(`/runs${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`),
  run: (id: string) => request<Run>(`/runs/${id}`),
  cancel: (id: string) => request<{ cancelling: string }>(`/runs/${id}/cancel`, { method: 'POST' }),
}
