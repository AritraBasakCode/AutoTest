"""Isolated test toolchain inside the app under test, and process helpers.

The toolchain is installed into ``<app>/.autotest/node_modules`` with
``--legacy-peer-deps`` so React and React DOM are *not* installed there: Node
then resolves them from the app's own ``node_modules``, giving a single React.
The app's package.json and lockfile are never modified.
"""
from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import threading
from pathlib import Path
from typing import Callable

from . import config

TOOLCHAIN_VERSION = "1"
TOOLCHAIN_PACKAGES = {
    "vitest": "5.1.2",
    "vite": "8.4.4",
    "@vitejs/plugin-react": "6.3.1",
    "jsdom": "31.3.0",
    "@testing-library/react": "16.3.3",
    "@testing-library/dom": "10.4.2",
    "@testing-library/user-event": "14.6.15",
    "@testing-library/jest-dom": "8.0.0",
}

Log = Callable[[str], None]


class ToolchainError(RuntimeError):
    pass


class Cancelled(RuntimeError):
    pass


# --- Processes ---------------------------------------------------------------

def child_env() -> dict[str, str]:
    env = {key: value for key, value in os.environ.items()
           if not any(marker in key.upper() for marker in config.SECRET_ENV_MARKERS)}
    env.update({"CI": "1", "NODE_ENV": "test", "FORCE_COLOR": "0", "NO_COLOR": "1", "BROWSERSLIST_IGNORE_OLD_DATA": "1"})
    return env


def node_executable() -> str:
    node = shutil.which("node")
    if not node:
        raise ToolchainError("Node.js is not installed. Install Node.js 20 or later from nodejs.org, then try again.")
    return node


def npm_command() -> list[str]:
    """Run npm through node directly so no command shell is involved."""
    node = node_executable()
    cli = Path(node).parent / "node_modules" / "npm" / "bin" / "npm-cli.js"
    if cli.is_file():
        return [node, str(cli)]
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not npm:
        raise ToolchainError("npm was not found next to Node.js. Reinstall Node.js, then try again.")
    return [npm]


class TimedOut(RuntimeError):
    pass


class ProcessRunner:
    """Runs child processes (possibly several at once) and can kill all their trees on cancel."""

    def __init__(self) -> None:
        self.processes: set[subprocess.Popen] = set()
        self.cancelled = False
        self._lock = threading.Lock()

    def cancel(self) -> None:
        self.cancelled = True
        with self._lock:
            processes = list(self.processes)
        for process in processes:
            if process.poll() is None:
                kill_tree(process)

    def run(self, command: list[str], cwd: Path, log: Log, timeout: int, *, raise_on_timeout: bool = False) -> tuple[int, str]:
        if self.cancelled:
            raise Cancelled()
        flags = subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0
        process = subprocess.Popen(command, cwd=str(cwd), env=child_env(), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   stdin=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace",
                                   creationflags=flags, start_new_session=os.name != "nt")
        with self._lock:
            self.processes.add(process)
        timed_out = threading.Event()

        def on_timeout() -> None:
            timed_out.set()
            kill_tree(process)

        timer = threading.Timer(timeout, on_timeout)
        timer.start()
        lines: list[str] = []
        try:
            assert process.stdout is not None
            for line in process.stdout:
                line = line.rstrip()
                lines.append(line)
                if line.strip():
                    log(line[:400])
            process.wait()
        finally:
            timer.cancel()
            with self._lock:
                self.processes.discard(process)
        if self.cancelled:
            raise Cancelled()
        if timed_out.is_set() and raise_on_timeout:
            raise TimedOut(f"Stopped after {timeout} seconds")
        return process.returncode, "\n".join(lines[-400:])


def kill_tree(process: subprocess.Popen) -> None:
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, timeout=30)
        else:
            os.killpg(os.getpgid(process.pid), signal.SIGKILL)
    except (OSError, subprocess.SubprocessError):
        process.kill()


# --- App dependencies --------------------------------------------------------

