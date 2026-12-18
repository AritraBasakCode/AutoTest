import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  Activity, ArrowRight, ArrowUpRight, Bug, Check, ChevronDown,
  ChevronRight, CircleHelp, Clock3, Command, FlaskConical,
  Eye, EyeOff, Folder, FolderGit2, FolderOpen, Gauge, Github, LockKeyhole, Pencil, Play, Plus, X,
  Settings2, Shield, Sparkles, TerminalSquare, Zap,
} from 'lucide-react'
import { api, type AIKind, type AIProviderSettings, type GeneratedTest, type Health, type Project, type ProjectAnalysis, type RepairedUnitTest, type Run, type Runner, type TestTemplate } from './api'
import { authLinkFlow, cachedSession, getAccessToken, setAccountPassword, signIn, signOut, signUp, supabaseAuthEnabled, supabaseAuthRequired, workspaceAuthEnabled, type WebSession } from './auth'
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
  const message = (error instanceof Error ? error.message : String(error)).trim()
  if (/too large|12,000 characters|character limit/i.test(message)) return 'This source file is too large for one draft. Choose a smaller source file and try again.'
  const transformReason = message.match(/(?:Generated test did not pass this project's .*? transform check, so it was not saved\.\s*|The configured AI provider tried two focused repairs, but the draft still does not pass the project's .*? transform check\.\s*)([\s\S]*)/i)?.[1]
  if (transformReason || /transform check|transformer rejected|TS\d+|did not pass this project/i.test(message)) {
    const detail = (transformReason || message)
      .split(/\r?\n\s*at\s+/)[0]
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 700)
    return detail ? `The generated test did not pass the project's Jest/Vitest check: ${detail}` : 'The generated test did not pass the project test check. Review the Jest/Vitest setup and try again.'
  }
  if (/unreadable|truncated|did not contain a test source|could not read/i.test(message)) return `The AI could not return or read a complete test draft. ${message.replace(/\s+/g, ' ').slice(0, 450)}`
  if (/\b(402|429)\b|quota|credits.*deplet/i.test(message)) return `The AI provider rejected the request because of its quota or rate limit: ${message.replace(/\s+/g, ' ').slice(0, 450)}`
  if (/AI provider error|Gemini|OpenRouter|AI model|configured model/i.test(message)) return `The AI provider could not generate this test: ${message.replace(/\s+/g, ' ').slice(0, 550)}`
  // Preserve backend validation, file-access, and runner errors. The former
  // catch-all discarded this detail, making unrelated failures look identical.
  const detail = message.split(/\r?\n\s*at\s+/)[0].replace(/\s+/g, ' ').trim().slice(0, 650)
  return detail ? `AutoTest could not create this test: ${detail}` : 'AutoTest could not create this test. Retry and check the project test setup.'
}

