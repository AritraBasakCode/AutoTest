import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  Activity, ArrowRight, ArrowUpRight, Bug, Check, ChevronDown,
  ChevronRight, CircleHelp, Clock3, Command, FlaskConical,
  Eye, EyeOff, Folder, FolderGit2, FolderOpen, Gauge, Github, LockKeyhole, MoreHorizontal, Pencil, Play, Plus, X,
  Settings2, Shield, Sparkles, TerminalSquare, Zap,
} from 'lucide-react'
import { api, type AIKind, type AIProviderSettings, type GeneratedTest, type Health, type Project, type ProjectAnalysis, type RepairedUnitTest, type Run, type Runner, type TestTemplate } from './api'
import { authLinkFlow, cachedSession, getAccessToken, setAccountPassword, signIn, signOut, signUp, supabaseAuthEnabled, supabaseAuthRequired, type WebSession } from './auth'
import './loading.css'

type KindFilter = 'all' | Run['kind']
type Theme = 'light' | 'dark'
type NoticeTone = 'success' | 'error' | 'info'
type Notice = { message: string; tone: NoticeTone }
type RepairDraft = RepairedUnitTest & { runId: string; projectId: string }
const UNIT_TEST_CONFIG_PREFIXES = ['jest.config.', 'babel.config.', 'metro.config.', 'react-native.config.', 'vitest.config.', 'vite.config.', 'webpack.config.', 'rollup.config.', 'eslint.config.', 'prettier.config.', 'postcss.config.', 'tailwind.config.', '.eslintrc.', '.prettierrc.', '.babelrc.', '.swcrc.']

function isUnitTestConfigPath(path: string): boolean {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  return UNIT_TEST_CONFIG_PREFIXES.some((prefix) => name.startsWith(prefix))
}

function initialTheme(): Theme {
  try { return localStorage.getItem('autotest-theme') === 'dark' ? 'dark' : 'light' }
  catch { return 'light' }
}

function LoadingIndicator({ label, compact = false }: { label: string; compact?: boolean }) {
  return <span className={`autotest-loading${compact ? ' compact' : ''}`} role="status" aria-live="polite"><span className="autotest-loader-box"><span className="autotest-loader" aria-hidden="true"/></span><span>{label}</span></span>
}

function explanationText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return value.map(explanationText).filter(Boolean).join('\n')
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['text', 'content', 'explanation', 'summary']) {
      if (key in record) {
        const text = explanationText(record[key])
        if (text) return text
      }
    }
  }
  return ''
}

function simpleGenerationIssue(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/too large|12,000 characters|character limit/i.test(message)) return 'This source file is too large for one draft. Choose a smaller source file and try again.'
  if (/transform check|transformer rejected|TS\d+|did not pass this project/i.test(message)) return 'The draft did not fit this project’s test setup. Choose a smaller, focused source file and try again.'
  if (/unreadable|truncated|did not contain a test source|could not read/i.test(message)) return 'The AI could not return a complete test draft. Try again with a smaller source file.'
  if (/\b(402|429)\b|quota|credits.*deplet/i.test(message)) return 'The AI service is temporarily out of available credits or requests. Try again later or check its billing settings.'
  if (/AI provider error|Gemini|OpenRouter/i.test(message)) return 'The AI service could not generate this test. Check the workspace AI settings and try again.'
  return 'AutoTest could not create this test. Check the source and project test setup, then try again.'
}

