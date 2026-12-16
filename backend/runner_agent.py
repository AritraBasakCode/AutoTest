"""Cross-platform AutoTest local runner for hosted workspaces.

Run with: python -m backend.runner_agent connect --server URL --code CODE
         python -m backend.runner_agent add PATH
         python -m backend.runner_agent run
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import getpass
import os
import platform
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


def safe_print(message: Any = "", *, end: str = "\n", file: Any = None, flush: bool = False) -> None:
    """Write console messages without letting a Windows code page fail a run."""
    stream = file or sys.stdout
    rendered = f"{message}{end}"
    try:
        stream.write(rendered)
    except UnicodeEncodeError:
        encoding = getattr(stream, "encoding", None) or "utf-8"
        stream.write(rendered.encode(encoding, errors="replace").decode(encoding, errors="replace"))
    if flush:
        stream.flush()


def config_path() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    elif platform.system() == "Darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
    return base / "AutoTestAI" / "runner.json"


def load_config() -> dict[str, str]:
    path = config_path()
    if not path.is_file():
        raise SystemExit("This runner is not connected yet. Run the connect command first.")
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise SystemExit(f"Could not read runner settings: {exc}") from exc
    return value


def save_config(value: dict[str, str]) -> None:
    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2), encoding="utf-8")
    try:
        path.chmod(0o600)
    except OSError:
        pass


def gemini_keyring_account(config: dict[str, str]) -> str:
    return f"runner:{config.get('runner_id', 'unpaired')}"


def get_local_gemini_key(config: dict[str, str]) -> str:
    # Environment variables support managed runner hosts; interactive users
    # can store the key in their operating system's credential manager.
    value = os.environ.get("AUTOTEST_STRIX_GEMINI_API_KEY", "").strip()
    if value:
        return value
    try:
        import keyring
        return (keyring.get_password("AutoTest AI Strix", gemini_keyring_account(config)) or "").strip()
    except Exception:
        return ""


def store_local_gemini_key(config: dict[str, str], value: str | None) -> None:
    try:
        import keyring
    except ImportError as exc:
        raise SystemExit("Secure key storage is unavailable. Update/reinstall the AutoTest runner, or install the keyring package in its Python environment.") from exc
    try:
        account = gemini_keyring_account(config)
        if value:
            keyring.set_password("AutoTest AI Strix", account, value)
        else:
            try:
                keyring.delete_password("AutoTest AI Strix", account)
            except keyring.errors.PasswordDeleteError:
                pass
    except Exception as exc:
        raise SystemExit(f"Could not access this computer's secure credential store: {exc}") from exc


def api_request(server: str, path: str, token: str | None = None, payload: Any = None) -> Any:
    body = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    method = "GET" if body is None else "PUT" if path.endswith("/progress") else "POST"
    request = urllib.request.Request(server.rstrip("/") + "/api" + path, data=body, headers=headers, method=method)
    try:
        # Free hosted backends can take close to a minute to wake from idle.
        # Let the request survive that cold start rather than logging repeated
        # runner disconnects while the test job remains queued.
        with urllib.request.urlopen(request, timeout=90) as response:
            raw = response.read(2_000_000)
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        detail = exc.read(16_000).decode("utf-8", errors="replace")
        raise RuntimeError(f"Workspace API returned HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Could not reach the AutoTest workspace: {exc.reason}") from exc


def add_project(path: str | None, name: str | None = None, frontend: str | None = None, backend: str | None = None, frontend_url: str | None = None, backend_url: str | None = None, config_override: dict[str, str] | None = None) -> dict[str, Any]:
    from backend.app import main as core

    config = config_override or load_config()
    selected_root = Path(path).expanduser().resolve() if path else None
    project_name = name or (selected_root.name if selected_root else None)
    frontend_root = Path(frontend).expanduser().resolve() if frontend else None
    backend_root = Path(backend).expanduser().resolve() if backend else None
    if selected_root and not frontend_root and not backend_root:
        inferred = core.infer_project_codebase_roots(selected_root)
        frontend_root, backend_root = inferred.get("frontend"), inferred.get("backend")
        root = selected_root if frontend_root or backend_root else inferred.get("single", selected_root)
    else:
        root = selected_root or frontend_root or backend_root
    if root is None:
        raise SystemExit("Choose a project folder to connect.")
    for codebase_root in (root, frontend_root, backend_root):
        if codebase_root and not codebase_root.is_dir():
            raise SystemExit(f"Project folder does not exist: {codebase_root}")
    primary = frontend_root or backend_root or root
    manager, scripts = core.inspect_project(primary)
    analyses = {key: core.analyze_project(value) for key, value in (("frontend", frontend_root), ("backend", backend_root)) if value}
    analysis = core.analyze_project(root)
    if analyses:
        analysis["codebases"] = analyses
        for key in ("source_file_count", "unit_test_file_count", "e2e_test_file_count"):
            analysis[key] = sum(int(item.get(key, 0)) for item in analyses.values())
        analysis["unit_test_files"] = [f"{key}/{file}" for key, item in analyses.items() for file in item["unit_test_files"]]
        analysis["e2e_test_files"] = [f"{key}/{file}" for key, item in analyses.items() for file in item["e2e_test_files"]]
        analysis["missing_unit_script"] = any(bool(item.get("missing_unit_script")) for item in analyses.values())
        analysis["missing_e2e_script"] = bool(analyses.get("frontend", {}).get("missing_e2e_script", True))
    payload = {
        "name": project_name or root.name,
        "root": str(root),
        "manager": manager,
        "scripts": scripts,
        "analysis": analysis,
        "frontend_root": str(frontend_root) if frontend_root else None,
        "backend_root": str(backend_root) if backend_root else None,
        "frontend_url": frontend_url,
        "backend_url": backend_url,
    }
    result = api_request(config["server"], "/runner/projects", config["token"], payload)
    safe_print(f"Connected {result['name']} ({result['manager']}) to your workspace.")
    return result


def choose_project_folder(title: str) -> str | None:
    try:
        import tkinter as tk
        from tkinter import filedialog
    except ImportError as exc:
        raise RuntimeError("This runner does not include a native folder picker. Use the runner add command instead.") from exc
    try:
        window = tk.Tk()
        window.withdraw()
        try:
            window.attributes("-topmost", True)
        except tk.TclError:
            pass
        selected = filedialog.askdirectory(parent=window, title=title, mustexist=True)
        window.destroy()
        return str(selected) if selected else None
    except Exception as exc:
        raise RuntimeError(f"Could not open the system folder picker: {exc}") from exc


def execute_job(config: dict[str, str], job: dict[str, Any]) -> None:
    from backend.app import main as core

    root = Path(job.get("backend_root") if job.get("codebase") == "backend" and job.get("backend_root") else job.get("frontend_root") if job.get("codebase") == "frontend" and job.get("frontend_root") else job["root"])
    if not root.is_dir():
        raise RuntimeError(f"The project folder is no longer available on this computer: {root}")
    project = {
        "root": str(root),
        "frontend_root": job.get("frontend_root"),
        "backend_root": job.get("backend_root"),
        "frontend_url": job.get("frontend_url"),
        "backend_url": job.get("backend_url"),
        "source_type": job.get("source_type", "local"),
    }
    manager, scripts = core.inspect_project(root)
    project["manager"] = manager
    project["scripts_json"] = json.dumps(scripts)
    security_api_key = get_local_gemini_key(config) if job["kind"] == "security" else ""
    if job["kind"] == "security":
        if not security_api_key:
            raise RuntimeError("No Gemini key is configured on this computer. Run autotest-runner security-key set, then retry the scan.")
        core.AI_CONFIGS["security"]["api_key"] = security_api_key
        model = str(job.get("strix_model") or core.AI_CONFIGS["security"]["model"])
        core.AI_CONFIGS["security"]["model"] = model.removeprefix("gemini/")
    selected_test_files = json.loads(job.get("test_files_json") or "[]")
    appium_android = job["kind"] == "e2e" and "Appium Android UI" in str(job.get("command", ""))
    e2e_mode = "android" if job["kind"] == "e2e" and (appium_android or "Android UI" in str(job.get("command", ""))) else "web"
    android_runner = "appium" if appium_android else "espresso"
    command, label, run_root = core.run_command(project, job["kind"], job["kind"] == "security", job.get("codebase", "single"), update_project_record=False, test_files=selected_test_files, e2e_mode=e2e_mode, android_runner=android_runner)
    safe_print(f"Running {label}", flush=True)
    environment = {**os.environ}
    if e2e_mode == "android":
        sdk_root = core.android_sdk_root()
        if sdk_root:
            environment.update({"ANDROID_HOME": sdk_root, "ANDROID_SDK_ROOT": sdk_root})
    if appium_android:
        appium_status = core.ensure_appium_runtime(True)
        environment.update(core.appium_tools_environment())
        safe_print(appium_status, flush=True)
    if job.get("frontend_url"):
        environment.update({"FRONTEND_URL": job["frontend_url"], "BASE_URL": job["frontend_url"]})
    if job.get("backend_url"):
        environment.update({"BACKEND_URL": job["backend_url"], "API_URL": job["backend_url"]})
    if job["kind"] == "security":
        # Strix runs locally, and its model requests go directly to Google.
        # The per-runner key is read from this device's OS keychain and never
        # included in runner job requests to the hosted workspace.
        strix_model = str(job.get("strix_model") or f"gemini/{core.AI_CONFIGS['security']['model']}")
        environment.update({
            "STRIX_LLM": strix_model if "/" in strix_model else f"gemini/{strix_model}",
            "LLM_API_KEY": security_api_key,
            "GEMINI_API_KEY": security_api_key,
        })
        for variable in ("LLM_API_BASE", "OPENAI_API_BASE", "OPENAI_BASE_URL", "LITELLM_BASE_URL", "OLLAMA_API_BASE"):
            environment.pop(variable, None)
        safe_print("Strix model requests are configured to go directly to Google Gemini; the key remains on this computer.", flush=True)
    package_file = run_root / "package.json"
    if package_file.is_file():
        package = json.loads(package_file.read_text(encoding="utf-8"))
        missing = core.missing_project_dependencies(run_root, package)
        if missing:
            setup = subprocess.run(core.package_install_command(core.detect_manager(run_root), run_root), cwd=str(run_root), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600, env=environment)
            safe_print(setup.stdout or "", end="", flush=True)
            safe_print(setup.stderr or "", end="", flush=True)
            if setup.returncode:
                raise RuntimeError(f"Dependency installation failed with exit code {setup.returncode}.")
    if job["kind"] == "e2e" and package_file.is_file():
        package = json.loads(package_file.read_text(encoding="utf-8"))
        dependencies = {**(package.get("dependencies") or {}), **(package.get("devDependencies") or {})}
        if "@playwright/test" not in dependencies and "playwright" not in dependencies:
            setup = subprocess.run(core.playwright_add_command(core.detect_manager(run_root)), cwd=str(run_root), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600, env=environment)
            safe_print(setup.stdout or "", end="", flush=True)
            safe_print(setup.stderr or "", end="", flush=True)
            if setup.returncode:
                raise RuntimeError(f"Playwright setup failed with exit code {setup.returncode}.")
        browser = subprocess.run(core.playwright_browser_command(core.detect_manager(run_root)), cwd=str(run_root), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600, env=environment)
        safe_print(browser.stdout or "", end="", flush=True)
        safe_print(browser.stderr or "", end="", flush=True)
        if browser.returncode:
            raise RuntimeError(f"Playwright browser setup failed with exit code {browser.returncode}.")
    strix_started_at = time.time() if job["kind"] == "security" else 0.0
    process = subprocess.Popen(command, cwd=str(run_root), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=environment, text=True, encoding="utf-8", errors="replace", bufsize=1)
    output_parts: list[str] = []
    last_push = time.monotonic()
    assert process.stdout is not None
    for line in process.stdout:
        output_parts.append(line)
        safe_print(line, end="", flush=True)
        output = "".join(output_parts)[-1_500_000:]
        if time.monotonic() - last_push >= 0.75:
            api_request(config["server"], f"/runner/runs/{job['id']}/progress", config["token"], {"output": output})
            last_push = time.monotonic()
    exit_code = process.wait()
    output = "".join(output_parts)[-1_500_000:]
    if job["kind"] == "security":
        details = core.strix_report_details(run_root, strix_started_at, output)
        if details:
            output = (output + details)[-1_500_000:]
            safe_print(details, end="", flush=True)
    api_request(config["server"], f"/runner/runs/{job['id']}/complete", config["token"], {
        "status": "passed" if exit_code == 0 else "failed",
        "exit_code": exit_code,
        "output": output,
        "error": None if exit_code == 0 else f"Test command exited with code {exit_code}.",
    })


def execute_task(config: dict[str, str], task: dict[str, Any]) -> None:
    from backend.app import main as core

    project = {key: task.get(key) for key in ("root", "frontend_root", "backend_root", "frontend_url", "backend_url")}
    task_type = task["task_type"]
    payload = task.get("payload") or {}
    result: dict[str, Any]
    try:
        if task_type == "select-project":
            root = choose_project_folder("Choose the project’s top-level folder")
            if not root:
                result = {"cancelled": True}
            else:
                project_result = add_project(root, config_override=config)
                result = {"cancelled": False, "project": project_result}
        elif task_type == "analyze-project":
            roots = core.project_codebase_roots(project)
            analyses = {name: core.analyze_project(root) for name, root in roots.items()}
            primary = core.analyze_project(Path(project["root"]))
            if len(analyses) > 1:
                primary["codebases"] = analyses
                for key in ("source_file_count", "unit_test_file_count", "e2e_test_file_count"):
                    primary[key] = sum(int(item.get(key, 0)) for item in analyses.values())
                primary["unit_test_files"] = [f"{name}/{path}" for name, item in analyses.items() for path in item["unit_test_files"]]
                primary["e2e_test_files"] = [f"{name}/{path}" for name, item in analyses.items() for path in item["e2e_test_files"]]
                primary["missing_unit_script"] = any(bool(item["missing_unit_script"]) for item in analyses.values())
                primary["missing_e2e_script"] = bool(analyses.get("frontend", {}).get("missing_e2e_script", True))
            result = {"analysis": primary}
        elif task_type == "setup-tests":
            roots = core.project_codebase_roots(project)
            results = {name: core.setup_codebase_test_scripts(root, allow_e2e=name in {"frontend", "single"}) for name, root in roots.items()}
            primary = Path(project["root"])
            manager, scripts = core.inspect_project(primary)
            analysis = core.analyze_project(primary)
            if len(results) > 1:
                analyses = {name: item["analysis"] for name, item in results.items()}
                analysis["codebases"] = analyses
                for key in ("source_file_count", "unit_test_file_count", "e2e_test_file_count"):
                    analysis[key] = sum(int(item.get(key, 0)) for item in analyses.values())
                analysis["unit_test_files"] = [f"{name}/{path}" for name, item in analyses.items() for path in item["unit_test_files"]]
                analysis["e2e_test_files"] = [f"{name}/{path}" for name, item in analyses.items() for path in item["e2e_test_files"]]
                analysis["missing_unit_script"] = any(bool(item["missing_unit_script"]) for item in analyses.values())
                analysis["missing_e2e_script"] = bool(analyses.get("frontend", {}).get("missing_e2e_script", True))
            result = {
                "analysis": analysis,
                "codebases": {name: item["analysis"] for name, item in results.items()},
                "added_scripts": {name: item["added_scripts"] for name, item in results.items()},
                "helper_created": any(bool(item["helper_created"]) for item in results.values()),
                "unit_tests_found": sum(int(item["unit_tests_found"]) for item in results.values()),
                "e2e_tests_found": sum(int(item["e2e_tests_found"]) for item in results.values()),
                "e2e_setup_required": any(bool(item["e2e_setup_required"]) for item in results.values()),
                "manager": manager,
                "scripts": scripts,
            }
        elif task_type == "read-unit-context":
            codebase = str(payload.get("codebase", "single"))
            codebase_root = core.selected_codebase_root(project, codebase)
            root = codebase_root
            relative = str(payload.get("source_file", ""))
            source = core.project_file(root, relative)
            if source.suffix.lower() not in core.SOURCE_EXTENSIONS or core.TEST_FILE_PATTERN.search(source.name) or core.is_unit_test_config_file(source):
                raise ValueError("Choose an application source file to test. Jest, Babel, Metro, and similar config files are helpers, not unit-test targets.")
            template_id = str(payload.get("template_id", "")) or None
            codebase_prefix = ""
            if source.suffix.lower() != ".swift":
                root = core.package_root_for_unit_source(codebase_root, source)
                codebase_prefix = root.relative_to(codebase_root).as_posix()
                codebase_prefix = "" if codebase_prefix == "." else codebase_prefix
                relative = source.relative_to(root).as_posix()
                source = core.project_file(root, relative)
                framework, _ = core.ensure_unit_test_setup(root, source.suffix.lower())
            else:
                framework = None
            source_context = core.build_unit_source_context(root, source, template_id)
            source_text = str(source_context["source_text"])
            swift = source.suffix.lower() == ".swift"
            package_file = root / "package.json"
            package = json.loads(package_file.read_text(encoding="utf-8")) if package_file.is_file() else {}
            analysis = core.analyze_project(root)
            tests_dir = root / "Tests" if swift else root / "src" / "tests"
            examples = []
            for test_relative in analysis["unit_test_files"][:2]:
                test_path = core.project_file(root, str(test_relative))
                if test_path.is_file() and test_path.suffix.lower() in {".js", ".jsx", ".ts", ".tsx", ".swift"}:
                    examples.append({"path": str(test_relative), "content": test_path.read_text(encoding="utf-8", errors="ignore")[:1200]})
            configs = []
            if not swift:
                for pattern in ("jest.config.*", "vitest.config.*"):
                    files = list(root.glob(pattern))
                    if files:
                        configs.append({"path": files[0].name, "content": files[0].read_text(encoding="utf-8", errors="ignore")[:1000]})
                        break
            manifest = (root / "Package.swift").read_text(encoding="utf-8", errors="ignore")[:5000] if swift else ""
            occupied = list(analysis["unit_test_files"]) + [item.relative_to(root).as_posix() for item in (tests_dir.rglob("*") if tests_dir.is_dir() else []) if item.is_file()]
            result = {"codebase": codebase, "codebase_prefix": codebase_prefix, "source_file": relative, "source_text": source_text, "source_excerpted": source_context["source_excerpted"], "helper_context": source_context["helper_context"], "swift": swift, "package": package, "framework": framework or core.detected_unit_test_framework(root), "analysis": analysis, "examples": examples, "configs": configs, "manifest": manifest, "occupied_test_files": occupied}
        elif task_type == "read-e2e-context":
            root = core.selected_codebase_root(project, "frontend") if project.get("frontend_root") else Path(project["root"]).resolve()
            package_file = root / "package.json"
            if not package_file.is_file():
                raise ValueError("The connected frontend folder needs a package.json before AutoTest can generate Playwright tests.")
            package_text = package_file.read_text(encoding="utf-8")[:12000]
            contexts = []
            preferred = {"app", "page", "router", "routes", "navigation", "index"}
            for current, directories, filenames in os.walk(root, followlinks=False):
                directories[:] = [name for name in directories if name not in core.IGNORED_DIRECTORIES and not name.startswith(".")]
                for filename in filenames:
                    path = Path(current) / filename
                    if path.suffix.lower() not in core.SOURCE_EXTENSIONS or core.TEST_FILE_PATTERN.search(filename):
                        continue
                    rel = path.relative_to(root)
                    if not ({part.lower() for part in rel.parts[:-1]} & {"pages", "app", "routes", "views", "screens"} or path.stem.lower() in preferred):
                        continue
                    contexts.append(f"\n--- {rel.as_posix()} ---\n" + path.read_text(encoding="utf-8", errors="ignore")[:3500])
                    if len(contexts) >= 6 or sum(map(len, contexts)) >= 18000:
                        break
                if len(contexts) >= 6 or sum(map(len, contexts)) >= 18000:
                    break
            output_dir = core.playwright_test_directory(root)
            result = {"package_text": package_text, "context": "".join(contexts), "output_dir": output_dir, "occupied": [p.name for p in (root / output_dir).glob("*.spec.ts")] if (root / output_dir).is_dir() else []}
        elif task_type == "playwright-codegen":
            root = core.selected_codebase_root(project, "frontend") if project.get("frontend_root") else Path(project["root"]).resolve()
            result = core.start_playwright_codegen(root, str(payload.get("base_url", "")))
        elif task_type == "read-unit-test-file":
            codebase = str(payload.get("codebase", "single"))
            relative = str(payload.get("file_path", ""))
            root = core.selected_codebase_root(project, codebase)
            analysis = core.analyze_project(root)
            detected = {str(path).replace("\\", "/") for path in analysis.get("unit_test_files", [])}
            target = core.project_file(root, relative)
            if relative.replace("\\", "/") not in detected or target.suffix.lower() not in {".js", ".jsx", ".ts", ".tsx"} or not target.is_file():
                raise ValueError("Choose an existing JavaScript or TypeScript unit-test file detected in this codebase.")
            if target.stat().st_size > 60000:
                raise ValueError("The selected test file is too large for an AI repair.")
            framework = core.detected_unit_test_framework(root) or "Jest"
            result = {"file_path": relative, "content": target.read_text(encoding="utf-8", errors="replace"), "framework": framework}
        elif task_type == "validate-generated-test":
            codebase = str(payload.get("codebase", "single"))
            root = core.selected_codebase_root(project, codebase)
            framework = str(payload.get("framework", ""))
            if framework not in {"Jest", "Vitest", "Swift Package Testing"}:
                framework = core.detected_unit_test_framework(root) or ""
            validation = core.validate_generated_test_source(
                root,
                str(payload.get("file_path", "")),
                str(payload.get("content", "")),
                framework,
            )
            result = {"validation": validation}
        elif task_type == "write-generated-test":
            generated_path = str(payload.get("file_path", ""))
            codebase = "frontend" if generated_path.endswith(".spec.ts") else str(payload.get("codebase", "single"))
            root = core.selected_codebase_root(project, codebase)
            target = core.project_file(root, str(payload.get("file_path", "")))
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                raise FileExistsError("That test file already exists. Generate again to choose another name.")
            target.write_text(str(payload.get("content", "")), encoding="utf-8")
            result = {"file_path": str(payload["file_path"]), "status": "saved"}
        elif task_type == "write-repaired-unit-test":
            codebase = str(payload.get("codebase", "single"))
            relative = str(payload.get("file_path", ""))
            root = core.selected_codebase_root(project, codebase)
            analysis = core.analyze_project(root)
            detected = {str(path).replace("\\", "/") for path in analysis.get("unit_test_files", [])}
            target = core.project_file(root, relative)
            if relative.replace("\\", "/") not in detected or target.suffix.lower() not in {".js", ".jsx", ".ts", ".tsx"} or not target.is_file():
                raise ValueError("The repair can only replace an existing detected unit-test file.")
            current = target.read_text(encoding="utf-8", errors="replace")
            expected = str(payload.get("original_sha256", ""))
            actual = hashlib.sha256(current.encode("utf-8")).hexdigest()
            if not expected or not hmac.compare_digest(expected, actual):
                raise ValueError("This test file changed after the repair was prepared. Generate a fresh repair.")
            content = str(payload.get("content", ""))
            if not content or len(content) > 60000:
                raise ValueError("The repaired test file is empty or too large.")
            target.write_text(content, encoding="utf-8")
            result = {"file_path": relative, "status": "updated"}
        else:
            raise ValueError(f"Unsupported runner task: {task_type}")
        api_request(config["server"], f"/runner/tasks/{task['id']}/complete", config["token"], {"result": result})
    except Exception as exc:
        api_request(config["server"], f"/runner/tasks/{task['id']}/fail", config["token"], {"error": str(exc)[:3000]})
        raise


def main() -> None:
    parser = argparse.ArgumentParser(prog="autotest-runner", description="Connect this computer to an AutoTest AI workspace.")
    commands = parser.add_subparsers(dest="action", required=True)
    connect = commands.add_parser("connect", help="Connect this runner using a short-lived pairing code")
    connect.add_argument("--server", required=True, help="Workspace API base URL, for example https://api.example.com")
    connect.add_argument("--code", required=True, help="Pairing code shown in the workspace web app")
    connect.add_argument("--name", default=platform.node() or "Local runner")
    add = commands.add_parser("add", help="Register a local project folder with the workspace")
    add.add_argument("path", nargs="?")
    add.add_argument("--name")
    add.add_argument("--frontend", help="Frontend/app repository folder")
    add.add_argument("--backend", help="Backend repository folder")
    add.add_argument("--frontend-url", help="Running frontend URL, for E2E tests and authorized security scans")
    add.add_argument("--backend-url", help="Running backend URL, for tests that need a service endpoint")
    clone = commands.add_parser("clone", help="Clone a public repository and register it")
    clone.add_argument("url")
    clone.add_argument("--name")
    clone.add_argument("--frontend-url")
    clone.add_argument("--backend-url")
    run = commands.add_parser("run", help="Wait for and execute workspace test jobs")
    run.add_argument("--once", action="store_true", help="Check for one queued job and exit")
    security_key = commands.add_parser("security-key", help="Manage this runner's local Gemini key for Strix")
    security_key.add_argument("operation", choices=("set", "clear", "status"))
    security_key.add_argument("--stdin", action="store_true", help="Read the key from stdin instead of an interactive prompt")
    args = parser.parse_args()

    if args.action == "connect":
        server = args.server.rstrip("/")
        result = api_request(server, "/runner/connect", payload={"pairing_code": args.code, "name": args.name})
        save_config({"server": server, "runner_id": result["runner_id"], "token": result["runner_token"]})
        safe_print(f"Connected runner '{result['name']}'. Settings are stored at {config_path()}")
    elif args.action == "add":
        if args.path and (args.frontend or args.backend):
            raise SystemExit("Use positional PATH or --frontend/--backend, not both.")
        add_project(args.path, args.name, args.frontend, args.backend, args.frontend_url, args.backend_url)
    elif args.action == "clone":
        from urllib.parse import urlparse

        parsed = urlparse(args.url)
        if parsed.scheme != "https" or parsed.netloc.lower() not in {"github.com", "www.github.com"}:
            raise SystemExit("Only public GitHub HTTPS repository URLs are supported by this command.")
        repo = parsed.path.strip("/").removesuffix(".git")
        if len(repo.split("/")) != 2 or any(part in {".", ".."} for part in repo.split("/")):
            raise SystemExit("Use a GitHub URL in the form https://github.com/owner/repository.")
        destination = config_path().parent / "projects" / repo.replace("/", "__")
        destination.parent.mkdir(parents=True, exist_ok=True)
        if not destination.exists():
            subprocess.run(["git", "clone", "--", args.url, str(destination)], check=True)
        add_project(str(destination), args.name, frontend_url=args.frontend_url, backend_url=args.backend_url)
    elif args.action == "run":
        from backend.app import main as core

        config = load_config()
        safe_print(f"AutoTest runner connected to {config['server']}", flush=True)
        while True:
            try:
                api_request(config["server"], "/runner/heartbeat", config["token"], {
                    "os_name": platform.system(),
                    "architecture": platform.machine(),
                    "strix_available": bool(__import__("shutil").which("strix")),
                    "docker_available": core.docker_ready(),
                    "gemini_configured": bool(get_local_gemini_key(config)),
                })
                job = api_request(config["server"], "/runner/jobs/next", config["token"])
                if job:
                    try:
                        if job.get("job_type") == "task":
                            execute_task(config, job)
                        else:
                            execute_job(config, job)
                    except Exception as exc:
                        message = str(exc)
                        if job.get("job_type") != "task":
                            api_request(config["server"], f"/runner/runs/{job['id']}/complete", config["token"], {"status": "failed", "output": message, "error": message})
                        safe_print(f"{'Task' if job.get('job_type') == 'task' else 'Job'} failed: {message}", file=sys.stderr, flush=True)
                elif args.once:
                    return
                else:
                    time.sleep(3)
            except Exception as exc:
                if args.once:
                    raise SystemExit(str(exc)) from exc
                safe_print(f"Runner connection issue: {exc}", file=sys.stderr, flush=True)
                time.sleep(8)
    elif args.action == "security-key":
        config = load_config()
        if args.operation == "set":
            value = (sys.stdin.readline().rstrip("\r\n") if args.stdin else getpass.getpass("Gemini API key (input hidden): ")).strip()
            if not value:
                raise SystemExit("No key entered; the existing setting was left unchanged.")
            if not args.stdin:
                confirmation = getpass.getpass("Confirm Gemini API key: ").strip()
                if not hmac.compare_digest(value, confirmation):
                    raise SystemExit("The keys did not match; the existing setting was left unchanged.")
            if len(value) > 512:
                raise SystemExit("The Gemini API key is longer than expected.")
            store_local_gemini_key(config, value)
            safe_print("Gemini key saved in this computer's secure credential store. It is not sent to the AutoTest server.")
        elif args.operation == "clear":
            store_local_gemini_key(config, None)
            safe_print("Gemini key removed from this computer's secure credential store.")
        else:
            safe_print("Gemini key is configured on this computer." if get_local_gemini_key(config) else "No Gemini key is configured. Run autotest-runner security-key set.")


if __name__ == "__main__":
    main()
