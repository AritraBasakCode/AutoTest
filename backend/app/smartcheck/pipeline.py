"""Run a Smart Check end to end in a background thread.

Result statuses per check:
  passed        the test ran and passed
  failed        a [must] test failed and the source confirms the app is at fault
  flagged       a [flag] test failed and the source confirms it (a warning)
  not_verified  the test could not be made to run reliably; counted neither way
"""
from __future__ import annotations

import json
import re
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import discovery, llm, prompts, store, toolchain
from .discovery import Area, Scan

STEPS = [
    ("scan", "Scan the app"),
    ("deps", "Install the app's packages"),
    ("tools", "Prepare test tools"),
    ("wiring", "Learn how the app is wired"),
    ("write", "Write tests with AI"),
    ("run", "Run tests"),
    ("verify", "Double-check failures"),
    ("report", "Build the report"),
]
SCREENS_PER_FILE = 8
MAX_FIX_ROUNDS = 2
ANSI = re.compile(r"\x1b\[[0-9;]*m")
TITLE_TAG = re.compile(r"^\s*\[(must|flag)\]\s*", re.I)

ACTIVE: dict[str, "RunContext"] = {}
_active_lock = threading.Lock()


class RunContext:
    def __init__(self, project: dict, only_kinds: list[str] | None = None) -> None:
        self.runner = toolchain.ProcessRunner()
        self.budget = llm.Budget()
        self.only_kinds = set(only_kinds or [])
        self.root = Path(project["root"])
        self.last_save = 0.0
        self.lock = threading.Lock()
        self.run: dict = {
            "id": uuid.uuid4().hex[:16], "project_id": project["id"], "project_name": project["name"], "root": project["root"],
            "status": "running", "started_at": store.now(), "finished_at": None, "error": None,
            "steps": [{"id": step_id, "label": label, "status": "pending", "detail": ""} for step_id, label in STEPS],
            "log": [], "scan": None, "areas": [], "summary": None, "notes": [],
            "ai_usage": None,
        }

    def log(self, line: str) -> None:
        with self.lock:
            self.run["log"].append(ANSI.sub("", line))
            del self.run["log"][:-400]
        if time.monotonic() - self.last_save > 2:
            self.save()

    def step(self, step_id: str, status: str, detail: str = "") -> None:
        with self.lock:
            for step in self.run["steps"]:
                if step["id"] == step_id:
                    step["status"], step["detail"] = status, detail
        if status in ("running", "done", "skipped"):
            self.log(f"— {dict(STEPS)[step_id]}{': ' + detail if detail else ''}")
        self.save()

    def save(self) -> None:
        self.last_save = time.monotonic()
        with self.lock:
            self.run["ai_usage"] = self.budget.summary()
            snapshot = json.loads(json.dumps(self.run))
        try:
            store.save_run(snapshot)
        except OSError as exc:
            # Saving progress must never stop a check; the next save catches up.
            with self.lock:
                self.run["log"].append(f"(Could not save progress this time: {exc})")


# --- Public API ----------------------------------------------------------------

def start(project: dict, only_kinds: list[str] | None = None) -> dict:
    with _active_lock:
        if any(context.run["project_id"] == project["id"] for context in ACTIVE.values()):
            raise RuntimeError("A check is already running for this app.")
        context = RunContext(project, only_kinds)
        ACTIVE[context.run["id"]] = context
    context.save()
    threading.Thread(target=_execute, args=(context,), daemon=True, name=f"smartcheck-{context.run['id']}").start()
    return context.run


def cancel(run_id: str) -> bool:
    context = ACTIVE.get(run_id)
    if not context:
        return False
    context.runner.cancel()
    return True


def current(run_id: str) -> dict | None:
    context = ACTIVE.get(run_id)
    if context:
        with context.lock:
            return json.loads(json.dumps(context.run))
    run = store.get_run(run_id)
    if run and run["status"] == "running":
        run["status"], run["error"] = "failed", "The check was interrupted (the server restarted)."
        store.save_run(run)
    return run


# --- Pipeline --------------------------------------------------------------------

