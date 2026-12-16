# AutoTest AI

AutoTest AI is a Windows desktop app for analyzing local projects and managing unit, web E2E, Android UI, autonomous UI, and authorized security testing. The Electron app starts a local FastAPI service and stores test output and history in SQLite on this computer.

## Features

- Connect a local project folder or clone a public GitHub repository.
- Analyze project structure, test files, scripts, and source-file relationships.
- Run tests, install supported missing test dependencies, generate and review test scripts, and inspect failures.
- Record and run Playwright browser flows; run Android UI flows when Android tooling and a device are available.
- Run authorized Strix security scans when Docker Desktop and Strix are installed.
- Save history and AI summaries in local SQLite, and export selected runs as PDF.

AI features use keys configured in **App settings**. API keys, local databases, test projects, and generated build output are not part of the GitHub source checkout. Never commit a real `.env` file or API key.

## Run from source on Windows

Requirements: Windows 10 or later, Node.js 20+, Python 3.11–3.14, and Git.

From PowerShell at the repository root:

```powershell
npm ci
py -3.14 -m venv .venv314
.\.venv314\Scripts\Activate.ps1
python -m pip install -r backend\requirements.txt pyinstaller
npm run desktop:dev
```

To create the Windows installer:

```powershell
npm run desktop:package:win
```

The installer is created under `release/`. It bundles the desktop UI and local Python API. Project-specific tools such as Node.js, Android SDK, Docker Desktop, and Strix are installed separately when needed.

## Local data

The installed app keeps its settings, SQLite database, logs, and cached data under `%APPDATA%\autotest-ai`. Connected project source remains in its original folder; GitHub repositories are cloned into the AutoTest local workspace. Each teammate connects their own local project checkout.

The `.env.example` file contains blank AI-key placeholders for a fresh source environment. The desktop app creates a private per-user settings file on first launch. Do not commit it.

## Repository layout

- `src/` — React desktop interface.
- `electron/` — Windows desktop shell, local service startup, and packaging helpers.
- `backend/` — FastAPI API, SQLite storage, analysis, AI integrations, and local test runners.
- `build/installer.nsh` — Windows installer options.
- `examples/sample-project/` — small project for trying unit and E2E test runs.
- `docs/RUN_MODES.md` — source setup and local workflow details.
- `INSTALLATION_GUIDE.docx` — end-user installer instructions.
