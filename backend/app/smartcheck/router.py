"""HTTP API for Smart Check, mounted at /api/smartcheck."""
from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path

from dotenv import set_key
from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel, Field

from . import config, discovery, pipeline, sources, store

router = APIRouter(prefix="/api/smartcheck", tags=["smartcheck"])


class LocalProject(BaseModel):
    path: str = Field(min_length=1, max_length=1000)


class GitProject(BaseModel):
    url: str = Field(min_length=8, max_length=500)
    branch: str | None = Field(default=None, max_length=120)


class GeminiSettings(BaseModel):
    api_key: str = Field(default="", max_length=300)
    model: str | None = Field(default=None, max_length=120)


@router.get("/health")
def health() -> dict:
    return {"status": "ok"}


@router.get("/status")
def status() -> dict:
    return {
        "gemini_configured": bool(config.gemini_key()),
        "model": config.gemini_model(),
        "local_paths_allowed": sources.local_paths_allowed(),
        "node_available": bool(shutil.which("node")),
        "git_available": bool(shutil.which("git")),
    }


@router.put("/settings/gemini")
def save_gemini(settings: GeminiSettings) -> dict:
    env_file = config.env_file()
    env_file.parent.mkdir(parents=True, exist_ok=True)
    env_file.touch(exist_ok=True)
    if settings.api_key.strip():
        set_key(str(env_file), "GEMINI_API_KEY", settings.api_key.strip(), quote_mode="never")
        os.environ["GEMINI_API_KEY"] = settings.api_key.strip()
    if settings.model and settings.model.strip():
        set_key(str(env_file), "SMARTCHECK_AI_MODEL", settings.model.strip(), quote_mode="never")
        os.environ["SMARTCHECK_AI_MODEL"] = settings.model.strip()
    return status()


# --- Projects ----------------------------------------------------------------------

def _register(root: Path, source: str) -> dict:
    try:
        name = discovery.load_json_lenient(root / "package.json").get("name") or root.name
    except OSError:
        name = root.name
    return store.add_project(str(name), str(root), source)


@router.get("/projects")
def list_projects() -> list[dict]:
    return [project | {"available": Path(project["root"]).is_dir()} for project in store.list_projects()]


@router.post("/projects/local")
def add_local(payload: LocalProject) -> dict:
    try:
        return _register(sources.from_local_path(payload.path), "local")
    except sources.SourceError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/projects/git")
def add_git(payload: GitProject) -> dict:
    try:
        return _register(sources.from_git(payload.url, payload.branch), "git")
    except sources.SourceError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/projects/upload")
def add_upload(file: UploadFile = File(...)) -> dict:
    if not (file.filename or "").lower().endswith(".zip"):
        raise HTTPException(422, "Upload a .zip of the app's code.")
    with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as temporary:
        shutil.copyfileobj(file.file, temporary)
        temporary_path = Path(temporary.name)
    try:
        return _register(sources.from_zip(file.filename or "upload.zip", temporary_path), "upload")
    except sources.SourceError as exc:
        raise HTTPException(422, str(exc)) from exc
    finally:
        temporary_path.unlink(missing_ok=True)


@router.delete("/projects/{project_id}")
def delete_project(project_id: str) -> dict:
    project = _project(project_id)
    store.remove_project(project_id)
    root = Path(project["root"]).resolve()
    workspaces = sources.workspaces_dir().resolve()
    # Only delete code AutoTest itself downloaded; never a user's own folder.
    if project["source"] in ("git", "upload") and root.is_relative_to(workspaces):
        top = workspaces / root.relative_to(workspaces).parts[0]
        shutil.rmtree(top, ignore_errors=True)
    return {"deleted": project_id}


def _project(project_id: str) -> dict:
    project = store.get_project(project_id)
    if not project:
        raise HTTPException(404, "App not found.")
    return project


@router.get("/projects/{project_id}/scan")
def scan_project(project_id: str) -> dict:
    project = _project(project_id)
    try:
        result = discovery.scan(project["root"])
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    data = result.to_dict()
    data["areas"] = [{key: area[key] for key in ("id", "kind", "title", "files", "reason")} for area in data["areas"]]
    data.pop("aliases", None)
    return data


# --- Runs --------------------------------------------------------------------------

@router.post("/projects/{project_id}/runs")
def start_run(project_id: str) -> dict:
    project = _project(project_id)
    if not config.gemini_key():
        raise HTTPException(422, "Add a Gemini API key in settings first.")
    if not Path(project["root"]).is_dir():
        raise HTTPException(422, "The app's folder no longer exists.")
    try:
        return pipeline.start(project)
    except RuntimeError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/runs")
def list_runs(project_id: str | None = None) -> list[dict]:
    return store.list_runs(project_id)


@router.get("/runs/{run_id}")
def get_run(run_id: str) -> dict:
    run = pipeline.current(run_id)
    if not run:
        raise HTTPException(404, "Run not found.")
    return run


@router.post("/runs/{run_id}/cancel")
def cancel_run(run_id: str) -> dict:
    if not pipeline.cancel(run_id):
        raise HTTPException(409, "This check is not running.")
    return {"cancelling": run_id}