function App() {
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const [webSession, setWebSession] = useState<WebSession | null>(cachedSession)
  const [authReady, setAuthReady] = useState(!supabaseAuthEnabled)
  const [runners, setRunners] = useState<Runner[]>([])
  const [pairingCode, setPairingCode] = useState('')
  const [pairingExpiry, setPairingExpiry] = useState('')
  const [pairingBusy, setPairingBusy] = useState(false)
  const pairingRequestInFlight = useRef(false)
  const pairingAutoAttempted = useRef(false)
  const [projectSelecting, setProjectSelecting] = useState<{ runnerId: string; mode: 'single' | 'split' } | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [projectDropdownOpen, setProjectDropdownOpen] = useState(false)
  const projectPickerRef = useRef<HTMLDivElement | null>(null)
  const projectPickerTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [runs, setRuns] = useState<Run[]>([])
  const [analysis, setAnalysis] = useState<ProjectAnalysis | null>(null)
  const [health, setHealth] = useState<Health | null>(null)
  const [activeNav, setActiveNav] = useState('Dashboard')
  const [activeKind, setActiveKind] = useState<KindFilter>('all')
  const [runCodebase, setRunCodebase] = useState<'frontend' | 'backend' | 'single'>('single')
  const [selectedUnitTestFiles, setSelectedUnitTestFiles] = useState<string[]>([])
  const [selectedE2ETestFiles, setSelectedE2ETestFiles] = useState<string[]>([])
  const [unitTestTemplates, setUnitTestTemplates] = useState<TestTemplate[]>([])
  const [selectedUnitTemplateId, setSelectedUnitTemplateId] = useState('')
  const [notice, setNoticeState] = useState<Notice | null>(null)
  const setNotice = (message: string, tone: NoticeTone = 'success') => setNoticeState(message ? { message, tone } : null)
  const [projectDialog, setProjectDialog] = useState(false)
  const [renameDialog, setRenameDialog] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [securityDialog, setSecurityDialog] = useState(false)
  const [aiDialog, setAiDialog] = useState(false)
  const [settingsDialog, setSettingsDialog] = useState(false)
  const [geminiConfigured, setGeminiConfigured] = useState(false)
  const [openRouterConfigured, setOpenRouterConfigured] = useState(false)
  const [aiConfigs, setAIConfigs] = useState<Record<AIKind, AIProviderSettings>>({
    unit: { provider: 'gemini', model: 'gemini-3.8-flash', base_url: '', configured: false, has_api_key: false },
    e2e: { provider: 'gemini', model: 'gemini-3.8-flash', base_url: '', configured: false, has_api_key: false },
    security: { provider: 'gemini', model: 'gemini-3.8-flash', base_url: '', configured: false, has_api_key: false },
  })
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [workspaceLoading, setWorkspaceLoading] = useState(true)
  const [projectAnalysisLoading, setProjectAnalysisLoading] = useState(false)
  const [e2eSaveBusy, setE2ESaveBusy] = useState(false)
  const [cancellingRunId, setCancellingRunId] = useState('')
  const [signOutBusy, setSignOutBusy] = useState(false)
  const [revokingRunnerId, setRevokingRunnerId] = useState('')
  const [aiAnswer, setAiAnswer] = useState<Record<string, string>>({})
  const [aiBusyRun, setAiBusyRun] = useState('')
  const [repairDraft, setRepairDraft] = useState<RepairDraft | null>(null)
  const [repairingRunId, setRepairingRunId] = useState('')
  const [savingRepair, setSavingRepair] = useState(false)
  const [projectPath, setProjectPath] = useState('')
  const [localFrontendUrl, setLocalFrontendUrl] = useState('')
  const [localBackendUrl, setLocalBackendUrl] = useState('')
  const [projectSource, setProjectSource] = useState<'local' | 'github'>('local')
  const [githubUrl, setGithubUrl] = useState('')
  const [githubFrontendUrl, setGithubFrontendUrl] = useState('')
  const [githubBackendUrl, setGithubBackendUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [analysisBusy, setAnalysisBusy] = useState(false)
  const [templateGenerationBusy, setTemplateGenerationBusy] = useState(false)
  const [templateGenerationProgress, setTemplateGenerationProgress] = useState('')
  const [generationSource, setGenerationSource] = useState('')
  const [sourceDropdownOpen, setSourceDropdownOpen] = useState(false)
  const [generatedTest, setGeneratedTest] = useState<GeneratedTest | null>(null)
  const [generationBusy, setGenerationBusy] = useState(false)
  const [savingGeneratedTest, setSavingGeneratedTest] = useState(false)
  const [savedTestConfirmation, setSavedTestConfirmation] = useState('')
  const [e2eBaseUrl, setE2eBaseUrl] = useState('')
  const [e2eUserFlow, setE2eUserFlow] = useState('')
  const [generatedE2eTest, setGeneratedE2eTest] = useState<GeneratedTest | null>(null)
  const [e2eGenerationBusy, setE2eGenerationBusy] = useState(false)
  const [e2eCodegenBusy, setE2eCodegenBusy] = useState(false)
  const [e2eCodegenPath, setE2eCodegenPath] = useState('')
  const [e2eCodegenCheckBusy, setE2eCodegenCheckBusy] = useState(false)
  const [e2eCodegenTaskId, setE2eCodegenTaskId] = useState('')
  const [e2eCodegenStatus, setE2eCodegenStatus] = useState('')
  const [expandedRun, setExpandedRun] = useState('')
  const [reportBusy, setReportBusy] = useState(false)

  useEffect(() => {
    if (!projectDropdownOpen) return
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !projectPickerRef.current?.contains(event.target)) setProjectDropdownOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setProjectDropdownOpen(false)
        projectPickerTriggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [projectDropdownOpen])

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
    try { localStorage.setItem('autotest-theme', theme) } catch { /* Theme remains active for this session. */ }
  }, [theme])

  useEffect(() => {
    if (!supabaseAuthEnabled) return
    getAccessToken().then((token) => {
      // Invitation and recovery links must stop at the password setup screen;
      // ordinary saved sessions can enter the workspace directly.
      if (token && !authLinkFlow()) setWebSession(cachedSession())
      else setWebSession(null)
    }).catch((error: Error) => { setWebSession(null); setNotice(error.message, 'error') }).finally(() => setAuthReady(true))
  }, [])

  useEffect(() => {
    if (supabaseAuthEnabled && !webSession) return
    const refreshHealth = () => api.health().then(setHealth).catch(() => undefined)
    void refreshHealth()
    const timer = window.setInterval(refreshHealth, 5000)
    return () => window.clearInterval(timer)
  }, [webSession])

  const project = projects.find((item) => item.id === selectedId) ?? null
  const generationAnalysis = analysis?.codebases?.[runCodebase] ?? analysis
  const generationSources = (generationAnalysis?.source_files ?? []).filter((path) => !isUnitTestConfigPath(path))
  const matchingGenerationSources = useMemo(() => {
    const query = generationSource.trim().toLowerCase()
    return query ? generationSources.filter((path) => path.toLowerCase().includes(query)).slice(0, 300) : generationSources
  }, [generationSource, generationSources])
  const unitHelperFiles = generationAnalysis?.unit_test_helper_files ?? []
  const selectedUnitTemplate = unitTestTemplates.find((template) => template.id === selectedUnitTemplateId)
  const loadProjects = useCallback(async () => {
    const result = await api.projects()
    setProjects(result)
    setSelectedId((current) => result.some((item) => item.id === current) ? current : result[0]?.id ?? '')
  }, [])
  const loadRuns = useCallback(async () => {
    if (!selectedId) { setRuns([]); return }
    setRuns(await api.runs(selectedId))
  }, [selectedId])

  useEffect(() => {
    if (supabaseAuthEnabled && !webSession) return
    api.testTemplates().then(setUnitTestTemplates).catch(() => setUnitTestTemplates([]))
    api.geminiSettings().then((settings) => setGeminiConfigured(settings.configured)).catch(() => undefined)
    api.openRouterSettings().then((settings) => setOpenRouterConfigured(settings.configured)).catch(() => undefined)
    Promise.all((["unit", "e2e", "security"] as const).map(async (kind) => [kind, await api.aiSettings(kind)] as const))
      .then((entries) => setAIConfigs((current) => ({ ...current, ...Object.fromEntries(entries) })))
      .catch(() => undefined)
    loadProjects().catch((error: Error) => setNotice(error.message, 'error')).finally(() => setWorkspaceLoading(false))
    if (supabaseAuthEnabled) api.runners().then(setRunners).catch(() => undefined)
  }, [loadProjects, webSession])

  useEffect(() => {
    if (!supabaseAuthEnabled || !webSession) return
    const timer = window.setInterval(() => {
      loadProjects().catch(() => undefined)
      api.runners().then(setRunners).catch(() => undefined)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [loadProjects, webSession])

  useEffect(() => {
    if (supabaseAuthEnabled && !webSession) {
      setRuns([])
      return
    }
    loadRuns().catch((error: Error) => setNotice(error.message, 'error'))
    const timer = window.setInterval(() => loadRuns().catch(() => undefined), 1800)
    return () => window.clearInterval(timer)
  }, [loadRuns, webSession])

  useEffect(() => {
    if (!selectedId) { setAnalysis(null); return }
    setProjectAnalysisLoading(true)
    api.analyzeProject(selectedId).then((result) => {
      setAnalysis(result)
      if (result.codebases?.backend?.unit_script && !result.codebases?.frontend?.unit_script) setRunCodebase('backend')
    }).catch((error: Error) => setNotice(error.message, 'error')).finally(() => setProjectAnalysisLoading(false))
    const currentProject = projects.find((item) => item.id === selectedId)
    const initialCodebase = currentProject?.frontend_root && currentProject?.backend_root ? 'frontend' : currentProject?.backend_root ? 'backend' : 'single'
    setRunCodebase(initialCodebase)
    setSelectedUnitTestFiles([])
    setSelectedE2ETestFiles([])
    setTemplateGenerationProgress('')
    setE2eBaseUrl(currentProject?.frontend_url ?? '')
    setE2eCodegenPath('')
    setE2eCodegenTaskId('')
    setE2eCodegenStatus('')
    setSavedTestConfirmation('')
    setGeneratedE2eTest(null)
    setE2eUserFlow('')
  }, [selectedId])

  useEffect(() => {
    if (!selectedId || !e2eCodegenTaskId) return
    let cancelled = false
    let polling = false
    const pollCodegenTask = async () => {
      if (cancelled || polling) return
      polling = true
      try {
        const task = await api.e2eCodegenStatus(selectedId, e2eCodegenTaskId)
        if (cancelled) return
        if (task.status === 'completed') {
          const path = task.result?.file_path
          setE2eCodegenTaskId('')
          setE2eCodegenStatus('')
          if (path) {
            setE2eCodegenPath(path)
            setNotice(`Playwright recorder opened. Perform the flow, then close its browser and Inspector windows to finish ${path}.`, 'info')
          } else setNotice('The runner started Codegen but did not return the test file path. Refresh analysis after recording.', 'info')
        } else if (task.status === 'failed') {
          setE2eCodegenTaskId('')
          setE2eCodegenStatus('')
          setNotice(task.error || 'Playwright setup did not finish. Check the runner and retry.', 'error')
        } else {
          setE2eCodegenStatus(task.status === 'running' ? 'Installing Playwright and Chromium on the connected computer…' : 'Waiting for the connected computer to prepare Playwright…')
        }
      } catch {
        // Keep polling through brief hosted API cold starts or network interruptions.
      } finally { polling = false }
    }
    void pollCodegenTask()
    const timer = window.setInterval(() => { void pollCodegenTask() }, 2000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [selectedId, e2eCodegenTaskId])

  useEffect(() => { setSelectedUnitTestFiles([]) }, [runCodebase])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), notice.tone === 'error' ? 9000 : 6500)
    return () => window.clearTimeout(timer)
  }, [notice])

  const activeRun = runs.some((run) => run.status === 'running' || run.status === 'queued')
  const selectedUnitAnalysis = analysis?.codebases?.[runCodebase] ?? analysis
  const e2eAnalysis = analysis?.codebases?.frontend ?? analysis
  const e2eTestFiles = e2eAnalysis?.e2e_test_files ?? []
  const e2eReady = Boolean(e2eAnalysis?.e2e_script || (e2eAnalysis?.e2e_test_file_count ?? 0) > 0)
  const e2eEligible = Boolean(project && project.source_type !== 'targets' && !(project.backend_root && !project.frontend_root) && (!analysis || !['Swift Package', 'iOS/Xcode'].includes(analysis.framework)))
  const selectedUnitScript = selectedUnitAnalysis?.unit_script ?? project?.unit_script
  const securityBudget = health?.security_max_budget_usd ?? 1
  const projectRunner = project?.runner_id ? runners.find((runner) => runner.id === project.runner_id && !runner.revoked_at) : undefined
  const projectRunnerOnline = Boolean(projectRunner?.last_seen_at && Date.now() - Date.parse(projectRunner.last_seen_at) < 30_000)
  const remoteRunnerMode = supabaseAuthEnabled && !window.autotest
  const securityRuntimeReady = remoteRunnerMode ? Boolean(projectRunnerOnline && projectRunner?.strix_available && projectRunner?.docker_available) : Boolean(health?.strix_available && health?.docker_available)
  const securityKeyReady = remoteRunnerMode ? Boolean(projectRunner?.gemini_configured) : Boolean(aiConfigs.security.configured)
  const securityReady = Boolean(securityKeyReady && securityRuntimeReady)
  const securitySetupState = remoteRunnerMode
    ? !projectRunnerOnline ? 'Connect an online local runner'
      : !projectRunner?.strix_available || !projectRunner?.docker_available ? 'Install Strix and start Docker on the runner'
        : !securityKeyReady ? 'Configure Gemini key from the AutoTest tray menu'
          : `${aiConfigs.security.model} · up to ${securityBudget} per scan`
    : !securityKeyReady ? 'Configure Gemini in App settings'
      : !securityRuntimeReady ? 'Install Strix and start Docker Desktop'
        : `${aiConfigs.security.model} · up to ${securityBudget} per scan`
  const pageRunKind: Run['kind'] | null = activeNav === 'Unit Tests' ? 'unit' : activeNav === 'E2E Tests' ? 'e2e' : activeNav === 'Security Tests' ? 'security' : null
  const pageRunName = activeNav === 'Unit Tests' ? 'unit test' : activeNav === 'E2E Tests' ? 'E2E test' : 'security test'
  const pageRunPlural = activeNav === 'Unit Tests' ? 'unit tests' : activeNav === 'E2E Tests' ? 'E2E tests' : 'security tests'
  const visibleRuns = useMemo(() => pageRunKind ? runs.filter((run) => run.kind === pageRunKind) : activeKind === 'all' ? runs : runs.filter((run) => run.kind === activeKind), [runs, activeKind, pageRunKind])
  const passed = runs.filter((run) => run.status === 'passed').length
  const completed = runs.filter((run) => run.kind !== 'security' && ['passed', 'failed'].includes(run.status))
  const passRate = completed.length ? `${Math.round((passed / completed.length) * 100)}%` : '—'
  const avgDuration = useMemo(() => {
    const durations = runs.filter((run) => run.finished_at).map((run) => (Date.parse(run.finished_at!) - Date.parse(run.started_at)) / 1000).filter(Number.isFinite)
    return durations.length ? `${(durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(1)}s` : '—'
  }, [runs])

  const addProject = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try {
      const added = await api.addProject(projectPath.trim(), localFrontendUrl.trim(), localBackendUrl.trim())
      setProjects((current) => [added, ...current.filter((item) => item.id !== added.id)])
      setSelectedId(added.id)
      setProjectPath('')
      setLocalFrontendUrl('')
      setLocalBackendUrl('')
      setProjectDialog(false)
      setNotice(`Created project ${added.name}`, 'success')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setBusy(false) }
  }

  const addGitHubProject = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try {
      const added = await api.addGitHubProject(githubUrl.trim(), githubFrontendUrl.trim(), githubBackendUrl.trim())
      setProjects((current) => [added, ...current.filter((item) => item.id !== added.id)])
      setSelectedId(added.id)
      setGithubUrl('')
      setGithubFrontendUrl('')
      setGithubBackendUrl('')
      setProjectDialog(false)
      setNotice(`Cloned and connected ${added.name}`, 'success')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setBusy(false) }
  }

  const chooseFolder = async (setter: (path: string) => void) => {
    try {
      const path = await window.autotest?.selectFolder()
      if (path) setter(path)
      else if (!window.autotest) setNotice('Folder picker is available in the installed desktop app.', 'info')
    } catch (error) { setNotice((error as Error).message, 'error') }
  }

  const removeProject = async () => {
    if (!project) return
    setBusy(true)
    try {
      await api.removeProject(project.id)
      await loadProjects()
      setNotice(`Removed ${project.name} from the workspace`, 'success')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setBusy(false) }
  }

  const renameProject = async (event: FormEvent) => {
    event.preventDefault()
    if (!project || !renameDraft.trim()) return
    setRenameBusy(true)
    try {
      const renamed = await api.renameProject(project.id, renameDraft.trim())
      setProjects((current) => current.map((item) => item.id === renamed.id ? renamed : item))
      setRenameDialog(false)
      setNotice(`Project renamed to ${renamed.name}.`, 'success')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setRenameBusy(false) }
  }

  const startRun = async (kind: Run['kind'], confirmSecurityScope = false) => {
    if (!project) { setProjectDialog(true); return }
    if (kind === 'security' && !confirmSecurityScope) { setSecurityDialog(true); return }
    if (kind === 'e2e' && !e2eReady) {
      document.getElementById('e2e-test-generator')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setNotice('Record a browser flow or generate an E2E spec before running Playwright.', 'info')
      return
    }
    setBusy(true)
    try {
      const codebase = kind === 'e2e' ? 'frontend' : kind === 'security' ? 'single' : runCodebase
      const testFiles = kind === 'unit' ? selectedUnitTestFiles : kind === 'e2e' ? selectedE2ETestFiles : []
      const run = await api.startRun(project.id, kind, confirmSecurityScope, codebase, testFiles)
      await loadRuns()
      setNotice(`${kind === 'security' ? 'Security assessment' : kind === 'e2e' ? 'E2E tests' : 'Unit tests'} queued`, 'success')
      setExpandedRun(run.id)
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setBusy(false); setSecurityDialog(false) }
  }

  const cancelRun = async (run: Run) => {
    setCancellingRunId(run.id)
    try { await api.cancelRun(run.id); await loadRuns(); setNotice('Run cancelled', 'success') }
    catch (error) { setNotice((error as Error).message, 'error') }
    finally { setCancellingRunId('') }
  }

  const setupTestScripts = async () => {
    if (!project) return
    setAnalysisBusy(true)
    try {
      const result = await api.setupTestScripts(project.id)
      setAnalysis(result.analysis)
      await loadProjects()
      const added = Object.entries(result.added_scripts).flatMap(([key, value]) => typeof value === 'string' ? [`${key}: ${value}`] : Object.entries(value).map(([name, command]) => `${key} ${name}: ${command}`))
      setNotice(added.length ? `Generated ${added.join(' · ')}` : 'Analysis complete; no safe script changes were needed', 'success')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setAnalysisBusy(false) }
  }

  const generateTemplateTests = async () => {
    if (!project) return
    if (!aiConfigs.unit.configured) {
      setNotice('Set up the unit-test AI provider in App settings before generating default tests.', 'info')
      return
    }
    setTemplateGenerationBusy(true)
    setTemplateGenerationProgress('Gemini is analyzing the source-file index…')
    const saved: string[] = []
    const skipped: string[] = []
    const errors: string[] = []
    try {
      const fresh = await api.analyzeTestTemplates(project.id)
      setAnalysis(fresh)
      const candidates = fresh.template_candidates ?? []
      if (!candidates.length) {
        setTemplateGenerationProgress('')
        setNotice('No matching source files were found for the default test templates. Check the codebase analysis and test runner setup.', 'info')
        return
      }
      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index]
        setTemplateGenerationProgress(`Generating ${index + 1} of ${candidates.length}: ${candidate.title} · ${candidate.codebase}`)
        try {
          const draft = await api.generateUnitTests(project.id, candidate.source_file, candidate.codebase, candidate.template_id)
          if (draft.validation?.status !== 'passed') {
            skipped.push(`${candidate.title} (${candidate.codebase}: the draft could not be checked safely)`)
            continue
          }
          await api.saveGeneratedTest(project.id, draft.file_path, draft.content, draft.codebase ?? candidate.codebase, candidate.template_id, candidate.source_file)
          saved.push(`${candidate.title} → ${draft.file_path}`)
        } catch (error) {
          errors.push(`${candidate.title} (${candidate.codebase}): ${simpleGenerationIssue(error)}`)
        }
      }
      setAnalysis(await api.analyzeProject(project.id))
      const summary = [saved.length ? `Saved ${saved.length}: ${saved.join('; ')}` : '', skipped.length ? `Skipped ${skipped.length}: ${skipped.join('; ')}` : '', errors.length ? `Could not finish: ${errors.join('; ')}` : ''].filter(Boolean).join(' · ')
      setTemplateGenerationProgress(summary || 'No template tests were generated.')
      setNotice(saved.length ? `Generated and saved ${saved.length} validated template test${saved.length === 1 ? '' : 's'}.` : 'Template analysis finished; no validated tests were saved.', errors.length ? 'info' : 'success')
    } catch (error) {
      setTemplateGenerationProgress('')
      setNotice((error as Error).message, 'error')
    } finally {
      setTemplateGenerationBusy(false)
    }
  }

  const generateUnitTests = async () => {
    if (!project || !generationSource.trim()) return
    setGenerationBusy(true)
    setSavedTestConfirmation('')
    try { setGeneratedTest(await api.generateUnitTests(project.id, generationSource.trim(), runCodebase, selectedUnitTemplateId)) }
    catch (error) { setNotice((error as Error).message, 'error') }
    finally { setGenerationBusy(false) }
  }

  const generateE2ETests = async () => {
    if (!project || !e2eBaseUrl.trim() || !e2eUserFlow.trim()) return
    setE2eGenerationBusy(true)
    try { setGeneratedE2eTest(await api.generateE2ETests(project.id, e2eBaseUrl.trim(), e2eUserFlow.trim())) }
    catch (error) { setNotice((error as Error).message, 'error') }
    finally { setE2eGenerationBusy(false) }
  }

  const recordE2EFlow = async () => {
    if (!project || !e2eBaseUrl.trim()) return
    setE2eCodegenBusy(true)
    setE2eCodegenPath('')
    try {
      const result = await api.startE2ECodegen(project.id, e2eBaseUrl.trim())
      if (result.task_id) {
        setE2eCodegenTaskId(result.task_id)
        setE2eCodegenStatus('Waiting for the connected computer to prepare Playwright…')
        setNotice('Playwright setup started on the connected computer. Keep the runner open while dependencies and Chromium are prepared.', 'info')
      } else if (result.file_path) {
        setE2eCodegenPath(result.file_path)
        setNotice(`Playwright recorder opened. Perform the flow, then close its browser and Inspector windows to finish ${result.file_path}.`, 'info')
      } else setNotice('The runner did not start Playwright Codegen. Retry after checking the runner status.', 'error')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setE2eCodegenBusy(false) }
  }

  const checkE2ERecording = async () => {
    if (!project || !e2eCodegenPath) return
    setE2eCodegenCheckBusy(true)
    try {
      const fresh = await api.analyzeProject(project.id)
      setAnalysis(fresh)
      const files = fresh.e2e_test_files ?? []
      const found = files.some((path) => path === e2eCodegenPath || path.endsWith(`/${e2eCodegenPath}`))
      if (found) {
        setE2eCodegenPath('')
        setNotice(`Recorded test detected at ${e2eCodegenPath}. E2E testing is ready to run.`, 'success')
      } else {
        setNotice(`No recorded spec found yet. Finish and close the Playwright Inspector; the file will be saved to ${e2eCodegenPath}.`, 'info')
      }
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setE2eCodegenCheckBusy(false) }
  }

  const saveGeneratedTest = async () => {
    if (!project || !generatedTest) return
    setSavingGeneratedTest(true)
    try {
      const savedCodebase = generatedTest.codebase ?? runCodebase
      await api.saveGeneratedTest(project.id, generatedTest.file_path, generatedTest.content, savedCodebase, generatedTest.template_id, generatedTest.source_file)
      setSavedTestConfirmation(`${generatedTest.file_path} saved successfully. Run unit tests to verify it.`)
      setNotice(`Saved ${generatedTest.file_path}.`, 'success')
      setGeneratedTest(null)
      setAnalysis(await api.analyzeProject(project.id))
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setSavingGeneratedTest(false) }
  }

  const saveGeneratedE2eTest = async () => {
    if (!project || !generatedE2eTest) return
    setE2ESaveBusy(true)
    try {
      const savedPath = generatedE2eTest.file_path
      await api.saveGeneratedTest(project.id, savedPath, generatedE2eTest.content, 'frontend')
      setGeneratedE2eTest(null)
      try {
        const setup = await api.setupTestScripts(project.id)
        setAnalysis(setup.analysis)
        await loadProjects()
        setNotice(setup.analysis.e2e_script ? `Saved ${savedPath}; ${setup.analysis.e2e_script} is ready to run.` : `Saved ${savedPath}. Playwright and Chromium will be set up automatically when you run E2E tests.`, 'success')
      } catch (error) {
        setNotice(`Saved ${savedPath}, but automatic script setup failed: ${(error as Error).message}`, 'error')
        api.analyzeProject(project.id).then(setAnalysis).catch(() => undefined)
      }
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setE2ESaveBusy(false) }
  }

  const explainRun = async (run: Run) => {
    if (!openRouterConfigured) {
      setNotice('AI explanations are not set up yet. Ask the workspace owner to configure OpenRouter in the server environment.', 'info')
      return
    }
    setAiBusyRun(run.id)
    try {
      const rawOutput = run.output || run.error || 'No output was captured for this run.'
      const output = rawOutput.length > 14000 ? `[Earlier output omitted; showing the last 14,000 characters.]\n${rawOutput.slice(-14000)}` : rawOutput
      const result = await api.explain({ command: run.command, output, status: run.status })
      const explanation = explanationText(result.explanation)
      if (!explanation) throw new Error('The AI service returned no explanation. Try again in a moment.')
      setAiAnswer((current) => ({ ...current, [run.id]: explanation }))
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setAiBusyRun('') }
  }

  const repairFailedTest = async (run: Run, target: { filePath: string; codebase: 'frontend' | 'backend' | 'single' }) => {
    if (!project || !aiConfigs.unit.configured) {
      setNotice('Set up the unit-test AI provider in App settings before repairing a test file.', 'info')
      return
    }
    setRepairingRunId(run.id)
    setRepairDraft(null)
    try {
      const output = `${run.error ?? ''}\n${run.output ?? ''}`.slice(-14000)
      const draft = await api.repairUnitTest(project.id, target.filePath, target.codebase, output)
      setRepairDraft({ ...draft, runId: run.id, projectId: project.id })
      setNotice(`Review the suggested changes to ${draft.file_path}. No project file has been changed yet.`, 'info')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setRepairingRunId('') }
  }

  const applyRepair = async () => {
    if (!repairDraft || project?.id !== repairDraft.projectId) return
    setSavingRepair(true)
    try {
      await api.saveRepairedUnitTest(repairDraft.projectId, repairDraft.file_path, repairDraft.content, repairDraft.codebase ?? 'single', repairDraft.original_sha256)
      setNotice(`Updated ${repairDraft.file_path}. Only this test file was changed; run the unit tests again to verify it.`, 'success')
      setRepairDraft(null)
      setAnalysis(await api.analyzeProject(repairDraft.projectId))
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setSavingRepair(false) }
  }

  const openSettings = async () => {
    setSettingsDialog(true)
    setSettingsBusy(true)
    try {
      const [gemini, openRouter, unit, e2e, security] = await Promise.all([api.geminiSettings(), api.openRouterSettings(), api.aiSettings('unit'), api.aiSettings('e2e'), api.aiSettings('security')])
      setGeminiConfigured(gemini.configured)
      setOpenRouterConfigured(openRouter.configured)
      setAIConfigs({ unit, e2e, security })
      if (supabaseAuthEnabled) setRunners(await api.runners())
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setSettingsBusy(false) }
  }

  const createRunnerPairingCode = async () => {
    if (pairingRequestInFlight.current) return
    pairingRequestInFlight.current = true
    setPairingBusy(true)
    try {
      const result = await api.createRunnerPairingCode()
      setPairingCode(result.pairing_code)
      setPairingExpiry(result.expires_at)
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { pairingRequestInFlight.current = false; setPairingBusy(false) }
  }

  useEffect(() => {
    if (!projectDialog) { pairingAutoAttempted.current = false; return }
    if (!supabaseAuthEnabled || window.autotest || !webSession || pairingBusy || pairingRequestInFlight.current || pairingAutoAttempted.current) return
    const codeExpired = !pairingCode || !pairingExpiry || Date.parse(pairingExpiry) <= Date.now() + 15_000
    if (codeExpired) { pairingAutoAttempted.current = true; void createRunnerPairingCode() }
  }, [projectDialog, webSession, pairingBusy, pairingCode, pairingExpiry])

  const addProjectFromRunner = async (runnerId: string, mode: 'single' | 'split') => {
    setProjectSelecting({ runnerId, mode })
    try {
      const result = await api.selectRunnerProject(runnerId, mode)
      if (result.cancelled || !result.project) { setNotice('Folder selection cancelled; no project was added.', 'info'); return }
      const added = result.project
      setProjects((current) => [added, ...current.filter((item) => item.id !== added.id)])
      setSelectedId(added.id)
      setProjectDialog(false)
      setNotice(`Connected ${added.name}`, 'success')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setProjectSelecting(null) }
  }

  const revokeRunner = async (runnerId: string) => {
    setRevokingRunnerId(runnerId)
    try { await api.revokeRunner(runnerId); setRunners(await api.runners()) }
    catch (error) { setNotice((error as Error).message, 'error') }
    finally { setRevokingRunnerId('') }
  }

  const updateAIConfig = (kind: AIKind, update: Partial<AIProviderSettings>) => {
    setAIConfigs((current) => ({ ...current, [kind]: { ...current[kind], ...update } }))
  }

  const saveAIConfig = async (kind: AIKind) => {
    const config = aiConfigs[kind]
    setSettingsBusy(true)
    try {
      const saved = await api.saveAISettings(kind, { provider: config.provider, model: config.model, base_url: config.base_url })
      setAIConfigs((current) => ({ ...current, [kind]: saved }))
      setNotice(`${kind.toUpperCase()} AI settings saved on this computer.`, 'success')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setSettingsBusy(false) }
  }

  const exportRunReport = async () => {
    if (!project) return
    setReportBusy(true)
    try {
      const report = buildRunReport(project, visibleRuns)
      if (window.autotest) {
        const file = await window.autotest.saveRunReport(report, `${safeFileName(project.name)}-test-report.pdf`)
        if (file) setNotice(`Saved test report: ${file}`, 'success')
      } else {
        const reportWindow = window.open('', '_blank')
        if (!reportWindow) {
          setNotice('Allow pop-ups for AutoTest AI, then try downloading the PDF report again.', 'info')
          return
        }
        reportWindow.document.open()
        reportWindow.document.write(report)
        reportWindow.document.close()
        window.setTimeout(() => {
          reportWindow.focus()
          reportWindow.print()
          setNotice('In the print dialog, choose “Save as PDF” to download the report.', 'info')
        }, 300)
      }
    } catch (error) { setNotice(`Could not create PDF report: ${(error as Error).message}`, 'error') }
    finally { setReportBusy(false) }
  }

  const handleSignOut = async () => {
    setSignOutBusy(true)
    try { await signOut() }
    finally { setWebSession(null); setSignOutBusy(false); setSettingsDialog(false) }
  }

  if (supabaseAuthEnabled && !authReady) return <main className="workspace-auth-loading"><LoadingIndicator label="Loading your workspace…"/></main>
  if (supabaseAuthRequired && !supabaseAuthEnabled) return <main className="workspace-auth-screen"><section className="workspace-auth-card"><div className="modal-kicker">WORKSPACE SIGN-IN UNAVAILABLE</div><h1>Supabase needs configuration</h1><p>Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> in the hosted frontend, then redeploy. Team access is disabled until Supabase is configured.</p></section></main>
  if (supabaseAuthEnabled && !webSession) return <WorkspaceLogin onAuthenticated={setWebSession}/>
  if (workspaceLoading) return <main className="workspace-auth-loading"><LoadingIndicator label="Loading your workspace…"/></main>

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Command size={19} strokeWidth={2.3} /></div><span>AutoTest<span className="brand-ai"> AI</span></span></div>
      <div className="workspace-select"><div className="workspace-avatar">P</div><span className="workspace-text"><b>Local workspace</b><small>Runs stay on this machine</small></span></div>
      <div className="side-label">PROJECT</div>
      <div className={`project-picker${projectDropdownOpen ? ' is-open' : ''}`} ref={projectPickerRef}>
        <FolderGit2 size={16} className="project-picker-icon"/>
        <button ref={projectPickerTriggerRef} type="button" className="project-picker-trigger" aria-haspopup="menu" aria-expanded={projectDropdownOpen} onClick={() => setProjectDropdownOpen((open) => !open)}>
          <span>{project?.name ?? 'Choose a project'}</span>
          <ChevronDown size={15} aria-hidden="true"/>
        </button>
        {projectDropdownOpen && <div className="project-picker-menu" role="menu" aria-label="Select a project">
          <div className="project-picker-menu-heading">YOUR PROJECTS</div>
          {projects.map((item) => <button key={item.id} type="button" role="menuitemradio" aria-checked={selectedId === item.id} className={`project-picker-option${selectedId === item.id ? ' selected' : ''}`} title={item.root} onClick={() => { setSelectedId(item.id); setProjectDropdownOpen(false) }}>
            <span className="project-picker-option-icon"><FolderGit2 size={14}/></span>
            <span className="project-picker-option-copy"><b>{item.name}</b><small>{item.manager} · {item.root}</small></span>
            {selectedId === item.id && <Check size={15} className="project-picker-check"/>}
          </button>)}
          {projects.length === 0 && <p className="project-picker-empty">No projects connected yet.</p>}
          <div className="project-picker-menu-footer"><button type="button" onClick={() => { setProjectDropdownOpen(false); setProjectDialog(true) }}><Plus size={14}/> Connect a project</button></div>
        </div>}
      </div>
      <button className="add-project-side" onClick={() => setProjectDialog(true)}><Plus size={14}/> Connect project</button>
      <div className="side-label nav-label">WORKSPACE</div>
      <nav className="primary-navigation">
        <button className={`nav-item ${activeNav === 'Dashboard' ? 'selected' : ''}`} onClick={() => setActiveNav('Dashboard')}><Gauge size={17} strokeWidth={1.8}/><span>Dashboard</span></button>
      </nav>
      <div className="side-label nav-label">TEST SUITES</div>
      <nav className="suite-navigation">
        {[{ label: 'Unit Tests', kind: 'unit' as const, icon: FlaskConical }, { label: 'E2E Tests', kind: 'e2e' as const, icon: Activity }, { label: 'Security Tests', kind: 'security' as const, icon: Shield }].map(({ label, kind, icon: Icon }) => <button key={label} className={`nav-item ${activeNav === label ? 'selected' : ''}`} onClick={() => setActiveNav(label)}><Icon size={17} strokeWidth={1.8}/><span>{label}</span><em>{runs.filter((run) => run.kind === kind).length}</em></button>)}
      </nav>
      <div className="side-label nav-label">TOOLS</div>
      <nav><button className={`nav-item ${aiDialog ? 'selected' : ''}`} onClick={() => { setActiveNav('Dashboard'); setAiDialog(true) }}><Sparkles size={17} strokeWidth={1.8}/><span>AI assistant</span><small>Nemotron</small></button><button className="nav-item" onClick={removeProject} disabled={!project || busy}><Settings2 size={17}/>{busy ? <LoadingIndicator label="Working…" compact/> : <span>Remove project</span>}</button></nav>
      <div className="sidebar-bottom"><div className="usage-card"><div className="usage-title"><Activity size={14}/><b>Local runner</b><span>{health?.status === 'ok' ? 'Ready' : 'Offline'}</span></div><div className="usage-track"><span style={{ width: health?.status === 'ok' ? '100%' : '15%' }}/></div><small>SQLite · {health?.database ?? 'local data'}</small></div><button className="profile" onClick={openSettings}><div className="profile-avatar"><Settings2 size={15}/></div><span><b>App settings</b><small>AI provider keys and configuration</small></span></button></div>
    </aside>

    <main className="main-content">
      <header className="topbar"><div className="breadcrumbs"><span>Projects</span><ChevronRight size={14}/><b>{project?.name ?? 'Connect a project'}</b></div><div className="top-actions"><span className={`connection-label ${(remoteRunnerMode ? projectRunnerOnline : health?.status === 'ok') ? 'online' : ''}`}><i/>{remoteRunnerMode ? (projectRunnerOnline ? 'Local runner online' : 'Local runner offline') : (health?.status === 'ok' ? 'Local runner ready' : 'Runner offline')}</span><div className="top-divider"/><button className="help-link" onClick={openSettings}><CircleHelp size={16}/> Settings</button></div></header>
      <div className="page-content">
        <div className="page-heading"><div><div className="eyebrow"><span className={`live-dot ${(remoteRunnerMode ? projectRunnerOnline : health?.status === 'ok') ? '' : 'offline'}`}/>{project ? (remoteRunnerMode ? (projectRunnerOnline ? 'PROJECT RUNNER ONLINE' : 'PROJECT RUNNER OFFLINE') : 'CONNECTED LOCAL PROJECT') : (remoteRunnerMode ? 'TEAM TEST WORKSPACE' : 'LOCAL TEST WORKSPACE')}</div><h1>{project ? (activeNav === 'Dashboard' ? project.name : `${activeNav} · ${project.name}`) : 'Connect a project'}{project && <button type="button" className="rename-project-button" aria-label="Rename project" title="Rename project" onClick={() => { setRenameDraft(project.name); setRenameDialog(true) }}><Pencil size={16}/></button>}</h1><p>{project ? activeNav === 'Dashboard' ? 'Overview of test health, suites, and recent activity.' : activeNav === 'Unit Tests' ? 'Generate, run, and review unit tests for this project.' : activeNav === 'E2E Tests' ? 'Record, generate, and run browser tests for this project.' : 'Run and review security assessments for this project.' : 'Connect a JavaScript, React Native, or Swift project folder to get started.'}</p></div>{activeNav === 'Unit Tests' ? <button className="primary-button" disabled={!project || activeRun || busy || !selectedUnitScript || (remoteRunnerMode && !projectRunnerOnline)} onClick={() => startRun('unit')}>{busy ? <LoadingIndicator label="Starting…" compact/> : <><Play size={15} fill="currentColor"/> Run unit tests</>}</button> : activeNav === 'E2E Tests' && e2eReady ? <button className="primary-button" disabled={!project || activeRun || busy || !e2eEligible || (remoteRunnerMode && !projectRunnerOnline)} onClick={() => startRun('e2e')}>{busy ? <LoadingIndicator label="Starting…" compact/> : <><Play size={15} fill="currentColor"/> Run E2E tests</>}</button> : null}</div>

        {project ? <>
          <div className="project-banner"><div className="project-info"><div className="repo-icon"><TerminalSquare size={21}/></div><div><div className="project-name">{project.name} <span className="branch-pill"><FolderGit2 size={12}/> {project.manager}</span></div><div className="project-path">{project.root} <span className="path-dot">·</span> {project.scripts.length} test scripts discovered</div></div></div><div className="banner-divider"/><div className="runtime-info"><span className={`runtime-light ${(remoteRunnerMode ? projectRunnerOnline : health?.status === 'ok') ? '' : 'offline'}`}/><span>{remoteRunnerMode ? (projectRunnerOnline ? `Runner online · ${projectRunner?.os_name ?? 'device'}` : 'Runner offline') : (health?.status === 'ok' ? 'Local runner ready' : 'Runner starting')}</span><span className="runtime-divider">·</span><span>{aiConfigs.e2e.configured ? 'E2E AI ready' : 'E2E provider needed'}</span></div><button className="banner-action" onClick={() => setProjectDialog(true)}><Plus size={17}/></button></div>
          {projectAnalysisLoading && <div className="inline-loading"><LoadingIndicator label="Analyzing the connected project…"/></div>}
          {activeNav === 'Unit Tests' && analysis && <section className="analysis-panel"><div className="analysis-icon"><Sparkles size={17}/></div><div className="analysis-content"><div className="analysis-title">Codebase test analysis <span>{analysis.framework}</span></div><p>Found {analysis.source_file_count} source files · {analysis.unit_test_file_count} unit test files · {analysis.e2e_test_file_count} E2E test files</p>{analysis.codebases && Object.entries(analysis.codebases).map(([name, item]) => item && <div className="analysis-detections" key={name}><span>{name === 'frontend' ? 'Frontend' : 'Backend'}: <b>{item.source_file_count} source · {item.unit_test_file_count} unit tests · {item.e2e_test_file_count} E2E tests</b></span><span>Runner: <b>{item.unit_runner ?? 'not detected'}</b></span></div>)}<div className="analysis-detections"><span>Platforms: <b>{analysis.platforms.join(' + ')}</b></span><span>Unit runner: <b>{analysis.unit_runner ?? 'not detected'}</b></span></div><div className="analysis-detections"><span>E2E runner: <b>{analysis.e2e_runner ?? 'not detected'}</b></span></div>{analysis.native_test_setup && <small className="analysis-warning">Native iOS testing: {analysis.native_test_setup}. A registered React Native JavaScript test script can still run separately.</small>}{analysis.unit_test_file_count === 0 && <small className="analysis-warning">No unit tests were found in the primary codebase. Add test files before expecting meaningful pass/fail results.</small>}{analysis.missing_e2e_script && !analysis.playwright_installed && <small className="analysis-warning">No Playwright setup detected yet. Use <b>Record browser flow</b> to install Playwright and Chromium and create the first spec automatically.</small>}{analysis.template_candidates?.length ? <><small>{analysis.template_candidates.length} default test template{analysis.template_candidates.length === 1 ? '' : 's'} match detected source files. {analysis.applied_test_templates?.length ?? 0} previously saved templates are already covered.</small><div className="analysis-detections">{analysis.template_candidates.map((candidate) => <span key={`${candidate.codebase}:${candidate.template_id}`}>{candidate.title} · {candidate.codebase} · <code>{candidate.source_file}</code></span>)}</div></> : <small>No default-template source matches detected yet. The login, OTP, API, and service templates are matched from source file names.</small>}{templateGenerationProgress && <small role="status" className="analysis-warning">{templateGenerationProgress}</small>}</div><div className="analysis-actions">{(analysis.missing_unit_script || Object.values(analysis.codebases ?? {}).some((item) => item?.missing_unit_script) || (analysis.missing_e2e_script && analysis.playwright_installed)) && <button className="setup-tests-button" disabled={analysisBusy || templateGenerationBusy} onClick={setupTestScripts}>{analysisBusy ? <LoadingIndicator label="Setting up scripts…" compact/> : <>Set up test scripts <ArrowRight size={14}/></>}</button>}<button className="setup-tests-button" disabled={templateGenerationBusy || analysisBusy || !aiConfigs.unit.configured} onClick={generateTemplateTests}>{templateGenerationBusy ? <LoadingIndicator label={templateGenerationProgress || 'Generating template tests…'} compact/> : <>Analyze &amp; generate default tests <ArrowRight size={14}/></>}</button></div></section>}
          {project.source_type !== 'targets' && analysis && <div className="page-generators">
            {activeNav === 'Unit Tests' && <section className="test-generator"><div><b><Sparkles size={14}/> Generate unit tests with {aiConfigs.unit.model}</b><small>Choose a reusable test template and the source file it should cover. Review, save, and run the generated script once; it will then remain in the project.</small></div>{project.frontend_root && project.backend_root && <div className="codebase-selector"><label htmlFor="unit-codebase">Unit test codebase · generation and runs</label><select id="unit-codebase" value={runCodebase} onChange={(event) => { setRunCodebase(event.target.value as 'frontend' | 'backend'); setGenerationSource(''); setGeneratedTest(null) }}><option value="frontend">Frontend · {project.frontend_root}</option><option value="backend">Backend · {project.backend_root}</option></select></div>}<div className="unit-template-picker"><label htmlFor="unit-test-template">Reusable test template</label><select id="unit-test-template" value={selectedUnitTemplateId} disabled={generationBusy || unitTestTemplates.length === 0} onChange={(event) => { setSelectedUnitTemplateId(event.target.value); setGeneratedTest(null) }}><option value="">General unit test (no template)</option>{unitTestTemplates.map((template) => <option key={template.id} value={template.id}>{template.title}</option>)}</select>{selectedUnitTemplate && <small>{selectedUnitTemplate.description} Only behavior implemented in the selected source will be tested.</small>}</div><div className="generator-controls"><div className="source-file-picker"><input aria-label="Source file path" role="combobox" aria-autocomplete="list" aria-expanded={sourceDropdownOpen && matchingGenerationSources.length > 0} aria-controls="unit-source-options" placeholder="Choose a detected source file or enter its relative path" value={generationSource} onFocus={() => setSourceDropdownOpen(true)} onBlur={() => window.setTimeout(() => setSourceDropdownOpen(false), 120)} onKeyDown={(event) => { if (event.key === 'Escape') setSourceDropdownOpen(false); if (event.key === 'ArrowDown') setSourceDropdownOpen(true) }} onChange={(event) => { setGenerationSource(event.target.value); setSourceDropdownOpen(true) }}/>{sourceDropdownOpen && matchingGenerationSources.length > 0 && <div className="source-file-options" id="unit-source-options" role="listbox" aria-label="Detected source files">{matchingGenerationSources.map((path) => <button type="button" role="option" aria-selected={generationSource === path} key={path} title={path} onMouseDown={(event) => event.preventDefault()} onClick={() => { setGenerationSource(path); setSourceDropdownOpen(false) }}>{path}</button>)}</div>}</div><button className="secondary-button" disabled={generationBusy || !generationSource.trim() || !aiConfigs.unit.configured} onClick={generateUnitTests}>{generationBusy ? <LoadingIndicator label="Generating and validating…" compact/> : !aiConfigs.unit.configured ? 'Set up unit-test provider' : 'Generate and validate'}</button></div><div className="unit-helper-files"><b>Helper files detected</b>{unitHelperFiles.length ? <ul>{unitHelperFiles.map((path) => <li key={path}><code>{path}</code></li>)}</ul> : <span>No helper files detected.</span>}</div>{savedTestConfirmation && <div role="status" className="saved-test-confirmation">{savedTestConfirmation}</div>}<small className="ai-data-note">Only the selected source and listed helper files, if any, plus compact test settings are sent to Gemini. {!aiConfigs.unit.configured && <button className="text-button" onClick={openSettings}>Configure unit-test provider</button>}</small>{generatedTest && <div className="generated-preview"><div className="generated-preview-head"><b>{generatedTest.codebase} · {generatedTest.template_id ? `${unitTestTemplates.find((template) => template.id === generatedTest.template_id)?.title ?? 'Reusable template'} · ` : ''}{generatedTest.file_path}</b><span>{generatedTest.model}</span></div><pre>{generatedTest.content}</pre>{generatedTest.validation && <div className={"generated-validation " + generatedTest.validation.status} role="status"><b>{generatedTest.validation.validator}</b><span>{generatedTest.validation.message}</span></div>}<div className="generated-preview-actions"><button className="secondary-button" onClick={() => setGeneratedTest(null)}>Discard</button><button className="primary-button" disabled={savingGeneratedTest} onClick={saveGeneratedTest}>{savingGeneratedTest ? <LoadingIndicator label="Saving…" compact/> : generatedTest.validation?.status === 'passed' ? 'Approve and save test' : 'Save unvalidated draft'}</button></div></div>}</section>}
            {activeNav === 'E2E Tests' && <section className="test-generator" id="e2e-test-generator">
              <div><b><Sparkles size={14}/> Playwright E2E tests</b><small>Enter the running app URL, then record a browser flow or ask AI to draft a test. Recording runs on the connected computer and does not need an AI key.</small></div>
              <div className="generator-controls"><input aria-label="Application URL for E2E test" type="url" placeholder="http://localhost:3000" value={e2eBaseUrl} onChange={(event) => setE2eBaseUrl(event.target.value)}/></div>
              <div className="generator-controls e2e-generate-controls"><button className="secondary-button" disabled={e2eCodegenBusy || !!e2eCodegenTaskId || !e2eBaseUrl.trim() || !e2eEligible || (remoteRunnerMode ? !projectRunnerOnline : health?.status !== 'ok')} onClick={recordE2EFlow}>{e2eCodegenBusy || e2eCodegenTaskId ? <LoadingIndicator label={e2eCodegenStatus || 'Preparing Playwright…'} compact/> : 'Record browser flow'}</button>{e2eCodegenPath && <button className="text-button" disabled={e2eCodegenCheckBusy} onClick={checkE2ERecording}>{e2eCodegenCheckBusy ? <LoadingIndicator label="Checking…" compact/> : 'Check recording'}</button>}</div>
              {e2eCodegenTaskId && <div className="e2e-recording-status" role="status"><b>{e2eCodegenStatus || 'Preparing Playwright…'}</b><span>Keep the runner open. First-time dependency and browser installation can take a few minutes.</span></div>}
              {e2eCodegenPath && <div className="e2e-recording-status" role="status"><b>Recording started</b><span>Perform your flow in the Playwright browser. Close the browser and Inspector to finish; then check that the spec was saved at <code>{e2eCodegenPath}</code>. Codegen records typed values in the file, so use test credentials and review the script before sharing it.</span></div>}
              <div className="e2e-ai-divider"><span>or generate from a written journey</span></div>
              <div><b className="e2e-ai-title"><Sparkles size={14}/> Generate E2E tests with {aiConfigs.e2e.model}</b><small>Describe the expected browser journey. Review the draft before saving it.</small></div>
              <textarea className="e2e-flow-input" aria-label="E2E user journey" placeholder="Example: Open the sign-in page, enter a valid username and password, submit, and verify the projects dashboard appears." value={e2eUserFlow} onChange={(event) => setE2eUserFlow(event.target.value)}/>
              <div className="generator-controls e2e-generate-controls"><button className="secondary-button" disabled={e2eGenerationBusy || !e2eBaseUrl.trim() || e2eUserFlow.trim().length < 10 || !aiConfigs.e2e.configured} onClick={generateE2ETests}>{e2eGenerationBusy ? <LoadingIndicator label="Generating…" compact/> : !aiConfigs.e2e.configured ? 'Set up E2E provider' : 'Generate E2E test'}</button>{!aiConfigs.e2e.configured && <button className="text-button" onClick={openSettings}>Configure E2E provider</button>}</div>
              <small className="ai-data-note">AI generation sends the journey and selected page/route source files to the configured provider. Check its terms before sending private code. Test only apps you own or are authorized to test.</small>
              {generatedE2eTest && <div className="generated-preview"><div className="generated-preview-head"><b>{generatedE2eTest.file_path}</b><span>{generatedE2eTest.model}</span></div><pre>{generatedE2eTest.content}</pre><div className="generated-preview-actions"><button className="secondary-button" onClick={() => setGeneratedE2eTest(null)}>Discard</button><button className="primary-button" disabled={e2eSaveBusy} onClick={saveGeneratedE2eTest}>{e2eSaveBusy ? <LoadingIndicator label="Saving and setting up…" compact/> : 'Approve and save E2E test'}</button></div></div>}
            </section>}
          </div>}
          {activeNav === 'Dashboard' && <>
            <section className="metrics-grid"><Metric icon={<Check size={17}/>} label="Pass rate" value={passRate} change={`${passed} passed`} note={`${completed.length} completed runs`} tone="green" chart="pass"/><Metric icon={<Clock3 size={17}/>} label="Average runtime" value={avgDuration} change={`${runs.length} total`} note="for this project" tone="blue" chart="time"/><Metric icon={<Sparkles size={17}/>} label="Unit-test draft model" value={aiConfigs.unit.configured ? 'Ready' : 'Setup'} change={aiConfigs.unit.model} note="Unit-test drafts" tone="orange" chart="security"/></section>
            <section className="test-cards-section"><div className="section-heading"><div><h2>Run a test suite</h2><p>Choose a test type to open its page and run it.</p></div></div><div className="test-cards">
              <TestCard icon={<FlaskConical size={18}/>} tone="purple" title="Unit tests" tag="UNIT" detail="Generate, choose files, and run unit tests." meta={selectedUnitScript ? `${selectedUnitAnalysis?.package_manager ?? project.manager} · ${selectedUnitScript}` : 'Test script setup required'} disabled={false} actionLabel="Open" onRun={() => setActiveNav('Unit Tests')}/>
              <TestCard icon={<Activity size={18}/>} tone="blue" title="E2E tests" tag="PLAYWRIGHT" detail="Record browser journeys, generate specs, and run them." meta={!e2eEligible ? 'Connect a frontend or app folder' : e2eReady ? `${e2eAnalysis?.e2e_test_file_count ?? 0} specs ready` : 'Setup required'} disabled={false} actionLabel="Open" onRun={() => setActiveNav('E2E Tests')}/>
              <TestCard icon={<LockKeyhole size={18}/>} tone="orange" title="Security tests" tag={securityReady ? 'READY' : 'SETUP'} detail="Strix scans locally and sends model requests directly to Gemini." meta={securitySetupState} disabled={false} actionLabel="Open" onRun={() => setActiveNav('Security Tests')}/>
            </div></section>
          </>}
          {activeNav === 'Unit Tests' && <section className="test-cards-section suite-page-section"><div className="section-heading"><div><h2>Run unit tests</h2><p>Run the test script for the selected codebase and review its results.</p></div></div>{(selectedUnitAnalysis?.unit_test_files?.length ?? 0) > 0 && selectedUnitAnalysis?.package_manager !== 'swiftpm' && selectedUnitAnalysis?.package_manager !== 'xcode' && <details className="unit-file-selection"><summary>Select specific unit test files <span>{selectedUnitTestFiles.length ? `${selectedUnitTestFiles.length} selected` : 'All files will run'}</span></summary><p>Choose files to run only those tests. Leave all unchecked to run the full unit-test suite.</p><div className="unit-file-list">{selectedUnitAnalysis!.unit_test_files.map((path) => <label key={path}><input type="checkbox" checked={selectedUnitTestFiles.includes(path)} onChange={(event) => setSelectedUnitTestFiles((current) => event.target.checked ? [...current, path] : current.filter((file) => file !== path))}/><code title={path}>{path}</code></label>)}</div><button type="button" className="text-button" onClick={() => setSelectedUnitTestFiles([])}>Clear selection (run all)</button></details>}<div className="test-cards"><TestCard icon={<FlaskConical size={18}/>} tone="purple" title="Unit tests" tag="UNIT" detail="Runs the discovered script in the selected codebase." meta={selectedUnitScript ? `${selectedUnitAnalysis?.package_manager ?? project.manager} run ${selectedUnitScript}` : 'Add test:unit or test script'} disabled={!selectedUnitScript || activeRun || busy} busy={busy} actionLabel={selectedUnitTestFiles.length ? `Run ${selectedUnitTestFiles.length} selected` : 'Run unit tests'} onRun={() => startRun('unit')}/></div></section>}
          {activeNav === 'E2E Tests' && <section className="test-cards-section suite-page-section"><div className="section-heading"><div><h2>Run E2E tests</h2><p>Run browser tests against the connected frontend.</p></div></div>{e2eTestFiles.length > 0 && <details className="unit-file-selection e2e-file-selection"><summary>Select specific E2E test files <span>{selectedE2ETestFiles.length ? `${selectedE2ETestFiles.length} selected` : 'All files will run'}</span></summary><p>Choose Playwright spec files to run only those tests. Leave all unchecked to run the full E2E suite.</p><div className="unit-file-list">{e2eTestFiles.map((path) => <label key={path}><input type="checkbox" checked={selectedE2ETestFiles.includes(path)} onChange={(event) => setSelectedE2ETestFiles((current) => event.target.checked ? [...current, path] : current.filter((file) => file !== path))}/><code title={path}>{path}</code></label>)}</div><button type="button" className="text-button" onClick={() => setSelectedE2ETestFiles([])}>Clear selection (run all)</button></details>}<div className="test-cards"><TestCard icon={<Activity size={18}/>} tone="blue" title="E2E tests" tag="PLAYWRIGHT" detail="Runs browser specs on the connected computer. First use installs Playwright and Chromium automatically." meta={!e2eEligible ? 'Connect a frontend or app folder' : e2eAnalysis?.e2e_script ? `${e2eAnalysis.package_manager} run ${e2eAnalysis.e2e_script}` : e2eReady ? `${e2eAnalysis?.e2e_test_file_count} Playwright specs ready` : 'Record a browser flow to create the first spec'} disabled={!e2eEligible || !analysis || activeRun || busy || (remoteRunnerMode ? !projectRunnerOnline : health?.status !== 'ok')} busy={busy} actionLabel={e2eReady ? (selectedE2ETestFiles.length ? `Run ${selectedE2ETestFiles.length} selected` : 'Run E2E tests') : 'Record a flow'} onRun={() => { if (e2eReady) void startRun('e2e'); else { document.getElementById('e2e-test-generator')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); setNotice('Enter your app URL and record a browser flow to create the first E2E spec.', 'info') } }}/></div></section>}
          {activeNav === 'Security Tests' && <section className="test-cards-section suite-page-section"><div className="section-heading"><div><h2>Run security tests</h2><p>Scan the connected project in the scoped Docker sandbox.</p></div></div><div className="test-cards"><TestCard icon={<LockKeyhole size={18}/>} tone="orange" title="Security assessment" tag={securityReady ? 'READY' : 'SETUP'} detail="Strix runs on the connected computer and sends model requests directly to Gemini." meta={securitySetupState} disabled={busy || activeRun} busy={busy} actionLabel={remoteRunnerMode && !projectRunnerOnline ? 'Connect runner' : !securityRuntimeReady ? 'Review setup' : !securityKeyReady ? (remoteRunnerMode ? 'Set up Gemini key' : 'Configure') : 'Run security scan'} onRun={() => { if (remoteRunnerMode && !projectRunnerOnline) setNotice('Start AutoTest AI on the project computer and wait for its runner to come online.', 'info'); else if (!securityRuntimeReady) setNotice(remoteRunnerMode ? 'The connected computer needs Strix installed and Docker running.' : 'Security scans need Strix and a running Docker Desktop.', 'info'); else if (!securityKeyReady) { if (remoteRunnerMode) setNotice('Open the AutoTest AI tray menu and choose “Configure Gemini key for security scans”.', 'info'); else void openSettings() } else setSecurityDialog(true) }}/></div></section>}
          <section className="runs-section"><div className="section-heading runs-heading"><div><h2>{activeNav === 'Dashboard' ? 'Recent activity' : `Recent ${pageRunName} activity`}</h2><p>{activeNav === 'Dashboard' ? 'The latest results from every test type.' : `Only ${pageRunName} results for this project.`}</p></div><div className="run-actions"><button className="secondary-button" disabled={!runs.length || reportBusy} onClick={exportRunReport}>{reportBusy ? <LoadingIndicator label="Preparing PDF…" compact/> : window.autotest ? 'Export PDF report' : 'Download PDF report'}</button><button className="icon-button more-runs" onClick={() => loadRuns()} aria-label="Refresh runs"><MoreHorizontal size={19}/></button></div></div>
            {activeNav === 'Dashboard' && <div className="run-filters">{(['all', 'unit', 'e2e', 'security'] as const).map((kind) => <button key={kind} className={activeKind === kind ? 'filter-active' : ''} onClick={() => setActiveKind(kind)}>{kind === 'all' ? 'All runs' : kind === 'e2e' ? 'E2E' : kind === 'security' ? 'Security' : 'Unit'}</button>)}</div>}
            <div className="run-table"><div className="table-head"><span>RUN</span><span>TYPE</span><span>STATUS</span><span>STARTED</span><span/></div>
              {visibleRuns.length ? visibleRuns.map((run) => {
                const isExpanded = expandedRun === run.id
                const outputId = `run-output-${run.id}`
                const repairTarget = failedUnitTestTarget(run, project, analysis)
                const runFiles = run.kind === 'unit' ? unitTestFilesForRun(run) : []
                const runSources = run.kind === 'unit' ? unitSourceFilesForRun(run, analysis) : { files: [], fromCoverage: false }
                const runTestAreas = run.kind === 'unit' ? unitTestAreasForRun(run, runFiles) : []
                const toggleRun = () => setExpandedRun((current) => current === run.id ? '' : run.id)
                return <div className="run-row-wrap" key={run.id}><div className="run-row" role="button" tabIndex={0} aria-expanded={isExpanded} aria-controls={outputId} onClick={toggleRun} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleRun() } }}><div className="run-title"><div className={`run-icon ${run.kind}`}><RunIcon kind={run.kind}/></div><div><b>{run.kind === 'unit' ? 'Unit tests' : run.kind === 'e2e' ? 'E2E tests' : 'Security assessment'}</b><small>{run.command}</small></div></div><span className={`type-label ${run.kind}`}>{run.kind.toUpperCase()}</span><span><Status status={run.status}/></span><span className="time-label">{new Date(run.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span><span className="row-arrow" aria-hidden="true"><ArrowUpRight size={16}/></span></div>{isExpanded && <div className="run-output" id={outputId}><div className="output-bar"><span>RUN OUTPUT</span>{run.exit_code !== null && <b>Exit code {run.exit_code}</b>}{['queued', 'running'].includes(run.status) && <button disabled={cancellingRunId === run.id} onClick={() => cancelRun(run)}>{cancellingRunId === run.id ? <LoadingIndicator label="Cancelling…" compact/> : 'Cancel run'}</button>}{run.status === 'failed' && <button className="ai-explain" disabled={!!aiBusyRun} title={openRouterConfigured ? 'Ask Nemotron to explain this failed run' : 'Ask the workspace owner to configure OpenRouter first'} onClick={() => explainRun(run)}><Sparkles size={12}/>{aiBusyRun === run.id ? <LoadingIndicator label="Asking Nemotron…" compact/> : 'Explain with AI'}</button>}{repairTarget && <button className="repair-unit-test" disabled={Boolean(repairingRunId) || !aiConfigs.unit.configured} title={`AI will update only ${repairTarget.filePath}`} onClick={() => void repairFailedTest(run, repairTarget)}><Sparkles size={12}/>{repairingRunId === run.id ? <LoadingIndicator label="Preparing test-only fix…" compact/> : 'Fix test file with AI'}</button>}</div>{run.error && <p className="run-error">{run.error}</p>}{run.kind === 'unit' && <><details className="run-test-files" open={runFiles.length > 0 && runFiles.length <= 6}><summary>Unit test files run ({runFiles.length})</summary>{runFiles.length ? <ul>{runFiles.map((path) => <li key={path}><code>{path}</code></li>)}</ul> : <p>This older run did not save its file list. Rerun the unit tests to see which files were included.</p>}</details><details className="run-test-files run-source-files" open={runSources.files.length > 0 && runSources.files.length <= 6}><summary>{runSources.fromCoverage ? 'Source files covered' : 'Related source files'} ({runSources.files.length})</summary>{runSources.files.length ? <><ul>{runSources.files.map((path) => <li key={path}><code>{path}</code></li>)}</ul>{!runSources.fromCoverage && <p>Matched to the test files by filename. Exact executed-line coverage is shown only when the test runner produces a coverage report.</p>}</> : <p>No source-file coverage was reported or matched to these tests. The runner output below may include coverage details.</p>}</details><details className="run-test-files run-test-intent" open={runTestAreas.length > 0 && runTestAreas.length <= 8}><summary>Test areas targeted ({runTestAreas.length})</summary>{runTestAreas.length ? <ul>{runTestAreas.map((area) => <li key={area}>{area}</li>)}</ul> : <p>The test output did not identify a test area.</p>}</details></>}{(run.status === 'failed' || run.status === 'passed') && <RunSummary run={run}/>}<pre>{run.output || (run.status === 'queued' || run.status === 'running' ? <LoadingIndicator label="Waiting for process output…" compact/> : 'No output was captured.')}</pre>{typeof aiAnswer[run.id] === 'string' && <div className="ai-answer"><b><Sparkles size={13}/> Nemotron analysis</b><p>{aiAnswer[run.id]}</p></div>}{repairDraft?.runId === run.id && <div className="repair-test-preview"><div><b>Suggested test-file change</b><span>{repairDraft.file_path}</span></div><p>Only this test file will be updated. App code, setup files, and dependencies will stay untouched.</p>{repairDraft.validation && <small>{repairDraft.validation.message}</small>}<pre>{repairDraft.content}</pre><div className="repair-test-actions"><button type="button" className="secondary-button" disabled={savingRepair} onClick={() => setRepairDraft(null)}>Discard</button><button type="button" className="primary-button" disabled={savingRepair} onClick={() => void applyRepair()}>{savingRepair ? <LoadingIndicator label="Updating test file…" compact/> : 'Apply test-only fix'}</button></div></div>}</div>}</div>
              }) : <div className="empty-runs"><Activity size={20}/><b>No {activeNav === 'Dashboard' ? 'test' : pageRunPlural} runs yet</b><span>{activeNav === 'Dashboard' ? 'Choose a test suite above to get started.' : `Start ${pageRunPlural} to see the results here.`}</span></div>}
            </div>
          </section>
        </> : <div className="welcome-card"><div className="welcome-icon"><FolderGit2 size={24}/></div><h2>Create a project</h2><p>Browse to a local folder or clone a public GitHub repository. The selected project is run locally by AutoTest AI.</p><button className="primary-button" onClick={() => setProjectDialog(true)}><Plus size={15}/> Connect project</button><small>Current support: package.json projects, Swift Packages, and Xcode source analysis.</small></div>}
        <footer className="footer"><span><span className={`footer-dot ${health?.status === 'ok' ? '' : 'offline'}`}/> {health?.status === 'ok' ? 'Local runner connected' : 'Local API unavailable'}</span><span>AutoTest AI <b>0.2.0</b></span></footer>
      </div>
    </main>

    {projectDialog && supabaseAuthEnabled && !window.autotest && <RunnerConnectDialog pairingCode={pairingCode} pairingExpiry={pairingExpiry} pairingBusy={pairingBusy} projectSelecting={projectSelecting} revokingRunnerId={revokingRunnerId} runners={runners} serverUrl={(import.meta.env.VITE_API_URL?.trim() || `${window.location.origin}/api`).replace(/\/api\/?$/, '')} onCreateCode={createRunnerPairingCode} onAddProject={addProjectFromRunner} onRevoke={revokeRunner} onClose={() => setProjectDialog(false)}/>}
    {projectDialog && (!supabaseAuthEnabled || window.autotest) && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setProjectDialog(false)}><form className="modal project-connect-modal" onSubmit={projectSource === 'local' ? addProject : addGitHubProject}><button type="button" className="modal-close" onClick={() => setProjectDialog(false)} aria-label="Close"><X size={18}/></button><div className="modal-kicker">ADD A PROJECT</div><h2>Create a project</h2><p>Choose a folder already on this machine, or clone a public GitHub repository into AutoTest AI’s local workspace.</p><div className="connect-tabs"><button type="button" className={projectSource === 'local' ? 'active' : ''} onClick={() => setProjectSource('local')}><FolderOpen size={14}/> Local folder</button><button type="button" className={projectSource === 'github' ? 'active' : ''} onClick={() => setProjectSource('github')}><Github size={14}/> GitHub</button></div>{projectSource === 'local' ? <><label htmlFor="project-path">Selected project folder</label><div className="folder-selected"><input id="project-path" placeholder={navigator.platform.startsWith('Win') ? 'C:\\Users\\you\\Projects\\my-app' : '/Users/you/Projects/my-app'} value={projectPath} onChange={(event) => setProjectPath(event.target.value)}/><button type="button" className="secondary-button" onClick={() => chooseFolder(setProjectPath)}><Folder size={14}/> Browse</button></div><label htmlFor="local-frontend" className="url-field-label">Frontend folder path (optional)</label><div className="folder-selected"><input id="local-frontend" type="text" placeholder="D:\Projects\my-app\frontend" value={localFrontendUrl} onChange={(event) => setLocalFrontendUrl(event.target.value)}/><button type="button" className="secondary-button" onClick={() => chooseFolder(setLocalFrontendUrl)}><Folder size={14}/> Browse</button></div><label htmlFor="local-backend" className="url-field-label">Backend folder path (optional)</label><div className="folder-selected"><input id="local-backend" type="text" placeholder="D:\Projects\my-app\backend" value={localBackendUrl} onChange={(event) => setLocalBackendUrl(event.target.value)}/><button type="button" className="secondary-button" onClick={() => chooseFolder(setLocalBackendUrl)}><Folder size={14}/> Browse</button></div><div className="modal-note">Choose one project folder, or provide a frontend folder, backend folder, or both. Each folder needs package.json, Package.swift, or an Xcode project/workspace.</div><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setProjectDialog(false)}>Cancel</button><button className="primary-button" disabled={busy || (!projectPath.trim() && !localFrontendUrl.trim() && !localBackendUrl.trim()) || (Boolean(projectPath.trim()) && Boolean(localFrontendUrl.trim() || localBackendUrl.trim()))}>{busy ? <LoadingIndicator label="Connecting…" compact/> : 'Connect project'}</button></div></> : <><label htmlFor="github-url">GitHub repository URL</label><input id="github-url" autoFocus placeholder="https://github.com/owner/repository" value={githubUrl} onChange={(event) => setGithubUrl(event.target.value)}/><label htmlFor="github-frontend" className="url-field-label">Frontend URL (optional)</label><input id="github-frontend" type="url" placeholder="https://app.example.com" value={githubFrontendUrl} onChange={(event) => setGithubFrontendUrl(event.target.value)}/><label htmlFor="github-backend" className="url-field-label">Backend URL (optional)</label><input id="github-backend" type="url" placeholder="https://api.example.com" value={githubBackendUrl} onChange={(event) => setGithubBackendUrl(event.target.value)}/><div className="modal-note">Provide a GitHub repository URL to clone source and run its suites, or leave it blank and provide both deployment URLs for availability checks. Public repositories are cloned locally; private repos are not supported yet.</div><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setProjectDialog(false)}>Cancel</button><button className="primary-button" disabled={busy || (!githubUrl.trim() && (!githubFrontendUrl.trim() || !githubBackendUrl.trim())) || Boolean(githubFrontendUrl.trim()) !== Boolean(githubBackendUrl.trim())}><Github size={14}/>{busy ? <LoadingIndicator label={githubUrl.trim() ? 'Cloning…' : 'Connecting…'} compact/> : (githubUrl.trim() ? 'Clone repository' : 'Connect targets')}</button></div></>}</form></div>}

    {securityDialog && <div className="modal-backdrop"><div className="modal"><button className="modal-close" onClick={() => setSecurityDialog(false)} aria-label="Close"><X size={18}/></button><div className="modal-kicker security-kicker">AUTHORIZED SECURITY TEST</div><h2>Confirm scan scope</h2><p>Strix runs on the connected computer in Docker and scans the registered source folders. It sends model requests directly to Google Gemini using the key saved on that computer. Render still queues the job and stores its status/output, but it does not proxy the model traffic. For React Native, Strix inspects source/configuration but does not build or instrument a mobile app or emulator.</p><div className="scope-box"><Shield size={16}/><div><b>{project?.name}</b><small>{project?.frontend_root || project?.root}</small></div></div>{project?.backend_root && project.backend_root !== (project.frontend_root || project.root) && <div className="scope-box"><Shield size={16}/><div><b>Registered backend source</b><small>{project.backend_root}</small></div></div>}{project?.backend_url && analysis?.react_native && <div className="scope-box"><Shield size={16}/><div><b>Registered backend API target</b><small>{project.backend_url}</small></div></div>}<div className="modal-note">Only assess systems you own or are authorized to test. Strix and Google Gemini receive project context for the assessment. The Gemini key remains in the connected computers secure credential store. This quick scan is capped at $<b>{securityBudget}</b> total model spend for the scan; it may stop early at that cap.{aiConfigs.security.provider === 'gemini' && <> Gemini Flash can refuse some security-agent requests. Gemini Flash Cyber is restricted to approved Fairwind partners.</>} Review Strix findings and repository changes after the run.</div><div className="modal-actions"><button className="secondary-button" onClick={() => setSecurityDialog(false)}>Cancel</button><button className="primary-button security-button" disabled={busy} onClick={() => startRun('security', true)}>{busy ? <LoadingIndicator label="Starting scan…" compact/> : <><Play size={14} fill="currentColor"/> Confirm and scan</>}</button></div></div></div>}

    {settingsDialog && <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setSettingsDialog(false)}><div className="modal ai-settings-modal"><button type="button" className="modal-close" onClick={() => setSettingsDialog(false)} aria-label="Close"><X size={18}/></button><div className="modal-kicker">AI CONFIGURATION</div><h2>Workspace AI settings</h2>{settingsBusy && <LoadingIndicator label="Loading workspace settings…" compact/>}<p>Gemini handles codebase template analysis and test generation. Nemotron via OpenRouter handles test-run explanations and small assistant tasks. E2E generation and security use Gemini. Keys stay on the backend and are never shown to teammates.</p><section className="account-settings-section"><div className="account-settings-heading"><h3>Account</h3><small>Your signed-in account</small></div><div className="account-settings-content"><div><span>Email address</span><b>{webSession?.user.email ?? 'Email unavailable'}</b></div><button type="button" className="secondary-button" disabled={signOutBusy} onClick={() => void handleSignOut()}>{signOutBusy ? <LoadingIndicator label="Signing out…" compact/> : 'Sign out'}</button></div></section><div className="theme-setting"><div><b>Appearance</b><small>Choose the look for this app. Saved on this computer.</small></div><label className="autotest-theme-switch" title={theme === 'dark' ? 'Dark theme' : 'Light theme'}><span className="autotest-theme-switch-sun" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="#ffd43b"><circle r="5" cy="12" cx="12"/><path d="m21 13h-1a1 1 0 0 1 0-2h1a1 1 0 0 1 0 2zm-17 0h-1a1 1 0 0 1 0-2h1a1 1 0 0 1 0 2zm13.66-5.66a1 1 0 0 1-.66-.29 1 1 0 0 1 0-1.41l.71-.71a1 1 0 1 1 1.41 1.41l-.71.71a1 1 0 0 1-.75.29zm-12.02 12.02a1 1 0 0 1-.71-.29 1 1 0 0 1 0-1.41l.71-.66a1 1 0 0 1 1.41 1.41l-.71.71a1 1 0 0 1-.7.24zm6.36-14.36a1 1 0 0 1-1-1v-1a1 1 0 0 1 2 0v1a1 1 0 0 1-1 1zm0 17a1 1 0 0 1-1-1v-1a1 1 0 0 1 2 0v1a1 1 0 0 1-1 1zm-5.66-14.66a1 1 0 0 1-.7-.29l-.71-.71a1 1 0 0 1 1.41-1.41l.71.71a1 1 0 0 1 0 1.41 1 1 0 0 1-.71.29zm12.02 12.02a1 1 0 0 1-.7-.29l-.66-.71a1 1 0 0 1 1.36-1.36l.71.71a1 1 0 0 1 0 1.41 1 1 0 0 1-.71.24z"/></g></svg></span><span className="autotest-theme-switch-moon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 384 512"><path d="m223.5 32c-123.5 0-223.5 100.3-223.5 224s100 224 223.5 224c60.6 0 115.5-24.2 155.8-63.4 5-4.9 6.3-12.5 3.1-18.7s-10.1-9.7-17-8.5c-9.8 1.7-19.8 2.6-30.1 2.6-96.9 0-175.5-78.8-175.5-176 0-65.8 36-123.1 89.3-153.3 6.1-3.5 9.2-10.5 7.7-17.3s-7.3-11.9-14.3-12.5c-6.3-.5-12.6-.8-19-.8z"/></svg></span><input type="checkbox" className="autotest-theme-switch-input" aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} checked={theme === 'dark'} onChange={(event) => setTheme(event.target.checked ? 'dark' : 'light')}/><span className="autotest-theme-switch-slider" aria-hidden="true"/></label></div>
      <div className={`managed-key-status ${geminiConfigured ? 'ready' : 'missing'}`}><span>{geminiConfigured ? 'Team Gemini key is configured on the server.' : 'Team Gemini key has not been configured on the server.'}</span><small>The key is managed outside this app and is never shown to teammates.</small></div>
      <div className={`managed-key-status ${openRouterConfigured ? 'ready' : 'missing'}`}><span>{openRouterConfigured ? 'OpenRouter key is configured for Nemotron explanations.' : 'OpenRouter key is missing; Nemotron explanations are unavailable.'}</span><small>Unit-test generation, codebase template analysis, E2E generation, and security use Gemini.</small></div>
      <AIProviderEditor kind="unit" title="Unit-test generation" config={aiConfigs.unit} busy={settingsBusy} onChange={(update) => updateAIConfig('unit', update)} onSave={() => saveAIConfig('unit')}/>
      <AIProviderEditor kind="e2e" title="E2E-test generation" config={aiConfigs.e2e} busy={settingsBusy} onChange={(update) => updateAIConfig('e2e', update)} onSave={() => saveAIConfig('e2e')}/>
      <AIProviderEditor kind="security" title="Security testing (Strix)" config={aiConfigs.security} busy={settingsBusy} runnerManagedKey={remoteRunnerMode} onChange={(update) => updateAIConfig('security', update)} onSave={() => saveAIConfig('security')}/></div></div>}

    {aiDialog && <div className="modal-backdrop"><div className="modal"><button type="button" className="modal-close" onClick={() => setAiDialog(false)} aria-label="Close"><X size={18}/></button><div className="modal-kicker">NEMOTRON · OPENROUTER</div><h2>AI run explanations</h2><p>Nemotron can summarize a failed run in everyday language, point to the likely file, and suggest a safe next step.</p><div className="modal-note">The centrally managed OpenRouter key enables explanations. The response is advisory; it does not edit code or run commands.</div><div className="modal-actions"><button className="secondary-button" onClick={() => { setAiDialog(false); openSettings() }}>AI provider status</button><button className="primary-button" onClick={() => setAiDialog(false)}>Done</button></div></div></div>}

    {renameDialog && project && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !renameBusy && setRenameDialog(false)}><form className="modal rename-project-modal" onSubmit={renameProject}><button type="button" className="modal-close" onClick={() => setRenameDialog(false)} aria-label="Close" disabled={renameBusy}><X size={18}/></button><div className="modal-kicker">PROJECT NAME</div><h2>Rename project</h2><p>Choose a clear name to help you recognize this project in your workspace.</p><label htmlFor="rename-project-name">Project name</label><input id="rename-project-name" autoFocus maxLength={100} value={renameDraft} onChange={(event) => setRenameDraft(event.target.value)} placeholder="e.g. Castrova Backend"/><div className="modal-actions"><button type="button" className="secondary-button" disabled={renameBusy} onClick={() => setRenameDialog(false)}>Cancel</button><button className="primary-button" disabled={renameBusy || !renameDraft.trim() || renameDraft.trim() === project.name}>{renameBusy ? <LoadingIndicator label="Saving name…" compact/> : 'Save name'}</button></div></form></div>}
    {notice && <div className={`toast ${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}><div className="toast-icon">{notice.tone === 'success' ? <Check size={15}/> : notice.tone === 'error' ? <X size={15}/> : <CircleHelp size={15}/>}</div><span>{notice.message}</span><button aria-label="Dismiss notification" onClick={() => setNotice('')}>×</button></div>}
  </div>
}

type AIProviderEditorProps = {
  kind: AIKind
  title: string
  config: AIProviderSettings
  busy: boolean
  runnerManagedKey?: boolean
  onChange: (update: Partial<AIProviderSettings>) => void
  onSave: () => void
}

function WorkspaceLogin({ onAuthenticated }: { onAuthenticated: (session: WebSession) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [passwordSetup, setPasswordSetup] = useState(authLinkFlow() !== null)
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setMessage('')
    try {
      if (passwordSetup) onAuthenticated(await setAccountPassword(password))
      else if (authMode === 'signup') {
        const session = await signUp(email.trim(), password)
        if (session) onAuthenticated(session)
        else setMessage('Account created. Check your email for a confirmation link, then sign in.')
      } else onAuthenticated(await signIn(email.trim(), password))
    } catch (error) { setMessage((error as Error).message) }
    finally { setBusy(false) }
  }
  return <main className="workspace-auth-screen"><form className="workspace-auth-card" onSubmit={submit}><div className="brand-mark"><Command size={16}/></div><div className="modal-kicker">AUTOTEST AI WORKSPACE</div><h1>{passwordSetup ? 'Set your password' : authMode === 'signup' ? 'Create your account' : 'Sign in'}</h1><p>{passwordSetup ? 'Choose a password to activate your invited workspace account.' : authMode === 'signup' ? 'Create an account with your email. If email confirmation is enabled, we’ll send you a link before you can sign in.' : 'Sign in to access your team’s projects and test history.'}</p>{!passwordSetup && <><label htmlFor="workspace-email">Email</label><input id="workspace-email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)}/></>}<label htmlFor="workspace-password">{passwordSetup || authMode === 'signup' ? 'New password' : 'Password'}</label><div className="workspace-password-field"><input id="workspace-password" type={showPassword ? 'text' : 'password'} autoComplete={passwordSetup || authMode === 'signup' ? 'new-password' : 'current-password'} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)}/><button type="button" className="workspace-password-toggle" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}>{showPassword ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div>{message && <div className="workspace-auth-message">{message}</div>}<button className="primary-button" disabled={busy}>{busy ? <LoadingIndicator label="Please wait…" compact/> : passwordSetup ? 'Set password and continue' : authMode === 'signup' ? 'Create account' : 'Sign in'}</button>{!passwordSetup && <button type="button" className="text-button" onClick={() => { setAuthMode((mode) => mode === 'signup' ? 'signin' : 'signup'); setMessage('') }}>{authMode === 'signup' ? 'Already have an account? Sign in' : 'New here? Create an account'}</button>}{passwordSetup && <button type="button" className="text-button" onClick={() => { setPasswordSetup(false); setPassword(''); setMessage('') }}>Back to sign in</button>}</form></main>
}

function RunnerConnectDialog({ pairingCode, pairingExpiry, pairingBusy, projectSelecting, revokingRunnerId, runners, serverUrl, onCreateCode, onAddProject, onRevoke, onClose }: { pairingCode: string; pairingExpiry: string; pairingBusy: boolean; projectSelecting: { runnerId: string; mode: 'single' | 'split' } | null; revokingRunnerId: string; runners: Runner[]; serverUrl: string; onCreateCode: () => void; onAddProject: (runnerId: string, mode: 'single' | 'split') => void; onRevoke: (id: string) => void; onClose: () => void }) {
  const connected = runners.filter((runner) => !runner.revoked_at)
  const isOnline = (runner: Runner) => Boolean(runner.last_seen_at && Date.now() - Date.parse(runner.last_seen_at) < 30_000)
  return <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <div className="modal runner-connect-modal">
      <button type="button" className="modal-close" onClick={onClose} aria-label="Close"><X size={18}/></button>
      <div className="modal-kicker">LOCAL RUNNER</div><h2>Connect this computer</h2>
      <p>Use the computer that has your project folders. AutoTest will open the installed app, ask you to approve the connection, and start the runner for you.</p>
      {pairingBusy && !pairingCode && <div className="runner-pairing"><small><LoadingIndicator label="Preparing a secure, one-time connection…"/></small></div>}
      {!pairingBusy && !pairingCode && <button type="button" className="primary-button" onClick={onCreateCode}>Try connecting again</button>}
      {pairingCode && <div className="runner-pairing"><span>Secure connection · expires {new Date(pairingExpiry).toLocaleTimeString()}</span>
        <a className="primary-button runner-pairing-link" href={`autotest-ai://pair?${new URLSearchParams({ server: serverUrl, code: pairingCode, web: window.location.origin }).toString()}`}>Open AutoTest AI and connect</a>
        <small>Approve the connection in AutoTest AI. Keep this page open; it will show the device when it comes online. No code copying or terminal commands are needed.</small>
        <details className="runner-manual-setup"><summary>AutoTest AI did not open?</summary>
          <small>Install the desktop app on this computer, return to this page, then click “Open AutoTest AI and connect” again. The temporary connection expires in five minutes; use the button below to create a fresh one if needed.</small>
          <strong>{pairingCode}</strong>
          <button type="button" className="secondary-button" disabled={pairingBusy} onClick={onCreateCode}>{pairingBusy ? <LoadingIndicator label="Creating connection…" compact/> : 'Create a fresh connection'}</button>
        </details>
      </div>}
      <div className="runner-installer-note">Need the desktop app? <a href="https://github.com/AritraBasakCode/AutoTest/releases/latest" target="_blank" rel="noreferrer">Download AutoTest AI for your computer</a>. Install it once, then return here.</div>
      <div className="modal-note">The runner needs Node.js for JavaScript tests. Security scans also need Strix and Docker on the runner device. Native Xcode tests require a Mac with Xcode.</div>
      <section className="runner-list"><h3>Connected devices</h3>{connected.length ? connected.map((runner) => { const online = isOnline(runner); const selectingThisRunner = projectSelecting?.runnerId === runner.id; return <div className="runner-row runner-project-row" key={runner.id}><span className={`runner-online-dot ${online ? 'online' : ''}`}/><div><b>{runner.name}</b><small>{online ? 'Online' : 'Offline'} · {runner.os_name ?? 'OS unknown'} {runner.architecture ?? ''}{runner.strix_available && runner.docker_available ? ' · Security ready' : ''}</small><div className="runner-project-actions"><button type="button" className="secondary-button" disabled={!online || Boolean(projectSelecting)} onClick={() => onAddProject(runner.id, 'single')}>{selectingThisRunner && projectSelecting?.mode === 'single' ? <LoadingIndicator label="Choose one project folder…" compact/> : 'Choose one project folder'}</button><button type="button" className="secondary-button" disabled={!online || Boolean(projectSelecting)} onClick={() => onAddProject(runner.id, 'split')}>{selectingThisRunner && projectSelecting?.mode === 'split' ? <LoadingIndicator label="Choose frontend + backend…" compact/> : 'Choose frontend + backend'}</button></div></div><button type="button" className="secondary-button" disabled={revokingRunnerId === runner.id} onClick={() => onRevoke(runner.id)}>{revokingRunnerId === runner.id ? <LoadingIndicator label="Revoking…" compact/> : "Revoke"}</button></div> }) : <small>No runners paired yet.</small>}</section>
      <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Close</button></div>
    </div>
  </div>
}

