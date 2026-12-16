"""Standalone Smart Check web server: the API plus the built web UI.

Run locally:   python -m backend.smartcheck_server            (http://127.0.0.1:8787)
Host it:       AUTOTEST_HOST=0.0.0.0 SMARTCHECK_ACCESS_KEY=<long random> python -m backend.smartcheck_server
"""
from __future__ import annotations

import hmac
import os
from pathlib import Path

from dotenv import load_dotenv

from backend.app.smartcheck import config

load_dotenv(config.env_file())

import uvicorn  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402

from backend.app.smartcheck.router import router  # noqa: E402

UI_DIR = Path(os.environ.get("SMARTCHECK_UI_DIR", config.PROJECT_DIR / "dist"))
OPEN_PATHS = {"/api/smartcheck/health"}

app = FastAPI(title="AutoTest Smart Check")


@app.middleware("http")
async def access_key(request: Request, call_next):
    key = os.environ.get("SMARTCHECK_ACCESS_KEY", "").strip()
    if key and request.url.path.startswith("/api/") and request.url.path not in OPEN_PATHS:
        scheme, _, supplied = request.headers.get("authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not hmac.compare_digest(supplied.strip(), key):
            return JSONResponse({"detail": "Access key required."}, status_code=401)
    return await call_next(request)


@app.get("/api/health")
def legacy_health() -> dict:
    return {"status": "ok", "service": "autotest-smartcheck"}


app.include_router(router)

if (UI_DIR / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=UI_DIR / "assets"), name="assets")


@app.get("/{path:path}", include_in_schema=False)
def web_ui(path: str):
    index = UI_DIR / "index.html"
    if path.startswith("api/"):
        return JSONResponse({"detail": "Not found"}, status_code=404)
    candidate = (UI_DIR / path).resolve()
    if path and candidate.is_file() and candidate.is_relative_to(UI_DIR.resolve()):
        return FileResponse(candidate)
    if index.is_file():
        return FileResponse(index)
    return JSONResponse({"detail": "The web UI is not built. Run `npm run web:build`."}, status_code=503)


if __name__ == "__main__":
    host = os.environ.get("AUTOTEST_HOST", "127.0.0.1")
    if host not in ("127.0.0.1", "localhost", "::1") and not os.environ.get("SMARTCHECK_ACCESS_KEY"):
        raise SystemExit("Refusing to listen on a public address without SMARTCHECK_ACCESS_KEY set.")
    uvicorn.run(app, host=host, port=int(os.environ.get("AUTOTEST_PORT", "8787")), log_level="warning")
