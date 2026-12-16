"""Minimal Gemini client that returns parsed JSON, with a hard per-run spending budget."""
from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.request
from typing import Any

from . import config


class LLMError(RuntimeError):
    pass


class BudgetExceeded(LLMError):
    pass


def _env_number(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


class Budget:
    """Counts every Gemini call and token in a run, and refuses calls past the limits.

    Limits (env): SMARTCHECK_MAX_AI_CALLS (default 30), SMARTCHECK_MAX_AI_TOKENS (input+output, default 1,000,000).
    Optional prices in USD per million tokens, for an estimate in the report:
    SMARTCHECK_PRICE_INPUT_PER_M, SMARTCHECK_PRICE_OUTPUT_PER_M (no estimate when unset).
    """

    def __init__(self) -> None:
        self.max_calls = int(_env_number("SMARTCHECK_MAX_AI_CALLS", 30))
        self.max_tokens = int(_env_number("SMARTCHECK_MAX_AI_TOKENS", 1_000_000))
        self.calls = 0
        self.input_tokens = 0
        self.output_tokens = 0
        self.stopped = False
        self._lock = threading.Lock()

    def reserve(self) -> None:
        with self._lock:
            if self.calls >= self.max_calls or self.input_tokens + self.output_tokens >= self.max_tokens:
                self.stopped = True
                raise BudgetExceeded(f"AI budget for this run reached ({self.calls} calls, "
                                     f"{self.input_tokens + self.output_tokens:,} tokens). No more AI calls were made.")
            self.calls += 1

    def record(self, usage: dict) -> None:
        with self._lock:
            self.input_tokens += int(usage.get("promptTokenCount", 0))
            # Thinking tokens are billed as output.
            self.output_tokens += int(usage.get("candidatesTokenCount", 0)) + int(usage.get("thoughtsTokenCount", 0))

    def summary(self) -> dict:
        price_in = _env_number("SMARTCHECK_PRICE_INPUT_PER_M", 0)
        price_out = _env_number("SMARTCHECK_PRICE_OUTPUT_PER_M", 0)
        estimate = (self.input_tokens * price_in + self.output_tokens * price_out) / 1_000_000 if (price_in or price_out) else None
        return {"calls": self.calls, "input_tokens": self.input_tokens, "output_tokens": self.output_tokens,
                "max_calls": self.max_calls, "max_tokens": self.max_tokens, "stopped_by_budget": self.stopped,
                "model": config.gemini_model(), "estimated_cost_usd": round(estimate, 4) if estimate is not None else None}


def generate_json(prompt: str, schema: dict[str, Any], *, budget: Budget, max_output_tokens: int = 12000) -> dict[str, Any]:
    key = config.gemini_key()
    if not key:
        raise LLMError("No Gemini API key is set. Add it in Smart Check settings.")
    model = config.gemini_model()
    body = json.dumps({
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": max_output_tokens,
            "responseMimeType": "application/json",
            "responseSchema": schema,
            "thinkingConfig": {"thinkingLevel": "low"},
        },
    }).encode("utf-8")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    last_error = "unknown error"
    # At most 3 attempts, and only for failures that are not our fault (rate limits, outages, cut-off answers).
    for attempt in range(3):
        budget.reserve()
        request = urllib.request.Request(url, data=body, method="POST",
                                         headers={"Content-Type": "application/json", "x-goog-api-key": key})
        try:
            with urllib.request.urlopen(request, timeout=240) as response:
                payload = json.load(response)
            budget.record(payload.get("usageMetadata", {}))
            candidate = payload.get("candidates", [{}])[0]
            parts = candidate.get("content", {}).get("parts", [])
            text = "".join(part.get("text", "") for part in parts if not part.get("thought"))
            if not text.strip():
                last_error = f"empty response (finish reason: {candidate.get('finishReason', 'unknown')})"
            else:
                return json.loads(text)
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:400]
            last_error = f"HTTP {exc.code}: {detail}"
            if exc.code in (400, 401, 403, 404):
                raise LLMError(f"Gemini rejected the request ({last_error}). Check the API key and model name.") from exc
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            last_error = str(exc)
        time.sleep(min(20, 4 * 2 ** attempt))
    raise LLMError(f"Gemini did not return a usable answer after 3 tries: {last_error}")