function AIProviderEditor({ kind, title, config, busy, runnerManagedKey = false, onChange, onSave }: AIProviderEditorProps) {
  const prefix = kind === 'unit' ? 'unit-ai' : kind === 'e2e' ? 'e2e-ai' : 'security-ai'
  const providerName = kind === 'security' && runnerManagedKey ? 'Google Gemini · direct from local runner' : 'Google Gemini · workspace managed'
  return <section className="ai-provider-editor">
    <h3>{title}</h3>
    <label>Provider</label><div className="managed-provider-label">{providerName}</div>
    <label htmlFor={prefix + '-model'}>Model name</label>
    <input id={prefix + '-model'} value={config.model} onChange={(event) => onChange({ model: event.target.value })} placeholder="Gemini model ID" />
    <div className="modal-actions"><span/>{runnerManagedKey && kind === 'security' ? <small>Set this device’s Gemini key from the AutoTest AI tray menu. The key stays on the runner.</small> : !config.configured && <small>Workspace owner must configure the Gemini key on the server.</small>}<button type="button" className="primary-button" disabled={busy || !config.model.trim() || (!config.configured && !(runnerManagedKey && kind === 'security'))} onClick={onSave}>{busy ? <LoadingIndicator label="Saving…" compact/> : 'Save ' + kind + ' model'}</button></div>
  </section>
}

