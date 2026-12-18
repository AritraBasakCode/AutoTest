import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, CircleSlash, Download, FolderOpen, GitBranch,
  HelpCircle, KeyRound, Loader2, Play, Plus, Settings, Square, Trash2, Upload, Wrench, XCircle,
} from 'lucide-react'
import {
  AccessKeyRequired, smartApi, setAccessKey,
  type AIUsage, type AreaResult, type Check, type CheckStatus, type Project, type Run, type RunListItem, type ScanResult, type Status,
} from './api'
import { downloadReport } from './report'
import './smartcheck.css'

type Props = { onOpenAdvanced?: () => void }

const STATUS_LABEL: Record<CheckStatus, string> = { passed: 'Passed', failed: 'Failed', flagged: 'Flagged', not_verified: 'Not verified' }
const KIND_HINT: Record<string, string> = {
  login: 'Empty fields, wrong formats, special characters, errors from the server, double clicks, where you land after signing in.',
  signup: 'Every field: required, formats, special characters, length limits, errors and confirmation.',
  forms: 'Required fields, formats, special characters per field, saving, errors and confirmation messages.',
  payments: 'Amount shown, pay button, double payments, failed and successful payments.',
  notifications: 'Notification list, empty state, marking as read, load errors.',
  session: 'Logout, expired sessions, protected screens, and session refresh when present.',
  permissions: 'Role-based access to screens and actions, including direct access attempts.',
  persistence: 'Saved changes remain after returning to or reopening the screen; save failures are handled.',
  screens: 'Each screen opens without crashing, even when the server is unreachable.',
}

export default function SmartCheck({ onOpenAdvanced }: Props) {
  const [status, setStatus] = useState<Status | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [needsKey, setNeedsKey] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const [nextStatus, nextProjects] = await Promise.all([smartApi.status(), smartApi.projects()])
      setStatus(nextStatus)
      setProjects(nextProjects)
      setNeedsKey(false)
      setSelectedId((current) => current ?? nextProjects[0]?.id ?? null)
    } catch (err) {
      if (err instanceof AccessKeyRequired) setNeedsKey(true)
      else setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => { void load() }, [load])

  if (needsKey) return <AccessKeyScreen onDone={() => { void load() }} />

  const selected = projects.find((project) => project.id === selectedId) ?? null

  return (
    <div className="sc">
      <header className="sc-top">
        <div className="sc-brand">
          <span className="sc-logo">A</span>
          <div><strong>AutoTest</strong><span>Smart Check</span></div>
        </div>
        <div className="sc-top-actions">
          {onOpenAdvanced && <button className="sc-ghost" onClick={onOpenAdvanced}><Wrench size={16} /> Advanced tools</button>}
          <button className="sc-ghost" onClick={() => setShowSettings(true)}><Settings size={16} /> Settings</button>
        </div>
      </header>

      {status && !status.gemini_configured && (
        <div className="sc-banner sc-banner-warn">
          <KeyRound size={18} /> Add a Gemini API key so AutoTest can write the tests.
          <button className="sc-link" onClick={() => setShowSettings(true)}>Add key</button>
        </div>
      )}
      {status && !status.node_available && (
        <div className="sc-banner sc-banner-warn"><AlertTriangle size={18} /> Node.js is not installed on the server running AutoTest. Install Node.js 20+.</div>
      )}
      {error && <div className="sc-banner sc-banner-error"><XCircle size={18} /> {error}<button className="sc-link" onClick={() => setError('')}>Dismiss</button></div>}

      <div className="sc-body">
        <aside className="sc-side">
          <div className="sc-side-head">
            <h2>Your apps</h2>
            <button className="sc-icon-btn" title="Add an app" onClick={() => setShowAdd(true)}><Plus size={18} /></button>
          </div>
          {projects.length === 0 && <p className="sc-muted sc-pad">No apps yet.</p>}
          <ul className="sc-project-list">
            {projects.map((project) => (
              <li key={project.id}>
                <button className={`sc-project ${project.id === selectedId ? 'is-active' : ''}`} onClick={() => setSelectedId(project.id)}>
                  <strong>{project.name}</strong>
                  <span>{project.source === 'git' ? 'Git' : project.source === 'upload' ? 'Uploaded zip' : 'Folder'}{project.available === false ? ' · missing' : ''}</span>
                </button>
              </li>
            ))}
          </ul>
          <button className="sc-primary sc-wide" onClick={() => setShowAdd(true)}><Plus size={16} /> Add an app</button>
        </aside>

        <main className="sc-main">
          {selected
            ? <ProjectView key={selected.id} project={selected} status={status} onRemoved={() => { setSelectedId(null); void load() }} onError={setError} />
            : <EmptyState onAdd={() => setShowAdd(true)} />}
        </main>
      </div>

      {showAdd && status && (
        <AddAppDialog status={status} onClose={() => setShowAdd(false)}
          onAdded={(project) => { setShowAdd(false); setSelectedId(project.id); void load() }} />
      )}
      {showSettings && status && (
        <SettingsDialog status={status} onClose={() => setShowSettings(false)} onSaved={(next) => { setStatus(next); setShowSettings(false) }} />
      )}
    </div>
  )
}

