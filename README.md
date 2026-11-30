# AutoTest AI for Windows

AutoTest AI is a Windows desktop app and hosted web workspace for organizing local projects, analyzing JavaScript/TypeScript, React Native, Swift Package, and Xcode source trees, drafting unit tests with Nemotron via OpenRouter, running project unit scripts and Playwright browser E2E suites, performing scoped Strix security assessments, and viewing run history. In desktop mode it uses a bundled local Python API. In hosted mode it uses the web backend and a connected local runner to access project folders and execute tests on the developer's device.

## What stays on each machine

- Project registration and run history: SQLite in `%APPDATA%\autotest-ai\data\autotest.sqlite3`.
- GitHub clones: `%APPDATA%\autotest-ai\data\repositories\`.
- AI provider keys: `%APPDATA%\autotest-ai\.env` (open this folder from **App settings**).
- Source code for local projects stays in its existing folder. Tests run on that machine as the signed-in Windows user.

Projects are not shared between teammates. Each person connects their own checkout; use Git to share test files with the team.

## Build the Windows installer

Build on a Windows machine. Install Node.js 20 or newer, Git, and Python 3.11–3.14. Then in PowerShell from the repository folder:

```powershell
npm install
py -3.14 -m venv .venv314
.\.venv314\Scripts\Activate.ps1
pip install -r backend/requirements.txt pyinstaller
npm run desktop:dev
```

This opens the desktop app for development and starts its local API automatically. To create the installer:

```powershell
npm run desktop:package
```

The installer appears in `release/`. Share that installer with teammates. They need Node.js and Git installed because AutoTest executes project package scripts and clones GitHub repositories; they do not need Python. Security assessments additionally require Docker Desktop, Strix, and the user Gemini API key.

For frontend-only iteration, `npm run dev` still serves the Vite page, but the supported user workflow is the Windows desktop app.

## Use the hosted web app and pair a local runner

Each teammate signs in to the hosted web app, then pairs a runner on the computer that contains the project folders. The browser manages projects and displays results; the runner reads local files and executes tests on that computer.

1. Open the web app URL. Sign in with the account invited by the workspace owner. On first use, open the invitation email, set a password, and then sign in.
2. In the web app, choose **Connect project**. Select **Create pairing code** and leave this window open. The code is single-use and expires after 10 minutes.
3. Download the runner for the computer's operating system from the [AutoTest AI GitHub Releases](https://github.com/AritraBasakCode/AutoTest/releases). If there is no suitable release yet, the workspace owner must publish one from the runner build workflow. On the computer that has the project checkout, install Node.js and Git for JavaScript projects; native Swift/Xcode tests require macOS with Xcode.
4. Open PowerShell (Windows) or Terminal (macOS/Linux) in the folder containing the downloaded runner. Use the backend API origin shown by the workspace owner for `--server`—not a separate static-site URL and not a URL ending in `/api`.

   **Windows PowerShell:**

   ```powershell
   .\autotest-runner-windows.exe connect --server "https://<your-render-backend-host>" --code "<pairing-code>"
   ```

   **macOS:**

   ```sh
   chmod +x ./autotest-runner-macos
   ./autotest-runner-macos connect --server "https://<your-backend-host>" --code "<pairing-code>"
   ```

   **Linux:**

   ```sh
   chmod +x ./autotest-runner-linux
   ./autotest-runner-linux connect --server "https://<your-backend-host>" --code "<pairing-code>"
   ```

5. Register the project folder. For one repository, run:

   ```powershell
   .\autotest-runner-windows.exe add "D:\path\to\project"
   ```

   For separate frontend/app and backend folders, run:

   ```powershell
   .\autotest-runner-windows.exe add --frontend "D:\path\to\frontend-or-app" --backend "D:\path\to\backend"
   ```

   Replace the Windows paths and executable with the actual paths and runner name for your OS. If tests require running services, add `--frontend-url "http://localhost:3000"` and/or `--backend-url "http://localhost:8000"` to the `add` command.
6. Start the runner and keep this terminal open while you use AutoTest:

   ```powershell
   .\autotest-runner-windows.exe run
   ```

   On macOS/Linux, use `./autotest-runner-macos run` or `./autotest-runner-linux run`. The web app should now show the runner as online and the registered project. The runner stores its pairing token in the user's app configuration folder, so you normally pair only once per device.
7. Select the project in the web app. For unit tests, open **Select specific unit test files** and check the files to run, or leave them unchecked to run the whole unit-test suite. Then choose **Run unit tests**. Expand the run in **Test runs** to see the output and failure details.

When updating an existing runner, stop its polling command, replace the executable with the newly published release for that OS, and start `run` again. A runner that prints `Unsupported runner task: analyze-project` needs an updated release before it can refresh the test-file list from the checkout.

## Connect and test projects

1. Choose **Connect project**. Add a single folder or use the native folder picker to select separate frontend and backend folders. Supported roots contain `package.json`, `Package.swift`, or an Xcode project/workspace.
2. AutoTest inspects scripts, dependencies, source files, test files, frameworks, native platform folders, and Playwright configuration for each codebase.
3. Choose **Analyze & generate scripts** to add missing runner commands where the project already has a supported test framework. It preserves existing scripts and checks/install missing declared npm dependencies on first run.
4. For unit tests, optionally open **Select specific unit test files** above the test cards, then check the files you want to run. Leave every file unchecked to run the full unit-test suite. AutoTest passes selected paths to the codebase's configured test command. E2E runs execute Playwright from the frontend folder; AutoTest sets up `@playwright/test` and Chromium when needed. Start the app under test yourself and enter its URL in the E2E test generator.
5. Expand a run to inspect command, output, status, and exit code. Results are stored in local SQLite.

Failed runs show detected TypeScript/Jest/Prisma failure categories and source locations alongside raw output. **Export PDF report** saves the selected project's run history, results, detected locations, and captured output as a printable PDF.

### Select unit-test files

The selector lists detected test files from the currently selected codebase, including files nested under `tests/`, `__tests__/`, and other project folders. Paths are shown relative to that codebase root. Choose one or more files to run only that subset; **Clear selection (run all)** restores the full-suite run. The selection resets when you change projects or switch between frontend and backend codebases.

AutoTest refreshes the list when a project is opened and after a generated test is saved. If you add, move, or delete test files manually while the project page is already open, reload the page or switch to another project and back to refresh analysis.

In hosted mode, the web backend asks the connected runner to scan the current checkout. If the runner reports `Unsupported runner task: analyze-project`, update it to a release that includes the project-analysis task and keep it running. Until then, AutoTest falls back to its last saved analysis so the test-generation and validation controls remain available; the displayed file list may be out of date. Before running, AutoTest checks selected paths against test files it detects in the connected codebase.

For GitHub, connect a public repository URL. AutoTest shallow-clones it into the local data folder. GitHub private repositories and selecting subfolders inside a monorepo are not supported yet.

React Native JavaScript/TypeScript unit tests run through the project's declared script (for example Jest). Swift Package projects can run `swift test` and receive Swift test drafts when the Swift toolchain is installed. Xcode XCTest execution requires macOS/Xcode; AutoTest's Windows build reports this limitation. Xcode projects need an actual XCTest target and shared scheme before they can run native tests. Browser E2E means Playwright browser testing; it does not drive iOS/Android simulators or devices. Nemotron drafts JavaScript/TypeScript and Swift Package unit tests for supported projects; AutoTest checks that a draft contains tests and assertions, then asks you to review and run it. A draft is not marked verified until the project test command passes. E2E app startup and required environment variables remain the project's responsibility.

## AI provider setup

Unit-test generation and failed-run explanations use the team OpenRouter key with the configured Nemotron model. E2E-test generation and security use the team Gemini key configured on the backend. The app shows whether each backend key is configured, but never reveals the key. For test generation, AutoTest sends only selected source context and compact test settings; failure explanations send a bounded excerpt of the run output. Review provider terms before sending private team code.

Security assessments use Strix in quick mode and require an explicit scope confirmation, Docker Desktop, Strix on PATH, and the user's Gemini API key. AutoTest passes Gemini credentials only to the Strix scan process. The default maximum model spend is $1.00 per scan; set AUTOTEST_STRIX_MAX_BUDGET_USD in the local settings .env file (allowed range: $0.25–$5.00; restart AutoTest for changes to take effect). Strix may stop early once the maximum is reached, so a capped scan can be incomplete. Scans are limited to connected source folders (plus the registered backend URL for React Native) and must only target systems the user owns or is authorized to test. Standard Gemini 3.8 Flash may refuse security-agent requests; Gemini Flash Cyber access is restricted to approved Fairwind partners.

For hosted Supabase deployments, also apply `supabase/migrations/202611300001_selected_unit_test_files.sql` after the existing migrations. It adds the per-run selection field used to preserve chosen unit-test files in run history. For a product split into separate Castrova-style repositories (backend, app, website), connect and scan each repository separately unless the app project is registered with multiple local roots. The security spend cap applies to the whole Strix scan, including all targets passed in that scan.

## Development notes

- React + TypeScript + Vite render the desktop window.
- Electron provides native Windows folder selection and starts/stops the local API process.
- FastAPI analyzes projects, generates scripts, runs suites, and stores history in SQLite.
- PyInstaller bundles the API into the Windows installer.
- The API binds to `127.0.0.1` only. There is no hosted frontend, public API, account system, or shared database in the desktop edition.