def _execute(context: RunContext) -> None:
    run = context.run
    try:
        _pipeline(context)
        run["status"] = "done"
    except toolchain.Cancelled:
        run["status"], run["error"] = "cancelled", "The check was stopped."
    except (toolchain.ToolchainError, llm.LLMError, ValueError) as exc:
        run["status"], run["error"] = "failed", str(exc)
    except Exception as exc:  # report unexpected errors instead of dying silently
        run["status"], run["error"] = "failed", f"Unexpected error: {exc}"
        context.log(traceback.format_exc())
    finally:
        for step in run["steps"]:
            if step["status"] == "running":
                step["status"] = "failed" if run["status"] != "done" else "done"
        run["finished_at"] = store.now()
        context.save()
        with _active_lock:
            ACTIVE.pop(run["id"], None)


def _pipeline(context: RunContext) -> None:
    run, root = context.run, context.root

    context.step("scan", "running")
    scan = discovery.scan(str(root))
    if not scan.supported:
        raise ValueError(scan.unsupported_reason)
    areas = _split_screen_area([area for area in scan.areas if not context.only_kinds or area.kind in context.only_kinds])
    run["scan"] = {"framework": scan.framework_label, "screens": len(scan.screens), "not_found": scan.not_found,
                   "package_manager": scan.package_manager, "uses_toasts": scan.uses_toasts}
    run["areas"] = [_area_record(area) for area in areas]
    context.step("scan", "done", f"{scan.framework_label}, {len(scan.screens)} screens, {len(areas)} areas to check")

    context.step("deps", "running")
    if scan.has_node_modules:
        context.step("deps", "skipped", "Already installed")
    else:
        toolchain.install_app_dependencies(root, scan.package_manager, context.runner, context.log)
        context.step("deps", "done")

    context.step("tools", "running")
    toolchain.ensure_toolchain(root, context.runner, context.log)
    toolchain.write_support_files(root, scan.framework, scan.aliases)
    tests_dir = toolchain.reset_tests(root)
    context.step("tools", "done")

    context.step("wiring", "running")
    wiring_code, wiring_ok = _build_wiring(context, scan)
    context.step("wiring", "done" if wiring_ok else "warning",
                 "Verified" if wiring_ok else "Could not be fully verified; some checks may end up 'not verified'")
    if not wiring_ok:
        run["notes"].append("AutoTest could not fully reproduce how the app wires its providers, so more checks than usual may be 'not verified'.")

    context.step("write", "running", f"0 of {len(areas)} areas")
    written = 0

    def write_area(index: int) -> None:
        nonlocal written
        area, record = areas[index], run["areas"][index]
        try:
            code, coverage = _generate_area_tests(scan, area, wiring_code, context.budget)
            record["coverage"] = coverage
            path = tests_dir / f"{area.id}.test.tsx"
            path.write_text(code, encoding="utf-8")
            record["test_file"] = path.relative_to(root).as_posix()
        except llm.BudgetExceeded as exc:
            record["note"] = f"Skipped to stay within the AI budget. {exc}"
        except llm.LLMError as exc:
            record["note"] = f"AI could not write tests for this area: {exc}"
        with context.lock:
            written += 1
        context.step("write", "running", f"{written} of {len(areas)} areas")

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(write_area, range(len(areas))))
    if context.runner.cancelled:
        raise toolchain.Cancelled()
    context.step("write", "done", f"{sum(1 for record in run['areas'] if record.get('test_file'))} test files")

    context.step("run", "running")
    pending = [index for index, record in enumerate(run["areas"]) if record.get("test_file")]
    _run_and_collect(context, pending, "run-1")
    context.step("run", "done")

    context.step("verify", "running")
    _verify(context, scan, areas, wiring_code)
    context.step("verify", "done")

    context.step("report", "running")
    if context.budget.stopped:
        run["notes"].append("The AI spending limit for one run was reached, so some checks were not written or double-checked "
                            "and are shown as 'not verified'. Raise SMARTCHECK_MAX_AI_CALLS / SMARTCHECK_MAX_AI_TOKENS to allow more.")
    _finalize(run)
    context.step("report", "done")


def _split_screen_area(areas: list[Area]) -> list[Area]:
    result: list[Area] = []
    for area in areas:
        if area.kind != "screens" or len(area.files) <= SCREENS_PER_FILE:
            result.append(area)
            continue
        chunks = [area.files[start:start + SCREENS_PER_FILE] for start in range(0, len(area.files), SCREENS_PER_FILE)]
        for number, chunk in enumerate(chunks, 1):
            result.append(Area(f"screens-{number}", "screens", f"Every screen loads ({number}/{len(chunks)})", chunk, area.reason))
    return result