function App() {
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const [webSession, setWebSession] = useState<WebSession | null>(cachedSession)
  const [authReady, setAuthReady] = useState(!workspaceAuthEnabled)
  const [runners, setRunners] = useState<Runner[]>([])
  const [pairingCode, setPairingCode] = useState('')
  const [pairingExpiry, setPairingExpiry] = useState('')
  const [pairingBusy, setPairingBusy] = useState(false)
  const pairingRequestInFlight = useRef(false)
  const pairingAutoAttempted = useRef(false)
  const [projectSelecting, setProjectSelecting] = useState<{ runnerId: string } | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [projectDropdownOpen, setProjectDropdownOpen] = useState(false)
  const projectPickerRef = useRef<HTMLDivElement | null>(null)
  const projectPickerTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [runs, setRuns] = useState<Run[]>([])
  const loadedRunDetails = useRef(new Set<string>())
  const liveRunDetails = useRef(new Set<string>())
  const runOutputOffsets = useRef<Record<string, number>>({})
  const [analysis, setAnalysis] = useState<ProjectAnalysis | null>(null)
  const [health, setHealth] = useState<Health | null>(null)
  const [teamWorkspaceAvailable, setTeamWorkspaceAvailable] = useState(false)
  const [activeNav, setActiveNav] = useState('Dashboard')
  const [activeKind, setActiveKind] = useState<KindFilter>('all')
  const [runCodebase, setRunCodebase] = useState<'frontend' | 'backend' | 'single'>('single')
  const [selectedUnitTestFiles, setSelectedUnitTestFiles] = useState<string[]>([])
  const [selectedE2ETestFiles, setSelectedE2ETestFiles] = useState<string[]>([])
  const [e2eMode, setE2EMode] = useState<'web' | 'android'>('web')
  const [androidRunMode, setAndroidRunMode] = useState<'appium' | 'espresso'>('appium')
  const [selectedAndroidFlowFiles, setSelectedAndroidFlowFiles] = useState<string[]>([])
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
  const [testDatabaseUrlDraft, setTestDatabaseUrlDraft] = useState('')
  const [testDatabaseConfigured, setTestDatabaseConfigured] = useState(false)
  const [testDatabaseName, setTestDatabaseName] = useState<string | null>(null)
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
  const [securitySummaries, setSecuritySummaries] = useState<Record<string, string>>({})
  const [securitySummaryBusy, setSecuritySummaryBusy] = useState('')
  const [securitySummaryErrors, setSecuritySummaryErrors] = useState<Record<string, string>>({})
  const requestedSecuritySummaries = useRef(new Set<string>())
  const [repairDraft, setRepairDraft] = useState<RepairDraft | null>(null)
  const [repairingRunId, setRepairingRunId] = useState('')
  const [savingRepair, setSavingRepair] = useState(false)
  const [projectPath, setProjectPath] = useState('')
  const [projectSource, setProjectSource] = useState<'local' | 'github'>('local')
  const [githubUrl, setGithubUrl] = useState('')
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
  const [autonomousUiGoal, setAutonomousUiGoal] = useState('')
  const [autonomousUiUrl, setAutonomousUiUrl] = useState('')
  const [autonomousInputChecks, setAutonomousInputChecks] = useState(true)
  const [autonomousCreateAccount, setAutonomousCreateAccount] = useState(false)
  const [autonomousContact, setAutonomousContact] = useState('')
  const [autonomousOtp, setAutonomousOtp] = useState('')
  const [autonomousLoginUser, setAutonomousLoginUser] = useState('')
  const [autonomousLoginPassword, setAutonomousLoginPassword] = useState('')
  const [autonomousSubmitForms, setAutonomousSubmitForms] = useState(true)
  const [autonomousUiConsent, setAutonomousUiConsent] = useState(false)
  const [e2eGenerationBusy, setE2eGenerationBusy] = useState(false)
  const [e2eCodegenBusy, setE2eCodegenBusy] = useState(false)
  const [e2eCodegenPath, setE2eCodegenPath] = useState('')
  const [e2eCodegenCheckBusy, setE2eCodegenCheckBusy] = useState(false)
  const [e2eCodegenTaskId, setE2eCodegenTaskId] = useState('')
  const [e2eCodegenStatus, setE2eCodegenStatus] = useState('')
  const [androidApkPath, setAndroidApkPath] = useState('')
  const [androidFlowName, setAndroidFlowName] = useState('')
  const [androidRecorderBusy, setAndroidRecorderBusy] = useState(false)
  const [androidRecorderSetup, setAndroidRecorderSetup] = useState<{ inspector_url: string; device_name: string; apk_path: string; capabilities: Record<string, unknown>; message: string } | null>(null)
  const [androidRecordedCode, setAndroidRecordedCode] = useState('')
  const [androidSaveBusy, setAndroidSaveBusy] = useState(false)
  const [expandedRun, setExpandedRun] = useState('')
  const [expandedRunOutputReady, setExpandedRunOutputReady] = useState(false)
  const [reportBusy, setReportBusy] = useState(false)
  const [selectedReportRunIds, setSelectedReportRunIds] = useState<Set<string>>(() => new Set())
  const hasActiveRuns = runs.some((run) => run.status === 'queued' || run.status === 'running')

  useEffect(() => {
    if (!window.autotest) return
    void window.autotest.hasTeamWorkspace().then(setTeamWorkspaceAvailable).catch(() => setTeamWorkspaceAvailable(false))
  }, [])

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
    if (!workspaceAuthEnabled) return
    getAccessToken().then((token) => {
      // Invitation and recovery links must stop at the password setup screen;
      // ordinary saved sessions can enter the workspace directly.
      if (token && !authLinkFlow()) setWebSession(cachedSession())
      else setWebSession(null)
    }).catch((error: Error) => { setWebSession(null); setNotice(error.message, 'error') }).finally(() => setAuthReady(true))
  }, [])

  useEffect(() => {
    if (workspaceAuthEnabled && !webSession) return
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
    const summaries = await api.runs(selectedId)
    setRuns((current) => summaries.map((summary) => ({ ...summary, output: current.find((run) => run.id === summary.id)?.output ?? '' })))
  }, [selectedId])

  useEffect(() => {
    // Run summaries omit output to keep history polling lightweight. Clear the
    // per-run detail cache when the project changes so reopening a prior run
    // fetches its saved output from SQLite again.
    setExpandedRun('')
    setExpandedRunOutputReady(false)
    loadedRunDetails.current.clear()
    liveRunDetails.current.clear()
    runOutputOffsets.current = {}
  }, [selectedId])

  useEffect(() => {
    if (workspaceAuthEnabled && !webSession) return
    api.testTemplates().then(setUnitTestTemplates).catch(() => setUnitTestTemplates([]))
    api.geminiSettings().then((settings) => setGeminiConfigured(settings.configured)).catch(() => undefined)
    api.openRouterSettings().then((settings) => setOpenRouterConfigured(settings.configured)).catch(() => undefined)
    Promise.all((["unit", "e2e", "security"] as const).map(async (kind) => [kind, await api.aiSettings(kind)] as const))
      .then((entries) => setAIConfigs((current) => ({ ...current, ...Object.fromEntries(entries) })))
      .catch(() => undefined)
    loadProjects().catch((error: Error) => setNotice(error.message, 'error')).finally(() => setWorkspaceLoading(false))
    if (workspaceAuthEnabled) api.runners().then(setRunners).catch(() => undefined)
  }, [loadProjects, webSession])

  useEffect(() => {
    if (!workspaceAuthEnabled || !webSession) return
    const timer = window.setInterval(() => {
      loadProjects().catch(() => undefined)
      api.runners().then(setRunners).catch(() => undefined)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [loadProjects, webSession])

  useEffect(() => {
    if (workspaceAuthEnabled && !webSession) {
      setRuns([])
      return
    }
    loadRuns().catch((error: Error) => setNotice(error.message, 'error'))
    if (!hasActiveRuns) return
    const timer = window.setInterval(() => loadRuns().catch(() => undefined), 5000)
    return () => window.clearInterval(timer)
  }, [loadRuns, webSession, hasActiveRuns])

  useEffect(() => {
    setExpandedRunOutputReady(false)
    if (!expandedRun) return
    if (loadedRunDetails.current.has(expandedRun)) {
      setExpandedRunOutputReady(true)
      return
    }
    let cancelled = false
    void api.runDetail(expandedRun).then((detail) => {
      if (cancelled) return
      loadedRunDetails.current.add(expandedRun)
      if (detail.status === 'queued' || detail.status === 'running') liveRunDetails.current.add(expandedRun)
      runOutputOffsets.current[expandedRun] = detail.output.length
      setRuns((current) => current.map((run) => run.id === expandedRun ? { ...run, ...detail } : run))
      setExpandedRunOutputReady(true)
    }).catch((error: Error) => {
      if (!cancelled) setNotice(error.message, 'error')
    })
    return () => { cancelled = true }
  }, [expandedRun])

  const expandedRunStatus = runs.find((run) => run.id === expandedRun)?.status
  useEffect(() => {
    const run = runs.find((item) => item.id === expandedRun)
    if (!expandedRunOutputReady || !run || run.kind !== 'security' || ['queued', 'running'].includes(run.status)) return
    const savedSummary = securitySummaries[run.id] || run.security_summary || ''
    if (savedSummary) {
      if (!securitySummaries[run.id]) setSecuritySummaries((current) => ({ ...current, [run.id]: savedSummary }))
      return
    }
    if (requestedSecuritySummaries.current.has(run.id)) return
    const source = securityReportDetails(run.output).summary || run.output
    if (!source.trim()) return
    requestedSecuritySummaries.current.add(run.id)
    setSecuritySummaryBusy(run.id)
    setSecuritySummaryErrors((current) => ({ ...current, [run.id]: '' }))
    void api.summarizeSecurityReport(run.id, source.slice(-56000)).then((result) => {
      setSecuritySummaries((current) => ({ ...current, [run.id]: result.summary }))
    }).catch((error: Error) => {
      setSecuritySummaryErrors((current) => ({ ...current, [run.id]: error.message || 'Gemini could not prepare the summary.' }))
    }).finally(() => setSecuritySummaryBusy((current) => current === run.id ? '' : current))
  }, [expandedRun, expandedRunOutputReady, runs, securitySummaries])

  const retrySecuritySummary = (run: Run) => {
    requestedSecuritySummaries.current.delete(run.id)
    setSecuritySummaries((current) => { const next = { ...current }; delete next[run.id]; return next })
    setSecuritySummaryErrors((current) => ({ ...current, [run.id]: '' }))
    setExpandedRun('')
    window.setTimeout(() => setExpandedRun(run.id), 0)
  }
  useEffect(() => {
    if (!expandedRun || !expandedRunOutputReady) return
    if (!['queued', 'running'].includes(expandedRunStatus ?? '')) {
      if (!liveRunDetails.current.delete(expandedRun)) return
      // Fetch the final tail once after completion so the UI includes any
      // output written between the last incremental poll and process exit.
      void api.runDetail(expandedRun).then((detail) => {
        runOutputOffsets.current[expandedRun] = detail.output.length
        setRuns((current) => current.map((run) => run.id === expandedRun ? { ...run, ...detail } : run))
      }).catch(() => undefined)
      return
    }
    let polling = false
    const refreshOutput = async () => {
      if (polling) return
      polling = true
      try {
        const offset = runOutputOffsets.current[expandedRun] ?? 0
        const update = await api.runOutput(expandedRun, offset)
        runOutputOffsets.current[expandedRun] = update.next_offset
        if (update.chunk || update.reset) {
          setRuns((current) => current.map((run) => run.id === expandedRun ? {
            ...run,
            output: update.reset
              ? `[Earlier output clipped; showing the latest output.]\n${update.chunk}`
              : `${run.output}${update.chunk}`,
          } : run))
        }
      } catch { /* Run history polling will report final status; retry this small output request next interval. */ }
      finally { polling = false }
    }
    const timer = window.setInterval(() => void refreshOutput(), 5000)
    return () => window.clearInterval(timer)
  }, [expandedRun, expandedRunOutputReady, expandedRunStatus])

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
    setSelectedAndroidFlowFiles([])
    setE2EMode('web')
    setAndroidRunMode('appium')
    setAndroidApkPath('')
    setTemplateGenerationProgress('')
    setE2eBaseUrl(currentProject?.frontend_url ?? '')
    setE2eCodegenPath('')
    setE2eCodegenTaskId('')
    setE2eCodegenStatus('')
    setSavedTestConfirmation('')
    setGeneratedE2eTest(null)
    setAndroidRecorderSetup(null)
    setAndroidRecordedCode('')
    setAndroidFlowName('')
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
  const androidUiTestFiles = e2eAnalysis?.android_ui_test_files ?? []
  const androidAppiumTestFiles = e2eAnalysis?.android_appium_test_files ?? []
  const androidUiReady = Boolean(e2eAnalysis?.android_project && androidUiTestFiles.length > 0)
  const androidAppiumReady = androidAppiumTestFiles.length > 0
  const androidFilesForRun = androidRunMode === 'appium' ? androidAppiumTestFiles : androidUiTestFiles
  const androidReady = androidRunMode === 'appium' ? androidAppiumReady : androidUiReady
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
  const isAutonomousUiRun = (run: Run) => run.kind === 'e2e' && (run.command.includes('[AUTONOMOUS UI]') || Boolean(run.test_files?.some((file) => /(?:^|[\\/])autonomous-[^/\\]+\.spec\.ts$/i.test(file))))
  const pageRunKind: Run['kind'] | null = activeNav === 'Unit Tests' ? 'unit' : activeNav === 'E2E Tests' || activeNav === 'Autonomous UI' ? 'e2e' : activeNav === 'Security Tests' ? 'security' : null
  const pageRunName = activeNav === 'Unit Tests' ? 'unit test' : activeNav === 'E2E Tests' ? 'E2E test' : activeNav === 'Autonomous UI' ? 'autonomous UI' : 'security test'
  const pageRunPlural = activeNav === 'Unit Tests' ? 'unit tests' : activeNav === 'E2E Tests' ? 'E2E tests' : activeNav === 'Autonomous UI' ? 'autonomous UI tests' : 'security tests'
  const visibleRuns = useMemo(() => activeNav === 'Autonomous UI' ? runs.filter(isAutonomousUiRun) : activeNav === 'E2E Tests' ? runs.filter((run) => run.kind === 'e2e' && !isAutonomousUiRun(run)) : pageRunKind ? runs.filter((run) => run.kind === pageRunKind) : activeKind === 'all' ? runs : runs.filter((run) => run.kind === activeKind), [runs, activeKind, pageRunKind, activeNav])
  const selectedVisibleRunIds = visibleRuns.filter((run) => selectedReportRunIds.has(run.id)).map((run) => run.id)
  const allVisibleRunsSelected = visibleRuns.length > 0 && selectedVisibleRunIds.length === visibleRuns.length

  useEffect(() => {
    const currentIds = new Set(runs.map((run) => run.id))
    setSelectedReportRunIds((current) => {
      const next = new Set([...current].filter((id) => currentIds.has(id)))
      return next.size === current.size ? current : next
    })
  }, [runs])

  useEffect(() => {
    setSelectedReportRunIds(new Set())
  }, [activeKind, pageRunKind])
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
      const added = await api.addProject(projectPath.trim())
      setProjects((current) => [added, ...current.filter((item) => item.id !== added.id)])
      setSelectedId(added.id)
      setProjectPath('')
      setProjectDialog(false)
      setNotice(`Created project ${added.name}`, 'success')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setBusy(false) }
  }

  const addGitHubProject = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try {
      const added = await api.addGitHubProject(githubUrl.trim())
      setProjects((current) => [added, ...current.filter((item) => item.id !== added.id)])
      setSelectedId(added.id)
      setGithubUrl('')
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

  const startRun = async (kind: Run['kind'], confirmSecurityScope = false, onlyFiles?: string[], e2eModeOverride?: 'web' | 'android', autonomousGoal?: string, autonomousConsent = false, autonomousUrl = '', autonomousInputChecks = false, autonomousCreateAccount = false, autonomousContact = '', autonomousOtp = '', autonomousLoginUser = '', autonomousLoginPassword = '', autonomousSubmitForms = false) => {
    if (!project) { setProjectDialog(true); return }
    if (kind === 'security' && !confirmSecurityScope) { setSecurityDialog(true); return }
    const selectedE2EMode = e2eModeOverride ?? e2eMode
    if (kind === 'e2e' && selectedE2EMode === 'web' && !e2eReady && !autonomousGoal) {
      document.getElementById('e2e-test-generator')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setNotice('Record a browser flow or generate an E2E spec before running Playwright.', 'info')
      return
    }
    if (kind === 'e2e' && selectedE2EMode === 'android') {
      if (androidRunMode === 'appium' && !androidApkPath.trim()) {
        setNotice('Choose the APK used by the Android flow before running it.', 'info')
        return
      }
      if (!androidReady) {
        setNotice(androidRunMode === 'appium' ? 'Record and save an Android flow before running it.' : 'Connect an Android project with instrumentation UI tests and start an emulator or USB-debugging-enabled device.', 'info')
        return
      }
    }
    setBusy(true)
    try {
      const codebase = kind === 'e2e' ? 'frontend' : kind === 'security' ? 'single' : runCodebase
      const testFiles = autonomousGoal ? [] : onlyFiles ?? (kind === 'unit' ? selectedUnitTestFiles : kind === 'e2e' ? selectedE2EMode === 'android' ? androidRunMode === 'appium' && selectedAndroidFlowFiles.length ? selectedAndroidFlowFiles : androidFilesForRun : selectedE2ETestFiles : [])
      const run = await api.startRun(project.id, kind, confirmSecurityScope, codebase, testFiles, kind === 'e2e' ? selectedE2EMode : 'web', androidRunMode, androidApkPath.trim() || undefined, Boolean(autonomousGoal), autonomousGoal ?? '', autonomousConsent, autonomousUrl.trim(), autonomousInputChecks, autonomousCreateAccount, autonomousContact.trim(), autonomousOtp.trim(), autonomousLoginUser.trim(), autonomousLoginPassword, autonomousSubmitForms)
      if (autonomousGoal) { setAutonomousContact(''); setAutonomousOtp(''); setAutonomousLoginPassword('') }
      await loadRuns()
      setNotice(autonomousGoal ? 'Offline Playwright UI checks queued. AutoTest will launch the web project first.' : `${kind === 'security' ? 'Security assessment' : kind === 'e2e' ? 'E2E tests' : 'Unit tests'} queued`, 'success')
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
        setNotice(fresh.template_analysis_warning || 'No detected source file clearly matched a default test template. You can still select a source file and template manually, or use General unit test.', 'info')
        return
      }
      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index]
        setTemplateGenerationProgress(`Generating ${index + 1} of ${candidates.length}: ${candidate.title} · ${candidate.codebase}`)
        let stage = 'requesting the generated draft'
        try {
          const draft = await api.generateUnitTests(project.id, candidate.source_file, candidate.codebase, candidate.template_id)
          if (draft.validation?.status !== 'passed') {
            skipped.push(`${candidate.title} (${candidate.codebase}: ${draft.validation?.message ?? 'the draft was not validated'})`)
            continue
          }
          stage = 'saving the validated draft'
          await api.saveGeneratedTest(project.id, draft.file_path, draft.content, draft.codebase ?? candidate.codebase, candidate.template_id, candidate.source_file)
          saved.push(`${candidate.title} → ${draft.file_path}`)
        } catch (error) {
          errors.push(`${candidate.title} (${candidate.codebase}, while ${stage}): ${simpleGenerationIssue(error)}`)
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

  const startAndroidRecorder = async () => {
    if (!project || !androidApkPath.trim()) {
      setNotice('Choose the APK you want to test first.', 'info')
      return
    }
    setAndroidRecorderBusy(true)
    try {
      const setup = await api.startAndroidRecorder(project.id, androidApkPath.trim())
      setAndroidRecorderSetup(setup)
      setNotice('Appium Inspector is ready. Start a session, enable the WebdriverIO recorder, and perform your flow.', 'success')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setAndroidRecorderBusy(false) }
  }

  const saveAndroidFlow = async () => {
    if (!project || !androidFlowName.trim() || !androidRecordedCode.trim() || !androidApkPath.trim()) return
    setAndroidSaveBusy(true)
    try {
      const saved = await api.saveAndroidRecorder(project.id, androidFlowName.trim(), androidApkPath.trim(), androidRecordedCode)
      setAndroidRecordedCode('')
      setAndroidFlowName('')
      setSelectedAndroidFlowFiles([])
      setAnalysis(await api.analyzeProject(project.id))
      setNotice(`Saved Android flow to ${saved.file_path}. Select it below to run.`, 'success')
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setAndroidSaveBusy(false) }
  }

  const copyAndroidCapabilities = async () => {
    if (!androidRecorderSetup) return
    try {
      await navigator.clipboard.writeText(JSON.stringify(androidRecorderSetup.capabilities, null, 2))
      setNotice('Android capabilities copied.', 'success')
    } catch { setNotice('Could not access the clipboard. Select and copy the capabilities shown below.', 'info') }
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
      const [gemini, openRouter, unit, e2e, security, testDatabase] = await Promise.all([api.geminiSettings(), api.openRouterSettings(), api.aiSettings('unit'), api.aiSettings('e2e'), api.aiSettings('security'), window.autotest && !remoteRunnerMode ? api.testDatabaseSettings() : Promise.resolve(null)])
      setGeminiConfigured(gemini.configured)
      setOpenRouterConfigured(openRouter.configured)
      setAIConfigs({ unit, e2e, security })
      if (testDatabase) {
        setTestDatabaseConfigured(testDatabase.configured)
        setTestDatabaseName(testDatabase.database_name)
        setTestDatabaseUrlDraft('')
      }
      if (workspaceAuthEnabled) setRunners(await api.runners())
    } catch (error) { setNotice((error as Error).message, 'error') }
    finally { setSettingsBusy(false) }
  }

  const saveTestDatabaseUrl = async (clear = false) => {
    setSettingsBusy(true)
    try {
      const saved = await api.saveTestDatabaseSettings(clear ? '' : testDatabaseUrlDraft.trim())
      setTestDatabaseConfigured(saved.configured)
      setTestDatabaseName(saved.database_name)
      setTestDatabaseUrlDraft('')
      setNotice(clear ? 'Test database URL cleared from this computer.' : 'Test database URL saved on this computer.', 'success')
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

  const addProjectFromRunner = async (runnerId: string) => {
    setProjectSelecting({ runnerId })
    try {
      const result = await api.selectRunnerProject(runnerId)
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
      // Full logs are intentionally loaded only after an explicit report
      // request, never during ordinary history refreshes.
      const runsForReport = selectedVisibleRunIds.length
        ? visibleRuns.filter((run) => selectedReportRunIds.has(run.id))
        : visibleRuns
      const reportRuns = await Promise.all(runsForReport.map((run) => api.runDetail(run.id)))
      const aiSecuritySummaries: Record<string, string> = {}
      let securitySummaryFallbacks = 0
      await Promise.all(reportRuns.filter((run) => run.kind === 'security').map(async (run) => {
        try {
          const cachedSummary = securitySummaries[run.id] || run.security_summary || ''
          if (cachedSummary) {
            aiSecuritySummaries[run.id] = cachedSummary
            return
          }
          const savedSummary = securityReportDetails(run.output).summary
          const summaryInput = savedSummary || run.output.slice(-56000)
          if (!summaryInput.trim()) throw new Error('No saved security scan text is available.')
          const result = await api.summarizeSecurityReport(run.id, summaryInput.slice(-56000))
          aiSecuritySummaries[run.id] = result.summary
          setSecuritySummaries((current) => ({ ...current, [run.id]: result.summary }))
        } catch {
          // Do not block an export when Gemini is offline or rate-limited;
          // buildRunReport will include the original saved Strix summary instead.
          securitySummaryFallbacks += 1
        }
      }))
      const reportAnalysis = analysis ?? await api.analyzeProject(project.id)
      const report = buildRunReport(project, reportRuns, reportAnalysis, aiSecuritySummaries)
      if (window.autotest) {
        const file = await window.autotest.saveRunReport(report, `${safeFileName(project.name)}-test-report.pdf`)
        if (file) setNotice(securitySummaryFallbacks ? `Saved test report: ${file}. Gemini was unavailable, so the original Strix summary was used.` : `Saved test report: ${file}`, 'success')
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

  const toggleReportRun = (runId: string) => setSelectedReportRunIds((current) => {
    const next = new Set(current)
    if (next.has(runId)) next.delete(runId)
    else next.add(runId)
    return next
  })

  const toggleAllVisibleReportRuns = () => setSelectedReportRunIds((current) => {
    const next = new Set(current)
    if (allVisibleRunsSelected) visibleRuns.forEach((run) => next.delete(run.id))
    else visibleRuns.forEach((run) => next.add(run.id))
    return next
  })

  const handleSignOut = async () => {
    setSignOutBusy(true)
    try { await signOut() }
    finally { setWebSession(null); setSignOutBusy(false); setSettingsDialog(false) }
  }

  if (workspaceAuthEnabled && !authReady) return <main className="workspace-auth-loading"><LoadingIndicator label="Loading your workspace…"/></main>
  if (supabaseAuthRequired && !supabaseAuthEnabled) return <main className="workspace-auth-screen"><section className="workspace-auth-card"><div className="modal-kicker">WORKSPACE SIGN-IN UNAVAILABLE</div><h1>Supabase needs configuration</h1><p>Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> in the hosted frontend, then redeploy. Team access is disabled until Supabase is configured.</p></section></main>
  if (workspaceAuthEnabled && !webSession) return <WorkspaceLogin onAuthenticated={setWebSession}/>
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
        {[{ label: 'Unit Tests', kind: 'unit' as const, icon: FlaskConical }, { label: 'E2E Tests', kind: 'e2e' as const, icon: Activity }, { label: 'Autonomous UI', kind: 'autonomous' as const, icon: Sparkles }, { label: 'Security Tests', kind: 'security' as const, icon: Shield }].map(({ label, kind, icon: Icon }) => <button key={label} className={`nav-item ${activeNav === label ? 'selected' : ''}`} onClick={() => setActiveNav(label)}><Icon size={17} strokeWidth={1.8}/><span>{label}</span><em>{kind === 'autonomous' ? runs.filter(isAutonomousUiRun).length : kind === 'e2e' ? runs.filter((run) => run.kind === 'e2e' && !isAutonomousUiRun(run)).length : runs.filter((run) => run.kind === kind).length}</em></button>)}
      </nav>
      <div className="side-label nav-label">TOOLS</div>
      <nav><button className={`nav-item ${aiDialog ? 'selected' : ''}`} onClick={() => { setActiveNav('Dashboard'); setAiDialog(true) }}><Sparkles size={17} strokeWidth={1.8}/><span>AI assistant</span><small>Nemotron</small></button><button className="nav-item" onClick={removeProject} disabled={!project || busy}><Settings2 size={17}/>{busy ? <LoadingIndicator label="Working…" compact/> : <span>Remove project</span>}</button></nav>
      <div className="sidebar-bottom"><div className="usage-card"><div className="usage-title"><Activity size={14}/><b>Local runner</b><span>{health?.status === 'ok' ? 'Ready' : 'Offline'}</span></div><div className="usage-track"><span style={{ width: health?.status === 'ok' ? '100%' : '15%' }}/></div><small>SQLite · {health?.database ?? 'local data'}</small></div><button className="profile" onClick={openSettings}><div className="profile-avatar"><Settings2 size={15}/></div><span><b>App settings</b><small>AI provider keys and configuration</small></span></button></div>
    </aside>

    <main className="main-content">
      <header className="topbar"><div className="breadcrumbs"><span>Projects</span><ChevronRight size={14}/><b>{project?.name ?? 'Connect a project'}</b></div><div className="top-actions"><span className={`connection-label ${(remoteRunnerMode ? projectRunnerOnline : health?.status === 'ok') ? 'online' : ''}`}><i/>{remoteRunnerMode ? (projectRunnerOnline ? 'Local runner online' : 'Local runner offline') : (health?.status === 'ok' ? 'Local runner ready' : 'Runner offline')}</span>{teamWorkspaceAvailable && <><div className="top-divider"/><button className="help-link" onClick={() => { void window.autotest?.openTeamWorkspace().catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'Could not open hosted team workspace.', 'error')) }}><ArrowUpRight size={15}/> Team workspace</button></>}<div className="top-divider"/><button className="help-link" onClick={openSettings}><CircleHelp size={16}/> Settings</button></div></header>
      <div className="page-content">
        <div className="page-heading"><div><div className="eyebrow"><span className={`live-dot ${(remoteRunnerMode ? projectRunnerOnline : health?.status === 'ok') ? '' : 'offline'}`}/>{project ? (remoteRunnerMode ? (projectRunnerOnline ? 'PROJECT RUNNER ONLINE' : 'PROJECT RUNNER OFFLINE') : 'CONNECTED LOCAL PROJECT') : (remoteRunnerMode ? 'TEAM TEST WORKSPACE' : 'LOCAL TEST WORKSPACE')}</div><h1>{project ? (activeNav === 'Dashboard' ? project.name : `${activeNav} · ${project.name}`) : 'Connect a project'}{project && <button type="button" className="rename-project-button" aria-label="Rename project" title="Rename project" onClick={() => { setRenameDraft(project.name); setRenameDialog(true) }}><Pencil size={16}/></button>}</h1><p>{project ? activeNav === 'Dashboard' ? 'Overview of test health, suites, and recent activity.' : activeNav === 'Unit Tests' ? 'Generate, run, and review unit tests for this project.' : activeNav === 'E2E Tests' ? 'Run Web UI or Android UI end-to-end tests for this project.' : activeNav === 'Autonomous UI' ? 'Explore and validate web app journeys with a reviewable Playwright suite.' : 'Run and review security assessments for this project.' : 'Connect a JavaScript, React Native, or Swift project folder to get started.'}</p></div>{activeNav === 'Unit Tests' ? <button className="primary-button" disabled={!project || activeRun || busy || !selectedUnitScript || (remoteRunnerMode && !projectRunnerOnline)} onClick={() => startRun('unit')}>{busy ? <LoadingIndicator label="Starting…" compact/> : <><Play size={15} fill="currentColor"/> Run unit tests</>}</button> : activeNav === 'E2E Tests' && (e2eMode === 'web' ? e2eReady : androidReady) ? <button className="primary-button" disabled={!project || activeRun || busy || (e2eMode === 'web' && !e2eEligible) || (remoteRunnerMode && (!projectRunnerOnline || (e2eMode === 'android' && androidRunMode === 'appium')))} onClick={() => startRun('e2e')}>{busy ? <LoadingIndicator label="Starting…" compact/> : <><Play size={15} fill="currentColor"/> Run {e2eMode === 'web' ? 'Web UI' : androidRunMode === 'appium' ? 'Android flows' : 'Android UI'} tests</>}</button> : null}</div>

        {project ? <>
          <div className="project-banner"><div className="project-info"><div className="repo-icon"><TerminalSquare size={21}/></div><div><div className="project-name">{project.name} <span className="branch-pill"><FolderGit2 size={12}/> {project.manager}</span></div><div className="project-path">{project.root} <span className="path-dot">·</span> {project.scripts.length} test scripts discovered</div></div></div><div className="banner-divider"/><div className="runtime-info"><span className={`runtime-light ${(remoteRunnerMode ? projectRunnerOnline : health?.status === 'ok') ? '' : 'offline'}`}/><span>{remoteRunnerMode ? (projectRunnerOnline ? `Runner online · ${projectRunner?.os_name ?? 'device'}` : 'Runner offline') : (health?.status === 'ok' ? 'Local runner ready' : 'Runner starting')}</span><span className="runtime-divider">·</span><span>{aiConfigs.e2e.configured ? 'E2E AI ready' : 'E2E provider needed'}</span></div><button className="banner-action" onClick={() => setProjectDialog(true)}><Plus size={17}/></button></div>
          {projectAnalysisLoading && <div className="inline-loading"><LoadingIndicator label="Analyzing the connected project…"/></div>}
          {activeNav === 'Unit Tests' && analysis && <section className="analysis-panel"><div className="analysis-icon"><Sparkles size={17}/></div><div className="analysis-content"><div className="analysis-title">Codebase test analysis <span>{analysis.framework}</span></div><p>Found {analysis.source_file_count} source files · {analysis.unit_test_file_count} unit test files · {analysis.e2e_test_file_count} E2E test files</p>{analysis.codebases && Object.entries(analysis.codebases).map(([name, item]) => item && <div className="analysis-detections" key={name}><span>{name === 'frontend' ? 'Frontend' : 'Backend'}: <b>{item.source_file_count} source · {item.unit_test_file_count} unit tests · {item.e2e_test_file_count} E2E tests</b></span><span>Runner: <b>{item.unit_runner ?? 'not detected'}</b></span></div>)}<div className="analysis-detections"><span>Platforms: <b>{analysis.platforms.join(' + ')}</b></span><span>Unit runner: <b>{analysis.unit_runner ?? 'not detected'}</b></span></div><div className="analysis-detections"><span>E2E runner: <b>{analysis.e2e_runner ?? 'not detected'}</b></span></div>{analysis.native_test_setup && <small className="analysis-warning">Native iOS testing: {analysis.native_test_setup}. A registered React Native JavaScript test script can still run separately.</small>}{analysis.unit_test_file_count === 0 && <small className="analysis-warning">No unit tests were found in the primary codebase. Add test files before expecting meaningful pass/fail results.</small>}{analysis.missing_e2e_script && !analysis.playwright_installed && <small className="analysis-warning">No Playwright setup detected yet. Use <b>Record browser flow</b> to install Playwright and Chromium and create the first spec automatically.</small>}{analysis.template_candidates?.length ? <><small>{analysis.template_candidates.length} default test template{analysis.template_candidates.length === 1 ? '' : 's'} match detected source files. {analysis.applied_test_templates?.length ?? 0} previously saved templates are already covered.</small><div className="analysis-detections">{analysis.template_candidates.map((candidate) => <span key={`${candidate.codebase}:${candidate.template_id}`}>{candidate.title} · {candidate.codebase} · <code>{candidate.source_file}</code></span>)}</div></> : <small>{analysis.template_analysis_warning || 'No detected source file clearly matches a default template. Choose a source file and template manually, or use General unit test.'}</small>}{templateGenerationProgress && <small role="status" className="analysis-progress">{templateGenerationProgress}</small>}</div><div className="analysis-actions">{(analysis.missing_unit_script || Object.values(analysis.codebases ?? {}).some((item) => item?.missing_unit_script) || (analysis.missing_e2e_script && analysis.playwright_installed)) && <button className="setup-tests-button" disabled={analysisBusy || templateGenerationBusy} onClick={setupTestScripts}>{analysisBusy ? <LoadingIndicator label="Setting up scripts…" compact/> : <>Set up test scripts <ArrowRight size={14}/></>}</button>}<button className="setup-tests-button" disabled={templateGenerationBusy || analysisBusy || !aiConfigs.unit.configured} onClick={generateTemplateTests}>{templateGenerationBusy ? <LoadingIndicator label="Generating tests…" compact/> : <>Analyze &amp; generate default tests <ArrowRight size={14}/></>}</button></div></section>}
          {project.source_type !== 'targets' && analysis && <div className="page-generators">
            {activeNav === 'Unit Tests' && <section className="test-generator"><div><b><Sparkles size={14}/> Generate unit tests with {aiConfigs.unit.model}</b><small>Choose a reusable test template and the source file it should cover. Review, save, and run the generated script once; it will then remain in the project.</small></div>{project.frontend_root && project.backend_root && <div className="codebase-selector"><label htmlFor="unit-codebase">Unit test codebase · generation and runs</label><select id="unit-codebase" value={runCodebase} onChange={(event) => { setRunCodebase(event.target.value as 'frontend' | 'backend'); setGenerationSource(''); setGeneratedTest(null) }}><option value="frontend">Frontend · {project.frontend_root}</option><option value="backend">Backend · {project.backend_root}</option></select></div>}<div className="unit-template-picker"><label htmlFor="unit-test-template">Reusable test template</label><select id="unit-test-template" value={selectedUnitTemplateId} disabled={generationBusy || unitTestTemplates.length === 0} onChange={(event) => { setSelectedUnitTemplateId(event.target.value); setGeneratedTest(null) }}><option value="">General unit test (no template)</option>{unitTestTemplates.map((template) => <option key={template.id} value={template.id}>{template.title}</option>)}</select>{selectedUnitTemplate && <small>{selectedUnitTemplate.description} Only behavior implemented in the selected source will be tested.</small>}</div><div className="generator-controls"><div className="source-file-picker"><input aria-label="Source file path" role="combobox" aria-autocomplete="list" aria-expanded={sourceDropdownOpen && matchingGenerationSources.length > 0} aria-controls="unit-source-options" placeholder="Choose a detected source file or enter its relative path" value={generationSource} onFocus={() => setSourceDropdownOpen(true)} onBlur={() => window.setTimeout(() => setSourceDropdownOpen(false), 120)} onKeyDown={(event) => { if (event.key === 'Escape') setSourceDropdownOpen(false); if (event.key === 'ArrowDown') setSourceDropdownOpen(true) }} onChange={(event) => { setGenerationSource(event.target.value); setSourceDropdownOpen(true) }}/>{sourceDropdownOpen && matchingGenerationSources.length > 0 && <div className="source-file-options" id="unit-source-options" role="listbox" aria-label="Detected source files">{matchingGenerationSources.map((path) => <button type="button" role="option" aria-selected={generationSource === path} key={path} title={path} onMouseDown={(event) => event.preventDefault()} onClick={() => { setGenerationSource(path); setSourceDropdownOpen(false) }}>{path}</button>)}</div>}</div><button className="secondary-button" disabled={generationBusy || !generationSource.trim() || !aiConfigs.unit.configured} onClick={generateUnitTests}>{generationBusy ? <LoadingIndicator label="Generating and validating…" compact/> : !aiConfigs.unit.configured ? 'Set up unit-test provider' : 'Generate and validate'}</button></div><div className="unit-helper-files"><b>Helper files detected</b>{unitHelperFiles.length ? <ul>{unitHelperFiles.map((path) => <li key={path}><code>{path}</code></li>)}</ul> : <span>No helper files detected.</span>}</div>{savedTestConfirmation && <div role="status" className="saved-test-confirmation">{savedTestConfirmation}</div>}<small className="ai-data-note">Only the selected source and listed helper files, if any, plus compact test settings are sent to Gemini. {!aiConfigs.unit.configured && <button className="text-button" onClick={openSettings}>Configure unit-test provider</button>}</small>{generatedTest && <div className="generated-preview"><div className="generated-preview-head"><b>{generatedTest.codebase} · {generatedTest.template_id ? `${unitTestTemplates.find((template) => template.id === generatedTest.template_id)?.title ?? 'Reusable template'} · ` : ''}{generatedTest.file_path}</b><span>{generatedTest.model}</span></div><pre>{generatedTest.content}</pre>{generatedTest.validation && <div className={"generated-validation " + generatedTest.validation.status} role="status"><b>{generatedTest.validation.validator}</b><span>{generatedTest.validation.message}</span></div>}<div className="generated-preview-actions"><button className="secondary-button" onClick={() => setGeneratedTest(null)}>Discard</button><button className="primary-button" disabled={savingGeneratedTest} onClick={saveGeneratedTest}>{savingGeneratedTest ? <LoadingIndicator label="Saving…" compact/> : generatedTest.validation?.status === 'passed' ? 'Approve and save test' : 'Save unvalidated draft'}</button></div></div>}</section>}
            {activeNav === 'Autonomous UI' && <section className="test-generator autonomous-ui-generator">
              <div><b><Sparkles size={14}/> Autonomous app testing · Offline Playwright</b><small>Discovers and visits in-scope pages, checks navigation and page errors, probes visible fields, submits safe forms with generated test data, and can log in with a dedicated test account. Gemini is not used.</small></div>
              <label htmlFor="autonomous-ui-url">Website URL <span>(optional)</span></label><input id="autonomous-ui-url" type="url" autoComplete="url" value={autonomousUiUrl} onChange={(event) => setAutonomousUiUrl(event.target.value)} placeholder="https://your-authorized-site.example"/>
              <label htmlFor="autonomous-ui-goal">Optional user flow <span>(visible control labels separated by “then”)</span></label><textarea id="autonomous-ui-goal" className="e2e-flow-input" value={autonomousUiGoal} onChange={(event) => setAutonomousUiGoal(event.target.value)} placeholder="Example: Products then Search then Product details"/>
              <label className="autonomous-ui-option"><input type="checkbox" checked={autonomousInputChecks} onChange={(event) => setAutonomousInputChecks(event.target.checked)}/><span><b>Check input validation</b><small>Probes required, email, phone, length, whitespace, and safe text handling on discovered pages. Validation probes are restored and never submitted.</small></span></label>
              <label className="autonomous-ui-option"><input type="checkbox" checked={autonomousSubmitForms} onChange={(event) => setAutonomousSubmitForms(event.target.checked)}/><span><b>Submit safe forms</b><small>Uses disposable synthetic values to exercise ordinary forms. Payment, destructive, and legal-consent forms are skipped.</small></span></label>
              <label htmlFor="autonomous-ui-login-user">Test login username or email <span>(optional)</span></label><input id="autonomous-ui-login-user" type="text" autoComplete="off" value={autonomousLoginUser} onChange={(event) => setAutonomousLoginUser(event.target.value)} placeholder="Dedicated test account"/>
              <label htmlFor="autonomous-ui-login-password">Test login password <span>(optional)</span></label><input id="autonomous-ui-login-password" type="password" autoComplete="new-password" value={autonomousLoginPassword} onChange={(event) => setAutonomousLoginPassword(event.target.value)} placeholder="Dedicated test account password"/>
              <label className="autonomous-ui-option"><input type="checkbox" checked={autonomousCreateAccount} onChange={(event) => setAutonomousCreateAccount(event.target.checked)}/><span><b>Create a test account</b><small>Opt in to submitting the registration form with a disposable contact. AutoTest generates a temporary password and asks for OTP in the browser if required.</small></span></label>
              {autonomousCreateAccount && <><label htmlFor="autonomous-ui-contact">Test email or phone number</label><input id="autonomous-ui-contact" type="text" autoComplete="off" value={autonomousContact} onChange={(event) => setAutonomousContact(event.target.value)} placeholder="test@example.com or test phone number"/><label htmlFor="autonomous-ui-otp">Known test OTP <span>(optional)</span></label><input id="autonomous-ui-otp" type="password" autoComplete="one-time-code" value={autonomousOtp} onChange={(event) => setAutonomousOtp(event.target.value)} placeholder="Otherwise AutoTest asks in Chromium"/></>}
              <label className="autonomous-ui-consent"><input type="checkbox" checked={autonomousUiConsent} onChange={(event) => setAutonomousUiConsent(event.target.checked)}/> I own or am authorized to test this app. I authorize safe form submissions; they may create test data. I will use a dedicated test login and disposable account contact.</label>
              <div className="generator-controls e2e-generate-controls"><button className="primary-button" disabled={!project || busy || activeRun || !e2eEligible || remoteRunnerMode || !autonomousUiConsent || (autonomousCreateAccount && !autonomousContact.trim()) || (Boolean(autonomousLoginUser.trim()) !== Boolean(autonomousLoginPassword))} onClick={() => void startRun('e2e', false, [], 'web', autonomousUiGoal.trim() || 'Discover app pages, test navigation, validate fields, submit safe forms, and test login with supplied credentials.', autonomousUiConsent, autonomousUiUrl, autonomousInputChecks, autonomousCreateAccount, autonomousContact, autonomousOtp, autonomousLoginUser, autonomousLoginPassword, autonomousSubmitForms)}>{busy ? <LoadingIndicator label="Starting app checks…" compact/> : autonomousUiUrl.trim() ? 'Test authorized website' : 'Launch app and test user flow'}</button></div>
              <div className="ai-data-note">The crawler visits up to 60 unique in-scope routes per run and checks up to 30 safe links and 20 non-submit controls on each route. AutoTest skips destructive and financial forms, does not accept legal terms, and restricts writes to the authorized app during explicit form submissions. Login credentials, contact, and OTP are used only for this local run and are not written to the report. If OTP is needed, a prompt appears in Chromium and waits up to five minutes. Public mode requires HTTPS and restricts requests to the target host and subdomains; local mode stays on localhost. Server-side validation is checked only when a safe form is submitted.</div>
              {remoteRunnerMode && <small className="analysis-warning">Live UI runs currently require the local Windows desktop app.</small>}
            </section>}
            {activeNav === 'E2E Tests' && <section className="test-generator" id="e2e-test-generator">
              {/* From Uiverse.io by Pradeepsaranbishnoi - https://uiverse.io/Pradeepsaranbishnoi/heavy-dragonfly-92
                  MIT License, Copyright (c) Pradeepsaranbishnoi (Pradeep Saran) */}
              <div className="autotest-e2e-tabs" role="radiogroup" aria-label="Choose E2E test interface">
                <input type="radio" id="autotest-e2e-web-ui" name="autotest-e2e-interface" value="web" checked={e2eMode === 'web'} onChange={() => setE2EMode('web')}/>
                <label className="autotest-e2e-tab" htmlFor="autotest-e2e-web-ui">Web UI</label>
                <input type="radio" id="autotest-e2e-android-ui" name="autotest-e2e-interface" value="android" checked={e2eMode === 'android'} onChange={() => setE2EMode('android')}/>
                <label className="autotest-e2e-tab" htmlFor="autotest-e2e-android-ui">Android UI</label>
                <span className="autotest-e2e-glider" aria-hidden="true"/>
              </div>
              {e2eMode === 'web' ? <>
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
               </> : <>
                 <div className="android-runner-tabs" role="tablist" aria-label="Android UI test runner"><button type="button" role="tab" aria-selected={androidRunMode === 'appium'} className={androidRunMode === 'appium' ? 'active' : ''} onClick={() => setAndroidRunMode('appium')}>Record and run flows · Appium</button><button type="button" role="tab" aria-selected={androidRunMode === 'espresso'} className={androidRunMode === 'espresso' ? 'active' : ''} onClick={() => setAndroidRunMode('espresso')}>Run test suite · Espresso</button></div>
                 {androidRunMode === 'appium' ? <>
                   <div><b><Activity size={14}/> Record Android app flows</b><small>Appium Inspector can record taps, typing, and other actions into a runnable WebdriverIO script. AutoTest installs its recorder tools on first use, then saves the script with your project.</small></div>
                   <div className="generator-controls android-apk-picker"><input aria-label="Android APK path" placeholder="Path to app-debug.apk" value={androidApkPath} onChange={(event) => { setAndroidApkPath(event.target.value); setAndroidRecorderSetup(null) }}/>{window.autotest && <button type="button" className="secondary-button" onClick={async () => { const path = await window.autotest?.selectApk(); if (path) setAndroidApkPath(path) }}>Browse APK</button>}</div>
                   <div className="generator-controls e2e-generate-controls"><button type="button" className="secondary-button" disabled={androidRecorderBusy || !androidApkPath.trim() || (remoteRunnerMode && !projectRunnerOnline) || health?.status !== 'ok'} onClick={() => void startAndroidRecorder()}>{androidRecorderBusy ? <LoadingIndicator label="Setting up Appium Inspector…" compact/> : androidRecorderSetup ? 'Restart Android recorder' : 'Start Android recorder'}</button>{androidRecorderSetup && <a className="text-button" href={androidRecorderSetup.inspector_url} target="_blank" rel="noreferrer">Open Appium Inspector ↗</a>}</div>
                   {androidRecorderSetup && <>
                     <div className="e2e-recording-status" role="status"><b>Inspector ready · {androidRecorderSetup.device_name}</b><span>1. Open Inspector and create a session using the capabilities below. 2. Open the Recorder tab, select WebdriverIO and enable boilerplate. 3. Perform the app journey, then copy the generated code here. AutoTest rewrites the APK path to a per-computer environment variable.</span></div>
                     <div className="android-capabilities"><div className="generated-preview-head"><b>Session capabilities</b><button type="button" className="text-button" onClick={() => void copyAndroidCapabilities()}>Copy capabilities</button></div><pre>{JSON.stringify(androidRecorderSetup.capabilities, null, 2)}</pre></div>
                   </>}
                   <div className="e2e-ai-divider"><span>save a recorded flow</span></div>
                   <div className="generator-controls"><input aria-label="Android flow name" placeholder="Flow name, e.g. login-smoke" value={androidFlowName} onChange={(event) => setAndroidFlowName(event.target.value)}/></div>
                   <textarea className="e2e-flow-input android-flow-code" aria-label="Recorded Android flow code" placeholder="Paste the complete WebdriverIO JavaScript generated by Appium Inspector here…" value={androidRecordedCode} onChange={(event) => setAndroidRecordedCode(event.target.value)}/>
                   <div className="generator-controls e2e-generate-controls"><button type="button" className="secondary-button" disabled={androidSaveBusy || !androidFlowName.trim() || !androidRecordedCode.trim() || !androidApkPath.trim()} onClick={() => void saveAndroidFlow()}>{androidSaveBusy ? <LoadingIndicator label="Saving Android flow…" compact/> : 'Save Android flow'}</button><small>Saved under <code>.autotest/android-e2e/</code>. Inspect the script before sharing or running it.</small></div>
                   <div className="e2e-recording-status" role="status"><b>{androidAppiumTestFiles.length} recorded Android flow{androidAppiumTestFiles.length === 1 ? '' : 's'} saved</b><span>{androidAppiumReady ? 'Use the controls below to choose flows and run them on the connected device.' : 'No recorded flows yet. Select an APK, start Inspector, and save a flow.'}</span></div>
                   <div className="android-prerequisites"><b>Needs to be available on this computer</b><span>Node.js/npm, Android SDK with <code>adb</code>, a booted emulator or USB-debugging-enabled phone, and the APK to test. AutoTest downloads Appium and UiAutomator2 into its own data folder on first recorder use.</span><span>Inspector recording is local desktop only. The Android Appium flow runner currently runs saved WebdriverIO flows against the selected APK on the connected device.</span></div>
                 </> : <>
                   <div><b><Activity size={14}/> Android UI test suite · Espresso</b><small>Runs instrumented Android tests from the Gradle project on a connected emulator or USB-debugging-enabled phone.</small></div>
                   <div className="android-prerequisites"><b>Required on the test computer</b><span>Java JDK, Android SDK Platform Tools (adb), and a running emulator or connected Android device.</span><span>Tests must exist under the Android module’s <code>src/androidTest</code> folder. AutoTest runs <code>connectedDebugAndroidTest</code>.</span></div>
                   <div className="e2e-recording-status" role="status"><b>{e2eAnalysis?.android_project ? `${androidUiTestFiles.length} Android UI test files detected` : 'Android Gradle project not detected'}</b><span>{androidUiReady ? 'All detected instrumentation tests will run. Ensure the emulator is booted and visible in `adb devices`.' : e2eAnalysis?.android_project ? 'Add Espresso/instrumentation UI tests under app/src/androidTest, then refresh project analysis.' : 'Connect a React Native app with its android folder, or connect an Android Gradle project folder.'}</span></div>
                 </>}
              </>}
            </section>}
          </div>}
          {activeNav === 'Dashboard' && <>
            <section className="metrics-grid"><Metric icon={<Check size={17}/>} label="Pass rate" value={passRate} change={`${passed} passed`} note={`${completed.length} completed runs`} tone="green" chart="pass"/><Metric icon={<Clock3 size={17}/>} label="Average runtime" value={avgDuration} change={`${runs.length} total`} note="for this project" tone="blue" chart="time"/><Metric icon={<Sparkles size={17}/>} label="Unit-test draft model" value={aiConfigs.unit.configured ? 'Ready' : 'Setup'} change={aiConfigs.unit.model} note="Unit-test drafts" tone="orange" chart="security"/></section>
            <section className="test-cards-section"><div className="section-heading"><div><h2>Run a test suite</h2><p>Choose a test type to open its page and run it.</p></div></div><div className="test-cards">
              <TestCard icon={<FlaskConical size={18}/>} tone="purple" title="Unit tests" tag="UNIT" detail="Generate, choose files, and run unit tests." meta={selectedUnitScript ? `${selectedUnitAnalysis?.package_manager ?? project.manager} · ${selectedUnitScript}` : 'Test script setup required'} disabled={false} actionLabel="Open" onRun={() => setActiveNav('Unit Tests')}/>
              <TestCard icon={<Activity size={18}/>} tone="blue" title="E2E tests" tag="WEB + ANDROID" detail="Record browser flows with Playwright or Android flows with Appium; Espresso suites are also supported." meta={`${e2eTestFiles.length} Web UI specs · ${androidAppiumTestFiles.length} Appium flows · ${androidUiTestFiles.length} Espresso files`} disabled={false} actionLabel="Open" onRun={() => setActiveNav('E2E Tests')}/>
              <TestCard icon={<Sparkles size={18}/>} tone="purple" title="Autonomous UI" tag="GEMINI + PLAYWRIGHT" detail="Launch the local web app and let Gemini explore its visible UI live." meta={`${runs.filter(isAutonomousUiRun).length} previous live runs`} disabled={false} actionLabel="Open" onRun={() => setActiveNav('Autonomous UI')}/>
              <TestCard icon={<LockKeyhole size={18}/>} tone="orange" title="Security tests" tag={securityReady ? 'READY' : 'SETUP'} detail="Strix scans locally and sends model requests directly to Gemini." meta={securitySetupState} disabled={false} actionLabel="Open" onRun={() => setActiveNav('Security Tests')}/>
            </div></section>
          </>}
          {activeNav === 'Unit Tests' && <section className="test-cards-section suite-page-section"><div className="section-heading"><div><h2>Run unit tests</h2><p>Run the test script for the selected codebase and review its results.</p></div></div>{(selectedUnitAnalysis?.unit_test_files?.length ?? 0) > 0 && selectedUnitAnalysis?.package_manager !== 'swiftpm' && selectedUnitAnalysis?.package_manager !== 'xcode' && <details className="unit-file-selection"><summary>Select specific unit test files <span>{selectedUnitTestFiles.length ? `${selectedUnitTestFiles.length} selected` : 'All files will run'}</span></summary><p>Choose files to run only those tests. Leave all unchecked to run the full unit-test suite.</p><div className="unit-file-list">{selectedUnitAnalysis!.unit_test_files.map((path) => <label key={path}><input type="checkbox" checked={selectedUnitTestFiles.includes(path)} onChange={(event) => setSelectedUnitTestFiles((current) => event.target.checked ? [...current, path] : current.filter((file) => file !== path))}/><code title={path}>{path}</code></label>)}</div><button type="button" className="text-button" onClick={() => setSelectedUnitTestFiles([])}>Clear selection (run all)</button></details>}<div className="test-cards"><TestCard icon={<FlaskConical size={18}/>} tone="purple" title="Unit tests" tag="UNIT" detail="Runs the discovered script in the selected codebase." meta={selectedUnitScript ? `${selectedUnitAnalysis?.package_manager ?? project.manager} run ${selectedUnitScript}` : 'Add test:unit or test script'} disabled={!selectedUnitScript || activeRun || busy} busy={busy} actionLabel={selectedUnitTestFiles.length ? `Run ${selectedUnitTestFiles.length} selected` : 'Run unit tests'} onRun={() => startRun('unit')}/></div></section>}
          {activeNav === 'E2E Tests' && <section className="test-cards-section suite-page-section"><div className="section-heading"><div><h2>{e2eMode === 'web' ? 'Run Web UI tests' : 'Run Android UI tests'}</h2><p>{e2eMode === 'web' ? 'Run Playwright browser tests against the connected frontend.' : androidRunMode === 'appium' ? 'Replay Appium flows on the APK and Android device selected above.' : 'Run Gradle instrumentation UI tests on a connected Android emulator or device.'}</p></div></div>{e2eMode === 'web' ? <>{e2eTestFiles.length > 0 && <details className="unit-file-selection e2e-file-selection"><summary>Select specific E2E test files <span>{selectedE2ETestFiles.length ? `${selectedE2ETestFiles.length} selected` : 'All files will run'}</span></summary><p>Choose Playwright spec files to run only those tests. Leave all unchecked to run the full E2E suite.</p><div className="unit-file-list">{e2eTestFiles.map((path) => <label key={path}><input type="checkbox" checked={selectedE2ETestFiles.includes(path)} onChange={(event) => setSelectedE2ETestFiles((current) => event.target.checked ? [...current, path] : current.filter((file) => file !== path))}/><code title={path}>{path}</code></label>)}</div><button type="button" className="text-button" onClick={() => setSelectedE2ETestFiles([])}>Clear selection (run all)</button></details>}<div className="test-cards"><TestCard icon={<Activity size={18}/>} tone="blue" title="Web UI E2E" tag="PLAYWRIGHT" detail="Runs browser specs on the connected computer. First use installs Playwright and Chromium automatically." meta={!e2eEligible ? 'Connect a frontend or app folder' : e2eAnalysis?.e2e_script ? `${e2eAnalysis.package_manager} run ${e2eAnalysis.e2e_script}` : e2eReady ? `${e2eAnalysis?.e2e_test_file_count} Playwright specs ready` : 'Record a browser flow to create the first spec'} disabled={!e2eEligible || !analysis || activeRun || busy || (remoteRunnerMode ? !projectRunnerOnline : health?.status !== 'ok')} busy={busy} actionLabel={e2eReady ? (selectedE2ETestFiles.length ? `Run ${selectedE2ETestFiles.length} selected` : 'Run Web UI tests') : 'Record a flow'} onRun={() => { setE2EMode('web'); if (e2eReady) void startRun('e2e'); else { document.getElementById('e2e-test-generator')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); setNotice('Enter your app URL and record a browser flow to create the first E2E spec.', 'info') } }}/></div></>  : <>{androidRunMode === 'appium' ? <>
            {androidAppiumTestFiles.length > 0 && <details className="unit-file-selection e2e-file-selection" open><summary>Select recorded Android flows <span>{selectedAndroidFlowFiles.length ? `${selectedAndroidFlowFiles.length} selected` : 'All flows will run'}</span></summary><p>Choose recorded flows to run. Leave all unchecked to run every saved flow.</p><div className="unit-file-list">{androidAppiumTestFiles.map((path) => <label key={path}><input type="checkbox" checked={selectedAndroidFlowFiles.includes(path)} onChange={(event) => setSelectedAndroidFlowFiles((current) => event.target.checked ? [...current, path] : current.filter((file) => file !== path))}/><code title={path}>{path}</code></label>)}</div><button type="button" className="text-button" onClick={() => setSelectedAndroidFlowFiles([])}>Clear selection (run all)</button></details>}
            <div className="test-cards"><TestCard icon={<Activity size={18}/>} tone="blue" title="Recorded Android flows" tag="APPIUM" detail="Replays saved WebdriverIO flows against the APK on a connected Android device." meta={!androidApkPath.trim() ? 'Choose the APK above' : androidAppiumReady ? `${androidAppiumTestFiles.length} saved flow files · connected device required` : 'Record and save an Android flow above'} disabled={!androidAppiumReady || !androidApkPath.trim() || activeRun || busy || remoteRunnerMode || health?.status !== 'ok'} busy={busy} actionLabel={androidAppiumReady ? (selectedAndroidFlowFiles.length ? `Run ${selectedAndroidFlowFiles.length} selected` : 'Run Android flows') : 'Record a flow'} onRun={() => { if (androidAppiumReady && androidApkPath.trim()) void startRun('e2e'); else { document.getElementById('e2e-test-generator')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); setNotice('Choose an APK, record a flow in Appium Inspector, and save the generated script first.', 'info') } }}/></div>
          </> : <>
            <details className="unit-file-selection e2e-file-selection" open><summary>Android UI test files ({androidUiTestFiles.length})</summary>{androidUiTestFiles.length ? <ul>{androidUiTestFiles.map((path) => <li key={path}><code>{path}</code></li>)}</ul> : <p>No files found. Add Android instrumentation tests under app/src/androidTest.</p>}</details><div className="test-cards"><TestCard icon={<Activity size={18}/>} tone="blue" title="Android UI E2E" tag="ESPRESSO" detail="Builds and runs Android instrumentation UI tests with the Gradle wrapper." meta={!e2eAnalysis?.android_project ? 'Android Gradle project not detected' : androidUiReady ? `${androidUiTestFiles.length} UI test files · connected device required` : 'Instrumentation UI tests required'} disabled={!androidUiReady || activeRun || busy || (remoteRunnerMode ? !projectRunnerOnline : health?.status !== 'ok')} busy={busy} actionLabel={androidUiReady ? 'Run Android UI tests' : 'Setup Android UI tests'} onRun={() => { setE2EMode('android'); if (androidUiReady) void startRun('e2e'); else setNotice('Add Espresso/instrumentation test classes under app/src/androidTest, start an Android emulator, then refresh analysis.', 'info') }}/></div>
          </>}</>}</section>}
          {activeNav === 'Security Tests' && <section className="test-cards-section suite-page-section"><div className="section-heading"><div><h2>Run security tests</h2><p>Scan the connected project in the scoped Docker sandbox.</p></div></div><div className="test-cards"><TestCard icon={<LockKeyhole size={18}/>} tone="orange" title="Security assessment" tag={securityReady ? 'READY' : 'SETUP'} detail="Strix runs on the connected computer and sends model requests directly to Gemini." meta={securitySetupState} disabled={busy || activeRun} busy={busy} actionLabel={remoteRunnerMode && !projectRunnerOnline ? 'Connect runner' : !securityRuntimeReady ? 'Review setup' : !securityKeyReady ? (remoteRunnerMode ? 'Set up Gemini key' : 'Configure') : 'Run security scan'} onRun={() => { if (remoteRunnerMode && !projectRunnerOnline) setNotice('Start AutoTest AI on the project computer and wait for its runner to come online.', 'info'); else if (!securityRuntimeReady) setNotice(remoteRunnerMode ? 'The connected computer needs Strix installed and Docker running.' : 'Security scans need Strix and a running Docker Desktop.', 'info'); else if (!securityKeyReady) { if (remoteRunnerMode) setNotice('Open the AutoTest AI tray menu and choose “Configure Gemini key for security scans”.', 'info'); else void openSettings() } else setSecurityDialog(true) }}/></div></section>}
          <section className="runs-section"><div className="section-heading runs-heading"><div><h2>{activeNav === 'Dashboard' ? 'Recent activity' : `Recent ${pageRunName} activity`}</h2><p>{activeNav === 'Dashboard' ? 'The latest results from every test type.' : `Only ${pageRunName} results for this project.`}</p></div><div className="run-actions">{selectedVisibleRunIds.length > 0 && <><span className="report-selection-count">{selectedVisibleRunIds.length} selected</span><button className="text-button" disabled={reportBusy} onClick={() => setSelectedReportRunIds(new Set())}>Clear</button></>}<button className="secondary-button" title="For security runs, Gemini turns the saved Strix summary into a readable PDF overview." disabled={!visibleRuns.length || reportBusy} onClick={exportRunReport}>{reportBusy ? <LoadingIndicator label="Preparing PDF…" compact/> : selectedVisibleRunIds.length ? `Export ${selectedVisibleRunIds.length} selected` : window.autotest ? 'Export PDF report' : 'Download PDF report'}</button></div></div>
            <p className="report-selection-hint">Select runs to include in the PDF. If none are selected, the report includes all runs shown here.</p>
            {activeNav === 'Dashboard' && <div className="run-filters">{(['all', 'unit', 'e2e', 'security'] as const).map((kind) => <button key={kind} className={activeKind === kind ? 'filter-active' : ''} onClick={() => setActiveKind(kind)}>{kind === 'all' ? 'All runs' : kind === 'e2e' ? 'E2E' : kind === 'security' ? 'Security' : 'Unit'}</button>)}</div>}
            <div className="run-table"><div className="table-head"><span className="report-select-cell"><input type="checkbox" aria-label="Select all visible runs for PDF" checked={allVisibleRunsSelected} onChange={toggleAllVisibleReportRuns}/></span><span>RUN</span><span>TYPE</span><span>STATUS</span><span>STARTED</span><span/></div>
              {visibleRuns.length ? visibleRuns.map((run) => {
                const isExpanded = expandedRun === run.id
                const outputId = `run-output-${run.id}`
                const repairTarget = failedUnitTestTarget(run, project, analysis)
                const runFiles = run.kind === 'unit' ? unitTestFilesForRun(run) : []
                const runSources = run.kind === 'unit' ? unitSourceFilesForRun(run, analysis) : { files: [], fromCoverage: false }
                const runTestAreas = run.kind === 'unit' ? unitTestAreasForRun(run, runFiles) : []
                const toggleRun = () => setExpandedRun((current) => current === run.id ? '' : run.id)
                return <div className="run-row-wrap" key={run.id}><div className="report-select-cell run-select-cell"><input type="checkbox" aria-label={`Include ${run.kind} run from ${new Date(run.started_at).toLocaleString()} in PDF`} checked={selectedReportRunIds.has(run.id)} onChange={() => toggleReportRun(run.id)}/></div><div className="run-row" role="button" tabIndex={0} aria-expanded={isExpanded} aria-controls={outputId} onClick={toggleRun} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleRun() } }}><div className="run-title"><div className={`run-icon ${run.kind}`}><RunIcon kind={run.kind}/></div><div><b>{isAutonomousUiRun(run) ? 'Autonomous UI tests' : run.kind === 'unit' ? 'Unit tests' : run.kind === 'e2e' ? 'E2E tests' : 'Security assessment'}</b><small>{run.command}</small></div></div><span className={`type-label ${run.kind}`}>{isAutonomousUiRun(run) ? 'AUTONOMOUS UI' : run.kind.toUpperCase()}</span><span><Status status={run.status}/></span><span className="time-label">{new Date(run.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span><span className="row-arrow" aria-hidden="true"><ArrowUpRight size={16}/></span></div>{isExpanded && <div className="run-output" id={outputId}><div className="output-bar"><span>RUN OUTPUT</span>{run.exit_code !== null && <b>Exit code {run.exit_code}</b>}{['queued', 'running'].includes(run.status) && <button disabled={cancellingRunId === run.id} onClick={() => cancelRun(run)}>{cancellingRunId === run.id ? <LoadingIndicator label="Cancelling…" compact/> : 'Cancel run'}</button>}{run.status === 'failed' && <button className="ai-explain" disabled={!!aiBusyRun} title={openRouterConfigured ? 'Ask Nemotron to explain this failed run' : 'Ask the workspace owner to configure OpenRouter first'} onClick={() => explainRun(run)}><Sparkles size={12}/>{aiBusyRun === run.id ? <LoadingIndicator label="Asking Nemotron…" compact/> : 'Explain with AI'}</button>}{repairTarget && <button className="repair-unit-test" disabled={Boolean(repairingRunId) || !aiConfigs.unit.configured} title={`AI will update only ${repairTarget.filePath}`} onClick={() => void repairFailedTest(run, repairTarget)}><Sparkles size={12}/>{repairingRunId === run.id ? <LoadingIndicator label="Preparing test-only fix…" compact/> : 'Fix test file with AI'}</button>}</div>{run.error && <p className="run-error">{run.error}</p>}{run.kind === 'unit' && <div className="run-context-grid"><details className="run-test-files" open={runFiles.length > 0 && runFiles.length <= 6}><summary>Unit test files run ({runFiles.length})</summary>{runFiles.length ? <ul>{runFiles.map((path) => <li key={path}><code>{path}</code></li>)}</ul> : <p>This older run did not save its file list. Rerun the unit tests to see which files were included.</p>}</details><details className="run-test-files run-source-files" open={runSources.files.length > 0 && runSources.files.length <= 6}><summary>{runSources.fromCoverage ? 'Source files covered' : 'Related source files'} ({runSources.files.length})</summary>{runSources.files.length ? <><ul>{runSources.files.map((path) => <li key={path}><code>{path}</code></li>)}</ul>{!runSources.fromCoverage && <p>Matched from imports in the test files or matching filenames. Exact executed-line coverage is shown only when the test runner produces a coverage report.</p>}</> : <p>No source-file coverage was reported or matched to these tests. The runner output below may include coverage details.</p>}</details><details className="run-test-files run-test-intent" open={runTestAreas.length > 0 && runTestAreas.length <= 8}><summary>Test areas targeted ({runTestAreas.length})</summary>{runTestAreas.length ? <ul>{runTestAreas.map((area) => <li key={area}>{area}</li>)}</ul> : <p>The test output did not identify a test area.</p>}</details></div>}{(run.status === 'failed' || run.status === 'passed') && <RunSummary run={run}/>}<pre>{run.output || (run.status === 'queued' || run.status === 'running' ? <LoadingIndicator label="Waiting for process output…" compact/> : 'No output was captured.')}</pre>{run.kind === 'security' && <SecurityRunOverview run={run} aiSummary={securitySummaries[run.id] ?? ''} aiBusy={securitySummaryBusy === run.id} aiError={securitySummaryErrors[run.id] ?? ''} onRetry={() => retrySecuritySummary(run)}/>}{run.kind !== 'security' && run.status === 'failed' && <RunDiagnosis run={run}/>}{typeof aiAnswer[run.id] === 'string' && <div className="ai-answer"><b><Sparkles size={13}/> Nemotron analysis</b><p>{aiAnswer[run.id]}</p></div>}{repairDraft?.runId === run.id && <div className="repair-test-preview"><div><b>Suggested test-file change</b><span>{repairDraft.file_path}</span></div><p>Only this test file will be updated. App code, setup files, and dependencies will stay untouched.</p>{repairDraft.validation && <small>{repairDraft.validation.message}</small>}<pre>{repairDraft.content}</pre><div className="repair-test-actions"><button type="button" className="secondary-button" disabled={savingRepair} onClick={() => setRepairDraft(null)}>Discard</button><button type="button" className="primary-button" disabled={savingRepair} onClick={() => void applyRepair()}>{savingRepair ? <LoadingIndicator label="Updating test file…" compact/> : 'Apply test-only fix'}</button></div></div>}</div>}</div>
              }) : <div className="empty-runs"><Activity size={20}/><b>No {activeNav === 'Dashboard' ? 'test' : pageRunPlural} runs yet</b><span>{activeNav === 'Dashboard' ? 'Choose a test suite above to get started.' : `Start ${pageRunPlural} to see the results here.`}</span></div>}
            </div>
          </section>
        </> : <div className="welcome-card"><div className="welcome-icon"><FolderGit2 size={24}/></div><h2>Create a project</h2><p>Browse to a local folder or clone a public GitHub repository. The selected project is run locally by AutoTest AI.</p><button className="primary-button" onClick={() => setProjectDialog(true)}><Plus size={15}/> Connect project</button><small>Current support: package.json projects, Swift Packages, and Xcode source analysis.</small></div>}
        <footer className="footer"><span><span className={`footer-dot ${health?.status === 'ok' ? '' : 'offline'}`}/> {health?.status === 'ok' ? 'Local runner connected' : 'Local API unavailable'}</span><span>AutoTest AI <b>0.2.0</b></span></footer>
      </div>
    </main>

    {projectDialog && supabaseAuthEnabled && !window.autotest && <RunnerConnectDialog pairingCode={pairingCode} pairingExpiry={pairingExpiry} pairingBusy={pairingBusy} projectSelecting={projectSelecting} revokingRunnerId={revokingRunnerId} runners={runners} serverUrl={(import.meta.env.VITE_API_URL?.trim() || `${window.location.origin}/api`).replace(/\/api\/?$/, '')} onCreateCode={createRunnerPairingCode} onAddProject={addProjectFromRunner} onRevoke={revokeRunner} onClose={() => setProjectDialog(false)}/>}
    {projectDialog && (!supabaseAuthEnabled || window.autotest) && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setProjectDialog(false)}><form className="modal project-connect-modal" onSubmit={projectSource === 'local' ? addProject : addGitHubProject}><button type="button" className="modal-close" onClick={() => setProjectDialog(false)} aria-label="Close"><X size={18}/></button><div className="modal-kicker">ADD A PROJECT</div><h2>Create a project</h2><p>Choose a folder already on this machine, or clone a public GitHub repository into AutoTest AI’s local workspace.</p><div className="connect-tabs"><button type="button" className={projectSource === 'local' ? 'active' : ''} onClick={() => setProjectSource('local')}><FolderOpen size={14}/> Local folder</button><button type="button" className={projectSource === 'github' ? 'active' : ''} onClick={() => setProjectSource('github')}><Github size={14}/> GitHub</button></div>{projectSource === 'local' ? <><label htmlFor="project-path">Selected project folder</label><div className="folder-selected"><input id="project-path" placeholder={navigator.platform.startsWith('Win') ? 'C:\\Users\\you\\Projects\\my-app' : '/Users/you/Projects/my-app'} value={projectPath} onChange={(event) => setProjectPath(event.target.value)}/><button type="button" className="secondary-button" onClick={() => chooseFolder(setProjectPath)}><Folder size={14}/> Browse</button></div><div className="modal-note">Choose the project’s top-level folder. AutoTest will analyze the codebases and test scripts inside that folder.</div><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setProjectDialog(false)}>Cancel</button><button className="primary-button" disabled={busy || !projectPath.trim()}>{busy ? <LoadingIndicator label="Connecting…" compact/> : 'Connect project'}</button></div></> : <><label htmlFor="github-url">GitHub repository URL</label><input id="github-url" autoFocus placeholder="https://github.com/owner/repository" value={githubUrl} onChange={(event) => setGithubUrl(event.target.value)}/><div className="modal-note">Enter a public GitHub repository URL to clone its source and run tests. AutoTest will inspect the repository structure and detect conventional app and backend folders. Private repositories are not supported yet.</div><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setProjectDialog(false)}>Cancel</button><button className="primary-button" disabled={busy || !githubUrl.trim()}><Github size={14}/>{busy ? <LoadingIndicator label="Cloning…" compact/> : 'Clone repository'}</button></div></>}</form></div>}

    {securityDialog && <div className="modal-backdrop"><div className="modal"><button className="modal-close" onClick={() => setSecurityDialog(false)} aria-label="Close"><X size={18}/></button><div className="modal-kicker security-kicker">AUTHORIZED SECURITY TEST</div><h2>Confirm scan scope</h2><p>Strix runs on the connected computer in Docker and scans the registered source folders. It sends model requests directly to Google Gemini using the key saved on that computer. Render still queues the job and stores its status/output, but it does not proxy the model traffic. For React Native, Strix inspects source/configuration but does not build or instrument a mobile app or emulator.</p><div className="scope-box"><Shield size={16}/><div><b>{project?.name}</b><small>{project?.frontend_root || project?.root}</small></div></div>{project?.backend_root && project.backend_root !== (project.frontend_root || project.root) && <div className="scope-box"><Shield size={16}/><div><b>Registered backend source</b><small>{project.backend_root}</small></div></div>}{project?.backend_url && analysis?.react_native && <div className="scope-box"><Shield size={16}/><div><b>Registered backend API target</b><small>{project.backend_url}</small></div></div>}<div className="modal-note">Only assess systems you own or are authorized to test. Strix and Google Gemini receive project context for the assessment. The Gemini key remains in the connected computers secure credential store. This quick scan is capped at $<b>{securityBudget}</b> total model spend for the scan; it may stop early at that cap.{aiConfigs.security.provider === 'gemini' && <> Gemini Flash can refuse some security-agent requests. Gemini Flash Cyber is restricted to approved Fairwind partners.</>} Review Strix findings and repository changes after the run.</div><div className="modal-actions"><button className="secondary-button" onClick={() => setSecurityDialog(false)}>Cancel</button><button className="primary-button security-button" disabled={busy} onClick={() => startRun('security', true)}>{busy ? <LoadingIndicator label="Starting scan…" compact/> : <><Play size={14} fill="currentColor"/> Confirm and scan</>}</button></div></div></div>}

    {settingsDialog && <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setSettingsDialog(false)}><div className="modal ai-settings-modal"><button type="button" className="modal-close" onClick={() => setSettingsDialog(false)} aria-label="Close"><X size={18}/></button><div className="modal-kicker">AI CONFIGURATION</div><h2>Workspace AI settings</h2>{settingsBusy && <LoadingIndicator label="Loading workspace settings…" compact/>}<p>Gemini handles codebase template analysis and test generation. Nemotron via OpenRouter handles test-run explanations and small assistant tasks. E2E generation and security use Gemini. Keys stay on the backend and are never shown to teammates.</p><section className="account-settings-section"><div className="account-settings-heading"><h3>Account</h3><small>Your signed-in account</small></div><div className="account-settings-content"><div><span>Email address</span><b>{webSession?.user.email ?? 'Email unavailable'}</b></div><button type="button" className="secondary-button" disabled={signOutBusy} onClick={() => void handleSignOut()}>{signOutBusy ? <LoadingIndicator label="Signing out…" compact/> : 'Sign out'}</button></div></section><div className="theme-setting"><div><b>Appearance</b><small>Choose the look for this app. Saved on this computer.</small></div><label className="autotest-theme-switch" title={theme === 'dark' ? 'Dark theme' : 'Light theme'}><span className="autotest-theme-switch-sun" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="#ffd43b"><circle r="5" cy="12" cx="12"/><path d="m21 13h-1a1 1 0 0 1 0-2h1a1 1 0 0 1 0 2zm-17 0h-1a1 1 0 0 1 0-2h1a1 1 0 0 1 0 2zm13.66-5.66a1 1 0 0 1-.66-.29 1 1 0 0 1 0-1.41l.71-.71a1 1 0 1 1 1.41 1.41l-.71.71a1 1 0 0 1-.75.29zm-12.02 12.02a1 1 0 0 1-.71-.29 1 1 0 0 1 0-1.41l.71-.66a1 1 0 0 1 1.41 1.41l-.71.71a1 1 0 0 1-.7.24zm6.36-14.36a1 1 0 0 1-1-1v-1a1 1 0 0 1 2 0v1a1 1 0 0 1-1 1zm0 17a1 1 0 0 1-1-1v-1a1 1 0 0 1 2 0v1a1 1 0 0 1-1 1zm-5.66-14.66a1 1 0 0 1-.7-.29l-.71-.71a1 1 0 0 1 1.41-1.41l.71.71a1 1 0 0 1 0 1.41 1 1 0 0 1-.71.29zm12.02 12.02a1 1 0 0 1-.7-.29l-.66-.71a1 1 0 0 1 1.36-1.36l.71.71a1 1 0 0 1 0 1.41 1 1 0 0 1-.71.24z"/></g></svg></span><span className="autotest-theme-switch-moon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 384 512"><path d="m223.5 32c-123.5 0-223.5 100.3-223.5 224s100 224 223.5 224c60.6 0 115.5-24.2 155.8-63.4 5-4.9 6.3-12.5 3.1-18.7s-10.1-9.7-17-8.5c-9.8 1.7-19.8 2.6-30.1 2.6-96.9 0-175.5-78.8-175.5-176 0-65.8 36-123.1 89.3-153.3 6.1-3.5 9.2-10.5 7.7-17.3s-7.3-11.9-14.3-12.5c-6.3-.5-12.6-.8-19-.8z"/></svg></span><input type="checkbox" className="autotest-theme-switch-input" aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} checked={theme === 'dark'} onChange={(event) => setTheme(event.target.checked ? 'dark' : 'light')}/><span className="autotest-theme-switch-slider" aria-hidden="true"/></label></div>
      {window.autotest && !remoteRunnerMode && <section className="account-settings-section test-database-settings"><div className="account-settings-heading"><h3>Unit-test database</h3><small>Local desktop only</small></div><p>Optionally set the TEST_DATABASE_URL used by unit-test commands. Use a dedicated test database; AutoTest accepts database names containing “test” and never uses this URL for its own history.</p><div className="test-database-status"><b>{testDatabaseConfigured ? `Configured · ${testDatabaseName}` : 'Not configured'}</b><span>The saved URL is hidden after saving and stays on this computer.</span></div><label htmlFor="test-database-url">PostgreSQL test database URL</label><input id="test-database-url" type="password" autoComplete="new-password" spellCheck={false} value={testDatabaseUrlDraft} onChange={(event) => setTestDatabaseUrlDraft(event.target.value)} placeholder={testDatabaseConfigured ? 'Enter a new URL to replace the saved one' : 'postgresql://user:password@localhost:5432/project_test?schema=public'} disabled={settingsBusy}/><div className="test-database-actions"><button type="button" className="primary-button" disabled={settingsBusy || !testDatabaseUrlDraft.trim()} onClick={() => void saveTestDatabaseUrl()}>{settingsBusy ? <LoadingIndicator label="Saving…" compact/> : 'Save test database URL'}</button>{testDatabaseConfigured && <button type="button" className="secondary-button" disabled={settingsBusy} onClick={() => void saveTestDatabaseUrl(true)}>Clear saved URL</button>}</div></section>}      <div className={`managed-key-status ${geminiConfigured ? 'ready' : 'missing'}`}><span>{window.autotest ? (geminiConfigured ? 'Gemini key is configured in this desktop app.' : 'Gemini key is not configured in this desktop app.') : (geminiConfigured ? 'Team Gemini key is configured on the server.' : 'Team Gemini key has not been configured on the server.')}</span><small>{window.autotest ? 'The local API reads GEMINI_API_KEY from this computer’s AutoTest settings file.' : 'The key is managed outside this app and is never shown to teammates.'}</small></div>
      <div className={`managed-key-status ${openRouterConfigured ? 'ready' : 'missing'}`}><span>{openRouterConfigured ? 'OpenRouter key is configured for Nemotron explanations.' : 'OpenRouter key is missing; Nemotron explanations are unavailable.'}</span><small>Unit-test generation, codebase template analysis, E2E generation, and security use Gemini.</small></div>
      <AIProviderEditor kind="unit" title="Unit-test generation" config={aiConfigs.unit} busy={settingsBusy} localDesktop={Boolean(window.autotest)} onChange={(update) => updateAIConfig('unit', update)} onSave={() => saveAIConfig('unit')}/>
      <AIProviderEditor kind="e2e" title="E2E-test generation" config={aiConfigs.e2e} busy={settingsBusy} localDesktop={Boolean(window.autotest)} onChange={(update) => updateAIConfig('e2e', update)} onSave={() => saveAIConfig('e2e')}/>
      <AIProviderEditor kind="security" title="Security testing (Strix)" config={aiConfigs.security} busy={settingsBusy} localDesktop={Boolean(window.autotest)} runnerManagedKey={remoteRunnerMode} onChange={(update) => updateAIConfig('security', update)} onSave={() => saveAIConfig('security')}/></div></div>}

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
  localDesktop?: boolean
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

