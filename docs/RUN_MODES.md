# Windows desktop development

AutoTest AI currently runs as a Windows desktop application. Electron starts the local FastAPI service and the React interface, and the backend stores projects, run records, captured output, and AI summaries in SQLite under the app's user-data directory.

## Start from source

Open PowerShell in the repository root and run:

```powershell
npm ci
py -3.14 -m venv .venv314
.\.venv314\Scripts\Activate.ps1
python -m pip install -r backend\requirements.txt pyinstaller
npm run desktop:dev
```

Set API keys in **App settings**. In a source checkout, `.env.example` is copied to the per-user settings file on first launch; keep real keys out of Git. Restart AutoTest after changing values in the settings file.

## Build the Windows installer

```powershell
npm run desktop:package:win
```

The NSIS installer is written to `release/`. For a teammate, share the generated setup `.exe`; each teammate still needs the runtimes required by their target projects (for example Node.js, Android SDK, or Docker Desktop for security scans).

## Testing projects

1. Choose **Connect project** and select a local project folder or public GitHub repository.
2. Review **Codebase test analysis** to check detected source files, test scripts, and frameworks.
3. Use the Unit, E2E, Autonomous UI, or Security Tests page. Generated scripts are reviewable before saving.
4. Expand a run in recent activity for the test files, related source files, result summary, and captured output. Export selected runs as a PDF.

JavaScript and TypeScript runs need Node.js and the project's package manager. Web E2E uses Playwright and Chromium. Android UI testing requires Android SDK tools and a booted emulator or USB-debugging-enabled device. Security scans require Docker Desktop, Strix, an authorized target, and a configured Gemini key. Do not scan systems you do not own or have permission to test.

## Local storage

The installed app stores its settings, logs, and SQLite database under `%APPDATA%\autotest-ai`. The connected source folder is left in place; repositories cloned through AutoTest are stored in its local workspace. Back up the user-data folder if run history needs to be retained.