def _area_record(area: Area) -> dict:
    return {"id": area.id, "kind": area.kind, "title": area.title, "files": area.files, "reason": area.reason,
            "test_file": None, "note": None, "crash": None, "tests": {}, "verdicts": {}, "seen_titles": [], "checks": [],
            "history": {}, "area_history": []}


# --- Wiring (renderWithApp) ------------------------------------------------------

def _wiring_context(scan: Scan) -> str:
    root = Path(scan.root)
    if scan.framework == "next-app":
        entries = [path for path in (root / "src/app/layout.tsx", root / "app/layout.tsx", root / "src/app/layout.jsx", root / "app/layout.jsx") if path.is_file()][:1]
    elif scan.framework == "next-pages":
        entries = [path for name in ("_app.tsx", "_app.jsx", "_app.js") for path in (root / "src/pages" / name, root / "pages" / name) if path.is_file()][:1]
    else:
        entries = [path for name in ("main.tsx", "main.jsx", "index.tsx", "index.jsx", "index.js", "App.tsx", "App.jsx", "App.js")
                   for path in (root / "src" / name,) if path.is_file()][:3]
    files = [path.relative_to(root).as_posix() for path in entries]
    return discovery.source_context(root, files, scan.aliases, budget=40_000, depth=2) if files else "(no entry file found)"


def _build_wiring(context: RunContext, scan: Scan) -> tuple[str, bool]:
    root = Path(scan.root)
    package = discovery.load_json_lenient(root / "package.json")
    deps = {**package.get("dependencies", {}), **package.get("devDependencies", {})}
    uses_router = "react-router-dom" in deps or "react-router" in deps
    wiring_context = _wiring_context(scan)
    code = llm.generate_json(prompts.wiring_prompt(scan.framework_label, wiring_context, uses_router), prompts.CODE_SCHEMA,
                             budget=context.budget, max_output_tokens=6000)["code"]
    support = toolchain.workspace(root) / "support" / "app.tsx"
    probe = toolchain.workspace(root) / "tests" / "__wiring.test.tsx"
    probe.write_text(
        "import { it, expect } from 'vitest'\nimport { screen } from '@testing-library/react'\nimport { renderWithApp } from '../support/app'\n"
        "it('wiring', async () => {\n  renderWithApp(<div>autotest-wiring-probe</div>)\n  expect(await screen.findByText('autotest-wiring-probe')).toBeInTheDocument()\n})\n",
        encoding="utf-8")
    try:
        for attempt in range(3):
            support.write_text(code, encoding="utf-8")
            report = toolchain.run_vitest(root, [probe], context.runner, context.log, f"wiring-{attempt}")
            error = _wiring_error(report)
            if error is None:
                return code, True
            if attempt == 2:
                break
            context.log("Adjusting the app wiring helper…")
            code = llm.generate_json(prompts.wiring_repair_prompt(code, error[:4000], wiring_context), prompts.CODE_SCHEMA,
                                     budget=context.budget, max_output_tokens=6000)["code"]
        return code, False
    finally:
        probe.unlink(missing_ok=True)


def _wiring_error(report: dict) -> str | None:
    if "_crash" in report:
        return report["_crash"]
    for file_result in report.get("testResults", []):
        if file_result.get("status") != "passed":
            messages = [message for assertion in file_result.get("assertionResults", []) for message in assertion.get("failureMessages", [])]
            return ANSI.sub("", "\n".join(messages) or file_result.get("message", "unknown failure"))
    return None if report.get("numPassedTests") else "The probe test did not run."


# --- Writing tests ---------------------------------------------------------------

def import_specifier(root: Path, aliases: dict[str, str], relative: str) -> str:
    absolute = (root / relative).resolve()
    stem_path = absolute.with_suffix("")
    for prefix, target in sorted(aliases.items(), key=lambda item: -len(item[1])):
        try:
            inside = stem_path.relative_to(Path(target).resolve())
        except ValueError:
            continue
        return f"{prefix}/{inside.as_posix()}"
    tests_dir = root / ".autotest" / "tests"
    parts = len(tests_dir.relative_to(root).parts)
    return "../" * parts + stem_path.relative_to(root).as_posix()