function RunnerConnectDialog({ pairingCode, pairingExpiry, pairingBusy, projectSelecting, revokingRunnerId, runners, serverUrl, onCreateCode, onAddProject, onRevoke, onClose }: { pairingCode: string; pairingExpiry: string; pairingBusy: boolean; projectSelecting: { runnerId: string } | null; revokingRunnerId: string; runners: Runner[]; serverUrl: string; onCreateCode: () => void; onAddProject: (runnerId: string) => void; onRevoke: (id: string) => void; onClose: () => void }) {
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
      <section className="runner-list"><h3>Connected devices</h3>{connected.length ? connected.map((runner) => { const online = isOnline(runner); const selectingThisRunner = projectSelecting?.runnerId === runner.id; return <div className="runner-row runner-project-row" key={runner.id}><span className={`runner-online-dot ${online ? 'online' : ''}`}/><div><b>{runner.name}</b><small>{online ? 'Online' : 'Offline'} · {runner.os_name ?? 'OS unknown'} {runner.architecture ?? ''}{runner.strix_available && runner.docker_available ? ' · Security ready' : ''}</small><div className="runner-project-actions"><button type="button" className="secondary-button" disabled={!online || Boolean(projectSelecting)} onClick={() => onAddProject(runner.id)}>{selectingThisRunner ? <LoadingIndicator label="Choose project folder…" compact/> : 'Choose project folder'}</button></div></div><button type="button" className="secondary-button" disabled={revokingRunnerId === runner.id} onClick={() => onRevoke(runner.id)}>{revokingRunnerId === runner.id ? <LoadingIndicator label="Revoking…" compact/> : "Revoke"}</button></div> }) : <small>No runners paired yet.</small>}</section>
      <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Close</button></div>
    </div>
  </div>
}

