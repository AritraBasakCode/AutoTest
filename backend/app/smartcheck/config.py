"""Paths and settings for Smart Check, read from the environment at call time."""
from __future__ import annotations

import os
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = APP_DIR.parent.parent

DEFAULT_MODEL = "gemini-3.8-flash"

# Folder created inside the app under test. It holds the test toolchain and the
# generated tests, and contains a ``.gitignore`` of ``*`` so it never shows up
# in the app's git status.
WORKSPACE_DIRNAME = ".autotest"

# Environment variables that must never reach the app under test: its install
# scripts and tests run code we do not control.
SECRET_ENV_MARKERS = ("API_KEY", "SECRET", "TOKEN", "PASSWORD", "LLM_API")


def data_dir() -> Path:
    path = Path(os.environ.get("AUTOTEST_DATA_DIR", APP_DIR.parent / ".data")) / "smartcheck"
    path.mkdir(parents=True, exist_ok=True)
    return path


def env_file() -> Path:
    return Path(os.environ.get("AUTOTEST_ENV_FILE", PROJECT_DIR / ".env"))


def gemini_key() -> str:
    return os.environ.get("GEMINI_API_KEY", "").strip()


def gemini_model() -> str:
    return (os.environ.get("SMARTCHECK_AI_MODEL") or os.environ.get("UNIT_TEST_AI_MODEL")
            or os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL).strip()
