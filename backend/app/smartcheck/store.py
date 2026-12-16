"""Projects and run reports, stored as JSON files under the data directory."""
from __future__ import annotations

import json
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from . import config

_lock = threading.Lock()


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _projects_file() -> Path:
    return config.data_dir() / "projects.json"


def _runs_dir() -> Path:
    path = config.data_dir() / "runs"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _write_json(path: Path, value) -> None:
    """Atomic write. On Windows the final swap fails with 'Access denied' while another
    process (antivirus, indexer) briefly has the file open, so retry for a few seconds."""
    text = json.dumps(value, indent=1)
    temporary = path.with_name(f"{path.stem}.{uuid.uuid4().hex[:8]}.tmp")
    temporary.write_text(text, encoding="utf-8")
    try:
        for attempt in range(40):
            try:
                temporary.replace(path)
                return
            except PermissionError:
                time.sleep(0.1 + attempt * 0.02)
        # Last resort: write in place rather than lose the data.
        path.write_text(text, encoding="utf-8")
    finally:
        temporary.unlink(missing_ok=True)


def _read_json(path: Path):
    for attempt in range(20):
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except PermissionError:
            time.sleep(0.05 * (attempt + 1))
    return json.loads(path.read_text(encoding="utf-8"))


def list_projects() -> list[dict]:
    with _lock:
        if not _projects_file().is_file():
            return []
        try:
            return _read_json(_projects_file())
        except (json.JSONDecodeError, OSError):
            return []


def get_project(project_id: str) -> dict | None:
    return next((project for project in list_projects() if project["id"] == project_id), None)


def add_project(name: str, root: str, source: str) -> dict:
    projects = list_projects()
    existing = next((project for project in projects if project["root"] == root), None)
    if existing:
        return existing
    project = {"id": uuid.uuid4().hex[:12], "name": name, "root": root, "source": source, "added_at": now()}
    with _lock:
        _write_json(_projects_file(), [project, *projects])
    return project


def remove_project(project_id: str) -> None:
    projects = [project for project in list_projects() if project["id"] != project_id]
    with _lock:
        _write_json(_projects_file(), projects)


def save_run(run: dict) -> None:
    with _lock:
        _write_json(_runs_dir() / f"{run['id']}.json", run)


def get_run(run_id: str) -> dict | None:
    path = _runs_dir() / f"{run_id}.json"
    if not run_id.isalnum() or not path.is_file():
        return None
    with _lock:
        try:
            return _read_json(path)
        except (json.JSONDecodeError, OSError):
            return None


def list_runs(project_id: str | None = None, limit: int = 30) -> list[dict]:
    runs = []
    with _lock:
        paths = sorted(_runs_dir().glob("*.json"), key=lambda item: item.stat().st_mtime, reverse=True)
    for path in paths:
        try:
            with _lock:
                run = _read_json(path)
        except (json.JSONDecodeError, OSError):
            continue
        if project_id and run.get("project_id") != project_id:
            continue
        runs.append({key: run.get(key) for key in ("id", "project_id", "project_name", "status", "started_at", "finished_at", "summary", "error")})
        if len(runs) >= limit:
            break
    return runs