function AIProviderEditor({ kind, title, config, busy, runnerManagedKey = false, localDesktop = false, onChange, onSave }: AIProviderEditorProps) {
  const prefix = kind === 'unit' ? 'unit-ai' : kind === 'e2e' ? 'e2e-ai' : 'security-ai'
  const providerName = kind === 'security' && runnerManagedKey ? 'Google Gemini · direct from local runner' : localDesktop ? 'Google Gemini · local desktop API' : 'Google Gemini · workspace managed'
  return <section className="ai-provider-editor">
    <h3>{title}</h3>
    <label>Provider</label><div className="managed-provider-label">{providerName}</div>
    <label htmlFor={prefix + '-model'}>Model name</label>
    <input id={prefix + '-model'} value={config.model} onChange={(event) => onChange({ model: event.target.value })} placeholder="Gemini model ID" />
    <div className="modal-actions"><span/>{runnerManagedKey && kind === 'security' ? <small>Set this device’s Gemini key from the AutoTest AI tray menu. The key stays on the runner.</small> : !config.configured && <small>{localDesktop ? 'Add GEMINI_API_KEY to this computer’s AutoTest settings file, then restart the app.' : 'Workspace owner must configure the Gemini key on the server.'}</small>}<button type="button" className="primary-button" disabled={busy || !config.model.trim() || (!config.configured && !(runnerManagedKey && kind === 'security'))} onClick={onSave}>{busy ? <LoadingIndicator label="Saving…" compact/> : 'Save ' + kind + ' model'}</button></div>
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
  const startupError = /Test suite failed to run|Jest encountered an unexpected token|Cannot use import statement outside a module|SyntaxError:|Cannot find module/i
  const suiteMarkers = [...text.matchAll(/^\s*(?:FAIL|PASS)\s+(.+?\.(?:test|spec)\.[jt]sx?)\b/gim)]
  for (let index = 0; index < suiteMarkers.length; index += 1) {
    const marker = suiteMarkers[index]
    if (!/^\s*FAIL\b/i.test(marker[0])) continue
    const end = suiteMarkers[index + 1]?.index ?? text.length
    const suiteOutput = text.slice(marker.index ?? 0, end)
    if (startupError.test(suiteOutput)) add(`This test file could not start: ${marker[1].trim()}`, marker[1].trim())
  }
  if (!suiteMarkers.length && /Test suite failed to run/i.test(text) && failedSuite) add(`This test file could not start: ${failedSuite}`, failedSuite)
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

type TestSummary = { passed: number | null; failed: number | null; total: number | null; passedSuites: number | null; failedSuites: number | null; totalSuites: number | null; passedNames: string[]; failedNames: string[] }

function testSummary(run: Run): TestSummary {
  const text = `${run.error ?? ''}\n${run.output ?? ''}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  const summary: TestSummary = { passed: null, failed: null, total: null, passedSuites: null, failedSuites: null, totalSuites: null, passedNames: [], failedNames: [] }
  const suiteLine = text.match(/^\s*Test Suites:\s*(.+)$/im)?.[1]
  if (suiteLine) {
    summary.failedSuites = Number(suiteLine.match(/(\d+) failed/i)?.[1] ?? 0)
    summary.passedSuites = Number(suiteLine.match(/(\d+) passed/i)?.[1] ?? 0)
    const total = suiteLine.match(/(\d+) total/i)?.[1]
    summary.totalSuites = total ? Number(total) : summary.failedSuites + summary.passedSuites
  }
  const jest = text.match(/^\s*Tests:\s*(.+)$/im)
  const vitest = text.match(/^\s*Tests\s+(.+?)\s*\((\d+)\)\s*$/im)
  const playwright = text.match(/^\s*(\d+) failed\s*\n(?:[\s\S]*?\n)?\s*(\d+) passed(?:\s*\((\d+)\s*\))?/im)
  const autonomousTotal = run.command.includes('[AUTONOMOUS UI]') ? text.match(/^\s*Total checks:\s*(\d+)\s*$/im) : null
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
    const pass = trimmed.match(/^(?:✓|✔|√)\s+(?:PASS:\s*)?(.+?)(?:\s+\(\d+\s*ms\))?$/)
    const fail = trimmed.match(/^(?:✕|×|✗|✘)\s+(?:FAIL:\s*)?(.+?)(?:\s+\(\d+\s*ms\))?$/)
    if (pass?.[1]) summary.passedNames.push(pass[1].trim())
    if (fail?.[1]) summary.failedNames.push(fail[1].trim())
  }
  for (const match of text.matchAll(/^\s*●\s+(?!Test suite failed to run)(.+?)\s*$/gm)) summary.failedNames.push(match[1].replace(/\s+›\s+/g, ' › ').trim())
  summary.passedNames = [...new Set(summary.passedNames)].slice(0, 300)
  summary.failedNames = [...new Set(summary.failedNames)].slice(0, 100)
  if (summary.total === null && summary.passed !== null && summary.failed !== null) summary.total = summary.passed + summary.failed
  if (autonomousTotal) summary.total = Number(autonomousTotal[1])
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
  const humanize = (value: string) => value
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase()
    .replace(/^./, (letter) => letter.toLocaleUpperCase())
  for (const rawName of names) {
    const parts = rawName.split(/\s*(?:›|>)\s*/).map((part) => part.trim()).filter(Boolean)
    if (parts.length > 1) areas.add(parts.slice(0, -1).map(humanize).join(' › '))
  }
  if (!areas.size) {
    for (const path of testFiles) {
      const filename = path.split(/[\\/]/).pop() ?? path
      const label = filename.replace(/(?:\.(?:test|spec))?\.(?:[cm]?[jt]sx?|swift)$/i, '').replace(/[._-]+/g, ' ').trim()
      if (label) areas.add(humanize(label))
    }
  }
  return [...areas].slice(0, 100)
}

function failedTestLabels(run: Run, names: string[], findings: { title: string; location?: string }[]): string[] {
  const text = `${run.error ?? ''}\n${run.output ?? ''}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  const failedFiles = [...new Set([...text.matchAll(/^\s*FAIL\s+(.+?\.(?:test|spec)\.[jt]sx?)\b/gim)].map((match) => match[1].trim()))]
  const fallbackFile = failedFiles.length === 1 ? failedFiles[0] : (run.test_files?.length === 1 ? run.test_files[0] : undefined)
  const filePattern = /(?:[A-Za-z]:)?(?:[^\s()[\]<>:"']+[\\/])*[^\s()[\]<>:"']+\.(?:test|spec)\.[jt]sx?/i
  const normalize = (value: string) => value
    .replace(/^This test did not pass:\s*/i, '')
    .replace(filePattern, ' ')
    .replace(/[›>]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLocaleLowerCase()
  const fileName = (value?: string) => value?.replace(/:\d+(?::\d+)?$/, '').split(/[\\/]/).pop()?.trim()
  const entries: { title: string; file?: string }[] = []
  const add = (raw: string, location?: string) => {
    const explicitFile = raw.match(filePattern)?.[0]
    const title = raw.replace(/^This test did not pass:\s*/i, '').replace(filePattern, ' ').replace(/\s*[()[\]]\s*/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[›>\s]+|[›>\s]+$/g, '')
    const key = normalize(title)
    if (!key) return
    const file = fileName(explicitFile) ?? fileName(location) ?? (fallbackFile ? fileName(fallbackFile) : undefined)
    const currentIndex = entries.findIndex((entry) => {
      const sameFile = (entry.file ?? '').toLocaleLowerCase() === (file ?? '').toLocaleLowerCase()
      if (!sameFile) return false
      const existing = normalize(entry.title)
      return existing === key || existing.endsWith(` ${key}`) || key.endsWith(` ${existing}`)
    })
    if (currentIndex < 0) {
      entries.push({ title, file })
      return
    }
    const current = entries[currentIndex]
    // Prefer the fuller suite › case title when the runner reports both a
    // shortened case name and its contextual version for the same file.
    if (key.length > normalize(current.title).length) entries[currentIndex] = { title, file: file ?? current.file }
  }
  for (const name of names) add(name)
  for (const finding of findings) add(finding.title, finding.location)
  return entries.map(({ title, file }) => file ? `${title} — ${file}` : title)
}

function unitSourceFilesForRun(run: Run, analysis: ProjectAnalysis | null): { files: string[]; fromCoverage: boolean } {
  const output = `${run.error ?? ''}\n${run.output ?? ''}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  const covered = [...new Set([...output.matchAll(/^\s*([^\s|]+\.(?:[cm]?[jt]sx?|swift))\s*\|\s*\d/gim)].map((match) => match[1].trim()))]
  if (covered.length) return { files: covered, fromCoverage: true }
  const codebase = analysis?.codebases?.[run.codebase as 'frontend' | 'backend' | 'single'] ?? analysis
  const sourceMap = codebase?.unit_test_source_map ?? {}
  const directlyImported = [...new Set((run.test_files ?? unitTestFilesForRun(run)).flatMap((testFile) => sourceMap[testFile] ?? []))]
  if (directlyImported.length) return { files: directlyImported, fromCoverage: false }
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
  const [showAllPassed, setShowAllPassed] = useState(false)
  const [showAllFailed, setShowAllFailed] = useState(false)
  const findings = failureFindings(run)
  const tests = testSummary(run)
  const isFailed = run.status === 'failed'
  const autonomousUi = run.command.includes('[AUTONOMOUS UI]')
  const inconclusiveCount = autonomousUi ? Number((run.output ?? '').match(/^\s*Inconclusive checks:\s*(\d+)\s*$/im)?.[1] ?? 0) : 0
  const suiteFailureCount = tests.failedSuites ?? 0
  const suiteStartupIssues = findings.filter((finding) => finding.title.startsWith('This test file could not start:'))
  const knownPassed = tests.passed ?? (isFailed ? null : tests.total)
  const perTestFindings = findings.filter((finding) => finding.title.startsWith('This test did not pass:'))
  const issues = findings.filter((finding) => !finding.title.startsWith('This test did not pass:'))
  const failedNames = failedTestLabels(run, tests.failedNames, perTestFindings)
  const failedCount = tests.failed ?? (failedNames.length ? failedNames.length : null)
  const passedCount = knownPassed
  const totalCount = tests.total ?? (passedCount !== null && failedCount !== null ? passedCount + failedCount : null)
  const showPassedCard = (passedCount ?? 0) > 0 || tests.passedNames.length > 0
  const showFailedCard = (failedCount ?? 0) > 0 || failedNames.length > 0
  const passedPercent = totalCount && passedCount !== null ? Math.min(100, Math.max(0, passedCount / totalCount * 100)) : 0
  const failedPercent = totalCount && failedCount !== null ? Math.min(100, Math.max(0, failedCount / totalCount * 100)) : 0
  const limit = 6
  const visiblePassed = showAllPassed ? tests.passedNames : tests.passedNames.slice(0, limit)
  const visibleFailed = showAllFailed ? failedNames : failedNames.slice(0, limit)
  const passedDisplayCount = run.kind === 'unit' || autonomousUi ? passedCount ?? '—' : '—'
  const failedDisplayCount = run.kind === 'unit' || autonomousUi ? failedCount ?? (isFailed ? '—' : 0) : '—'
  return <section className={`run-results ${isFailed ? 'run-results-failed' : 'run-results-passed'} ${autonomousUi ? 'run-results-autonomous' : ''}`} aria-label="Test results summary">
    <div className="run-results-header"><div><b>{isFailed ? 'Test results' : 'What passed'}</b><p>{autonomousUi ? `${tests.passed ?? 0} passed · ${tests.failed ?? 0} failed · ${inconclusiveCount} need review · ${tests.total ?? 0} total checks.` : isFailed
      ? suiteFailureCount > 0 ? `${knownPassed ?? 0} test cases passed${tests.failed ? ` · ${tests.failed} test cases failed` : ''}; ${suiteFailureCount} of ${tests.totalSuites ?? suiteFailureCount} test suites failed${suiteStartupIssues.length ? ` (${suiteStartupIssues.length} could not start)` : ''}.` : tests.failed !== null ? `${tests.failed} failed · ${knownPassed ?? 'Unknown'} passed${tests.total !== null ? ` · ${tests.total} total` : ''}.` : 'This run stopped before all tests could finish.'
      : tests.total !== null ? `All ${tests.total} ${tests.total === 1 ? 'test' : 'tests'} passed.` : 'The test run completed successfully.'}</p></div><span className={`run-results-status ${isFailed ? 'attention' : 'success'}`}>{isFailed ? 'Needs attention' : 'Passed'}</span></div>
    {run.kind === 'e2e' && run.command.includes('Android UI') && run.test_files?.length ? <details className="run-summary-tests run-android-files"><summary>Android UI test files included ({run.test_files.length})</summary><ul>{run.test_files.map((file) => <li key={file}><code>{file}</code></li>)}</ul></details> : null}
    <div className="run-result-counts">
      <div className="run-result-count passed"><span>Passed</span><strong>{passedDisplayCount}</strong></div>
      <div className="run-result-count failed"><span>Failed</span><strong>{failedDisplayCount}</strong></div>
      {autonomousUi && <div className="run-result-count review"><span>Needs review</span><strong>{inconclusiveCount}</strong></div>}
      <div className="run-result-count total"><span>Total tests</span><strong>{totalCount ?? '—'}</strong></div>
    </div>
    {tests.totalSuites !== null && tests.failedSuites !== null && tests.failedSuites > 0 && <div className="run-suite-outcome"><b>Test suites</b><span className="passed">{tests.passedSuites ?? 0} passed</span><span className="failed">{tests.failedSuites} failed{suiteStartupIssues.length ? ` · ${suiteStartupIssues.length} could not start` : ''}</span><span>{tests.totalSuites} total</span></div>}
    {totalCount !== null && totalCount > 0 && <div className="run-result-progress" role="progressbar" aria-label="Test results distribution" aria-valuemin={0} aria-valuemax={totalCount} aria-valuenow={passedCount ?? 0}><span className="passed" style={{ width: `${passedPercent}%` }}/><span className="failed" style={{ width: `${failedPercent}%` }}/></div>}
    {knownPassed === null && isFailed && <p className="run-results-note">The test output did not include a passed-test count.</p>}
    {isFailed && (issues.length > 0 || suiteFailureCount > 0) && <div className="run-summary-issue"><span>Main issue</span>{suiteFailureCount > 0 ? <><p>{suiteStartupIssues.length ? `${suiteStartupIssues.length} test ${suiteStartupIssues.length === 1 ? 'suite could' : 'suites could'} not start. Test cases in those files were not run.` : `${suiteFailureCount} test ${suiteFailureCount === 1 ? 'suite failed' : 'suites failed'}. See the startup or assertion error below for details.`}</p>{suiteStartupIssues.length > 0 && <ul>{suiteStartupIssues.map((issue, index) => <li key={`${index}-${issue.location ?? issue.title}`}><code>{issue.location ?? issue.title.replace(/^This test file could not start:\s*/i, '')}</code></li>)}</ul>}</> : <><p>{issues[0].title}</p>{issues[0].location && <code>Test file: {issues[0].location}</code>}</>}</div>}
    {(showPassedCard || showFailedCard) && <div className="run-result-panels">
      {showPassedCard && <section className="run-result-card passed"><h3>Passed tests <span>{passedCount ?? tests.passedNames.length}</span></h3>{tests.passedNames.length > 0 ? <><ul>{visiblePassed.map((name, index) => <li key={`passed-${index}`}>{name}</li>)}</ul>{tests.passedNames.length < (passedCount ?? tests.passedNames.length) && <p>Only {tests.passedNames.length} test names were included in this run’s output.</p>}{tests.passedNames.length > limit && <button type="button" className="run-result-more" onClick={() => setShowAllPassed(!showAllPassed)}>{showAllPassed ? 'Show fewer passed tests' : `Show all passed tests (${tests.passedNames.length})`}</button>}</> : <p>This run saved the passed-test count, but not individual names. Rerun with a test runner that supports verbose output to capture them.</p>}</section>}
      {showFailedCard && <section className="run-result-card failed"><h3>Failed tests <span>{failedCount ?? failedNames.length}</span></h3>{failedNames.length > 0 ? <><ul>{visibleFailed.map((name, index) => <li key={`failed-${index}`}>{name}</li>)}</ul>{failedNames.length > limit && <button type="button" className="run-result-more" onClick={() => setShowAllFailed(!showAllFailed)}>{showAllFailed ? 'Show fewer failed tests' : `Show all failed tests (${failedNames.length})`}</button>}</> : <p>The runner reported failed tests but did not include individual test names. See the captured output below.</p>}</section>}
    </div>}
  </section>
}

function parseSecuritySummary(summary: string): Array<{ title: string; items: string[] }> {
  const names: Record<string, string> = {
    'overall assessment': 'Overall assessment', 'tests performed': 'Tests performed',
    'checks performed': 'Tests performed', 'scope and checks': 'Scope and checks',
    'what was checked': 'Scope and checks', findings: 'Key findings',
    'recommended actions': 'Recommended actions', 'recommended next steps': 'Recommended actions',
    'limits of this scan': 'Scan limitations', limitations: 'Scan limitations',
  }
  const sections: Array<{ title: string; items: string[] }> = []
  for (const raw of summary.split(/\r?\n/)) {
    const line = raw.trim().replace(/^\s*>\s*/, '')
    if (!line) continue
    const cleaned = line.replace(/^#{1,5}\s*/, '').replace(/^\*\*|\*\*$/g, '').trim()
    const heading = cleaned.match(/^([^:]+):\s*(.*)$/)
    const title = names[(heading?.[1] ?? cleaned).replace(/\*+/g, '').trim().toLowerCase()]
    if (title) sections.push({ title, items: heading?.[2] ? [heading[2].replace(/\*\*/g, '').trim()] : [] })
    else {
      if (!sections.length) sections.push({ title: 'Assessment details', items: [] })
      sections[sections.length - 1].items.push(cleaned.replace(/^[-*•]\s+/, '').replace(/\*\*/g, '').replace(/`/g, '').trim())
    }
  }
  return sections.filter((section) => section.items.length > 0)
}