def install_app_dependencies(root: Path, manager: str, runner: ProcessRunner, log: Log) -> None:
    if manager == "npm":
        command = npm_command() + (["ci"] if (root / "package-lock.json").exists() else ["install"]) + ["--no-audit", "--no-fund"]
    else:
        executable = shutil.which(f"{manager}.cmd" if os.name == "nt" else manager) or shutil.which(manager)
        if not executable:
            raise ToolchainError(f"This app uses {manager}, which is not installed. Install {manager} or run '{manager} install' in the app folder.")
        command = [executable, "install"]
    log(f"Installing the app's packages with {manager} (first run only, can take several minutes)…")
    code, output = runner.run(command, root, log, timeout=1800)
    if code != 0:
        raise ToolchainError(f"Installing the app's packages failed. Last output:\n{output[-1500:]}")


# --- Workspace scaffold ------------------------------------------------------

def workspace(root: Path) -> Path:
    return root / config.WORKSPACE_DIRNAME


def ensure_toolchain(root: Path, runner: ProcessRunner, log: Log) -> None:
    folder = workspace(root)
    folder.mkdir(exist_ok=True)
    (folder / ".gitignore").write_text("# Created by AutoTest Smart Check. Safe to delete.\n*\n", encoding="utf-8")
    marker = folder / "node_modules" / ".autotest-toolchain"
    wanted = json.dumps({"version": TOOLCHAIN_VERSION, "packages": TOOLCHAIN_PACKAGES}, sort_keys=True)
    if marker.is_file() and marker.read_text(encoding="utf-8") == wanted:
        log("Test tools already installed.")
        return
    package = {"name": "autotest-smartcheck", "private": True, "type": "module", "devDependencies": TOOLCHAIN_PACKAGES}
    (folder / "package.json").write_text(json.dumps(package, indent=2), encoding="utf-8")
    log("Installing test tools into .autotest (first run for this app only)…")
    code, output = runner.run(npm_command() + ["install", "--no-audit", "--no-fund", "--legacy-peer-deps", "--no-package-lock"],
                              folder, log, timeout=1800)
    if code != 0:
        raise ToolchainError(f"Installing the test tools failed. Last output:\n{output[-1500:]}")
    marker.write_text(wanted, encoding="utf-8")


def write_support_files(root: Path, framework: str, aliases: dict[str, str]) -> None:
    folder = workspace(root)
    (folder / "support").mkdir(parents=True, exist_ok=True)
    (folder / "support" / "index.ts").write_text(SUPPORT_TS, encoding="utf-8")
    setup = SETUP_TS + (NEXT_MOCKS_TS if framework.startswith("next") else "")
    (folder / "support" / "setup.ts").write_text(setup, encoding="utf-8")

    alias_entries = []
    for prefix, target in sorted(aliases.items(), key=lambda item: -len(item[0])):
        escaped = prefix.replace("\\", "\\\\").replace(".", "\\.").replace("/", "\\/")
        alias_entries.append(f"      {{ find: /^{escaped}\\/(.*)$/, replacement: {json.dumps(Path(target).as_posix() + '/')} + '$1' }},")
    for package in ("react", "react-dom"):
        if (root / "node_modules" / package).is_dir():
            alias_entries.append(f"      {{ find: /^{package}$/, replacement: {json.dumps((root / 'node_modules' / package).as_posix())} }},")
    config_text = VITEST_CONFIG.replace("__ROOT__", json.dumps(root.as_posix())).replace("__ALIASES__", "\n".join(alias_entries))
    (folder / "vitest.config.mts").write_text(config_text, encoding="utf-8")


def reset_tests(root: Path) -> Path:
    tests = workspace(root) / "tests"
    for folder in (tests, workspace(root) / "history"):
        if folder.is_dir():
            shutil.rmtree(folder)
    tests.mkdir(parents=True)
    results = workspace(root) / "results"
    results.mkdir(exist_ok=True)
    return tests


FILE_TIMEOUT_SECONDS = 150


