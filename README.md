# AutoTest AI

AutoTest AI is a cross-platform desktop companion and hosted web workspace for organizing local projects, analyzing JavaScript/TypeScript, React Native, Swift Package, and Xcode source trees, drafting unit tests with Gemini, running project unit scripts and Playwright browser E2E suites, performing scoped Strix security assessments, and viewing run history. In desktop mode it uses a bundled local Python API. In hosted mode it uses the web backend and a connected local runner to access project folders and execute tests on the developer's device.

## What stays on each machine

- In desktop mode, project registration and history use SQLite in the operating system's AutoTest AI app-data folder. Provider keys are stored in that folder's `.env` file (open it from **App settings**).
- In hosted mode, source code stays on the teammate's computer. Tests run locally as that signed-in operating-system user.

Projects are not shared between teammates. Each person connects their own checkout; use Git to share test files with the team.

## Build desktop installers

Build each installer on its native OS. Install Node.js 20 or newer, Git, and Python 3.11–3.14. Create and activate a Python environment, then install backend dependencies and PyInstaller. From the repository folder, run the matching command. On Windows PowerShell:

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

On macOS or Linux, install Python dependencies with `python3 -m pip install -r backend/requirements.txt pyinstaller`, then use:

```sh
npm run desktop:package:mac    # .dmg and .zip
npm run desktop:package:linux  # .AppImage
```

Installers appear in `release/`. Teammates do not need Python. JavaScript projects need Node.js and Git because AutoTest runs package scripts; security assessments additionally need Docker, Strix, and the configured security provider. The macOS app is not notarized by default; set up Apple signing/notarization credentials for a smoother managed distribution.

For frontend-only iteration, `npm run dev` serves the Vite page.

## Use the hosted web app and pair a local runner

Each teammate signs in to the hosted web app, then pairs a runner on the computer that contains the project folders. The browser manages projects and displays results; the runner reads local files and executes tests on that computer.

1. Open the web app URL. Sign in with the account invited by the workspace owner. On first use, open the invitation email, set a password, and sign in.
2. On the computer that contains the project folders, install the AutoTest AI companion app from the workspace owner's release link. The installer registers the `autotest-ai://` pairing link.
3. In the web app, choose **Connect project** on the computer that contains the project folders. AutoTest prepares a one-time connection automatically; click **Open AutoTest AI and connect**, then approve the connection in the desktop app. The request expires after five minutes.
4. AutoTest pairs the device, downloads and starts its background runner, and the web page shows it when it comes online. No terminal commands or code copying are needed. The runner starts when you sign in to that computer in the future.
5. In the website, choose **Choose one project folder** or **Choose frontend + backend**. The project computer opens its normal folder picker; no paths need to be typed. The runner analyzes and registers the selected folder(s).
6. Select the project in the web app. For unit tests, open **Select specific unit test files** and check files to run, or leave them unchecked to run the whole unit-test suite. Choose **Run unit tests**. Expand the run in **Test runs** to see output and failure details.

JavaScript projects need Node.js and a package manager on the project computer. Native Swift/Xcode tests need macOS with Xcode. Security scans additionally need Strix and Docker on that computer. If the desktop app is not installed, use **Download AutoTest AI for your computer**, install it, return to the web app, and click **Open AutoTest AI and connect**. The release workflow publishes Windows, macOS, and Linux companion installers and runners.

## Connect and test projects

1. Choose **Connect project**. Add a single folder or use the native folder picker to select separate frontend and backend folders. Supported roots contain `package.json`, `Package.swift`, or an Xcode project/workspace.
2. AutoTest inspects scripts, dependencies, source files, test files, frameworks, native platform folders, and Playwright configuration for each codebase.
3. Choose **Analyze & generate scripts** to add missing runner commands where the project already has a supported test framework. It preserves existing scripts and checks/install missing declared npm dependencies on first run.
4. For unit tests, optionally open **Select specific unit test files** above the test cards, then check the files you want to run. Leave every file unchecked to run the full unit-test suite. AutoTest passes selected paths to the codebase's configured test command.
5. For browser E2E tests, start the app under test on the project computer and enter its URL in the E2E section. If no E2E spec exists, choose **Record browser flow**. AutoTest installs `@playwright/test` and Chromium if needed, then opens Playwright Codegen on the connected computer. Perform the flow, close the browser and Inspector, and choose **Check recording**. AutoTest detects the saved `.spec.ts` file and enables **Run**. Review the spec before sharing it; values typed during recording are written into the file, so use test credentials. You can also generate a draft from a written journey with your configured E2E AI provider.
6. Expand a run to inspect command, output, status, and exit code. Results are stored in local SQLite.

Failed runs show detected TypeScript/Jest/Prisma failure categories and source locations alongside raw output. **Export PDF report** saves the selected project's run history, results, detected locations, and captured output as a printable PDF.

### Select unit-test files

The selector lists detected test files from the currently selected codebase, including files nested under `tests/`, `__tests__/`, and other project folders. Paths are shown relative to that codebase root. Choose one or more files to run only that subset; **Clear selection (run all)** restores the full-suite run. The selection resets when you change projects or switch between frontend and backend codebases.