function failureFindings(run: Run): { title: string; location?: string }[] {
  if (run.status !== 'failed') return []
  // Jest/Vitest output can include terminal color codes, which otherwise hide
  // the failed test heading from the patterns below.
  const text = `${run.error ?? ''}\n${run.output}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  const findings: { title: string; location?: string }[] = []
  const seen = new Set<string>()
  const add = (title: string, location?: string) => {
    const key = `${title}|${location ?? ''}`
    if (!seen.has(key)) { seen.add(key); findings.push({ title, location }) }
  }
  const failedSuite = text.match(/^\s*FAIL\s+(.+?\.(?:test|spec)\.[jt]sx?)\b/im)?.[1]?.trim()
  const safeAreaIssue = /No safe area value available|useSafeAreaInsets\(\).*SafeAreaProvider|SafeAreaProvider.*useSafeAreaInsets/i.test(text)
  const failedTests = [...text.matchAll(/^\s*●\s+(?!Test suite failed to run)(.+?)\s*$/gm)]
  if (safeAreaIssue) {
    add('This screen needs padding information for the phone edges, but the test does not provide it. Add a safe-area wrapper or a small mock in this test file.', failedSuite)
  } else {
    for (const match of failedTests) {
      const testName = match[1].replace(/\s+›\s+/g, ' › ').trim()
      if (testName) add(`This test did not pass: ${testName}`, failedSuite)
    }
  }
  // Vitest reports a failing test with a `❯` marker. Keep the test name and
  // its file together so users can identify the failing part at a glance.
  if (!failedTests.length && !safeAreaIssue) {
    const vitestFailure = text.match(/^\s*❯\s+(.+?\.(?:test|spec)\.[jt]sx?)\s*>\s*(.+?)\s*$/m)
    if (vitestFailure) add(`This test did not pass: ${vitestFailure[2].replace(/\s*>\s*/g, ' › ').trim()}`, vitestFailure[1].trim())
  }
  if (/Test suite failed to run/i.test(text) && failedSuite) {
    add(`This test file could not start: ${failedSuite}`, failedSuite)
  }
  for (const line of text.split(/\r?\n/)) {
    const ts = line.match(/^\s*(.+?):(\d+):(\d+)\s+-\s+error\s+(TS\d+):\s*(.*)$/)
    if (ts) add(`A code check found an issue: ${ts[5]}`, `${ts[1]}:${ts[2]}:${ts[3]}`)
  }
  const stack = text.match(/^\s*at .+?\(?(.+?\.(?:ts|tsx|js|jsx)):(\d+):(\d+)\)?\s*$/m)
  if (stack) add('The error points to this line in your project.', `${stack[1]}:${stack[2]}:${stack[3]}`)
  if (/Cannot use import statement outside a module/i.test(text)) {
    const esmFile = text.match(/(?:[A-Za-z]:)?[^\r\n]*?node_modules[\\/][^\r\n:]+:\d+/)?.[0]
    const esmPackage = text.match(/node_modules[\\/](?:@([^\\/]+)[\\/])?([^\\/]+)[\\/]/)
    const packageName = esmPackage ? (esmPackage[1] ? `@${esmPackage[1]}/${esmPackage[2]}` : esmPackage[2]) : 'a dependency'
    add(`Jest could not load ${packageName} with the current test setup. Its configuration may need to prepare this package before tests run.`, esmFile)
  }
  if (/Unexpected token ['\"]?export|Unexpected token ['\"]?import/i.test(text)) {
    const esmFile = text.match(/(?:[A-Za-z]:)?[^\r\n]*?node_modules[\\/][^\r\n:]+:\d+/)?.[0]
    const esmPackage = text.match(/node_modules[\\/](?:@([^\\/]+)[\\/])?([^\\/]+)[\\/]/)
    const packageName = esmPackage ? (esmPackage[1] ? `@${esmPackage[1]}/${esmPackage[2]}` : esmPackage[2]) : 'the dependency shown in the error'
    add(`Jest could not load ${packageName} with the current test setup. Its configuration may need to prepare this package before tests run.`, esmFile)
  }
  if (/module factory of `jest\.mock\(\)` is not allowed to reference|Invalid variable access:/i.test(text)) {
    const variable = text.match(/Invalid variable access:\s*([A-Za-z_$][\w$]*)/i)?.[1]
    const generatedPath = text.match(/(?:[A-Za-z]:)?[^\r\n]*?__tests__[\\/][^\r\n:]+\.(?:tsx?|jsx?)/i)?.[0]
    add(`Jest could not use a mock in this test${variable ? ` because it refers to “${variable}” from outside the mock` : ''}. Move that setup into the mock or the shared test setup file.`, generatedPath)
  }
  if (/react-native-keyboard-controller.*doesn't seem to be linked|doesn't seem to be linked[\s\S]*react-native-keyboard-controller/i.test(text)) {
    const nativePath = text.match(/(?:[A-Za-z]:)?[^\r\n]*?src[\\/]App\.tsx?:\d+:\d+/)?.[0]
    add('This test loaded a phone-only keyboard feature that Jest cannot run directly. Add a mock for it in the test setup.', nativePath)
  }
  if (/Foreign key constraint violated/i.test(text)) add('A test tried to save data that refers to a record that does not exist. Check the test data and create related records first.')
  if (/Can't reach database server|ECONNREFUSED/i.test(text)) add('The tests could not connect to the database. Start it and check the database address in the test settings.')
  if (/No tests found|No tests to run/i.test(text)) add('The test runner could not find any tests. Check that the test file is in the right folder and uses a name Jest or Vitest recognizes.')
  if (/Received promise resolved instead of rejected/i.test(text)) add('This test expected the operation to fail, but it succeeded. The expected behavior or the test may need updating.')
  if (/Cannot find module|Module not found/i.test(text)) add('A file or library required by the test could not be found. Check the import path and install the project dependencies.')
  if (/jest is not recognized|command not found.*jest|vitest.*not found/i.test(text)) add('The test runner is not installed in this project yet. Install its dependencies, then run the test again.')
  if (/Validation Error|Unknown option/i.test(text)) add('The test setup has a setting this test runner does not recognize. Review the test configuration shown in the output.')
  if (/Test Suites:.*failed/i.test(text) && findings.length === 0) add('One or more test groups failed. The first failure in the output below usually has the specific expectation and file location.')
  if (findings.length === 0) add('The test run stopped before it could finish. Expand the output below; the first error message is usually the best place to start.')
  return findings.slice(0, 12)
}

type TestSummary = { passed: number | null; failed: number | null; total: number | null; passedNames: string[]; failedNames: string[] }

function testSummary(run: Run): TestSummary {
  const text = `${run.error ?? ''}\n${run.output ?? ''}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  const summary: TestSummary = { passed: null, failed: null, total: null, passedNames: [], failedNames: [] }
  const jest = text.match(/^\s*Tests:\s*(.+)$/im)
  const vitest = text.match(/^\s*Tests\s+(.+?)\s*\((\d+)\)\s*$/im)
  const playwright = text.match(/^\s*(\d+) failed\s*\n(?:[\s\S]*?\n)?\s*(\d+) passed(?:\s*\((\d+)\s*\))?/im)
  if (jest) {
    summary.failed = Number(jest[1].match(/(\d+) failed/i)?.[1] ?? 0)
    summary.passed = Number(jest[1].match(/(\d+) passed/i)?.[1] ?? 0)
    const total = jest[1].match(/(\d+) total/i)?.[1]
    summary.total = total ? Number(total) : summary.failed + summary.passed
  } else if (vitest) {
    summary.failed = Number(vitest[1].match(/(\d+) failed/)?.[1] ?? 0)
    summary.passed = Number(vitest[1].match(/(\d+) passed/)?.[1] ?? 0)
    summary.total = Number(vitest[2])
  } else if (playwright) {
    summary.failed = Number(playwright[1])
    summary.passed = Number(playwright[2])
    summary.total = playwright[3] ? Number(playwright[3]) : summary.failed + summary.passed
  } else {
    const passedFirst = text.match(/\b(\d+)\s+passed\b[\s\S]{0,120}?\b(\d+)\s+failed\b/i)
    const failedFirst = text.match(/\b(\d+)\s+failed\b[\s\S]{0,120}?\b(\d+)\s+passed\b/i)
    const aggregate = passedFirst ?? failedFirst
    if (aggregate) {
      summary.passed = Number(passedFirst ? aggregate[1] : aggregate[2])
      summary.failed = Number(passedFirst ? aggregate[2] : aggregate[1])
      summary.total = summary.passed + summary.failed
    }
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    const pass = trimmed.match(/^(?:✓|✔|√)\s+(.+?)(?:\s+\(\d+\s*ms\))?$/)
    const fail = trimmed.match(/^(?:✕|×|✗|✘)\s+(.+?)(?:\s+\(\d+\s*ms\))?$/)
    if (pass?.[1]) summary.passedNames.push(pass[1].trim())
    if (fail?.[1]) summary.failedNames.push(fail[1].trim())
  }
  for (const match of text.matchAll(/^\s*●\s+(?!Test suite failed to run)(.+?)\s*$/gm)) summary.failedNames.push(match[1].replace(/\s+›\s+/g, ' › ').trim())
  summary.passedNames = [...new Set(summary.passedNames)].slice(0, 300)
  summary.failedNames = [...new Set(summary.failedNames)].slice(0, 100)
  if (summary.total === null && summary.passed !== null && summary.failed !== null) summary.total = summary.passed + summary.failed
  return summary
}

