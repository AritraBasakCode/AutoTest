# Hosted AutoTest AI and local runner setup

## Architecture

- The React web client is static and can be hosted on any HTTPS static hosting service.
- The FastAPI service is the control plane. It validates Supabase Auth access tokens, scopes projects and runs to their owner, stores run metadata, and is the only service that reads the shared Gemini API key.
- PostgreSQL is hosted in Supabase. The browser never receives the database URL or Supabase service role key.
- Each developer runs a local runner on the computer that has the project checkout. The runner polls for jobs, runs test commands locally, and returns status and output. For Strix scans, the runner calls Google Gemini directly using a key saved in that computer's operating-system credential store; the model request does not pass through Render. Project source and this local Gemini key are not sent to the runner service/browser.

## Supabase and backend secrets

1. Create a Supabase project. In **Project Settings → API**, copy the project URL and publishable key for the browser. Copy the project URL and a publishable key for backend JWT validation too.
2. In **SQL Editor**, run the migrations in order: `202611250001_initial_autotest.sql`, `202611250002_runner_tasks.sql`, `202611300001_selected_unit_test_files.sql`, `202612010001_runner_project_picker.sql`, `202612030001_unit_test_templates.sql`, `202612030002_project_template_tests.sql`, then `202612090001_runner_gemini_key_status.sql`. The final migration records whether each local runner has its own Gemini key configured.
3. In Supabase Auth, configure allowed site URLs and redirect URLs for the hosted app. Turn off public sign-ups if only invited teammates should join; invite them from the Supabase dashboard.
4. Deploy `backend.app.main:app` with `uvicorn` on a Python host. Set these secrets/environment values in that host's secret manager:
   - `AUTOTEST_DEPLOYMENT=web`
   - `AUTOTEST_FRONTEND_ORIGINS=https://your-web-app.example`
   - `SUPABASE_URL=https://<project-ref>.supabase.co`
   - `SUPABASE_PUBLISHABLE_KEY=<publishable-key>`
   - `DATABASE_URL=<Supabase PostgreSQL connection string>`
   - `GEMINI_API_KEY=<team Gemini key>`
   - `OPENROUTER_API_KEY=<team OpenRouter key>` (used for Nemotron run explanations and small assistant tasks)
   - optional `GEMINI_MODEL=gemini-3.8-flash`
   - optional `OPENROUTER_MODEL=nvidia/nemotron-3-ultra-550b-a55b:free`
   - optional `UNIT_TEST_AI_MODEL=gemini-3.8-flash` (Gemini model for codebase template analysis and unit-test generation)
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

