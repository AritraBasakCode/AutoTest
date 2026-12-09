import { getAccessToken } from './auth'

export type Project = {
  id: string
  name: string
  root: string
  frontend_root: string | null
  backend_root: string | null
  frontend_url: string | null
  backend_url: string | null
  source_type: 'local' | 'github' | 'targets'
  runner_id?: string | null
  manager: string
  scripts: string[]
  unit_script: string | null
  e2e_script: string | null
  created_at: string
}

export type Runner = { id: string; name: string; created_at: string; last_seen_at: string | null; revoked_at: string | null; os_name: string | null; architecture: string | null; strix_available: boolean; docker_available: boolean; gemini_configured: boolean }

export type Run = {
  id: string
  project_id: string
  kind: 'unit' | 'e2e' | 'security'
  status: 'queued' | 'running' | 'passed' | 'failed' | 'cancelled'
  command: string
  started_at: string
  finished_at: string | null
  exit_code: number | null
  output: string
  error: string | null
  codebase?: 'frontend' | 'backend' | 'single'
  test_files?: string[]
}

export type Health = {
  status: string
  strix_available: boolean
  docker_available: boolean
  security_max_budget_usd: number
  database: string
}

export type GeminiSettings = { configured: boolean; model: string }
export type OpenRouterSettings = { configured: boolean; model: string }
export type AIKind = 'unit' | 'e2e' | 'security'
export type AIProvider = 'gemini' | 'openai-compatible'
export type AIProviderSettings = { provider: AIProvider; model: string; base_url: string; configured: boolean; has_api_key: boolean }
export type AIProviderSettingsInput = { provider: AIProvider; model: string; base_url?: string }

export type CodebaseAnalysis = {
  project_name: string
  root: string
  package_manager: string
  framework: string
  platforms: string[]
  swift_package: boolean
  xcode_project: boolean
  xcode_test_target: boolean
  native_test_setup: string | null
  react_native: boolean
  source_file_count: number
  source_files: string[]
  unit_test_helper_files: string[]
  unit_test_files: string[]
  e2e_test_files: string[]
  unit_test_file_count: number
  e2e_test_file_count: number
  unit_runner: string | null
  e2e_runner: string | null
  playwright_installed: boolean
  playwright_config: boolean
  unit_script: string | null
  e2e_script: string | null
  missing_unit_script: boolean
  missing_e2e_script: boolean
  test_frameworks: string[]
  scripts: Record<string, string>
}

export type TemplateCandidate = { template_id: string; title: string; codebase: 'frontend' | 'backend' | 'single'; source_file: string }
export type AppliedTestTemplate = { template_id: string; codebase: 'frontend' | 'backend' | 'single'; source_file: string; test_file: string; created_at: string }
export type ProjectAnalysis = CodebaseAnalysis & { codebases?: Partial<Record<'frontend' | 'backend' | 'single', CodebaseAnalysis>>; template_candidates?: TemplateCandidate[]; applied_test_templates?: AppliedTestTemplate[] }

export type GeneratedTest = { file_path: string; content: string; model: string; codebase?: 'frontend' | 'backend' | 'single'; template_id?: string | null; source_file?: string; validation?: { status: 'passed' | 'not_run'; validator: string; message: string } }
export type RepairedUnitTest = GeneratedTest & { original_sha256: string }
export type TestTemplate = { id: string; title: string; description: string; sort_order: number }

const configuredApiRoot = import.meta.env.VITE_API_URL?.trim()
const API_ROOT = configuredApiRoot || (window.autotest ? 'http://127.0.0.1:8765/api' : '/api')