function failedUnitTestTarget(run: Run, project: Project | null, analysis: ProjectAnalysis | null): { filePath: string; codebase: 'frontend' | 'backend' | 'single' } | null {
  if (!project || !analysis || run.kind !== 'unit' || run.status !== 'failed') return null
  const text = `${run.error ?? ''}\n${run.output ?? ''}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\\/g, '/').toLowerCase()
  const candidates: { filePath: string; codebase: 'frontend' | 'backend' | 'single' }[] = []
  if (project.frontend_root && project.backend_root) {
    for (const codebase of ['frontend', 'backend'] as const) {
      for (const filePath of analysis.codebases?.[codebase]?.unit_test_files ?? []) candidates.push({ filePath, codebase })
    }
  } else {
    const codebase = project.frontend_root ? 'frontend' : project.backend_root ? 'backend' : 'single'
    const files = analysis.codebases?.[codebase]?.unit_test_files ?? analysis.unit_test_files
    for (const filePath of files) candidates.push({ filePath, codebase })
  }
  const mentioned = candidates.filter(({ filePath }) => {
    const normalizedPath = filePath.replace(/\\/g, '/').toLowerCase()
    const basename = normalizedPath.split('/').pop() ?? normalizedPath
    return text.includes(normalizedPath) || (basename.length > 8 && text.includes(basename))
  })
  const selected = mentioned.length === 1 ? mentioned[0] : mentioned.length === 0 && candidates.length === 1 ? candidates[0] : null
  return selected ?? null
}

function unitTestFilesForRun(run: Run): string[] {
  const text = `${run.error ?? ''}\n${run.output ?? ''}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  const outputFiles = [...new Set([...text.matchAll(/^\s*(?:PASS|FAIL)\s+(.+?\.(?:test|spec)\.[jt]sx?)\b/gim)].map((match) => match[1].trim()))]
  return outputFiles.length ? outputFiles : [...new Set(run.test_files ?? [])]
}