Gemini handles codebase template analysis, unit-test generation, and E2E generation. Hosted Strix runs on the local runner and calls Gemini directly; its key is entered on each computer and stored in the operating-system credential store, never in Render or the runner package. Render still handles login, job queuing, and saved run results. Nemotron via OpenRouter handles failed-run explanations and small assistant tasks. Never put `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `DATABASE_URL`, a Supabase secret key, or a service-role key in any `VITE_` variable. Never distribute these secrets inside a runner package.

## Simplified teammate setup

The teammate should not need to use a terminal for normal setup:

1. The workflow `.github/workflows/build-runner.yml` builds runner binaries and desktop installers on native Windows, macOS, and Linux workers.
2. Commit and push the changes to GitHub, then push a new `runner-vX.Y.Z` tag. The workflow builds and uploads a GitHub Release containing the Windows setup `.exe`, macOS `.dmg`/`.zip`, Linux `.AppImage`, and the three runner binaries. Publishing a `runner-v*` release manually also starts the workflow. Wait until the **Build local runner** workflow succeeds and confirm the runner assets are listed on the Release page before pairing. The companion downloads runner binaries from the latest release.
3. Teammates install the installer for their OS once. They sign in to the web app on the computer that has their project folders and open **Connect project**. AutoTest prepares a one-time pairing request; they click **Open AutoTest AI and connect** and approve it in the desktop app. The app downloads that OS's runner and starts it in the background.
4. For Strix scans, open the AutoTest AI tray menu and choose **Configure Gemini key for security scans**. Enter the user's Gemini key. It is saved only in that computer's operating-system credential store. The web app shows when the runner has detected it; there is no need to put the key in Render or Supabase.

PowerShell example for the next release (the `runner-v0.1.7` tag has already been used; create a new tag):

```powershell
git status
git add -A
git commit -m "Build cross-platform AutoTest companion"
git push origin main
git tag runner-v0.1.11
git push origin runner-v0.1.11
```

Check `git status` before staging and make sure no private `.env` files or API keys are included. Use a new, unused tag for each release. GitHub Actions runs the three OS builds and publishes the release assets; check the workflow run before sharing the Release page. To republish assets to an existing runner tag, open **Actions → Build local runner → Run workflow**, select `main`, enter the tag (for example `runner-v0.1.9`), and start the run. The workflow checks out that tag, rebuilds all platform files, and uploads them to that release.
5. In the web app, choose **Choose one project folder** or **Choose frontend + backend**. The device's native folder picker opens and registers the folder(s). Select the project and run tests. The app stores the runner token locally and starts the runner when the user signs in to the device again.

The browser must be allowed to open the `autotest-ai://` link. If a teammate does not have the companion app, use the Releases link to install it, then return to the website and create a fresh connection. macOS builds are not notarized by default, so macOS may show a Gatekeeper warning; configure Apple Developer ID signing and notarization for smoother distribution. Linux users may need to mark the AppImage executable. JavaScript projects need Node.js and a package manager; Swift/Xcode tests need macOS and Xcode; security scans additionally need Strix and Docker.

## Manual runner fallback

For a runner-only install, download the OS asset from Releases. Pair it, set the local Gemini key if Strix will be used, then start it:

```powershell
.\autotest-runner-windows.exe connect --server "https://your-api.example" --code "<one-time-code>"
.\autotest-runner-windows.exe security-key set
.\autotest-runner-windows.exe run
```

Use `./autotest-runner-macos` or `./autotest-runner-linux` instead on those systems (and `chmod +x` if needed). The `security-key set` prompt hides the key and stores it using the OS credential manager. Registering projects is normally done with the website folder picker. If needed, the CLI also supports `add <folder>`, `add --frontend <folder> --backend <folder>`, and `clone <public-github-url>`.

Private GitHub repositories are not cloned by the current runner command. Clone them using a separately authenticated Git client, then register the resulting folder with `autotest-runner add`.

## Operational notes

- A device is considered online when it has sent a heartbeat recently. Only jobs for its registered projects are assigned to it.
- Revoking a runner invalidates its device token. Pairing codes are single-use and expire after five minutes.
- Run outputs are stored in the shared database, but projects, runs, logs, and runners are scoped to the Supabase user who owns them. Configure retention, Postgres backups, API rate limits, and HTTPS before inviting the whole team.
- Public self-signup is supported. Anyone who can reach the site can create an account; restrict Supabase signups or add an email allowlist if access should be limited to your team.
- Before this per-account scoping change, hosted records may have been saved under the shared `workspace:<AUTOTEST_WORKSPACE_ID>` owner. Their original user cannot be inferred from the database. Assign those legacy records to the intended account before deploying if you need to preserve them; otherwise they will no longer appear in users' project lists.
- Hosted analysis and file discovery are performed by the runner against the current checkout. Automatic test-script setup and source/E2E test drafting run as runner file-operation jobs: the runner reads only requested source context, the backend calls the configured AI provider, and approved test drafts are written by the runner.
- The current runner also supports refreshing project analysis on demand. If an older runner reports `Unsupported runner task: analyze-project`, update it to the latest published release; until then, the app may show its previously saved test-file list.
- The project picker requires a runner release that supports the `select-project` task. Update old runners before using the web folder-picker buttons.