AutoTest refreshes the list when a project is opened and after a generated test is saved. If you add, move, or delete test files manually while the project page is already open, reload the page or switch to another project and back to refresh analysis.

In hosted mode, the web backend asks the connected runner to scan the current checkout. If the runner reports `Unsupported runner task: analyze-project`, update it to a release that includes the project-analysis task and keep it running. Until then, AutoTest falls back to its last saved analysis so the test-generation and validation controls remain available; the displayed file list may be out of date. Before running, AutoTest checks selected paths against test files it detects in the connected codebase.

For GitHub, connect a public repository URL. AutoTest shallow-clones it into the local data folder. GitHub private repositories and selecting subfolders inside a monorepo are not supported yet.

React Native JavaScript/TypeScript unit tests run through the project's declared script (for example Jest). Swift Package projects can run `swift test` and receive Swift test drafts when the Swift toolchain is installed. Xcode XCTest execution requires macOS/Xcode; AutoTest's Windows build reports this limitation. Xcode projects need an actual XCTest target and shared scheme before they can run native tests. Browser E2E means Playwright browser testing; it does not drive iOS/Android simulators or devices. Gemini drafts JavaScript/TypeScript and Swift Package unit tests for supported projects; AutoTest checks that a draft contains tests and assertions, then asks you to review and run it. A draft is not marked verified until the project test command passes. E2E app startup and required environment variables remain the project's responsibility.

## AI provider setup

Gemini analyzes a compact index of detected source-file paths when selecting applicable reusable templates, then generates and validates the selected unit-test drafts using relevant source context. E2E generation uses the workspace Gemini key. Hosted Strix scans run on the local runner and send model requests directly to Google Gemini using a key stored in that computer's operating-system credential store; Render handles job scheduling and results, not model traffic. Nemotron via OpenRouter is reserved for failed-run explanations and small assistant tasks. Review provider terms before sending private team code.

Security assessments use Strix in quick mode and require an explicit scope confirmation, Docker Desktop, Strix on PATH, and a Gemini key on the runner computer. In the AutoTest AI companion tray menu, choose **Configure Gemini key for security scans**; the key is stored in the operating-system credential store and is never sent to Render. The default maximum model spend is $1.00 per scan; set AUTOTEST_STRIX_MAX_BUDGET_USD in the local settings .env file (allowed range: $0.25–$5.00; restart AutoTest for changes to take effect). Strix may stop early once the maximum is reached, so a capped scan can be incomplete. Scans are limited to connected source folders (plus the registered backend URL for React Native) and must only target systems the user owns or is authorized to test. Standard Gemini 3.8 Flash may refuse security-agent requests; Gemini Flash Cyber access is restricted to approved Fairwind partners.

For hosted Supabase deployments, apply migrations in order: `202611250001_initial_autotest.sql`, `202611250002_runner_tasks.sql`, `202611300001_selected_unit_test_files.sql`, `202612010001_runner_project_picker.sql`, `202612030001_unit_test_templates.sql`, `202612030002_project_template_tests.sql`, and `202612090001_runner_gemini_key_status.sql`. The final migration adds local Gemini-key readiness to runner status. The project-picker migration allows the runner to receive a folder-selection request before a project exists; the template migrations add the shared default test catalog and track generated template tests per project. For a product split into separate Castrova-style repositories (backend, app, website), connect and scan each repository separately unless the app project is registered with multiple local roots. The security spend cap applies to the whole Strix scan, including all targets passed in that scan.

## Reusable unit-test templates

The shared template catalog includes login/credential behavior, OTP lifecycle, API access/input validation, and common service edge cases. After the local runner scans the project and detects test frameworks, select **Analyze & generate default tests**. Gemini reviews a compact source-file index to choose relevant files, then generates drafts one by one. AutoTest validates each draft against the project transform and saves only passing drafts. It records saved templates per project and codebase so later analyses skip them; if a saved test file is removed, its template becomes eligible again. You can also choose a template and source manually, then click **Generate and validate** to review a draft. Saved files are ordinary project tests and can be selected or run with the full suite. Templates only cover behavior implemented in the selected source and ask the model to mock databases, clocks, and email/SMS/API clients rather than contacting live services. Supported unit-test drafting currently covers Jest, Vitest, and Swift Package projects.

Hosted deployments also need the `202612030001_unit_test_templates.sql` and `202612030002_project_template_tests.sql` migrations after the earlier migrations. These store the shared catalog and per-project template history in Supabase; generated test files remain in each user's project folder.

## Development notes

- React + TypeScript + Vite render the desktop window.
- Electron provides native Windows folder selection and starts/stops the local API process.
- FastAPI analyzes projects, generates scripts, runs suites, and stores history in SQLite.
- PyInstaller bundles the API into the Windows installer.
- The API binds to `127.0.0.1` only. There is no hosted frontend, public API, account system, or shared database in the desktop edition.