function EmptyState({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="sc-empty">
      <h1>Test an app in one click</h1>
      <p>Choose a web app's code. AutoTest finds its login, sign-up, forms, payments and screens, writes tests for them with AI, runs them, and shows you what passed and what is broken.</p>
      <button className="sc-primary sc-large" onClick={onAdd}><Plus size={18} /> Add your first app</button>
    </div>
  )
}

// ---------------------------------------------------------------------------------

function ProjectView({ project, status, onRemoved, onError }: { project: Project; status: Status | null; onRemoved: () => void; onError: (message: string) => void }) {
  const [scan, setScan] = useState<ScanResult | null>(null)
  const [scanError, setScanError] = useState('')
  const [runs, setRuns] = useState<RunListItem[]>([])
  const [activeRun, setActiveRun] = useState<Run | null>(null)
  const [starting, setStarting] = useState(false)

  const refreshRuns = useCallback(async () => {
    const list = await smartApi.runs(project.id)
    setRuns(list)
    return list
  }, [project.id])

  useEffect(() => {
    smartApi.scan(project.id).then(setScan).catch((err: Error) => setScanError(err.message))
    refreshRuns().then((list) => {
      const latest = list[0]
      if (latest) smartApi.run(latest.id).then(setActiveRun).catch(() => undefined)
    }).catch(() => undefined)
  }, [project.id, refreshRuns])

  // Poll while a run is in progress.
  useEffect(() => {
    if (activeRun?.status !== 'running') return
    const timer = window.setInterval(() => {
      smartApi.run(activeRun.id).then((next) => {
        setActiveRun(next)
        if (next.status !== 'running') void refreshRuns()
      }).catch(() => undefined)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [activeRun?.id, activeRun?.status, refreshRuns])

  const start = async () => {
    setStarting(true)
    try {
      const run = await smartApi.startRun(project.id)
      setActiveRun(run)
      void refreshRuns()
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err))
    } finally {
      setStarting(false)
    }
  }

  const remove = async () => {
    const extra = project.source === 'local' ? ' Your folder is not deleted.' : ' The downloaded copy of the code is deleted.'
    if (!window.confirm(`Remove ${project.name} from AutoTest?${extra}`)) return
    await smartApi.removeProject(project.id)
    onRemoved()
  }

  const running = activeRun?.status === 'running'

  return (
    <div className="sc-project-view">
      <section className="sc-card sc-hero">
        <div className="sc-hero-text">
          <h1>{project.name}</h1>
          <p className="sc-muted sc-path">{project.root}</p>
          {scan && <p className="sc-meta">{scan.framework_label} · {scan.screens.length} screens · {scan.package_manager}</p>}
        </div>
        <div className="sc-hero-actions">
          {running
            ? <button className="sc-danger" onClick={() => smartApi.cancel(activeRun!.id).catch(() => undefined)}><Square size={16} /> Stop</button>
            : <button className="sc-primary sc-large" disabled={starting || !scan?.supported || !status?.gemini_configured} onClick={start}>
                {starting ? <Loader2 className="sc-spin" size={18} /> : <Play size={18} />} Run all checks
              </button>}
          <button className="sc-icon-btn" title="Remove app" onClick={remove}><Trash2 size={16} /></button>
        </div>
      </section>

      {scanError && <div className="sc-banner sc-banner-error"><XCircle size={18} /> {scanError}</div>}
      {scan && !scan.supported && <div className="sc-banner sc-banner-warn"><AlertTriangle size={18} /> {scan.unsupported_reason}</div>}

      {scan?.supported && !activeRun && <PlanView scan={scan} />}
      {activeRun && <RunView run={activeRun} />}
      {scan?.supported && activeRun && !running && (
        <details className="sc-card sc-plan-collapsed"><summary>What AutoTest checks in this app</summary><PlanView scan={scan} bare /></details>
      )}

      {runs.length > 0 && (
        <section className="sc-card">
          <h2>History</h2>
          <ul className="sc-history">
            {runs.map((item) => (
              <li key={item.id}>
                <button className={item.id === activeRun?.id ? 'is-active' : ''} onClick={() => smartApi.run(item.id).then(setActiveRun).catch(() => undefined)}>
                  <span>{new Date(item.started_at).toLocaleString()}</span>
                  <RunBadge item={item} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function RunBadge({ item }: { item: RunListItem }) {
  if (item.status === 'running') return <span className="sc-pill sc-pill-running">Running</span>
  if (item.status === 'cancelled') return <span className="sc-pill">Stopped</span>
  if (item.status === 'failed' || !item.summary) return <span className="sc-pill sc-pill-failed">Did not finish</span>
  const { failed, flagged, passed } = item.summary
  return (
    <span className="sc-history-counts">
      <span className="sc-pill sc-pill-passed">{passed} passed</span>
      {failed > 0 && <span className="sc-pill sc-pill-failed">{failed} failed</span>}
      {flagged > 0 && <span className="sc-pill sc-pill-flagged">{flagged} flagged</span>}
    </span>
  )
}

function PlanView({ scan, bare }: { scan: ScanResult; bare?: boolean }) {
  const grouped = useMemo(() => {
    const groups = new Map<string, { title: string; files: string[]; kind: string; count: number }>()
    for (const area of scan.areas) {
      const key = area.kind
      const title = area.kind === 'forms' ? 'Forms & input validation' : area.kind === 'screens' ? 'Every screen loads' : area.title
      const group = groups.get(key) ?? { title, files: [], kind: area.kind, count: 0 }
      group.files.push(...area.files)
      group.count += 1
      groups.set(key, group)
    }
    return [...groups.values()]
  }, [scan])
  const body = (
    <>
      <div className="sc-plan-grid">
        {grouped.map((group) => (
          <div className="sc-plan-item" key={group.kind}>
            <CheckCircle2 size={18} className="sc-ok" />
            <div>
              <strong>{group.title}</strong>
              <p>{KIND_HINT[group.kind]}</p>
              <span className="sc-muted sc-small">{group.kind === 'screens' ? `${group.files.length} screens` : group.files.map((file) => file.split('/').slice(-3).join('/')).join(', ')}</span>
            </div>
          </div>
        ))}
        {scan.not_found.map((title) => (
          <div className="sc-plan-item is-missing" key={title}>
            <CircleSlash size={18} />
            <div><strong>{title}</strong><p>Not found in this app, so not checked.</p></div>
          </div>
        ))}
      </div>
      {!bare && <p className="sc-muted sc-small">A full run usually takes 5–15 minutes. The app's own code is not changed: tests are kept in a hidden <code>.autotest</code> folder inside it.</p>}
    </>
  )
  if (bare) return body
  return <section className="sc-card"><h2>What AutoTest will check</h2>{body}</section>
}

// ---------------------------------------------------------------------------------

function RunView({ run }: { run: Run }) {
  const [showLog, setShowLog] = useState(false)
  const logRef = useRef<HTMLPreElement>(null)
  useEffect(() => { if (showLog && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight }, [run.log.length, showLog])

  if (run.status === 'running' || !run.summary) {
    return (
      <section className="sc-card">
        <h2>{run.status === 'running' ? 'Checking the app…' : run.status === 'cancelled' ? 'Check stopped' : 'Check did not finish'}</h2>
        {run.error && <div className="sc-banner sc-banner-error"><XCircle size={18} /><span className="sc-pre-wrap">{run.error}</span></div>}
        <ol className="sc-steps">
          {run.steps.map((step) => (
            <li key={step.id} className={`is-${step.status}`}>
              <StepIcon status={step.status} />
              <span className="sc-step-label">{step.label}</span>
              {step.detail && <span className="sc-muted sc-small">{step.detail}</span>}
            </li>
          ))}
        </ol>
        {run.ai_usage && <UsageLine usage={run.ai_usage} />}
        <button className="sc-link" onClick={() => setShowLog(!showLog)}>{showLog ? 'Hide' : 'Show'} technical details</button>
        {showLog && <pre ref={logRef} className="sc-log">{run.log.join('\n')}</pre>}
      </section>
    )
  }
  return <Report run={run} />
}

function StepIcon({ status }: { status: string }) {
  if (status === 'running') return <Loader2 size={18} className="sc-spin sc-accent" />
  if (status === 'done') return <CheckCircle2 size={18} className="sc-ok" />
  if (status === 'skipped') return <CheckCircle2 size={18} className="sc-muted" />
  if (status === 'warning') return <AlertTriangle size={18} className="sc-warn" />
  if (status === 'failed') return <XCircle size={18} className="sc-bad" />
  return <CircleDashed size={18} className="sc-muted" />
}

function Report({ run }: { run: Run }) {
  const summary = run.summary!
  const [filter, setFilter] = useState<'all' | 'problems'>('all')
  const areas = run.areas.filter((area) => filter === 'all' || area.status !== 'passed')
  const tone = summary.failed > 0 ? 'bad' : summary.flagged > 0 ? 'warn' : 'ok'
  return (
    <>
      <section className={`sc-card sc-summary is-${tone}`}>
        <div className="sc-score">
          <strong>{summary.score ?? '–'}{summary.score !== null && <small>%</small>}</strong>
          <span>of verified checks passed</span>
        </div>
        <div className="sc-summary-text">
          <h2>{summary.failed > 0 ? `${summary.failed} problem${summary.failed === 1 ? '' : 's'} found`
            : summary.flagged > 0 ? 'No breakages, some warnings' : 'Everything checked works'}</h2>
          <div className="sc-counts">
            <Count status="passed" value={summary.passed} />
            <Count status="failed" value={summary.failed} />
            <Count status="flagged" value={summary.flagged} />
            <Count status="not_verified" value={summary.not_verified} />
          </div>
          <p className="sc-muted sc-small">
            Checked {new Date(run.finished_at ?? run.started_at).toLocaleString()} · {run.scan?.framework}
            {run.scan?.not_found.length ? ` · Not in this app: ${run.scan.not_found.join(', ')}` : ''}
          </p>
          {run.ai_usage && <UsageLine usage={run.ai_usage} />}
        </div>
        <button className="sc-ghost" onClick={() => downloadReport(run)}><Download size={16} /> Download report</button>
      </section>

      {run.notes.map((note) => <div key={note} className="sc-banner sc-banner-warn"><AlertTriangle size={18} /> {note}</div>)}

      <div className="sc-legend">
        <span><b className="sc-dot is-failed" /> <b>Failed</b>: something is broken</span>
        <span><b className="sc-dot is-flagged" /> <b>Flagged</b>: works, but risky (e.g. accepts special characters)</span>
        <span><b className="sc-dot is-not_verified" /> <b>Not verified</b>: AutoTest could not test it reliably, so it is not counted</span>
      </div>

      <div className="sc-filter">
        <button className={filter === 'all' ? 'is-active' : ''} onClick={() => setFilter('all')}>All areas</button>
        <button className={filter === 'problems' ? 'is-active' : ''} onClick={() => setFilter('problems')}>Only problems</button>
      </div>

      {areas.map((area) => <AreaCard key={area.id} area={area} />)}
      {areas.length === 0 && <p className="sc-muted sc-pad">No problems found.</p>}
    </>
  )
}

function UsageLine({ usage }: { usage: AIUsage }) {
  const tokens = usage.input_tokens + usage.output_tokens
  return (
    <p className="sc-muted sc-small">
      AI use: {usage.calls} of max {usage.max_calls} calls · {tokens.toLocaleString()} of max {usage.max_tokens.toLocaleString()} tokens
      ({usage.input_tokens.toLocaleString()} in / {usage.output_tokens.toLocaleString()} out) · {usage.model}
      {usage.estimated_cost_usd !== null && ` · about $${usage.estimated_cost_usd.toFixed(2)}`}
      {usage.stopped_by_budget && <b className="sc-warn"> · spending limit reached</b>}
    </p>
  )
}

function Count({ status, value }: { status: CheckStatus; value: number }) {
  return <span className={`sc-count is-${status}`}><b>{value}</b> {STATUS_LABEL[status]}</span>
}

function AreaCard({ area }: { area: AreaResult }) {
  const problems = area.checks.filter((check) => check.status !== 'passed').length
  const [open, setOpen] = useState(area.status === 'failed' || area.status === 'flagged')
  const counts = (['passed', 'failed', 'flagged', 'not_verified'] as CheckStatus[])
    .map((status) => [status, area.checks.filter((check) => check.status === status).length] as const).filter(([, count]) => count > 0)
  return (
    <section className={`sc-card sc-area is-${area.status ?? 'not_verified'}`}>
      <button className="sc-area-head" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
        <StatusIcon status={area.status ?? 'not_verified'} />
        <div className="sc-area-title">
          <strong>{area.title}</strong>
          <span className="sc-muted sc-small">{area.kind === 'screens' ? `${area.files.length} screens` : area.files.join(', ')}</span>
        </div>
        <span className="sc-area-counts">
          {counts.map(([status, count]) => <span key={status} className={`sc-pill sc-pill-${status}`}>{count} {STATUS_LABEL[status].toLowerCase()}</span>)}
          {area.checks.length === 0 && <span className="sc-pill sc-pill-not_verified">not verified</span>}
        </span>
      </button>
      {open && (
        <div className="sc-area-body">
          {area.note && <p className="sc-note"><HelpCircle size={16} /> {area.note}</p>}
          {area.error && <details className="sc-tech"><summary>Technical details</summary><pre>{area.error}</pre></details>}
          <ul className="sc-checks">
            {[...area.checks].sort((a, b) => order(a) - order(b)).map((check, index) => <CheckRow key={index} check={check} testFile={area.test_file} />)}
          </ul>
          {problems === 0 && area.checks.length > 0 && <p className="sc-muted sc-small">All {area.checks.length} checks passed.</p>}
          {area.coverage?.some((entry) => entry.not_applicable) && (
            <details className="sc-tech">
              <summary>Not applicable on this screen ({area.coverage.filter((entry) => entry.not_applicable).length})</summary>
              <ul className="sc-reviews">
                {area.coverage.filter((entry) => entry.not_applicable).map((entry, index) => <li key={index}><b>{entry.item}</b>: {entry.not_applicable}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  )
}

const order = (check: Check) => ({ failed: 0, flagged: 1, not_verified: 2, passed: 3 })[check.status]

function CheckRow({ check, testFile }: { check: Check; testFile: string | null }) {
  return (
    <li className={`sc-check is-${check.status}`}>
      <StatusIcon status={check.status} />
      <div>
        <div className="sc-check-title">
          {check.title}
          {check.kind === 'flag' && <span className="sc-tag">good practice</span>}
        </div>
        {check.explanation && <p className="sc-explain">{check.explanation}</p>}
        {check.reviews && check.reviews.length > 0 && (
          <details className="sc-tech">
            <summary>How AutoTest double-checked this ({check.reviews.length})</summary>
            <ul className="sc-reviews">{check.reviews.map((review, index) => <li key={index}>{review}</li>)}</ul>
            <p className="sc-muted sc-small">Earlier versions of the test are kept in .autotest/history inside the app.</p>
          </details>
        )}
        {check.error && (
          <details className="sc-tech">
            <summary>Technical details</summary>
            <pre>{check.error}</pre>
            {testFile && <p className="sc-muted sc-small">Test file: {testFile}</p>}
          </details>
        )}
      </div>
    </li>
  )
}

function StatusIcon({ status }: { status: CheckStatus }) {
  if (status === 'passed') return <CheckCircle2 size={18} className="sc-ok" />
  if (status === 'failed') return <XCircle size={18} className="sc-bad" />
  if (status === 'flagged') return <AlertTriangle size={18} className="sc-warn" />
  return <HelpCircle size={18} className="sc-muted" />
}

// ---------------------------------------------------------------------------------

function AddAppDialog({ status, onClose, onAdded }: { status: Status; onClose: () => void; onAdded: (project: Project) => void }) {
  const [tab, setTab] = useState<'folder' | 'git' | 'zip'>(status.local_paths_allowed ? 'folder' : 'git')
  const [path, setPath] = useState('')
  const [url, setUrl] = useState('')
  const [branch, setBranch] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const browse = async () => {
    const chosen = await window.autotest?.selectFolder()
    if (chosen) setPath(chosen)
  }

  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      const project = tab === 'folder' ? await smartApi.addLocal(path)
        : tab === 'git' ? await smartApi.addGit(url, branch)
        : file ? await smartApi.upload(file) : null
      if (project) onAdded(project)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const ready = tab === 'folder' ? path.trim() : tab === 'git' ? url.trim() : file
  return (
    <Dialog title="Add an app" onClose={onClose}>
      <div className="sc-tabs">
        {status.local_paths_allowed && <button className={tab === 'folder' ? 'is-active' : ''} onClick={() => setTab('folder')}><FolderOpen size={16} /> Folder</button>}
        <button className={tab === 'git' ? 'is-active' : ''} onClick={() => setTab('git')}><GitBranch size={16} /> Git URL</button>
        <button className={tab === 'zip' ? 'is-active' : ''} onClick={() => setTab('zip')}><Upload size={16} /> Upload zip</button>
      </div>
      {tab === 'folder' && (
        <label className="sc-field">
          <span>The app's top folder (the one with package.json)</span>
          <div className="sc-row">
            <input value={path} onChange={(event) => setPath(event.target.value)} placeholder="C:\Projects\Castrova\castrova-web" />
            {window.autotest && <button className="sc-ghost" onClick={browse}>Browse…</button>}
          </div>
        </label>
      )}
      {tab === 'git' && (
        <>
          <label className="sc-field"><span>Repository URL (public, https)</span>
            <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://github.com/team/app.git" /></label>
          <label className="sc-field"><span>Branch (optional)</span>
            <input value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="main" /></label>
          {!status.git_available && <p className="sc-bad sc-small">Git is not installed on the server.</p>}
        </>
      )}
      {tab === 'zip' && (
        <label className="sc-field"><span>A .zip of the app's code (without node_modules), up to 300 MB</span>
          <input type="file" accept=".zip" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
      )}
      {error && <p className="sc-bad sc-pre-wrap">{error}</p>}
      <div className="sc-dialog-actions">
        <button className="sc-ghost" onClick={onClose}>Cancel</button>
        <button className="sc-primary" disabled={!ready || busy} onClick={submit}>
          {busy && <Loader2 size={16} className="sc-spin" />} {tab === 'git' && busy ? 'Downloading…' : 'Add app'}
        </button>
      </div>
    </Dialog>
  )
}

function SettingsDialog({ status, onClose, onSaved }: { status: Status; onClose: () => void; onSaved: (status: Status) => void }) {
  const [key, setKey] = useState('')
  const [model, setModel] = useState(status.model)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    setBusy(true)
    try { onSaved(await smartApi.saveGemini(key, model)) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  return (
    <Dialog title="Settings" onClose={onClose}>
      <p className="sc-muted">AutoTest uses Google Gemini to write and double-check tests. Only the code of the screens being tested is sent to Gemini.</p>
      <label className="sc-field"><span>Gemini API key {status.gemini_configured && <em className="sc-ok">(saved, leave empty to keep)</em>}</span>
        <input type="password" value={key} onChange={(event) => setKey(event.target.value)} placeholder="AIza…" autoComplete="off" /></label>
      <label className="sc-field"><span>Model</span>
        <input value={model} onChange={(event) => setModel(event.target.value)} /></label>
      {error && <p className="sc-bad">{error}</p>}
      <div className="sc-dialog-actions">
        <button className="sc-ghost" onClick={onClose}>Cancel</button>
        <button className="sc-primary" disabled={busy} onClick={save}>Save</button>
      </div>
    </Dialog>
  )
}

function AccessKeyScreen({ onDone }: { onDone: () => void }) {
  const [key, setKey] = useState('')
  return (
    <div className="sc sc-center">
      <section className="sc-card sc-narrow">
        <h1>AutoTest</h1>
        <p className="sc-muted">This AutoTest server is protected. Enter the access key you were given.</p>
        <input type="password" value={key} onChange={(event) => setKey(event.target.value)} placeholder="Access key"
          onKeyDown={(event) => { if (event.key === 'Enter' && key) { setAccessKey(key); onDone() } }} />
        <button className="sc-primary sc-wide" disabled={!key} onClick={() => { setAccessKey(key); onDone() }}>Continue</button>
      </section>
    </div>
  )
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="sc-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="sc-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  )
}
