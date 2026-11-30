# Hosted AutoTest AI and local runner setup

## Architecture

- The React web client is static and can be hosted on any HTTPS static hosting service.
- The FastAPI service is the control plane. It validates Supabase Auth access tokens, scopes projects and runs to their owner, stores run metadata, and is the only service that reads the shared Gemini API key.
- PostgreSQL is hosted in Supabase. The browser never receives the database URL or Supabase service role key.
- Each developer runs a local runner on the computer that has the project checkout. The runner polls for jobs, runs test commands locally, and returns status and output. Project source and the Gemini key are not sent to the runner service/browser.

## Supabase and backend secrets

1. Create a Supabase project. In **Project Settings → API**, copy the project URL and publishable key for the browser. Copy the project URL and a publishable key for backend JWT validation too.
2. In **SQL Editor**, run the migrations in order: `202611250001_initial_autotest.sql`, `202611250002_runner_tasks.sql`, then `202611300001_selected_unit_test_files.sql`. The second migration adds the runner task queue; the third adds storage for selected unit-test files in run history.
3. In Supabase Auth, configure allowed site URLs and redirect URLs for the hosted app. Turn off public sign-ups if only invited teammates should join; invite them from the Supabase dashboard.
4. Deploy `backend.app.main:app` with `uvicorn` on a Python host. Set these secrets/environment values in that host's secret manager:
   - `AUTOTEST_DEPLOYMENT=web`
   - `AUTOTEST_FRONTEND_ORIGINS=https://your-web-app.example`
   - `SUPABASE_URL=https://<project-ref>.supabase.co`
   - `SUPABASE_PUBLISHABLE_KEY=<publishable-key>`
   - `AUTOTEST_WORKSPACE_ID=<stable-team-id>` (use the same value on all backend instances to share one project/run/runner workspace)
   - `DATABASE_URL=<Supabase PostgreSQL connection string>`
   - `GEMINI_API_KEY=<team Gemini key>`
   - `OPENROUTER_API_KEY=<team OpenRouter key>` (used for unit-test generation and run explanations)
   - optional `GEMINI_MODEL=gemini-3.8-flash`
   - optional `OPENROUTER_MODEL=nvidia/nemotron-3-ultra-550b-a55b:free`
   - optional `OPENROUTER_API_BASE_URL=https://openrouter.ai/api/v1`
5. Set the static frontend build variables before building:
   - `VITE_SUPABASE_URL=https://<project-ref>.supabase.co`
   - `VITE_SUPABASE_PUBLISHABLE_KEY=<publishable-key>`
   - `VITE_API_URL=https://your-api.example/api`
6. Build and deploy the web app with `npm ci` and `npm run build`. Configure the static host to serve `index.html` for client-side routes.

### Deploy both web services with Docker Compose

The repository also includes `backend/Dockerfile`, `deploy/web.Dockerfile`, `deploy/nginx.conf`, and `docker-compose.hosted.yml`. On a Docker host, copy `.env.example` to `.env`, fill in the backend values from step 4 and the browser-safe `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY`, then protect the file (`chmod 600 .env`). Alternatively, inject those values through the host's environment/secret manager. `WEB_PORT` is optional and defaults to `8080`. Then run:

```sh
docker compose -f docker-compose.hosted.yml up --build -d
```

The web container serves the built app and reverse-proxies `/api` to FastAPI on the private Compose network. Point your HTTPS domain/reverse proxy at the web container's exposed port. Set `AUTOTEST_FRONTEND_ORIGINS` to the exact public origin, such as `https://autotest.example.com`. Do not commit a production `.env` file.

Unit-test generation and failed-run explanations use the backend OpenRouter key and configured Nemotron model. E2E generation and security use the backend Gemini key. Never put `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `DATABASE_URL`, a Supabase secret key, or a service-role key in any `VITE_` variable. Never distribute these secrets inside a runner package.

## Build and distribute runners

The repository workflow `.github/workflows/build-runner.yml` builds a native runner for Windows, macOS, and Linux. Run it manually from GitHub Actions to obtain build artifacts. To create a GitHub Release containing the three downloads, push a tag named `runner-vX.Y.Z`.

For each teammate/device:

1. Download the runner built for that operating system. Keep it in a stable local folder and allow it to run under the OS's normal application security settings.
2. Sign in to the web app, choose **Connect project / device**, and create a one-time pairing code.
3. Open a terminal in the downloaded runner's folder and use its downloaded filename. On Windows, run this in PowerShell:

   ```powershell
   .\autotest-runner-windows.exe connect --server "https://your-api.example" --code "..."
   ```

   On macOS/Linux, use `./autotest-runner-macos` or `./autotest-runner-linux` in the corresponding commands below. The runner stores its revocable device token in that user's application configuration folder.
4. Register a project folder:

   ```text
   .\autotest-runner-windows.exe add "C:\path\to\project"
   ```

   For separate app/frontend and backend repositories:

   ```text
   .\autotest-runner-windows.exe add --frontend "C:\path\to\web-or-app" --backend "C:\path\to\backend"
   ```

   If tests or an authorized security scan need running app endpoints, add `--frontend-url "http://localhost:3000"` and `--backend-url "http://localhost:8000"` as appropriate.

   Or clone a public GitHub repository onto the runner device and register it:

   ```text
   .\autotest-runner-windows.exe clone "https://github.com/owner/repository"
   ```

5. Leave the runner polling for work:

   ```text
   .\autotest-runner-windows.exe run
   ```

   The runner must stay running and online while jobs are queued. Close it to pause that device; restart the same command to resume.
6. Select the project in the web app and run Unit or E2E tests. For supported JavaScript test runners, open **Select specific unit test files** and check files to run only that subset; leave the selection empty to run all unit tests. JavaScript tests need Node.js and a package manager on the runner. E2E tests may install Playwright and Chromium in the checkout on first run. Swift Package/Xcode tests need macOS with Swift/Xcode. Security scans additionally need Strix and Docker on that runner; model requests use the backend's bounded Gemini proxy.

Private GitHub repositories are not cloned by the current runner command. Clone them using a separately authenticated Git client, then register the resulting folder with `autotest-runner add`.

## Operational notes

- A device is considered online when it has sent a heartbeat recently. Only jobs for its registered projects are assigned to it.
- Revoking a runner invalidates its device token. Pairing codes are single-use and expire after ten minutes.
- Run outputs are stored in the shared database. Configure retention, Postgres backups, API rate limits, HTTPS, and account access before inviting the whole team.
- When `AUTOTEST_WORKSPACE_ID` is set, all authenticated Supabase users in that deployment share one workspace and its projects, runs, logs, and runners. Supabase Auth becomes the membership gate, so disable public sign-ups and invite only teammates. This mode currently has no per-member roles; every invited member can see and manage the shared workspace.
- Hosted analysis and file discovery are performed by the runner against the current checkout. Automatic test-script setup and source/E2E test drafting run as runner file-operation jobs: the runner reads only requested source context, the backend calls the configured AI provider, and approved test drafts are written by the runner.
- The current runner also supports refreshing project analysis on demand. If an older runner reports `Unsupported runner task: analyze-project`, update it to the latest published release; until then, the app may show its previously saved test-file list.