def _generate_area_tests(scan: Scan, area: Area, wiring_code: str, budget: llm.Budget) -> tuple[str, list[dict]]:
    root = Path(scan.root)
    targets = [(path, import_specifier(root, scan.aliases, path)) for path in area.files]
    if area.kind == "screens":
        routes = {screen.path: screen.route for screen in scan.screens}
        screens = [{"route": routes.get(path, path), "path": path} for path in area.files]
        context = discovery.source_context(root, area.files, scan.aliases, budget=30_000, depth=1)
    else:
        screens = None
        context = discovery.source_context(root, area.files, scan.aliases, budget=50_000, depth=2)
    prompt = prompts.write_tests_prompt(area.kind, area.title, targets, context, wiring_code, scan.framework_label, screens)
    answer = llm.generate_json(prompt, prompts.TESTS_SCHEMA, budget=budget)
    coverage = [{"item": str(entry.get("item", ""))[:300], "tests": entry.get("test_titles", []),
                 "not_applicable": str(entry.get("not_applicable_reason", ""))[:300]} for entry in answer.get("coverage", [])]
    return _sanitize_code(answer["code"]), coverage


def _sanitize_code(code: str) -> str:
    code = re.sub(r"^```[a-z]*\n|\n```\s*$", "", code.strip())
    # Focused or skipped tests would silently hide checks.
    return re.sub(r"\b(it|test|describe)\.(only|skip|todo)\(", r"\1(", code) + "\n"


# --- Running and verifying -------------------------------------------------------

def _run_and_collect(context: RunContext, indexes: list[int], label: str) -> None:
    run, root = context.run, context.root
    if not indexes:
        return
    # One Vitest process per test file (3 at a time) with its own time limit, so a file
    # that gets stuck in an endless loop only affects its own area.
    def run_one(index: int) -> tuple[int, dict]:
        record = run["areas"][index]
        return index, toolchain.run_vitest(root, [root / record["test_file"]], context.runner, context.log, f"{label}-{record['id']}")

    with ThreadPoolExecutor(max_workers=3) as pool:
        reports = dict(pool.map(run_one, indexes))
    if context.runner.cancelled:
        raise toolchain.Cancelled()
    for index in indexes:
        record = run["areas"][index]
        report = reports[index]
        if report.get("_timeout"):
            context.log(f"{record['title']}: tests did not finish in time and were stopped.")
        by_path = {Path(result.get("name", "")).resolve(): result for result in report.get("testResults", [])}
        result = by_path.get((root / record["test_file"]).resolve())
        record["tests"], record["crash"] = {}, None
        if result is None:
            record["crash"] = report.get("_crash") or "The test file did not run."
            continue
        assertions = result.get("assertionResults", [])
        if not assertions:
            record["crash"] = ANSI.sub("", result.get("message") or "The test file failed to load.")[:6000]
            continue
        for assertion in assertions:
            title = assertion.get("title", "").strip()
            status = assertion.get("status")
            error = ANSI.sub("", "\n".join(assertion.get("failureMessages", [])))[:3000]
            record["tests"][title] = {"status": "passed" if status == "passed" else "failed" if status == "failed" else "skipped",
                                      "error": error}
            if title not in record["seen_titles"]:
                record["seen_titles"].append(title)


def _failures_text(record: dict) -> str:
    if record["crash"]:
        return f"The whole test file failed to run:\n{record['crash'][:5000]}"
    lines = []
    for title, test in record["tests"].items():
        if test["status"] == "failed":
            lines.append(f"### {title}\n{test['error'][:1500]}")
    return "\n\n".join(lines)


def _needs_attention(record: dict) -> bool:
    return bool(record.get("test_file")) and (bool(record["crash"]) or any(test["status"] == "failed" for test in record["tests"].values()))