function unitTestAreasForRun(run: Run, testFiles: string[]): string[] {
  const names = [...testSummary(run).passedNames, ...testSummary(run).failedNames]
  const areas = new Set<string>()
  for (const rawName of names) {
    const parts = rawName.split(/\s*(?:›|>)\s*/).map((part) => part.trim()).filter(Boolean)
    if (parts.length > 1) areas.add(parts.slice(0, -1).join(' › '))
  }
  if (!areas.size) {
    for (const path of testFiles) {
      const filename = path.split(/[\\/]/).pop() ?? path
      const label = filename.replace(/(?:\.(?:test|spec))?\.(?:[cm]?[jt]sx?|swift)$/i, '').replace(/[._-]+/g, ' ').trim()
      if (label) areas.add(label.replace(/\b\w/g, (letter) => letter.toUpperCase()))
    }
  }
  return [...areas].slice(0, 100)
}

function unitSourceFilesForRun(run: Run, analysis: ProjectAnalysis | null): { files: string[]; fromCoverage: boolean } {
  const output = `${run.error ?? ''}\n${run.output ?? ''}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  const covered = [...new Set([...output.matchAll(/^\s*([^\s|]+\.(?:[cm]?[jt]sx?|swift))\s*\|\s*\d/gim)].map((match) => match[1].trim()))]
  if (covered.length) return { files: covered, fromCoverage: true }
  const codebase = analysis?.codebases?.[run.codebase as 'frontend' | 'backend' | 'single'] ?? analysis
  const sources = codebase?.source_files ?? []
  const byStem = new Map<string, string[]>()
  for (const path of sources) {
    const basename = path.split(/[\\/]/).pop() ?? path
    const stem = basename.replace(/\.(?:[cm]?[jt]sx?|swift)$/i, '').toLowerCase()
    if (!stem) continue
    byStem.set(stem, [...(byStem.get(stem) ?? []), path])
  }
  const matches = run.test_files ?? unitTestFilesForRun(run)
  const related = new Set<string>()
  for (const testPath of matches) {
    const basename = testPath.split(/[\\/]/).pop() ?? testPath
    const stem = basename.replace(/(?:\.test|\.spec)?\.(?:[cm]?[jt]sx?|swift)$/i, '').toLowerCase()
    for (const path of byStem.get(stem) ?? []) related.add(path)
  }
  return { files: [...related], fromCoverage: false }
}

function RunSummary({ run }: { run: Run }) {
  const findings = failureFindings(run)
  const tests = testSummary(run)
  const isFailed = run.status === 'failed'
  const knownPassed = tests.passed ?? (isFailed ? null : tests.total)
  const perTestFindings = findings.filter((finding) => finding.title.startsWith('This test did not pass:'))
  const issues = findings.filter((finding) => !finding.title.startsWith('This test did not pass:'))
  const failedNames = [...new Set([...tests.failedNames, ...perTestFindings.map((finding) => finding.title.replace(/^This test did not pass:\s*/, ''))])]
  return <div className={`failure-details ${isFailed ? 'run-summary-failed' : 'run-summary-passed'}`}>
    <b>{isFailed ? 'Test results' : 'What passed'}</b>
    <p>{isFailed
    ? tests.failed !== null ? `${tests.failed} failed · ${knownPassed ?? 'Unknown'} passed${tests.total !== null ? ` · ${tests.total} total` : ''}.` : 'This run stopped before all tests could finish.'
      : tests.total !== null ? `All ${tests.total} ${tests.total === 1 ? 'test' : 'tests'} passed.` : 'The test run completed successfully.'}</p>
    {knownPassed === null && isFailed && <p>The test output did not include a passed-test count.</p>}
    {isFailed && issues.length > 0 && <div className="run-summary-issue"><span>Main issue</span><p>{issues[0].title}</p>{issues[0].location && <code>Test file: {issues[0].location}</code>}</div>}
    {isFailed && failedNames.length > 0 && <details className="run-summary-tests"><summary>Show failed tests ({failedNames.length})</summary><ul>{failedNames.map((name, index) => <li key={`failed-${index}`}>{name}</li>)}</ul></details>}
    {tests.passed !== null && tests.passed > 0 && <details className="run-summary-tests"><summary>Show passed tests ({tests.passed})</summary>{tests.passedNames.length > 0 ? <><ul>{tests.passedNames.map((name, index) => <li key={`passed-${index}`}>{name}</li>)}</ul>{tests.passedNames.length < tests.passed && <p>Only {tests.passedNames.length} test names were included in this run’s output.</p>}</> : <p>This run saved the passed-test count, but not individual names. Rerun with a test runner that supports verbose output to capture them.</p>}</details>}
  </div>
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}

function safeFileName(value: string): string { return value.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'project' }

function buildRunReport(project: Project, runs: Run[]): string {
  const passed = runs.filter((run) => run.status === 'passed').length
  const failed = runs.filter((run) => run.status === 'failed').length
  const rows = runs.map((run) => {
    const findings = failureFindings(run)
    const findingsHtml = findings.length ? `<ul>${findings.map((finding) => `<li>${escapeHtml(finding.title)}${finding.location ? ` <code>${escapeHtml(finding.location)}</code>` : ''}</li>`).join('')}</ul>` : '<p>No failure details detected.</p>'
    const output = run.output || run.error || 'No output captured.'
    const clipped = output.length > 60000 ? `${output.slice(0, 60000)}\n[Output clipped in PDF report.]` : output
    return `<section><h2>${escapeHtml(run.kind.toUpperCase())} — ${escapeHtml(run.status.toUpperCase())}</h2><p><b>Started:</b> ${escapeHtml(new Date(run.started_at).toLocaleString())} · <b>Exit code:</b> ${run.exit_code ?? '—'}</p><p><b>Command:</b> <code>${escapeHtml(run.command)}</code></p><h3>Failure details and locations</h3>${findingsHtml}<h3>Captured output</h3><pre>${escapeHtml(clipped)}</pre></section>`
  }).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>AutoTest report</title><style>@page{size:A4;margin:16mm}body{font:12px Arial,sans-serif;color:#222;margin:36px}h1{font-size:24px}h2{font-size:17px;border-top:1px solid #ddd;padding-top:18px}h3{font-size:12px;margin:14px 0 6px}section{page-break-inside:avoid;break-inside:avoid;margin:24px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f4f6;padding:12px;font:9px Consolas,monospace}code{font:10px Consolas,monospace;color:#9b322b}li{margin:5px 0}.muted{color:#666}@media print{body{margin:0}pre{white-space:pre-wrap}}</style></head><body><h1>AutoTest AI — Test report</h1><p><b>Project:</b> ${escapeHtml(project.name)}</p><p><b>Location:</b> ${escapeHtml(project.root)}</p><p><b>Generated:</b> ${escapeHtml(new Date().toLocaleString())}</p><p><b>Runs:</b> ${runs.length} · <b>Passed:</b> ${passed} · <b>Failed:</b> ${failed}</p><p class="muted">Includes captured commands, statuses, exit codes, detected failure locations, and runner output.</p>${rows}</body></html>`
}