function readableError(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (Array.isArray(value)) {
    const messages = value.map((item) => readableError(item, '')).filter(Boolean)
    if (messages.length) return messages.join('; ')
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['message', 'detail', 'error', 'description']) {
      if (key in record) {
        const message = readableError(record[key], '')
        if (message) return message
      }
    }
    try { return JSON.stringify(value) } catch { /* use fallback */ }
  }
  return fallback
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    const token = await getAccessToken() ?? await window.autotest?.apiToken()
    response = await fetch(`${API_ROOT}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init?.headers },
    })
  } catch {
    throw new Error(window.autotest
      ? 'The AutoTest local runner is not responding. Restart the desktop app and try again.'
      : 'Could not reach the AutoTest backend. Check the website API URL and the backend service status, then retry.')
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { detail?: unknown; message?: unknown; error?: unknown } | null
    throw new Error(readableError(data?.detail ?? data?.message ?? data?.error, `Request failed (${response.status})`))
  }
  return response.json() as Promise<T>
}

export const api = {
  health: () => request<Health>('/health'),
  testTemplates: () => request<TestTemplate[]>('/test-templates'),
  geminiSettings: () => request<GeminiSettings>('/settings/gemini'),
  saveGeminiKey: (apiKey: string) => request<GeminiSettings>('/settings/gemini', { method: 'PUT', body: JSON.stringify({ api_key: apiKey }) }),
  openRouterSettings: () => request<OpenRouterSettings>('/settings/openrouter'),
  saveOpenRouterKey: (apiKey: string) => request<OpenRouterSettings>('/settings/openrouter', { method: 'PUT', body: JSON.stringify({ api_key: apiKey }) }),
  aiSettings: (kind: AIKind) => request<AIProviderSettings>(`/settings/ai/${kind}`),
  saveAISettings: (kind: AIKind, settings: AIProviderSettingsInput) => request<AIProviderSettings>(`/settings/ai/${kind}`, { method: 'PUT', body: JSON.stringify(settings) }),
  runners: () => request<Runner[]>('/runners'),
  createRunnerPairingCode: () => request<{ pairing_code: string; expires_at: string }>('/runners/pair-code', { method: 'POST' }),
  selectRunnerProject: (runnerId: string, mode: 'single' | 'split') => request<{ cancelled: boolean; project?: Project }>(`/runners/${runnerId}/projects/select`, { method: 'POST', body: JSON.stringify({ mode }) }),
  revokeRunner: (id: string) => request<{ status: string }>(`/runners/${id}`, { method: 'DELETE' }),
  projects: () => request<Project[]>('/projects'),
  renameProject: (id: string, name: string) => request<Project>(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  analyzeProject: (id: string) => request<ProjectAnalysis>(`/projects/${id}/analysis`),
  analyzeTestTemplates: (id: string) => request<ProjectAnalysis>(`/projects/${id}/analyze-test-templates`, { method: 'POST' }),
  setupTestScripts: (id: string) => request<{ analysis: ProjectAnalysis; codebases?: Record<string, ProjectAnalysis>; added_scripts: Record<string, string> | Record<string, Record<string, string>>; helper_created: boolean; unit_tests_found: number; e2e_tests_found: number; e2e_setup_required: boolean }>(`/projects/${id}/setup-tests`, { method: 'POST' }),
  generateUnitTests: (id: string, sourceFile: string, codebase: 'frontend' | 'backend' | 'single', templateId?: string) => request<GeneratedTest>(`/projects/${id}/generate-unit-tests`, { method: 'POST', body: JSON.stringify({ source_file: sourceFile, codebase, template_id: templateId || null }) }),
  generateE2ETests: (id: string, baseUrl: string, userFlow: string) => request<GeneratedTest>(`/projects/${id}/generate-e2e-tests`, { method: 'POST', body: JSON.stringify({ base_url: baseUrl, user_flow: userFlow }) }),
  startE2ECodegen: (id: string, baseUrl: string) => request<{ task_id?: string; file_path?: string; status: string }>(`/projects/${id}/e2e/codegen`, { method: 'POST', body: JSON.stringify({ base_url: baseUrl }) }),
  e2eCodegenStatus: (id: string, taskId: string) => request<{ status: 'queued' | 'running' | 'completed' | 'failed'; result?: { file_path?: string; status?: string } | null; error?: string | null }>(`/projects/${id}/e2e/codegen/${taskId}`),
  saveGeneratedTest: (id: string, filePath: string, content: string, codebase: 'frontend' | 'backend' | 'single', templateId?: string | null, sourceFile?: string) => request<{ file_path: string; status: string }>(`/projects/${id}/generated-tests`, { method: 'POST', body: JSON.stringify({ file_path: filePath, content, codebase, template_id: templateId ?? null, source_file: sourceFile ?? null }) }),
  repairUnitTest: (id: string, filePath: string, codebase: 'frontend' | 'backend' | 'single', output: string) => request<RepairedUnitTest>(`/projects/${id}/repair-unit-test`, { method: 'POST', body: JSON.stringify({ file_path: filePath, codebase, output }) }),
  saveRepairedUnitTest: (id: string, filePath: string, content: string, codebase: 'frontend' | 'backend' | 'single', originalSha256: string) => request<{ file_path: string; status: string }>(`/projects/${id}/generated-tests/repair`, { method: 'POST', body: JSON.stringify({ file_path: filePath, content, codebase, original_sha256: originalSha256 }) }),
  addProject: (path: string, frontendPath: string, backendPath: string) => request<Project>('/projects', { method: 'POST', body: JSON.stringify({ path, frontend_path: frontendPath, backend_path: backendPath }) }),
  addGitHubProject: (url: string, frontendUrl: string, backendUrl: string) => request<Project>('/projects/github', { method: 'POST', body: JSON.stringify({ url, frontend_url: frontendUrl || null, backend_url: backendUrl || null }) }),
  removeProject: (id: string) => request<{ status: string }>(`/projects/${id}`, { method: 'DELETE' }),
  runs: (projectId: string) => request<Run[]>(`/projects/${projectId}/runs`),
  startRun: (projectId: string, kind: Run['kind'], confirmSecurityScope = false, codebase: 'frontend' | 'backend' | 'single' = 'single', testFiles: string[] = []) => request<Run>(`/projects/${projectId}/runs`, {
    method: 'POST', body: JSON.stringify({ kind, confirm_security_scope: confirmSecurityScope, codebase, test_files: testFiles }),
  }),
  cancelRun: (runId: string) => request<{ status: string }>(`/runs/${runId}/cancel`, { method: 'POST' }),
  explain: (input: { command: string; output: string; status: Run['status'] }) => request<{ model: string; explanation: unknown }>('/ai/explain', { method: 'POST', body: JSON.stringify(input) }),
}