def _verify(context: RunContext, scan: Scan, areas: list[Area], wiring_code: str) -> None:
    run, root = context.run, context.root
    pending = [index for index, record in enumerate(run["areas"]) if _needs_attention(record)]
    for round_number in range(MAX_FIX_ROUNDS + 1):
        if not pending:
            return
        allow_fix = round_number < MAX_FIX_ROUNDS
        context.step("verify", "running", f"Round {round_number + 1}: reviewing {len(pending)} area(s)")
        rerun: list[int] = []

        def review(index: int) -> None:
            record, area = run["areas"][index], areas[index]
            path = root / record["test_file"]
            size, depth = (30_000, 1) if area.kind == "screens" else (50_000, 2)
            source = discovery.source_context(root, area.files, scan.aliases, budget=size, depth=depth)
            try:
                answer = llm.generate_json(prompts.repair_prompt(path.read_text(encoding="utf-8"), _failures_text(record), source,
                                                                 wiring_code, allow_fix), prompts.REPAIR_SCHEMA, budget=context.budget)
            except llm.BudgetExceeded:
                return
            except llm.LLMError as exc:
                context.log(f"Could not double-check {record['title']}: {exc}")
                return
            label = {"test_problem": "the test was wrong", "app_problem": "the app is at fault"}
            for verdict in answer.get("verdicts", []):
                title = _match_title(verdict.get("title", ""), record)
                if title:
                    record["verdicts"][title] = {"verdict": verdict.get("verdict"), "explanation": verdict.get("explanation", "")}
                    # Audit trail: every judgement is kept and shown, so a perfect score can be checked by a person.
                    record["history"].setdefault(title, []).append(
                        f"Review {round_number + 1}: {label.get(verdict.get('verdict'), verdict.get('verdict'))}. {verdict.get('explanation', '')}".strip())
            if record["crash"]:
                record["area_history"].append(f"Review {round_number + 1}: the test file did not run and was repaired.")
            fixed = (answer.get("fixed_code") or "").strip()
            wants_fix = record["crash"] or any(v["verdict"] == "test_problem" for t, v in record["verdicts"].items()
                                               if record["tests"].get(t, {}).get("status") == "failed")
            if allow_fix and fixed and wants_fix:
                archive = root / ".autotest" / "history"
                archive.mkdir(exist_ok=True)
                (archive / f"{area.id}.before-review-{round_number + 1}.test.tsx").write_text(path.read_text(encoding="utf-8"), encoding="utf-8")
                path.write_text(_sanitize_code(fixed), encoding="utf-8")
                with context.lock:
                    rerun.append(index)

        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(review, pending))
        if context.runner.cancelled:
            raise toolchain.Cancelled()
        if not rerun:
            return
        context.log(f"Re-running {len(rerun)} repaired test file(s)…")
        # Verdicts for tests that get re-run are stale once the file changes.
        for index in rerun:
            run["areas"][index]["verdicts"] = {}
        _run_and_collect(context, sorted(rerun), f"run-{round_number + 2}")
        pending = [index for index in rerun if _needs_attention(run["areas"][index])]


def _match_title(title: str, record: dict) -> str | None:
    title = title.strip()
    if title in record["tests"]:
        return title
    normalized = TITLE_TAG.sub("", title).lower()
    for candidate in record["tests"]:
        if TITLE_TAG.sub("", candidate).lower() == normalized:
            return candidate
    return None


def _finalize(run: dict) -> None:
    totals = {"passed": 0, "failed": 0, "flagged": 0, "not_verified": 0}
    for record in run["areas"]:
        checks = []
        if not record.get("test_file"):
            record["status"] = "not_verified"
            record["checks"] = []
            continue
        if record["crash"]:
            record["note"] = record.get("note") or "The tests for this area could not be made to run, so nothing here was verified."
            record["error"] = record["crash"][:3000]
        for title in record["seen_titles"]:
            match = TITLE_TAG.match(title)
            kind = match.group(1).lower() if match else "must"
            plain = TITLE_TAG.sub("", title)
            test = record["tests"].get(title)
            verdict = record["verdicts"].get(title, {})
            if record["crash"] or test is None:
                status, explanation = "not_verified", "This check was dropped or could not run after repairs."
            elif test["status"] == "passed":
                status, explanation = "passed", ""
            elif test["status"] == "failed" and verdict.get("verdict") == "app_problem":
                status, explanation = ("flagged" if kind == "flag" else "failed"), verdict.get("explanation", "")
            else:
                status = "not_verified"
                explanation = verdict.get("explanation") or "AutoTest could not confirm whether this is an app problem."
            totals[status] += 1
            checks.append({"title": plain, "kind": kind, "status": status, "explanation": explanation,
                           "error": (test or {}).get("error", "")[:2000] if status != "passed" else "",
                           "reviews": record["history"].get(title, [])})
        record["checks"] = checks
        statuses = {check["status"] for check in checks}
        record["status"] = ("failed" if "failed" in statuses else "flagged" if "flagged" in statuses
                            else "passed" if statuses == {"passed"} else "not_verified")
        record["reviews"] = record.pop("area_history", [])
        for key in ("tests", "verdicts", "seen_titles", "crash", "history"):
            record.pop(key, None)
    verified = totals["passed"] + totals["failed"] + totals["flagged"]
    run["summary"] = {**totals, "total": sum(totals.values()), "verified": verified,
                      "score": round(100 * totals["passed"] / verified) if verified else None}
