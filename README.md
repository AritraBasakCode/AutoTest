# AutoTest AI

> **Start here: [Smart Check](docs/SMART_CHECK.md).** Choose a web app's code and run one check of its login, sign-up, forms, payments, notifications and screens, with a plain-English report. Runs in any browser (`npm run web:server`), hosted with Docker, or in the desktop app. The sections below describe the original desktop tools, now under **Advanced tools**.

AutoTest AI is a Windows desktop application for organizing and running tests against projects on your computer. It combines a React interface, an Electron desktop shell, a local FastAPI service, and a SQLite database. Project files and test execution stay on the connected computer; the app does not need a hosted AutoTest service to run.

## Contents

- [What it can do](#what-it-can-do)
- [Install the app](#install-the-app)
- [First-time setup](#first-time-setup)
- [Typical workflow](#typical-workflow)
- [Testing modes](#testing-modes)
- [AI providers and privacy](#ai-providers-and-privacy)
- [Local data and backups](#local-data-and-backups)
- [Run and package from source](#run-and-package-from-source)
- [Troubleshooting](#troubleshooting)
- [Repository layout](#repository-layout)

## What it can do

- Connect a project folder or clone a **public** GitHub repository to this computer.
- Analyze project structure, package scripts, test frameworks, test files, and likely source-file relationships.
- Run existing unit and E2E scripts; help set up supported JavaScript test dependencies when they are missing.
- Generate reviewable unit and Playwright test drafts with Gemini.
- Record browser flows with Playwright Codegen.
- Run Android UI flows with Appium or project instrumentation tests with Espresso when the Android environment is ready.
- Explore a website against a written goal, or check visible input handling, using Autonomous UI.
- Run authorized Strix security scans when Docker Desktop and Strix are installed.
- Keep run history and output in local SQLite, explain failures with AI, and export selected runs as PDF.

The app helps prepare and run tests; review generated scripts and findings before relying on them. A successful run only describes the tests that actually ran and does not prove that a project is defect-free or secure.

## Install the app

For normal use, download the latest **AutoTest AI Setup `.exe`** from the [GitHub Releases page](https://github.com/AritraBasakCode/AutoTest/releases/latest), run it, choose an install location, and launch AutoTest AI from the Start menu or desktop shortcut.

The installer contains the desktop interface and bundled local API. Teammates do not need this repository or a separate AutoTest server. They do need the tools required by the projects they intend to test (see [First-time setup](#first-time-setup)).

## First-time setup

### 1. Add your AI provider keys

Open **App settings** in AutoTest AI and add the provider keys you want to use:

- **Gemini** is used for unit-test generation, E2E-test generation, Autonomous UI, and security scan summaries/scanning configuration.
- **OpenRouter** is used for AI explanations of failed runs and related assistant features.

Each teammate supplies their own keys. AutoTest does not include the developer's personal API keys. Existing project tests can run without an AI key; AI-assisted generation, exploration, summaries, and explanations need the corresponding provider key. Provider usage may be subject to rate limits, pricing, and terms set by Google or OpenRouter.

Keys entered in the desktop app are stored in the current Windows user's AutoTest settings folder. Never add real keys to source control, issue reports, or screenshots. The committed `.env.example` contains blank placeholders for source development only.

### 2. Install tools for the projects you will test

| Test target | Needed on the Windows computer |
| --- | --- |
| JavaScript/TypeScript unit tests | Node.js and the package manager used by the project (`npm`, `pnpm`, `yarn`, or `bun`) |
| Web E2E tests | Node.js; AutoTest can prepare Playwright and Chromium on first use. The app under test must be running at the URL you provide, or its test script/config must start it. |
| Android UI tests | Android SDK Platform Tools (`adb`), a booted emulator or USB-debugging-enabled device, and a Java JDK. Appium recording also needs an APK; Espresso needs a Gradle project with instrumentation tests. |
| Security scans | Docker Desktop running, Strix CLI installed and available on `PATH`, and a configured Gemini key. |
| Swift/iOS projects | Windows can inspect project files, but Xcode-based XCTest execution requires macOS and Xcode. |
| GitHub import | Git installed; current import supports public HTTPS repositories. Private repositories must be cloned through an authenticated Git client first, then connected as a local folder. |

AutoTest may install missing supported test packages into the connected JavaScript project when needed. This can update that project's `package.json` and lockfile. Review and commit those changes through the project’s normal code review process.

## Typical workflow

1. **Connect a project.** Select **Connect project**, then browse to its top-level folder or enter a public GitHub repository URL. A repository is cloned to this computer. Existing local folders are used in place; AutoTest does not copy them.
2. **Review the analysis.** AutoTest looks for app/source folders, package managers, test frameworks, test files, scripts, and likely source-to-test relationships. Refresh analysis after changing files or installing project dependencies.
3. **Choose a test page.** Use Unit Tests, E2E Tests, Autonomous UI, or Security Tests in the side panel.
4. **Generate or select tests.** Review any AI-generated script before saving it. You can run detected existing scripts without generating new ones.
5. **Run and inspect.** Recent activity records the command, status, output, files involved, result details, and—where available—an AI summary. Select runs to export a PDF report.

AutoTest's local service starts automatically with the desktop app. You do not need to start a separate backend, database server, Docker container for AutoTest itself, or cloud service. Docker is only needed for Strix security scans.

## Testing modes

### Unit Tests

Open **Unit Tests** and review the detected test files. To run the whole suite, leave the individual file selection empty; to run a subset, select the desired files. If the project has no useful unit-test files, use **Analyze & generate default tests** or choose a template and source file. Review the generated draft, save it, then run it. The report shows test files run, related source files, test areas targeted, passed and failed cases, and captured process output when the runner provides that information.

Generated tests should match the project's own Jest/Vitest/test-runner setup. AutoTest may configure a supported runner and install dependencies when required, but project-specific build, database, environment, and native-module configuration may still need attention. Set a dedicated `TEST_DATABASE_URL` in App settings only when the project's tests need a database; its name must clearly identify a test database. AutoTest's own history database remains SQLite.

### E2E Tests — Web UI

1. Start the frontend/app you want to test and copy its running URL (for example, `http://localhost:3000`).
2. In **E2E Tests → Web UI**, enter the URL.
3. Either choose **Record browser flow** to open Playwright Codegen, or describe the user journey and generate an AI draft.
4. Review and save the resulting Playwright spec, then run it from the E2E page.

Recording does not require an AI key. AI draft generation does. Use test accounts and dummy data while recording; Codegen may write typed values into the saved spec. Review the script and remove credentials or personal data before sharing it.

### E2E Tests — Android UI

Choose **Android UI** in the E2E page and select a runner:

- **Appium flow recording:** Select an APK and start the recorder. AutoTest prepares its Appium tools on first use. Follow the displayed setup in Appium Inspector, record a flow using test data, save the generated script, then run it against a connected emulator/device.
- **Espresso suite:** Connect a Gradle Android project containing instrumentation tests, start an emulator or connect a device, and run the detected Android test suite.

Android testing requires the Android SDK, `adb`, a Java JDK, and an available device/emulator. Appium recording needs an APK; Espresso tests are supplied by the Android project.

### Autonomous UI

Open **Autonomous UI**, provide a website URL you own or are authorized to test, describe the journey or checks, and start the run. Gemini guides a live browser exploration; AutoTest records the observations and produces a report in Recent activity. Input-validation checks use harmless sample values and inspect visible browser behavior. They do not submit forms or establish that server-side validation is safe. Treat findings as review items and confirm them with appropriate tests.

### Security Tests

Security scans use Strix and Docker on this computer. Install and start Docker Desktop, install Strix so its command is available, configure Gemini in App settings, connect the local source project, then review and confirm the scan scope before starting. AutoTest saves the scan output and a readable overview locally and can include the summary and usage information in the PDF report.

Only scan systems you own or are explicitly authorized to test. A source scan does not necessarily exercise every running endpoint or deployed environment. Review Strix's target scope and the provider's terms and costs before each scan; do not target Render or another hosting provider's infrastructure itself.

## AI providers and privacy

Test execution and the AutoTest history database run locally. AI features send selected information to their configured provider:

- Unit-test generation sends the selected source file, relevant helper files, and compact project test settings to Gemini.
- E2E generation sends the written journey and selected page/route source context to Gemini.
- Autonomous UI sends the goal and visible browser context needed for exploration to Gemini.
- Security scanning sends scan context to Strix and uses the configured model provider. Security summaries may send saved scan output to Gemini for formatting.
- Failed-run explanations send relevant output to OpenRouter when requested.

Do not send secrets, production customer data, private source, or credentials unless your team has approved that provider and use. Check each provider's current privacy terms and usage limits. Keep API keys in App settings and use dedicated test accounts/data.

## Local data and backups

The installed app stores its settings, logs, database, and other app data under the Windows user's AutoTest data directory (normally `%APPDATA%\autotest-ai`). The SQLite history database is in its `data` subfolder as `autotest.sqlite3`; logs are under `logs`. Use the app's settings/data-folder control to open the actual location on your computer.

Project folders remain where they are. GitHub clones are stored in AutoTest's local workspace. Run history is local to that Windows user and is not automatically shared with teammates. Back up the AutoTest data folder to preserve history; back up project code through Git separately. Removing the app does not necessarily remove user data.

## Run and package from source

### Requirements for developers

- Windows 10 or later
- Node.js 20 or later and npm
- Python 3.11–3.14
- Git
- Internet access to install package dependencies

### Start the development app

Open PowerShell in the repository root:

```powershell
npm ci
py -3.14 -m venv .venv314
.\.venv314\Scripts\Activate.ps1
python -m pip install -r backend\requirements.txt pyinstaller
npm run desktop:dev
```

The desktop shell starts the local API and development UI. API keys can be entered in App settings. For local source development, `.env.example` is copied to a per-user settings file on first launch; do not commit that private file.

### Build the Windows installer

```powershell
npm run desktop:package:win
```

The installer appears in `release/`. Share that installer with teammates. They need Node.js and Git installed because AutoTest executes project package scripts and clones GitHub repositories; they do not need Python. Security assessments additionally require Docker Desktop, Strix, and the user Gemini API key.
For frontend-only iteration, `npm run dev` still serves the Vite page, but the supported user workflow is the Windows desktop app.

The NSIS setup executable is written to `release/`. The installer is unsigned unless a Windows code-signing certificate is configured, so Windows SmartScreen may display a reputation warning when installing an unpublished build.

## Troubleshooting


| Symptom | What to check |
| --- | --- |
| App stays loading or shows “could not start” | Restart the app. Check `%APPDATA%\autotest-ai\logs` for `backend.log` or `frontend.log`; confirm antivirus did not quarantine the app files. |
| “Local runner offline” or a 503 | Restart AutoTest AI so its bundled local API can start. This desktop build does not require a hosted backend. If it persists, inspect the startup logs and share the error text (remove keys and private paths first). |
| No tests detected | Run or refresh Codebase test analysis; check the project's scripts and test framework; confirm dependencies are installed and test files use names/locations the runner recognizes. |
| Playwright cannot open the app | Confirm the URL is reachable in a browser on this computer and that the app is running. Allow first-use Playwright/Chromium setup to complete. |
| Android device is missing | Start the emulator or enable USB debugging, accept the device prompt, and check `adb devices` in PowerShell. Confirm Android SDK Platform Tools and Java are installed. |
| Security scan is unavailable | Confirm Docker Desktop is running, `strix` is available in PowerShell, and Gemini is configured in App settings. |
| AI generation or explanation fails | Check the corresponding provider key, selected model, network access, provider quota/rate limits, and provider status. Existing local test scripts can still be run without AI. |

## Repository layout

| Path | Purpose |
| --- | --- |
| `src/` | React user interface and styles. |
| `electron/` | Windows desktop shell, local service startup, and packaging. |
| `backend/` | FastAPI API, SQLite persistence, codebase analysis, AI integrations, and local test execution. |
| `build/installer.nsh` | NSIS installer customization. |
| `examples/sample-project/` | Small sample project for trying test runs. |
| `docs/RUN_MODES.md` | Concise Windows source-development and workflow notes. |
| `INSTALLATION_GUIDE.docx` | Installer-focused end-user guide. |

## Contributing and credentials

Before committing, check `git status` and confirm `.env`, API keys, local SQLite files, `node_modules`, Python environments, and generated installers are not staged. Only the blank `.env.example` belongs in Git. Do not commit project/customer source code unless it is intended to be public.
