# Smart Check

One click: choose a web app's code, and AutoTest checks the things every app has — login, sign-up, forms and input validation, payments, notifications, and that every screen opens — then shows what passed and what is broken, in plain English.

It is the home screen of AutoTest, in the browser and in the desktop app. The older tools (unit/E2E/autonomous/security pages) are under **Advanced tools** in the desktop app.

## What it checks

| Area | Found by | Examples of checks |
|---|---|---|
| Login & sign-in | `signin`, `login`, `otp`, `forgot`… screens with inputs | empty fields, wrong formats, special characters, server errors, double click, redirect after login, OTP cooldown |
| Registration & sign-up | `signup`, `register`, `onboard`, `complete-profile`… | required fields, email/phone formats, special characters **per field**, length limits, errors, confirmation |
| Forms | other screens/components with inputs (top 4) | same as above, plus multi-step forms and cancel |
| Payments | payment SDK use (Stripe, Razorpay, PayPal, Cashfree, Paytm) | amount shown, no double payment, failure and success messages |
| Notifications | notification screens | list, empty state, mark as read, load errors |
| Every screen loads | every route | each screen opens without crashing, even with the server unreachable |

Each check is either **[must]** (failing = broken) or **[flag]** (good practice; failing = warning, e.g. a name field accepts `<script>`).

## Results

- **Passed** — the check ran and passed.
- **Failed** — a must-have check failed, and AutoTest confirmed against the source code that the app (not the test) is at fault.
- **Flagged** — a good-practice check failed and was confirmed the same way.
- **Not verified** — AutoTest could not make the test run reliably. It is reported, never counted as passed.

The score is passed ÷ (passed + failed + flagged). Every check that was double-checked shows "How AutoTest double-checked this", with each AI judgement; earlier versions of repaired tests are kept in `.autotest/history/` inside the app.

## How it works

1. **Scan** (no AI): framework, screens, and areas from code signals. Same code → same plan.
2. **Install** the app's packages if missing (`npm ci`, etc.).
3. **Prepare** Vitest + Testing Library in a hidden `.autotest/` folder inside the app. It ignores itself in git; the app's `package.json` and lockfile are never changed. Delete the folder any time.
4. **Learn the wiring**: AI writes `renderWithApp()` from the app's root layout/providers, verified by a probe test.
5. **Write tests** per area with Gemini, from the area checklist and the screen's source code.
6. **Run** them. All real network requests are blocked, so results never depend on a server, test account or SMS.
7. **Double-check failures**: for each failure the AI reads the source and decides *test wrong* (fix it, re-run, max 2 rounds; never by weakening the expectation) or *app wrong* (report it with a plain-English explanation).
8. **Report**, with download as a self-contained HTML file.

Code lives in `backend/app/smartcheck/` (`discovery.py`, `toolchain.py`, `prompts.py`, `pipeline.py`, `router.py`, `sources.py`, `store.py`, `llm.py`) and `src/smartcheck/`.

## Limits (read this)

- These are **component tests in a simulated browser** with the backend mocked. They prove the screen's own logic (validation, error handling, navigation, double-submit guards). They do **not** prove the real backend, real SMS/OTP delivery, real payment gateways, or pixel layout. A real-browser E2E pass against a staging server is the next layer.
- The tests are written by AI. The double-check step and the "not verified" status keep wrong tests from becoming false passes or false failures, but no automated tool is 100% certain; the review trail is there so a developer can confirm any result.
- Supported now: React and Next.js web apps (npm, pnpm, yarn, bun). React Native: not yet.
- Only the source of the screens being tested is sent to Gemini.

## Run it

**In a browser, on your machine**

```powershell
npm ci
py -3.14 -m venv .venv314; .\.venv314\Scripts\python -m pip install -r backend\requirements.txt
npm run web:build
npm run web:server        # open http://127.0.0.1:8787
```

Add the Gemini key in **Settings** (saved to `AUTOTEST_ENV_FILE`, default `.env` in the repo). For UI development run `npm run web:server` and `npm run web:dev` (Vite on 5173 proxies `/api`).

**Hosted (any server with Docker)**

```bash
docker build -t autotest-smartcheck .
docker run -d -p 8787:8787 -v autotest-data:/data \
  -e SMARTCHECK_ACCESS_KEY="<long random string>" -e GEMINI_API_KEY="<key>" autotest-smartcheck
```

- The server refuses to listen on a public address without `SMARTCHECK_ACCESS_KEY`; the UI asks for it once per browser.
- Hosted servers accept **Git URLs** (public https) and **zip uploads**; local folder paths are off (`SMARTCHECK_ALLOW_LOCAL_PATHS=0`).
- Code under test is executed on the server (its install scripts and tests run). Only add code you trust, and keep the server private. Secrets (`*_API_KEY`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*`) are removed from the environment of every child process.
- Run a single server process (no multiple workers): running checks are tracked in memory.

**Desktop app**: `npm run desktop:dev` — Smart Check is the home screen; **Advanced tools** opens the original pages.

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Required for writing tests |
| `SMARTCHECK_AI_MODEL` | Model override (default: `UNIT_TEST_AI_MODEL` / `GEMINI_MODEL` / `gemini-3.8-flash`) |
| `SMARTCHECK_ACCESS_KEY` | Access key for a hosted server |
| `SMARTCHECK_ALLOW_LOCAL_PATHS` | `1`/`0`; default on only when bound to localhost |
| `AUTOTEST_HOST`, `AUTOTEST_PORT` | Bind address (default `127.0.0.1:8787`) |
| `AUTOTEST_DATA_DIR` | Projects, runs, cloned code |
| `AUTOTEST_ENV_FILE` | Where Settings saves the key |