function securityOverviewText(run: Run, aiSummary = ''): { summary: string; sections: Array<{ title: string; items: string[] }>; usage: string[] } {
  const details = securityReportDetails(run.output)
  const sections = parseSecuritySummary(aiSummary || details.summary)
  const overall = sections.find((section) => section.title === 'Overall assessment')
  const summary = overall?.items.join(' ') ?? sections.find((section) => section.title === 'Assessment details')?.items.slice(0, 2).join(' ') ?? ''
  return { summary: summary.slice(0, 900), sections: sections.filter((section) => section.title !== 'Overall assessment' && section.title !== 'Assessment details'), usage: details.usage }
}

function SecurityRunOverview({ run, aiSummary, aiBusy, aiError, onRetry }: { run: Run; aiSummary: string; aiBusy: boolean; aiError: string; onRetry: () => void }) {
  const info = securityOverviewText(run, aiSummary)
  const findings = info.sections.find((section) => section.title === 'Key findings')
  const testsPerformed = info.sections.find((section) => section.title === 'Tests performed')
  const actions = info.sections.find((section) => section.title === 'Recommended actions')
  const scope = info.sections.find((section) => section.title === 'Scope and checks')
  const limits = info.sections.find((section) => section.title === 'Scan limitations')
  return <section className={`security-run-overview ${run.status === 'failed' ? 'attention' : 'complete'}`} aria-label="Security scan overview">
    <div className="security-run-overview-head"><div><b>Security scan overview</b><span>{aiBusy ? 'Gemini is preparing a clear summary…' : aiSummary ? 'Summary prepared by Gemini · Scan data from Strix' : aiError ? 'Showing the original Strix summary' : run.status === 'failed' ? 'Scan needs attention' : 'Scan completed'}</span></div><span className={`security-run-badge ${run.status}`}>{run.status === 'failed' ? 'Review findings' : 'Complete'}</span></div>
    <div className="security-run-overview-grid">
      <article className="security-overview-assessment"><b>Overall assessment</b><p>{info.summary || (aiBusy ? 'Preparing the scan summary from Strix output…' : run.status === 'failed' ? 'The scan stopped before a summary was saved. Check the terminal output above for details.' : 'No readable summary was saved for this scan.')}</p></article>
      <article className="security-overview-tests"><b>Tests performed</b>{testsPerformed?.items.length ? <ul>{testsPerformed.items.slice(0, 12).map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul> : <p>{aiBusy ? 'Identifying the checks and in-scope targets named in Strix’s report…' : aiSummary ? 'The captured report did not specify the individual checks or exact targets. Review Strix’s scan output above for scope details.' : 'A penetration test was run. The saved Strix output does not yet list the specific checks and targets.'}</p>}</article>
      <article><b>Key findings</b>{findings?.items.length ? <ul>{findings.items.slice(0, 8).map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul> : <p>{aiBusy ? 'Reviewing Strix findings…' : run.status === 'passed' ? 'No specific findings were listed in the saved summary.' : 'Check the terminal output above for scan findings or errors.'}</p>}</article>
      <article><b>Recommended actions</b>{actions?.items.length ? <ul>{actions.items.slice(0, 6).map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul> : <p>{aiBusy ? 'Preparing prioritized next steps…' : 'No recommended actions were included in the saved summary.'}</p>}</article>
      {(scope || limits) && <article className="security-overview-context"><b>Scope and limitations</b><ul>{[...(scope?.items ?? []), ...(limits?.items ?? [])].map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></article>}
      <article className="security-overview-usage"><b>AI usage and cost</b>{info.usage.length ? <ul className="security-run-usage">{info.usage.slice(0, 4).map((item, index) => { const parts = item.match(/^([^:]+):\s*(.*)$/); return <li key={`${index}-${item}`}>{parts ? <><span>{parts[1].replace(/\s+/g, ' ')}</span><b>{parts[2].replace(/\s+/g, ' ')}</b></> : item.replace(/\s+/g, ' ')}</li> })}</ul> : <p>Token use and cost were not included in the saved scan output.</p>}</article>
    </div>
    {aiError && <div className="security-summary-retry"><span>Gemini summary unavailable: {aiError}</span><button type="button" onClick={onRetry}>Retry summary</button></div>}
  </section>
}

function testRunDiagnosis(run: Run): { problem: string; solution: string; reason: string; files: string[] } {
  const text = `${run.error ?? ''}\n${run.output ?? ''}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  const suiteLine = text.match(/^\s*Test Suites:\s*(.+)$/im)?.[1] ?? ''
  const failedSuites = Number(suiteLine.match(/(\d+) failed/i)?.[1] ?? 0)
  const passedSuites = Number(suiteLine.match(/(\d+) passed/i)?.[1] ?? 0)
  const suiteTotal = Number(suiteLine.match(/(\d+) total/i)?.[1] ?? 0)
  const startupError = /Test suite failed to run|Jest encountered an unexpected token|Cannot use import statement outside a module|SyntaxError:|Cannot find module/i
  const suiteMarkers = [...text.matchAll(/^\s*(?:FAIL|PASS)\s+(.+?\.(?:test|spec)\.[jt]sx?)\b/gim)]
  const failedFiles = [...new Set(suiteMarkers.filter((match) => /^\s*FAIL\b/i.test(match[0])).map((match) => match[1].trim()))].slice(0, 8)
  const startupFiles = suiteMarkers.flatMap((match, index) => {
    if (!/^\s*FAIL\b/i.test(match[0])) return []
    const nextMarker = suiteMarkers[index + 1]?.index ?? text.length
    const suiteOutput = text.slice(match.index ?? 0, nextMarker)
    return startupError.test(suiteOutput) ? [match[1].trim()] : []
  })
  const suiteStartFailure = startupFiles.length > 0 || (suiteMarkers.length === 0 && startupError.test(text))
  if (/Can't reach database server|ECONNREFUSED/i.test(text)) return { problem: 'The test runner could not connect to the database.', solution: 'Start the test database and set the project’s test database address, then rerun.', reason: 'These tests need a live database connection to prepare their test data.', files: failedFiles }
  if (/jest is not recognized|command not found.*jest|vitest.*not found/i.test(text)) return { problem: 'The project’s test runner is missing.', solution: 'Install the project dependencies and add Jest or Vitest to the project’s test setup.', reason: 'The command exited before it could load or execute test files.', files: failedFiles }
  if (/Cannot use import statement outside a module|Unexpected token ['\"]?(?:export|import)|Jest encountered an unexpected token|transformer rejected/i.test(text)) return { problem: 'The test runner could not load the test file or one of its libraries.', solution: 'Update the project’s Jest/Vitest transform settings for the reported TypeScript, JSX, or ES module dependency.', reason: 'The runner stopped while reading code, before it could execute the tests. This is a project test-configuration issue.', files: failedFiles }
  if (/Cannot find module|Module not found/i.test(text)) return { problem: 'A file or package required by the tests could not be found.', solution: 'Install the missing package or correct the import path shown in the terminal output.', reason: 'The runner could not finish loading this test suite.', files: failedFiles }
  if (suiteStartFailure && failedSuites > 0) {
    const startupCount = startupFiles.length || failedSuites
    return { problem: `${startupCount} test ${startupCount === 1 ? 'suite could not' : 'suites could not'} start${suiteTotal ? ` (${passedSuites} of ${suiteTotal} suites completed)` : ''}.`, solution: 'Open the listed test files and fix the first setup, import, or configuration error shown in the terminal output, then rerun the full suite.', reason: 'These suites stopped while loading, before their individual test cases ran. The fix is usually in the project test setup, dependency, or runner configuration.', files: startupFiles.length ? startupFiles : failedFiles }
  }
  if (failedSuites > 0) return { problem: `${failedSuites} test ${failedSuites === 1 ? 'suite needs' : 'suites need'} attention${suiteTotal ? ` (${passedSuites} of ${suiteTotal} suites passed)` : ''}.`, solution: 'Review the first failure in each suite and update the test setup or expected result to match the project’s current behavior.', reason: 'A suite can fail because it could not start or because one or more checks inside it did not pass. The terminal output shows which occurred.', files: failedFiles }
  return { problem: 'The test run ended before every selected test completed.', solution: 'Fix the first error shown in the terminal output and run the full suite again.', reason: 'The command returned an error, so AutoTest cannot confirm that every selected test ran successfully.', files: failedFiles }
}

function RunDiagnosis({ run }: { run: Run }) {
  const diagnosis = testRunDiagnosis(run)
  return <section className="run-diagnosis" aria-label="Problem and solution"><h3>Problem and solution</h3><div className="run-diagnosis-grid"><article><b>Problem</b><p>{diagnosis.problem}</p>{diagnosis.files.length > 0 && <ul>{diagnosis.files.map((file) => <li key={file}><code>{file}</code></li>)}</ul>}</article><article><b>Solution</b><p>{diagnosis.solution}</p></article><article><b>Reason</b><p>{diagnosis.reason}</p></article></div></section>
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}

function safeFileName(value: string): string { return value.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'project' }

function renderSecuritySummaryHtml(summary: string, aiGenerated: boolean): string {
  const headingNames: Record<string, string> = {
    'overall assessment': 'Overall assessment',
    'tests performed': 'Tests performed',
    'checks performed': 'Tests performed',
    'scope and checks': 'Scope and checks',
    'what was checked': 'Scope and checks',
    findings: 'Findings',
    'recommended actions': 'Recommended actions',
    'recommended next steps': 'Recommended actions',
    'limits of this scan': 'Limits of this scan',
    limitations: 'Limits of this scan',
  }
  const sections: Array<{ title: string; lines: string[] }> = []
  for (const rawLine of summary.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const normalized = line.replace(/^#{1,5}\s*/, '').replace(/^\d+[.)]\s*/, '').replace(/^\*+|\*+$/g, '').trim()
    const inline = normalized.match(/^([^:]+):\s*(.*)$/)
    const heading = (inline?.[1] ?? normalized).replace(/\*+/g, '').trim().toLowerCase()
    const title = headingNames[heading]
    if (title) sections.push({ title, lines: inline?.[2] ? [inline[2]] : [] })
    else {
      if (!sections.length) sections.push({ title: aiGenerated ? 'Assessment summary' : 'Strix summary', lines: [] })
      sections[sections.length - 1].lines.push(line)
    }
  }
  if (!sections.length) sections.push({ title: aiGenerated ? 'Assessment summary' : 'Strix summary', lines: [summary.trim()] })
  return `<div class="security-summary-grid">${sections.map((section) => {
    const bullets: string[] = []
    const paragraphs: string[] = []
    for (const line of section.lines) {
      const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/)
      if (bullet) bullets.push(bullet[1])
      else paragraphs.push(line.replace(/^\*\*(.+)\*\*:?\s*/, '$1: '))
    }
    const content = [
      paragraphs.length ? `<p>${paragraphs.map(escapeHtml).join('<br>')}</p>` : '',
      bullets.length ? `<ul>${bullets.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '',
    ].join('') || '<p class="muted">No details were reported in this section.</p>'
    return `<article class="security-summary-card${section.title === 'Findings' ? ' findings' : ''}"><h4>${escapeHtml(section.title)}</h4>${content}</article>`
  }).join('')}</div>`
}

function renderSecurityUsageHtml(usage: string[]): string {
  if (!usage.length) return '<div class="security-usage-empty">Token usage and cost were not included in the saved Strix output.</div>'
  const cards = usage.map((item) => {
    const split = item.match(/^([^:]+):\s*(.*)$/)
    const label = split?.[1]?.trim() ?? 'Reported usage'
    const value = split?.[2]?.trim() ?? item
    const isCost = /cost|spend/i.test(label)
    return `<article class="security-usage-card"><span>${escapeHtml(isCost ? 'Scan cost' : /token/i.test(label) ? 'Model tokens' : label)}</span><strong>${escapeHtml(value)}</strong><small>Reported by Strix</small></article>`
  }).join('')
  return `<div class="security-usage-grid">${cards}</div>`
}

function buildRunReport(project: Project, runs: Run[], analysis: ProjectAnalysis | null, aiSecuritySummaries: Record<string, string> = {}): string {
  const passed = runs.filter((run) => run.status === 'passed').length
  const failed = runs.filter((run) => run.status === 'failed').length
  const rows = runs.map((run) => {
    const summary = testSummary(run)
    const list = (items: string[], empty: string) => items.length ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : `<p class="muted">${escapeHtml(empty)}</p>`
    const results = `<div class="result-counts"><span>Passed: <b>${summary.passed ?? (run.status === 'passed' ? summary.total ?? 'Yes' : 'Not reported')}</b></span><span>Failed: <b>${summary.failed ?? (run.status === 'passed' ? 0 : 'Not reported')}</b></span>${summary.total !== null ? `<span>Total: <b>${summary.total}</b></span>` : ''}</div>`
    if (run.kind === 'unit') {
      const testFiles = unitTestFilesForRun(run)
      const sources = unitSourceFilesForRun(run, analysis)
      const areas = unitTestAreasForRun(run, testFiles)
      const failedNames = failedTestLabels(run, summary.failedNames, failureFindings(run).filter((finding) => finding.title.startsWith('This test did not pass:')))
      return `<section><h2>Unit tests — ${escapeHtml(run.status === 'passed' ? 'Passed' : run.status === 'failed' ? 'Needs attention' : run.status)}</h2><p class="muted">${escapeHtml(new Date(run.started_at).toLocaleString())}</p><h3>Unit test files run (${testFiles.length})</h3>${list(testFiles, 'The file list was not recorded for this run.') }<h3>Related source files (${sources.files.length})</h3>${list(sources.files, 'No related source files could be matched for this run.')}${!sources.fromCoverage && sources.files.length ? '<p class="muted">Matched from imports in the test files; coverage may identify additional files actually executed.</p>' : ''}<h3>Test areas targeted (${areas.length})</h3>${list(areas, 'The test output did not identify named test areas.')}<p class="muted">Areas are unique suite or feature names. Different test files may cover the same area.</p><h3>Test results</h3>${results}<h4>Passed tests</h4>${list(summary.passedNames, summary.passed ? 'The run passed tests, but the runner did not include their names.' : 'No passed tests were reported.') }<h4>Failed tests</h4>${list(failedNames, summary.failed ? 'The runner did not include individual failed test names.' : 'No failed tests were reported.') }</section>`
    }
    if (run.kind === 'e2e' && run.command.includes('[AUTONOMOUS UI]')) {
      const output = run.output ?? ''
      const report = output.match(/--- AUTONOMOUS UI REPORT BEGIN ---([\s\S]*?)--- AUTONOMOUS UI REPORT END ---/)?.[1]?.trim() ?? output
      const lines = report.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      const value = (label: string) => lines.find((line) => line.toLowerCase().startsWith(`${label.toLowerCase()}:`))?.slice(label.length + 1).trim() ?? ''
      const checks = (prefix: string) => lines.filter((line) => line.startsWith(prefix)).map((line) => line.replace(/^(?:✓ PASS|✗ FAIL|○ REVIEW):\s*/, ''))
      const reportResults = `<div class="result-counts"><span>Passed checks: <b>${summary.passed ?? 0}</b></span><span>Failed checks: <b>${summary.failed ?? 0}</b></span><span>Total checks: <b>${summary.total ?? 0}</b></span></div>`
      const inputValidation = run.command.toLowerCase().includes('input validation')
      const overview = value('Gemini overview')
      const reviewCount = Number(value('Inconclusive checks') || 0)
      const validationResults = inputValidation ? `<div class="result-counts"><span>Passed checks: <b>${summary.passed ?? 0}</b></span><span>Failed checks: <b>${summary.failed ?? 0}</b></span><span>Needs review: <b>${reviewCount}</b></span><span>Total checks: <b>${summary.total ?? 0}</b></span></div>` : reportResults
      return `<section><h2>${inputValidation ? 'Autonomous UI input-validation report' : 'Autonomous UI report'} — ${escapeHtml(run.status === 'passed' ? 'Passed' : run.status === 'failed' ? 'Needs attention' : run.status)}</h2><p class="muted">${escapeHtml(project.name)} · ${escapeHtml(new Date(run.started_at).toLocaleString())}</p><p><b>Target:</b> ${escapeHtml(value('Target URL') || 'Local web app')}</p><p><b>Goal:</b> ${escapeHtml(value('Goal') || 'Live UI exploration')}</p>${inputValidation ? '<p><b>Mode:</b> Browser-only input handling · no forms submitted</p>' : ''}<p><b>Gemini model:</b> ${escapeHtml(value('Gemini model') || 'Configured model')} · <b>Token use:</b> ${escapeHtml(value('Input tokens') || 'Not reported')}</p>${overview && !overview.startsWith('Not available') ? `<h3>Gemini overview</h3><p>${escapeHtml(overview)}</p>` : ''}<h3>Test results</h3>${validationResults}<h4>Passed checks</h4>${list(checks('✓ PASS:'), 'No UI checks were reported as passed.') }<h4>Failed checks</h4>${list(checks('✗ FAIL:'), 'No UI checks were reported as failed.') }<h4>Needs review</h4>${list(checks('○ REVIEW:'), 'No UI checks need review.') }<p class="muted">Input validation checks use harmless test values and do not submit forms. They assess visible browser behavior only; server-side validation and security require separate testing. Review all findings before treating an observation as a defect.</p></section>`
    }
    if (run.kind === 'security') {
      const security = securityReportDetails(run.output, aiSecuritySummaries[run.id] ?? '')
      const securitySummary = security.summary
        ? `${renderSecuritySummaryHtml(security.summary, security.aiGenerated)}${security.aiGenerated ? '<p class="muted security-source-note">Summary prepared by Gemini from the saved Strix scan report. Token and cost figures below come directly from Strix.</p>' : ''}`
        : '<div class="security-summary-card"><p class="muted">Strix did not include a readable summary in the saved run output.</p></div>'
      const usage = renderSecurityUsageHtml(security.usage)
      const statusLabel = run.status === 'passed' ? 'Completed' : run.status === 'failed' ? 'Needs attention' : run.status
      const securityStyles = `<style>
        .security-assessment{padding:13px;border:1px solid #d9dee8;border-radius:10px;background:#fff;color:#202531}
        .security-report-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:0 0 10px;border-bottom:1px solid #e8ebf0}
        .security-report-eyebrow{color:#6a7484;font-size:9px;font-weight:700;letter-spacing:1.2px}
        .security-report-heading h2{margin:3px 0;border:0;padding:0;font-size:19px;text-transform:none;color:#192231}
        .security-report-heading .muted{margin:4px 0 0}
        .security-report-status{display:inline-flex;padding:6px 10px;border-radius:99px;background:#eef1f5;color:#4a5361;font-size:10px;font-weight:700;white-space:nowrap}
        .security-report-status.passed{background:#e8f5ed;color:#267247}.security-report-status.failed{background:#fff0ec;color:#a53e31}
        .security-assessment>h3{margin:11px 0 6px;color:#344052;font-size:11px;letter-spacing:.2px}
        .security-summary-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
        .security-summary-card{min-width:0;padding:9px;border:1px solid #e6e9ef;border-radius:8px;background:#fbfcfe}
        .security-summary-card.findings{border-left:3px solid #d88938}
        .security-summary-card h4{margin:0 0 6px;color:#293548;font-size:10px}
        .security-summary-card p,.security-summary-card li{color:#485364;font-size:10px;line-height:1.5}
        .security-summary-card p{margin:0}.security-summary-card ul{margin:0;padding-left:17px}
        .security-summary-card li{margin:2px 0}.security-summary-card .muted{color:#7b8491}
        .security-source-note{margin:5px 1px 0;font-size:8px}
        .security-usage-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
        .security-usage-card{display:flex;flex-direction:column;gap:3px;min-width:0;padding:9px;border:1px solid #e2e6ed;border-radius:8px;background:#f7f8fa}
        .security-usage-card span{color:#697486;font-size:9px;font-weight:600}.security-usage-card strong{overflow-wrap:anywhere;color:#202b3a;font-size:15px}
        .security-usage-card small{color:#8992a0;font-size:8px}.security-usage-empty{padding:12px;border:1px dashed #d7dce4;border-radius:8px;color:#778191;font-size:10px}
        @media(max-width:600px){.security-summary-grid,.security-usage-grid{grid-template-columns:1fr}.security-summary-card:first-child{grid-column:auto}}
        @media print{.security-assessment{break-inside:auto}.security-summary-card,.security-usage-card{break-inside:auto}}
      </style>`
      return `${securityStyles}<section class="security-assessment"><div class="security-report-heading"><div><span class="security-report-eyebrow">AUTOTEST AI · STRIX</span><h2>Security assessment</h2><p class="muted">${escapeHtml(project.name)} · ${escapeHtml(new Date(run.started_at).toLocaleString())}</p></div><span class="security-report-status ${escapeHtml(run.status)}">${escapeHtml(statusLabel)}</span></div><h3>Assessment summary</h3>${securitySummary}<h3>Model usage and cost</h3>${usage}</section>`
    }
    const resultNames = run.status === 'failed'
      ? failedTestLabels(run, summary.failedNames, failureFindings(run).filter((finding) => finding.title.startsWith('This test did not pass:')))
      : summary.passedNames
    return `<section><h2>${escapeHtml(run.kind === 'e2e' ? 'E2E tests' : 'Security assessment')} — ${escapeHtml(run.status === 'passed' ? 'Passed' : run.status === 'failed' ? 'Needs attention' : run.status)}</h2><p class="muted">${escapeHtml(new Date(run.started_at).toLocaleString())}</p><h3>Test results</h3>${results}<h4>${run.status === 'failed' ? 'Items needing attention' : 'Passed checks'}</h4>${list(resultNames, run.status === 'failed' ? 'No individual failed items were reported.' : 'The run completed successfully.')}</section>`
  }).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>AutoTest report</title><style>@page{size:A4;margin:12mm}body{font:12px Arial,sans-serif;color:#222;margin:22px;line-height:1.4}h1{font-size:22px;margin:0 0 8px}h2{font-size:16px;border-top:1px solid #ddd;padding-top:12px;text-transform:capitalize}h3{font-size:12px;margin:10px 0 5px}h4{font-size:11px;margin:8px 0 3px;color:#444}section{page-break-inside:auto;margin:14px 0}.result-counts{display:flex;gap:18px;background:#f3f5f7;padding:8px;border-radius:6px}.result-counts span{flex:1}li{margin:3px 0}.muted{color:#666}ul{padding-left:20px}.security-report-summary{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f5f7;border-radius:6px;padding:10px}@media print{body{margin:0}.result-counts{break-inside:avoid}}</style></head><body><h1>AutoTest AI — Test report</h1><p><b>Project:</b> ${escapeHtml(project.name)} · <b>Runs:</b> ${runs.length} · <b>Passed:</b> ${passed} · <b>Needs attention:</b> ${failed}</p><p><b>Location:</b> ${escapeHtml(project.root)}</p><p><b>Generated:</b> ${escapeHtml(new Date().toLocaleString())}</p>${rows}</body></html>`
}

function securityReportDetails(output: string, aiSummary = ''): { summary: string; usage: string[]; aiGenerated: boolean } {
  const text = (output ?? '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')
  const begin = text.lastIndexOf('--- AUTOTEST_STRIX_REPORT_DETAILS_BEGIN ---')
  const end = begin >= 0 ? text.indexOf('--- AUTOTEST_STRIX_REPORT_DETAILS_END ---', begin) : -1
  const block = begin >= 0 ? text.slice(begin, end >= 0 ? end : undefined) : text
  const summaryMatch = block.match(/(?:^|\n)Strix summary:\s*\n([\s\S]*?)(?=\n(?:Tokens used:|Cost:)|$)/i)
  let summary = summaryMatch?.[1]?.trim() ?? ''
  const usage = [...block.matchAll(/^\s*(Tokens used:.*|Cost:.*)$/gim)].map((match) => match[1].trim())
  if (!summary) {
    const lines = text.split('\n').map((line) => line.trim().replace(/^\|\s?/, '').replace(/\s?\|$/, ''))
    for (let index = 0; index < lines.length; index += 1) {
      if (/^\s*(?:#{1,5}\s*)?(?:(?:strix|security|penetration\s+test)\s+)?(?:executive\s+)?(?:scan\s+)?summary\s*:?[\s]*$/i.test(lines[index])) {
        const section: string[] = []
        for (const line of lines.slice(index + 1)) {
          if (/^#{1,5}\s+/.test(line) || /\b(?:total\s+)?(?:tokens?|cost|spend)\b/i.test(line)) break
          if (line && !/^[-_=* ]+$/.test(line)) section.push(line)
          if (section.join('\n').length > 5000) break
        }
        summary = section.join('\n').trim()
        break
      }
      const inlineSummary = lines[index].match(/^(?:(?:strix|security|penetration\s+test)\s+)?(?:executive\s+)?(?:scan\s+)?summary\s*:\s*(.+)$/i)
      if (inlineSummary) {
        summary = inlineSummary[1].trim()
        break
      }
    }
  }
  if (!usage.length) {
    const found = new Set<string>()
    for (const line of text.split('\n')) {
      if (/max[- ]budget|budget cap|budget limit/i.test(line)) continue
      const cost = line.match(/(?:total\s+)?(?:llm\s+)?(?:cost|spend)(?:\s+used)?\s*(?:[:=]\s*)?\$\s*[\d,.]+|(?:total\s+)?(?:llm\s+)?(?:cost|spend)(?:\s+used)?\s*[:=]\s*[\d,.]+\s*(?:usd)?\b/i)
      const tokens = line.match(/(?:input|prompt|output|completion|total)?\s*tokens?(?:\s+used)?\s*(?:[:=]\s*)?[\d,.]+\s*[KMB]?\b/i)
      if (cost || tokens) found.add(line.trim())
    }
    usage.push(...found)
  }
  if (!summary && begin < 0) {
    // Older saved runs may contain the Strix console summary without report markers.
    // Keep the PDF useful across those runs by including only a bounded tail.
    const visible = text.split('\n').map((line) => line.trim().replace(/^\|\s?/, '').replace(/\s?\|$/, ''))
      .filter((line) => line && !/^[-_=*+┌┐└┘├┤┬┴┼│─ ]+$/.test(line))
    if (visible.length) summary = visible.slice(-60).join('\n').slice(-5000)
  }
  return { summary: (aiSummary.trim() || summary).slice(0, 12000), usage: usage.slice(0, 12), aiGenerated: Boolean(aiSummary.trim()) }
}

function RunIcon({ kind }: { kind: Run['kind'] }) { return kind === 'unit' ? <FlaskConical size={16}/> : kind === 'e2e' ? <Activity size={16}/> : <Shield size={16}/> }
function Metric({ icon, label, value, change, note, tone, chart }: { icon: ReactNode; label: string; value: string; change: string; note: string; tone: string; chart: string }) { return <div className="metric-card"><div className="metric-top"><div className={`metric-icon ${tone}`}>{icon}</div><span>{label}</span><button aria-label="Metric information"><CircleHelp size={14}/></button></div><div className="metric-main"><strong>{value}</strong><div className="metric-chart" aria-hidden="true"><Chart type={chart}/></div></div><div className="metric-bottom"><span className={`metric-change ${tone}`}>{change}</span><span>{note}</span></div></div> }
function Chart({ type }: { type: string }) { const lines: Record<string, string> = { pass: 'M1 25 C12 22 18 24 27 16 S40 18 48 12 S60 16 68 7 S79 11 89 4', time: 'M1 8 C11 9 16 16 27 13 S40 17 50 20 S61 15 68 19 S79 12 89 17', security: 'M1 6 C14 8 14 19 29 15 S40 22 53 20 S68 13 76 17 S84 13 89 12' }; return <svg viewBox="0 0 90 30" preserveAspectRatio="none"><path d={lines[type]}/></svg> }
function TestCard({ icon, tone, title, tag, detail, meta, disabled, busy = false, actionLabel = 'Run', onRun }: { icon: ReactNode; tone: string; title: string; tag: string; detail: string; meta: string; disabled: boolean; busy?: boolean; actionLabel?: string; onRun: () => void }) { return <article className={`test-card ${disabled ? 'test-card-disabled' : ''}`}><div className="test-card-top"><div className={`suite-icon ${tone}`}>{icon}</div><span className={`suite-tag ${tone}`}>{tag}</span></div><h3>{title}</h3><p>{detail}</p><div className="test-card-bottom"><span title={meta}>{meta}</span><button disabled={disabled} onClick={onRun}>{busy ? <LoadingIndicator label="Starting…" compact/> : <>{actionLabel} <ArrowRight size={14}/></>}</button></div></article> }
function Status({ status }: { status: Run['status'] }) { const Icon = status === 'passed' ? Check : status === 'failed' ? Bug : status === 'cancelled' ? X : Zap; const label = status[0].toUpperCase() + status.slice(1); return <span className={`status ${status}`}>{status === 'queued' || status === 'running' ? <LoadingIndicator label={label} compact/> : <><Icon size={13}/>{label}</>}</span> }

export default App