function RunIcon({ kind }: { kind: Run['kind'] }) { return kind === 'unit' ? <FlaskConical size={16}/> : kind === 'e2e' ? <Activity size={16}/> : <Shield size={16}/> }
function Metric({ icon, label, value, change, note, tone, chart }: { icon: ReactNode; label: string; value: string; change: string; note: string; tone: string; chart: string }) { return <div className="metric-card"><div className="metric-top"><div className={`metric-icon ${tone}`}>{icon}</div><span>{label}</span><button aria-label="Metric information"><CircleHelp size={14}/></button></div><div className="metric-main"><strong>{value}</strong><div className="metric-chart" aria-hidden="true"><Chart type={chart}/></div></div><div className="metric-bottom"><span className={`metric-change ${tone}`}>{change}</span><span>{note}</span></div></div> }
function Chart({ type }: { type: string }) { const lines: Record<string, string> = { pass: 'M1 25 C12 22 18 24 27 16 S40 18 48 12 S60 16 68 7 S79 11 89 4', time: 'M1 8 C11 9 16 16 27 13 S40 17 50 20 S61 15 68 19 S79 12 89 17', security: 'M1 6 C14 8 14 19 29 15 S40 22 53 20 S68 13 76 17 S84 13 89 12' }; return <svg viewBox="0 0 90 30" preserveAspectRatio="none"><path d={lines[type]}/></svg> }
function TestCard({ icon, tone, title, tag, detail, meta, disabled, busy = false, actionLabel = 'Run', onRun }: { icon: ReactNode; tone: string; title: string; tag: string; detail: string; meta: string; disabled: boolean; busy?: boolean; actionLabel?: string; onRun: () => void }) { return <article className={`test-card ${disabled ? 'test-card-disabled' : ''}`}><div className="test-card-top"><div className={`suite-icon ${tone}`}>{icon}</div><span className={`suite-tag ${tone}`}>{tag}</span></div><h3>{title}</h3><p>{detail}</p><div className="test-card-bottom"><span title={meta}>{meta}</span><button disabled={disabled} onClick={onRun}>{busy ? <LoadingIndicator label="Starting…" compact/> : <>{actionLabel} <ArrowRight size={14}/></>}</button></div></article> }
function Status({ status }: { status: Run['status'] }) { const Icon = status === 'passed' ? Check : status === 'failed' ? Bug : status === 'cancelled' ? X : Zap; const label = status[0].toUpperCase() + status.slice(1); return <span className={`status ${status}`}>{status === 'queued' || status === 'running' ? <LoadingIndicator label={label} compact/> : <><Icon size={13}/>{label}</>}</span> }

export default App
