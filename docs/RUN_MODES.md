# Running AutoTest AI

AutoTest has two modes. Local/desktop mode stores results in SQLite on that device and needs no Supabase account. Hosted mode uses Supabase Auth and PostgreSQL and needs a connected local runner for project files and test execution.

## Local desktop development (recommended for trying it now)

Requirements: Windows, Node.js, Python, and the project dependencies. From the repository root in PowerShell:

```powershell
npm install
py -3.14 -m venv .venv314
.\.venv314\Scripts\Activate.ps1
pip install -r backend\requirements.txt pyinstaller
npm run desktop:dev
```

The desktop shell starts Vite and the local FastAPI API. It uses SQLite under Electron's user-data directory. Supabase and a deployed backend are not required to inspect the app, run the local codebase scan, or run existing local unit/E2E tests. Gemini (`GEMINI_API_KEY`) handles AI template analysis, unit-test generation, E2E generation, and security. Nemotron (`OPENROUTER_API_KEY`) is reserved for run explanations and small assistant tasks. Set both in the local `.env` file, then restart the desktop app. Do not share that file.

To build a Windows installer instead:

```powershell
npm run desktop:package
```

The installer is written to `release/`.

## Run the browser UI with a local API (optional)

This runs the website in a normal browser while keeping analysis and tests on this computer. Open two PowerShell terminals from the repository root.

Terminal 1, start the API using local SQLite mode:

```powershell
$env:AUTOTEST_DEPLOYMENT = 'local'
$env:AUTOTEST_FRONTEND_ORIGINS = '*'
python -m uvicorn backend.app.main:app --reload --host 127.0.0.1 --port 8000
```

Terminal 2, start Vite pointed to that API:

```powershell
$env:VITE_API_URL = 'http://127.0.0.1:8000/api'
npm run dev
```

Open the local Vite URL printed in Terminal 2. Supabase settings can remain blank. Set `GEMINI_API_KEY` for AI template analysis, unit/E2E generation, and security; set `OPENROUTER_API_KEY`, `OPENROUTER_MODEL=nvidia/nemotron-3-ultra-550b-a55b:free`, and `OPENROUTER_API_BASE_URL=https://openrouter.ai/api/v1` for Nemotron explanations and small assistant tasks. Configure these in the backend environment (or root `.env`) before starting Terminal 1.

## Hosted team mode

Hosted mode requires:

1. A Supabase project, all SQL migrations applied in order (including the reusable unit-test template catalog), Supabase Auth configured, and team accounts enabled.
2. A deployed FastAPI backend with `AUTOTEST_DEPLOYMENT=web`, exact HTTPS `AUTOTEST_FRONTEND_ORIGINS`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, Supabase PostgreSQL `DATABASE_URL`, server-only `GEMINI_API_KEY` for E2E/security, and `OPENROUTER_API_KEY` for unit-test generation and run explanations. Projects and test history are scoped to each authenticated Supabase user.
3. A deployed Vite web build with `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. For a separate API domain also set `VITE_API_URL=https://api.example.com/api` and allow the web origin in backend CORS. With the supplied Docker Compose/Nginx setup, leave `VITE_API_URL` blank; Nginx proxies `/api` to FastAPI.
4. A local runner on any device that has the project checkout. Pair it from the dashboard, register the folder(s), then leave `autotest-runner run` running while work should be accepted.

For Docker Compose, set the hosted environment values in a private deployment `.env` file or secrets manager, set the browser-safe `VITE_` values, and run:

```sh
docker compose -f docker-compose.hosted.yml up --build -d
```

Never put either model key, the Postgres URL, Supabase secret key, or service-role key in a `VITE_` setting or runner. `GEMINI_API_KEY` and `OPENROUTER_API_KEY` belong only in the backend host's secret store. Full Supabase and runner onboarding is in [HOSTED_TEAM_SETUP.md](HOSTED_TEAM_SETUP.md).
