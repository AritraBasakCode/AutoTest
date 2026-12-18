"""Bring a codebase in: local folder, Git URL, or zip upload."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import uuid
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

from . import config
from .toolchain import child_env

MAX_ZIP_BYTES = 300 * 1024 * 1024
MAX_UNPACKED_BYTES = 1500 * 1024 * 1024


class SourceError(ValueError):
    pass


def local_paths_allowed() -> bool:
    """Local paths are fine on your own machine; a hosted server must opt in."""
    setting = os.environ.get("SMARTCHECK_ALLOW_LOCAL_PATHS")
    if setting is not None:
        return setting.strip().lower() in {"1", "true", "yes"}
    return os.environ.get("AUTOTEST_HOST", "127.0.0.1") in {"127.0.0.1", "localhost", "::1"}


def workspaces_dir() -> Path:
    path = config.data_dir() / "workspaces"
    path.mkdir(parents=True, exist_ok=True)
    return path


def find_app_root(folder: Path) -> Path:
    """The folder with package.json: the given one, or a single nested one (zips often wrap a top folder)."""
    if (folder / "package.json").is_file():
        return folder
    candidates = [path.parent for path in folder.glob("*/package.json")] + [path.parent for path in folder.glob("*/*/package.json")]
    candidates = [path for path in candidates if "node_modules" not in path.parts]
    if len(candidates) == 1:
        return candidates[0]
    if not candidates:
        raise SourceError("No package.json found. Choose the top folder of a web app.")
    names = ", ".join(sorted(path.relative_to(folder).as_posix() for path in candidates)[:6])
    raise SourceError(f"This contains several apps ({names}). Choose one of them directly.")


def from_local_path(path_text: str) -> Path:
    if not local_paths_allowed():
        raise SourceError("This server does not accept local folder paths. Use a Git URL or upload a zip.")
    path = Path(path_text.strip().strip('"')).expanduser()
    if not path.is_absolute() or not path.is_dir():
        raise SourceError(f"Folder not found: {path_text}")
    return find_app_root(path.resolve())


def from_git(url: str, branch: str | None = None) -> Path:
    url = url.strip()
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise SourceError("Enter an https Git URL, such as https://github.com/team/app.git")
    if branch and not re.fullmatch(r"[A-Za-z0-9._/\-]{1,120}", branch):
        raise SourceError("That branch name is not valid.")
    git = shutil.which("git")
    if not git:
        raise SourceError("Git is not installed on the server.")
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", parsed.path.strip("/").removesuffix(".git"))[-60:] or "repo"
    target = workspaces_dir() / f"{slug}-{uuid.uuid4().hex[:8]}"
    command = [git, "clone", "--depth", "1", *(["--branch", branch] if branch else []), "--", url, str(target)]
    env = child_env() | {"GIT_TERMINAL_PROMPT": "0"}
    result = subprocess.run(command, capture_output=True, text=True, timeout=900, env=env)
    if result.returncode != 0:
        shutil.rmtree(target, ignore_errors=True)
        raise SourceError(f"Could not clone the repository. Is it public and the URL right?\n{result.stderr.strip()[-600:]}")
    return find_app_root(target)


def from_zip(filename: str, data_path: Path) -> Path:
    if data_path.stat().st_size > MAX_ZIP_BYTES:
        raise SourceError("The zip is larger than 300 MB. Leave out node_modules and build folders, then try again.")
    stem = re.sub(r"[^A-Za-z0-9_-]+", "-", Path(filename).stem)[:60] or "upload"
    target = workspaces_dir() / f"{stem}-{uuid.uuid4().hex[:8]}"
    target.mkdir()
    try:
        with zipfile.ZipFile(data_path) as archive:
            total = 0
            for member in archive.infolist():
                name = member.filename.replace("\\", "/")
                if "node_modules/" in name or name.startswith("__MACOSX/"):
                    continue
                destination = (target / name).resolve()
                if not destination.is_relative_to(target.resolve()):
                    raise SourceError("The zip contains unsafe paths.")
                total += member.file_size
                if total > MAX_UNPACKED_BYTES:
                    raise SourceError("The zip unpacks to more than 1.5 GB.")
                if member.is_dir():
                    destination.mkdir(parents=True, exist_ok=True)
                else:
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    with archive.open(member) as source, open(destination, "wb") as sink:
                        shutil.copyfileobj(source, sink)
    except zipfile.BadZipFile as exc:
        shutil.rmtree(target, ignore_errors=True)
        raise SourceError("That file is not a valid zip.") from exc
    except SourceError:
        shutil.rmtree(target, ignore_errors=True)
        raise
    return find_app_root(target)