def run_vitest(root: Path, test_files: list[Path], runner: ProcessRunner, log: Log, label: str,
               timeout: int = FILE_TIMEOUT_SECONDS) -> dict:
    """Run the given test files; returns Vitest's JSON report, or ``{"_crash": ...}`` (``"_timeout": True`` if stuck)."""
    folder = workspace(root)
    output = folder / "results" / f"{label}.json"
    output.unlink(missing_ok=True)
    vitest = folder / "node_modules" / "vitest" / "vitest.mjs"
    command = [node_executable(), str(vitest), "run", "--config", str(folder / "vitest.config.mts"),
               "--reporter=json", f"--outputFile={output}", *[path.relative_to(root).as_posix() for path in test_files]]
    try:
        code, text = runner.run(command, root, log, timeout=timeout, raise_on_timeout=True)
    except TimedOut:
        return {"_timeout": True, "_crash": (f"This test file did not finish within {timeout} seconds, so it was stopped. "
                                             "Something got stuck in an endless loop: either the test, or the screen re-rendering forever.")}
    if not output.is_file():
        return {"_crash": text[-4000:], "_exit": code}
    try:
        return json.loads(output.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {"_crash": text[-4000:], "_exit": code}


VITEST_CONFIG = """// Generated by AutoTest Smart Check. Safe to delete.
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  root: __ROOT__,
  plugins: [react()],
  resolve: {
    alias: [
__ALIASES__
    ],
    dedupe: ['react', 'react-dom'],
  },
  // Never load the app's own PostCSS/Tailwind setup: styles are irrelevant to these checks.
  css: { postcss: { plugins: [] } },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['.autotest/tests/**/*.test.{ts,tsx,js,jsx}'],
    exclude: ['**/node_modules/**'],
    setupFiles: ['.autotest/support/setup.ts'],
    testTimeout: 20000,
    hookTimeout: 20000,
    pool: 'forks',
    css: false,
    restoreMocks: false,
  },
})
"""

SUPPORT_TS = """// Helpers shared by the generated tests. Generated by AutoTest Smart Check.
import { vi } from 'vitest'

/** Navigation calls made by the app (Next.js router is mocked). */
export const mockRouter = {
  push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(() => Promise.resolve()),
}

/** Current URL state for usePathname / useSearchParams / useParams. Tests may change it. */
export const navigationState: { pathname: string; search: string; params: Record<string, string> } = { pathname: '/', search: '', params: {} }

/** Every real network request the app tried to make. They are all blocked. */
export const blockedRequests: string[] = []

/** console.error messages raised while rendering, minus known test-environment noise. */
export const consoleErrors: string[] = []

const NOISE = [/not implemented/i, /not wrapped in act/i, /AutoTest blocked/i, /Network Error/i, /Failed to fetch/i, /ECONNREFUSED/i]
export function recordConsoleError(args: unknown[]) {
  const text = args.map((part) => (part instanceof Error ? part.message : String(part))).join(' ')
  if (!NOISE.some((pattern) => pattern.test(text))) consoleErrors.push(text.slice(0, 500))
}
"""

SETUP_TS = """// Test environment for AutoTest Smart Check. Generated; safe to delete.
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { blockedRequests, consoleErrors, mockRouter, navigationState, recordConsoleError } from './index'

// ---- Block all real network traffic so results never depend on a server ----
const blockedFetch = async (input: unknown) => {
  const url = typeof input === 'string' ? input : (input as { url?: string })?.url ?? String(input)
  blockedRequests.push(url)
  throw new TypeError(`AutoTest blocked a real network request to ${url}`)
}
globalThis.fetch = vi.fn(blockedFetch) as unknown as typeof fetch
if (typeof XMLHttpRequest !== 'undefined') {
  const open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest & { __url?: string }, method: string, url: string | URL, ...rest: unknown[]) {
    this.__url = String(url)
    return (open as (...args: unknown[]) => void).call(this, method, url, ...rest)
  } as typeof XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest & { __url?: string }) {
    blockedRequests.push(this.__url ?? 'unknown')
    setTimeout(() => {
      this.onerror?.(new ProgressEvent('error') as ProgressEvent<XMLHttpRequestEventTarget>)
    }, 0)
  }
}
if (typeof WebSocket !== 'undefined') {
  // @ts-expect-error replace with an inert socket
  globalThis.WebSocket = class { readyState = 3; send() {} close() {} addEventListener() {} removeEventListener() {} }
}

// ---- Browser APIs that jsdom lacks ----
const noop = () => {}
if (!window.matchMedia) {
  window.matchMedia = (query: string) => ({ matches: false, media: query, onchange: null, addListener: noop, removeListener: noop,
    addEventListener: noop, removeEventListener: noop, dispatchEvent: () => false }) as MediaQueryList
}
class InertObserver { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } root = null; rootMargin = ''; thresholds = [] }
// @ts-expect-error minimal observer
globalThis.IntersectionObserver ??= InertObserver
// @ts-expect-error minimal observer
globalThis.ResizeObserver ??= InertObserver
window.scrollTo = noop as typeof window.scrollTo
Element.prototype.scrollIntoView ??= noop
Element.prototype.scrollTo ??= noop as typeof Element.prototype.scrollTo
// @ts-expect-error pointer capture helpers used by headless UI libraries
Element.prototype.hasPointerCapture ??= () => false
Element.prototype.releasePointerCapture ??= noop
URL.createObjectURL ??= () => 'blob:autotest'
URL.revokeObjectURL ??= noop
HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext
HTMLMediaElement.prototype.play = () => Promise.resolve()
HTMLMediaElement.prototype.pause = noop

const originalConsoleError = console.error
console.error = (...args: unknown[]) => { recordConsoleError(args); originalConsoleError(...args) }

beforeEach(() => {
  blockedRequests.length = 0
  consoleErrors.length = 0
  navigationState.pathname = '/'
  navigationState.search = ''
  navigationState.params = {}
  Object.values(mockRouter).forEach((fn) => fn.mockClear())
  localStorage.clear()
  sessionStorage.clear()
})
afterEach(() => { cleanup() })
"""

NEXT_MOCKS_TS = """
// ---- Next.js runtime pieces that need a real server ----
vi.mock('next/navigation', async () => {
  const support = await import('./index')
  return {
    useRouter: () => support.mockRouter,
    usePathname: () => support.navigationState.pathname,
    useSearchParams: () => new URLSearchParams(support.navigationState.search),
    useParams: () => support.navigationState.params,
    useSelectedLayoutSegment: () => null,
    useSelectedLayoutSegments: () => [],
    redirect: vi.fn((url: string) => { throw new Error(`NEXT_REDIRECT:${url}`) }),
    permanentRedirect: vi.fn((url: string) => { throw new Error(`NEXT_REDIRECT:${url}`) }),
    notFound: vi.fn(() => { throw new Error('NEXT_NOT_FOUND') }),
  }
})
vi.mock('next/link', async () => {
  const React = await import('react')
  const Link = React.forwardRef(function Link(props: Record<string, unknown>, ref) {
    const { href, children, prefetch, replace, scroll, shallow, passHref, legacyBehavior, locale, ...rest } = props
    void prefetch; void replace; void scroll; void shallow; void passHref; void legacyBehavior; void locale
    const target = typeof href === 'string' ? href : ((href as { pathname?: string })?.pathname ?? '')
    return React.createElement('a', { ...rest, href: target, ref }, children as React.ReactNode)
  })
  return { __esModule: true, default: Link }
})
vi.mock('next/image', async () => {
  const React = await import('react')
  function Image(props: Record<string, unknown>) {
    const { src, fill, priority, placeholder, blurDataURL, loader, quality, unoptimized, sizes, ...rest } = props
    void fill; void priority; void placeholder; void blurDataURL; void loader; void quality; void unoptimized; void sizes
    const url = typeof src === 'string' ? src : ((src as { src?: string })?.src ?? '')
    return React.createElement('img', { ...rest, src: url })
  }
  return { __esModule: true, default: Image }
})
vi.mock('next/dynamic', async () => {
  const React = await import('react')
  return {
    __esModule: true,
    default: (loader: () => Promise<unknown>) => {
      const Lazy = React.lazy(async () => {
        const loaded = (await loader()) as { default?: React.ComponentType } | React.ComponentType
        return { default: (loaded as { default?: React.ComponentType }).default ?? (loaded as React.ComponentType) }
      })
      return (props: Record<string, unknown>) => React.createElement(React.Suspense, { fallback: null }, React.createElement(Lazy, props))
    },
  }
})
const fontStub = () => ({ className: 'autotest-font', style: { fontFamily: 'sans-serif' }, variable: '--autotest-font' })
vi.mock('next/font/google', () => new Proxy({}, { get: (_target, name) => (name === '__esModule' ? true : fontStub) }))
vi.mock('next/font/local', () => ({ __esModule: true, default: fontStub }))
vi.mock('next/headers', () => ({
  cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
  draftMode: () => ({ isEnabled: false }),
}))
vi.mock('server-only', () => ({}))
"""
